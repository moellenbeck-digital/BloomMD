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

function startServer(mode: Mode, config: Partial<SyncServerConfig> = {}) {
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
        authorize: async () => "write",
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
        { userId: "user-1", workspaceId: "ws-1", documentId: "doc-1", filename: "laden.md", permission: "write", exp: Date.now() + 60_000 },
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
  const state = { synced: false, closeCode: null as number | null };
  ws.onmessage = (event) => {
    const decoder = decoding.createDecoder(new Uint8Array(event.data as ArrayBuffer));
    if (decoding.readVarUint(decoder) !== MSG_SYNC) return;
    if (decoding.peekVarUint(decoder) === syncProtocol.messageYjsSyncStep2) state.synced = true;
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

  test("keeps the order when more arrives while the early messages are still being applied", async () => {
    const server = startServer(mode);
    const doc = await returningClient(server);

    const client = await connectClient(server.url, doc);
    await server.loadStarted();
    client.sendStep1();
    client.edit(() => yRenameNode(doc, "alpha", "erstens"));
    await arrive();
    server.finishLoading();
    client.edit(() => yRenameNode(doc, "alpha", "zweitens"));

    await waitFor(() => client.state.synced, "the answer to the client's SyncStep1");
    await arrive();
    expect(server.titles()).toContain("zweitens");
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
});
