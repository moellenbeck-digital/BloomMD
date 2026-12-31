import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import * as Y from "yjs";
import * as syncProtocol from "y-protocols/sync";
import * as encoding from "lib0/encoding";
import { documentToYDoc, parseFile, yDocToDocument, yRenameNode } from "@bloommd/core";
import { SyncProvider } from "./SyncProvider";
import { MSG_SYNC } from "./types";
import { createIndexedDbOfflineStorage, createMemoryOfflineStorage, docFromRecord, type OfflineRecord } from "./offline-queue";

/**
 * IndexedDB as a closing page sees it (#1564): transactions run in the order they were made, each in
 * a later task. On close only what was committed by hand still arrives, and no answer arrives at all.
 */
function closablePages() {
  const data = new Map<string, unknown>();
  const page = () => {
    let closed = false;
    type Op = { run: () => unknown; req: { result?: unknown; onsuccess: null | (() => void) } };
    type Tx = { ops: Op[]; committed: boolean; oncomplete: null | (() => void); onabort: null };
    const waiting: Tx[] = [];
    let scheduled = false;
    const schedule = () => {
      if (scheduled || closed || !waiting.length) return;
      scheduled = true;
      setTimeout(() => {
        scheduled = false;
        if (closed) return;
        const tx = waiting.shift()!;
        for (let op = tx.ops.shift(); op; op = tx.ops.shift()) {
          op.req.result = op.run();
          op.req.onsuccess?.();
        }
        tx.oncomplete?.();
        schedule();
      }, 0);
    };
    const database = {
      transaction() {
        const tx = { ops: [] as Op[], committed: false, oncomplete: null as null | (() => void), onabort: null };
        const transaction = Object.assign(tx, { commit: () => void (tx.committed = true) });
        const ask = (run: () => unknown) => {
          const req = { result: undefined as unknown, onsuccess: null as null | (() => void), onerror: null };
          tx.ops.push({ run, req });
          return req;
        };
        const objectStore = {
          transaction,
          get: (key: string) => ask(() => structuredClone(data.get(key))),
          getAllKeys: () => ask(() => [...data.keys()].sort()),
          put: (value: unknown, key: string) => {
            const copy = structuredClone(value);
            return ask(() => void data.set(key, copy));
          },
          delete: (key: string) => ask(() => void data.delete(key)),
        };
        waiting.push(transaction);
        schedule();
        return { objectStore: () => objectStore };
      },
    };
    const factory = {
      open: () => {
        const opening = { result: database, onsuccess: null as null | (() => void) };
        queueMicrotask(() => opening.onsuccess?.());
        return opening;
      },
    } as unknown as IDBFactory;
    return {
      storage: createIndexedDbOfflineStorage(factory)!,
      close: () => {
        closed = true;
        for (const tx of waiting.splice(0)) if (tx.committed) for (const op of tx.ops) op.run();
      },
    };
  };
  return { data, page };
}

const MARKDOWN = `---
title: Close
id: close-1
created: 2026-12-01
updated: 2026-12-01
---

# Wurzel <!-- bloommd:id=root -->

## Alpha <!-- bloommd:id=alpha -->

## Beta <!-- bloommd:id=beta -->
`;

class FakeWebSocket {
  static OPEN = 1;
  static CONNECTING = 0;
  static CLOSED = 3;
  static instances: FakeWebSocket[] = [];
  readyState = FakeWebSocket.CONNECTING;
  binaryType = "";
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: ArrayBuffer }) => void) | null = null;
  onclose: ((event: { code: number; reason?: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(public url: string) {
    FakeWebSocket.instances.push(this);
  }
  send() {}
  close(code = 1000, reason = "") {
    this.readyState = FakeWebSocket.CLOSED;
    this.onclose?.({ code, reason });
  }
  open() {
    this.readyState = FakeWebSocket.OPEN;
    this.onopen?.();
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
const tasks = (ms = 40) => new Promise((resolve) => setTimeout(resolve, ms));
/** What still runs in a closing page: microtasks, no further task. */
const microtasks = async () => {
  for (let i = 0; i < 20; i++) await null;
};

const titleIn = (record: OfflineRecord | null, id: string): string | undefined =>
  record ? yDocToDocument(docFromRecord(record)).nodes.get(id)?.title : undefined;

/** A session whose queue the server refused: connected once, then close 4014 on the reconnect. */
async function session(storage: ReturnType<ReturnType<typeof closablePages>["page"]>["storage"], conflict: boolean) {
  const server = documentToYDoc(parseFile("close.md", MARKDOWN));
  const doc = new Y.Doc();
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(server));
  let foreign = 0;
  const provider = new SyncProvider({
    url: "ws://test",
    doc,
    reconnectBaseDelayMs: 1,
    offline: { key: "k", storage, device: "A", saveDebounceMs: 10_000 },
    onForeignQueued: () => void foreign++,
  });
  provider.connect();
  latest().open();
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, MSG_SYNC);
  syncProtocol.writeSyncStep2(encoder, server, Y.encodeStateVector(doc));
  const step2 = encoding.toUint8Array(encoder);
  latest().onmessage?.({ data: step2.buffer.slice(step2.byteOffset, step2.byteOffset + step2.byteLength) as ArrayBuffer });
  latest().close(1006);
  if (conflict) {
    await tasks();
    latest().open();
    latest().close(4014, "document-conflict");
    expect(provider.getStatus()).toBe("failed");
  }
  await storage.load("k");
  return { provider, doc, foreign: () => foreign };
}

/** Input of another tab, queued under the same key. */
function otherTabRecord(): OfflineRecord {
  const doc = documentToYDoc(parseFile("close.md", MARKDOWN));
  const base = Y.encodeStateAsUpdate(doc);
  yRenameNode(doc, "beta", "Other tab");
  return { state: Y.encodeStateAsUpdate(doc), base, savedAt: Date.now() };
}

describe("#1564: input right before the tab closes", () => {
  for (const conflict of [true, false]) {
    test(`is stored ${conflict ? "during a conflict" : "while offline"}`, async () => {
      const pages = closablePages();
      const first = pages.page();
      const { provider, doc } = await session(first.storage, conflict);
      yRenameNode(doc, "alpha", "Last input");
      provider.flushQueue();
      await microtasks();
      first.close();

      expect(titleIn(await pages.page().storage.load("k"), "alpha")).toBe("Last input");
      provider.destroy();
    });
  }

  test("never replaces what another tab queued, also when it is settled after the close", async () => {
    const pages = closablePages();
    const first = pages.page();
    const { provider, doc } = await session(first.storage, true);
    await pages.page().storage.save("k", otherTabRecord());
    yRenameNode(doc, "alpha", "Last input");
    provider.flushQueue();
    await microtasks();
    first.close();

    const later = pages.page().storage;
    const record = await later.load("k");
    expect(titleIn(record, "beta")).toBe("Other tab");
    expect(titleIn(record, "alpha")).toBe("Alpha");
    expect([...pages.data.keys()]).toEqual(["k"]);
    provider.destroy();
  });

  test("an open page is told that another tab's input stays queued", async () => {
    const pages = closablePages();
    const { storage } = pages.page();
    const { provider, doc, foreign } = await session(storage, true);
    await pages.page().storage.save("k", otherTabRecord());
    yRenameNode(doc, "alpha", "Mine");
    provider.flushQueue();
    await tasks();

    expect(foreign()).toBe(1);
    expect(titleIn(await storage.load("k"), "beta")).toBe("Other tab");
    expect([...pages.data.keys()]).toEqual(["k"]);
    provider.destroy();
  });

  test("a read right after flushQueue and destroy sees the input", async () => {
    const pages = closablePages();
    const { storage } = pages.page();
    const { provider, doc } = await session(storage, true);
    yRenameNode(doc, "alpha", "Last input");
    provider.flushQueue();
    provider.destroy();

    expect(titleIn(await storage.load("k"), "alpha")).toBe("Last input");
  });

  test("a write left waiting is listed once, under its note", async () => {
    const pages = closablePages();
    const first = pages.page();
    await first.storage.load("k");
    void first.storage.saveIfContained("k", otherTabRecord());
    await microtasks();
    first.close();

    const later = pages.page().storage;
    expect(await later.keys!()).toEqual(["k"]);
    expect(titleIn(await later.load("k"), "beta")).toBe("Other tab");
    expect([...pages.data.keys()]).toEqual(["k"]);
  });

  test("clear also drops a write left waiting", async () => {
    const pages = closablePages();
    const first = pages.page();
    await first.storage.load("k");
    void first.storage.saveIfContained("k", otherTabRecord());
    await microtasks();
    first.close();

    const later = pages.page().storage;
    await later.clear("k");
    expect(await later.load("k")).toBeNull();
    expect([...pages.data.keys()]).toEqual([]);
  });

  test("the memory storage refuses the same write", async () => {
    const storage = createMemoryOfflineStorage();
    await storage.save("k", otherTabRecord());
    const own = documentToYDoc(parseFile("close.md", MARKDOWN));
    expect(await storage.saveIfContained("k", { state: Y.encodeStateAsUpdate(own), base: null, savedAt: 1 })).toBe(false);
    expect(titleIn(await storage.load("k"), "beta")).toBe("Other tab");
  });
});
