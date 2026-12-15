/**
 * `embedding:switch` (#801, Pilot semantische Suche, Teil A; docs/PILOT-NUTZEN.md) against a real Postgres with pgvector and a
 * stub provider (like @t693, @t800): `--on` sets the switch (the report shows `semanticSearchEnabled: true`), `embedding:rebuild`
 * then runs through, `--on` again changes nothing; `--off` resets the switch and deletes chunks and queue rows of that workspace
 * only (the report shows 0/0 or no row, `semanticSearch` finds nothing, the rebuild refuses again); wrong calls exit 2 and change
 * nothing. Runs only with BLOOMMD_TEST_DATABASE_URL (a throwaway database on `pgvector/pgvector:pg17`; it is migrated here).
 * The queue is shared by all tests of the database, so only rows of the workspaces of this file are looked at. Tag: @t801.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { EmbeddingProvider } from "../../packages/core/src/embedding";
import { testDatabaseUrl } from "./db-test-url";

const url = testDatabaseUrl();

/** A map with an introduction and three sections: four chunks. */
const card = (a: string, b: string, c: string) =>
  `# Karte <!-- bloommd:id=root -->\n\nEinleitung\n\n## A <!-- bloommd:id=a -->\n\n${a}\n\n## B <!-- bloommd:id=b -->\n\n${b}\n\n## C <!-- bloommd:id=c -->\n\n${c}\n`;
const CHUNKS_PER_CARD = 4;
const MODEL = "stub-t801:1024";

function vectorFor(text: string): number[] {
  let hash = 7;
  for (const char of text) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  const vector = new Array<number>(1024).fill(0);
  vector[hash % 1024] = 1;
  return vector;
}

describe.skipIf(!url)("embedding:switch @t801 (Postgres with pgvector)", () => {
  let db: typeof import("../../apps/app/src/lib/db");
  let cli: typeof import("../../apps/app/src/lib/embedding-indexer-cli");
  let switcher: typeof import("../../apps/app/src/lib/embedding-switch");
  let report: typeof import("../../apps/app/src/lib/embedding-report");
  let search: typeof import("../../apps/app/src/lib/semantic-search");
  let sql: import("../../apps/app/node_modules/postgres").Sql;
  let userId: string;
  const run = Date.now().toString(36);
  let counter = 0;

  const provider: EmbeddingProvider = {
    modelId: MODEL,
    dimension: 1024,
    batchSize: 16,
    timeoutMs: 1000,
    async embed(texts) {
      return texts.map((text) => vectorFor(text));
    },
  };

  const newWorkspace = async () => (await db.createTeamWorkspace({ userId, name: `Schalter ${run}-${++counter}` })).id;
  const save = (workspaceId: string, filename: string, markdown: string) => db.writeCloudDocument({ userId, workspaceId, filename, markdown, frontmatter: {} });
  const enabled = async (workspaceId: string) => Boolean((await sql`select semantic_search_enabled as e from bloom_workspaces where id = ${workspaceId}`)[0]!.e);
  const chunkCount = async (workspaceId: string) => Number((await sql`select count(*)::int as n from bloom_embedding_chunks where workspace_id = ${workspaceId}`)[0]!.n);
  const queueCount = async (workspaceId: string) => Number((await sql`select count(*)::int as n from bloom_embedding_queue where workspace_id = ${workspaceId}`)[0]!.n);
  const ask = (workspaceId: string) => search.semanticSearch({ workspaceId, actor: { kind: "member", userId }, vector: vectorFor("Einleitung"), modelId: MODEL, minSimilarity: -1 });

  async function runSwitch(argv: string[]) {
    const out: string[] = [];
    const err: string[] = [];
    const exit = await switcher.runSwitchCommand(argv, { env: {}, sql, stdout: (line) => out.push(line), stderr: (line) => err.push(line) });
    return { exit, out: out.join("\n"), err: err.join("\n") };
  }
  async function runRebuild(workspaceId: string) {
    const err: string[] = [];
    const exit = await cli.runRebuildCommand(["--workspace", workspaceId], { env: {}, sql, provider, stdout: () => {}, stderr: (line) => err.push(line) });
    return { exit, err: err.join("\n") };
  }
  async function runReport() {
    const out: string[] = [];
    await report.runReportCommand([], { env: {}, sql, stdout: (line) => out.push(line), stderr: () => {} });
    return JSON.parse(out[0]!) as { perWorkspace: Array<{ workspaceId: string; semanticSearchEnabled: boolean; chunks: number; queueRows: number }> };
  }

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    db = await import("../../apps/app/src/lib/db");
    cli = await import("../../apps/app/src/lib/embedding-indexer-cli");
    switcher = await import("../../apps/app/src/lib/embedding-switch");
    report = await import("../../apps/app/src/lib/embedding-report");
    search = await import("../../apps/app/src/lib/semantic-search");
    const postgres = (await import("../../apps/app/node_modules/postgres")).default;
    sql = postgres(url!, { max: 6 });
    await db.migrateMarketSchema();
    userId = (await db.upsertMarketUser({ provider: "password", email: `schalter-${run}@bloommd.test`, name: "Schalter" }))!.id;
  });

  afterAll(async () => {
    await sql?.end();
  });

  test("--on, rebuild, --on again, --off: the whole round trip", async () => {
    const workspaceId = await newWorkspace();
    const other = await newWorkspace();
    await sql`update bloom_workspaces set semantic_search_enabled = true where id = ${other}`;
    await save(other, "andere.md", card("x", "y", "z"));
    expect((await runRebuild(other)).exit).toBe(0);
    const otherChunks = await chunkCount(other);
    expect(otherChunks).toBe(CHUNKS_PER_CARD);

    // Switch off (the default): the rebuild refuses, nothing is queued.
    await save(workspaceId, "eins.md", card("a1", "b1", "c1"));
    expect(await queueCount(workspaceId)).toBe(0);
    const refused = await runRebuild(workspaceId);
    expect(refused.exit).toBe(2);
    expect(refused.err).toContain("ausgeschaltet");

    // --on: switched on, report shows it, the rebuild runs through.
    const on = await runSwitch(["--workspace", workspaceId, "--on"]);
    expect(on).toMatchObject({ exit: 0, err: "" });
    expect(on.out).toContain("eingeschaltet");
    expect(on.out).toContain(`embedding:rebuild --workspace ${workspaceId}`);
    expect(await enabled(workspaceId)).toBe(true);
    expect((await runReport()).perWorkspace.find((row) => row.workspaceId === workspaceId)).toMatchObject({ semanticSearchEnabled: true });
    expect((await runRebuild(workspaceId)).exit).toBe(0);
    expect(await chunkCount(workspaceId)).toBe(CHUNKS_PER_CARD);
    expect((await ask(workspaceId)).hits.length).toBeGreaterThan(0);

    // --on again: no change.
    const again = await runSwitch(["--workspace", workspaceId, "--on"]);
    expect(again).toMatchObject({ exit: 0, err: "" });
    expect(again.out).toContain("war schon an");
    expect(await chunkCount(workspaceId)).toBe(CHUNKS_PER_CARD);

    // A new map is queued while the switch is on; --off removes it together with the chunks.
    await save(workspaceId, "zwei.md", card("a2", "b2", "c2"));
    expect(await queueCount(workspaceId)).toBe(1);
    const off = await runSwitch(["--workspace", workspaceId, "--off"]);
    expect(off).toMatchObject({ exit: 0, err: "" });
    expect(off.out).toContain("ausgeschaltet");
    expect(await enabled(workspaceId)).toBe(false);
    expect(await chunkCount(workspaceId)).toBe(0);
    expect(await queueCount(workspaceId)).toBe(0);
    const row = (await runReport()).perWorkspace.find((entry) => entry.workspaceId === workspaceId);
    expect(row === undefined || (row.semanticSearchEnabled === false && row.chunks === 0 && row.queueRows === 0)).toBe(true);
    expect((await ask(workspaceId)).hits).toEqual([]);
    expect((await runRebuild(workspaceId)).exit).toBe(2);
    // Nothing is queued any more, and the other workspace is untouched.
    await save(workspaceId, "drei.md", card("a3", "b3", "c3"));
    expect(await queueCount(workspaceId)).toBe(0);
    expect(await chunkCount(other)).toBe(otherChunks);
    expect(await enabled(other)).toBe(true);

    // --off again: no change.
    const offAgain = await runSwitch(["--workspace", workspaceId, "--off"]);
    expect(offAgain).toMatchObject({ exit: 0, err: "" });
    expect(offAgain.out).toContain("war schon aus");
  });

  test("--off also removes vectors a workspace holds while its switch is already off", async () => {
    const workspaceId = await newWorkspace();
    await sql`update bloom_workspaces set semantic_search_enabled = true where id = ${workspaceId}`;
    await save(workspaceId, "rest.md", card("a", "b", "c"));
    expect((await runRebuild(workspaceId)).exit).toBe(0);
    await sql`update bloom_workspaces set semantic_search_enabled = false where id = ${workspaceId}`;
    expect(await chunkCount(workspaceId)).toBe(CHUNKS_PER_CARD);
    const result = await runSwitch(["--workspace", workspaceId, "--off"]);
    expect(result.exit).toBe(0);
    expect(await chunkCount(workspaceId)).toBe(0);
  });

  test("an unknown workspace, a missing --workspace, no or both switches: exit 2, nothing changed", async () => {
    const workspaceId = await newWorkspace();
    await sql`update bloom_workspaces set semantic_search_enabled = true where id = ${workspaceId}`;
    await save(workspaceId, "bleibt.md", card("a", "b", "c"));
    expect((await runRebuild(workspaceId)).exit).toBe(0);

    const unknown = await runSwitch(["--workspace", "22222222-2222-4222-8222-222222222222", "--on"]);
    expect(unknown.exit).toBe(2);
    expect(unknown.err).toContain("nicht gefunden");
    for (const argv of [["--on"], ["--workspace", workspaceId], ["--workspace", workspaceId, "--on", "--off"], ["--workspace", "kein-uuid", "--off"]]) {
      const result = await runSwitch(argv);
      expect(result.exit).toBe(2);
      expect(result.err).not.toBe("");
    }
    expect(await enabled(workspaceId)).toBe(true);
    expect(await chunkCount(workspaceId)).toBe(CHUNKS_PER_CARD);
  });
});
