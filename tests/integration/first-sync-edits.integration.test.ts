/**
 * Edits made on a freshly opened note before the first sync must reach the room (#861).
 *
 * Room and device both build the note from the same Markdown, so the two Yjs histories carry
 * different client ids although content and node ids are equal. A rename and a new node typed
 * before the first exchange must not be put back by the handshake guard of the server.
 *
 * Real `SyncProvider`, real sync server in this process, database mode (ticket, permission check,
 * no file on disk). Each case runs several times: the loss in the ticket was timing dependent.
 */
import { afterEach, describe, expect, test } from "bun:test";
import {
  documentToYDoc,
  parseFile,
  signSyncTicket,
  yAddNode,
  yDocToDocument,
  yRenameNode,
} from "../../packages/core/src/index";
import { SyncProvider } from "../../packages/ui/src/sync/SyncProvider";
import { createMemoryOfflineStorage } from "../../packages/ui/src/sync/offline-queue";
import { createRoomManager } from "../../packages/sync/src/rooms";
import { createSyncServer } from "../../packages/sync/src/server";
import type { DocumentPersistence } from "../../packages/sync/src/persistence";
import type { SyncServerConfig } from "../../packages/sync/src/types";

const MARKDOWN = `---
title: Erster Abgleich
id: erster-abgleich-1
created: 2026-12-01
updated: 2026-12-01
---

# Wurzel <!-- bloommd:id=root -->

## Alpha <!-- bloommd:id=alpha -->

## Beta <!-- bloommd:id=beta -->
`;
const SECRET = "test-only-sync-secret-with-enough-length";
const RUNS = 5;
const EDITED = ["Alpha umbenannt", "Beta", "Neuer Knoten", "Wurzel"];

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
  const stored = parseFile("erster-abgleich.md", MARKDOWN);
  const saved: string[][] = [];
  const persistence: DocumentPersistence = {
    async authorize() {
      return "write";
    },
    async load() {
      return { ...stored, storage: { mode: "database", documentId: "doc-1", workspaceId: "ws-1", version: 1 } };
    },
    async save(_descriptor, document) {
      saved.push([...document.nodes.values()].map((node) => node.title).sort());
      return { ...document, storage: { mode: "database", documentId: "doc-1", workspaceId: "ws-1", version: 1 + saved.length } };
    },
  };
  const config: SyncServerConfig = {
    baseDir: "/nonexistent",
    port: 0,
    persistDebounceMs: 20,
    destroyDelayMs: 20,
    syncSecret: SECRET,
  };
  const manager = createRoomManager(config, persistence);
  const { app, websocket } = createSyncServer(manager, config);
  const server = Bun.serve({ port: 0, fetch: app.fetch, websocket });
  cleanups.push(() => server.stop(true));
  const base = server.url.toString().replace(/^http/, "ws").replace(/\/$/, "");
  const ticket = signSyncTicket(
    { userId: "user-1", workspaceId: "ws-1", documentId: "doc-1", filename: "erster-abgleich.md", permission: "write", exp: Date.now() + 60_000 },
    SECRET,
  );
  return {
    url: `${base}/ws/doc-1?ticket=${encodeURIComponent(ticket)}`,
    saved,
    roomTitles: () => {
      const room = manager.getRooms().get("doc-1");
      return room ? [...yDocToDocument(room.yDoc).nodes.values()].map((node) => node.title).sort() : [];
    },
  };
}

async function openAndEditBeforeFirstSync(withOfflineQueue: boolean) {
  const server = startDatabaseServer();
  // The device builds its own Yjs document from the note, like the app does on open.
  const doc = documentToYDoc(parseFile("erster-abgleich.md", MARKDOWN));
  const provider = new SyncProvider({
    url: server.url,
    doc,
    resyncIntervalMs: 150,
    connectionTimeoutMs: 10_000,
    maxReconnectAttempts: 0,
    ...(withOfflineQueue
      ? { offline: { key: "k", storage: createMemoryOfflineStorage(), device: "Laptop", base: null } }
      : {}),
  });
  cleanups.push(() => provider.destroy());
  // Typed before the socket is open, so before the first exchange.
  yRenameNode(doc, "alpha", "Alpha umbenannt");
  yAddNode(doc, "root", "Neuer Knoten");
  provider.connect();
  await waitFor(() => provider.getStatus() === "connected", "the connection");
  await Bun.sleep(400);
  return { server, doc };
}

const titlesOf = (doc: Parameters<typeof yDocToDocument>[0]) =>
  [...yDocToDocument(doc).nodes.values()].map((node) => node.title).sort();

describe("edits before the first sync (database mode, real SyncProvider)", () => {
  for (const withOfflineQueue of [false, true]) {
    test(`rename and new node survive, ${withOfflineQueue ? "with" : "without"} offline queue (${RUNS} runs)`, async () => {
      for (let run = 1; run <= RUNS; run += 1) {
        const { server, doc } = await openAndEditBeforeFirstSync(withOfflineQueue);
        expect({ run, room: server.roomTitles() }).toEqual({ run, room: EDITED });
        expect({ run, device: titlesOf(doc) }).toEqual({ run, device: EDITED });
        await waitFor(() => server.saved.some((titles) => titles.join("|") === EDITED.join("|")), "the save");
        while (cleanups.length > 0) cleanups.pop()!();
      }
    }, 60_000);
  }
});
