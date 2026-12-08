/**
 * The indexer of the semantic search (#693, W12-5; docs/SEMANTISCHE-SUCHE.md 2.3, "Ablauf des Arbeiters") against a real
 * Postgres with pgvector and a stub provider that counts its calls (S17): a new map gets chunks of its current version and
 * leaves the queue empty; a changed paragraph costs exactly one embedding and every chunk carries the new version; a map
 * deleted for good has no chunks, one deleted softly is not embedded and leaves the queue; a map that changes between
 * reading and writing is dropped (no chunk of an old version); two workers never take a row twice; after a service error the
 * row stays and the next run takes it; `embedding:rebuild` twice embeds nothing the second time, and after a model change
 * only chunks of the new model are left; a renamed map leaves the index as it is.
 * Runs only with BLOOMMD_TEST_DATABASE_URL (a throwaway database on `pgvector/pgvector:pg17`; it is migrated here).
 * The queue is shared by all tests of the database, so every test starts with an empty queue (the files run one after another).
 * Tag: @t693.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { chunkMap } from "../../packages/core/src/chunking";
import { EmbeddingError, type EmbeddingProvider } from "../../packages/core/src/embedding";
import { testDatabaseUrl } from "./db-test-url";

const url = testDatabaseUrl();

/** A map with an introduction and three sections, all with fixed ids so that edits do not move any id. */
const card = (a: string, b: string, c: string, intro = "Einleitung") =>
  `# Karte <!-- bloommd:id=root -->\n\n${intro}\n\n## A <!-- bloommd:id=a -->\n\n${a}\n\n## B <!-- bloommd:id=b -->\n\n${b}\n\n## C <!-- bloommd:id=c -->\n\n${c}\n`;

/** A fixed unit vector per text, so equal texts give equal vectors and different texts (almost surely) different ones. */
function vectorFor(text: string, salt = 0): number[] {
  let hash = salt;
  for (const char of text) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  const vector = new Array<number>(1024).fill(0);
  vector[hash % 1024] = 1;
  return vector;
}

describe.skipIf(!url)("embedding indexer: worker and rebuild @t693 (Postgres with pgvector)", () => {
  let db: typeof import("../../apps/app/src/lib/db");
  let indexer: typeof import("../../apps/app/src/lib/embedding-indexer");
  let cli: typeof import("../../apps/app/src/lib/embedding-indexer-cli");
  let sql: import("../../apps/app/node_modules/postgres").Sql;
  let userId: string;
  const run = Date.now().toString(36);
  let counter = 0;

  /** The stub provider (S17): counts calls and texts, can fail on demand, can run code while an embedding is under way. */
  function stub(modelId = "stub-a:1024") {
    const state = {
      calls: 0,
      texts: 0,
      seen: [] as string[],
      failWhile: null as null | ((texts: readonly string[]) => boolean),
      duringEmbed: null as null | (() => Promise<void>),
      delayMs: 0,
    };
    const provider: EmbeddingProvider = {
      modelId,
      dimension: 1024,
      batchSize: 16,
      timeoutMs: 1000,
      async embed(texts) {
        state.calls += 1;
        if (state.failWhile?.(texts)) throw new EmbeddingError("timeout", "Zeitlimit des Embedding-Dienstes");
        state.texts += texts.length;
        state.seen.push(...texts);
        if (state.delayMs) await new Promise((resolve) => setTimeout(resolve, state.delayMs));
        if (state.duringEmbed) {
          const hook = state.duringEmbed;
          state.duringEmbed = null;
          await hook();
        }
        return texts.map((text) => vectorFor(text, modelId.length));
      },
    };
    return { provider, state };
  }

  const newWorkspace = async (enabled: boolean) => {
    const id = (await db.createTeamWorkspace({ userId, name: `Indexer ${run}-${++counter}` })).id;
    if (enabled) await sql`update bloom_workspaces set semantic_search_enabled = true where id = ${id}`;
    return id;
  };
  const save = (workspaceId: string, filename: string, markdown: string) => db.writeCloudDocument({ userId, workspaceId, filename, markdown, frontmatter: {} });
  const queueRows = async (documentId?: string) =>
    (documentId ? await sql`select document_version::int as version from bloom_embedding_queue where document_id = ${documentId} order by document_version` : await sql`select document_version::int as version from bloom_embedding_queue`).map((row) => Number(row.version));
  const chunksOf = (documentId: string, model = "stub-a:1024") => sql`
    select id::text as id, node_id, chunk_no, content_hash, document_version::int as version, created_at::text as created_at, embedding::text as vector
    from bloom_embedding_chunks where document_id = ${documentId} and model_id = ${model} order by node_id, chunk_no
  `;
  const workspaceChunks = async (workspaceId: string) =>
    (await sql`select model_id, count(*)::int as n from bloom_embedding_chunks where workspace_id = ${workspaceId} group by model_id order by model_id`).map((row) => `${row.model_id}:${row.n}`);
  const expectedChunks = (markdown: string, version = 1) => chunkMap({ path: "x.md", version: String(version), markdown }).length;

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    db = await import("../../apps/app/src/lib/db");
    indexer = await import("../../apps/app/src/lib/embedding-indexer");
    cli = await import("../../apps/app/src/lib/embedding-indexer-cli");
    const postgres = (await import("../../apps/app/node_modules/postgres")).default;
    sql = postgres(url!, { max: 6 });
    await db.migrateMarketSchema();
    userId = (await db.upsertMarketUser({ provider: "password", email: `indexer-${run}@bloommd.test`, name: "Indexer" }))!.id;
  });

  beforeEach(async () => {
    await sql`delete from bloom_embedding_queue`;
  });

  afterAll(async () => {
    await sql?.end();
  });

  test("a new map with the switch on: after embedding:worker --once it has chunks of its current version and the queue is empty", async () => {
    const workspaceId = await newWorkspace(true);
    const markdown = card("Text A", "Text B", "Text C");
    const document = await save(workspaceId, "neu.md", markdown);
    expect(await queueRows(document.id)).toEqual([1]);
    const { provider, state } = stub();
    const out: string[] = [];
    const exit = await cli.runWorkerCommand(["--once"], { env: {}, sql, provider, stdout: (line) => out.push(line), stderr: (line) => out.push(line) });
    expect(exit).toBe(0);
    const chunks = await chunksOf(document.id);
    expect(chunks).toHaveLength(expectedChunks(markdown));
    expect(chunks).toHaveLength(4);
    expect(chunks.every((chunk) => chunk.version === 1)).toBe(true);
    expect(state.texts).toBe(4);
    expect(await queueRows()).toEqual([]);
    // F1: neither text nor title nor path in the log of the worker.
    expect(out.join("\n")).not.toMatch(/Text A|Einleitung|neu\.md|Karte/);
  });

  test("the switch off: a new map is not queued and gets no chunks", async () => {
    const workspaceId = await newWorkspace(false);
    const document = await save(workspaceId, "aus.md", card("a", "b", "c"));
    const { provider, state } = stub();
    expect((await indexer.drainQueue({ sql, provider })).processed).toBe(0);
    expect(state.calls).toBe(0);
    expect(await chunksOf(document.id)).toHaveLength(0);
  });

  test("one paragraph changed: embeddings = changed chunks, all chunks carry the new version, chunks that are gone are gone", async () => {
    const workspaceId = await newWorkspace(true);
    const document = await save(workspaceId, "absatz.md", card("Text A", "Text B", "Text C"));
    const { provider, state } = stub();
    await indexer.drainQueue({ sql, provider });
    const before = await chunksOf(document.id);
    expect(before).toHaveLength(4);
    expect(state.texts).toBe(4);

    await save(workspaceId, "absatz.md", card("Text A", "Text B ist jetzt anders", "Text C"));
    const result = await indexer.drainQueue({ sql, provider });
    expect(result).toMatchObject({ processed: 1, indexed: 1, embedded: 1 });
    expect(state.texts).toBe(5);
    expect(state.seen.at(-1)).toBe("Text B ist jetzt anders");
    const after = await chunksOf(document.id);
    expect(after).toHaveLength(4);
    expect(after.every((chunk) => chunk.version === 2)).toBe(true);
    const byNode = (rows: typeof before) => new Map(rows.map((row) => [row.node_id, row]));
    // The untouched chunks are the same rows (the vector stayed); only B has a new hash.
    for (const node of ["root", "a", "c"]) expect(byNode(after).get(node)!.id).toBe(byNode(before).get(node)!.id);
    expect(byNode(after).get("b")!.content_hash).not.toBe(byNode(before).get("b")!.content_hash);

    // A section removed: its chunk goes, nothing is embedded, the rest takes the new version.
    await save(workspaceId, "absatz.md", `# Karte <!-- bloommd:id=root -->\n\nEinleitung\n\n## A <!-- bloommd:id=a -->\n\nText A\n\n## B <!-- bloommd:id=b -->\n\nText B ist jetzt anders\n`);
    const removal = await indexer.drainQueue({ sql, provider });
    expect(removal).toMatchObject({ indexed: 1, embedded: 0 });
    expect(state.texts).toBe(5);
    const last = await chunksOf(document.id);
    expect(last.map((chunk) => chunk.node_id)).toEqual(["a", "b", "root"]);
    expect(last.every((chunk) => chunk.version === 3)).toBe(true);
    expect(await queueRows()).toEqual([]);
  });

  test("a chunk that moves (its node id changes because a line was added above) keeps its vector and costs no embedding", async () => {
    const workspaceId = await newWorkspace(true);
    const plain = "# Karte\n\nEinleitung\n\n## A\n\nText A\n\n## B\n\nText B\n";
    const document = await save(workspaceId, "wandert.md", plain);
    const { provider, state } = stub();
    await indexer.drainQueue({ sql, provider });
    const before = await chunksOf(document.id);
    expect(before.map((chunk) => chunk.node_id).every((id) => /^heading-\d+$/.test(id))).toBe(true);
    expect(state.texts).toBe(3);

    await save(workspaceId, "wandert.md", `Neu darüber\n\n${plain}`);
    const result = await indexer.drainQueue({ sql, provider });
    // Only the new text above the first heading is embedded; the three others are copies of the old vectors.
    expect(result).toMatchObject({ indexed: 1, embedded: 1 });
    expect(state.texts).toBe(4);
    const after = await chunksOf(document.id);
    expect(after).toHaveLength(4);
    expect(after.every((chunk) => chunk.version === 2)).toBe(true);
    const vectors = new Map(before.map((row) => [row.content_hash, row.vector]));
    // Every id moved by the two lines above, so no old row is the same row; the vectors are the old ones.
    const oldIds = new Set(before.map((chunk) => chunk.node_id));
    expect(after.filter((chunk) => chunk.node_id !== "").every((chunk) => !oldIds.has(chunk.node_id))).toBe(true);
    for (const row of after.filter((chunk) => chunk.node_id !== "")) expect(row.vector).toBe(vectors.get(row.content_hash)!);
  });

  test("deleted for good: no chunks left; deleted softly: nothing is embedded and the queue row is gone", async () => {
    const workspaceId = await newWorkspace(true);
    const gone = await save(workspaceId, "endgueltig.md", card("a", "b", "c"));
    const soft = await save(workspaceId, "weich.md", card("a", "b", "c"));
    const { provider, state } = stub();
    await indexer.drainQueue({ sql, provider });
    expect((await chunksOf(gone.id)).length).toBeGreaterThan(0);
    const embeddedBefore = state.texts;

    await sql`delete from bloom_documents where id = ${gone.id}`;
    expect(await chunksOf(gone.id)).toHaveLength(0);

    // A new version is queued, then the map is deleted softly before the worker comes (the soft delete is a version too).
    await save(workspaceId, "weich.md", card("a", "b geändert", "c"));
    expect(await queueRows(soft.id)).toEqual([2]);
    expect(await db.deleteCloudDocument(userId, "weich.md", workspaceId)).toBe(true);
    const result = await indexer.drainQueue({ sql, provider });
    expect(result).toMatchObject({ processed: 1, removed: 1, indexed: 0 });
    expect(state.texts).toBe(embeddedBefore);
    expect(await queueRows()).toEqual([]);
  });

  test("the switch turned off between saving and working: the row is removed and nothing is embedded", async () => {
    const workspaceId = await newWorkspace(true);
    const document = await save(workspaceId, "abgeschaltet.md", card("a", "b", "c"));
    await sql`update bloom_workspaces set semantic_search_enabled = false where id = ${workspaceId}`;
    const { provider, state } = stub();
    expect(await indexer.drainQueue({ sql, provider })).toMatchObject({ processed: 1, removed: 1 });
    expect(state.calls).toBe(0);
    expect(await chunksOf(document.id)).toHaveLength(0);
    expect(await queueRows()).toEqual([]);
  });

  test("the map changes between reading and writing: the work is dropped and no chunk of the old version stays", async () => {
    const workspaceId = await newWorkspace(true);
    const document = await save(workspaceId, "rennen.md", card("a", "b", "c"));
    const { provider, state } = stub();

    // The first version is read; while it is embedded, a second one is saved.
    state.duringEmbed = async () => {
      await save(workspaceId, "rennen.md", card("a", "b neu", "c"));
    };
    const first = await indexer.processNextQueueRow({ sql, provider });
    expect(first).toMatchObject({ status: "discarded", documentId: document.id });
    expect(await chunksOf(document.id)).toHaveLength(0);
    // The newer version has its own queue row; the stale one is gone.
    expect(await queueRows(document.id)).toEqual([2]);
    await indexer.drainQueue({ sql, provider });
    const chunks = await chunksOf(document.id);
    expect(chunks.length).toBeGreaterThan(0);
    expect(chunks.every((chunk) => chunk.version === 2)).toBe(true);

    // Same when chunks of an older version exist already: the discarded attempt leaves them as they are, the next run replaces them.
    await save(workspaceId, "rennen.md", card("a", "b neu", "c zwei"));
    state.duringEmbed = async () => {
      await save(workspaceId, "rennen.md", card("a", "b neu", "c drei"));
    };
    expect(await indexer.processNextQueueRow({ sql, provider })).toMatchObject({ status: "discarded" });
    expect((await chunksOf(document.id)).every((chunk) => chunk.version === 2)).toBe(true);
    await indexer.drainQueue({ sql, provider });
    expect((await chunksOf(document.id)).every((chunk) => chunk.version === 4)).toBe(true);
    expect(await queueRows()).toEqual([]);
  }, 30_000);

  test("two workers at once never work on a row twice", async () => {
    const workspaceId = await newWorkspace(true);
    const markdowns = Array.from({ length: 8 }, (_, index) => card(`Text A${index}`, `Text B${index}`, `Text C${index}`, `Einleitung ${index}`));
    const documents = [];
    for (const [index, markdown] of markdowns.entries()) documents.push(await save(workspaceId, `parallel-${index}.md`, markdown));
    expect((await queueRows()).length).toBe(8);
    const one = stub();
    const two = stub();
    one.state.delayMs = 40;
    two.state.delayMs = 40;
    const [a, b] = await Promise.all([indexer.drainQueue({ sql, provider: one.provider }), indexer.drainQueue({ sql, provider: two.provider })]);
    expect(a.processed + b.processed).toBe(8);
    expect(a.indexed + b.indexed).toBe(8);
    expect(a.processed).toBeGreaterThan(0);
    expect(b.processed).toBeGreaterThan(0);
    // Each of the 8 maps has 4 distinct texts; every text was embedded exactly once in total.
    expect(one.state.texts + two.state.texts).toBe(32);
    expect(new Set([...one.state.seen, ...two.state.seen]).size).toBe(32);
    for (const document of documents) expect(await chunksOf(document.id)).toHaveLength(4);
    expect(await queueRows()).toEqual([]);
  }, 30_000);

  test("two queue rows of one map at once: the second waits, nothing is written twice", async () => {
    const workspaceId = await newWorkspace(true);
    const document = await save(workspaceId, "zwei-zeilen.md", card("a", "b", "c"));
    await save(workspaceId, "zwei-zeilen.md", card("a", "b2", "c"));
    expect(await queueRows(document.id)).toEqual([1, 2]);
    const one = stub();
    const two = stub();
    one.state.delayMs = 40;
    two.state.delayMs = 40;
    const [a, b] = await Promise.all([indexer.drainQueue({ sql, provider: one.provider }), indexer.drainQueue({ sql, provider: two.provider })]);
    expect(a.failed + b.failed).toBe(0);
    expect(a.processed + b.processed).toBe(2);
    const chunks = await chunksOf(document.id);
    expect(chunks).toHaveLength(4);
    expect(chunks.every((chunk) => chunk.version === 2)).toBe(true);
    expect(await queueRows()).toEqual([]);
  }, 30_000);

  test("after a service error the row stays, the loop goes on, and the next run takes it", async () => {
    const workspaceId = await newWorkspace(true);
    const broken = await save(workspaceId, "dienstfehler.md", card("FEHLER", "b", "c"));
    const fine = await save(workspaceId, "gut.md", card("x", "y", "z"));
    const { provider, state } = stub();
    state.failWhile = (texts) => texts.includes("FEHLER");
    const first = await indexer.drainQueue({ sql, provider });
    expect(first).toMatchObject({ processed: 2, failed: 1, indexed: 1 });
    expect(await queueRows(broken.id)).toEqual([1]);
    expect(await chunksOf(broken.id)).toHaveLength(0);
    expect(await chunksOf(fine.id)).toHaveLength(4);

    // The command ends with exit 1 while the service is down (the row stays) ...
    const err: string[] = [];
    expect(await cli.runWorkerCommand(["--once"], { env: {}, sql, provider, stdout: (line) => err.push(line), stderr: (line) => err.push(line) })).toBe(1);
    expect(err.join("\n")).not.toContain("FEHLER");
    expect(await queueRows(broken.id)).toEqual([1]);

    // ... and the next run, with the service back, takes it.
    state.failWhile = null;
    expect(await indexer.drainQueue({ sql, provider })).toMatchObject({ processed: 1, indexed: 1, failed: 0 });
    expect(await chunksOf(broken.id)).toHaveLength(4);
    expect(await queueRows()).toEqual([]);
  });

  test("a renamed map leaves the index as it is: no embedding, the same chunks (the hashes and rows stay)", async () => {
    const workspaceId = await newWorkspace(true);
    const document = await save(workspaceId, "alt.md", card("a", "b", "c"));
    const { provider, state } = stub();
    await indexer.drainQueue({ sql, provider });
    const before = await chunksOf(document.id);
    const embedded = state.texts;
    await db.renameCloudDocument({ userId, workspaceId, filename: "alt.md", newFilename: "Anderer Bereich – neu.md" });
    expect(await indexer.drainQueue({ sql, provider })).toMatchObject({ indexed: 1, embedded: 0 });
    expect(state.texts).toBe(embedded);
    const after = await chunksOf(document.id);
    expect(after.map((chunk) => [chunk.id, chunk.node_id, chunk.chunk_no, chunk.content_hash, chunk.vector])).toEqual(
      before.map((chunk) => [chunk.id, chunk.node_id, chunk.chunk_no, chunk.content_hash, chunk.vector]),
    );
    // Only the version of the rows moves with the map.
    expect(after.every((chunk) => chunk.version === 2)).toBe(true);
  });

  test("embedding:rebuild twice: the second run has 0 embedding calls and leaves the index as it is", async () => {
    const workspaceId = await newWorkspace(true);
    const first = await save(workspaceId, "r1.md", card("a1", "b1", "c1"));
    const second = await save(workspaceId, "r2.md", card("a2", "b2", "c2"));
    const soft = await save(workspaceId, "r3.md", card("a3", "b3", "c3"));
    await db.deleteCloudDocument(userId, "r3.md", workspaceId);
    const { provider, state } = stub();
    const out: string[] = [];
    const io = { stdout: (line: string) => out.push(line), stderr: (line: string) => out.push(line) };

    expect(await cli.runRebuildCommand(["--workspace", workspaceId], { env: {}, sql, provider, ...io })).toBe(0);
    // Two living maps, 4 chunks each; the map deleted softly is not walked.
    expect(state.texts).toBe(8);
    expect(await chunksOf(soft.id)).toHaveLength(0);
    const snapshot = async () => [...(await chunksOf(first.id)), ...(await chunksOf(second.id))].map((row) => [row.id, row.node_id, row.content_hash, row.version, row.created_at, row.vector]);
    const before = await snapshot();
    expect(before).toHaveLength(8);

    const callsBefore = state.calls;
    expect(await cli.runRebuildCommand(["--workspace", workspaceId], { env: {}, sql, provider, ...io })).toBe(0);
    expect(state.calls).toBe(callsBefore);
    expect(state.texts).toBe(8);
    expect(await snapshot()).toEqual(before);
    expect(out.join("\n")).not.toMatch(/Einleitung|r1\.md|Karte/);
  });

  test("after a change of model only chunks of the new model_id are left in the workspace; other workspaces are not touched", async () => {
    const workspaceId = await newWorkspace(true);
    const other = await newWorkspace(true);
    const document = await save(workspaceId, "modell.md", card("a", "b", "c"));
    const foreign = await save(other, "fremd.md", card("a", "b", "c"));
    const old = stub("stub-a:1024");
    await indexer.drainQueue({ sql, provider: old.provider });
    expect(await workspaceChunks(workspaceId)).toEqual(["stub-a:1024:4"]);

    // A service that fails: the rebuild stops and deletes nothing.
    const down = stub("stub-b:1024");
    down.state.failWhile = () => true;
    const err: string[] = [];
    expect(await cli.runRebuildCommand(["--workspace", workspaceId], { env: {}, sql, provider: down.provider, stdout: () => {}, stderr: (line) => err.push(line) })).toBe(1);
    expect(err.join("\n")).toContain("nichts gelöscht");
    expect(await workspaceChunks(workspaceId)).toEqual(["stub-a:1024:4"]);

    const next = stub("stub-b:1024");
    expect(await cli.runRebuildCommand(["--workspace", workspaceId], { env: {}, sql, provider: next.provider, stdout: () => {}, stderr: () => {} })).toBe(0);
    expect(next.state.texts).toBe(4);
    expect(await workspaceChunks(workspaceId)).toEqual(["stub-b:1024:4"]);
    expect((await chunksOf(document.id, "stub-a:1024"))).toHaveLength(0);
    expect((await chunksOf(document.id, "stub-b:1024")).every((chunk) => chunk.version === 1)).toBe(true);
    // The other workspace still has its chunks of the old model.
    expect(await chunksOf(foreign.id, "stub-a:1024")).toHaveLength(4);
  });

  test("embedding:rebuild with the switch off stops with a message and changes nothing", async () => {
    const workspaceId = await newWorkspace(true);
    const document = await save(workspaceId, "schalter.md", card("a", "b", "c"));
    const { provider, state } = stub();
    await indexer.drainQueue({ sql, provider });
    await sql`update bloom_workspaces set semantic_search_enabled = false where id = ${workspaceId}`;
    const before = await chunksOf(document.id);
    const err: string[] = [];
    const next = stub("stub-b:1024");
    expect(await cli.runRebuildCommand(["--workspace", workspaceId], { env: {}, sql, provider: next.provider, stdout: () => {}, stderr: (line) => err.push(line) })).toBe(2);
    expect(err.join("\n")).toContain("ausgeschaltet");
    expect(next.state.calls).toBe(0);
    expect(state.calls).toBeGreaterThan(0);
    expect(await chunksOf(document.id)).toEqual(before);
    expect(await workspaceChunks(workspaceId)).toEqual(["stub-a:1024:4"]);
  });
});
