import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import * as Y from "yjs";
import { documentToYDoc, parseFile, serializeToMarkdown, yAddNode, yDocToDocument, yRenameNode, type MindMapDocument } from "@bloommd/core";
import { createIndexedDbOfflineStorage, createMemoryOfflineStorage, type OfflineRecord, type OfflineStorage } from "./offline-queue";
import { hasUnstoredInput, keepAsCopy, keepQueuedElsewhere, keptQueueLeave, useKeepCopyStore, writeAndReadBack, type KeepCopyDeps } from "./keep-as-copy";
import { setOfflineStorageForTests, useMindMapStore } from "../hooks/useMindMapStore";

const MARKDOWN = `---
title: Offline
id: offline-1
created: 2026-11-20
updated: 2026-11-20
---

# Wurzel <!-- bloommd:id=root -->

## Alpha <!-- bloommd:id=alpha -->

Text zu Alpha

## Beta <!-- bloommd:id=beta -->
`;
const KEY = "local:offline-1";
/** The entry the stuck session writes: with Web Locks, one per tab (#1580). */
let QUEUE = "";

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
  close() {
    this.readyState = FakeWebSocket.CLOSED;
  }
  addEventListener(_type: string, listener: () => void) {
    listener();
  }
}

/** Web Locks as far as they are used here: who holds what, per tab. */
function fakeLocks() {
  const held: { name: string; clientId: string }[] = [];
  return {
    held,
    async request(name: string, options: { ifAvailable?: boolean }, callback: (lock: unknown) => unknown) {
      if (options.ifAvailable && held.some((entry) => entry.name === name)) return callback(null);
      const entry = { name, clientId: "this-tab" };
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
let locks: ReturnType<typeof fakeLocks>;
beforeEach(() => {
  originalWebSocket = globals.WebSocket;
  globals.WebSocket = FakeWebSocket;
  FakeWebSocket.instances = [];
  locks = fakeLocks();
  Object.defineProperty(globalThis.navigator, "locks", { configurable: true, value: locks });
  useKeepCopyStore.setState({ running: false, filePath: null, outcome: null, kept: null });
});
afterEach(async () => {
  await store().disconnectSync();
  store().setDocument(null);
  setOfflineStorageForTests(undefined);
  Reflect.deleteProperty(globalThis.navigator, "locks");
  globals.WebSocket = originalWebSocket;
});

const store = () => useMindMapStore.getState();
const settle = () => new Promise((resolve) => setTimeout(resolve, 80));
const titles = (document: MindMapDocument | null) => [...(document?.nodes.values() ?? [])].map((node) => node.title).sort();

function record(change: (doc: Y.Doc) => void, from: MindMapDocument = parseFile("offline.md", MARKDOWN)): OfflineRecord {
  const server = documentToYDoc(from);
  const base = Y.encodeStateAsUpdate(server);
  const local = new Y.Doc();
  Y.applyUpdate(local, base);
  change(local);
  return { state: Y.encodeStateAsUpdate(local), base, savedAt: 1000 };
}

const fromStored = (value: OfflineRecord | null) => {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, value!.state);
  return yDocToDocument(doc);
};

const myEdits = () =>
  record((doc) => {
    yRenameNode(doc, "alpha", "Alpha-mine");
    yAddNode(doc, "root", "Delta");
  });

/** A device as #1378 describes it: its queue is on screen and the server refuses it for good. */
async function stuck(queued: OfflineRecord = myEdits(), storage = createMemoryOfflineStorage()) {
  await storage.save(KEY, queued);
  setOfflineStorageForTests(storage);
  store().setDocument(parseFile("offline.md", MARKDOWN));
  store().connectSyncUrl("ws://test/ws/offline.md");
  await settle();
  FakeWebSocket.instances.at(-1)!.onclose?.({ code: 4014, reason: "document-conflict" });
  expect(store().syncFailure?.kind).toBe("document-conflict");
  await settle();
  QUEUE = store().syncProvider!.queue!.key;
  return storage;
}

function server(overrides: Partial<KeepCopyDeps> = {}) {
  const copies: { filename: string; markdown: string; document: MindMapDocument }[] = [];
  const connected: MindMapDocument[] = [];
  const deps: KeepCopyDeps = {
    async writeCopy(markdown) {
      const filename = `offline-kopie-${copies.length + 1}.md`;
      const document = parseFile(filename, markdown);
      copies.push({ filename, markdown, document });
      return { filename, stored: document };
    },
    loadShared: async () => parseFile("offline.md", MARKDOWN),
    connect: async (document) => {
      connected.push(document);
    },
    inputOpen: () => false,
    ...overrides,
  };
  return { deps, copies, connected };
}

const bytes = (value: OfflineRecord | null | undefined) => value && [Array.from(value.state), Array.from(value.base ?? []), value.savedAt];

describe("keep my version as a copy (#1378)", () => {
  test("the stuck device gets out: copy holds its version, the shared note is shown, the queue is gone", async () => {
    const storage = await stuck();
    const { deps, copies, connected } = server();
    const outcome = await keepAsCopy(deps);

    expect(outcome).toEqual({ ok: true, copies: ["offline-kopie-1.md"] });
    expect(titles(copies[0]!.document)).toEqual(["Alpha-mine", "Beta", "Delta", "Wurzel"]);
    expect(copies[0]!.markdown).toContain("Text zu Alpha");
    expect(titles(store().document)).toEqual(["Alpha", "Beta", "Wurzel"]);
    expect(connected).toHaveLength(1);
    await settle();
    expect(storage.records.has(QUEUE)).toBe(false);
    // The id of the tab is held as long as the page lives (#1580).
    expect(locks.held.filter((lock) => !lock.name.startsWith("bloommd-tab:"))).toEqual([]);
  });

  test("another tab's own entry stays when this tab keeps its copy (#1580)", async () => {
    const storage = await stuck();
    const theirs = record((doc) => yRenameNode(doc, "beta", "Other tab"));
    await storage.save(`${KEY}\u0000tab\u0000other`, theirs);
    const { deps } = server();

    expect((await keepAsCopy(deps))?.ok).toBe(true);
    await settle();
    expect(bytes(await storage.load(`${KEY}\u0000tab\u0000other`))).toEqual(bytes(theirs));
    expect(storage.records.has(QUEUE)).toBe(false);
  });

  test("the copy is a note of its own", async () => {
    await stuck();
    const { deps, copies } = server();
    await keepAsCopy(deps);
    const id = copies[0]!.document.frontmatter.id;
    expect(typeof id).toBe("string");
    expect(id).not.toBe("offline-1");
  });

  test("a refused copy changes nothing", async () => {
    const storage = await stuck();
    const before = bytes(await storage.load(QUEUE));
    const provider = store().syncProvider;
    const { deps } = server({ writeCopy: async () => Promise.reject(new Error("503")) });

    expect(await keepAsCopy(deps)).toEqual({ ok: false, failure: "copy-failed", copies: [] });
    expect(bytes(await storage.load(QUEUE))).toEqual(before);
    expect(titles(store().document)).toContain("Alpha-mine");
    expect(store().syncProvider).toBe(provider);
  });

  const noAnswer = () => new Promise<never>(() => undefined);
  const hanging = {
    write: { writeCopy: () => writeAndReadBack(noAnswer, noAnswer, 20) },
    "read-back": { writeCopy: () => writeAndReadBack(async () => "made.md", noAnswer, 20) },
    loadShared: { loadShared: noAnswer, timeoutMs: 20 },
  } as const;
  const outcomes = {
    write: { ok: false, failure: "copy-failed", copies: [] },
    // The copy exists: it is named (#1564).
    "read-back": { ok: false, failure: "copy-unread", copies: ["made.md"] },
    loadShared: { ok: false, failure: "load-failed", copies: ["offline-kopie-1.md"] },
  } as const;
  for (const request of ["write", "read-back", "loadShared"] as const) {
    test(`a ${request} without an answer ends the action and unlocks the note (#1564)`, async () => {
      await stuck();
      const { deps } = server(hanging[request] as Partial<KeepCopyDeps>);
      expect(await keepAsCopy(deps)).toMatchObject(outcomes[request]);
      expect(useKeepCopyStore.getState().running).toBe(false);
    }, 2_000);
  }

  for (const request of ["write", "read-back"] as const) {
    test(`another tab's input stays queued when the ${request} of its copy gets no answer (#1564)`, async () => {
      const storage = await stuck();
      const foreign = record((doc) => yRenameNode(doc, "beta", "Other tab"));
      await storage.save(QUEUE, foreign);
      const kept = await keepQueuedElsewhere(parseFile("offline.md", MARKDOWN), hanging[request].writeCopy);
      expect(kept).toMatchObject({ ok: false, foreign: true, copies: request === "write" ? [] : ["made.md"] });
      expect(bytes(await storage.load(QUEUE))).toEqual(bytes(foreign));
    }, 2_000);
  }

  test("the last write of a note already left reports nothing for the open one (#1564)", async () => {
    const storage = await stuck();
    await storage.save(QUEUE, record((doc) => yRenameNode(doc, "beta", "Other tab")));
    store().renameNode("alpha", "Typed and left");
    store().setDocument({ ...parseFile("other.md", MARKDOWN.replace("offline-1", "other-1")) });
    await settle();
    expect(useKeepCopyStore.getState().kept).toBeNull();
    expect(titles(fromStored(await storage.load(QUEUE)))).toContain("Other tab");
  });

  test("a copy that reads back differently stops before anything is replaced", async () => {
    const storage = await stuck();
    const { deps } = server({ writeCopy: async () => ({ filename: "short.md", stored: parseFile("short.md", MARKDOWN) }) });

    expect(await keepAsCopy(deps)).toEqual({ ok: false, failure: "copy-differs", copies: ["short.md"] });
    expect(storage.records.has(QUEUE)).toBe(true);
    expect(titles(store().document)).toContain("Alpha-mine");
  });

  test("metadata, relations and a node outside every child list are in the copy", async () => {
    const source = parseFile("offline.md", MARKDOWN);
    source.nodes.get("alpha")!.metadata = { kind: "task", status: "open", due: "2026-12-31", relations: [{ target: "beta", label: "needs" }] };
    source.nodes.set("lost", { id: "lost", parentId: "gone", level: 2, title: "Waise", content: "noch da", children: [] });
    const state = Y.encodeStateAsUpdate(documentToYDoc(source));
    await stuck({ state, base: Y.encodeStateAsUpdate(documentToYDoc(parseFile("offline.md", MARKDOWN))), savedAt: 1000 });
    const { deps, copies } = server();

    expect((await keepAsCopy(deps))?.ok).toBe(true);
    expect(titles(copies[0]!.document)).toContain("Waise");
    expect(copies[0]!.markdown).toContain("noch da");
    const alpha = [...copies[0]!.document.nodes.values()].find((node) => node.title === "Alpha")!;
    expect(alpha.metadata).toMatchObject({ kind: "task", status: "open", due: "2026-12-31" });
    expect(copies[0]!.document.nodes.get(alpha.metadata!.relations![0]!.target)?.title).toBe("Beta");
  });

  test("A1: what a second writer queued during the action gets its own copy before the queue is dropped", async () => {
    const storage = await stuck();
    let wrote = false;
    const { deps, copies } = server({
      async loadShared() {
        if (!wrote) await storage.save(QUEUE, { ...record((doc) => yAddNode(doc, "root", "Fremd")), savedAt: 2000 });
        wrote = true;
        return parseFile("offline.md", MARKDOWN);
      },
    });

    expect((await keepAsCopy(deps))?.ok).toBe(true);
    expect(copies.map((copy) => titles(copy.document).includes("Fremd"))).toContain(true);
    expect(copies.map((copy) => titles(copy.document).includes("Delta"))).toContain(true);
    await settle();
    expect(storage.records.has(QUEUE)).toBe(false);
  });

  test("A1: a foreign record that could not be copied is not written over", async () => {
    const storage = await stuck();
    const foreign = { ...record((doc) => yAddNode(doc, "root", "Fremd")), savedAt: 2000 };
    let copiesMade = 0;
    const { deps } = server({
      async writeCopy(markdown) {
        if (markdown.includes("Fremd")) throw new Error("503");
        copiesMade += 1;
        return { filename: "mine.md", stored: parseFile("mine.md", markdown) };
      },
      async loadShared() {
        await storage.save(QUEUE, foreign);
        return parseFile("offline.md", MARKDOWN);
      },
    });

    expect((await keepAsCopy(deps))?.failure).toBe("queue-kept");
    expect(copiesMade).toBe(1);
    await settle();
    expect(bytes(await storage.load(QUEUE))).toEqual(bytes(foreign));
  });

  test("a queue record that differs in the preamble only gets its own copy", async () => {
    const storage = await stuck();
    const queued = record((doc) => {
      yRenameNode(doc, "alpha", "Alpha-mine");
      yAddNode(doc, "root", "Delta");
      doc.getMap("meta").set("preamble", "Nur im Vorspann");
    });
    const { deps, copies } = server({
      async writeCopy(markdown) {
        const filename = `offline-kopie-${copies.length + 1}.md`;
        const document = parseFile(filename, markdown);
        copies.push({ filename, markdown, document });
        // The screen's copy is made; only now does the queue hold the other text.
        await storage.save(QUEUE, queued);
        return { filename, stored: document };
      },
    });

    expect((await keepAsCopy(deps))?.ok).toBe(true);
    expect(copies.map((copy) => copy.markdown.includes("Nur im Vorspann"))).toEqual([false, true]);
  });

  test("a copy without the preamble is not complete", async () => {
    const source = parseFile("offline.md", MARKDOWN);
    source.preamble = "Vorspann";
    const storage = await stuck({ state: Y.encodeStateAsUpdate(documentToYDoc(source)), base: Y.encodeStateAsUpdate(documentToYDoc(parseFile("offline.md", MARKDOWN))), savedAt: 1000 });
    const { deps } = server({ writeCopy: async (markdown) => ({ filename: "short.md", stored: parseFile("short.md", markdown.replace("Vorspann", "")) }) });

    expect((await keepAsCopy(deps))?.failure).toBe("copy-differs");
    expect(storage.records.has(QUEUE)).toBe(true);
  });

  test("a copy that cannot be read back is named", async () => {
    const storage = await stuck();
    const { deps } = server({ writeCopy: async () => ({ filename: "made.md", stored: null }) });

    expect(await keepAsCopy(deps)).toEqual({ ok: false, failure: "copy-unread", copies: ["made.md"] });
    expect(storage.records.has(QUEUE)).toBe(true);
  });

  /** A second writer whose version cannot be copied: the queue stays on hold. */
  async function keptQueue(onForeignCopy: () => void = () => undefined) {
    const storage = await stuck();
    const foreign = { ...record((doc) => yAddNode(doc, "root", "Fremd")), savedAt: 2000 };
    const { deps, copies } = server({
      async writeCopy(markdown) {
        if (markdown.includes("Fremd")) {
          onForeignCopy();
          throw new Error("503");
        }
        const filename = `mine-${copies.length + 1}.md`;
        const document = parseFile(filename, markdown);
        copies.push({ filename, markdown, document });
        return { filename, stored: document };
      },
      async loadShared() {
        await storage.save(QUEUE, foreign);
        return parseFile("offline.md", MARKDOWN);
      },
    });
    expect((await keepAsCopy(deps))?.failure).toBe("queue-kept");
    return { storage, copies, foreign };
  }
  const unstored = () => hasUnstoredInput(useKeepCopyStore.getState().kept, store());

  test("queue-kept: what is on screen is copied, later input is known to be stored nowhere", async () => {
    const { storage, foreign } = await keptQueue();
    expect(unstored()).toBe(false);
    expect(keptQueueLeave()).toBe("safe");

    store().renameNode("beta", "Spaet");
    await settle();
    expect(unstored()).toBe(true);
    expect(keptQueueLeave()).toBe("unstored");
    expect(bytes(await storage.load(QUEUE))).toEqual(bytes(foreign));
  });

  test("queue-kept: input made during the action gets a copy of its own", async () => {
    // Typed after the screen was copied, while the copy of the foreign record fails.
    const { copies } = await keptQueue(() => {
      store().renameNode("beta", "Waehrenddessen");
    });
    expect(titles(copies.at(-1)!.document)).toContain("Waehrenddessen");
    expect(unstored()).toBe(false);
  });

  test("queue-kept: a further run that copies everything releases the queue", async () => {
    const { storage } = await keptQueue();
    store().renameNode("beta", "Spaet");
    const { deps, copies } = server();

    expect((await keepAsCopy(deps))?.ok).toBe(true);
    expect(copies.map((copy) => titles(copy.document).includes("Spaet"))).toContain(true);
    expect(copies.map((copy) => titles(copy.document).includes("Fremd"))).toContain(true);
    expect(useKeepCopyStore.getState().kept).toBeNull();
    expect(keptQueueLeave()).toBeNull();
    await settle();
    expect(storage.records.has(QUEUE)).toBe(false);
  });

  test("queue-kept: a further run that fails early keeps the hold", async () => {
    const { storage, foreign } = await keptQueue();
    store().renameNode("beta", "Spaet");
    const { deps } = server({ writeCopy: async () => Promise.reject(new Error("503")) });

    expect((await keepAsCopy(deps))?.failure).toBe("queue-kept");
    expect(unstored()).toBe(true);
    expect(bytes(await storage.load(QUEUE))).toEqual(bytes(foreign));
  });

  test("the action is locked with the click, before the page's saves let it run", async () => {
    await stuck();
    const { deps, copies } = server();
    let start = () => {};
    const gate = new Promise<void>((resolve) => (start = resolve));
    const first = keepAsCopy(deps, async (task) => {
      await gate;
      return task();
    });

    expect(useKeepCopyStore.getState().running).toBe(true);
    expect(await keepAsCopy(deps)).toBeNull();
    start();
    expect((await first)?.ok).toBe(true);
    expect(copies).toHaveLength(1);
  });

  test("A2: typing while the queue is dropped is not replaced", async () => {
    const storage = createMemoryOfflineStorage();
    const drop = storage.clearIfUnchanged;
    let typed = false;
    storage.clearIfUnchanged = async (key, queued) => {
      const dropped = await drop(key, queued);
      if (!typed) store().renameNode("beta", "Getippt");
      typed = true;
      return dropped;
    };
    await stuck(myEdits(), storage);
    const { deps, copies } = server();

    expect((await keepAsCopy(deps))?.ok).toBe(true);
    expect(typed).toBe(true);
    expect(titles(copies.at(-1)!.document)).toContain("Getippt");
  });

  test("A2: an input that stays open ends the action, and the screen is queued again", async () => {
    const storage = await stuck();
    const provider = store().syncProvider;
    const { deps } = server({ inputOpen: () => true });

    expect((await keepAsCopy(deps))?.failure).toBe("changed");
    expect(store().syncProvider).toBe(provider);
    store().renameNode("beta", "Danach");
    await settle();
    const queued = new Y.Doc();
    Y.applyUpdate(queued, (await storage.load(QUEUE))!.state);
    expect(JSON.stringify(queued.getMap("nodes").toJSON())).toContain("Danach");
  });

  test("A3: the replaced session writes nothing anymore, also when the page goes away", async () => {
    const storage = await stuck();
    const provider = store().syncProvider!;
    const saved: string[] = [];
    const save = storage.save;
    storage.save = async (key, queued) => {
      saved.push(key);
      await save(key, queued);
    };
    const { deps } = server();
    await keepAsCopy(deps);
    provider.releaseQueue();
    globalThis.window?.dispatchEvent(new window.Event("pagehide"));
    await settle();

    expect(saved).toEqual([]);
    expect(storage.records.has(QUEUE)).toBe(false);
  });

  test("A6: a second tab on the note stops the action before anything is written", async () => {
    const storage = await stuck();
    locks.held.push({ name: `bloommd-queue:${KEY}`, clientId: "other-tab" });
    const { deps, copies } = server();

    expect((await keepAsCopy(deps))?.failure).toBe("other-tab");
    expect(copies).toEqual([]);
    expect(storage.records.has(QUEUE)).toBe(true);
  });

  test("A6: an open session holds the lock of its queue", async () => {
    await stuck();
    // The lock of the tab id lives as long as the page does.
    expect(locks.held.filter((lock) => !lock.name.startsWith("bloommd-tab:"))).toEqual([
      { name: `bloommd-queue:${KEY}`, clientId: "this-tab" },
      { name: `bloommd-entry:${QUEUE}`, clientId: "this-tab" },
    ]);
  });

  test("A6: a second click while the action runs does nothing", async () => {
    await stuck();
    const { deps, copies } = server();
    const [first, second] = await Promise.all([keepAsCopy(deps), keepAsCopy(deps)]);
    expect(first?.ok).toBe(true);
    expect(second).toBeNull();
    expect(copies).toHaveLength(1);
  });
});

/** Enough of IndexedDB for one object store: requests answer in the order they were made. */
function fakeIndexedDb(): IDBFactory {
  const data = new Map<string, unknown>();
  const later = <T>(value: () => T) => {
    const req = { result: undefined as T | undefined, onsuccess: null as null | (() => void) };
    queueMicrotask(() => {
      req.result = value();
      req.onsuccess?.();
    });
    return req;
  };
  const database = {
    transaction() {
      const transaction = { oncomplete: null as null | (() => void), onabort: null };
      setTimeout(() => transaction.oncomplete?.(), 0);
      const objectStore = {
        transaction,
        get: (key: string) => later(() => structuredClone(data.get(key))),
        put: (value: unknown, key: string) => later(() => void data.set(key, structuredClone(value))),
        delete: (key: string) => later(() => void data.delete(key)),
        getAllKeys: () => later(() => [...data.keys()]),
      };
      return { objectStore: () => objectStore };
    },
  };
  return { open: () => later(() => database) } as unknown as IDBFactory;
}

describe("A4: clearIfUnchanged", () => {
  const value = (): OfflineRecord => ({ state: new Uint8Array([1, 2]), base: new Uint8Array([1]), savedAt: 5 });
  const storages: [string, () => OfflineStorage][] = [
    ["memory", createMemoryOfflineStorage],
    ["IndexedDB", () => createIndexedDbOfflineStorage(fakeIndexedDb())!],
  ];
  for (const [name, create] of storages) {
    test(`${name}: drops the record only while bytes and time are the same`, async () => {
      const storage = create();
      expect(await storage.clearIfUnchanged("k", value())).toBe(false);
      await storage.save("k", value());
      for (const other of [{ ...value(), state: new Uint8Array([1, 3]) }, { ...value(), base: null }, { ...value(), savedAt: 6 }]) {
        expect(await storage.clearIfUnchanged("k", other)).toBe(false);
      }
      expect(await storage.load("k")).not.toBeNull();
      expect(await storage.clearIfUnchanged("k", value())).toBe(true);
      expect(await storage.load("k")).toBeNull();
    });
  }
});
