/**
 * Input typed into a half-open connection (#1592): the socket looks open, nothing arrives.
 *
 * After the reconnect the input is on the server, or the device says that the note no longer shows
 * it. Real `SyncProvider`, real sync server in this process, database mode. A TCP proxy between the
 * two drops every byte without closing, then cuts the connection. A server restart behind the dead
 * connection gives the room a new history id.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { connect, createServer, type Socket } from "node:net";
import { documentToYDoc, parseFile, signSyncTicket, yDocToDocument, yRenameNode } from "../../packages/core/src/index";
import { SyncProvider } from "../../packages/ui/src/sync/SyncProvider";
import { createMemoryOfflineStorage } from "../../packages/ui/src/sync/offline-queue";
import { createRoomManager } from "../../packages/sync/src/rooms";
import { createSyncServer } from "../../packages/sync/src/server";
import type { LineageStore, RoomLineage } from "../../packages/sync/src/lineage";
import type { DocumentPersistence } from "../../packages/sync/src/persistence";
import type { SyncServerConfig } from "../../packages/sync/src/types";

const MARKDOWN = `---
title: Halb offen
id: halb-offen-1
created: 2026-12-01
updated: 2026-12-01
---

# Wurzel <!-- bloommd:id=root -->

## Alpha <!-- bloommd:id=alpha -->
`;
const SECRET = "test-only-sync-secret-with-enough-length";

// The root of the repository does not resolve `yjs`; the constructor of any document is `Y.Doc`.
type YDoc = ReturnType<typeof documentToYDoc>;
const NewDoc = documentToYDoc(parseFile("h.md", MARKDOWN)).constructor as new () => YDoc;

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()!();
});

async function waitFor(condition: () => boolean, what: string, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await Bun.sleep(10);
  }
}

async function startSetup() {
  let stored = parseFile("h.md", MARKDOWN);
  let version = 1;
  const storage = () => ({ mode: "database" as const, documentId: "doc-1", workspaceId: "ws-1", version });
  const persistence: DocumentPersistence = {
    async authorize() {
      return "write";
    },
    async load() {
      return { ...stored, storage: storage() };
    },
    async save(_descriptor, document) {
      stored = document;
      version += 1;
      return { ...document, storage: storage() };
    },
  };
  const histories = new Map<string, RoomLineage>();
  const lineageStore: LineageStore = {
    versioned: true,
    async save(key, lineage) {
      histories.set(key, lineage);
    },
    async load(key) {
      return histories.get(key) ?? null;
    },
    async remove(key) {
      histories.delete(key);
    },
    async move() {},
  };
  const config: SyncServerConfig = { baseDir: "/nonexistent", port: 0, persistDebounceMs: 20, destroyDelayMs: 20, syncSecret: SECRET };
  const start = () => {
    const manager = createRoomManager({ ...config, lineageStore }, persistence);
    const { app, websocket } = createSyncServer(manager, config);
    return { manager, server: Bun.serve({ port: 0, fetch: app.fetch, websocket }) };
  };
  let current = start();
  let dead = false;
  const sockets = new Set<Socket>();
  const proxy = createServer((client) => {
    const upstream = connect(current.server.port!, "127.0.0.1");
    for (const [from, to] of [[client, upstream], [upstream, client]] as const) {
      sockets.add(from);
      from.on("data", (data) => {
        if (!dead) to.write(data);
      });
      from.on("error", () => {});
      from.on("close", () => {
        if (!dead) to.destroy();
      });
    }
  });
  await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve));
  const cut = () => {
    for (const socket of sockets) socket.destroy();
    sockets.clear();
  };
  cleanups.push(() => {
    cut();
    proxy.close();
    current.server.stop(true);
  });
  const ticket = signSyncTicket(
    { userId: "user-1", workspaceId: "ws-1", documentId: "doc-1", filename: "h.md", permission: "write", exp: Date.now() + 60_000 },
    SECRET,
  );
  const url = `ws://127.0.0.1:${(proxy.address() as { port: number }).port}/ws/doc-1?ticket=${encodeURIComponent(ticket)}`;
  const room = () => current.manager.getRooms().get("doc-1");
  return {
    url,
    room,
    serverTitle: () => {
      const open = room();
      return open ? yDocToDocument(open.yDoc).nodes.get("alpha")?.title : undefined;
    },
    goDead: () => {
      dead = true;
    },
    /** Ends the dead connection; with `restart` the server was replaced behind it. */
    async comeBack(restart: "none" | "same-history" | "new-history") {
      if (restart !== "none") {
        current.server.stop(true);
        await current.manager.shutdown();
        if (restart === "new-history") histories.clear();
        current = start();
      }
      cut();
      dead = false;
    },
  };
}

async function run(withHistory: boolean, restart: "none" | "same-history" | "new-history", typeWhileDead: boolean) {
  const setup = await startSetup();
  const doc = new NewDoc();
  const taking = new SyncProvider({ url: setup.url, doc, maxReconnectAttempts: 0 });
  taking.connect();
  await waitFor(() => yDocToDocument(doc).nodes.has("alpha"), "the room's state on the device");
  const lineageId = setup.room()!.lineageId;
  const dropped: string[][] = [];
  const provider = new SyncProvider({
    url: setup.url,
    doc,
    ...(withHistory ? { lineageId } : {}),
    reconnectBaseDelayMs: 50,
    maxReconnectAttempts: 20,
    offline: { key: "k", storage: createMemoryOfflineStorage(), device: "Laptop", saveDebounceMs: 10 },
    onEditsDropped: (titles) => dropped.push(titles),
  });
  cleanups.push(() => provider.destroy());
  provider.connect();
  await waitFor(() => provider.isSynced(), "the first sync");
  taking.destroy();
  // An edit that arrives: the room is saved, so its history is kept over a restart.
  yRenameNode(doc, "alpha", "Vorher");
  await waitFor(() => setup.serverTitle() === "Vorher", "the first edit in the room");
  await Bun.sleep(100);

  if (typeWhileDead) {
    setup.goDead();
    yRenameNode(doc, "alpha", "Ins Leere");
    await Bun.sleep(50);
    expect(provider.getStatus()).toBe("connected");
  } else {
    setup.goDead();
  }
  await setup.comeBack(restart);
  await waitFor(() => provider.getStatus() !== "connected", "the cut");
  await waitFor(() => provider.isSynced(), "the reconnect");
  await Bun.sleep(300);
  return { device: yDocToDocument(doc).nodes.get("alpha")!.title, server: setup.serverTitle(), dropped };
}

describe("input typed into a half-open connection (#1592)", () => {
  for (const [label, withHistory, restart] of [
    ["the device names the history, the room has a new one", true, "new-history"],
    ["the device names no history, same server", false, "none"],
    ["the device names no history, restarted server", false, "same-history"],
  ] as const) {
    test(`is reported when the note no longer shows it: ${label}`, async () => {
      const result = await run(withHistory, restart, true);
      // Not sent again (#861): the server does not have it, and the device says so once.
      expect(result.server).toBe("Vorher");
      expect(result.device).toBe("Vorher");
      expect(result.dropped).toEqual([["Ins Leere"]]);
    }, 20_000);
  }

  for (const restart of ["none", "same-history"] as const) {
    test(`arrives without a message with a shared history, restart: ${restart}`, async () => {
      const result = await run(true, restart, true);
      expect(result.server).toBe("Ins Leere");
      expect(result.dropped).toEqual([]);
    }, 20_000);
  }

  for (const withHistory of [true, false]) {
    test(`no message after a dropped connection without unanswered input, history: ${withHistory}`, async () => {
      const result = await run(withHistory, "new-history", false);
      expect(result.server).toBe("Vorher");
      expect(result.dropped).toEqual([]);
    }, 20_000);
  }
});
