/**
 * Input into a node of a late seed, typed before the server's removal of the seed arrives (#1199).
 *
 * The device opens a note whose headings carry no saved ids, so it seeds other node ids than the
 * room (#996) and connects. The server does not keep the second tree. Until its removal reaches the
 * device, the merged Y.Doc can still show the seed's nodes.
 *
 * Real `SyncProvider`, real sync server over WebSocket in this process, database mode.
 */
import { afterEach, describe, expect, test } from "bun:test";
import {
  documentToYDoc,
  parseFile,
  signSyncTicket,
  yDocToDocument,
  yRenameNode,
  yUpdateContentDiff,
  yUpdateFrontmatter,
} from "../../packages/core/src/index";
import { SyncProvider } from "../../packages/ui/src/sync/SyncProvider";
import { createMemoryOfflineStorage } from "../../packages/ui/src/sync/offline-queue";
import { createRoomManager } from "../../packages/sync/src/rooms";
import { createSyncServer } from "../../packages/sync/src/server";
import type { DocumentPersistence } from "../../packages/sync/src/persistence";
import type { SyncServerConfig } from "../../packages/sync/src/types";

const { applyUpdate } = (await import(Bun.resolveSync("yjs", new URL("../../packages/core/src", import.meta.url).pathname))) as typeof import("../../packages/core/node_modules/yjs");

type Doc = ReturnType<typeof documentToYDoc>;

const frontmatter = `---
title: Spaeter Seed
id: spaeter-seed-1
created: 2026-12-01
updated: 2026-12-01
---
`;
/** The room's note has saved ids; the file on the device has none. */
const ROOM_MARKDOWN = `${frontmatter}
# Wurzel <!-- bloommd:id=root -->

## Alpha <!-- bloommd:id=alpha -->

Text

## Beta <!-- bloommd:id=beta -->

B
`;
const DEVICE_MARKDOWN = `${frontmatter}
# Wurzel

## Alpha

Text

## Beta

B
`;
const SECRET = "test-only-sync-secret-with-enough-length";

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!();
});

async function waitFor(condition: () => boolean, timeoutMs = 3000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) return false;
    await Bun.sleep(10);
  }
  return true;
}

function startServer() {
  let current = parseFile("spaeter-seed.md", ROOM_MARKDOWN);
  const persistence: DocumentPersistence = {
    async authorize() {
      return "write";
    },
    async load() {
      return { ...current, storage: { mode: "database", documentId: "doc-1", workspaceId: "ws-1", version: 1 } };
    },
    async save(_descriptor, document) {
      current = document;
      return { ...document, storage: { mode: "database", documentId: "doc-1", workspaceId: "ws-1", version: 2 } };
    },
  };
  const config: SyncServerConfig = { baseDir: "/nonexistent", port: 0, persistDebounceMs: 20, destroyDelayMs: 5_000, syncSecret: SECRET };
  const manager = createRoomManager(config, persistence);
  const { app, websocket } = createSyncServer(manager, config);
  const server = Bun.serve({ port: 0, fetch: app.fetch, websocket });
  cleanups.push(() => server.stop(true));
  const ticket = signSyncTicket(
    { userId: "user-1", workspaceId: "ws-1", documentId: "doc-1", filename: "spaeter-seed.md", permission: "write", exp: Date.now() + 60_000 },
    SECRET,
  );
  return {
    url: `${server.url.toString().replace(/^http/, "ws").replace(/\/$/, "")}/ws/doc-1?ticket=${encodeURIComponent(ticket)}`,
    doc: () => manager.getRooms().get("doc-1")?.yDoc,
  };
}

/** What a user sees: title and content of the nodes reachable from the root entry. */
function shown(doc: Doc | undefined): string[] {
  if (!doc) return [];
  return [...yDocToDocument(doc).nodes.values()].map((node) => `${node.title}: ${node.content.trim()}`).sort();
}

/** Types a new title and new content into the shown node "Alpha"; returns the node's id. */
function typeIntoAlpha(doc: Doc): string {
  const { nodes, rootId } = yDocToDocument(doc);
  const node = [rootId, ...nodes.get(rootId)!.children].map((id) => nodes.get(id)!).find((candidate) => candidate.title.startsWith("Alpha"))!;
  yRenameNode(doc, node.id, "Alpha getippt");
  yUpdateContentDiff(doc, node.id, node.content, "Text getippt");
  return node.id;
}

const TYPED = ["Alpha getippt: Text getippt", "Beta: B", "Wurzel: "];
const RENAMED = ["Alpha: Text", "Beta: B", "Wurzel neu: "];
const UNTOUCHED = ["Alpha: Text", "Beta: B", "Wurzel: "];

/** What the store does when the root is renamed: the title of the node and of the note. */
function renameRoot(doc: Doc): string {
  const { rootId } = yDocToDocument(doc);
  doc.transact(() => {
    yRenameNode(doc, rootId, "Wurzel neu");
    yUpdateFrontmatter(doc, "title", "Wurzel neu");
  });
  return rootId;
}

/**
 * `before-connect`: before anything was exchanged. `room-state-arrived`: the room's note is here,
 * the removal of the seed is not. `both`: a title before connecting, then the content at
 * `room-state-arrived`. `seed-removed`: after the removal arrived.
 */
type Moment = "before-connect" | "room-state-arrived" | "both" | "seed-removed";

async function run(
  moment: Moment,
  shownIds: "seed" | "room",
  withOfflineQueue: boolean,
  { edit = typeIntoAlpha, expected = TYPED, server = startServer(), storage = createMemoryOfflineStorage(), thenClose = false } = {},
) {
  const Doc = documentToYDoc(parseFile("spaeter-seed.md", ROOM_MARKDOWN)).constructor as new () => Doc;
  const doc = new Doc();
  // Which of the two root entries the merged Y.Doc shows depends on the client id of the seed.
  doc.clientID = shownIds === "seed" ? 0xfffffffe : 1;
  const parsed = parseFile("spaeter-seed.md", DEVICE_MARKDOWN);
  documentToYDoc(parsed, doc);
  const nodes = doc.getMap("nodes");
  const seedIds = [...parsed.nodes.keys()];
  const seedAlpha = () => seedIds.find((id) => parsed.nodes.get(id)!.title === "Alpha")!;
  const hasSeed = () => seedIds.some((id) => nodes.has(id));

  const failures: string[] = [];
  let typedInto: string | null = null;
  const type = () => {
    typedInto = edit(doc);
    if (thenClose) internals().ws.close();
  };
  let provider: SyncProvider | null = null;
  const internals = () => provider as unknown as { ws: WebSocket; acked: boolean };
  provider = new SyncProvider({
    url: server.url,
    doc,
    resyncIntervalMs: 150,
    connectionTimeoutMs: 10_000,
    reconnectBaseDelayMs: 20,
    maxReconnectAttempts: 6,
    ...(withOfflineQueue ? { offline: { key: "k", storage, device: "Laptop", base: null } } : {}),
    onFailure: (failure) => failures.push(failure.kind),
    onStatusChange: (status) => {
      if (status !== "connected") return;
      const ws = internals().ws;
      const receive = ws.onmessage!.bind(ws);
      ws.onmessage = (event) => {
        receive(event);
        // Runs before the next message is handled.
        if ((moment === "room-state-arrived" || moment === "both") && typedInto === null && nodes.has("alpha") && hasSeed()) type();
      };
    },
  });
  cleanups.push(() => provider!.destroy());
  if (moment === "before-connect") type();
  if (moment === "both") yRenameNode(doc, seedAlpha(), "Alpha frueh");
  provider.connect();
  if (moment === "seed-removed") {
    await waitFor(() => internals().acked && nodes.has("alpha") && !hasSeed());
    type();
  }

  await waitFor(() => failures.length > 0 || (typedInto !== null && internals().acked && shown(server.doc()).join() === expected.join()));
  await Bun.sleep(100);
  return {
    typedIntoSeed: typedInto !== null && seedIds.includes(typedInto),
    result: { failures, room: shown(server.doc()), device: shown(doc) },
    title: (server.doc()?.getMap("meta").get("frontmatter") as { title?: string } | undefined)?.title,
  };
}

const KEPT = { failures: [], room: TYPED, device: TYPED };

describe("input into a node of a late seed (#1199, real SyncProvider over WebSocket)", () => {
  for (const withOfflineQueue of [false, true]) {
    const queue = withOfflineQueue ? "with offline queue" : "without offline queue";

    test(`typed into the seed node before its removal arrived: kept, ${queue}`, async () => {
      const outcome = await run("room-state-arrived", "seed", withOfflineQueue);
      expect(outcome.typedIntoSeed).toBe(true);
      expect(outcome.result).toEqual(KEPT);
    }, 20_000);

    test(`a second input into the seed node after a first one was already sent: both kept, ${queue}`, async () => {
      const outcome = await run("both", "seed", withOfflineQueue);
      expect(outcome.typedIntoSeed).toBe(true);
      expect(outcome.result).toEqual(KEPT);
    }, 20_000);

    test(`counter-check: typed into the seed node before connecting: kept, ${queue}`, async () => {
      const outcome = await run("before-connect", "seed", withOfflineQueue);
      expect(outcome.typedIntoSeed).toBe(true);
      expect(outcome.result).toEqual(KEPT);
    }, 20_000);

    test(`counter-check: same moment, the room's node ids are shown: kept, ${queue}`, async () => {
      const outcome = await run("room-state-arrived", "room", withOfflineQueue);
      expect(outcome.typedIntoSeed).toBe(false);
      expect(outcome.result).toEqual(KEPT);
    }, 20_000);

    test(`counter-check: after the removal arrived, the seed node is gone and typing is kept, ${queue}`, async () => {
      const outcome = await run("seed-removed", "seed", withOfflineQueue);
      expect(outcome.typedIntoSeed).toBe(false);
      expect(outcome.result).toEqual(KEPT);
    }, 20_000);
  }

  for (const withOfflineQueue of [false, true]) {
    const queue = withOfflineQueue ? "with offline queue" : "without offline queue";
    for (const moment of ["before-connect", "room-state-arrived"] as const) {
      test(`root renamed ${moment}: kept, ${queue} (#1211)`, async () => {
        const outcome = await run(moment, "seed", withOfflineQueue, { edit: renameRoot, expected: RENAMED });
        expect(outcome.typedIntoSeed).toBe(true);
        expect(outcome.result).toEqual({ failures: [], room: RENAMED, device: RENAMED });
        expect(outcome.title).toBe("Wurzel neu");
      }, 20_000);
    }
  }
});

/** What the offline queue of a device still holds. */
async function queued(storage: ReturnType<typeof createMemoryOfflineStorage>): Promise<string[]> {
  const record = await storage.load("k");
  const doc = new (documentToYDoc(parseFile("spaeter-seed.md", ROOM_MARKDOWN)).constructor as new () => Doc)();
  applyUpdate(doc, record!.state);
  return shown(doc);
}

/** Cases that still lose input. They pin today's behaviour; see #1211 for the decision. */
describe("late seed: known limits (#1211)", () => {
  const typeInto = (title: string) => (doc: Doc) => {
    const node = [...yDocToDocument(doc).nodes.values()].find((candidate) => candidate.title === title)!;
    yUpdateContentDiff(doc, node.id, node.content, `${title} getippt`);
    return node.id;
  };

  test("two devices type into different nodes: one is kept, the other gets document-conflict", async () => {
    const server = startServer();
    const first = await run("room-state-arrived", "seed", true, { server, edit: typeInto("Alpha"), expected: ["Alpha: Alpha getippt", "Beta: B", "Wurzel: "] });
    expect(first.result.failures).toEqual([]);
    // The second device opened the note before the first one typed.
    const storage = createMemoryOfflineStorage();
    const second = await run("before-connect", "seed", true, { server, storage, edit: typeInto("Beta") });
    expect(second.result.failures).toEqual(["document-conflict"]);
    expect(second.result.room).toEqual(["Alpha: Alpha getippt", "Beta: B", "Wurzel: "]);
    expect(await queued(storage)).toContain("Beta: Beta getippt");
  }, 20_000);

  test("socket closes right after the input, with offline queue: reported, the input stays in the queue", async () => {
    const storage = createMemoryOfflineStorage();
    const outcome = await run("room-state-arrived", "seed", true, { storage, thenClose: true });
    expect(outcome.result.failures).toEqual(["document-conflict"]);
    expect(outcome.result.room).toEqual(UNTOUCHED);
    expect(await queued(storage)).toContain("Alpha getippt: Text getippt");
  }, 20_000);

  // The web, desktop and mobile apps have a queue wherever IndexedDB is available.
  test("socket closes right after the input, without offline queue: gone without a report", async () => {
    const outcome = await run("room-state-arrived", "seed", false, { thenClose: true });
    expect(outcome.result).toEqual({ failures: [], room: UNTOUCHED, device: UNTOUCHED });
  }, 20_000);
});
