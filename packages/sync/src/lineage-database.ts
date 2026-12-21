import type { ConflictAuthor } from "@bloommd/core";
import type { LineageStore, RoomLineage } from "./lineage";
import type { SqlClient } from "./sql-client";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Above this size nothing is stored: the room then starts a new history after a restart instead of loading a huge row. */
export const MAX_STORED_LINEAGE_BYTES = 8 * 1024 * 1024;

/** Postgres `undefined_table`: migration 024 has not run yet. */
function isMissingTable(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { code?: unknown }).code === "42P01";
}

/**
 * The history of a cloud room in the database (#861). One row per document, written after each save
 * of the room and tied to the document's version and a fingerprint of its content. The row belongs to
 * the document: it is removed with it (`on delete cascade`) and stays in the same database.
 *
 * Only documents with an id are stored. A document that does not exist yet (`create:` keys) has no row.
 * A missing table (migration 024 not applied) counts as "no history": the room opens from Markdown as before.
 */
export function createDatabaseLineageStore(sql: SqlClient): LineageStore {
  // sql.json stores an object; JSON.stringify(...)::jsonb would store a JSON string instead.
  const jsonb = (value: unknown) => sql.json(value as Parameters<SqlClient["json"]>[0]);
  const store: LineageStore = {
    versioned: true,
    async save(roomKey, lineage) {
      if (!UUID.test(roomKey) || lineage.version === undefined || !lineage.id) return;
      if (lineage.state.byteLength > MAX_STORED_LINEAGE_BYTES) {
        await store.remove(roomKey);
        return;
      }
      try {
        // The row is only written for a document that exists, and never over a newer version.
        await sql`
          insert into bloom_document_lineage (document_id, workspace_id, lineage_id, version, fingerprint, state, authors, updated_at)
          select d.id, d.workspace_id, ${lineage.id}::uuid, ${lineage.version}::bigint, ${lineage.content},
                 ${Buffer.from(lineage.state)}, ${jsonb(lineage.authors)}, now()
          from bloom_documents d
          where d.id = ${roomKey}::uuid and d.deleted_at is null
          on conflict (document_id) do update set
            lineage_id = excluded.lineage_id,
            version = excluded.version,
            fingerprint = excluded.fingerprint,
            state = excluded.state,
            authors = excluded.authors,
            updated_at = now()
          where bloom_document_lineage.version <= excluded.version
        `;
      } catch (error) {
        if (!isMissingTable(error)) throw error;
      }
    },
    async load(roomKey) {
      if (!UUID.test(roomKey)) return null;
      let rows: Array<Record<string, unknown>>;
      try {
        rows = await sql`
          select lineage_id, version, fingerprint, state, authors
          from bloom_document_lineage
          where document_id = ${roomKey}::uuid
        `;
      } catch (error) {
        if (isMissingTable(error)) return null;
        throw error;
      }
      const row = rows[0];
      if (!row) return null;
      const state = row.state;
      if (!(state instanceof Uint8Array) || typeof row.fingerprint !== "string" || typeof row.lineage_id !== "string") return null;
      return {
        id: row.lineage_id,
        state: new Uint8Array(state),
        content: row.fingerprint,
        version: Number(row.version),
        authors: Array.isArray(row.authors) ? (row.authors as Array<[string, ConflictAuthor]>) : [],
      } satisfies RoomLineage;
    },
    async remove(roomKey) {
      if (!UUID.test(roomKey)) return;
      try {
        await sql`delete from bloom_document_lineage where document_id = ${roomKey}::uuid`;
      } catch (error) {
        if (!isMissingTable(error)) throw error;
      }
    },
    // The key is the document id and does not change with a rename.
    async move() {},
  };
  return store;
}
