import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as Y from "yjs";
import * as syncProtocol from "y-protocols/sync";
import * as encoding from "lib0/encoding";
import * as decoding from "lib0/decoding";
import {
  documentToYDoc,
  parseFile,
  signSyncTicket,
  yAddNode,
  yDocToDocument,
  yRenameNode,
} from "@bloommd/core";
import { createSyncServer } from "./server";
import { createRoomManager } from "./rooms";
import { createFilePersistence, type DocumentPersistence } from "./persistence";
import { MSG_DEVICE, MSG_RECONCILE } from "./offline-merge";
import type { SyncServerConfig } from "./types";

/**
 * A client sends as soon as its socket is open, while the server still checks the access and loads
 * the room. Nothing it sends in that time may get lost. The client below sends the same frames in
 * the same order as `SyncProvider`.
 *
 * Two kinds of clients: one with queued offline edits (reconciled by node id), and one that was
 * connected before and comes back after the room was released. Its updates build on the Yjs history
 * the server remembers for the room.
 */

const MARKDOWN = `---
title: Laden
id: laden-1
created: 2026-12-01
updated: 2026-12-01
---

# Wurzel <!-- bloommd:id=root -->

## Alpha <!-- bloommd:id=alpha -->

## Beta <!-- bloommd:id=beta -->
`;
const SECRET = "test-only-sync-secret-with-enough-length";
const MSG_SYNC = 0;

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!();
});

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

async function waitFor(condition: () => boolean, what: string, timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await Bun.sleep(5);
  }
}

/** Gives frames that were sent before this call time to reach the server. */
const arrive = () => Bun.sleep(100);

type Mode = "file" | "database";

interface Access {
  /** Right named in the ticket (database mode). */
  permission?: "read" | "write";
  /** How long each access check takes, one entry per call: the connect first, then one per message. */
  authorizeDelaysMs?: number[];
}

function startServer(mode: Mode, config: Partial<SyncServerConfig> = {}, access: Access = {}) {
  const authorizeDelays = [...(access.authorizeDelaysMs ?? [])];
  const dir = mkdtempSync(join(tmpdir(), "bloommd-room-loading-"));
  writeFileSync(join(dir, "laden.md"), MARKDOWN);
  let load = deferred();
  let loadStarted = deferred();
  const files = createFilePersistence({ baseDir: dir } as SyncServerConfig);
  const saved: string[] = [];
  let loadError: Error | null = null;
  const stored = parseFile("laden.md", MARKDOWN);
  const persistence: DocumentPersistence = mode === "file"
    ? {
        ...files,
        async load(descriptor) {
          loadStarted.resolve();
          await load.promise;
          if (loadError) throw loadError;
          return files.load(descriptor);
        },
        async save(descriptor, document, operation) {
          const result = await files.save(descriptor, document, operation);
          saved.push(readFileSync(join(dir, "laden.md"), "utf8"));
          return result;
        },
      }
    : {
        async authorize() {
          const delay = authorizeDelays.shift();
          if (delay) await Bun.sleep(delay);
          return "write";
        },
        async load() {
          loadStarted.resolve();
          await load.promise;
          if (loadError) throw loadError;
          return { ...stored, storage: { mode: "database", documentId: "doc-1", workspaceId: "ws-1", version: 1 } };
        },
        async save(_descriptor, document) {
          saved.push(JSON.stringify([...document.nodes.values()].map((node) => node.title)));
          return { ...document, storage: { mode: "database", documentId: "doc-1", workspaceId: "ws-1", version: 1 + saved.length } };
        },
      };
  const full: SyncServerConfig = {
    baseDir: dir,
    port: 0,
    persistDebounceMs: 20,
    destroyDelayMs: 20,
    ...(mode === "database" ? { syncSecret: SECRET } : {}),
    ...config,
  };
  const manager = createRoomManager(full, persistence);
  const { app, websocket } = createSyncServer(manager, full);
  const server = Bun.serve({ port: 0, fetch: app.fetch, websocket });
  cleanups.push(() => {
    load.resolve();
    server.stop(true);
    rmSync(dir, { recursive: true, force: true });
  });

  const base = server.url.toString().replace(/^http/, "ws").replace(/\/$/, "");
  const url = mode === "file"
    ? `${base}/ws/laden.md`
    : `${base}/ws/doc-1?ticket=${signSyncTicket(
        { userId: "user-1", workspaceId: "ws-1", documentId: "doc-1", filename: "laden.md", permission: access.permission ?? "write", exp: Date.now() + 60_000 },
        SECRET,
      )}`;
  const key = mode === "file" ? "laden.md" : "doc-1";
  return {
    url,
    filePath: mode === "file" ? join(dir, "laden.md") : "laden.md",
    saved,
    manager,
    loadStarted: () => loadStarted.promise,
    finishLoading: () => load.resolve(),
    /** Access checks from now on take this long. */
    slowDownAccessChecks: (ms: number) => { authorizeDelays.splice(0, authorizeDelays.length, ...Array<number>(20).fill(ms)); },
    /** The next load waits again. */
    holdNextLoad: () => { load = deferred(); loadStarted = deferred(); },
    failLoading: () => { loadError = new Error("load failed"); load.resolve(); },
    room: () => manager.getRooms().get(key),
    titles: () => {
      const room = manager.getRooms().get(key);
      return room ? [...yDocToDocument(room.yDoc).nodes.values()].map((node) => node.title).sort() : [];
    },
  };
}

function frame(type: number, write: (encoder: encoding.Encoder) => void) {
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, type);
  write(encoder);
  return new Uint8Array(encoding.toUint8Array(encoder));
}

async function connectClient(url: string, doc: Y.Doc) {
  const ws = new WebSocket(url);
  ws.binaryType = "arraybuffer";
  cleanups.push(() => ws.close());
  /** `answers`: the node titles each SyncStep2 of the server carries on its own. */
  const state = { synced: false, closeCode: null as number | null, answers: [] as string[][] };
  ws.onmessage = (event) => {
    const decoder = decoding.createDecoder(new Uint8Array(event.data as ArrayBuffer));
    if (decoding.readVarUint(decoder) !== MSG_SYNC) return;
    if (decoding.peekVarUint(decoder) === syncProtocol.messageYjsSyncStep2) {
      state.synced = true;
      const alone = new Y.Doc();
      const copy = decoding.createDecoder(new Uint8Array(event.data as ArrayBuffer));
      decoding.readVarUint(copy);
      syncProtocol.readSyncMessage(copy, encoding.createEncoder(), alone, "remote");
      state.answers.push([...yDocToDocument(alone).nodes.values()].map((node) => node.title));
    }
    const reply = encoding.createEncoder();
    encoding.writeVarUint(reply, MSG_SYNC);
    syncProtocol.readSyncMessage(decoder, reply, doc, "remote");
    if (encoding.length(reply) > 1) ws.send(new Uint8Array(encoding.toUint8Array(reply)));
  };
  ws.onclose = (event) => { state.closeCode = event.code; };
  await new Promise<void>((resolve, reject) => {
    ws.onopen = () => resolve();
    ws.onerror = () => reject(new Error("WebSocket did not open"));
  });
  return {
    ws,
    state,
    sendStep1: () => ws.send(frame(MSG_SYNC, (encoder) => syncProtocol.writeSyncStep1(encoder, doc))),
    /** Asks for the whole document, so the answer shows the room at the moment it was written. */
    askForEverything: () => ws.send(frame(MSG_SYNC, (encoder) => syncProtocol.writeSyncStep1(encoder, new Y.Doc()))),
    /** Local edit, forwarded as an ordinary update like the browser does. */
    edit(change: () => void) {
      const forward = (update: Uint8Array, origin: unknown) => {
        if (origin !== "remote") ws.send(frame(MSG_SYNC, (encoder) => syncProtocol.writeUpdate(encoder, update)));
      };
      doc.on("update", forward);
      change();
      doc.off("update", forward);
    },
    /** Queued offline edits, sent ahead of the handshake. */
    reconcile(base: Uint8Array) {
      ws.send(frame(MSG_DEVICE, (encoder) => encoding.writeVarString(encoder, "Laptop")));
      ws.send(frame(MSG_RECONCILE, (encoder) => {
        encoding.writeVarString(encoder, "Laptop");
        encoding.writeVarUint8Array(encoder, base);
        encoding.writeVarUint8Array(encoder, Y.encodeStateAsUpdate(doc));
      }));
    },
  };
}

/** The app opens a note with the path the server reads it from, and builds its own Yjs document. */
const clientDoc = (filePath: string) => documentToYDoc(parseFile(filePath, MARKDOWN));
const EDITED = ["Alpha umbenannt", "Beta", "Neuer Knoten", "Wurzel"];

function renameAndAdd(doc: Y.Doc): void {
  yRenameNode(doc, "alpha", "Alpha umbenannt");
  yAddNode(doc, "root", "Neuer Knoten");
}

/**
 * A client that already worked on the room and left. The room is released afterwards, so the next
 * connection has to load it again, and that load is held.
 */
async function returningClient(server: ReturnType<typeof startServer>): Promise<Y.Doc> {
  const doc = new Y.Doc();
  server.finishLoading();
  const first = await connectClient(server.url, doc);
  await waitFor(() => server.room()?.clients.size === 1, "the first connection");
  first.sendStep1();
  await waitFor(() => first.state.synced, "the first sync");
  first.ws.close();
  await waitFor(() => server.room() === undefined, "the room to be released");
  server.holdNextLoad();
  return doc;
}

describe.each(["file", "database"] as const)("messages that arrive while the room loads (%s mode)", (mode) => {
  test("keeps queued offline edits that are sent right after the socket opens", async () => {
    const server = startServer(mode);
    const doc = clientDoc(server.filePath);
    const base = Y.encodeStateAsUpdate(doc);
    renameAndAdd(doc);

    const client = await connectClient(server.url, doc);
    await server.loadStarted();
    client.reconcile(base);
    client.sendStep1();
    await arrive();
    server.finishLoading();
    await arrive();
    // `SyncProvider` repeats its SyncStep1 periodically, so the client gets synced either way.
    client.sendStep1();

    await waitFor(() => client.state.synced, "the answer to the client's SyncStep1");
    await arrive();
    expect(server.titles()).toEqual(EDITED);
    await waitFor(() => server.saved.some((text) => text.includes("Neuer Knoten")), "the save");
    expect(server.saved.at(-1)).toContain("Alpha umbenannt");
  });

  test("keeps edits that are typed while the room loads", async () => {
    const server = startServer(mode);
    const doc = await returningClient(server);

    const client = await connectClient(server.url, doc);
    await server.loadStarted();
    client.sendStep1();
    client.edit(() => renameAndAdd(doc));
    await arrive();
    server.finishLoading();
    await arrive();
    // `SyncProvider` repeats its SyncStep1 periodically, so the client gets synced either way.
    client.sendStep1();

    await waitFor(() => client.state.synced, "the answer to the client's SyncStep1");
    await arrive();
    expect(server.titles()).toEqual(EDITED);
  });

  test("applies what was sent when the client leaves before the room is loaded, and releases the room", async () => {
    const server = startServer(mode);
    const doc = await returningClient(server);

    const client = await connectClient(server.url, doc);
    await server.loadStarted();
    client.edit(() => renameAndAdd(doc));
    await arrive();
    client.ws.close();
    await arrive();
    server.finishLoading();

    await waitFor(() => server.saved.some((text) => text.includes("Neuer Knoten")), "the save");
    // The closed client left the room again, so the room was released.
    await waitFor(() => server.room() === undefined, "the room to be released");
  });

  test("closes the connection instead of dropping messages when too much arrives while loading", async () => {
    const server = startServer(mode, { maxMessageBytes: 1024 });
    const doc = clientDoc(server.filePath);

    const client = await connectClient(server.url, doc);
    await server.loadStarted();
    for (let index = 0; index < 6; index += 1) client.ws.send(new Uint8Array(1000));

    await waitFor(() => client.state.closeCode !== null, "the close");
    expect(client.state.closeCode).toBe(1013);
    server.finishLoading();
    await arrive();
    expect(server.room()?.clients.size ?? 0).toBe(0);
  });

  test("applies nothing when the room cannot be loaded", async () => {
    const server = startServer(mode);
    const doc = clientDoc(server.filePath);

    const client = await connectClient(server.url, doc);
    await server.loadStarted();
    client.edit(() => renameAndAdd(doc));
    await arrive();
    server.failLoading();

    await waitFor(() => client.state.closeCode !== null, "the close");
    expect(client.state.closeCode).toBe(4004);
    expect(server.room()).toBeUndefined();
    expect(server.saved).toEqual([]);
  });

  test("closes the connection when too many messages arrive while loading", async () => {
    const server = startServer(mode);
    const client = await connectClient(server.url, clientDoc(server.filePath));
    await server.loadStarted();
    for (let index = 0; index <= 1000; index += 1) client.ws.send(new Uint8Array(1));

    await waitFor(() => client.state.closeCode !== null, "the close");
    expect(client.state.closeCode).toBe(1013);
  });
});

/**
 * The order matters: the offline reconcile has to be applied before the handshake is answered. The
 * access check of the database mode is slow here, and slower for the earlier messages, so anything
 * that is not queued behind them would overtake.
 */
describe("order of the messages that arrived while the room loaded", () => {
  test("applies early messages in the order they were sent", async () => {
    const server = startServer("database", {}, { authorizeDelaysMs: [0, 60, 40, 0] });
    const doc = clientDoc(server.filePath);
    const base = Y.encodeStateAsUpdate(doc);
    renameAndAdd(doc);

    const client = await connectClient(server.url, doc);
    await server.loadStarted();
    client.reconcile(base);
    client.askForEverything();
    await arrive();
    server.finishLoading();

    await waitFor(() => client.state.answers.length > 0, "the answer");
    expect(client.state.answers[0]).toContain("Alpha umbenannt");
  });

  test("queues a later message behind the early ones that are still waiting", async () => {
    const server = startServer("database", {}, { authorizeDelaysMs: [0, 150, 150, 0] });
    const doc = clientDoc(server.filePath);
    const base = Y.encodeStateAsUpdate(doc);
    renameAndAdd(doc);

    const client = await connectClient(server.url, doc);
    await server.loadStarted();
    client.reconcile(base);
    await arrive();
    server.finishLoading();
    await Bun.sleep(30);
    client.askForEverything();

    await waitFor(() => client.state.answers.length > 0, "the answer");
    expect(client.state.answers[0]).toContain("Alpha umbenannt");
  });

  test("applies what still waits when the client leaves after the room is loaded", async () => {
    const server = startServer("database");
    const doc = await returningClient(server);

    const client = await connectClient(server.url, doc);
    await server.loadStarted();
    server.finishLoading();
    await waitFor(() => server.room()?.clients.size === 1, "the connection");
    // Longer than the 20 ms after which an empty room is released.
    server.slowDownAccessChecks(150);
    client.edit(() => yRenameNode(doc, "alpha", "kurz vor dem Schließen"));
    client.ws.close();

    await waitFor(() => server.saved.some((text) => text.includes("kurz vor dem Schließen")), "the save");
  });
});

describe("rights while the room loads", () => {
  test("applies no early change of a read-only connection", async () => {
    const server = startServer("database", {}, { permission: "read" });
    const doc = clientDoc(server.filePath);
    const base = Y.encodeStateAsUpdate(doc);
    renameAndAdd(doc);

    const client = await connectClient(server.url, doc);
    await server.loadStarted();
    client.reconcile(base);
    client.edit(() => yRenameNode(doc, "beta", "Beta nur lesend"));
    client.askForEverything();
    await arrive();
    server.finishLoading();

    await waitFor(() => client.state.answers.length > 0, "the answer");
    await arrive();
    expect(server.titles()).toEqual(["Alpha", "Beta", "Wurzel"]);
    expect(server.saved).toEqual([]);
  });
});

/**
 * #1107 (@t46): every case of the end-to-end run renames the same node of a shared workspace and renames it back.
 * Each rename has to survive the room being released and loaded again, over and over, or the next case
 * (and every later run) starts with the wrong title.
 */
/** The shared workspace note has no `bloommd:id` comments: every load of the file gives the nodes new ids. */
const NOTE_WITHOUT_IDS = `---
title: Laden
id: laden-1
created: 2026-12-01
updated: 2026-12-01
---

# Wurzel

## Alpha

## Beta
`;

describe("rename of a shared node survives the room being released and loaded again (file mode)", () => {
  const titlesOf = (doc: Y.Doc) => [...yDocToDocument(doc).nodes.values()].map((node) => node.title).sort();

  /** A client that opens the room with an empty document, as a browser does that joins a running room. */
  async function openAndRename(server: ReturnType<typeof startServer>, expectedBefore: string, to: string): Promise<void> {
    server.finishLoading();
    const doc = new Y.Doc();
    const client = await connectClient(server.url, doc);
    client.sendStep1();
    await waitFor(() => client.state.synced, "the sync");
    await arrive();
    expect(titlesOf(doc)).toContain(expectedBefore);
    const target = [...yDocToDocument(doc).nodes.values()].find((node) => node.title === expectedBefore)!;
    client.edit(() => yRenameNode(doc, target.id, to));
    await waitFor(() => readFileSync(server.filePath, "utf8").includes(to), `the save of "${to}"`);
    client.ws.close();
    await waitFor(() => server.room() === undefined, "the room to be released");
  }

  test("keeps the title through repeated rename, release and reload, also after a rename back", async () => {
    const server = startServer("file");
    writeFileSync(server.filePath, NOTE_WITHOUT_IDS);
    for (let round = 1; round <= 3; round++) {
      const label = `T46 Runde ${round}`;
      await openAndRename(server, "Beta", label);
      expect(readFileSync(server.filePath, "utf8")).toContain(label);
      await openAndRename(server, label, "Beta");
      expect(readFileSync(server.filePath, "utf8")).toContain("## Beta");
    }
  });

  test("a rename made right before the tab closes, inside the persist debounce window, is saved and found again", async () => {
    const server = startServer("file", { persistDebounceMs: 5_000 });
    writeFileSync(server.filePath, NOTE_WITHOUT_IDS);
    server.finishLoading();
    const docA = new Y.Doc();
    const docB = new Y.Doc();
    const clientA = await connectClient(server.url, docA);
    const clientB = await connectClient(server.url, docB);
    clientA.sendStep1();
    clientB.sendStep1();
    await waitFor(() => clientA.state.synced && clientB.state.synced, "both syncs");
    await arrive();
    const beta = [...yDocToDocument(docA).nodes.values()].find((node) => node.title === "Beta")!;
    clientA.edit(() => yRenameNode(docA, beta.id, "T46 Tab zu"));
    await waitFor(() => titlesOf(docB).includes("T46 Tab zu"), "the rename at client B");
    // No wait for the debounce (5 s): both tabs close.
    clientA.ws.close();
    clientB.ws.close();
    await waitFor(() => server.room() === undefined, "the room to be released");
    expect(readFileSync(server.filePath, "utf8")).toContain("T46 Tab zu");

    server.finishLoading();
    const docC = new Y.Doc();
    const clientC = await connectClient(server.url, docC);
    clientC.sendStep1();
    await waitFor(() => clientC.state.synced, "the sync of client C");
    await arrive();
    expect(titlesOf(docC)).toEqual(["Alpha", "T46 Tab zu", "Wurzel"]);
    clientC.ws.close();
  });

  test("a leftover title stays visible to the next client and can be renamed back by it", async () => {
    const server = startServer("file");
    writeFileSync(server.filePath, NOTE_WITHOUT_IDS);
    await openAndRename(server, "Beta", "T46 Rest");
    server.finishLoading();
    const doc = new Y.Doc();
    const client = await connectClient(server.url, doc);
    client.sendStep1();
    await waitFor(() => client.state.synced, "the sync");
    await arrive();
    expect(titlesOf(doc)).toEqual(["Alpha", "T46 Rest", "Wurzel"]);
    client.ws.close();
  });
});
