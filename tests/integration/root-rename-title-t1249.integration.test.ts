/**
 * Rename of the root of a cloud note with slow server answers: the note's title follows (#1249).
 *
 * Real store and `SyncProvider`, real sync server over WebSocket in this process, database mode,
 * slow server (load and save delayed). The client does what the apps do for a root rename: set root
 * node and frontmatter title, leave the room, save the title itself when the room has not answered
 * the handshake yet (an open socket is not enough), rename through the sync server, join again.
 */
import { afterEach, describe, expect, test } from "bun:test";
import {
  documentToYDoc,
  parseFile,
  signSyncTicket,
  yDocToDocument,
} from "../../packages/core/src/index";
import { waitForStoredTitle } from "../../packages/ui/src/utils/wait-for-stored-title";
import { createMemoryOfflineStorage } from "../../packages/ui/src/sync/offline-queue";
import { setOfflineStorageForTests, useMindMapStore } from "../../packages/ui/src/hooks/useMindMapStore";
import { createRoomManager } from "../../packages/sync/src/rooms";
import { createSyncServer } from "../../packages/sync/src/server";
import type { DocumentPersistence } from "../../packages/sync/src/persistence";
import type { RoomDescriptor, SyncServerConfig } from "../../packages/sync/src/types";

type Doc = ReturnType<typeof documentToYDoc>;

const MARKDOWN = `---
title: Alte Wurzel
id: wurzel-1
created: 2026-12-01
updated: 2026-12-01
---

# Alte Wurzel <!-- bloommd:id=root -->

## Alpha <!-- bloommd:id=alpha -->

Text
`;
const SECRET = "test-only-sync-secret-with-enough-length";

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!();
});

async function waitFor(condition: () => boolean, timeoutMs = 4000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) return false;
    await Bun.sleep(10);
  }
  return true;
}

interface Delays {
  load: number;
  save: number;
}

function startServer(delays: Delays) {
  let current = parseFile("alte-wurzel.md", MARKDOWN);
  let filename = "alte-wurzel.md";
  let version = 1;
  const storage = () => ({ mode: "database" as const, documentId: "doc-1", workspaceId: "ws-1", version });
  const persistence: DocumentPersistence = {
    async authorize() {
      return "write";
    },
    async load() {
      await Bun.sleep(delays.load);
      return { ...current, storage: storage() };
    },
    async save(_descriptor, document) {
      await Bun.sleep(delays.save);
      current = document;
      version += 1;
      return { ...document, storage: storage() };
    },
    async rename(_descriptor, newFilename) {
      filename = newFilename;
      version += 1;
      return { documentId: "doc-1", filename, version };
    },
  };
  const config: SyncServerConfig = { baseDir: "/nonexistent", port: 0, persistDebounceMs: 20, destroyDelayMs: 5_000, syncSecret: SECRET };
  const manager = createRoomManager(config, persistence);
  const { app, websocket } = createSyncServer(manager, config);
  const server = Bun.serve({ port: 0, fetch: app.fetch, websocket });
  cleanups.push(() => server.stop(true));
  const urlFor = (name: string) => {
    const ticket = signSyncTicket(
      { userId: "user-1", workspaceId: "ws-1", documentId: "doc-1", filename: name, permission: "write", exp: Date.now() + 60_000 },
      SECRET,
    );
    return `${server.url.toString().replace(/^http/, "ws").replace(/\/$/, "")}/ws/doc-1?ticket=${encodeURIComponent(ticket)}`;
  };
  const descriptor = (name: string): RoomDescriptor => ({ key: "doc-1", filename: name, workspaceId: "ws-1", documentId: "doc-1", userId: "user-1", permission: "write" });
  return {
    urlFor,
    manager,
    /** PATCH /api/mindmaps/:filename of the web app, as far as the sync server sees it. */
    rename: (from: string, to: string) => manager.renameDocument(descriptor(from), to, version),
    /** PUT /api/mindmaps/:filename: the app saves the title itself when no room takes it. */
    put: async (doc: Doc) => {
      await Bun.sleep(delays.save);
      current = { ...yDocToDocument(doc), filePath: current.filePath };
      version += 1;
    },
    stored: () => ({ filename, title: current.frontmatter.title, root: current.nodes.get(current.rootId)?.title }),
    room: () => manager.getRooms().get("doc-1")?.yDoc,
  };
}

function titles(doc: Doc | undefined) {
  if (!doc) return null;
  const shown = yDocToDocument(doc);
  return { title: shown.frontmatter.title, root: shown.nodes.get(shown.rootId)?.title };
}

/** The same with the real store: ticket, offline queue and base come from `connectSyncUrl` as in the app. */
async function runStore(moment: "connected" | "opened" | "joining", delays: Delays, names: string[], withOfflineQueue: boolean) {
  const server = startServer(delays);
  setOfflineStorageForTests(withOfflineQueue ? createMemoryOfflineStorage() : null);
  cleanups.push(() => setOfflineStorageForTests(undefined));
  const store = () => useMindMapStore.getState();
  const parsed = parseFile("alte-wurzel.md", MARKDOWN);
  store().setDocument({ ...parsed, storage: { mode: "database", documentId: "doc-1", workspaceId: "ws-1", version: 1 } });
  cleanups.push(() => {
    void store().disconnectSync();
    store().setDocument(null);
  });
  store().connectSyncUrl(server.urlFor("alte-wurzel.md"));
  const provider = () => store().syncProvider as unknown as { acked: boolean } | null;
  if (moment === "connected") await waitFor(() => provider()?.acked === true);
  // The socket is open (status "connected"), the server has not answered the handshake yet.
  if (moment === "opened") await waitFor(() => store().syncStatus === "connected");

  let filename = "alte-wurzel.md";
  const errors: string[] = [];
  for (const name of names) {
    store().renameNode(store().document!.rootId, name);
    // As the apps decide: only a room that answered the handshake holds the title.
    const left = await store().disconnectSync();
    const roomHasTitle = left === "acknowledged"
      || (left === "sent" && await waitForStoredTitle(async () => server.stored().title, name));
    if (!roomHasTitle) await server.put(store().yDoc!);
    const target = `${name.toLowerCase().replace(/\W+/g, "-")}.md`;
    try {
      await server.rename(filename, target);
      filename = target;
    } catch (error) {
      errors.push(error instanceof Error ? error.constructor.name : String(error));
    }
    store().connectSyncUrl(server.urlFor(filename));
    await waitFor(() => provider()?.acked === true);
  }
  const last = names[names.length - 1]!;
  await waitFor(() => server.stored().title === last && server.stored().root === last, 1500);
  await Bun.sleep(150);
  const shown = store().document!;
  return { errors, stored: server.stored(), room: titles(server.room()), client: { title: shown.frontmatter.title, root: shown.nodes.get(shown.rootId)?.title } };
}

describe("root rename with the store: the title of the note follows (#1249)", () => {
  for (const withOfflineQueue of [false, true]) {
    for (const delays of [{ load: 0, save: 0 }, { load: 300, save: 150 }]) {
      for (const moment of ["connected", "opened", "joining"] as const) {
        test(`${moment}, load ${delays.load} ms, save ${delays.save} ms, offline queue ${withOfflineQueue}`, async () => {
          const result = await runStore(moment, delays, ["Neue Wurzel"], withOfflineQueue);
          expect(result.errors).toEqual([]);
          expect(result.stored).toMatchObject({ title: "Neue Wurzel", root: "Neue Wurzel" });
          expect(result.client).toEqual({ title: "Neue Wurzel", root: "Neue Wurzel" });
        }, 20_000);
      }
    }
  }
});

describe("root rename with slow answers: more cases (#1249)", () => {
  test("an open socket is not an acknowledged room: the handshake answer decides", async () => {
    const server = startServer({ load: 300, save: 0 });
    setOfflineStorageForTests(null);
    cleanups.push(() => setOfflineStorageForTests(undefined));
    const store = () => useMindMapStore.getState();
    store().setDocument({ ...parseFile("alte-wurzel.md", MARKDOWN), storage: { mode: "database", documentId: "doc-1", workspaceId: "ws-1", version: 1 } });
    cleanups.push(() => {
      void store().disconnectSync();
      store().setDocument(null);
    });
    store().connectSyncUrl(server.urlFor("alte-wurzel.md"));
    expect(await waitFor(() => store().syncStatus === "connected")).toBe(true);
    expect(store().syncProvider?.isAcknowledged()).toBe(false);
    expect(await waitFor(() => store().syncProvider?.isAcknowledged() === true)).toBe(true);
  }, 20_000);

  for (const withOfflineQueue of [false, true]) {
    for (const moment of ["connected", "opened"] as const) {
      test(`renamed twice in a row, slow server, ${moment}, offline queue ${withOfflineQueue}: the last name wins`, async () => {
        const result = await runStore(moment, { load: 300, save: 150 }, ["Erster Name", "Zweiter Name"], withOfflineQueue);
        expect(result.errors).toEqual([]);
        expect(result.stored).toMatchObject({ filename: "zweiter-name.md", title: "Zweiter Name", root: "Zweiter Name" });
        expect(result.client).toEqual({ title: "Zweiter Name", root: "Zweiter Name" });
      }, 30_000);
    }
  }
});
