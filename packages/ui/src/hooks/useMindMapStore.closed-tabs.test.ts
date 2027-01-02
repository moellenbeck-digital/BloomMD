import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import * as Y from "yjs";
import * as syncProtocol from "y-protocols/sync";
import * as encoding from "lib0/encoding";
import * as decoding from "lib0/decoding";
import { documentToYDoc, parseFile, yRenameNode } from "@bloommd/core";
import { MSG_RECONCILE, MSG_SYNC } from "../sync/types";
import { createMemoryOfflineStorage, hasQueuedEdits, tabEntryKey, type OfflineRecord } from "../sync/offline-queue";
import { setOfflineStorageForTests, useMindMapStore } from "./useMindMapStore";

// Ticket #1580: what a session does with the entries of closed tabs and without the right to write.

const note = (id: string) => `---
title: ${id}
id: ${id}
created: 2027-01-01
updated: 2027-01-01
---

# Wurzel <!-- bloommd:id=root -->

## Alpha <!-- bloommd:id=alpha -->
`;

const KEY = "local:x-1";
const START = Y.encodeStateAsUpdate(documentToYDoc(parseFile("x.md", note("x-1"))));

function queued(title: string): OfflineRecord {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, START);
  yRenameNode(doc, "alpha", title);
  return { state: Y.encodeStateAsUpdate(doc), base: START, savedAt: 1000 };
}

/** A server that answers the handshake. Like the real one it keeps nothing a reader sends. */
let server: Y.Doc;
let reader: boolean;
let reconciles: number;

class FakeWebSocket {
  static OPEN = 1;
  static CONNECTING = 0;
  static CLOSED = 3;
  readyState = 0;
  binaryType = "";
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: ArrayBuffer }) => void) | null = null;
  onclose: ((event: { code: number; reason?: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(public url: string) {
    setTimeout(() => {
      if (this.readyState !== 0) return;
      this.readyState = 1;
      this.onopen?.();
    }, 0);
  }
  send(data: Uint8Array) {
    const decoder = decoding.createDecoder(data);
    const type = decoding.readVarUint(decoder);
    if (type === MSG_RECONCILE) {
      reconciles += 1;
      return;
    }
    if (type !== MSG_SYNC) return;
    if (reader && decoding.peekVarUint(decoder) !== syncProtocol.messageYjsSyncStep1) return;
    const reply = encoding.createEncoder();
    encoding.writeVarUint(reply, MSG_SYNC);
    syncProtocol.readSyncMessage(decoder, reply, server, "client");
    if (encoding.length(reply) <= 1) return;
    const bytes = encoding.toUint8Array(reply);
    setTimeout(() => {
      if (this.readyState === 1) this.onmessage?.({ data: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer });
    }, 0);
  }
  close(code = 1000, reason = "") {
    this.readyState = 3;
    this.onclose?.({ code, reason });
  }
  addEventListener(_type: string, listener: () => void) {
    listener();
  }
}

function fakeLocks() {
  const held: { name: string; mode: string }[] = [];
  return {
    async request(name: string, options: { mode?: string; ifAvailable?: boolean }, callback: (lock: unknown) => unknown) {
      const mode = options.mode ?? "exclusive";
      if (options.ifAvailable && held.some((entry) => entry.name === name && (mode === "exclusive" || entry.mode === "exclusive"))) return callback(null);
      const entry = { name, mode };
      held.push(entry);
      try {
        return await callback(entry);
      } finally {
        held.splice(held.indexOf(entry), 1);
      }
    },
    async query() {
      return { held: [...held] };
    },
  };
}

const globals = globalThis as unknown as { WebSocket: unknown };
let originalWebSocket: unknown;
beforeEach(() => {
  originalWebSocket = globals.WebSocket;
  globals.WebSocket = FakeWebSocket;
  server = new Y.Doc();
  Y.applyUpdate(server, START);
  reader = false;
  reconciles = 0;
  Object.defineProperty(globalThis.navigator, "locks", { configurable: true, value: fakeLocks() });
});
afterEach(async () => {
  await store().disconnectSync();
  store().setDocument(null);
  setOfflineStorageForTests(undefined);
  Reflect.deleteProperty(globalThis.navigator, "locks");
  globals.WebSocket = originalWebSocket;
});

const store = () => useMindMapStore.getState();
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("store: queues of closed tabs (#1580)", () => {
  test("another note opened while the ticket is fetched: nothing of the first is sent", async () => {
    const storage = createMemoryOfflineStorage();
    setOfflineStorageForTests(storage);
    store().setDocument(parseFile("x.md", note("x-1")));
    let asked = false;
    let hand = (_url: string) => {};
    store().connectSyncUrl("ws://test/ws/x.md", () => {
      asked = true;
      return new Promise<string>((resolve) => (hand = resolve));
    });
    await pause(50);
    const record = queued("Unsent");
    await storage.save(tabEntryKey(KEY, "gone"), record);
    // The first look at closed tabs comes after half a second.
    await pause(700);
    expect(asked).toBe(true);

    store().setDocument(parseFile("y.md", note("y-1")));
    hand("ws://test/ws/x.md");
    await pause(200);

    expect(reconciles).toBe(0);
    expect(storage.records.get(tabEntryKey(KEY, "gone"))).toEqual(record);
  });

  test("a reader's queued edits stay queued although the server answers", async () => {
    reader = true;
    const storage = createMemoryOfflineStorage();
    setOfflineStorageForTests(storage);
    await storage.save(KEY, queued("Unsent"));
    store().setDocument(parseFile("x.md", note("x-1")));
    store().connectSyncUrl("ws://test/ws/x.md", undefined, undefined, { permission: "read" });
    await pause(100);
    expect(store().syncProvider?.isSynced()).toBe(true);
    await store().disconnectSync();
    await pause(50);

    expect(store().offlinePending).toBe(true);
    const entries = [...storage.records.values()];
    expect(entries.map((entry) => hasQueuedEdits(entry))).toEqual([true]);
  });
});
