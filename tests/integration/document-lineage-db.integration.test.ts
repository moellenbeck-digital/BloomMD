/**
 * History of a cloud room in the database (#861 part 4, migration 024): the sync server stores the Yjs
 * history of a document with its version and goes on with the same history after a restart, but only
 * while the document is still exactly what the history shows. Real Postgres, the real SQL of the store,
 * the real sync persistence and the real room manager. Runs only with BLOOMMD_TEST_DATABASE_URL
 * (a throwaway database; it is migrated here, twice, to show that the migration is idempotent).
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { yAddNode, yDocToDocument } from "../../packages/core/src/index";
import { testDatabaseUrl } from "./db-test-url";

const url = testDatabaseUrl();

describe.skipIf(!url)("room history in the database (Postgres, migration 024)", () => {
  let db: typeof import("../../apps/app/src/lib/db");
  let sql: import("../../apps/app/node_modules/postgres").Sql;
  let createDatabaseLineageStore: typeof import("../../packages/sync/src/lineage-database").createDatabaseLineageStore;
  let createDatabasePersistence: typeof import("../../packages/sync/src/persistence").createDatabasePersistence;
  let createRoomManager: typeof import("../../packages/sync/src/rooms").createRoomManager;
  let store: import("../../packages/sync/src/lineage").LineageStore;
  let userId: string;
  let workspaceId: string;
  const run = Date.now().toString(36);
  let counter = 0;
  const baseDir = mkdtempSync(join(tmpdir(), "bloommd-lineage-db-"));

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    db = await import("../../apps/app/src/lib/db");
    await db.migrateMarketSchema();
    await db.migrateMarketSchema();
    ({ createDatabaseLineageStore } = await import("../../packages/sync/src/lineage-database"));
    ({ createDatabasePersistence } = await import("../../packages/sync/src/persistence"));
    ({ createRoomManager } = await import("../../packages/sync/src/rooms"));
    const { createSqlClient } = await import("../../packages/sync/src/sql-client");
    sql = createSqlClient(url!) as never;
    store = createDatabaseLineageStore(sql as never);
    userId = (await db.upsertMarketUser({ provider: "password", email: `lineage-${run}@bloommd.test`, name: "Lineage" }))!.id;
    workspaceId = (await db.createTeamWorkspace({ userId, name: `Lineage ${run}` })).id;
  });

  afterAll(() => {
    rmSync(baseDir, { recursive: true, force: true });
  });

  const newDocument = async () => {
    const filename = `Verlauf ${run}-${++counter}.md`;
    const created = await db.writeCloudDocument({ userId, workspaceId, filename, markdown: "# Karte\n\n## Eins\n", frontmatter: {} });
    return { filename, id: created.id as string };
  };
  const lineage = (id: string, version: number, extra: Partial<import("../../packages/sync/src/lineage").RoomLineage> = {}) => ({
    id,
    state: new Uint8Array([1, 2, 3, 250, 255]),
    content: `fingerprint-${version}`,
    version,
    authors: [["node-1", { name: "Gerät A" }]] as never,
    ...extra,
  });
  const rowCount = async (documentId: string) => (await sql`select count(*)::int as n from bloom_document_lineage where document_id = ${documentId}::uuid`)[0]!.n as number;
  const LINEAGE_A = "11111111-1111-4111-8111-111111111111";
  const LINEAGE_B = "22222222-2222-4222-8222-222222222222";

  test("the migration is idempotent and the table holds a row per document only", async () => {
    const columns = await sql`select column_name from information_schema.columns where table_name = 'bloom_document_lineage' order by ordinal_position`;
    expect(columns.map((row) => row.column_name)).toEqual(["document_id", "workspace_id", "lineage_id", "version", "fingerprint", "state", "authors", "updated_at"]);
  });

  test("a stored history reads back exactly, bytes and authors included", async () => {
    const doc = await newDocument();
    await store.save(doc.id, lineage(LINEAGE_A, 3));
    const loaded = await store.load(doc.id);
    expect(loaded).toMatchObject({ id: LINEAGE_A, version: 3, content: "fingerprint-3" });
    expect([...loaded!.state]).toEqual([1, 2, 3, 250, 255]);
    expect(loaded!.authors).toEqual([["node-1", { name: "Gerät A" }]]);
  });

  test("a newer version replaces the row, an older one never does", async () => {
    const doc = await newDocument();
    await store.save(doc.id, lineage(LINEAGE_A, 3));
    await store.save(doc.id, lineage(LINEAGE_B, 5));
    expect(await store.load(doc.id)).toMatchObject({ id: LINEAGE_B, version: 5 });
    await store.save(doc.id, lineage(LINEAGE_A, 4));
    expect(await store.load(doc.id)).toMatchObject({ id: LINEAGE_B, version: 5 });
    // The same version may be written again (a room that started a new history at that version).
    await store.save(doc.id, lineage(LINEAGE_A, 5));
    expect(await store.load(doc.id)).toMatchObject({ id: LINEAGE_A, version: 5 });
    expect(await rowCount(doc.id)).toBe(1);
  });

  test("no row for a document that does not exist, was deleted, or has no id (create: keys); nothing is read for them", async () => {
    const missing = "33333333-3333-4333-8333-333333333333";
    await store.save(missing, lineage(LINEAGE_A, 1));
    expect(await store.load(missing)).toBeNull();
    await store.save(`create:${workspaceId}:neu.md`, lineage(LINEAGE_A, 1));
    expect(await store.load(`create:${workspaceId}:neu.md`)).toBeNull();
    const doc = await newDocument();
    await sql`update bloom_documents set deleted_at = now() where id = ${doc.id}::uuid`;
    await store.save(doc.id, lineage(LINEAGE_A, 1));
    expect(await rowCount(doc.id)).toBe(0);
    // A history without a version (a folder document) is not stored either.
    const other = await newDocument();
    await store.save(other.id, lineage(LINEAGE_A, 1, { version: undefined }));
    expect(await rowCount(other.id)).toBe(0);
  });

  test("a history above the size cap is not stored and removes the stale row", async () => {
    const doc = await newDocument();
    await store.save(doc.id, lineage(LINEAGE_A, 1));
    expect(await rowCount(doc.id)).toBe(1);
    const { MAX_STORED_LINEAGE_BYTES } = await import("../../packages/sync/src/lineage-database");
    await store.save(doc.id, lineage(LINEAGE_B, 2, { state: new Uint8Array(MAX_STORED_LINEAGE_BYTES + 1) }));
    expect(await rowCount(doc.id)).toBe(0);
  });

  test("the row goes with its document (hard delete) and remove deletes it", async () => {
    const doc = await newDocument();
    await store.save(doc.id, lineage(LINEAGE_A, 1));
    await store.remove(doc.id);
    expect(await rowCount(doc.id)).toBe(0);
    await store.save(doc.id, lineage(LINEAGE_A, 1));
    expect(await rowCount(doc.id)).toBe(1);
    await sql`delete from bloom_documents where id = ${doc.id}::uuid`;
    expect(await rowCount(doc.id)).toBe(0);
  });

  test("the row cannot name another workspace than its document's", async () => {
    const doc = await newDocument();
    await store.save(doc.id, lineage(LINEAGE_A, 1));
    const otherWorkspace = (await db.createTeamWorkspace({ userId, name: `Lineage other ${run}` })).id as string;
    await expect(sql`update bloom_document_lineage set workspace_id = ${otherWorkspace}::uuid where document_id = ${doc.id}::uuid`).rejects.toThrow();
  });

  test("a restarted sync server goes on with the same history; a document saved elsewhere starts a new one", async () => {
    const doc = await newDocument();
    const config = { baseDir, port: 0, persistDebounceMs: 10, destroyDelayMs: 10, databaseUrl: url };
    const descriptor = { key: doc.id, filename: doc.filename, workspaceId, documentId: doc.id, userId, permission: "write" as const };
    const open = () => createRoomManager(config as never, createDatabasePersistence(url!));

    const first = open();
    const room = await first.getOrCreateRoom(descriptor);
    room.yDoc.transact(() => yAddNode(room.yDoc, yDocToDocument(room.yDoc).rootId, "Nach dem Neustart"));
    await first.persistRoom(room);
    const id = room.lineageId;
    await first.shutdown();
    expect(await rowCount(doc.id)).toBe(1);

    const second = open();
    const again = await second.getOrCreateRoom(descriptor);
    expect(again.lineageId).toBe(id);
    expect([...yDocToDocument(again.yDoc).nodes.values()].some((node) => node.title === "Nach dem Neustart")).toBe(true);
    await second.shutdown();

    // Someone saves the document through another path (here: the web app): the history no longer fits.
    await db.writeCloudDocument({ userId, workspaceId, filename: doc.filename, markdown: "# Karte\n\n## Anders\n", frontmatter: {} });
    const third = open();
    const changed = await third.getOrCreateRoom(descriptor);
    expect(changed.lineageId).not.toBe(id);
    expect([...yDocToDocument(changed.yDoc).nodes.values()].some((node) => node.title === "Anders")).toBe(true);
    await third.shutdown();
  });
});
