/**
 * Data basis of the semantic search (#691, W12-2; docs/SEMANTISCHE-SUCHE.md 2.2, 2.3, 2.5) against a real Postgres with
 * pgvector: the migration runs twice without error and leaves the extension, the chunk table, the queue and the switch
 * (default off); a chunk of a foreign workspace is refused by the composite foreign key; deleting a map for good or
 * deleting the workspace removes chunks and queue rows; the trigger on `bloom_documents` writes one queue row per new
 * version, and only while the switch of the workspace is on. The chunk table has no ANN index.
 * Runs only with BLOOMMD_TEST_DATABASE_URL (a throwaway database on `pgvector/pgvector:pg17`; it is migrated here).
 * Tag: @t691.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { testDatabaseUrl } from "./db-test-url";

const url = testDatabaseUrl();

describe.skipIf(!url)("embedding index, queue, switch and trigger @t691 (Postgres with pgvector)", () => {
  let db: typeof import("../../apps/app/src/lib/db");
  let sql: import("../../apps/app/node_modules/postgres").Sql;
  let userId: string;
  const run = Date.now().toString(36);
  let counter = 0;
  const vector = `[${Array.from({ length: 1024 }, () => "0.5").join(",")}]`;

  const newWorkspace = async (enabled: boolean) => {
    const id = (await db.createTeamWorkspace({ userId, name: `Embedding ${run}-${++counter}` })).id;
    if (enabled) await sql`update bloom_workspaces set semantic_search_enabled = true where id = ${id}`;
    return id;
  };
  const save = (workspaceId: string, filename: string, markdown = "# Karte\n") =>
    db.writeCloudDocument({ userId, workspaceId, filename, markdown, frontmatter: {} });
  const queueOf = async (documentId: string) =>
    (await sql`select document_version::int as version from bloom_embedding_queue where document_id = ${documentId} order by document_version`).map((row) => Number(row.version));
  const insertChunk = (workspaceId: string, documentId: string, nodeId = "") => sql`
    insert into bloom_embedding_chunks (workspace_id, document_id, document_version, node_id, chunk_no, content_hash, model_id, embedding)
    values (${workspaceId}, ${documentId}, 1, ${nodeId}, 0, 'hash', 'bge-m3:1024', ${vector}::vector)
  `;
  const count = async (table: "bloom_embedding_chunks" | "bloom_embedding_queue", documentId: string) =>
    Number((await sql`select count(*)::int as n from ${sql(table)} where document_id = ${documentId}`)[0]!.n);

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    db = await import("../../apps/app/src/lib/db");
    const postgres = (await import("../../apps/app/node_modules/postgres")).default;
    sql = postgres(url!, { max: 2 });
    await db.migrateMarketSchema();
    userId = (await db.upsertMarketUser({ provider: "password", email: `embedding-${run}@bloommd.test`, name: "Embedding" }))!.id;
  });

  afterAll(async () => {
    await sql?.end();
  });

  test("the migration runs twice without error and leaves extension, tables and the switch (default off)", async () => {
    await db.migrateMarketSchema();
    await db.migrateMarketSchema();
    const extension = await sql`select extname from pg_extension where extname = 'vector'`;
    expect(extension).toHaveLength(1);
    const tables = await sql`select to_regclass('public.bloom_embedding_chunks') as chunks, to_regclass('public.bloom_embedding_queue') as queue`;
    expect(tables[0]!.chunks).not.toBeNull();
    expect(tables[0]!.queue).not.toBeNull();
    const column = await sql`
      select data_type, is_nullable, column_default from information_schema.columns
      where table_name = 'bloom_workspaces' and column_name = 'semantic_search_enabled'
    `;
    expect(column[0]).toMatchObject({ data_type: "boolean", is_nullable: "NO", column_default: "false" });
    // A workspace created without a word about the switch has it off.
    const workspaceId = await newWorkspace(false);
    expect((await sql`select semantic_search_enabled from bloom_workspaces where id = ${workspaceId}`)[0]!.semantic_search_enabled).toBe(false);
  });

  test("the chunk table has no ANN index (HNSW, IVFFlat), only the unique key and the index on workspace and model", async () => {
    const indexes = await sql`select indexname, indexdef from pg_indexes where tablename = 'bloom_embedding_chunks'`;
    expect(indexes.length).toBeGreaterThanOrEqual(3);
    for (const index of indexes) expect(String(index.indexdef)).not.toMatch(/hnsw|ivfflat/i);
    expect(indexes.some((index) => index.indexname === "bloom_embedding_chunks_workspace_model_idx")).toBe(true);
  });

  test("a chunk with the workspace_id of another workspace is refused by the foreign key", async () => {
    const own = await newWorkspace(false);
    const foreign = await newWorkspace(false);
    const document = await save(own, "fremd.md");
    await insertChunk(own, document.id);
    expect(await count("bloom_embedding_chunks", document.id)).toBe(1);
    await expect(insertChunk(foreign, document.id, "n1")).rejects.toMatchObject({ code: "23503" });
    expect(await count("bloom_embedding_chunks", document.id)).toBe(1);
    // The queue has the same foreign key.
    await expect(sql`insert into bloom_embedding_queue (workspace_id, document_id, document_version) values (${foreign}, ${document.id}, 7)`).rejects.toMatchObject({ code: "23503" });
  });

  test("a chunk is unique per document, model, node and number", async () => {
    const workspaceId = await newWorkspace(false);
    const document = await save(workspaceId, "eindeutig.md");
    await insertChunk(workspaceId, document.id, "n1");
    await expect(insertChunk(workspaceId, document.id, "n1")).rejects.toMatchObject({ code: "23505" });
  });

  test("deleting a map for good removes its chunks and queue rows; deleting the workspace does the same", async () => {
    const workspaceId = await newWorkspace(true);
    const gone = await save(workspaceId, "weg.md");
    const stays = await save(workspaceId, "bleibt.md");
    for (const document of [gone, stays]) await insertChunk(workspaceId, document.id);
    expect(await queueOf(gone.id)).toEqual([1]);
    await sql`delete from bloom_documents where id = ${gone.id}`;
    expect(await count("bloom_embedding_chunks", gone.id)).toBe(0);
    expect(await count("bloom_embedding_queue", gone.id)).toBe(0);
    expect(await count("bloom_embedding_chunks", stays.id)).toBe(1);
    expect(await count("bloom_embedding_queue", stays.id)).toBe(1);
    await sql`delete from bloom_workspaces where id = ${workspaceId}`;
    expect(await count("bloom_embedding_chunks", stays.id)).toBe(0);
    expect(await count("bloom_embedding_queue", stays.id)).toBe(0);
  });

  test("switch off: saving a map writes no queue row", async () => {
    const workspaceId = await newWorkspace(false);
    const first = await save(workspaceId, "aus.md");
    await save(workspaceId, "aus.md", "# Karte\n\nneu\n");
    expect(await queueOf(first.id)).toEqual([]);
  });

  test("switch on: exactly one queue row per new version, none for a change that keeps the version", async () => {
    const workspaceId = await newWorkspace(true);
    const first = await save(workspaceId, "an.md");
    expect(first.version).toBe(1);
    expect(await queueOf(first.id)).toEqual([1]);
    const second = await save(workspaceId, "an.md", "# Karte\n\nzweite Fassung\n");
    expect(second.id).toBe(first.id);
    expect(second.version).toBe(2);
    expect(await queueOf(first.id)).toEqual([1, 2]);
    // Same version again (no version bump): no new row. A repeated insert of a version is ignored.
    await sql`update bloom_documents set updated_at = now() where id = ${first.id}`;
    await sql`update bloom_documents set version = version where id = ${first.id}`;
    expect(await queueOf(first.id)).toEqual([1, 2]);
    await sql`insert into bloom_embedding_queue (workspace_id, document_id, document_version) values (${workspaceId}, ${first.id}, 2) on conflict (document_id, document_version) do nothing`;
    expect(await queueOf(first.id)).toEqual([1, 2]);
    await expect(sql`insert into bloom_embedding_queue (workspace_id, document_id, document_version) values (${workspaceId}, ${first.id}, 2)`).rejects.toMatchObject({ code: "23505" });
  });

  test("the switch is read per workspace at the time of the save", async () => {
    const off = await newWorkspace(false);
    const on = await newWorkspace(true);
    const inOff = await save(off, "a.md");
    const inOn = await save(on, "a.md");
    expect(await queueOf(inOff.id)).toEqual([]);
    expect(await queueOf(inOn.id)).toEqual([1]);
    await sql`update bloom_workspaces set semantic_search_enabled = true where id = ${off}`;
    const next = await save(off, "a.md", "# Karte\n\nnach dem Einschalten\n");
    expect(await queueOf(inOff.id)).toEqual([next.version]);
    await sql`update bloom_workspaces set semantic_search_enabled = false where id = ${off}`;
    await save(off, "a.md", "# Karte\n\nwieder aus\n");
    expect(await queueOf(inOff.id)).toEqual([next.version]);
  });

  test("a map deleted softly is not queued; saving it again after a restore is", async () => {
    const workspaceId = await newWorkspace(true);
    const document = await save(workspaceId, "soft.md");
    expect(await db.deleteCloudDocument(userId, "soft.md", workspaceId)).toBe(true);
    expect(await queueOf(document.id)).toEqual([1]);
    await sql`update bloom_documents set deleted_at = null, version = version + 1 where id = ${document.id}`;
    expect(await queueOf(document.id)).toEqual([1, 3]);
  });

  test("the queue can be taken with for update skip locked, oldest first", async () => {
    const workspaceId = await newWorkspace(true);
    const a = await save(workspaceId, "q1.md");
    const b = await save(workspaceId, "q2.md");
    const taken = await sql.begin(async (tx) => {
      const first = await tx`select id, document_id from bloom_embedding_queue where workspace_id = ${workspaceId} order by enqueued_at, id for update skip locked limit 1`;
      // A second worker does not see the locked row, but the next one.
      const other = await sql`select document_id from bloom_embedding_queue where workspace_id = ${workspaceId} order by enqueued_at, id for update skip locked limit 1`;
      return { first: first[0]!.document_id, other: other[0]!.document_id };
    });
    expect(taken.first).toBe(a.id);
    expect(taken.other).toBe(b.id);
  });
});
