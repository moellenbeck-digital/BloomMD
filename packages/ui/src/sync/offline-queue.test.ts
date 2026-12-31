import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import * as Y from "yjs";
import * as syncProtocol from "y-protocols/sync";
import * as encoding from "lib0/encoding";
import * as decoding from "lib0/decoding";
import { documentToYDoc, parseFile, planOfflineMerge, yDocToDocument, yRenameNode, yAddNode } from "@bloommd/core";
import { SyncProvider } from "./SyncProvider";
import { MAX_RECONCILE_LOG_BYTES, MAX_RECONCILE_LOG_ENTRIES, RECONCILE_FRAME_BUDGET_BYTES, MSG_DEVICE, MSG_LINEAGE, MSG_RECONCILE, MSG_RECONCILE_DIFF, CAPABILITY_RECONCILE_DIFF, MSG_SYNC } from "./types";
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

/** The server's MSG_LINEAGE answer; `capabilities` null: the answer of a server from before them (the id only). */
function lineageAnswer(capabilities: number | null, id = "room-history-1"): Uint8Array {
  const answer = encoding.createEncoder();
  encoding.writeVarUint(answer, MSG_LINEAGE);
  encoding.writeVarString(answer, id);
  if (capabilities !== null) encoding.writeVarUint(answer, capabilities);
  return encoding.toUint8Array(answer);
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 15));

function seed(clientID?: number) {
  const server = documentToYDoc(parseFile("offline.md", MARKDOWN));
  const doc = new Y.Doc();
  // A fixed id keeps byte-exact frame sizes the same on every run (the id is stored as a varint).
  if (clientID !== undefined) doc.clientID = clientID;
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

  test("after the 4014 fallback to plain sync, later edits are not collected in the log (#861)", async () => {
    const doc = documentToYDoc(parseFile("offline.md", MARKDOWN));
    const provider = new SyncProvider({ url: "ws://test", doc, lineageId: "room-history-1", reconnectBaseDelayMs: 1 });
    const internals = provider as unknown as { log: Uint8Array[]; logBytes: number; lineageId: string | undefined };
    yRenameNode(doc, "alpha", "Alpha lokal");
    expect(internals.log.length).toBeGreaterThan(0);
    provider.connect();
    latest().open();
    latest().close(4014, "document-conflict");
    expect(internals.lineageId).toBeUndefined();
    expect(internals.log).toHaveLength(0);
    // The plain connection comes up, the server answers, and the connection drops: now `base` is set again.
    await new Promise((resolve) => setTimeout(resolve, 30));
    latest().open();
    expect(latest().sent.map(messageType)).not.toContain(MSG_RECONCILE);
    latest().deliver(serverStep2(new Y.Doc(), Y.encodeStateVector(doc)));
    latest().close(1006);
    expect((provider as unknown as { base: Uint8Array | null }).base).not.toBeNull();
    // Edits from here on are neither sent nor saved as a log, so nothing is collected for them.
    yRenameNode(doc, "beta", "Beta lokal");
    doc.getText("probe").insert(0, "y");
    expect(internals.log).toHaveLength(0);
    expect(internals.logBytes).toBe(0);
    provider.destroy();
  });

  test("recordUpdate itself collects nothing without a history id; the guard and doc.off are both intended (#861)", () => {
    // The 4014 fallback also detaches the handler (`doc.off`), so that path alone cannot show the guard in
    // `recordUpdate`. Here the handler stays attached and only the id is gone: the guard must hold alone.
    const doc = documentToYDoc(parseFile("offline.md", MARKDOWN));
    const provider = new SyncProvider({ url: "ws://test", doc, lineageId: "room-history-1", reconnectBaseDelayMs: 1 });
    const internals = provider as unknown as {
      log: Uint8Array[];
      logBytes: number;
      lineageId: string | undefined;
      base: Uint8Array | null;
      recordUpdate: (update: Uint8Array) => void;
    };
    expect(internals.base).not.toBeNull();
    // Control: with the id, the same call collects, so the test below cannot pass for another reason.
    internals.recordUpdate(new Uint8Array([1, 2, 3]));
    expect(internals.log).toHaveLength(1);
    expect(internals.logBytes).toBe(3);
    internals.log = [];
    internals.logBytes = 0;

    internals.lineageId = undefined;
    internals.recordUpdate(new Uint8Array([1, 2, 3]));
    yRenameNode(doc, "alpha", "Alpha lokal"); // the attached handler calls recordUpdate too
    expect(internals.log).toHaveLength(0);
    expect(internals.logBytes).toBe(0);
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

describe("the change log of the device (#1099)", () => {
  /** The reconcile frame of a connection: base, local, and the appendix (null when no bytes follow `local`). */
  function reconcileOf(bytes: Uint8Array) {
    const decoder = decoding.createDecoder(bytes);
    expect(decoding.readVarUint(decoder)).toBe(MSG_RECONCILE);
    decoding.readVarString(decoder);
    const base = decoding.readVarUint8Array(decoder);
    const local = decoding.readVarUint8Array(decoder);
    if (!decoding.hasContent(decoder)) return { base, local, log: null };
    const count = decoding.readVarUint(decoder);
    const log: Uint8Array[] = [];
    for (let index = 0; index < count; index++) log.push(decoding.readVarUint8Array(decoder));
    expect(decoding.hasContent(decoder)).toBe(false);
    return { base, local, log };
  }
  const reconcilesOf = (ws: FakeWebSocket) => ws.sent.filter((bytes) => messageType(bytes) === MSG_RECONCILE).map(reconcileOf);
  const stateOf = (base: Uint8Array, log: Uint8Array[]) => {
    const doc = new Y.Doc();
    Y.applyUpdate(doc, base);
    for (const entry of log) Y.applyUpdate(doc, entry);
    return doc;
  };
  /** A provider with a base that was already agreed on, then an offline edit; `lineageId` null: a device that names none. */
  function offlineProvider(lineageId: string | null, edit: (doc: Y.Doc) => void = (doc) => { yRenameNode(doc, "alpha", "Alpha-A"); yAddNode(doc, "root", "Delta"); }) {
    const { doc } = seed();
    const base = Y.encodeStateAsUpdate(doc);
    const storage = createMemoryOfflineStorage();
    const provider = new SyncProvider({
      url: "ws://test",
      doc,
      ...(lineageId ? { lineageId } : {}),
      reconnectBaseDelayMs: 1,
      offline: { key: "k", storage, device: "Gerät A", base, saveDebounceMs: 1 },
    });
    edit(doc);
    return { provider, doc, base, storage };
  }

  test("announceOfflineState appends the log: a count, then every update since the base in order", () => {
    const { provider, doc, base } = offlineProvider("room-history-1");
    provider.connect();
    latest().open();
    const [reconcile] = reconcilesOf(latest());
    expect(reconcile!.log).toHaveLength(2);
    expect(Y.encodeStateAsUpdate(stateOf(base, reconcile!.log!))).toEqual(Y.encodeStateAsUpdate(doc));
    // The entries are single updates: the first has only the rename.
    expect(yDocToDocument(stateOf(base, reconcile!.log!.slice(0, 1))).nodes.get("alpha")!.title).toBe("Alpha-A");
    expect(yDocToDocument(stateOf(base, reconcile!.log!.slice(0, 1))).nodes.size).toBe(yDocToDocument(stateOf(base, [])).nodes.size);
    provider.destroy();
  });

  test("the log holds received updates too, in the order the document took them", () => {
    const { server, doc } = seed();
    const base = Y.encodeStateAsUpdate(doc);
    const provider = new SyncProvider({ url: "ws://test", doc, lineageId: "room-history-1", reconnectBaseDelayMs: 1 });
    provider.connect();
    latest().open();
    // A live update of another device arrives before the handshake is answered; then an own edit.
    const before = Y.encodeStateVector(server);
    yRenameNode(server, "beta", "Beta-fremd");
    const live = encoding.createEncoder();
    encoding.writeVarUint(live, MSG_SYNC);
    syncProtocol.writeUpdate(live, Y.encodeStateAsUpdate(server, before));
    latest().deliver(encoding.toUint8Array(live));
    yRenameNode(doc, "alpha", "Alpha-A");
    latest().close(1006);
    // Nothing was answered: the base stays, and the next connection carries both entries.
    return new Promise<void>((resolve) => setTimeout(() => {
      latest().open();
      const reconcile = reconcilesOf(latest()).at(-1)!;
      expect(reconcile.log).toHaveLength(2);
      const titles = (log: Uint8Array[]) => { const nodes = yDocToDocument(stateOf(base, log)).nodes; return [nodes.get("beta")!.title, nodes.get("alpha")!.title]; };
      expect(titles(reconcile.log!.slice(0, 1))).toEqual(["Beta-fremd", "Alpha"]);
      expect(titles(reconcile.log!)).toEqual(["Beta-fremd", "Alpha-A"]);
      provider.destroy();
      resolve();
    }, 30));
  });

  test("without an id no appendix: the frame ends after `local` (a device that names no history)", () => {
    const { provider } = offlineProvider(null);
    provider.connect();
    latest().open();
    expect(reconcilesOf(latest())[0]!.log).toBeNull();
    provider.destroy();
  });

  test("over the cap no appendix, and none later: the log is dropped whole, not rebuilt until the base moves", async () => {
    const { provider, doc, base, storage } = offlineProvider("room-history-1", (doc) => yRenameNode(doc, "alpha", "x".repeat(MAX_RECONCILE_LOG_BYTES + 1)));
    provider.connect();
    latest().open();
    expect(reconcilesOf(latest())[0]!.log).toBeNull();
    // A small edit afterwards does not bring the log back.
    latest().close(1006);
    yRenameNode(doc, "beta", "Beta-A");
    await settle();
    expect(storage.records.get("k")!.logGone).toBe(true);
    expect(storage.records.get("k")!.log).toBeUndefined();
    await new Promise((resolve) => setTimeout(resolve, 40));
    latest().open();
    expect(reconcilesOf(latest()).at(-1)!.log).toBeNull();
    // The record is still complete without the log.
    expect(hasQueuedEdits(storage.records.get("k")!)).toBe(true);
    expect(storage.records.get("k")!.base).toEqual(base);
    provider.destroy();
  });

  // One typed character is one update of about 18 bytes, so `count` of them are `count` log entries and the
  // byte cap (26 bytes per entry at 10,000 entries) is not reached first. A rename (about 30 bytes) would reach it.
  const editTimes = (doc: Y.Doc, count: number) => {
    const text = doc.getText("probe");
    for (let i = 0; i < count; i++) text.insert(text.length, "x");
  };

  test("exactly the most entries are still sent", () => {
    const { provider, doc } = offlineProvider("room-history-1", () => undefined);
    editTimes(doc, MAX_RECONCILE_LOG_ENTRIES);
    provider.connect();
    latest().open();
    const log = reconcilesOf(latest())[0]!.log;
    expect(log).toHaveLength(MAX_RECONCILE_LOG_ENTRIES);
    expect(log!.reduce((sum, entry) => sum + entry.length, 0)).toBeLessThanOrEqual(MAX_RECONCILE_LOG_BYTES);
    provider.destroy();
  });

  test("one entry over the limit: no appendix, and none after a later small edit either", async () => {
    const { provider, doc, storage } = offlineProvider("room-history-1", () => undefined);
    editTimes(doc, MAX_RECONCILE_LOG_ENTRIES + 1);
    const internals = provider as unknown as { logGone: boolean; log: Uint8Array[] };
    expect(internals.logGone).toBe(true);
    expect(internals.log).toHaveLength(0);
    provider.connect();
    latest().open();
    expect(reconcilesOf(latest())[0]!.log).toBeNull();
    latest().close(1006);
    yRenameNode(doc, "beta", "Beta-A");
    await settle();
    expect(internals.logGone).toBe(true);
    expect(storage.records.get("k")!.logGone).toBe(true);
    expect(storage.records.get("k")!.log).toBeUndefined();
    await new Promise((resolve) => setTimeout(resolve, 40));
    latest().open();
    expect(reconcilesOf(latest()).at(-1)!.log).toBeNull();
    expect(hasQueuedEdits(storage.records.get("k")!)).toBe(true);
    provider.destroy();
  });

  test("a stored log over the entry limit loads as dropped", () => {
    const { doc } = seed();
    const base = Y.encodeStateAsUpdate(doc);
    const entry = new Uint8Array([0, 0]);
    const provider = new SyncProvider({
      url: "ws://test",
      doc,
      lineageId: "room-history-1",
      offline: { key: "k", storage: createMemoryOfflineStorage(), device: "Gerät A", base, log: new Array(MAX_RECONCILE_LOG_ENTRIES + 1).fill(entry), saveDebounceMs: 1 },
    });
    const internals = provider as unknown as { logGone: boolean; log: Uint8Array[] };
    expect(internals.logGone).toBe(true);
    expect(internals.log).toHaveLength(0);
    provider.destroy();
  });

  // The client id is stored as a varint, so it moves the frame size by a few bytes. The border is estimated
  // with the same id that is measured, once with a small and once with a very large id.
  test.each([
    ["small client id", 1],
    ["very large client id", 4_000_000_000],
  ])("the appendix never takes a frame over the budget, prefixes included: the log goes first at the border (%s)", (_name, clientID) => {
    // A frame that carries `size` characters twice (base and local); one typed character is the only log entry.
    const frameAt = (size: number, withLog: boolean) => {
      const { doc } = seed(clientID);
      doc.getText("big").insert(0, "x".repeat(size));
      const base = Y.encodeStateAsUpdate(doc);
      const provider = new SyncProvider({
        url: "ws://test",
        doc,
        lineageId: "room-history-1",
        offline: { key: "k", storage: createMemoryOfflineStorage(), device: "Gerät A", base, saveDebounceMs: 1 },
      });
      doc.getText("probe").insert(0, "y");
      if (!withLog) (provider as unknown as { logGone: boolean }).logGone = true;
      provider.connect();
      latest().open();
      // A frame over the budget waits for the server's capability answer; this server names none.
      if (!latest().sent.some((bytes) => messageType(bytes) === MSG_RECONCILE)) latest().deliver(lineageAnswer(0));
      const frame = latest().sent.find((bytes) => messageType(bytes) === MSG_RECONCILE)!;
      provider.destroy();
      return { frame, log: reconcileOf(frame).log };
    };
    const probe = 400_000;
    const perChar = (frameAt(probe + 1000, false).frame.length - frameAt(probe, false).frame.length) / 1000;
    const border = Math.floor(probe + (RECONCILE_FRAME_BUDGET_BYTES - frameAt(probe, false).frame.length) / perChar);
    let withLog = 0;
    let withoutLog = 0;
    for (let size = border - 40; size <= border + 40; size += 4) {
      const { frame, log } = frameAt(size, true);
      const plain = frameAt(size, false).frame.length;
      // A frame that fits without the log fits with it; one that is over without it (#1077) gets no appendix either.
      if (plain <= RECONCILE_FRAME_BUDGET_BYTES) expect(frame.length).toBeLessThanOrEqual(RECONCILE_FRAME_BUDGET_BYTES);
      else expect(log).toBeNull();
      if (log) withLog++;
      else if (plain <= RECONCILE_FRAME_BUDGET_BYTES) withoutLog++;
    }
    // The sweep crosses the border: some frames still carry the log, and the larger ones do not.
    expect(withLog).toBeGreaterThan(0);
    expect(withoutLog).toBeGreaterThan(0);
  });

  test("the sum counts, not one entry: two entries under the cap, together over it, are dropped whole", () => {
    const { provider, doc } = offlineProvider("room-history-1", () => undefined);
    yRenameNode(doc, "alpha", "a".repeat(MAX_RECONCILE_LOG_BYTES / 2));
    yRenameNode(doc, "beta", "b".repeat(MAX_RECONCILE_LOG_BYTES / 2));
    provider.connect();
    latest().open();
    expect(reconcilesOf(latest())[0]!.log).toBeNull();
    provider.destroy();
  });

  test("the log is empty when the base moves, and is built again from there", async () => {
    const { server, doc } = seed();
    const storage = createMemoryOfflineStorage();
    const provider = new SyncProvider({ url: "ws://test", doc, lineageId: "room-history-1", offline: { key: "k", storage, device: "Gerät A", saveDebounceMs: 1 } });
    const logOf = () => (provider as unknown as { log: Uint8Array[] }).log;
    provider.connect();
    latest().open();
    latest().deliver(serverStep2(server, Y.encodeStateVector(doc)));
    await settle();
    // Typed after the handshake was answered: one entry since the base.
    yRenameNode(doc, "alpha", "Alpha-A");
    await settle();
    expect(logOf()).toHaveLength(1);
    expect(storage.records.get("k")!.log).toHaveLength(1);
    // The server answers for that edit (#861: only an answer moves the base): the base moves, the log starts again.
    latest().deliver(serverStep2(server, Y.encodeStateVector(doc)));
    await settle();
    expect(logOf()).toHaveLength(0);
    expect(storage.records.get("k")!.log).toEqual([]);
    latest().close(1006);
    yRenameNode(doc, "beta", "Beta-A");
    expect(logOf()).toHaveLength(1);
    provider.destroy();
  });

  test("a dropped log is built again once the base moves", async () => {
    const { server, doc } = seed();
    const storage = createMemoryOfflineStorage();
    const provider = new SyncProvider({ url: "ws://test", doc, lineageId: "room-history-1", offline: { key: "k", storage, device: "Gerät A", saveDebounceMs: 1 } });
    const internals = provider as unknown as { logGone: boolean };
    provider.connect();
    latest().open();
    latest().deliver(serverStep2(server, Y.encodeStateVector(doc)));
    await settle();
    yRenameNode(doc, "alpha", "x".repeat(MAX_RECONCILE_LOG_BYTES + 1));
    expect(internals.logGone).toBe(true);
    latest().deliver(serverStep2(server, Y.encodeStateVector(doc)));
    await settle();
    expect(internals.logGone).toBe(false);
    expect(storage.records.get("k")!.logGone).toBeUndefined();
    provider.destroy();
  });

  test("a reload keeps the log: record to document to provider, the frame carries the same entries", async () => {
    const { provider, storage } = offlineProvider("room-history-1");
    await settle();
    provider.destroy();
    const record = storage.records.get("k")!;
    expect(record.lineageId).toBe("room-history-1");
    expect(record.log).toHaveLength(2);

    const second = new SyncProvider({
      url: "ws://test",
      doc: docFromRecord(record),
      lineageId: record.lineageId,
      offline: { key: "k", storage, device: "Gerät A", base: record.base, log: record.log, logGone: record.logGone, saveDebounceMs: 1 },
    });
    second.connect();
    latest().open();
    const reconcile = reconcilesOf(latest())[0]!;
    expect(reconcile.log).toEqual(record.log!);
    expect(Y.encodeStateAsUpdate(stateOf(reconcile.base, reconcile.log!))).toEqual(Y.encodeStateAsUpdate(docFromRecord(record)));
    second.destroy();
  });

  test("a record from before the log (no field) restores without error and sends no log, also for new edits", async () => {
    const { doc } = seed();
    const base = Y.encodeStateAsUpdate(doc);
    yRenameNode(doc, "alpha", "Alpha-A");
    const old = { state: Y.encodeStateAsUpdate(doc), base, savedAt: 1, lineageId: "room-history-1" };
    const storage = createMemoryOfflineStorage();
    const provider = new SyncProvider({ url: "ws://test", doc: docFromRecord(old), lineageId: old.lineageId, offline: { key: "k", storage, device: "Gerät A", base, saveDebounceMs: 1 } });
    yRenameNode((provider as unknown as { doc: Y.Doc }).doc, "beta", "Beta-A");
    provider.connect();
    latest().open();
    expect(reconcilesOf(latest())[0]!.log).toBeNull();
    await settle();
    // The record is written with the marker, so the next reload does not start a partial log.
    expect(storage.records.get("k")!.logGone).toBe(true);
    provider.destroy();
  });

  test("an old record without pending edits starts an empty log", () => {
    const { doc } = seed();
    const base = Y.encodeStateAsUpdate(doc);
    const provider = new SyncProvider({ url: "ws://test", doc, lineageId: "room-history-1", offline: { key: "k", storage: createMemoryOfflineStorage(), device: "Gerät A", base } });
    yRenameNode(doc, "alpha", "Alpha-A");
    provider.connect();
    latest().open();
    expect(reconcilesOf(latest())[0]!.log).toHaveLength(1);
    provider.destroy();
  });

  test("sendWaitingEdits carries the log since the base of that frame", async () => {
    const { server, doc } = seed();
    const base = Y.encodeStateAsUpdate(doc);
    const provider = new SyncProvider({ url: "ws://test", doc, lineageId: "room-history-1", reconnectBaseDelayMs: 1 });
    provider.connect();
    latest().open();
    // An edit while the handshake is open waits; the next server message sends it as a reconcile.
    yRenameNode(doc, "alpha", "Alpha-A");
    expect(reconcilesOf(latest())).toHaveLength(0);
    latest().deliver(syncStep1Of(server));
    const [first] = reconcilesOf(latest());
    expect(first!.log).toHaveLength(1);
    expect(yDocToDocument(stateOf(first!.base, first!.log!)).nodes.get("alpha")!.title).toBe("Alpha-A");
    expect(Y.encodeStateAsUpdate(stateOf(base, first!.log!))).toEqual(Y.encodeStateAsUpdate(doc));
    // A second edit: the next frame's base already holds the first; its log is the second entry only.
    yRenameNode(doc, "beta", "Beta-A");
    latest().deliver(syncStep1Of(server));
    const second = reconcilesOf(latest())[1]!;
    expect(second.log).toHaveLength(1);
    expect(yDocToDocument(stateOf(second.base, second.log!)).nodes.get("beta")!.title).toBe("Beta-A");
    provider.destroy();
  });

  test("sendWaitingEdits sends no log for a device without an id", () => {
    const { server, doc } = seed();
    const provider = new SyncProvider({ url: "ws://test", doc });
    provider.connect();
    latest().open();
    yRenameNode(doc, "alpha", "Alpha-A");
    latest().deliver(syncStep1Of(server));
    expect(reconcilesOf(latest())[0]!.log).toBeNull();
    provider.destroy();
  });

  test("the 4014 fallback drops the base and the log with it", () => {
    const { doc } = seed();
    const provider = new SyncProvider({ url: "ws://test", doc, lineageId: "room-history-1", reconnectBaseDelayMs: 1 });
    const internals = provider as unknown as { log: Uint8Array[] };
    provider.connect();
    latest().open();
    yRenameNode(doc, "alpha", "Alpha-A");
    expect(internals.log).toHaveLength(1);
    latest().close(4014);
    expect(internals.log).toHaveLength(0);
    provider.destroy();
  });
});

describe("the change log while a probe is unanswered (#861)", () => {
  /** A device with a history id and an offline queue whose handshake was answered. */
  function connected(extra?: (doc: Y.Doc) => void) {
    const { server, doc } = seed();
    extra?.(doc);
    const base = Y.encodeStateAsUpdate(doc);
    const storage = createMemoryOfflineStorage();
    const provider = new SyncProvider({
      url: "ws://test",
      doc,
      lineageId: "room-history-1",
      reconnectBaseDelayMs: 1,
      offline: { key: "k", storage, device: "Gerät A", base, saveDebounceMs: 1 },
    });
    const internals = provider as unknown as { log: Uint8Array[]; base: Uint8Array; logCovered: number; candidates: Map<number, unknown> };
    provider.connect();
    latest().open();
    latest().deliver(serverStep2(server, Y.encodeStateVector(doc)));
    return { server, doc, provider, internals, storage };
  }
  const answer = (server: Y.Doc, doc: Y.Doc) => latest().deliver(serverStep2(server, Y.encodeStateVector(doc)));
  /** What the server sends live when another device changed a node. */
  function liveRename(server: Y.Doc, id: string, title: string): Uint8Array {
    const before = Y.encodeStateVector(server);
    yRenameNode(server, id, title);
    const live = encoding.createEncoder();
    encoding.writeVarUint(live, MSG_SYNC);
    syncProtocol.writeUpdate(live, Y.encodeStateAsUpdate(server, before));
    return encoding.toUint8Array(live);
  }
  const reconcileLog = (bytes: Uint8Array) => {
    const decoder = decoding.createDecoder(bytes);
    decoding.readVarUint(decoder);
    decoding.readVarString(decoder);
    const base = decoding.readVarUint8Array(decoder);
    decoding.readVarUint8Array(decoder);
    const log: Uint8Array[] = [];
    if (decoding.hasContent(decoder)) {
      const count = decoding.readVarUint(decoder);
      for (let index = 0; index < count; index++) log.push(decoding.readVarUint8Array(decoder));
    }
    return { base, log };
  };
  const stateWith = (base: Uint8Array, log: Uint8Array[]) => {
    const doc = new Y.Doc();
    Y.applyUpdate(doc, base);
    for (const entry of log) Y.applyUpdate(doc, entry);
    return Y.encodeStateAsUpdate(doc);
  };

  test("an answer that comes after the base moved does not take an unanswered edit out of the log", async () => {
    const { server, doc, provider, internals } = connected();
    await settle();
    // First edit: answered. The answer makes it known to the room and the save is still waiting
    // when the second edit leaves, so its probe notes a log of two entries.
    yRenameNode(doc, "alpha", "A1");
    answer(server, doc);
    yRenameNode(doc, "beta", "B1");
    // The save moves the base past the first entry: the second probe now stands for a log of one.
    await settle();
    expect(internals.log).toHaveLength(1);
    // A third edit, then the answer for the second probe. It confirms the second edit and not the third.
    yRenameNode(doc, "gamma", "C1");
    answer(server, doc);
    await settle();
    expect(internals.log).toHaveLength(1);
    // The next connection carries the third edit in the log.
    latest().close(1006);
    await new Promise((resolve) => setTimeout(resolve, 40));
    latest().open();
    // The reconcile waits for the room's history id.
    latest().deliver(lineageAnswer(0, "room-history-1"));
    const { base, log } = reconcileLog(latest().sent.filter((bytes) => messageType(bytes) === MSG_RECONCILE).at(-1)!);
    expect(stateWith(base, log)).toEqual(Y.encodeStateAsUpdate(doc));
    provider.destroy();
  });

  test("a note whose reconcile does not fit one frame: the log starts from nothing and later edits stay in it", async () => {
    // The server names no difference frames yet, so base and state together are over the budget.
    const { server, doc, provider, internals } = connected((doc) => doc.getText("big").insert(0, "x".repeat(540_000)));
    await settle();
    yRenameNode(doc, "alpha", "A1");
    answer(server, doc);
    // The save finds a reconcile that cannot be sent: the base takes the whole state, the log is empty.
    await settle();
    expect(internals.log).toHaveLength(0);
    expect(internals.logCovered).toBe(0);
    expect(internals.candidates.size).toBe(0);
    // Now the server names difference frames: the reconcile fits again.
    latest().deliver(lineageAnswer(CAPABILITY_RECONCILE_DIFF));
    yRenameNode(doc, "beta", "B1");
    latest().deliver(liveRename(server, "gamma", "G-fremd"));
    await settle();
    // The edit after the fallback is still in the log: base and log together are the local state, and
    // the base did not move past the edit.
    expect(stateWith(internals.base, internals.log)).toEqual(Y.encodeStateAsUpdate(doc));
    const baseDoc = new Y.Doc();
    Y.applyUpdate(baseDoc, internals.base);
    expect(yDocToDocument(baseDoc).nodes.get("beta")!.title).toBe("Beta");
    provider.destroy();
  });

  // Where the last connection ended is kept in memory only (the stored format does not change).
  describe("where the last connection ended (memory only)", () => {
    const reconcilesAfterDrop = async () => {
      const { server, doc, provider, storage } = connected();
      await settle();
      yRenameNode(doc, "alpha", "A1");
      await settle();
      latest().close(1006);
      await settle();
      return { server, doc, provider, storage };
    };
    const reconcileFrames = () => latest().sent.filter((bytes) => messageType(bytes) === MSG_RECONCILE).map(reconcileLog);
    const baseTitle = (base: Uint8Array) => {
      const doc = new Y.Doc();
      Y.applyUpdate(doc, base);
      return yDocToDocument(doc).nodes.get("alpha")!.title;
    };

    test("the same provider, a room with another history: the edit is not sent again, as on main", async () => {
      const { provider } = await reconcilesAfterDrop();
      await new Promise((resolve) => setTimeout(resolve, 40));
      latest().open();
      // The reconcile waits for the room's history id.
      expect(reconcileFrames()).toHaveLength(0);
      latest().deliver(lineageAnswer(0, "another-room-history"));
      // The base moved to the end of the last connection, so nothing is left to reconcile.
      expect(reconcileFrames()).toHaveLength(0);
      expect(baseTitle((provider as unknown as { base: Uint8Array }).base)).toBe("A1");
      provider.destroy();
    });

    test("after a restart that point is unknown: the reconcile goes out at once with the older base", async () => {
      const { storage, provider } = await reconcilesAfterDrop();
      provider.destroy();
      const record = storage.records.get("k")!;
      const second = new SyncProvider({
        url: "ws://test",
        doc: docFromRecord(record),
        lineageId: record.lineageId,
        offline: { key: "k", storage, device: "Gerät A", base: record.base, log: record.log, logGone: record.logGone, saveDebounceMs: 1 },
      });
      second.connect();
      latest().open();
      const frames = reconcileFrames();
      expect(frames).toHaveLength(1);
      // The base is the older one: it does not hold the edit the last connection sent.
      expect(baseTitle(frames[0]!.base)).toBe("Alpha");
      second.destroy();
    });
  });
});

/** A server's SyncStep1 for its document: any server message makes the provider send waiting edits. */
function syncStep1Of(server: Y.Doc): Uint8Array {
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, MSG_SYNC);
  syncProtocol.writeSyncStep1(encoder, server);
  return encoding.toUint8Array(encoder);
}

describe("a reconcile over the size budget: the difference format (#1099)", () => {
  const BIG = 540_000; // base and local, each whole, are over 1 MiB together; base and the difference are not

  /** A device with a note of `size` characters and one offline edit; `extra` runs before the connection. */
  function device({ size = BIG, lineageId, waitMs = 5_000, extra }: { size?: number; lineageId?: string; waitMs?: number; extra?: (doc: Y.Doc) => void } = {}) {
    const { doc } = seed();
    doc.getText("big").insert(0, "x".repeat(size));
    const base = Y.encodeStateAsUpdate(doc);
    extra?.(doc);
    const provider = new SyncProvider({
      url: "ws://test",
      doc,
      ...(lineageId ? { lineageId } : {}),
      capabilityWaitMs: waitMs,
      reconnectBaseDelayMs: 1,
      offline: { key: "k", storage: createMemoryOfflineStorage(), device: "Gerät A", base, saveDebounceMs: 1 },
    });
    doc.getText("probe").insert(0, "y");
    provider.connect();
    latest().open();
    return { provider, doc, base };
  }
  const types = () => latest().sent.map(messageType);

  /** The local state of a difference frame, rebuilt the way the server does it, and whether the vector matches. */
  function stateOfDifference(bytes: Uint8Array) {
    const decoder = decoding.createDecoder(bytes);
    expect(decoding.readVarUint(decoder)).toBe(MSG_RECONCILE_DIFF);
    decoding.readVarString(decoder);
    const base = decoding.readVarUint8Array(decoder);
    const difference = decoding.readVarUint8Array(decoder);
    const vector = decoding.readVarUint8Array(decoder);
    const rebuilt = new Y.Doc();
    Y.applyUpdate(rebuilt, base);
    Y.applyUpdate(rebuilt, difference);
    expect(rebuilt.store.pendingStructs).toBeNull();
    expect(Y.decodeStateVector(Y.encodeStateVector(rebuilt))).toEqual(Y.decodeStateVector(vector));
    return { rebuilt, base, difference };
  }

  test("a small note sends the whole frame at once: no question, no waiting", () => {
    const { provider } = device({ size: 100 });
    expect(types().slice(0, 3)).toEqual([MSG_DEVICE, MSG_RECONCILE, MSG_SYNC]);
    expect(types()).not.toContain(MSG_LINEAGE);
    provider.destroy();
  });

  test("a big note without a claim asks once and sends nothing else until the answer is here", () => {
    const { provider } = device();
    expect(types()).toEqual([MSG_DEVICE, MSG_LINEAGE]); // the handshake waits behind the reconcile
    const ask = decoding.createDecoder(latest().sent[1]!);
    decoding.readVarUint(ask);
    expect(decoding.readVarString(ask)).toBe(""); // an empty claim names no history
    provider.destroy();
  });

  test("a big note with a claim does not ask a second time", () => {
    const { provider } = device({ lineageId: "room-history-1" });
    expect(types()).toEqual([MSG_LINEAGE, MSG_DEVICE]);
    provider.destroy();
  });

  test("the answer names the capability: the difference goes first, within the budget, then the waiting frames in order", () => {
    const { provider, doc } = device({ lineageId: "room-history-1" });
    latest().deliver(lineageAnswer(CAPABILITY_RECONCILE_DIFF));
    const sent = types();
    expect(sent.slice(0, 3)).toEqual([MSG_LINEAGE, MSG_DEVICE, MSG_RECONCILE_DIFF]);
    expect(sent).not.toContain(MSG_RECONCILE);
    expect(sent.indexOf(MSG_RECONCILE_DIFF)).toBeLessThan(sent.indexOf(MSG_SYNC));
    const frame = latest().sent[2]!;
    expect(frame.length).toBeLessThan(RECONCILE_FRAME_BUDGET_BYTES);
    const { rebuilt } = stateOfDifference(frame);
    expect(Y.encodeStateAsUpdate(rebuilt)).toEqual(Y.encodeStateAsUpdate(doc));
    expect(rebuilt.getText("probe").toString()).toBe("y");
    provider.destroy();
  });

  test("the difference frame carries the log, as the whole frame does", () => {
    const { provider } = device({ lineageId: "room-history-1" });
    latest().deliver(lineageAnswer(CAPABILITY_RECONCILE_DIFF));
    const decoder = decoding.createDecoder(latest().sent[2]!);
    decoding.readVarUint(decoder);
    decoding.readVarString(decoder);
    for (let index = 0; index < 3; index++) decoding.readVarUint8Array(decoder);
    expect(decoding.hasContent(decoder)).toBe(true);
    expect(decoding.readVarUint(decoder)).toBe(1); // the one typed character
    provider.destroy();
  });

  test("an older server answers with the id only: the whole frame goes, as before", () => {
    const { provider } = device({ lineageId: "room-history-1" });
    latest().deliver(lineageAnswer(null));
    expect(types().slice(0, 3)).toEqual([MSG_LINEAGE, MSG_DEVICE, MSG_RECONCILE]);
    expect(types()).not.toContain(MSG_RECONCILE_DIFF);
    provider.destroy();
  });

  test("an answer without the capability bit: the whole frame goes", () => {
    const { provider } = device();
    latest().deliver(lineageAnswer(2));
    expect(types()).toContain(MSG_RECONCILE);
    expect(types()).not.toContain(MSG_RECONCILE_DIFF);
    provider.destroy();
  });

  test("a server that never answers: after the wait the whole frame goes, then the rest", async () => {
    const { provider } = device({ waitMs: 20 });
    expect(types()).not.toContain(MSG_RECONCILE);
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(types().slice(0, 3)).toEqual([MSG_DEVICE, MSG_LINEAGE, MSG_RECONCILE]);
    expect(types()).toContain(MSG_SYNC);
    provider.destroy();
  });

  test("an answer that arrived before the frame is built: no waiting, and a small frame stays whole", () => {
    const { provider } = device({ lineageId: "room-history-1", size: 100 });
    latest().deliver(lineageAnswer(CAPABILITY_RECONCILE_DIFF));
    expect(types()).toContain(MSG_RECONCILE); // a small frame stays whole even when the capability is known
    expect(types()).not.toContain(MSG_RECONCILE_DIFF);
    provider.destroy();
  });

  test("an edit made while the reconcile waits is not lost: it goes out after the release", () => {
    const { provider, doc } = device({ lineageId: "room-history-1" });
    doc.getText("probe").insert(1, "z"); // during the wait
    latest().deliver(lineageAnswer(CAPABILITY_RECONCILE_DIFF));
    // The handshake goes on: the server answers the device's SyncStep1.
    latest().deliver(serverStep2(seed().server, Y.encodeStateVector(doc)));
    const frames = latest().sent.filter((bytes) => messageType(bytes) === MSG_RECONCILE_DIFF);
    expect(frames.length).toBe(2);
    expect(stateOfDifference(frames[0]!).rebuilt.getText("probe").toString()).toBe("y");
    expect(stateOfDifference(frames[1]!).rebuilt.getText("probe").toString()).toBe("yz");
    provider.destroy();
  });

  test("the capability is asked again on the next connection", async () => {
    const { provider } = device({ lineageId: "room-history-1" });
    latest().deliver(lineageAnswer(CAPABILITY_RECONCILE_DIFF));
    latest().close(1006);
    await new Promise((resolve) => setTimeout(resolve, 150));
    latest().open();
    expect(types()).toEqual([MSG_LINEAGE, MSG_DEVICE]); // held again, nothing assumed from the old connection
    provider.destroy();
  });

  test("a base the local state does not contain gives no difference: the whole frame goes", () => {
    const stray = new Y.Doc();
    stray.getMap("x").set("a", 1);
    const { doc } = seed();
    doc.getText("big").insert(0, "x".repeat(BIG));
    const base = new Y.Doc();
    Y.applyUpdate(base, Y.encodeStateAsUpdate(doc));
    Y.applyUpdate(base, Y.encodeStateAsUpdate(stray));
    const other = new SyncProvider({
      url: "ws://test",
      doc,
      lineageId: "room-history-1",
      reconnectBaseDelayMs: 1,
      offline: { key: "k2", storage: createMemoryOfflineStorage(), device: "Gerät A", base: Y.encodeStateAsUpdate(base), saveDebounceMs: 1 },
    });
    doc.getText("probe").insert(0, "y");
    other.connect();
    latest().open();
    latest().deliver(lineageAnswer(CAPABILITY_RECONCILE_DIFF));
    expect(types()).toContain(MSG_RECONCILE);
    expect(types()).not.toContain(MSG_RECONCILE_DIFF);
    other.destroy();
  });
});

describe("the stored record of the log (IndexedDB)", () => {
  /** The smallest IDBFactory the storage needs: one store, get/put/delete by key. */
  function fakeIndexedDb(values: Map<string, unknown>): IDBFactory {
    const done = <T>(result: T) => {
      const req: { result: T; onsuccess: (() => void) | null; onerror: (() => void) | null } = { result, onsuccess: null, onerror: null };
      queueMicrotask(() => req.onsuccess?.());
      return req;
    };
    const store = {
      get: (key: string) => done(structuredClone(values.get(key))),
      put: (value: unknown, key: string) => done((values.set(key, structuredClone(value)), key)),
      delete: (key: string) => done((values.delete(key), undefined)),
      getAllKeys: () => done([...values.keys()]),
    };
    const database = { transaction: () => ({ objectStore: () => store }), createObjectStore: () => store };
    return {
      open: () => {
        const opening = { result: database, onupgradeneeded: null as (() => void) | null, onsuccess: null as (() => void) | null, onerror: null, onblocked: null };
        queueMicrotask(() => opening.onsuccess?.());
        return opening;
      },
    } as unknown as IDBFactory;
  }

  test("a record from before the log loads without error and without a log field", async () => {
    const values = new Map<string, unknown>([["old", { state: new Uint8Array([1, 2]), base: new Uint8Array([3]), savedAt: 5, lineageId: "room-history-1" }]]);
    const loaded = await createIndexedDbOfflineStorage(fakeIndexedDb(values))!.load("old");
    expect(loaded).toEqual({ state: new Uint8Array([1, 2]), base: new Uint8Array([3]), savedAt: 5, lineageId: "room-history-1" });
    expect(loaded && "log" in loaded).toBe(false);
    expect(loaded && "logGone" in loaded).toBe(false);
  });

  test("the log and the dropped marker survive a save and a load", async () => {
    const values = new Map<string, unknown>();
    const storage = createIndexedDbOfflineStorage(fakeIndexedDb(values))!;
    const record = { state: new Uint8Array([1]), base: new Uint8Array([2]), savedAt: 1, lineageId: "h", log: [new Uint8Array([7, 8]), new Uint8Array([9])] };
    await storage.save("k", record);
    expect(await storage.load("k")).toEqual(record);
    await storage.save("g", { state: new Uint8Array([1]), base: new Uint8Array([2]), savedAt: 1, lineageId: "h", logGone: true });
    expect(await storage.load("g")).toEqual({ state: new Uint8Array([1]), base: new Uint8Array([2]), savedAt: 1, lineageId: "h", logGone: true });
  });

  test("a damaged log counts as dropped, not as an error", async () => {
    const values = new Map<string, unknown>([["bad", { state: new Uint8Array([1]), base: new Uint8Array([2]), savedAt: 1, lineageId: "h", log: "nonsense" }]]);
    const loaded = await createIndexedDbOfflineStorage(fakeIndexedDb(values))!.load("bad");
    expect(loaded).toEqual({ state: new Uint8Array([1]), base: new Uint8Array([2]), savedAt: 1, lineageId: "h", logGone: true });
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
