import { describe, expect, test } from "bun:test";
import type { EmbeddingProvider } from "@bloommd/core/embedding";
import { DEFAULT_WORKER_POLL_MS, runRebuildCommand, runWorkerCommand, WORKER_POLL_MS_ENV } from "./embedding-indexer-cli";
import type { SqlClient } from "./sql-client";

const WORKSPACE = "11111111-1111-4111-8111-111111111111";

/** A provider that counts and never answers with anything; none of these tests may reach it. */
function stubProvider() {
  const calls: string[][] = [];
  const provider: EmbeddingProvider = {
    modelId: "stub:1024",
    dimension: 1024,
    batchSize: 4,
    timeoutMs: 1000,
    async embed(texts) {
      calls.push([...texts]);
      return texts.map(() => new Array<number>(1024).fill(0));
    },
  };
  return { provider, calls };
}

/** A tagged-template client that answers by the statement text; no database. `begin` runs its callback on a fake transaction. */
function fakeSql(answers: { workspaceEnabled?: boolean | null; queue?: unknown[] } = {}) {
  const statements: string[] = [];
  const answer = (strings: TemplateStringsArray) => {
    const text = strings.join("?");
    statements.push(text);
    if (text.includes("from bloom_workspaces where id")) return Promise.resolve(answers.workspaceEnabled == null ? [] : [{ enabled: answers.workspaceEnabled }]);
    if (text.includes("from bloom_embedding_queue")) return Promise.resolve(answers.queue ?? []);
    return Promise.resolve([]);
  };
  const client = Object.assign((strings: TemplateStringsArray) => answer(strings), {
    begin: async (callback: (transaction: unknown) => Promise<unknown>) => callback((strings: TemplateStringsArray) => answer(strings)),
  }) as unknown as SqlClient;
  return { client, statements };
}

function capture() {
  const out: string[] = [];
  const err: string[] = [];
  return { out, err, stdout: (line: string) => out.push(line), stderr: (line: string) => err.push(line) };
}

describe("embedding:worker (#693, @t693)", () => {
  test("a bad BLOOMMD_EMBEDDING_QUOTA_CHUNKS stops the worker with exit 2 before it touches anything (#800, @t800)", async () => {
    const { provider } = stubProvider();
    const { client, statements } = fakeSql();
    const io = capture();
    const exit = await runWorkerCommand(["--once"], { env: { BLOOMMD_EMBEDDING_QUOTA_CHUNKS: "many" }, provider, sql: client, stdout: io.stdout, stderr: io.stderr });
    expect(exit).toBe(2);
    expect(io.err.join("\n")).toContain("BLOOMMD_EMBEDDING_QUOTA_CHUNKS");
    expect(statements).toEqual([]);
  });

  test("without an embedding service the worker does not start and says so", async () => {
    const io = capture();
    const { client, statements } = fakeSql();
    const exit = await runWorkerCommand(["--once"], { env: {}, sql: client, stdout: io.stdout, stderr: io.stderr });
    expect(exit).toBe(2);
    expect(io.err.join("\n")).toContain("Embedding-Dienst nicht konfiguriert");
    expect(io.err.join("\n")).toContain("BLOOMMD_EMBEDDING_URL");
    expect(statements).toEqual([]);
  });

  test("a bad configuration is reported, not thrown", async () => {
    const io = capture();
    const exit = await runWorkerCommand(["--once"], { env: { BLOOMMD_EMBEDDING_URL: "http://embedding.invalid", BLOOMMD_EMBEDDING_DIMENSION: "768" }, sql: fakeSql().client, stdout: io.stdout, stderr: io.stderr });
    expect(exit).toBe(2);
    expect(io.err.join("\n")).toContain("Ungültige Konfiguration");
  });

  test("an unknown argument and a bad poll interval are refused", async () => {
    const { provider } = stubProvider();
    const io = capture();
    expect(await runWorkerCommand(["--tick"], { env: {}, provider, sql: fakeSql().client, stdout: io.stdout, stderr: io.stderr })).toBe(2);
    expect(io.err.join("\n")).toContain("Aufruf: embedding:worker [--once]");
    const second = capture();
    expect(await runWorkerCommand(["--once"], { env: { [WORKER_POLL_MS_ENV]: "0" }, provider, sql: fakeSql().client, stdout: second.stdout, stderr: second.stderr })).toBe(2);
    expect(second.err.join("\n")).toContain(WORKER_POLL_MS_ENV);
  });

  test("--once on an empty queue ends with exit 0 and no embedding call", async () => {
    const { provider, calls } = stubProvider();
    const io = capture();
    const exit = await runWorkerCommand(["--once"], { env: {}, provider, sql: fakeSql().client, stdout: io.stdout, stderr: io.stderr });
    expect(exit).toBe(0);
    expect(calls).toEqual([]);
    expect(io.out.join("\n")).toContain("0 Zeilen");
  });

  test("without --once it keeps looking until it is stopped", async () => {
    const { provider } = stubProvider();
    const io = capture();
    const controller = new AbortController();
    const waits: number[] = [];
    const exit = await runWorkerCommand([], {
      env: {},
      provider,
      sql: fakeSql().client,
      stdout: io.stdout,
      stderr: io.stderr,
      signal: controller.signal,
      sleep: async (ms) => {
        waits.push(ms);
        if (waits.length === 3) controller.abort();
      },
    });
    expect(exit).toBe(0);
    expect(waits).toEqual([DEFAULT_WORKER_POLL_MS, DEFAULT_WORKER_POLL_MS, DEFAULT_WORKER_POLL_MS]);
    expect(io.out[0]).toContain("Arbeiter gestartet");
    expect(io.out.at(-1)).toBe("Arbeiter beendet.");
  });

  test("a database error in the continuous loop is logged without its text and the loop goes on", async () => {
    const { provider } = stubProvider();
    const io = capture();
    const controller = new AbortController();
    const failing = Object.assign(() => Promise.resolve([]), {
      begin: async () => {
        throw Object.assign(new Error("secret card text must not appear"), { code: "57P01" });
      },
    }) as unknown as SqlClient;
    let waits = 0;
    const exit = await runWorkerCommand([], { env: {}, provider, sql: failing, stdout: io.stdout, stderr: io.stderr, signal: controller.signal, sleep: async () => { if (++waits === 2) controller.abort(); } });
    expect(exit).toBe(0);
    expect(io.err).toEqual(["Datenbankfehler: Error 57P01", "Datenbankfehler: Error 57P01"]);
    expect(io.err.join("\n") + io.out.join("\n")).not.toContain("secret");
  });
});

describe("embedding:rebuild (#693, @t693)", () => {
  test("without --workspace the call is refused", async () => {
    const { provider } = stubProvider();
    const io = capture();
    expect(await runRebuildCommand([], { env: {}, provider, sql: fakeSql().client, stdout: io.stdout, stderr: io.stderr })).toBe(2);
    expect(io.err.join("\n")).toContain("embedding:rebuild --workspace <id>");
  });

  test("with the switch off it stops with a message and embeds nothing", async () => {
    const { provider, calls } = stubProvider();
    const io = capture();
    const { client, statements } = fakeSql({ workspaceEnabled: false });
    const exit = await runRebuildCommand(["--workspace", WORKSPACE], { env: {}, provider, sql: client, stdout: io.stdout, stderr: io.stderr });
    expect(exit).toBe(2);
    expect(io.err.join("\n")).toContain("ausgeschaltet");
    expect(calls).toEqual([]);
    expect(statements.some((text) => /delete|insert/i.test(text))).toBe(false);
  });

  test("an unknown workspace and an invalid id are refused", async () => {
    const { provider } = stubProvider();
    const io = capture();
    expect(await runRebuildCommand([`--workspace=${WORKSPACE}`], { env: {}, provider, sql: fakeSql({ workspaceEnabled: null }).client, stdout: io.stdout, stderr: io.stderr })).toBe(2);
    expect(io.err.join("\n")).toContain("nicht gefunden");
    const second = capture();
    expect(await runRebuildCommand(["--workspace", "kein-uuid"], { env: {}, provider, sql: fakeSql().client, stdout: second.stdout, stderr: second.stderr })).toBe(2);
    expect(second.err.join("\n")).toContain("UUID");
  });

  test("without an embedding service the rebuild does not start", async () => {
    const io = capture();
    const exit = await runRebuildCommand(["--workspace", WORKSPACE], { env: {}, sql: fakeSql({ workspaceEnabled: true }).client, stdout: io.stdout, stderr: io.stderr });
    expect(exit).toBe(2);
    expect(io.err.join("\n")).toContain("Embedding-Dienst nicht konfiguriert");
  });
});
