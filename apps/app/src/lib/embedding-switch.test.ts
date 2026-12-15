import { describe, expect, test } from "bun:test";
import { parseSwitchArgs, runSwitchCommand, SWITCH_USAGE } from "./embedding-switch";
import type { SqlClient } from "./sql-client";

const WORKSPACE = "11111111-1111-4111-8111-111111111111";

/** A stateful fake: one workspace (or none) with its switch, `chunks` chunk rows and `queue` queue rows. No database. */
function fakeSql(state: { enabled: boolean | null; chunks?: number; queue?: number; failOn?: RegExp }) {
  const statements: string[] = [];
  const answer = (strings: TemplateStringsArray) => {
    const text = strings.join("?");
    if (state.failOn?.test(text)) return Promise.reject(Object.assign(new Error("boom: secret statement text"), { code: "40001" }));
    statements.push(text);
    if (text.includes("select semantic_search_enabled")) return Promise.resolve(state.enabled === null ? [] : [{ enabled: state.enabled }]);
    if (text.includes("update bloom_workspaces set semantic_search_enabled = true")) {
      state.enabled = true;
      return Promise.resolve([]);
    }
    if (text.includes("update bloom_workspaces set semantic_search_enabled = false")) {
      state.enabled = false;
      return Promise.resolve([]);
    }
    if (text.includes("delete from bloom_embedding_queue")) {
      const rows = Array.from({ length: state.queue ?? 0 }, (_, id) => ({ id }));
      state.queue = 0;
      return Promise.resolve(rows);
    }
    if (text.includes("delete from bloom_embedding_chunks")) {
      const rows = Array.from({ length: state.chunks ?? 0 }, (_, id) => ({ id }));
      state.chunks = 0;
      return Promise.resolve(rows);
    }
    return Promise.resolve([]);
  };
  const client = Object.assign((strings: TemplateStringsArray) => answer(strings), {
    begin: async (callback: (transaction: unknown) => Promise<unknown>) => callback((strings: TemplateStringsArray) => answer(strings)),
  }) as unknown as SqlClient;
  return { client, statements, state };
}

function capture() {
  const out: string[] = [];
  const err: string[] = [];
  return { out, err, stdout: (line: string) => out.push(line), stderr: (line: string) => err.push(line) };
}

const run = (argv: string[], sql?: SqlClient) => {
  const io = capture();
  return runSwitchCommand(argv, { env: {}, sql, stdout: io.stdout, stderr: io.stderr }).then((exit) => ({ exit, ...io }));
};
const writes = (statements: string[]) => statements.filter((text) => /^\s*(update|delete|insert)/i.test(text));

describe("parseSwitchArgs (#801, @t801)", () => {
  test("takes --workspace in both spellings and exactly one switch", () => {
    expect(parseSwitchArgs(["--workspace", WORKSPACE, "--on"])).toEqual({ ok: true, workspace: WORKSPACE, target: "on" });
    expect(parseSwitchArgs([`--workspace=${WORKSPACE}`, "--off"])).toEqual({ ok: true, workspace: WORKSPACE, target: "off" });
    expect(parseSwitchArgs(["--off", "--workspace", WORKSPACE])).toEqual({ ok: true, workspace: WORKSPACE, target: "off" });
  });

  test("refuses a missing workspace, no switch, both switches and unknown arguments", () => {
    expect(parseSwitchArgs(["--on"])).toMatchObject({ ok: false, message: expect.stringContaining("--workspace") });
    expect(parseSwitchArgs(["--workspace", WORKSPACE])).toMatchObject({ ok: false, message: expect.stringContaining("--on oder --off") });
    expect(parseSwitchArgs(["--workspace", WORKSPACE, "--on", "--off"])).toMatchObject({ ok: false, message: expect.stringContaining("zugleich") });
    expect(parseSwitchArgs(["--workspace", WORKSPACE, "--on", "--now"])).toEqual({ ok: false, message: SWITCH_USAGE });
    expect(parseSwitchArgs(["--workspace", "--on"])).toMatchObject({ ok: false });
  });
});

describe("embedding:switch (#801, @t801)", () => {
  test("--on sets the switch, names the rebuild as next step and exits 0", async () => {
    const { client, state } = fakeSql({ enabled: false });
    const result = await run(["--workspace", WORKSPACE, "--on"], client);
    expect(result.exit).toBe(0);
    expect(state.enabled).toBe(true);
    expect(result.out.join("\n")).toContain("eingeschaltet");
    expect(result.out.join("\n")).toContain(`embedding:rebuild --workspace ${WORKSPACE}`);
  });

  test("--on a second time says it was on already and changes nothing", async () => {
    const { client, statements } = fakeSql({ enabled: true, chunks: 5, queue: 2 });
    const result = await run(["--workspace", WORKSPACE, "--on"], client);
    expect(result.exit).toBe(0);
    expect(result.out.join("\n")).toContain("war schon an");
    expect(writes(statements)).toEqual([]);
  });

  test("--off resets the switch and deletes queue rows and chunks of the workspace", async () => {
    const { client, state, statements } = fakeSql({ enabled: true, chunks: 12, queue: 3 });
    const result = await run([`--workspace=${WORKSPACE}`, "--off"], client);
    expect(result.exit).toBe(0);
    expect(state).toMatchObject({ enabled: false, chunks: 0, queue: 0 });
    expect(result.out.join("\n")).toContain("ausgeschaltet");
    expect(result.out.join("\n")).toContain("12 Chunks");
    expect(result.out.join("\n")).toContain("3 Queue-Zeilen");
    // both deletes are limited to the workspace
    expect(statements.filter((text) => text.includes("delete from")).every((text) => text.includes("where workspace_id"))).toBe(true);
  });

  test("--off a second time says it was off already and changes nothing", async () => {
    const { client } = fakeSql({ enabled: false, chunks: 0, queue: 0 });
    const result = await run(["--workspace", WORKSPACE, "--off"], client);
    expect(result.exit).toBe(0);
    expect(result.out.join("\n")).toContain("war schon aus");
  });

  test("--off on a workspace that is off but still holds vectors removes them", async () => {
    const { client, state } = fakeSql({ enabled: false, chunks: 4, queue: 1 });
    const result = await run(["--workspace", WORKSPACE, "--off"], client);
    expect(result.exit).toBe(0);
    expect(state).toMatchObject({ enabled: false, chunks: 0, queue: 0 });
    expect(result.out.join("\n")).toContain("4 Chunks");
  });

  test("an unknown workspace, an invalid id and a wrong call exit 2 and change nothing", async () => {
    const unknown = fakeSql({ enabled: null });
    const first = await run(["--workspace", WORKSPACE, "--on"], unknown.client);
    expect(first.exit).toBe(2);
    expect(first.err.join("\n")).toContain("nicht gefunden");
    expect(writes(unknown.statements)).toEqual([]);

    const invalid = fakeSql({ enabled: true, chunks: 1 });
    const second = await run(["--workspace", "kein-uuid", "--off"], invalid.client);
    expect(second.exit).toBe(2);
    expect(second.err.join("\n")).toContain("UUID");
    expect(invalid.statements).toEqual([]);

    for (const argv of [[], ["--on"], ["--workspace", WORKSPACE], ["--workspace", WORKSPACE, "--on", "--off"], ["--workspace", WORKSPACE, "--maybe"]]) {
      const touched = fakeSql({ enabled: true, chunks: 1 });
      const result = await run(argv, touched.client);
      expect(result.exit).toBe(2);
      expect(result.err.join("\n")).toContain("embedding:switch");
      expect(touched.statements).toEqual([]);
      expect(touched.state.enabled).toBe(true);
    }
  });

  test("without DATABASE_URL (and without a test client) it exits 2 with a message", async () => {
    const saved = process.env.DATABASE_URL;
    delete process.env.DATABASE_URL;
    try {
      const result = await run(["--workspace", WORKSPACE, "--on"]);
      expect(result.exit).toBe(2);
      expect(result.err.join("\n")).toContain("DATABASE_URL");
    } finally {
      if (saved !== undefined) process.env.DATABASE_URL = saved;
    }
  });

  test("a database error exits 1 with the error code only, never a statement text", async () => {
    const { client } = fakeSql({ enabled: true, chunks: 1, failOn: /delete from bloom_embedding_chunks/ });
    const result = await run(["--workspace", WORKSPACE, "--off"], client);
    expect(result.exit).toBe(1);
    expect(result.err.join("\n")).toContain("40001");
    expect(result.err.join("\n")).not.toContain("secret statement text");
  });
});
