/**
 * Operation of the semantic search (#800, W12-10; docs/SEMANTISCHE-SUCHE.md, "Stand W12-10") against a real Postgres with
 * pgvector and a stub provider (like @t693): the failure counter and the last error code of a queue row, the migration that
 * adds them twice, `embedding:report` on a real database (queue, lag, service, index, per workspace, warnings, exit codes, no
 * text of any map) and the chunk limit `BLOOMMD_EMBEDDING_QUOTA_CHUNKS` (at the limit the worker embeds nothing new for that
 * workspace, the row stays with `quota_reached`, other workspaces go on, existing chunks stay, the account quota is untouched).
 * Runs only with BLOOMMD_TEST_DATABASE_URL (a throwaway database on `pgvector/pgvector:pg17`; it is migrated here).
 * The queue is shared by all tests of the database, so every test starts with an empty queue. Tag: @t800.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { EmbeddingError, type EmbeddingFetch, type EmbeddingProvider } from "../../packages/core/src/embedding";
import { testDatabaseUrl } from "./db-test-url";

const url = testDatabaseUrl();

/** A map with an introduction and three sections: four chunks. */
const card = (a: string, b: string, c: string) =>
  `# Karte <!-- bloommd:id=root -->\n\nEinleitung\n\n## A <!-- bloommd:id=a -->\n\n${a}\n\n## B <!-- bloommd:id=b -->\n\n${b}\n\n## C <!-- bloommd:id=c -->\n\n${c}\n`;
const CHUNKS_PER_CARD = 4;

function vectorFor(text: string): number[] {
  let hash = 7;
  for (const char of text) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  const vector = new Array<number>(1024).fill(0);
  vector[hash % 1024] = 1;
  return vector;
}

describe.skipIf(!url)("embedding operations: failures, report and chunk limit @t800 (Postgres with pgvector)", () => {
  let db: typeof import("../../apps/app/src/lib/db");
  let indexer: typeof import("../../apps/app/src/lib/embedding-indexer");
  let report: typeof import("../../apps/app/src/lib/embedding-report");
  let sql: import("../../apps/app/node_modules/postgres").Sql;
  let userId: string;
  const run = Date.now().toString(36);
  let counter = 0;

  function stub() {
    const state = { calls: 0, failCode: null as null | "timeout" | "service_error" };
    const provider: EmbeddingProvider = {
      modelId: "stub-t800:1024",
      dimension: 1024,
      batchSize: 16,
      timeoutMs: 1000,
      async embed(texts) {
        state.calls += 1;
        if (state.failCode) throw new EmbeddingError(state.failCode, "Dienstfehler");
        return texts.map((text) => vectorFor(text));
      },
    };
    return { provider, state };
  }

  const newWorkspace = async (enabled = true) => {
    const id = (await db.createTeamWorkspace({ userId, name: `Betrieb ${run}-${++counter}` })).id;
    if (enabled) await sql`update bloom_workspaces set semantic_search_enabled = true where id = ${id}`;
    return id;
  };
  const save = (workspaceId: string, filename: string, markdown: string) => db.writeCloudDocument({ userId, workspaceId, filename, markdown, frontmatter: {} });
  const chunkCount = async (workspaceId: string) => Number((await sql`select count(*)::int as n from bloom_embedding_chunks where workspace_id = ${workspaceId}`)[0]!.n);
  const queueRow = async (documentId: string) =>
    (await sql`select failed_attempts::int as attempts, last_error_code as code from bloom_embedding_queue where document_id = ${documentId}`)[0] as { attempts: number; code: string | null } | undefined;

  /** The service the report probes: answers with a vector per text, or fails on demand. */
  function service(mode: "ok" | "down" | "http503" = "ok") {
    const fetchImpl: EmbeddingFetch = async (_url, init) => {
      if (mode === "down") throw new Error("connect ECONNREFUSED");
      if (mode === "http503") return { ok: false, status: 503, json: async () => ({}) };
      const input = JSON.parse(init.body).input as string[];
      return { ok: true, status: 200, json: async () => ({ data: input.map((_, index) => ({ index, embedding: new Array<number>(1024).fill(0) })) }) };
    };
    return fetchImpl;
  }
  const SERVICE_ENV = { BLOOMMD_EMBEDDING_URL: "http://embedding.invalid:8080" };

  async function runReport(env: Record<string, string>, fetchImpl: EmbeddingFetch = service()) {
    const out: string[] = [];
    const err: string[] = [];
    const exit = await report.runReportCommand([], { env, sql, fetch: fetchImpl, stdout: (line) => out.push(line), stderr: (line) => err.push(line) });
    return { exit, out, err, json: out.length ? JSON.parse(out[0]!) : null };
  }

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    db = await import("../../apps/app/src/lib/db");
    indexer = await import("../../apps/app/src/lib/embedding-indexer");
    report = await import("../../apps/app/src/lib/embedding-report");
    const postgres = (await import("../../apps/app/node_modules/postgres")).default;
    sql = postgres(url!, { max: 6 });
    await db.migrateMarketSchema();
    userId = (await db.upsertMarketUser({ provider: "password", email: `betrieb-${run}@bloommd.test`, name: "Betrieb" }))!.id;
  });

  beforeEach(async () => {
    await sql`delete from bloom_embedding_queue`;
  });

  afterAll(async () => {
    await sql?.end();
  });

  test("the migration is idempotent and adds the failure columns to the queue", async () => {
    await db.migrateMarketSchema();
    await db.migrateMarketSchema();
    const columns = (await sql`
      select column_name from information_schema.columns where table_name = 'bloom_embedding_queue' and column_name in ('failed_attempts', 'last_error_code') order by column_name
    `).map((row) => row.column_name);
    expect(columns).toEqual(["failed_attempts", "last_error_code"]);
  });

  test("a service error counts up on the row and keeps the code; the next success deletes the row", async () => {
    const workspaceId = await newWorkspace();
    const document = await save(workspaceId, "fehler.md", card("a", "b", "c"));
    expect(await queueRow(document.id)).toEqual({ attempts: 0, code: null });
    const { provider, state } = stub();
    state.failCode = "timeout";
    expect(await indexer.drainQueue({ sql, provider })).toMatchObject({ failed: 1 });
    expect(await queueRow(document.id)).toEqual({ attempts: 1, code: "timeout" });
    state.failCode = "service_error";
    await indexer.drainQueue({ sql, provider });
    expect(await queueRow(document.id)).toEqual({ attempts: 2, code: "service_error" });
    state.failCode = null;
    expect(await indexer.drainQueue({ sql, provider })).toMatchObject({ indexed: 1, failed: 0 });
    expect(await queueRow(document.id)).toBeUndefined();
    expect(await chunkCount(workspaceId)).toBe(CHUNKS_PER_CARD);
  });

  test("an empty queue and a reachable service: no warnings, exit 0, service ok with latency, no text of a map", async () => {
    const workspaceId = await newWorkspace();
    await save(workspaceId, "geheim-pfad.md", card("Geheimer Text", "b", "c"));
    const { provider } = stub();
    await indexer.drainQueue({ sql, provider });
    const result = await runReport(SERVICE_ENV);
    expect(result.exit).toBe(0);
    expect(result.out).toHaveLength(1);
    expect(result.json.warnings).toEqual([]);
    expect(result.json.queue).toMatchObject({ depth: 0, oldestAgeSeconds: null, failedRows: 0 });
    expect(result.json.service).toMatchObject({ configured: true, ok: true, httpStatus: 200, errorCode: null });
    expect(typeof result.json.service.latencyMs).toBe("number");
    expect(result.json.index.chunks).toBeGreaterThanOrEqual(CHUNKS_PER_CARD);
    expect(result.json.index.tableBytes).toBeGreaterThan(0);
    const entry = result.json.perWorkspace.find((item: { workspaceId: string }) => item.workspaceId === workspaceId);
    expect(entry).toEqual({ workspaceId, semanticSearchEnabled: true, chunks: CHUNKS_PER_CARD, queueRows: 0, quotaLimit: null, overQuota: false });
    expect(result.out[0]).not.toMatch(/Geheimer Text|geheim-pfad|Einleitung|Karte|embedding\.invalid/);
  });

  test("a queue row older than the threshold: queue_lag and exit 1; a higher threshold silences it", async () => {
    const workspaceId = await newWorkspace();
    const document = await save(workspaceId, "alt.md", card("a", "b", "c"));
    await sql`update bloom_embedding_queue set enqueued_at = now() - interval '2 hours' where document_id = ${document.id}`;
    const late = await runReport(SERVICE_ENV);
    expect(late.exit).toBe(1);
    expect(late.json.warnings).toContain("queue_lag");
    expect(late.json.queue.depth).toBe(1);
    expect(late.json.queue.oldestAgeSeconds).toBeGreaterThanOrEqual(7200);
    expect(late.json.perWorkspace.find((item: { workspaceId: string }) => item.workspaceId === workspaceId).queueRows).toBe(1);
    const tolerant = await runReport({ ...SERVICE_ENV, BLOOMMD_EMBEDDING_LAG_WARN_S: "86400" });
    expect(tolerant.exit).toBe(0);
    expect(tolerant.json.warnings).toEqual([]);
  });

  test("the service does not answer: service.ok false, service_down, exit 1; not configured: configured false and no warning", async () => {
    const down = await runReport(SERVICE_ENV, service("down"));
    expect(down.exit).toBe(1);
    expect(down.json.service).toMatchObject({ configured: true, ok: false, errorCode: "unreachable" });
    expect(down.json.warnings).toContain("service_down");
    const http = await runReport(SERVICE_ENV, service("http503"));
    expect(http.json.service).toMatchObject({ ok: false, httpStatus: 503, errorCode: "service_error" });
    const off = await runReport({});
    expect(off.json.service).toEqual({ configured: false });
    expect(off.json.warnings).not.toContain("service_down");
    expect(off.exit).toBe(0);
  });

  test("a failed worker run shows in the report: rows with failed attempts, the code, queue_errors", async () => {
    const workspaceId = await newWorkspace();
    const document = await save(workspaceId, "kaputt.md", card("a", "b", "c"));
    const { provider, state } = stub();
    state.failCode = "timeout";
    await indexer.drainQueue({ sql, provider });
    const result = await runReport(SERVICE_ENV);
    expect(result.exit).toBe(1);
    expect(result.json.warnings).toContain("queue_errors");
    expect(result.json.queue.failedRows).toBe(1);
    expect(result.json.queue.errorCodes).toEqual([{ code: "timeout", count: 1 }]);
    expect(result.out[0]).not.toContain(document.id);
  });

  test("without BLOOMMD_EMBEDDING_QUOTA_CHUNKS the worker indexes as before and the account quota does not change", async () => {
    const workspaceId = await newWorkspace();
    await save(workspaceId, "ohne-grenze.md", card("a", "b", "c"));
    const before = JSON.stringify(await db.listAccountStorageUsage());
    const { provider } = stub();
    expect(await indexer.drainQueue({ sql, provider })).toMatchObject({ indexed: 1, failed: 0 });
    expect(await chunkCount(workspaceId)).toBe(CHUNKS_PER_CARD);
    expect(JSON.stringify(await db.listAccountStorageUsage())).toBe(before);
    for (const unset of [null, undefined]) {
      const second = await save(workspaceId, `weiter-${String(unset)}.md`, card("x", "y", "z"));
      expect(await indexer.drainQueue({ sql, provider, quotaChunks: unset })).toMatchObject({ indexed: 1 });
      expect(await queueRow(second.id)).toBeUndefined();
    }
  });

  test("limit reached: nothing new in that workspace, the row stays with quota_reached, another workspace goes on, old chunks stay", async () => {
    const full = await newWorkspace();
    const other = await newWorkspace();
    const first = await save(full, "voll-1.md", card("a", "b", "c"));
    const { provider, state } = stub();
    await indexer.drainQueue({ sql, provider });
    expect(await chunkCount(full)).toBe(CHUNKS_PER_CARD);

    const blocked = await save(full, "voll-2.md", card("d", "e", "f"));
    const free = await save(other, "frei.md", card("g", "h", "i"));
    const callsBefore = state.calls;
    const summary = await indexer.drainQueue({ sql, provider, quotaChunks: CHUNKS_PER_CARD });
    expect(summary).toMatchObject({ processed: 2, indexed: 1, failed: 1 });

    expect(await chunkCount(full)).toBe(CHUNKS_PER_CARD);
    expect(await queueRow(blocked.id)).toMatchObject({ code: "quota_reached" });
    expect(await chunkCount(other)).toBe(CHUNKS_PER_CARD);
    expect(await queueRow(free.id)).toBeUndefined();
    // Only the free workspace cost an embedding call; the blocked one never reached the service.
    expect(state.calls).toBe(callsBefore + 1);
    // The existing chunks of the first map are still there and carry its version.
    expect(Number((await sql`select count(*)::int as n from bloom_embedding_chunks where document_id = ${first.id}`)[0]!.n)).toBe(CHUNKS_PER_CARD);

    // The report: overQuota for both workspaces at the limit, the blocked row counted apart, warning quota_reached, exit 1.
    const result = await runReport({ ...SERVICE_ENV, BLOOMMD_EMBEDDING_QUOTA_CHUNKS: String(CHUNKS_PER_CARD) });
    expect(result.exit).toBe(1);
    expect(result.json.warnings).toContain("quota_reached");
    expect(result.json.queue.blockedByQuota).toBe(1);
    const entry = result.json.perWorkspace.find((item: { workspaceId: string }) => item.workspaceId === full);
    expect(entry).toMatchObject({ chunks: CHUNKS_PER_CARD, queueRows: 1, quotaLimit: CHUNKS_PER_CARD, overQuota: true });

    // Lifting the limit lets the worker take the row.
    expect(await indexer.drainQueue({ sql, provider })).toMatchObject({ indexed: 1 });
    expect(await chunkCount(full)).toBe(2 * CHUNKS_PER_CARD);
    expect(await queueRow(blocked.id)).toBeUndefined();
  });

  test("below the limit the worker indexes normally", async () => {
    const workspaceId = await newWorkspace();
    await save(workspaceId, "unter.md", card("a", "b", "c"));
    const { provider } = stub();
    expect(await indexer.drainQueue({ sql, provider, quotaChunks: 1000 })).toMatchObject({ indexed: 1, failed: 0 });
    expect(await chunkCount(workspaceId)).toBe(CHUNKS_PER_CARD);
  });
});
