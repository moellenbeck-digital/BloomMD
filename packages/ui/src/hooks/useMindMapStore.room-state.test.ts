import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import * as Y from "yjs";
import * as syncProtocol from "y-protocols/sync";
import * as encoding from "lib0/encoding";
import * as decoding from "lib0/decoding";
import { documentToYDoc, parseFile, yDocToDocument, yRenameNode, type MindMapDocument } from "@bloommd/core";
import { createMemoryOfflineStorage } from "../sync/offline-queue";
import { MSG_LINEAGE, MSG_RECONCILE, MSG_SYNC, SYNC_ORIGIN } from "../sync/types";
import { setOfflineStorageForTests, useMindMapStore } from "./useMindMapStore";

const MARKDOWN = `---
title: Raum
id: room-1
created: 2026-11-20
updated: 2026-11-20
---

# Wurzel <!-- bloommd:id=root -->

## Alpha <!-- bloommd:id=alpha -->
`;

class FakeWebSocket {
  static OPEN = 1;
  static CONNECTING = 0;
  static CLOSED = 3;
  static instances: FakeWebSocket[] = [];
  readyState = FakeWebSocket.CONNECTING;
  binaryType = "";
  sent: Uint8Array[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: ArrayBuffer }) => void) | null = null;
  onclose: ((event: { code: number; reason?: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(public url: string) {
    FakeWebSocket.instances.push(this);
  }
  send(data: Uint8Array) {
    this.sent.push(data);
  }
  open() {
    this.readyState = FakeWebSocket.OPEN;
    this.onopen?.();
  }
  close() {
    this.readyState = FakeWebSocket.CLOSED;
    this.onclose?.({ code: 1000 });
  }
  addEventListener(_type: string, listener: () => void) {
    listener();
  }
  deliver(write: (encoder: encoding.Encoder) => void) {
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, MSG_SYNC);
    write(encoder);
    const bytes = encoding.toUint8Array(encoder);
    this.onmessage?.({ data: bytes.slice().buffer as ArrayBuffer });
  }
}

/**
 * A window that needs no global `Event`. Other test files put a happy-dom `Event` on `globalThis`;
 * the native `EventTarget` refuses it, so a run of all files in one process failed here (#1152).
 */
class FakeWindow {
  private listeners = new Map<string, Set<() => void>>();
  addEventListener(type: string, listener: () => void) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type)!.add(listener);
  }
  removeEventListener(type: string, listener: () => void) {
    this.listeners.get(type)?.delete(listener);
  }
  dispatch(type: string) {
    for (const listener of [...(this.listeners.get(type) ?? [])]) listener();
  }
}

const globals = globalThis as unknown as { WebSocket: unknown; window?: unknown };
let originalWebSocket: unknown;
let originalWindow: unknown;
beforeEach(() => {
  originalWebSocket = globals.WebSocket;
  originalWindow = globals.window;
  globals.WebSocket = FakeWebSocket;
  FakeWebSocket.instances = [];
  setOfflineStorageForTests(createMemoryOfflineStorage());
});
afterEach(async () => {
  await useMindMapStore.getState().disconnectSync();
  useMindMapStore.getState().setDocument(null);
  setOfflineStorageForTests(undefined);
  globals.WebSocket = originalWebSocket;
  globals.window = originalWindow;
});

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
const store = () => useMindMapStore.getState();
const titles = () => [...(store().document?.nodes.values() ?? [])].map((node) => node.title).sort();

/** The note as the app loads it over HTTP: with the right of this person. */
function loaded(permission: "read" | "write" = "write", mode: "database" | "local" = "database"): MindMapDocument {
  return {
    ...parseFile("raum.md", MARKDOWN),
    storage: { mode, documentId: "doc-1", workspaceId: "ws-1", version: 1, permission } as MindMapDocument["storage"],
  };
}

/** The room of the server: same note, own history, no right in its metadata. */
function room(): Y.Doc {
  return documentToYDoc({ ...parseFile("raum.md", MARKDOWN), storage: { mode: "database", documentId: "doc-1", workspaceId: "ws-1", version: 1 } });
}

function answer(socket: FakeWebSocket, server: Y.Doc, lineageId?: string) {
  socket.open();
  if (lineageId) {
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, MSG_LINEAGE);
    encoding.writeVarString(encoder, lineageId);
    socket.onmessage?.({ data: encoding.toUint8Array(encoder).slice().buffer as ArrayBuffer });
  }
  socket.deliver((encoder) => syncProtocol.writeSyncStep2(encoder, server));
}

const sameHistory = (left: Y.Doc, right: Y.Doc) =>
  Y.equalSnapshots(Y.snapshot(left), Y.snapshot(right));

async function connect(permission: "read" | "write" = "write", document = loaded(permission)) {
  store().setDocument(document);
  store().connectSyncUrl("ws://test/ws/doc-1", undefined, undefined, { permission });
  await settle();
  return store().yDoc!;
}

describe("store: document from the room state", () => {
  test("builds the document from the history of the room before any input", async () => {
    const server = room();
    const first = await connect();
    answer(FakeWebSocket.instances[0]!, server);
    await settle();

    expect(store().yDoc).not.toBe(first);
    expect(sameHistory(store().yDoc!, server)).toBe(true);
    expect(titles()).toEqual(["Alpha", "Wurzel"]);
    expect(store().readOnly).toBe(false);
    expect(store().syncProvider).not.toBeNull();
    // The reading connection sent a request for the history id and one SyncStep1, nothing else, and is closed.
    const asked = FakeWebSocket.instances[0]!.sent.map((message) => decoding.readVarUint(decoding.createDecoder(message)));
    expect(asked).toEqual([MSG_LINEAGE, MSG_SYNC]);
    expect(FakeWebSocket.instances[0]!.readyState).toBe(FakeWebSocket.CLOSED);
    expect(FakeWebSocket.instances).toHaveLength(2);
  });

  test("the live connection names the history the room told", async () => {
    const server = room();
    await connect();
    answer(FakeWebSocket.instances[0]!, server, "room-history-1");
    await settle();
    const live = FakeWebSocket.instances[1]!;
    live.open();
    const first = decoding.createDecoder(live.sent[0]!);
    expect(decoding.readVarUint(first)).toBe(MSG_LINEAGE);
    expect(decoding.readVarString(first)).toBe("room-history-1");
  });

  test("an older server that gives no id: the live connection names no history", async () => {
    const server = room();
    await connect();
    answer(FakeWebSocket.instances[0]!, server);
    await settle();
    const live = FakeWebSocket.instances[1]!;
    live.open();
    const types = live.sent.map((message) => decoding.readVarUint(decoding.createDecoder(message)));
    expect(types).not.toContain(MSG_LINEAGE);
  });

  test("a document that was not taken from the room names no history", async () => {
    store().setDocument(loaded());
    store().renameNode("alpha", "Alpha früh");
    store().connectSyncUrl("ws://test/ws/doc-1", undefined, undefined, { permission: "write" });
    await settle();
    const live = FakeWebSocket.instances[FakeWebSocket.instances.length - 1]!;
    live.open();
    const types = live.sent.map((message) => decoding.readVarUint(decoding.createDecoder(message)));
    expect(types).not.toContain(MSG_LINEAGE);
  });

  test("keeps the selected node", async () => {
    const server = room();
    await connect();
    store().setSelectedNodeId("alpha");
    answer(FakeWebSocket.instances[0]!, server);
    await settle();

    expect(sameHistory(store().yDoc!, server)).toBe(true);
    expect(store().selectedNodeId).toBe("alpha");
  });

  test("a reader stays read-only, also after a change from the room", async () => {
    const server = room();
    await connect("read");
    answer(FakeWebSocket.instances[0]!, server);
    await settle();
    expect(store().readOnly).toBe(true);

    const before = Y.encodeStateVector(store().yDoc!);
    yRenameNode(server, "alpha", "Alpha-Raum");
    Y.applyUpdate(store().yDoc!, Y.encodeStateAsUpdate(server, before), SYNC_ORIGIN);

    expect(titles()).toContain("Alpha-Raum");
    expect(store().document?.storage?.permission).toBe("read");
    expect(store().readOnly).toBe(true);
  });

  test("a ticket for reading makes the document read-only", async () => {
    store().setDocument(loaded("write"));
    store().connectSyncUrl("ws://test/ws/doc-1", undefined, undefined, { permission: "read" });
    await settle();
    answer(FakeWebSocket.instances[0]!, room());
    await settle();

    expect(store().readOnly).toBe(true);
  });

  test.each([
    ["another file", "anders.md", "root"],
    ["a root that is not among its nodes", "raum.md", "fehlt"],
  ])("a room state with %s is rejected", async (_case, filePath, rootId) => {
    const server = room();
    server.getMap("meta").set("filePath", filePath);
    server.getMap("meta").set("rootId", rootId);
    const first = await connect();
    answer(FakeWebSocket.instances[0]!, server);
    await settle();

    expect(store().yDoc).toBe(first);
    expect(store().document?.filePath).toBe("raum.md");
    expect(store().document?.rootId).toBe("root");
    expect(FakeWebSocket.instances).toHaveLength(2);
  });

  test("a late answer for the previous note does not change the next one", async () => {
    await connect();
    const reading = FakeWebSocket.instances[0]!;
    reading.open();
    store().setDocument({ ...loaded(), ...parseFile("zweite.md", MARKDOWN.replace("## Alpha", "## Beta")), storage: loaded().storage });
    const second = store().yDoc;
    reading.deliver((encoder) => syncProtocol.writeSyncStep2(encoder, room()));
    await settle();

    expect(store().yDoc).toBe(second);
    expect(titles()).toEqual(["Beta", "Wurzel"]);
    expect(store().syncProvider).toBeNull();
    expect(FakeWebSocket.instances).toHaveLength(1);
  });

  test.each<[string, (reading: FakeWebSocket) => Promise<void>]>([
    ["an input before the answer", async (reading) => {
      reading.open();
      (globals.window as FakeWindow).dispatch("keydown");
      await settle();
    }],
    ["no answer in time", async (reading) => {
      reading.open();
      await new Promise((resolve) => setTimeout(resolve, 2700));
    }],
    ["an error of the reading connection", async (reading) => {
      reading.close();
      await settle();
    }],
  ])("a ticket for reading holds after %s", async (_case, fallBack) => {
    globals.window = new FakeWindow();
    store().setDocument(loaded("write"));
    store().connectSyncUrl("ws://test/ws/doc-1", undefined, undefined, { permission: "read" });
    await settle();
    const first = store().yDoc!;
    await fallBack(FakeWebSocket.instances[0]!);

    expect(store().yDoc).toBe(first);
    expect(FakeWebSocket.instances).toHaveLength(2);
    expect(store().readOnly).toBe(true);

    // The metadata of the Y.Doc naming another right changes nothing.
    first.transact(() => {
      first.getMap("meta").set("storage", loaded("write").storage);
      yRenameNode(first, "alpha", "Alpha-Raum");
    }, SYNC_ORIGIN);
    expect(titles()).toContain("Alpha-Raum");
    expect(store().document?.storage?.permission).toBe("read");
    expect(store().readOnly).toBe(true);
  }, 10_000);

  test("an input before the answer keeps the document, is announced, and a late answer is ignored", async () => {
    const server = room();
    const first = await connect();
    const reading = FakeWebSocket.instances[0]!;
    reading.open();
    store().renameNode("alpha", "Alpha getippt");
    await settle();
    reading.deliver((encoder) => syncProtocol.writeSyncStep2(encoder, server));
    await settle();

    expect(store().yDoc).toBe(first);
    expect(titles()).toContain("Alpha getippt");
    expect(store().canUndo()).toBe(true);
    const live = FakeWebSocket.instances[1]!;
    live.open();
    const types = live.sent.map((message) => decoding.readVarUint(decoding.createDecoder(message)));
    expect(types).toContain(MSG_RECONCILE);
  });

  test("a key press before the answer keeps the document", async () => {
    globals.window = new FakeWindow();
    const first = await connect();
    FakeWebSocket.instances[0]!.open();
    (globals.window as FakeWindow).dispatch("keydown");
    await settle();

    expect(store().yDoc).toBe(first);
    expect(store().syncProvider).not.toBeNull();
  });

  test("an edit made before connecting keeps the document", async () => {
    store().setDocument(loaded());
    const first = store().yDoc;
    store().renameNode("alpha", "Alpha früh");
    store().connectSyncUrl("ws://test/ws/doc-1", undefined, undefined, { permission: "write" });
    await settle();

    expect(store().yDoc).toBe(first);
    expect(store().syncProvider).not.toBeNull();
    // Only the live connection, no reading one.
    expect(FakeWebSocket.instances).toHaveLength(1);
  });

  test("an error of the reading connection leaves the way as before", async () => {
    const first = await connect();
    FakeWebSocket.instances[0]!.close();
    await settle();

    expect(store().yDoc).toBe(first);
    expect(FakeWebSocket.instances).toHaveLength(2);
    expect(store().syncProvider).not.toBeNull();
  });

  test("without an answer the session starts after the timeout", async () => {
    const first = await connect();
    FakeWebSocket.instances[0]!.open();
    await new Promise((resolve) => setTimeout(resolve, 2700));

    expect(store().yDoc).toBe(first);
    expect(FakeWebSocket.instances).toHaveLength(2);
  }, 10_000);

  test("disconnecting while reading starts no session", async () => {
    await connect();
    await store().disconnectSync();
    await settle();

    expect(FakeWebSocket.instances).toHaveLength(1);
    expect(FakeWebSocket.instances[0]!.readyState).toBe(FakeWebSocket.CLOSED);
    expect(store().syncProvider).toBeNull();
  });

  test("a local file is never read from a room", async () => {
    const first = await connect("write", loaded("write", "local"));

    expect(store().yDoc).toBe(first);
    expect(FakeWebSocket.instances).toHaveLength(1);
    expect(store().syncProvider).not.toBeNull();
  });

  test("queued offline edits survive without duplicates", async () => {
    const server = room();
    const base = Y.encodeStateAsUpdate(server);
    const local = new Y.Doc();
    Y.applyUpdate(local, base);
    yRenameNode(local, "alpha", "Alpha offline");
    const storage = createMemoryOfflineStorage();
    await storage.save("ws-1:doc-1", { state: Y.encodeStateAsUpdate(local), base, savedAt: Date.now() });
    setOfflineStorageForTests(storage);

    await connect();

    expect(titles()).toEqual(["Alpha offline", "Wurzel"]);
    expect(yDocToDocument(store().yDoc!).nodes.size).toBe(2);
    expect(FakeWebSocket.instances).toHaveLength(1);
  });
});
