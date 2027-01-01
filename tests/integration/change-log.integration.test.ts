/**
 * The device sends its change log, the server uses it (#1099, #861).
 *
 * A device edits a title, the edit reaches the room, but the answer never reaches the device (the
 * connection ends). Offline it takes the edit back. Without the log the device cannot tell the
 * server that the room's value is the one it changed, so the take-back is lost and the room keeps
 * the edit. With the log the take-back counts.
 *
 * Real `SyncProvider` (with its offline queue), real sync server in this process, database mode
 * (ticket, permission check, no file on disk). The room is opened by a second device that stays
 * connected, because a room without clients is closed and gets a new history id.
 */
import { afterEach, describe, expect, test } from "bun:test";
import {
  documentToYDoc,
  listConflictCopies,
  parseFile,
  signSyncTicket,
  yDocToDocument,
  yRenameNode,
} from "../../packages/core/src/index";
import { readFileSync } from "node:fs";
import { SyncProvider } from "../../packages/ui/src/sync/SyncProvider";
import { createMemoryOfflineStorage } from "../../packages/ui/src/sync/offline-queue";
import {
  MAX_RECONCILE_LOG_BYTES as UI_MAX_RECONCILE_LOG_BYTES,
  MAX_RECONCILE_LOG_ENTRIES as UI_MAX_RECONCILE_LOG_ENTRIES,
  RECONCILE_FRAME_BUDGET_BYTES,
} from "../../packages/ui/src/sync/types";
import { createRoomManager } from "../../packages/sync/src/rooms";
import { createSyncServer } from "../../packages/sync/src/server";
import { MAX_RECONCILE_LOG_BYTES, MAX_RECONCILE_LOG_ENTRIES } from "../../packages/sync/src/reconcile-log";
import type { DocumentPersistence } from "../../packages/sync/src/persistence";
import type { SyncServerConfig } from "../../packages/sync/src/types";

const MARKDOWN = `---
title: Protokoll
id: protokoll-1
created: 2026-12-01
updated: 2026-12-01
---

# Wurzel <!-- bloommd:id=root -->

## Alpha <!-- bloommd:id=alpha -->

## Beta <!-- bloommd:id=beta -->
`;
const SECRET = "test-only-sync-secret-with-enough-length";

// The root of the repository does not resolve `yjs`; the constructor of any document is `Y.Doc`.
type YDoc = ReturnType<typeof documentToYDoc>;
const NewDoc = documentToYDoc(parseFile("protokoll.md", MARKDOWN)).constructor as new () => YDoc;

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!();
});

async function waitFor(condition: () => boolean, what: string, timeoutMs = 4000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await Bun.sleep(10);
  }
}

function startDatabaseServer() {
  const stored = parseFile("protokoll.md", MARKDOWN);
  const persistence: DocumentPersistence = {
    async authorize() {
      return "write";
    },
    async load() {
      return { ...stored, storage: { mode: "database", documentId: "doc-1", workspaceId: "ws-1", version: 1 } };
    },
    async save(_descriptor, document) {
      return { ...document, storage: { mode: "database", documentId: "doc-1", workspaceId: "ws-1", version: 2 } };
    },
  };
  const config: SyncServerConfig = { baseDir: "/nonexistent", port: 0, persistDebounceMs: 20, destroyDelayMs: 20, syncSecret: SECRET };
  const manager = createRoomManager(config, persistence);
  const { app, websocket } = createSyncServer(manager, config);
  const server = Bun.serve({ port: 0, fetch: app.fetch, websocket });
  cleanups.push(() => server.stop(true));
  const base = server.url.toString().replace(/^http/, "ws").replace(/\/$/, "");
  const ticket = signSyncTicket(
    { userId: "user-1", workspaceId: "ws-1", documentId: "doc-1", filename: "protokoll.md", permission: "write", exp: Date.now() + 60_000 },
    SECRET,
  );
  const room = () => manager.getRooms().get("doc-1");
  return {
    url: `${base}/ws/doc-1?ticket=${encodeURIComponent(ticket)}`,
    room,
    alpha: () => {
      const current = room();
      return current ? yDocToDocument(current.yDoc).nodes.get("alpha")?.title : undefined;
    },
    copies: () => {
      const current = room();
      return current ? listConflictCopies(yDocToDocument(current.yDoc)).map((copy) => copy.title) : [];
    },
  };
}

/** Another device holds the room open. */
async function openRoom(server: ReturnType<typeof startDatabaseServer>) {
  const holder = new SyncProvider({ url: server.url, doc: documentToYDoc(parseFile("protokoll.md", MARKDOWN)), resyncIntervalMs: 150, maxReconnectAttempts: 0 });
  cleanups.push(() => holder.destroy());
  holder.connect();
  await waitFor(() => holder.getStatus() === "connected" && server.room() !== undefined, "the room");
}

/**
 * The device takes the room's history (as the app does with the state the sync server hands out),
 * edits `Alpha` to `Beta` before it connects, and connects. Everything the server sends back is
 * dropped, so the device never learns that the edit arrived. Then it takes the edit back offline.
 */
async function lostAnswerThenTakeBack(server: ReturnType<typeof startDatabaseServer>, withLog: boolean) {
  await openRoom(server);
  const room = server.room()!;
  // The device takes the room's history: an empty document that only receives, as the app does.
  const doc = new NewDoc();
  const taking = new SyncProvider({ url: server.url, doc, resyncIntervalMs: 150, maxReconnectAttempts: 0 });
  taking.connect();
  await waitFor(() => titleOf(doc) === "Alpha", "the room's state on the device");
  taking.destroy();
  const failures: string[] = [];
  const provider = new SyncProvider({
    url: server.url,
    doc,
    lineageId: room.lineageId,
    resyncIntervalMs: 150,
    connectionTimeoutMs: 10_000,
    maxReconnectAttempts: 0,
    offline: { key: "k", storage: createMemoryOfflineStorage(), device: "Laptop", base: null },
    onFailure: (failure) => failures.push(failure.kind),
    onStatusChange: (status) => {
      if (status !== "connected") return;
      // The answer is lost: from the first frame on, nothing the server sends is read.
      const socket = (provider as unknown as { ws: { onmessage: unknown } }).ws;
      socket.onmessage = () => undefined;
    },
  });
  cleanups.push(() => provider.destroy());
  // The control run: the same device and the same claim, but it lost its log (as over the cap).
  if (!withLog) (provider as unknown as { logGone: boolean }).logGone = true;
  yRenameNode(doc, "alpha", "Beta");
  provider.connect();
  await waitFor(() => server.alpha() === "Beta", "the edit in the room");
  // The connection ends without an answer; the edit is still unconfirmed on the device.
  provider.disconnect();
  yRenameNode(doc, "alpha", "Alpha");
  provider.connect();
  return { doc, provider, failures };
}

const titleOf = (doc: YDoc) => yDocToDocument(doc).nodes.get("alpha")?.title;

describe("the change log of the device against the real server (#1099)", () => {
  test("the limit of the log is the same in the client and on the server", () => {
    expect(UI_MAX_RECONCILE_LOG_BYTES).toBe(MAX_RECONCILE_LOG_BYTES);
    expect(UI_MAX_RECONCILE_LOG_ENTRIES).toBe(MAX_RECONCILE_LOG_ENTRIES);
  });

  test("the frame budget of the device equals the default message limit of the server", () => {
    // The server entry point starts a server when imported, so its default is read from the source line.
    const source = readFileSync(new URL("../../packages/sync/src/index.ts", import.meta.url), "utf8");
    const match = source.match(/maxMessageBytes:\s*parseInt\(process\.env\.SYNC_MAX_MESSAGE_BYTES \|\| String\(([\d\s*]+)\), 10\)/);
    // If the server entry point changes its default line, this fails here and says what to adapt.
    if (!match) throw new Error("maxMessageBytes default not found in packages/sync/src/index.ts: adapt the pattern in this test");
    const serverDefault = match![1]!.split("*").reduce((product, factor) => product * Number(factor.trim()), 1);
    expect(serverDefault).toBe(1024 * 1024);
    expect(RECONCILE_FRAME_BUDGET_BYTES).toBe(serverDefault);
  });

  test("answer lost, taken back offline: the room has Alpha, no conflict copy", async () => {
    const server = startDatabaseServer();
    const { doc, provider, failures } = await lostAnswerThenTakeBack(server, true);
    await waitFor(() => provider.getStatus() === "connected", "the second connection");
    await waitFor(() => server.alpha() === "Alpha" && titleOf(doc) === "Alpha", "the take-back in room and device");
    expect({ room: server.alpha(), device: titleOf(doc), copies: server.copies(), failures }).toEqual({ room: "Alpha", device: "Alpha", copies: [], failures: [] });
  }, 20_000);

  test("control, the same run without a log (as over the cap): the take-back is lost, as before the log", async () => {
    const server = startDatabaseServer();
    const { provider } = await lostAnswerThenTakeBack(server, false);
    await waitFor(() => provider.getStatus() === "connected", "the second connection");
    // Pinned on purpose: this is the limit the log removes. The room keeps the edit.
    await Bun.sleep(500);
    expect(server.alpha()).toBe("Beta");
  }, 20_000);
});
