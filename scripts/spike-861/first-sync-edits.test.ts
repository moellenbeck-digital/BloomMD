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
  listConflictCopies,
  parseFile,
  signSyncTicket,
  yAddNode,
  yDocToDocument,
  yRenameNode,
} from "../../packages/core/src/index";
import { SyncProvider } from "../../packages/ui/src/sync/SyncProvider";
import { whenEditable } from "./whenEditable";
import { createMemoryOfflineStorage, docFromRecord } from "../../packages/ui/src/sync/offline-queue";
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
  // A room that is opened again loads what was saved last, not the note the test started with.
  let current = stored;
  const persistence: DocumentPersistence = {
    async authorize() {
      return "write";
    },
    async load() {
      return { ...current, storage: { mode: "database", documentId: "doc-1", workspaceId: "ws-1", version: 1 } };
    },
    async save(_descriptor, document) {
      saved.push([...document.nodes.values()].map((node) => node.title).sort());
      current = document;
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
    doc: () => manager.getRooms().get("doc-1")!.yDoc,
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
  whenEditable(provider, () => {
    yRenameNode(doc, "alpha", "Alpha umbenannt");
    yAddNode(doc, "root", "Neuer Knoten");
  });
  provider.connect();
  await waitFor(() => provider.getStatus() === "connected", "the connection");
  // Room, device and the saved note all show the edits; the handshake has been answered by then.
  await waitFor(
    () => server.roomTitles().join("|") === EDITED.join("|") && titlesOf(doc).join("|") === EDITED.join("|"),
    "the edits in room and device",
  );
  await waitFor(() => server.saved.some((titles) => titles.join("|") === EDITED.join("|")), "the save");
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
        while (cleanups.length > 0) cleanups.pop()!();
      }
    }, 60_000);
  }
});

const ORIGINAL = ["Alpha", "Beta", "Wurzel"];
const FOREIGN_MARKDOWN = MARKDOWN
  .replace("bloommd:id=root", "bloommd:id=fremd-wurzel")
  .replace("bloommd:id=alpha", "bloommd:id=fremd-alpha")
  .replace("bloommd:id=beta", "bloommd:id=fremd-beta");

describe("first sync without a local queue: base from the start state (#861)", () => {
  test("a note that is empty at the start and filled after open, with a drop before the first answer, connects again without close 4014", async () => {
    const server = startDatabaseServer();
    // Obsidian and the store open the document empty and fill it once the socket is open.
    // The root of the repository does not resolve `yjs`; the constructor of any document is `Y.Doc`.
    const Doc = documentToYDoc(parseFile("erster-abgleich.md", MARKDOWN)).constructor as new () => ReturnType<typeof documentToYDoc>;
    const doc = new Doc();
    const failures: string[] = [];
    let connections = 0;
    let provider: SyncProvider | null = null;
    provider = new SyncProvider({
      url: server.url,
      doc,
      resyncIntervalMs: 150,
      connectionTimeoutMs: 10_000,
      reconnectBaseDelayMs: 20,
      maxReconnectAttempts: 6,
      onFailure: (failure) => failures.push(failure.kind),
      onStatusChange: (status) => {
        if (status !== "connected") return;
        connections += 1;
        if (connections > 1) return;
        documentToYDoc(parseFile("erster-abgleich.md", MARKDOWN), doc);
        // The connection ends before the server answered anything.
        (provider as unknown as { ws: WebSocket }).ws.close();
      },
    });
    cleanups.push(() => provider!.destroy());
    provider.connect();
    await waitFor(() => connections >= 2 || failures.length > 0, "the second connection");
    await waitFor(() => server.roomTitles().join("|") === ORIGINAL.join("|") && titlesOf(doc).join("|") === ORIGINAL.join("|"), "the content in room and device");
    expect({ failures, status: provider.getStatus(), connections }).toEqual({ failures: [], status: "connected", connections: 2 });
  }, 20_000);

  /** A device whose Y.Doc carries other node ids than the room, with a rename typed before the first sync. */
  function openForeign() {
    const server = startDatabaseServer();
    const doc = documentToYDoc(parseFile("erster-abgleich.md", FOREIGN_MARKDOWN));
    const failures: string[] = [];
    const statuses: string[] = [];
    const provider = new SyncProvider({
      url: server.url,
      doc,
      resyncIntervalMs: 150,
      connectionTimeoutMs: 10_000,
      reconnectBaseDelayMs: 20,
      maxReconnectAttempts: 6,
      onFailure: (failure) => failures.push(failure.kind),
      onStatusChange: (status) => statuses.push(status),
    });
    cleanups.push(() => provider.destroy());
    whenEditable(provider, () => yRenameNode(doc, "fremd-alpha", "Alpha umbenannt"));
    return { server, doc, provider, failures, statuses };
  }

  test("another set of node ids plus an edit before the first sync keeps the edit: the server carries it over to the room's ids", async () => {
    const { server, doc, provider, failures, statuses } = openForeign();
    provider.connect();
    const renamed = ["Alpha umbenannt", "Beta", "Wurzel"].join("|");
    await waitFor(() => provider.getStatus() === "connected", "the connection");
    await waitFor(() => server.roomTitles().join("|") === renamed && titlesOf(doc).join("|") === renamed, "room and device to converge");
    await waitFor(() => server.saved.some((titles) => titles.join("|") === renamed), "the save");
    expect(failures).toEqual([]);
    expect(statuses).not.toContain("reconnecting");
  }, 20_000);

  test("the room changed as well: no file conflict, one retry without a base, the edit on the foreign ids is not kept", async () => {
    const { server, doc, provider, failures, statuses } = openForeign();
    // Another device changes the note before this one connects: the ids cannot be matched any more.
    const other = documentToYDoc(parseFile("erster-abgleich.md", MARKDOWN));
    const first = new SyncProvider({ url: server.url, doc: other, resyncIntervalMs: 150, maxReconnectAttempts: 0 });
    cleanups.push(() => first.destroy());
    first.connect();
    await waitFor(() => first.getStatus() === "connected", "the other device");
    yRenameNode(other, "beta", "Beta im Raum");
    const changed = ["Alpha", "Beta im Raum", "Wurzel"].join("|");
    await waitFor(() => server.roomTitles().join("|") === changed, "the other device's change");

    provider.connect();
    // First connection: the announced base has another lineage, the server closes with 4014.
    // Second connection: no base is announced, the ordinary handshake takes the room's note.
    await waitFor(() => statuses.filter((status) => status === "connected").length >= 2 || failures.length > 0, "the second connection");
    await waitFor(() => server.roomTitles().join("|") === titlesOf(doc).join("|"), "room and device to converge");
    expect(failures).toEqual([]);
    expect(statuses).toContain("reconnecting");
    // Known limit: pinned here so a change shows up.
    expect({ room: server.roomTitles().join("|"), device: titlesOf(doc).join("|") }).toEqual({ room: changed, device: changed });
  }, 20_000);
});

const BOTH_EDITED = ["Alpha Gerät A", "Beta Gerät B", "Wurzel"];

describe("two devices, one room, edits before the first sync (database mode, real SyncProvider)", () => {
  for (const withOfflineQueue of [false, true]) {
    test(`both edits arrive in the room and on both devices, ${withOfflineQueue ? "with" : "without"} offline queue (${RUNS} runs)`, async () => {
      for (let run = 1; run <= RUNS; run += 1) {
        const server = startDatabaseServer();
        const make = (device: string) => {
          // Each device builds its own Yjs document from the note, like the app does on open.
          const doc = documentToYDoc(parseFile("erster-abgleich.md", MARKDOWN));
          const provider = new SyncProvider({
            url: server.url,
            doc,
            resyncIntervalMs: 150,
            connectionTimeoutMs: 10_000,
            maxReconnectAttempts: 0,
            ...(withOfflineQueue
              ? { offline: { key: `k-${device}`, storage: createMemoryOfflineStorage(), device, base: null } }
              : {}),
          });
          cleanups.push(() => provider.destroy());
          return { doc, provider };
        };
        const a = make("Gerät A");
        const b = make("Gerät B");
        // Both type before the first exchange, on different nodes, and connect at the same time.
        whenEditable(a.provider, () => yRenameNode(a.doc, "alpha", "Alpha Gerät A"));
        whenEditable(b.provider, () => yRenameNode(b.doc, "beta", "Beta Gerät B"));
        a.provider.connect();
        b.provider.connect();
        await waitFor(
          () => a.provider.getStatus() === "connected" && b.provider.getStatus() === "connected",
          "both connections",
        );
        const joined = BOTH_EDITED.join("|");
        await waitFor(
          () => server.roomTitles().join("|") === joined && titlesOf(a.doc).join("|") === joined && titlesOf(b.doc).join("|") === joined,
          "both edits in room and on both devices",
        );
        await waitFor(() => server.saved.some((titles) => titles.join("|") === joined), "the save");
        expect({ run, room: server.roomTitles(), a: titlesOf(a.doc), b: titlesOf(b.doc) }).toEqual({
          run,
          room: BOTH_EDITED,
          a: BOTH_EDITED,
          b: BOTH_EDITED,
        });
        while (cleanups.length > 0) cleanups.pop()!();
      }
    }, 60_000);
  }
});

/** Opens a device and runs `edit` while the socket is open and the server has not answered yet. */
function connectAndEdit(url: string, device: string, withOfflineQueue: boolean, edit: (doc: ReturnType<typeof documentToYDoc>, ws: WebSocket, type: (input: () => void) => void) => void) {
  const doc = documentToYDoc(parseFile("erster-abgleich.md", MARKDOWN));
  let edited = false;
  let provider: SyncProvider | null = null;
  provider = new SyncProvider({
    url,
    doc,
    resyncIntervalMs: 150,
    connectionTimeoutMs: 10_000,
    reconnectBaseDelayMs: 20,
    maxReconnectAttempts: 6,
    ...(withOfflineQueue ? { offline: { key: `k-${device}`, storage: createMemoryOfflineStorage(), device, base: null } } : {}),
    onStatusChange: (status) => {
      if (status !== "connected" || edited) return;
      edited = true;
      edit(doc, (provider as unknown as { ws: WebSocket }).ws, (input) => whenEditable(provider, input));
    },
  });
  cleanups.push(() => provider!.destroy());
  provider.connect();
  return { doc, provider };
}

const conflictCopies = (doc: ReturnType<typeof documentToYDoc>) => listConflictCopies(yDocToDocument(doc)).length;

describe("edits between the open socket and the first server answer (database mode, real SyncProvider)", () => {
  for (const withOfflineQueue of [false, true]) {
    const queue = withOfflineQueue ? "with" : "without";

    test(`rename and new node survive, ${queue} offline queue (${RUNS} runs)`, async () => {
      for (let run = 1; run <= RUNS; run += 1) {
        const server = startDatabaseServer();
        const { doc } = connectAndEdit(server.url, "Laptop", withOfflineQueue, (doc, _ws, type) => type(() => {
          yRenameNode(doc, "alpha", "Alpha umbenannt");
          yAddNode(doc, "root", "Neuer Knoten");
        }));
        const edited = EDITED.join("|");
        await waitFor(() => server.roomTitles().join("|") === edited && titlesOf(doc).join("|") === edited, "the edits in room and device");
        await waitFor(() => server.saved.some((titles) => titles.join("|") === edited), "the save");
        // The device's own edits are no conflict with itself.
        expect({ run, copies: conflictCopies(doc) }).toEqual({ run, copies: 0 });
        while (cleanups.length > 0) cleanups.pop()!();
      }
    }, 60_000);

    test(`the edit survives a drop before the first answer, ${queue} offline queue`, async () => {
      const server = startDatabaseServer();
      const { doc } = connectAndEdit(server.url, "Laptop", withOfflineQueue, (doc, ws, type) => {
        type(() => yRenameNode(doc, "alpha", "Alpha umbenannt"));
        ws.close();
      });
      const edited = ["Alpha umbenannt", "Beta", "Wurzel"].join("|");
      await waitFor(() => server.roomTitles().join("|") === edited && titlesOf(doc).join("|") === edited, "the edit in room and device");
      expect(conflictCopies(doc)).toBe(0);
    }, 20_000);

    test(`two devices: both edits arrive in the room and on both devices, ${queue} offline queue (${RUNS} runs)`, async () => {
      for (let run = 1; run <= RUNS; run += 1) {
        const server = startDatabaseServer();
        const a = connectAndEdit(server.url, "Gerät A", withOfflineQueue, (doc, _ws, type) => type(() => yRenameNode(doc, "alpha", "Alpha Gerät A")));
        const b = connectAndEdit(server.url, "Gerät B", withOfflineQueue, (doc, _ws, type) => type(() => yRenameNode(doc, "beta", "Beta Gerät B")));
        const joined = BOTH_EDITED.join("|");
        await waitFor(
          () => server.roomTitles().join("|") === joined && titlesOf(a.doc).join("|") === joined && titlesOf(b.doc).join("|") === joined,
          "both edits in room and on both devices",
        );
        await waitFor(() => server.saved.some((titles) => titles.join("|") === joined), "the save");
        expect({ run, a: conflictCopies(a.doc), b: conflictCopies(b.doc) }).toEqual({ run, a: 0, b: 0 });
        while (cleanups.length > 0) cleanups.pop()!();
      }
    }, 60_000);
  }
});

/** The room's tree: every entry reachable from the root exactly once, no listing without an entry. */
function treeOf(doc: ReturnType<typeof documentToYDoc>) {
  const { nodes, rootId } = yDocToDocument(doc);
  const listed = [...nodes.values()].flatMap((node) => node.children);
  return {
    rootId,
    hanging: listed.filter((id) => !nodes.has(id)),
    listedTwice: listed.filter((id, index) => listed.indexOf(id) !== index),
    unlisted: [...nodes.keys()].filter((id) => id !== rootId && !listed.includes(id)),
    wrongParent: [...nodes.values()].flatMap((node) => node.children.filter((child) => nodes.get(child)?.parentId !== node.id)),
    foreign: [...nodes.keys()].filter((id) => id.startsWith("fremd-")),
  };
}

/** Same root id, other ids below it: the two sets share the root entry. */
const FOREIGN_CHILDREN_MARKDOWN = MARKDOWN
  .replace("bloommd:id=alpha", "bloommd:id=fremd-alpha")
  .replace("bloommd:id=beta", "bloommd:id=fremd-beta");

const CLEAN_TREE = { rootId: "root", hanging: [], listedTwice: [], unlisted: [], wrongParent: [], foreign: [] };

/** Renames a node the user sees (reachable from the root entry), whatever id the Y.Doc holds it under. */
function renameShown(doc: ReturnType<typeof documentToYDoc>, from: string, to: string) {
  const { nodes, rootId } = yDocToDocument(doc);
  const id = [rootId, ...nodes.get(rootId)!.children].find((candidate) => nodes.get(candidate)?.title === from);
  if (!id) throw new Error(`${from} is not shown`);
  yRenameNode(doc, id, to);
}

describe("foreign node ids and an edit after the first server message (#861, database mode, real SyncProvider)", () => {
  // Which of the two root entries the merged Y.Doc shows depends on the Yjs client ids: both are tested.
  const winners = [["room", 1], ["device", 0xfffffffe]] as const;
  // The first server message is its SyncStep1; the first that carries the room's note comes after it.
  const moments = ["the first server message", "the room's state"] as const;

  for (const withOfflineQueue of [false, true]) {
    for (const [winner, clientID] of winners) {
      for (const moment of moments) {
        test(`edit right after ${moment}, ${winner} ids shown, ${withOfflineQueue ? "with" : "without"} offline queue`, async () => {
          const server = startDatabaseServer();
          const Doc = documentToYDoc(parseFile("erster-abgleich.md", MARKDOWN)).constructor as new () => ReturnType<typeof documentToYDoc>;
          const doc = new Doc();
          doc.clientID = clientID;
          documentToYDoc(parseFile("erster-abgleich.md", FOREIGN_MARKDOWN), doc);
          const failures: string[] = [];
          let edited = false;
          let connections = 0;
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
              connections += 1;
              const ws = internals().ws;
              const receive = ws.onmessage!.bind(ws);
              ws.onmessage = (event) => {
                receive(event);
                if (edited || internals().acked) return;
                // Presence messages do not count: wait for a sync message.
                if (new Uint8Array(event.data as ArrayBuffer)[0] !== 0) return;
                if (moment === "the room's state" && !doc.getMap("nodes").has("alpha")) return;
                edited = true;
                whenEditable(provider, () => {
                  renameShown(doc, "Alpha", "Alpha umbenannt");
                  yAddNode(doc, yDocToDocument(doc).rootId, "Neuer Knoten");
                });
              };
            },
          });
          cleanups.push(() => provider!.destroy());
          provider.connect();

          const inBoth = async (titles: string[]) => {
            const wanted = titles.join("|");
            const settled = () => failures.length > 0 || (server.roomTitles().join("|") === wanted && titlesOf(doc).join("|") === wanted);
            // A timeout still ends in the comparison below, which shows what room and device hold.
            await waitFor(settled, wanted).catch(() => undefined);
            expect({ failures, room: server.roomTitles().join("|"), device: titlesOf(doc).join("|") }).toEqual({ failures: [], room: wanted, device: wanted });
            await waitFor(() => server.saved.at(-1)?.join("|") === wanted, "the save");
          };

          // The edit is kept and every node is there exactly once.
          await inBoth(EDITED);
          await waitFor(() => internals().acked, "the end of the handshake");
          expect(edited).toBe(true);
          expect(connections).toBe(1);
          expect(treeOf(server.doc())).toEqual(CLEAN_TREE);
          expect(treeOf(doc)).toEqual(CLEAN_TREE);

          // Later edits of this connection arrive too: the room holds everything they build on.
          renameShown(doc, "Neuer Knoten", "Neuer Knoten 2");
          renameShown(doc, "Beta", "Beta neu");
          const later = ["Alpha umbenannt", "Beta neu", "Neuer Knoten 2", "Wurzel"];
          await inBoth(later);

          // A second exchange stays clean.
          internals().ws.close();
          await waitFor(() => failures.length > 0 || (connections === 2 && internals().acked), "the reconnect");
          await inBoth(later);
          expect(treeOf(server.doc())).toEqual(CLEAN_TREE);
          expect(treeOf(doc)).toEqual(CLEAN_TREE);
          expect(provider.getStatus()).toBe("connected");
        }, 30_000);
      }
    }
  }
});

type Doc = ReturnType<typeof documentToYDoc>;

/** A device with its own Y.Doc from `markdown`; `hook` sees each socket before anything goes out. */
function openDevice(url: string, markdown: string, clientID: number, withOfflineQueue: boolean, hook: (ws: WebSocket, doc: Doc, acked: () => boolean, type: (input: () => void) => void) => void) {
  const Doc = documentToYDoc(parseFile("erster-abgleich.md", MARKDOWN)).constructor as new () => Doc;
  const doc = new Doc();
  doc.clientID = clientID;
  documentToYDoc(parseFile("erster-abgleich.md", markdown), doc);
  const storage = createMemoryOfflineStorage();
  const failures: string[] = [];
  let provider: SyncProvider | null = null;
  const internals = () => provider as unknown as { ws: WebSocket; acked: boolean };
  provider = new SyncProvider({
    url,
    doc,
    resyncIntervalMs: 150,
    connectionTimeoutMs: 10_000,
    reconnectBaseDelayMs: 20,
    maxReconnectAttempts: 6,
    ...(withOfflineQueue ? { offline: { key: "k", storage, device: "Laptop", base: null } } : {}),
    onFailure: (failure) => failures.push(failure.kind),
    onStatusChange: (status) => {
      if (status === "connected") hook(internals().ws, doc, () => internals().acked, (input) => whenEditable(provider, input));
    },
  });
  cleanups.push(() => provider!.destroy());
  provider.connect();
  return { doc, provider, failures, storage, acked: () => internals().acked };
}

/** Calls `after(n)` behind the n-th sync message of a socket. */
function onSyncMessage(ws: WebSocket, after: (count: number) => void) {
  const receive = ws.onmessage!.bind(ws);
  let count = 0;
  ws.onmessage = (event) => {
    receive(event);
    if (new Uint8Array(event.data as ArrayBuffer)[0] === 0) after(++count);
  };
}

const ID_SETS = [["all ids foreign", FOREIGN_MARKDOWN], ["same root id, foreign ids below", FOREIGN_CHILDREN_MARKDOWN]] as const;
const WINNERS = [["room", 1], ["device", 0xfffffffe]] as const;

describe("foreign node ids, edits right behind a server message (#861, database mode, real SyncProvider)", () => {
  for (const [ids, markdown] of ID_SETS) {
    for (const [winner, clientID] of WINNERS) {
      for (const withOfflineQueue of [false, true]) {
        const label = `${ids}, ${winner} wins, ${withOfflineQueue ? "with" : "without"} offline queue`;

        test(`no edit: the tree stays clean on room and device, ${label}`, async () => {
          const server = startDatabaseServer();
          const device = openDevice(server.url, markdown, clientID, withOfflineQueue, () => {});
          await waitFor(() => device.provider.getStatus() === "connected" && device.acked(), "the end of the handshake");
          await Bun.sleep(100);
          expect(treeOf(server.doc())).toEqual(CLEAN_TREE);
          expect(treeOf(device.doc)).toEqual(CLEAN_TREE);
          expect(device.failures).toEqual([]);
        }, 20_000);

        for (const k of [1, 2]) {
          test(`edit behind server message ${k} plus a follow-up edit at once, ${label}`, async () => {
            const server = startDatabaseServer();
            let edited = false;
            const device = openDevice(server.url, markdown, clientID, withOfflineQueue, (ws, doc, _acked, type) => {
              onSyncMessage(ws, (count) => {
                if (edited || count !== k) return;
                edited = true;
                type(() => {
                  renameShown(doc, "Alpha", "Alpha umbenannt");
                  // The follow-up leaves before the server answered the first one.
                  queueMicrotask(() => yAddNode(doc, yDocToDocument(doc).rootId, "Neuer Knoten"));
                });
              });
            });
            const wanted = EDITED.join("|");
            await waitFor(
              () => device.failures.length > 0 || (edited && device.acked() && server.roomTitles().join("|") === wanted && titlesOf(device.doc).join("|") === wanted),
              wanted,
            ).catch(() => undefined);
            await Bun.sleep(100);
            expect({ failures: device.failures, room: server.roomTitles().join("|"), device: titlesOf(device.doc).join("|") }).toEqual({ failures: [], room: wanted, device: wanted });
            expect(treeOf(server.doc())).toEqual(CLEAN_TREE);
            expect(treeOf(device.doc)).toEqual(CLEAN_TREE);
          }, 20_000);

          test(`the edit behind server message ${k} never reaches the server, the line drops: kept, ${label}`, async () => {
            const server = startDatabaseServer();
            let edited = false;
            let dropped = false;
            const device = openDevice(server.url, markdown, clientID, withOfflineQueue, (ws, doc, _acked, type) => {
              if (dropped) return;
              let dead = false;
              const send = ws.send.bind(ws);
              ws.send = (data: Parameters<WebSocket["send"]>[0]) => {
                const bytes = data as Uint8Array;
                // Nothing that carries the edit leaves: the offline state, and all that follows it.
                if (!dead && edited && bytes[0] !== 1) {
                  dead = true;
                  dropped = true;
                  setTimeout(() => ws.close(), 0);
                }
                if (!dead) send(data);
              };
              onSyncMessage(ws, (count) => {
                if (edited || count !== k) return;
                type(() => {
                  edited = true;
                  renameShown(doc, "Alpha", "Alpha umbenannt");
                });
              });
              // A dropped line brings nothing in either: only the message at hand is still handled.
              const receive = ws.onmessage!.bind(ws);
              ws.onmessage = (event) => {
                if (!dead) receive(event);
              };
            });
            const wanted = ["Alpha umbenannt", "Beta", "Wurzel"].join("|");
            await waitFor(
              () => device.failures.length > 0 || (dropped && device.acked() && server.roomTitles().join("|") === wanted && titlesOf(device.doc).join("|") === wanted),
              wanted,
            ).catch(() => undefined);
            await Bun.sleep(100);
            expect(dropped).toBe(true);
            if (device.failures.length > 0) {
              // Refused is allowed only with the edit still in the offline copy.
              expect({ failures: device.failures, withOfflineQueue }).toEqual({ failures: ["document-conflict"], withOfflineQueue: true });
              const record = await device.storage.load("k");
              expect(titlesOf(docFromRecord(record!))).toContain("Alpha umbenannt");
            } else {
              expect({ room: server.roomTitles().join("|"), device: titlesOf(device.doc).join("|") }).toEqual({ room: wanted, device: wanted });
              expect(treeOf(server.doc())).toEqual(CLEAN_TREE);
              expect(treeOf(device.doc)).toEqual(CLEAN_TREE);
            }
          }, 20_000);
        }
      }
    }
  }
});
