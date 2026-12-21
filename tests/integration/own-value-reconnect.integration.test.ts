/**
 * The own value stays when a foreign value wins, over a reconnect (#1099, #861).
 *
 * A device (client id 100) edits a title, but its connection only works downstream: the edit never
 * reaches the room. Another device (client id 200) renames the same node live. In Yjs the higher
 * client id wins, so the device's own document shows the foreign value and holds its own value only
 * in the change log. After a reconnect the log names the lost value: the node keeps the own value
 * and the room's value becomes a conflict copy. Without a log (control) the own value is gone.
 *
 * Real `SyncProvider` (with its offline queue), real sync server in this process, database mode
 * (ticket, permission check, no file on disk). Counterpart of the `Device` cases in
 * `packages/sync/src/shared-history.test.ts`, which write the protocol by hand.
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
// The root of the repository does not resolve `yjs`. The test loads the copy that `packages/core` resolves,
// so that there is one Yjs in the process (two copies break the checks of the constructors).
const Y = (await import(Bun.resolveSync("yjs", new URL("../../packages/core/src", import.meta.url).pathname))) as typeof import("../../packages/core/node_modules/yjs");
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


/** The room is opened by a second device (client id 200) that stays connected and edits live. */
async function openRoom(server: ReturnType<typeof startDatabaseServer>) {
  // An empty document that only receives, so that it shares the room's structures (as the app does).
  const doc = new NewDoc();
  doc.clientID = 200;
  const holder = new SyncProvider({ url: server.url, doc, resyncIntervalMs: 150, maxReconnectAttempts: 0 });
  cleanups.push(() => holder.destroy());
  holder.connect();
  await waitFor(() => holder.getStatus() === "connected" && titleOf(doc) === "Alpha", "the room's state on the other device");
  return doc;
}

const titleOf = (doc: YDoc) => yDocToDocument(doc).nodes.get("alpha")?.title;

/**
 * The device takes the room's history, connects, and then loses its upstream (the socket still
 * receives). It edits to "Eigen"; the other device renames to "Fremd" live; the foreign value wins
 * in the device's own document. Then the device reconnects.
 */
async function lostToForeignValue(server: ReturnType<typeof startDatabaseServer>, withLog: boolean) {
  const otherDoc = await openRoom(server);
  const room = server.room()!;
  const doc = new NewDoc();
  doc.clientID = 100;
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
  });
  cleanups.push(() => provider.destroy());
  provider.connect();
  await waitFor(() => provider.getStatus() === "connected", "the first connection");
  // The device is offline from here on, so its base stays where it is and its edit goes into the log.
  provider.disconnect();
  // The control run: the device lost its log (as over the cap). It is set here, because a connection resets it.
  if (!withLog) (provider as unknown as { logGone: boolean }).logGone = true;
  yRenameNode(doc, "alpha", "Eigen");
  // The other device writes live. The foreign value reaches the device's document on a path that
  // does not send the device's own edit (as `Device.receive()` in shared-history.test.ts does).
  yRenameNode(otherDoc, "alpha", "Fremd");
  await waitFor(() => server.alpha() === "Fremd", "the foreign value in the room");
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(room.yDoc, Y.encodeStateVector(doc)));
  expect(titleOf(doc)).toBe("Fremd");
  provider.connect();
  return { doc, provider, failures };
}

describe("the own value stays when a foreign value wins, real SyncProvider (#1099)", () => {
  test("with the log: the node keeps the own value, the room's value is a conflict copy", async () => {
    const server = startDatabaseServer();
    const { doc, provider, failures } = await lostToForeignValue(server, true);
    await waitFor(() => provider.getStatus() === "connected", "the second connection");
    await waitFor(() => server.alpha() === "Eigen" && titleOf(doc) === "Eigen", "the own value in room and device");
    expect({ room: server.alpha(), device: titleOf(doc), failures }).toEqual({ room: "Eigen", device: "Eigen", failures: [] });
    expect(server.copies().filter((title) => title.includes("Fremd"))).toHaveLength(1);
  }, 20_000);

  test("control, the same run without a log (as over the cap): the foreign value stays, the own value is gone", async () => {
    const server = startDatabaseServer();
    const { provider } = await lostToForeignValue(server, false);
    await waitFor(() => provider.getStatus() === "connected", "the second connection");
    await Bun.sleep(500);
    // Pinned on purpose: this is the limit the log removes.
    expect(server.alpha()).toBe("Fremd");
    expect(server.copies()).toEqual([]);
  }, 20_000);
});
