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
} from "../../packages/core/src/index";
import { SyncProvider } from "../../packages/ui/src/sync/SyncProvider";
import { createMemoryOfflineStorage } from "../../packages/ui/src/sync/offline-queue";
import { createRoomManager } from "../../packages/sync/src/rooms";
import { createSyncServer } from "../../packages/sync/src/server";
import type { DocumentPersistence } from "../../packages/sync/src/persistence";
import type { SyncServerConfig } from "../../packages/sync/src/types";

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
`;
const DEVICE_MARKDOWN = `${frontmatter}
# Wurzel

## Alpha

Text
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

const TYPED = ["Alpha getippt: Text getippt", "Wurzel: "];

/**
 * `before-connect`: before anything was exchanged. `room-state-arrived`: the room's note is here,
 * the removal of the seed is not. `both`: a title before connecting, then the content at
 * `room-state-arrived`. `seed-removed`: after the removal arrived.
 */
type Moment = "before-connect" | "room-state-arrived" | "both" | "seed-removed";

async function run(moment: Moment, shownIds: "seed" | "room", withOfflineQueue: boolean) {
  const server = startServer();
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
    typedInto = typeIntoAlpha(doc);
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
    ...(withOfflineQueue ? { offline: { key: "k", storage: createMemoryOfflineStorage(), device: "Laptop", base: null } } : {}),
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

  await waitFor(() => failures.length > 0 || (typedInto !== null && internals().acked && shown(server.doc()).join() === TYPED.join()));
  await Bun.sleep(100);
  return {
    typedIntoSeed: typedInto !== null && seedIds.includes(typedInto),
    result: { failures, room: shown(server.doc()), device: shown(doc) },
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
});
