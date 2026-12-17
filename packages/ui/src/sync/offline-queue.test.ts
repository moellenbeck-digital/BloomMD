import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import * as Y from "yjs";
import * as syncProtocol from "y-protocols/sync";
import * as encoding from "lib0/encoding";
import * as decoding from "lib0/decoding";
import { documentToYDoc, parseFile, planOfflineMerge, yDocToDocument, yRenameNode, yAddNode } from "@bloommd/core";
import { SyncProvider } from "./SyncProvider";
import { MSG_DEVICE, MSG_LINEAGE, MSG_RECONCILE, MSG_SYNC } from "./types";
import {
  createIndexedDbOfflineStorage,
  createMemoryOfflineStorage,
  docFromRecord,
  hasPendingChanges,
  hasQueuedEdits,
  offlineKey,
  resolveDeviceLabel,
} from "./offline-queue";

const MARKDOWN = `---
title: Offline
id: offline-1
created: 2026-11-20
updated: 2026-11-20
---

# Wurzel <!-- bloommd:id=root -->

## Alpha <!-- bloommd:id=alpha -->

## Beta <!-- bloommd:id=beta -->

## Gamma <!-- bloommd:id=gamma -->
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
  close(code = 1000, reason = "") {
    this.readyState = FakeWebSocket.CLOSED;
    this.onclose?.({ code, reason });
  }
  open() {
    this.readyState = FakeWebSocket.OPEN;
    this.onopen?.();
  }
  deliver(bytes: Uint8Array) {
    this.onmessage?.({ data: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer });
  }
}

const globals = globalThis as unknown as { WebSocket: unknown };
let originalWebSocket: unknown;
beforeEach(() => {
  originalWebSocket = globals.WebSocket;
  globals.WebSocket = FakeWebSocket;
  FakeWebSocket.instances = [];
});
afterEach(() => {
  globals.WebSocket = originalWebSocket;
});
const latest = () => FakeWebSocket.instances[FakeWebSocket.instances.length - 1]!;

function messageType(bytes: Uint8Array): number {
  return decoding.readVarUint(decoding.createDecoder(bytes));
}

function serverStep2(server: Y.Doc, clientStateVector: Uint8Array): Uint8Array {
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, MSG_SYNC);
  syncProtocol.writeSyncStep2(encoder, server, clientStateVector);
  return encoding.toUint8Array(encoder);
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 15));

function seed() {
  const server = documentToYDoc(parseFile("offline.md", MARKDOWN));
  const doc = new Y.Doc();
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(server));
  return { server, doc };
}

describe("the history id of the room (#861)", () => {
  const claimOf = (bytes: Uint8Array) => {
    const decoder = decoding.createDecoder(bytes);
    decoding.readVarUint(decoder);
    return decoding.readVarString(decoder);
  };

  test("is sent first on every connect, before the device and the offline state", async () => {
    const { doc } = seed();
    yRenameNode(doc, "alpha", "Offline");
    const storage = createMemoryOfflineStorage();
    const base = Y.encodeStateAsUpdate(seed().doc);
    const provider = new SyncProvider({ url: "ws://test", doc, lineageId: "room-history-1", reconnectBaseDelayMs: 1, offline: { key: "k", storage, device: "Gerät A", base } });
    provider.connect();
    latest().open();
    expect(latest().sent.map(messageType).slice(0, 3)).toEqual([MSG_LINEAGE, MSG_DEVICE, MSG_RECONCILE]);
    expect(claimOf(latest().sent[0]!)).toBe("room-history-1");
    latest().close(1006);
    await new Promise((resolve) => setTimeout(resolve, 150));
    latest().open();
    expect(claimOf(latest().sent[0]!)).toBe("room-history-1");
    provider.destroy();
  });

  test("without an id nothing is sent: a state built on this device names no history", () => {
    const { doc } = seed();
    const storage = createMemoryOfflineStorage();
    const provider = new SyncProvider({ url: "ws://test", doc, offline: { key: "k", storage, device: "Gerät A" } });
    provider.connect();
    latest().open();
    expect(latest().sent.map(messageType)).not.toContain(MSG_LINEAGE);
    provider.destroy();
  });

  test("is stored with the record and restored from it; a record without one stays without", async () => {
    const { doc } = seed();
    const storage = createMemoryOfflineStorage();
    const named = new SyncProvider({ url: "ws://test", doc, lineageId: "room-history-1", offline: { key: "named", storage, device: "A", saveDebounceMs: 0 } });
    named.connect();
    latest().open();
    yRenameNode(doc, "alpha", "Offline");
    await settle();
    expect(storage.records.get("named")?.lineageId).toBe("room-history-1");
    named.destroy();

    const own = new SyncProvider({ url: "ws://test", doc: seed().doc, offline: { key: "own", storage, device: "A", saveDebounceMs: 0 } });
    own.connect();
    latest().open();
    yRenameNode((own as unknown as { doc: Y.Doc }).doc, "alpha", "Offline");
    await settle();
    expect(storage.records.get("own")).toBeDefined();
    expect("lineageId" in storage.records.get("own")!).toBe(false);
    own.destroy();
  });

  test("the id of the server is not taken over by the provider", async () => {
    const { doc } = seed();
    const provider = new SyncProvider({ url: "ws://test", doc, reconnectBaseDelayMs: 1, offline: { key: "k", storage: createMemoryOfflineStorage(), device: "A" } });
    provider.connect();
    latest().open();
    const answer = encoding.createEncoder();
    encoding.writeVarUint(answer, MSG_LINEAGE);
    encoding.writeVarString(answer, "room-history-9");
    latest().deliver(encoding.toUint8Array(answer));
    latest().close(1006);
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(FakeWebSocket.instances.length).toBe(2);
    latest().open();
    // The name the server sent is not adopted: a state built on this device names no history, also on the next connect.
    expect(latest().sent.map(messageType)).not.toContain(MSG_LINEAGE);
    provider.destroy();
  });
});

describe("offline queue provider", () => {
  test("announces the device first and sends no offline state while nothing is queued", async () => {
    const { doc } = seed();
    const storage = createMemoryOfflineStorage();
    const provider = new SyncProvider({ url: "ws://test", doc, offline: { key: "k", storage, device: "Gerät A" } });
    provider.connect();
    latest().open();
    const types = latest().sent.map(messageType);
    expect(types[0]).toBe(MSG_DEVICE);
    expect(types).not.toContain(MSG_RECONCILE);
    provider.destroy();
  });

  test("without the offline option no device is announced and an unchanged note sends no offline state", () => {
    const provider = new SyncProvider({ url: "ws://test", doc: new Y.Doc() });
    provider.connect();
    latest().open();
    expect(latest().sent.map(messageType)).not.toContain(MSG_DEVICE);
    expect(latest().sent.map(messageType)).not.toContain(MSG_RECONCILE);
    provider.destroy();
  });

  test("without the offline option an edit before the first sync is announced ahead of the handshake (#861)", () => {
    const doc = documentToYDoc(parseFile("offline.md", MARKDOWN));
    const provider = new SyncProvider({ url: "ws://test", doc });
    yRenameNode(doc, "alpha", "Alpha umbenannt");
    provider.connect();
    latest().open();
    const types = latest().sent.map(messageType);
    expect(types).not.toContain(MSG_DEVICE);
    expect(types.indexOf(MSG_RECONCILE)).toBeGreaterThanOrEqual(0);
    expect(types.indexOf(MSG_RECONCILE)).toBeLessThan(types.indexOf(MSG_SYNC));
    provider.destroy();
  });

  test("without the offline option an edit made while disconnected is announced on the next connection (#861)", async () => {
    const server = documentToYDoc(parseFile("offline.md", MARKDOWN));
    const doc = new Y.Doc();
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(server));
    const provider = new SyncProvider({ url: "ws://test", doc, reconnectBaseDelayMs: 1 });
    provider.connect();
    latest().open();
    // The handshake answer of the server establishes the base.
    latest().deliver(serverStep2(server, Y.encodeStateVector(doc)));
    latest().close(1006);
    yRenameNode(doc, "alpha", "Alpha umbenannt");
    await new Promise((resolve) => setTimeout(resolve, 30));
    latest().open();
    expect(latest().sent.map(messageType)).toContain(MSG_RECONCILE);
    provider.destroy();
  });

  test("without the offline option a note that is still empty at the start gives no base; the fill after open is not announced on the next connection (#861)", async () => {
    // Obsidian and the store open the document empty and fill it after the socket opened.
    const doc = new Y.Doc();
    const provider = new SyncProvider({ url: "ws://test", doc, reconnectBaseDelayMs: 1 });
    provider.connect();
    latest().open();
    documentToYDoc(parseFile("offline.md", MARKDOWN), doc);
    // The connection drops before the server answered anything.
    latest().close(1006);
    await new Promise((resolve) => setTimeout(resolve, 30));
    latest().open();
    expect(FakeWebSocket.instances).toHaveLength(2);
    const types = latest().sent.map(messageType);
    expect(types).not.toContain(MSG_RECONCILE);
    expect(types).toContain(MSG_SYNC);
    expect(provider.getStatus()).toBe("connected");
    provider.destroy();
  });

  test("without the offline option a note that is still empty when the connection ends gives no base, even after the server answered (#861)", async () => {
    // The server answered the handshake while the note was still empty, so the base counts as
    // dirty. The note is filled only after the drop. An empty base at the end of the connection
    // would make that fill look like an offline edit and the next connection would announce it.
    const doc = new Y.Doc();
    const provider = new SyncProvider({ url: "ws://test", doc, reconnectBaseDelayMs: 1 });
    provider.connect();
    latest().open();
    latest().deliver(serverStep2(new Y.Doc(), Y.encodeStateVector(doc)));
    latest().close(1006);
    documentToYDoc(parseFile("offline.md", MARKDOWN), doc);
    await new Promise((resolve) => setTimeout(resolve, 30));
    latest().open();
    expect(FakeWebSocket.instances).toHaveLength(2);
    const types = latest().sent.map(messageType);
    expect(types).not.toContain(MSG_RECONCILE);
    expect(types).toContain(MSG_SYNC);
    provider.destroy();
  });

  test("with a queue a note that is still empty at the start has no base (null, not an empty base); a fill after open is not announced (#861)", async () => {
    // Before #1002 the base of a queue provider was the encoded start state, an empty update for an
    // empty note. Pinned: it is null now, the record stores null and no offline state is announced.
    const doc = new Y.Doc();
    const storage = createMemoryOfflineStorage();
    const provider = new SyncProvider({
      url: "ws://test",
      doc,
      reconnectBaseDelayMs: 1,
      offline: { key: "k", storage, device: "Gerät A", saveDebounceMs: 1 },
    });
    provider.connect();
    latest().open();
    documentToYDoc(parseFile("offline.md", MARKDOWN), doc);
    latest().close(1006);
    await settle();
    const record = storage.records.get("k")!;
    expect(record.base).toBeNull();
    expect(hasQueuedEdits(record)).toBe(false);

    await new Promise((resolve) => setTimeout(resolve, 30));
    latest().open();
    const types = latest().sent.map(messageType);
    expect(types[0]).toBe(MSG_DEVICE);
    expect(types).not.toContain(MSG_RECONCILE);
    expect(types).toContain(MSG_SYNC);
    provider.destroy();
  });

  test("without the offline option the base moves to the state at the end of a connection, so a foreign change is no false conflict (#861)", async () => {
    const { server, doc } = seed();
    const provider = new SyncProvider({ url: "ws://test", doc, reconnectBaseDelayMs: 1 });
    provider.connect();
    latest().open();
    latest().deliver(serverStep2(server, Y.encodeStateVector(doc)));
    // A change of another client arrives while connected.
    let foreign: Uint8Array | null = null;
    server.once("update", (update: Uint8Array) => {
      foreign = update;
    });
    yRenameNode(server, "beta", "Beta fremd");
    const frame = encoding.createEncoder();
    encoding.writeVarUint(frame, MSG_SYNC);
    syncProtocol.writeUpdate(frame, foreign!);
    latest().deliver(encoding.toUint8Array(frame));
    expect(yDocToDocument(doc).nodes.get("beta")!.title).toBe("Beta fremd");
    latest().close(1006);

    // Offline: a local edit here, another change of the room there.
    yRenameNode(doc, "alpha", "Alpha lokal");
    yRenameNode(server, "beta", "Beta zwei");
    await new Promise((resolve) => setTimeout(resolve, 30));
    latest().open();
    const message = latest().sent.find((bytes) => messageType(bytes) === MSG_RECONCILE);
    expect(message).toBeDefined();
    const decoder = decoding.createDecoder(message!);
    decoding.readVarUint(decoder);
    decoding.readVarString(decoder);
    const base = decoding.readVarUint8Array(decoder);
    const local = decoding.readVarUint8Array(decoder);
    // The base holds what both sides had at the end of the connection, the foreign change included.
    expect(yDocToDocument(docFromRecord({ state: base, base, savedAt: 0 })).nodes.get("beta")!.title).toBe("Beta fremd");
    const plan = planOfflineMerge(server, { base, local, device: "", at: Date.now() });
    expect(plan.conflicts).toEqual([]);
    provider.destroy();
  });

  test("without the offline option and before any server answer, close 4014 is no file conflict: the provider connects again without an announced base (#861)", async () => {
    // Room and device built the note from different node ids and an edit came before the first sync.
    const doc = documentToYDoc(parseFile("offline.md", MARKDOWN));
    const failures: string[] = [];
    const provider = new SyncProvider({
      url: "ws://test",
      doc,
      reconnectBaseDelayMs: 1,
      onFailure: (failure) => failures.push(failure.kind),
    });
    yRenameNode(doc, "alpha", "Alpha lokal");
    provider.connect();
    latest().open();
    expect(latest().sent.map(messageType)).toContain(MSG_RECONCILE);
    latest().close(4014, "document-conflict");
    expect(provider.getStatus()).toBe("reconnecting");
    expect(failures).toEqual([]);

    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(FakeWebSocket.instances).toHaveLength(2);
    latest().open();
    const types = latest().sent.map(messageType);
    expect(types).not.toContain(MSG_RECONCILE);
    expect(types).not.toContain(MSG_DEVICE);
    expect(types).toContain(MSG_SYNC);
    expect(provider.getStatus()).toBe("connected");
    // The local state is untouched.
    expect(yDocToDocument(doc).nodes.get("alpha")!.title).toBe("Alpha lokal");
    provider.destroy();
  });

  test("the 4014 fallback that drops an edit logs one line with a fixed category and no content (#861)", async () => {
    const doc = documentToYDoc(parseFile("offline.md", MARKDOWN));
    const provider = new SyncProvider({ url: "ws://test", doc, reconnectBaseDelayMs: 1 });
    yRenameNode(doc, "alpha", "Geheimer Titel");
    const calls: unknown[][] = [];
    const originalWarn = console.warn;
    console.warn = (...args: unknown[]) => void calls.push(args);
    try {
      provider.connect();
      latest().open();
      latest().close(4014, "document-conflict");
    } finally {
      console.warn = originalWarn;
    }
    const dropped = calls.filter((args) => JSON.stringify(args[1] ?? null).includes("first-sync-edit-dropped"));
    expect(dropped).toHaveLength(1);
    expect(dropped[0]![1]).toEqual({ category: "first-sync-edit-dropped" });
    // Neither the text of the edit nor a node id is part of any line of this close.
    const everything = JSON.stringify(calls);
    expect(everything).not.toContain("Geheimer Titel");
    expect(everything).not.toContain("alpha");
    expect(everything).not.toContain("root");
    provider.destroy();
  });

  test("the 4014 fallback without an edit before the first sync logs no drop line (#861)", () => {
    const doc = documentToYDoc(parseFile("offline.md", MARKDOWN));
    const provider = new SyncProvider({ url: "ws://test", doc, reconnectBaseDelayMs: 1 });
    const calls: unknown[][] = [];
    const originalWarn = console.warn;
    console.warn = (...args: unknown[]) => void calls.push(args);
    try {
      provider.connect();
      latest().open();
      latest().close(4014, "document-conflict");
    } finally {
      console.warn = originalWarn;
    }
    expect(JSON.stringify(calls)).not.toContain("first-sync-edit-dropped");
    expect(provider.getStatus()).toBe("reconnecting");
    provider.destroy();
  });

  test("close 4014 after the server answered once stays a document conflict (#861)", async () => {
    const { server, doc } = seed();
    const failures: string[] = [];
    const provider = new SyncProvider({
      url: "ws://test",
      doc,
      reconnectBaseDelayMs: 1,
      onFailure: (failure) => failures.push(failure.kind),
    });
    provider.connect();
    latest().open();
    latest().deliver(serverStep2(server, Y.encodeStateVector(doc)));
    latest().close(1006);
    yRenameNode(doc, "alpha", "Alpha lokal");
    await new Promise((resolve) => setTimeout(resolve, 30));
    latest().open();
    expect(latest().sent.map(messageType)).toContain(MSG_RECONCILE);
    latest().close(4014, "document-conflict");
    expect(provider.getStatus()).toBe("failed");
    expect(failures).toEqual(["document-conflict"]);
    provider.destroy();
  });

  test("offline edits are saved with the base, survive a reload and are handed over first on reconnect", async () => {
    const { server, doc } = seed();
    const storage = createMemoryOfflineStorage();
    const pendingStates: boolean[] = [];
    const provider = new SyncProvider({
      url: "ws://test",
      doc,
      offline: { key: "k", storage, device: "Gerät A", saveDebounceMs: 1, onQueueChange: (pending) => pendingStates.push(pending) },
    });
    provider.connect();
    latest().open();
    // The server answers the handshake: from now on the local state counts as agreed.
    latest().deliver(serverStep2(server, Y.encodeStateVector(doc)));
    await settle();
    expect(storage.records.get("k")?.base).toBeTruthy();
    expect(hasQueuedEdits(storage.records.get("k")!)).toBe(false);

    // The connection drops; edits are made offline.
    latest().close(1006);
    yRenameNode(doc, "alpha", "Alpha-A");
    yAddNode(doc, "root", "Delta");
    await settle();
    const record = storage.records.get("k")!;
    expect(hasQueuedEdits(record)).toBe(true);
    expect(pendingStates.at(-1)).toBe(true);
    // The base did not move with the offline edits.
    expect(yDocToDocument(docFromRecord({ ...record, state: record.base! })).nodes.get("alpha")!.title).toBe("Alpha");
    expect(yDocToDocument(docFromRecord(record)).nodes.get("alpha")!.title).toBe("Alpha-A");
    provider.destroy();

    // A reload: a new provider on a document restored from the record reconnects.
    const restored = docFromRecord(record);
    const second = new SyncProvider({
      url: "ws://test",
      doc: restored,
      offline: { key: "k", storage, device: "Gerät A", base: record.base, saveDebounceMs: 1 },
    });
    second.connect();
    latest().open();
    const types = latest().sent.map(messageType);
    expect(types.slice(0, 2)).toEqual([MSG_DEVICE, MSG_RECONCILE]);
    // The reconcile message is what the server needs: base and full local state.
    const decoder = decoding.createDecoder(latest().sent[1]!);
    decoding.readVarUint(decoder);
    expect(decoding.readVarString(decoder)).toBe("Gerät A");
    const base = decoding.readVarUint8Array(decoder);
    const local = decoding.readVarUint8Array(decoder);
    const plan = planOfflineMerge(server, { base, local, device: "Gerät A", at: Date.now() });
    expect(plan.changed).toBe(true);
    expect(plan.conflicts).toEqual([]);
    plan.commit();
    expect(yDocToDocument(server).nodes.get("alpha")!.title).toBe("Alpha-A");
    // The ordinary handshake follows the offline state.
    expect(types[2]).toBe(MSG_SYNC);
    second.destroy();
  });

  test("a drop before the server answered the handshake keeps the edits queued", async () => {
    const { server, doc } = seed();
    const storage = createMemoryOfflineStorage();
    const provider = new SyncProvider({
      url: "ws://test",
      doc,
      reconnectBaseDelayMs: 1,
      offline: { key: "k", storage, device: "Gerät A", saveDebounceMs: 1 },
    });
    provider.connect();
    latest().open();
    latest().deliver(serverStep2(server, Y.encodeStateVector(doc)));
    latest().close(1006);
    yRenameNode(doc, "alpha", "Alpha-A");
    await settle();

    // The automatic reconnect opens; the handshake is not answered, the connection drops again.
    await new Promise((resolve) => setTimeout(resolve, 30));
    latest().open();
    expect(latest().sent.map(messageType)).toContain(MSG_RECONCILE);
    latest().close(1006);
    await settle();
    expect(hasQueuedEdits(storage.records.get("k")!)).toBe(true);
    provider.destroy();
  });

  test("a failing storage never breaks syncing", async () => {
    const { doc } = seed();
    const storage = {
      load: async () => null,
      save: async () => {
        throw new Error("quota");
      },
      clear: async () => undefined,
    };
    const provider = new SyncProvider({ url: "ws://test", doc, offline: { key: "k", storage, device: "Gerät A", saveDebounceMs: 1 } });
    provider.connect();
    latest().open();
    yRenameNode(doc, "alpha", "Alpha-A");
    await settle();
    expect(provider.getStatus()).toBe("connected");
    provider.destroy();
  });
});

describe("offline queue helpers", () => {
  test("pending changes need a base and a difference", () => {
    const { doc } = seed();
    const base = Y.encodeStateAsUpdate(doc);
    expect(hasPendingChanges(Y.encodeStateAsUpdate(doc), null)).toBe(false);
    expect(hasPendingChanges(Y.encodeStateAsUpdate(doc), base)).toBe(false);
    yRenameNode(doc, "alpha", "Alpha-A");
    expect(hasPendingChanges(Y.encodeStateAsUpdate(doc), base)).toBe(true);
  });

  test("the queue key separates workspaces", () => {
    expect(offlineKey({ workspaceId: "w1", documentId: "d1", filename: "a.md" })).toBe("w1:d1");
    expect(offlineKey({ filename: "a.md" })).toBe("local:a.md");
  });

  test("the device label is stable and can be set", () => {
    const values = new Map<string, string>();
    const storage = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => void values.set(key, value) };
    const generated = resolveDeviceLabel(storage);
    expect(generated).toMatch(/^Gerät /);
    expect(resolveDeviceLabel(storage)).toBe(generated);
    values.set("bloommd-device-label", "Gerät A");
    expect(resolveDeviceLabel(storage)).toBe("Gerät A");
  });

  test("no IndexedDB means no storage", () => {
    expect(createIndexedDbOfflineStorage(undefined)).toBeNull();
  });
});
