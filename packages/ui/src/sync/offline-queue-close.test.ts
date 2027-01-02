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
async function session(storage: ReturnType<ReturnType<typeof closablePages>["page"]>["storage"], conflict: boolean, beforeRefusal?: () => Promise<void>) {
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
    await beforeRefusal?.();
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

/** Input of another tab that cannot be put together with the session's (#1580): another room history. */
function otherHistoryRecord(): OfflineRecord {
  return { ...otherTabRecord(), lineageId: "another-room" };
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

  test("puts its input together with what another tab queued, also when it is settled after the close (#1580)", async () => {
    const pages = closablePages();
    const first = pages.page();
    const { provider, doc, foreign } = await session(first.storage, true);
    await pages.page().storage.save("k", otherTabRecord());
    yRenameNode(doc, "alpha", "Last input");
    provider.flushQueue();
    await microtasks();
    first.close();

    const record = await pages.page().storage.load("k");
    expect(titleIn(record, "beta")).toBe("Other tab");
    expect(titleIn(record, "alpha")).toBe("Last input");
    expect([...pages.data.keys()]).toEqual(["k"]);
    expect(foreign()).toBe(0);
    provider.destroy();
  });

  test("never replaces what another tab queued under another history, also when it is settled after the close", async () => {
    const pages = closablePages();
    const first = pages.page();
    const { provider, doc } = await session(first.storage, true);
    await pages.page().storage.save("k", otherHistoryRecord());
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

  test("an open page is told that another tab's input under another history stays queued", async () => {
    const pages = closablePages();
    const { storage } = pages.page();
    const { provider, doc, foreign } = await session(storage, true);
    await pages.page().storage.save("k", otherHistoryRecord());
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

  // The discard after the dialog reads the queue and then removes it; another tab closes in between.
  for (const left of [false, true]) {
    test(`discarding own edits keeps input another tab stored between the read and the removal (${left ? "left waiting" : "settled"})`, async () => {
      const pages = closablePages();
      const mine = pages.page().storage;
      const { provider, doc } = await session(mine, false);
      yRenameNode(doc, "alpha", "Mine");
      provider.flushQueue();
      await tasks();
      const second = pages.page();
      // The second tab has restored the queue, so what it writes holds the edits of the first.
      const restored = (await second.storage.load("k"))!;
      const theirs = docFromRecord(restored);
      yRenameNode(theirs, "beta", "Other tab");
      const record = { ...restored, state: Y.encodeStateAsUpdate(theirs), savedAt: restored.savedAt + 1 };
      const load = mine.load.bind(mine);
      mine.load = async (key) => {
        const read = await load(key);
        const written = second.storage.saveIfContained(key, record);
        if (!left) await written;
        else {
          await microtasks();
          second.close();
        }
        return read;
      };

      await provider.discardAndDestroy(true);

      expect(titleIn(await pages.page().storage.load("k"), "beta")).toBe("Other tab");
    });
  }

  test("discarding own edits removes the queue when no other tab wrote", async () => {
    const pages = closablePages();
    const { storage } = pages.page();
    const { provider, doc } = await session(storage, false);
    yRenameNode(doc, "alpha", "Mine");
    provider.flushQueue();
    await tasks();

    await provider.discardAndDestroy(true);

    expect([...pages.data.keys()]).toEqual([]);
  });

  test("the memory storage refuses the same write", async () => {
    const storage = createMemoryOfflineStorage();
    await storage.save("k", otherTabRecord());
    const own = documentToYDoc(parseFile("close.md", MARKDOWN));
    expect(await storage.saveIfContained("k", { state: Y.encodeStateAsUpdate(own), base: null, savedAt: 1 })).toBe(false);
    expect(titleIn(await storage.load("k"), "beta")).toBe("Other tab");
  });

  // An idle tab has nothing of its own to store: closing it must not cost another tab its input.
  for (const way of ["pagehide", "destroy"] as const) {
    test(`an idle tab without a conflict does not write over another tab's input (${way})`, async () => {
      const window = new EventTarget();
      Object.assign(globalThis, { window });
      try {
        const pages = closablePages();
        const first = pages.page();
        const { provider, foreign } = await session(first.storage, false);
        await pages.page().storage.save("k", otherTabRecord());
        if (way === "pagehide") window.dispatchEvent(new Event("pagehide"));
        else provider.destroy();
        await microtasks();
        first.close();

        expect(titleIn(await pages.page().storage.load("k"), "beta")).toBe("Other tab");
        expect(foreign()).toBe(0);
        provider.destroy();
      } finally {
        Reflect.deleteProperty(globalThis, "window");
      }
    });
  }

  test("input of a closed tab stays when a second tab types afterwards, and both are stored (#1580)", async () => {
    const pages = closablePages();
    const first = pages.page();
    const a = await session(first.storage, true);
    const b = await session(pages.page().storage, true);
    yRenameNode(a.doc, "alpha", "From A");
    a.provider.flushQueue();
    await microtasks();
    first.close();

    yRenameNode(b.doc, "beta", "From B");
    b.provider.flushQueue();
    await tasks();

    const record = await pages.page().storage.load("k");
    expect(titleIn(record, "alpha")).toBe("From A");
    expect(titleIn(record, "beta")).toBe("From B");
    expect(b.foreign()).toBe(0);
    expect([...pages.data.keys()]).toEqual(["k"]);
    b.provider.destroy();
    a.provider.destroy();
  });

  test("A types, then B, A closes without further input: both inputs stay, every time (#1580)", async () => {
    for (let run = 0; run < 5; run++) {
      const pages = closablePages();
      const first = pages.page();
      const a = await session(first.storage, false);
      const b = await session(pages.page().storage, false);
      yRenameNode(a.doc, "alpha", "From A");
      a.provider.flushQueue();
      await tasks();
      yRenameNode(b.doc, "beta", "From B");
      b.provider.flushQueue();
      await tasks();
      a.provider.destroy();
      await microtasks();
      first.close();

      const record = await pages.page().storage.load("k");
      expect(titleIn(record, "alpha")).toBe("From A");
      expect(titleIn(record, "beta")).toBe("From B");
      expect(a.foreign() + b.foreign()).toBe(0);
      b.provider.destroy();
    }
  });

  for (const conflict of [false, true]) {
    test(`three tabs type and close one after the other: all three inputs stay (${conflict ? "conflict" : "offline"}) (#1580)`, async () => {
      const pages = closablePages();
      const opened = [pages.page(), pages.page(), pages.page()];
      const tabs = [];
      for (const page of opened) tabs.push(await session(page.storage, conflict));
      const titles: [string, string][] = [["alpha", "From A"], ["beta", "From B"], ["root", "From C"]];
      tabs.forEach((tab, index) => yRenameNode(tab.doc, titles[index]![0], titles[index]![1]));
      for (const [index, tab] of tabs.entries()) {
        tab.provider.flushQueue();
        await microtasks();
        opened[index]!.close();
      }

      const record = await pages.page().storage.load("k");
      for (const [id, title] of titles) expect(titleIn(record, id)).toBe(title);
      expect(tabs.reduce((sum, tab) => sum + tab.foreign(), 0)).toBe(0);
      expect([...pages.data.keys()]).toEqual(["k"]);
      for (const tab of tabs) tab.provider.destroy();
    });
  }

  test("a connection that drops writes through the checked write and keeps another tab's input (#1580)", async () => {
    const pages = closablePages();
    const { storage } = pages.page();
    const { provider, doc, foreign } = await session(storage, false);
    await pages.page().storage.save("k", otherTabRecord());
    yRenameNode(doc, "alpha", "Mine");
    // The drop of the connection writes the queue.
    latest().open();
    latest().close(1006);
    await tasks();

    const record = await storage.load("k");
    expect(titleIn(record, "beta")).toBe("Other tab");
    expect(titleIn(record, "alpha")).toBe("Mine");
    expect(foreign()).toBe(0);
    provider.destroy();
  });

  test("disconnect writes through the checked write and keeps another tab's input (#1580)", async () => {
    const pages = closablePages();
    const { storage } = pages.page();
    const { provider, doc } = await session(storage, false);
    latest().open();
    await pages.page().storage.save("k", otherTabRecord());
    yRenameNode(doc, "alpha", "Mine");
    provider.disconnect();
    await tasks();

    const record = await storage.load("k");
    expect(titleIn(record, "beta")).toBe("Other tab");
    expect(titleIn(record, "alpha")).toBe("Mine");
    provider.destroy();
  });

  test("a tab alone keeps its input over a lost connection without a message (#1580)", async () => {
    const pages = closablePages();
    const { storage } = pages.page();
    const { provider, doc, foreign } = await session(storage, false);
    yRenameNode(doc, "alpha", "Alone");
    provider.flushQueue();
    await tasks();
    latest().open();
    latest().close(1006);
    await tasks();

    expect(titleIn(await storage.load("k"), "alpha")).toBe("Alone");
    expect(foreign()).toBe(0);
    provider.destroy();
  });

  test("the refusal itself does not write over another tab's input (4014)", async () => {
    const pages = closablePages();
    const { storage } = pages.page();
    const { provider, foreign } = await session(storage, true, () => pages.page().storage.save("k", otherHistoryRecord()));
    await tasks();

    expect(titleIn(await storage.load("k"), "beta")).toBe("Other tab");
    expect(foreign()).toBe(1);
    provider.destroy();
  });

  /** A write of a page that closed before it could settle it. */
  async function leftWaiting(pages: ReturnType<typeof closablePages>, record: OfflineRecord) {
    const page = pages.page();
    await page.storage.load("k");
    void page.storage.saveIfContained("k", record);
    await microtasks();
    page.close();
  }

  /** The note as a server agreed to it, with `change` queued on top when `queued`. */
  function recordWith(id: string, title: string, queued = true, lineageId?: string): OfflineRecord {
    const doc = documentToYDoc(parseFile("close.md", MARKDOWN));
    const base = Y.encodeStateAsUpdate(doc);
    yRenameNode(doc, id, title);
    const state = Y.encodeStateAsUpdate(doc);
    return { state, base: queued ? base : state, savedAt: Date.now(), ...(lineageId ? { lineageId } : {}) };
  }

  test("a write left waiting replaces a newer record that has nothing queued", async () => {
    const pages = closablePages();
    await leftWaiting(pages, recordWith("alpha", "Waiting"));
    await pages.page().storage.save("k", recordWith("beta", "Delivered", false));

    expect(titleIn(await pages.page().storage.load("k"), "alpha")).toBe("Waiting");
    expect([...pages.data.keys()]).toEqual(["k"]);
  });

  test("of two writes left waiting both stay (#1580)", async () => {
    const pages = closablePages();
    await leftWaiting(pages, recordWith("alpha", "First"));
    await tasks(5);
    await leftWaiting(pages, recordWith("beta", "Second"));

    const record = await pages.page().storage.load("k");
    expect(titleIn(record, "alpha")).toBe("First");
    expect(titleIn(record, "beta")).toBe("Second");
    expect([...pages.data.keys()]).toEqual(["k"]);
  });

  test("of two writes left waiting under different histories the older one is taken first, the other one cannot replace it", async () => {
    const pages = closablePages();
    await leftWaiting(pages, recordWith("alpha", "First", true, "room-1"));
    await tasks(5);
    const warn = console.warn;
    const warned: unknown[][] = [];
    console.warn = (...args: unknown[]) => void warned.push(args);
    try {
      await leftWaiting(pages, recordWith("beta", "Second", true, "room-2"));

      const record = await pages.page().storage.load("k");
      expect(titleIn(record, "alpha")).toBe("First");
      expect(titleIn(record, "beta")).toBe("Beta");
      expect([...pages.data.keys()]).toEqual(["k"]);
      // Not silent: a closed tab's write that cannot be put together is named in the console.
      expect(JSON.stringify(warned)).toContain("offline-merge-refused");
    } finally {
      console.warn = warn;
    }
  });

  test("a write that falls between the two transactions of another is put together with it, and the own one goes last (#1580)", async () => {
    const pages = closablePages();
    const { storage } = pages.page();
    await storage.load("k");
    const own = recordWith("alpha", "Own");
    const written = storage.saveIfContained("k", own);
    // Another tab's write lands after the own write was asked for, with a later time.
    pages.data.set(`k\u0000pending\u0000${(Date.now() + 5_000).toString().padStart(15, "0")}-000001-zzzzzz`, recordWith("beta", "Between"));

    expect(await written).toBe(true);
    const record = await storage.load("k");
    expect(titleIn(record, "alpha")).toBe("Own");
    expect(titleIn(record, "beta")).toBe("Between");
    expect([...pages.data.keys()]).toEqual(["k"]);
  });

  test("the own write goes last also when the clock jumps back (#1580)", async () => {
    const pages = closablePages();
    const first = pages.page();
    const second = pages.page().storage;
    await first.storage.load("k");
    await second.load("k");
    const { now } = Date;
    try {
      Date.now = () => 10_000;
      void first.storage.saveIfContained("k", recordWith("alpha", "First", true, "room-1"));
      await microtasks();
      first.close();
      // The clock of the second tab is behind: its entry sorts before the one the first tab left.
      Date.now = () => 2_000;
      const warn = console.warn;
      console.warn = () => undefined;
      try {
        expect(await second.saveIfContained("k", recordWith("beta", "Second", true, "room-2"))).toBe(false);
      } finally {
        console.warn = warn;
      }
    } finally {
      Date.now = now;
    }
    const record = await second.load("k");
    expect(titleIn(record, "alpha")).toBe("First");
    expect(titleIn(record, "beta")).toBe("Beta");
  });

  test("the writes of one tab keep their order when its clock jumps back (#1580)", async () => {
    const pages = closablePages();
    const page = pages.page();
    await page.storage.load("k");
    const { now } = Date;
    try {
      Date.now = () => 10_000;
      void page.storage.saveIfContained("k", recordWith("alpha", "First", true, "room-1"));
      Date.now = () => 2_000;
      void page.storage.saveIfContained("k", recordWith("beta", "Second", true, "room-2"));
    } finally {
      Date.now = now;
    }
    await microtasks();
    page.close();
    const warn = console.warn;
    console.warn = () => undefined;
    try {
      const record = await pages.page().storage.load("k");
      expect(titleIn(record, "alpha")).toBe("First");
      expect(titleIn(record, "beta")).toBe("Beta");
    } finally {
      console.warn = warn;
    }
  });

  test("of two writes in the same millisecond both stay (#1580)", async () => {
    const pages = closablePages();
    const first = pages.page();
    const second = pages.page().storage;
    await first.storage.load("k");
    await second.load("k");
    const { now } = Date;
    const { random } = Math;
    const suffixes = [0.9, 0.1];
    Date.now = () => 1_000;
    Math.random = () => suffixes.shift() ?? 0.5;
    try {
      void first.storage.saveIfContained("k", recordWith("alpha", "First"));
      await microtasks();
      first.close();

      expect(await second.saveIfContained("k", recordWith("beta", "Second"))).toBe(true);
    } finally {
      Date.now = now;
      Math.random = random;
    }
    const record = await second.load("k");
    expect(titleIn(record, "alpha")).toBe("First");
    expect(titleIn(record, "beta")).toBe("Second");
  });

  test("of two writes in the same millisecond under different histories the one made first stays, the later writer is told", async () => {
    const pages = closablePages();
    const first = pages.page();
    const second = pages.page().storage;
    await first.storage.load("k");
    await second.load("k");
    const { now } = Date;
    const { random } = Math;
    // The suffix of the later write sorts before the one of the earlier write.
    const suffixes = [0.9, 0.1];
    Date.now = () => 1_000;
    Math.random = () => suffixes.shift() ?? 0.5;
    try {
      void first.storage.saveIfContained("k", recordWith("alpha", "First", true, "room-1"));
      await microtasks();
      first.close();

      expect(await second.saveIfContained("k", recordWith("beta", "Second", true, "room-2"))).toBe(false);
    } finally {
      Date.now = now;
      Math.random = random;
    }
    expect(titleIn(await second.load("k"), "alpha")).toBe("First");
    expect([...pages.data.keys()]).toEqual(["k"]);
  });

  test("clearIfUnchanged keeps a record that a write left waiting has changed", async () => {
    const pages = closablePages();
    const read = recordWith("alpha", "Read", false);
    await pages.page().storage.save("k", read);
    await leftWaiting(pages, recordWith("beta", "Waiting"));

    const storage = pages.page().storage;
    expect(await storage.clearIfUnchanged("k", read)).toBe(false);
    expect(titleIn(await storage.load("k"), "beta")).toBe("Waiting");
  });

  test("a write left waiting that cannot be read blocks neither reading nor discarding", async () => {
    const pages = closablePages();
    await pages.page().storage.save("k", recordWith("alpha", "Stored"));
    pages.data.set("k\u0000pending\u0000000000000000001", { state: new Uint8Array([9, 9, 9]), base: new Uint8Array([9]), savedAt: 1 });
    const warn = console.warn;
    console.warn = () => undefined;
    try {
      const storage = pages.page().storage;
      expect(titleIn(await storage.load("k"), "alpha")).toBe("Stored");
      await storage.clear("k");
      expect([...pages.data.keys()]).toEqual([]);
    } finally {
      console.warn = warn;
    }
  });
});
