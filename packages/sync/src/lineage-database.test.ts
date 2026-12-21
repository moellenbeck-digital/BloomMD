import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ServerWebSocket } from "bun";
import * as Y from "yjs";
import * as encoding from "lib0/encoding";
import { parseFile, serializeToMarkdown, yAddNode, yDeleteNode, yDocToDocument, yRenameNode, type MindMapDocument } from "@bloommd/core";
import { createDatabaseLineageStore, MAX_STORED_LINEAGE_BYTES } from "./lineage-database";
import type { LineageStore, RoomLineage } from "./lineage";
import { handleSyncMessage } from "./sync-handler";
import { MSG_DEVICE, MSG_LINEAGE, MSG_RECONCILE } from "./offline-merge";
import { createRoomManager, type RoomManager } from "./rooms";
import type { DocumentPersistence } from "./persistence";
import type { SqlClient } from "./sql-client";
import type { SyncRoom, WebSocketData } from "./types";

// Part 4 of #861: the history of a cloud room lives in the database. These tests show the SQL the store
// sends (against a recorder; the real SQL runs in tests/integration/document-lineage-db.integration.test.ts)
// and what a device gets after a restart of the sync server: the claim of the room's history id still
// works, and a device without a claim (an old client) is treated as before.

const DOCUMENT_ID = "00000000-0000-4000-8000-0000000000aa";

function recorder(result: unknown[] | Error = []) {
  const calls: Array<{ text: string; values: unknown[] }> = [];
  const sql = Object.assign(
    (parts: TemplateStringsArray, ...values: unknown[]) => {
      calls.push({ text: parts.join("?").replace(/\s+/g, " ").trim(), values });
      return result instanceof Error ? Promise.reject(result) : Promise.resolve(result);
    },
    { json: (value: unknown) => ({ json: value }) },
  ) as unknown as SqlClient;
  return { sql, calls };
}
const lineage = (extra: Partial<RoomLineage> = {}): RoomLineage => ({
  id: "11111111-1111-4111-8111-111111111111", state: new Uint8Array([1, 2]), content: "fp", version: 4, authors: [], ...extra,
});

describe("the SQL of the database history store", () => {
  test("a write names the document, binds the history as parameters and never replaces a newer version", async () => {
    const { sql, calls } = recorder();
    await createDatabaseLineageStore(sql).save(DOCUMENT_ID, lineage());
    expect(calls).toHaveLength(1);
    const { text, values } = calls[0]!;
    expect(text).toContain("insert into bloom_document_lineage");
    expect(text).toContain("from bloom_documents d where d.id = ?::uuid and d.deleted_at is null");
    expect(text).toContain("on conflict (document_id) do update");
    expect(text).toContain("where bloom_document_lineage.version <= excluded.version");
    // Content and ids are parameters, never part of the statement text.
    expect(text).not.toContain("fp");
    expect(values).toContain("fp");
    expect(values).toContain(DOCUMENT_ID);
  });

  test("keys that are no document id, folder histories (no version) and histories without a name write nothing", async () => {
    const { sql, calls } = recorder();
    const store = createDatabaseLineageStore(sql);
    await store.save("create:workspace:note.md", lineage());
    await store.save("note.md", lineage());
    await store.save(DOCUMENT_ID, lineage({ version: undefined }));
    await store.save(DOCUMENT_ID, lineage({ id: undefined }));
    expect(await store.load("create:workspace:note.md")).toBeNull();
    await store.remove("note.md");
    expect(calls).toHaveLength(0);
  });

  test("above the size cap nothing is stored and the stale row is removed", async () => {
    const { sql, calls } = recorder();
    await createDatabaseLineageStore(sql).save(DOCUMENT_ID, lineage({ state: new Uint8Array(MAX_STORED_LINEAGE_BYTES + 1) }));
    expect(calls).toHaveLength(1);
    expect(calls[0]!.text).toStartWith("delete from bloom_document_lineage");
  });

  test("a table that does not exist yet (migration 024 not applied) means no history and no error", async () => {
    const missing = Object.assign(new Error('relation "bloom_document_lineage" does not exist'), { code: "42P01" });
    const { sql } = recorder(missing);
    const store = createDatabaseLineageStore(sql);
    await store.save(DOCUMENT_ID, lineage());
    expect(await store.load(DOCUMENT_ID)).toBeNull();
    await store.remove(DOCUMENT_ID);
  });

  test("any other database error is passed on", async () => {
    const { sql } = recorder(Object.assign(new Error("connection lost"), { code: "08006" }));
    const store = createDatabaseLineageStore(sql);
    await expect(store.save(DOCUMENT_ID, lineage())).rejects.toThrow("connection lost");
    await expect(store.load(DOCUMENT_ID)).rejects.toThrow("connection lost");
  });

  test("a row that is damaged reads as no history", async () => {
    const store = (rows: unknown[]) => createDatabaseLineageStore(recorder(rows).sql);
    expect(await store([]).load(DOCUMENT_ID)).toBeNull();
    expect(await store([{ lineage_id: "x", version: "3", fingerprint: "fp", state: "not bytes", authors: [] }]).load(DOCUMENT_ID)).toBeNull();
    const loaded = await store([{ lineage_id: "x", version: "3", fingerprint: "fp", state: Buffer.from([9]), authors: "oops" }]).load(DOCUMENT_ID);
    expect(loaded).toMatchObject({ id: "x", version: 3, content: "fp", authors: [] });
  });
});

describe("devices after a restart of the sync server (cloud document)", () => {
  const NOTE = "---\ntitle: Cloud\nid: cloud-1\ncreated: 2026-11-20\nupdated: 2026-11-20\n---\n\n# Wurzel <!-- bloommd:id=root -->\n\n## Alpha <!-- bloommd:id=alpha -->\n\nText\n\n## Beta <!-- bloommd:id=beta -->\n";
  const cleanups: Array<() => Promise<void> | void> = [];
  afterEach(async () => {
    for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  });

  function world() {
    const dir = mkdtempSync(join(tmpdir(), "bloommd-lineage-db-unit-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const state = { document: { ...parseFile("cloud.md", NOTE), storage: { mode: "database" as const, documentId: DOCUMENT_ID, workspaceId: "workspace-id", version: 1 } } as MindMapDocument };
    const rows = new Map<string, RoomLineage>();
    const store: LineageStore = {
      versioned: true,
      save: async (key, value) => { rows.set(key, value); },
      load: async (key) => rows.get(key) ?? null,
      remove: async (key) => { rows.delete(key); },
      move: async () => undefined,
    };
    const persistence: DocumentPersistence = {
      lineage: store,
      authorize: async () => "write",
      load: async (descriptor) => ({ ...parseFile(descriptor.filename, serializeToMarkdown(state.document)), storage: state.document.storage }),
      save: async (_descriptor, document) => {
        state.document = { ...document, storage: { ...document.storage!, version: document.storage!.version + 1 } };
        return state.document;
      },
    };
    const descriptor = { key: DOCUMENT_ID, filename: "cloud.md", documentId: DOCUMENT_ID, workspaceId: "workspace-id", userId: "user-id" };
    const start = (): RoomManager => {
      const manager = createRoomManager({ baseDir: dir, port: 0, persistDebounceMs: 60_000, destroyDelayMs: 60_000 }, persistence);
      cleanups.push(() => manager.shutdown().then(() => undefined));
      return manager;
    };
    return { state, rows, descriptor, start };
  }

  const frame = (...parts: Array<number | string | Uint8Array>) => {
    const encoder = encoding.createEncoder();
    for (const part of parts) {
      if (typeof part === "number") encoding.writeVarUint(encoder, part);
      else if (typeof part === "string") encoding.writeVarString(encoder, part);
      else encoding.writeVarUint8Array(encoder, part);
    }
    return encoding.toUint8Array(encoder);
  };
  const socket = (closed: number[]) => ({ data: { roomName: DOCUMENT_ID }, readyState: 1, send: () => 0, sendBinary: () => 0, close: (code: number) => closed.push(code) }) as unknown as ServerWebSocket<WebSocketData>;
  const idOf = (doc: Y.Doc, title: string) => [...yDocToDocument(doc).nodes.values()].find((node) => node.title === title)!.id;
  const rootOf = (doc: Y.Doc) => yDocToDocument(doc).rootId;
  const titles = (room: SyncRoom) => [...yDocToDocument(room.yDoc).nodes.values()].map((node) => node.title);

  /** The device takes its state from the room before the restart, and is offline while another device changes the room. */
  async function scenario(afterRestart: (lineageId: string) => void = () => undefined) {
    const { descriptor, start, state } = world();
    const first = start();
    const before = await first.getOrCreateRoom(descriptor);
    const lineageId = before.lineageId;
    before.yDoc.transact(() => yAddNode(before.yDoc, rootOf(before.yDoc), "Vor dem Neustart"));
    await first.persistRoom(before);
    const device = new Y.Doc();
    device.clientID = 100;
    Y.applyUpdate(device, Y.encodeStateAsUpdate(before.yDoc));
    const base = Y.encodeStateAsUpdate(device);
    await first.shutdown();
    afterRestart(lineageId);

    const room = await start().getOrCreateRoom(descriptor);
    room.yDoc.clientID = 1;
    yDeleteNode(room.yDoc, idOf(room.yDoc, "Beta"));
    yAddNode(room.yDoc, rootOf(room.yDoc), "Delta");
    yRenameNode(device, idOf(device, "Alpha"), "Offline");
    const reconnect = (claim: string | null) => {
      const closed: number[] = [];
      const ws = socket(closed);
      if (claim !== null) handleSyncMessage(room.yDoc, frame(MSG_LINEAGE, claim), ws, room);
      handleSyncMessage(room.yDoc, frame(MSG_DEVICE, "Laptop"), ws, room);
      handleSyncMessage(room.yDoc, frame(MSG_RECONCILE, "Laptop", base, Y.encodeStateAsUpdate(device)), ws, room);
      return closed;
    };
    return { room, lineageId, reconnect, state };
  }

  test("after a restart the room keeps its history id, and a device that names it is merged", async () => {
    const { room, lineageId, reconnect } = await scenario();
    expect(room.lineageId).toBe(lineageId);
    expect(reconnect(lineageId)).toEqual([]);
    expect(titles(room)).toContain("Offline");
    expect(titles(room)).toContain("Delta");
  });

  test("a device without a claim (an old client) is treated as before: refused, nothing merged", async () => {
    const { room, reconnect } = await scenario();
    expect(reconnect(null)).toEqual([4014]);
    expect(titles(room)).not.toContain("Offline");
  });

  test("if the stored history no longer fits (saved elsewhere) the room starts a new one, and the old claim does not count", async () => {
    const other = world();
    const opening = other.start();
    const first = await opening.getOrCreateRoom(other.descriptor);
    first.yDoc.transact(() => yAddNode(first.yDoc, rootOf(first.yDoc), "Eins"));
    await opening.persistRoom(first);
    const oldId = first.lineageId;
    await opening.shutdown();
    other.state.document = { ...other.state.document, storage: { ...other.state.document.storage!, version: 9 } };
    const second = await other.start().getOrCreateRoom(other.descriptor);
    expect(second.lineageId).not.toBe(oldId);
    const ws = socket([]);
    handleSyncMessage(second.yDoc, frame(MSG_LINEAGE, oldId), ws, second);
    expect(second.offline?.sharedHistory?.has(ws)).not.toBe(true);
  });
});
