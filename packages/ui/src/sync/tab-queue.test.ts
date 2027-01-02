import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import * as Y from "yjs";
import * as syncProtocol from "y-protocols/sync";
import * as encoding from "lib0/encoding";
import * as decoding from "lib0/decoding";
import { documentToYDoc, parseFile, yDocToDocument, yRenameNode } from "@bloommd/core";
import { SyncProvider } from "./SyncProvider";
import { MSG_RECONCILE, MSG_SYNC } from "./types";
import { createMemoryOfflineStorage, docFromRecord, entryLockName, tabEntryKey, type OfflineRecord, type OfflineStorage } from "./offline-queue";
import { claimTabId, deliverClosedTabs, openTabQueue } from "./tab-queue";
import { findQueuedNotes } from "./queued-notes";

// Ticket #1580: one offline queue per tab.

const MARKDOWN = `---
title: Tabs
id: tabs-1
created: 2027-01-01
updated: 2027-01-01
---

# Wurzel <!-- bloommd:id=root -->

## Alpha <!-- bloommd:id=alpha -->

## Beta <!-- bloommd:id=beta -->

## Gamma <!-- bloommd:id=gamma -->
`;

const NOTE = "w:tabs-1";

/** Web Locks of one browser: shared and exclusive, `ifAvailable`. */
function fakeLocks() {
  const held: { name: string; mode: string }[] = [];
  const locks = {
    async request(name: string, options: { mode?: string; ifAvailable?: boolean }, callback: (lock: unknown) => unknown) {
      const mode = options.mode ?? "exclusive";
      if (held.some((entry) => entry.name === name && (mode === "exclusive" || entry.mode === "exclusive"))) {
        if (options.ifAvailable) return callback(null);
        throw new Error("would block");
      }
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
  return { held, locks: locks as unknown as LockManager };
}

const ROOM = documentToYDoc(parseFile("tabs.md", MARKDOWN));
const START = Y.encodeStateAsUpdate(ROOM);

/** A record as a tab leaves it: the note with one node renamed and not sent. */
function queued(id: string, title: string, savedAt = Date.now()): OfflineRecord {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, START);
  yRenameNode(doc, id, title);
  return { state: Y.encodeStateAsUpdate(doc), base: START, savedAt };
}

const title = (state: Uint8Array, id: string): string | undefined => {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, state);
  return yDocToDocument(doc).nodes.get(id)?.title;
};

/** A server that answers the handshake and takes what a reconcile brings. */
let server: Y.Doc;
let answer: "yes" | "silent" | "refuse";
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
    if (answer === "silent") return;
    if (type === MSG_RECONCILE) {
      if (answer === "refuse") {
        setTimeout(() => this.close(4014, "document-conflict"), 0);
        return;
      }
      decoding.readVarString(decoder);
      decoding.readVarUint8Array(decoder);
      Y.applyUpdate(server, decoding.readVarUint8Array(decoder));
      reconciles += 1;
      return;
    }
    if (type !== MSG_SYNC || answer === "refuse") return;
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
}

const globals = globalThis as unknown as { WebSocket: unknown };
let originalWebSocket: unknown;
let browser: ReturnType<typeof fakeLocks>;
let storage: ReturnType<typeof createMemoryOfflineStorage>;

beforeEach(() => {
  originalWebSocket = globals.WebSocket;
  globals.WebSocket = FakeWebSocket;
  server = new Y.Doc();
  Y.applyUpdate(server, START);
  answer = "yes";
  reconciles = 0;
  browser = fakeLocks();
  storage = createMemoryOfflineStorage();
  Object.defineProperty(globalThis.navigator, "locks", { configurable: true, value: browser.locks });
});
afterEach(() => {
  globals.WebSocket = originalWebSocket;
  Reflect.deleteProperty(globalThis.navigator, "locks");
});

const pause = (ms = 30) => new Promise((resolve) => setTimeout(resolve, ms));

/** A tab that opened the note without a server: its own entry and a session writing it. */
async function tab(tabId: string, store: OfflineStorage = storage) {
  const { key, release } = await openTabQueue({ storage: store, noteKey: NOTE, tabId, locks: browser.locks });
  const record = await store.load(key);
  const doc = record ? docFromRecord(record) : new Y.Doc();
  if (!record) Y.applyUpdate(doc, START);
  const provider = new SyncProvider({
    url: "ws://test",
    doc,
    offline: { key, lockKey: NOTE, storage: store, device: tabId, base: record?.base ?? START, saveDebounceMs: 1 },
  });
  release();
  return {
    key,
    doc,
    async type(id: string, text: string) {
      yRenameNode(doc, id, text);
      provider.flushQueue();
      await pause(5);
    },
    async close() {
      provider.destroy();
      await pause(5);
    },
  };
}

const deliver = (ownKey: string, extra: Partial<Parameters<typeof deliverClosedTabs>[0]> = {}) =>
  deliverClosedTabs({ storage, noteKey: NOTE, ownKey, locks: browser.locks, device: "test", connection: async () => ({ url: "ws://test" }), ...extra });

describe("#1580: one offline queue per tab", () => {
  for (const order of ["first types first", "first closes first"] as const) {
    test(`two tabs keep their input and both reach the server (${order})`, async () => {
      const one = await tab("one");
      const two = await tab("two");
      await one.type("alpha", "One");
      if (order === "first closes first") await one.close();
      await two.type("beta", "Two");
      if (order === "first types first") await one.close();
      await two.close();

      const next = await tab("three");
      await deliver(next.key);
      // What the new tab took over is on its screen; the rest went out by itself.
      const seen = (id: string) => [title(Y.encodeStateAsUpdate(next.doc), id), title(Y.encodeStateAsUpdate(server), id)];
      expect(seen("alpha")).toContain("One");
      expect(seen("beta")).toContain("Two");
      await next.close();
    });
  }

  test("three tabs: nothing of any of them is lost", async () => {
    const tabs = [await tab("one"), await tab("two"), await tab("three")];
    await tabs[0]!.type("alpha", "One");
    await tabs[1]!.type("beta", "Two");
    await tabs[2]!.type("gamma", "Three");
    for (const open of [tabs[1]!, tabs[2]!, tabs[0]!]) await open.close();

    const next = await tab("four");
    await deliver(next.key);
    for (const [id, text] of [["alpha", "One"], ["beta", "Two"], ["gamma", "Three"]] as const) {
      expect([title(Y.encodeStateAsUpdate(next.doc), id), title(Y.encodeStateAsUpdate(server), id)]).toContain(text);
    }
    await next.close();
  });

  test("closed between writing and sending: delivered once, then removed", async () => {
    await storage.save(tabEntryKey(NOTE, "gone"), queued("alpha", "Unsent"));
    await deliver(tabEntryKey(NOTE, "own"));
    expect(title(Y.encodeStateAsUpdate(server), "alpha")).toBe("Unsent");
    expect(reconciles).toBe(1);
    expect(storage.records.size).toBe(0);
    await deliver(tabEntryKey(NOTE, "own"));
    expect(reconciles).toBe(1);
  });

  test("without an answer of the server the entry stays", async () => {
    answer = "silent";
    const record = queued("alpha", "Unsent");
    await storage.save(tabEntryKey(NOTE, "gone"), record);
    await deliver(tabEntryKey(NOTE, "own"), { timeoutMs: 80 });
    expect(storage.records.get(tabEntryKey(NOTE, "gone"))).toEqual(record);
    await pause(5);
    expect(browser.held).toEqual([]);
  });

  test("a refused entry stays, is reported and is not tried again", async () => {
    answer = "refuse";
    const record = queued("alpha", "Unsent");
    await storage.save(tabEntryKey(NOTE, "gone"), record);
    const skip = new Set<string>();
    let refused = 0;
    await deliver(tabEntryKey(NOTE, "own"), { skip, onRefused: () => void refused++ });
    await deliver(tabEntryKey(NOTE, "own"), { skip, onRefused: () => void refused++ });
    expect(refused).toBe(1);
    expect(storage.records.get(tabEntryKey(NOTE, "gone"))).toEqual(record);
  });

  test("the entry of a tab that is still open is neither sent nor taken over", async () => {
    const living = await tab("living");
    await living.type("alpha", "Mine");
    const other = await tab("other");
    await deliver(other.key);
    expect(reconciles).toBe(0);
    expect(title(storage.records.get(living.key)!.state, "alpha")).toBe("Mine");
    expect(title(Y.encodeStateAsUpdate(other.doc), "alpha")).toBe("Alpha");
    await living.close();
    await other.close();
  });

  test("the entry written before this change is taken over", async () => {
    await storage.save(NOTE, queued("alpha", "Before the update"));
    const first = await tab("one");
    expect(title(Y.encodeStateAsUpdate(first.doc), "alpha")).toBe("Before the update");
    expect([...storage.records.keys()]).toEqual([first.key]);
    await first.close();
  });

  test("a second entry written before this change or by another tab waits for the server", async () => {
    await storage.save(NOTE, queued("alpha", "Before the update", 1));
    await storage.save(tabEntryKey(NOTE, "gone"), queued("beta", "Other", 2));
    const first = await tab("one");
    expect(storage.records.has(tabEntryKey(NOTE, "gone"))).toBe(true);
    await deliver(first.key);
    expect(title(Y.encodeStateAsUpdate(server), "beta")).toBe("Other");
    await first.close();
  });

  test("a duplicated tab gets an id of its own, a reload keeps it", async () => {
    const session = (values = new Map<string, string>()) => ({
      values,
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => void values.set(key, value),
    });
    const original = session();
    const id = await claimTabId(browser.locks, original, 1);
    const copy = session(new Map(original.values));
    const other = await claimTabId(browser.locks, copy, 1);
    expect(other).not.toBe(id);
    expect(copy.getItem("bloommd-queue-tab")).toBe(other);
    // The page of the original goes away: its lock ends, and the reload finds the id free.
    browser.held.splice(browser.held.findIndex((entry) => entry.name === `bloommd-tab:${id}`), 1);
    expect(await claimTabId(browser.locks, original, 1)).toBe(id);
  });

  test("the entry is free only after the last write of its session", async () => {
    const gate: (() => void)[] = [];
    const slow: OfflineStorage = {
      ...storage,
      saveIfContained: async (key, record) => {
        await new Promise<void>((resolve) => gate.push(resolve));
        return storage.saveIfContained(key, record);
      },
    };
    const open = await tab("one", slow);
    yRenameNode(open.doc, "alpha", "Last");
    await open.close();
    expect(browser.held.map((entry) => entry.name)).toContain(entryLockName(open.key));
    for (const resolve of gate.splice(0)) resolve();
    await pause(5);
    expect(browser.held.map((entry) => entry.name)).not.toContain(entryLockName(open.key));
  });

  const ticketUrl = (permission: string) => `ws://test/ws/tabs.md?ticket=${btoa(JSON.stringify({ permission }))}.sig`;

  for (const [what, url] of [["a reader", ticketUrl("read")], ["an unreadable ticket", "ws://test/ws/tabs.md?ticket=nonsense"]] as const) {
    test(`without the right to write nothing is sent or removed (${what})`, async () => {
      const record = queued("alpha", "Unsent");
      await storage.save(tabEntryKey(NOTE, "gone"), record);
      const skip = new Set<string>();
      let told = 0;
      let asked = 0;
      const options = { skip, onReadOnly: () => void told++, connection: async () => (asked++, { url }) };
      await deliver(tabEntryKey(NOTE, "own"), options);
      await deliver(tabEntryKey(NOTE, "own"), options);
      expect(reconciles).toBe(0);
      expect(storage.records.get(tabEntryKey(NOTE, "gone"))).toEqual(record);
      // Said once, and no ticket is asked for again.
      expect([told, asked]).toEqual([1, 1]);
    });
  }

  test("with a ticket for writing the entry is delivered and removed", async () => {
    await storage.save(tabEntryKey(NOTE, "gone"), queued("alpha", "Unsent"));
    await deliver(tabEntryKey(NOTE, "own"), { connection: async () => ({ url: ticketUrl("write") }) });
    expect(title(Y.encodeStateAsUpdate(server), "alpha")).toBe("Unsent");
    expect(storage.records.size).toBe(0);
  });

  test("a right withdrawn since the ticket was issued keeps the entry", async () => {
    const record = queued("alpha", "Unsent");
    await storage.save(tabEntryKey(NOTE, "gone"), record);
    const rights = ["write", "read"];
    let told = 0;
    await deliver(tabEntryKey(NOTE, "own"), { connection: async () => ({ url: ticketUrl(rights.shift()!) }), onReadOnly: () => void told++ });
    expect(storage.records.get(tabEntryKey(NOTE, "gone"))).toEqual(record);
    expect(told).toBe(1);
  });

  test("the open file is read before the connection is awaited", async () => {
    await storage.save(tabEntryKey(NOTE, "gone"), queued("alpha", "Unsent"));
    const order: string[] = [];
    await deliver(tabEntryKey(NOTE, "own"), {
      prepare: () => (order.push("read"), () => void order.push("adjust")),
      connection: async () => (order.push("connect"), { url: "ws://test" }),
    });
    expect(order).toEqual(["read", "connect", "adjust"]);
  });

  test("another note opened while the connection is prepared: nothing is sent", async () => {
    const record = queued("alpha", "Unsent");
    await storage.save(tabEntryKey(NOTE, "gone"), record);
    let stale = false;
    await deliver(tabEntryKey(NOTE, "own"), { isStale: () => stale, connection: async () => ((stale = true), { url: "ws://test" }) });
    expect(reconciles).toBe(0);
    expect(storage.records.get(tabEntryKey(NOTE, "gone"))).toEqual(record);
  });

  test("opening a note does not wait for another tab that delivers the entry", async () => {
    // Locks that queue a request, as the browser does.
    const held: { name: string; mode: string; done: Promise<unknown> }[] = [];
    const waiting = {
      async request(name: string, options: { mode?: string; ifAvailable?: boolean }, callback: (lock: unknown) => unknown) {
        const mode = options.mode ?? "exclusive";
        const blocker = () => held.find((entry) => entry.name === name && (mode === "exclusive" || entry.mode === "exclusive"));
        while (blocker()) {
          if (options.ifAvailable) return callback(null);
          await blocker()!.done.catch(() => undefined);
        }
        let end = () => {};
        const entry = { name, mode, done: new Promise<void>((resolve) => (end = resolve)) };
        held.push(entry);
        try {
          return await callback(entry);
        } finally {
          held.splice(held.indexOf(entry), 1);
          end();
        }
      },
    } as unknown as LockManager;

    const own = tabEntryKey(NOTE, "one");
    const record = queued("alpha", "Unsent");
    await storage.save(own, record);
    let finish = () => {};
    const delivery = waiting.request(entryLockName(own), {}, () => new Promise<void>((resolve) => (finish = resolve)));

    const opened = await Promise.race([openTabQueue({ storage, noteKey: NOTE, tabId: "one", locks: waiting }), pause(200).then(() => null)]);
    finish();
    await delivery;
    expect(opened).not.toBeNull();
    expect(opened!.key).not.toBe(own);
    // The entry under delivery is left to the one delivering it.
    expect(storage.records.get(own)).toEqual(record);
    opened!.release();
  });

  test("the hint names a note once, however many tabs queued it", async () => {
    await storage.save(tabEntryKey(NOTE, "one"), queued("alpha", "One"));
    await storage.save(tabEntryKey(NOTE, "two"), queued("beta", "Two"));
    const list = async () => [{ filename: "tabs.md", frontmatter: { id: "tabs-1" } }];
    const found = await findQueuedNotes({ storage, workspaceId: "w", openKey: null, list: list as never });
    expect(found.map((note) => note.key)).toEqual([NOTE]);
    expect(await findQueuedNotes({ storage, workspaceId: "w", openKey: NOTE, list: list as never })).toEqual([]);
  });
});
