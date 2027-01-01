import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import * as Y from "yjs";
import { documentToYDoc, parseFile, yDocToDocument, yRenameNode } from "@bloommd/core";
import { createMemoryOfflineStorage } from "../sync/offline-queue";
import { setOfflineStorageForTests, useMindMapStore } from "./useMindMapStore";

/** Never opens unless the test says so: the sync server is unreachable. */
class FakeWebSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSED = 3;
  static instances: FakeWebSocket[] = [];
  readyState = FakeWebSocket.CONNECTING;
  binaryType = "";
  onopen: (() => void) | null = null;
  onmessage: unknown = null;
  onclose: unknown = null;
  onerror: unknown = null;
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

const markdown = (name: string) => `---
title: ${name}
id: ${name}
created: 2026-12-01
updated: 2026-12-01
---

# Wurzel <!-- bloommd:id=root -->

## Alpha <!-- bloommd:id=alpha -->

## Beta <!-- bloommd:id=beta -->
`;
/** A cloud note as the server still has it: every opening builds it anew. */
const note = (name: string) => ({
  ...parseFile(`${name}.md`, markdown(name)),
  storage: { mode: "database" as const, workspaceId: "ws", documentId: name, version: 1 },
});

const globals = globalThis as unknown as { WebSocket: unknown };
let originalWebSocket: unknown;
let storage: ReturnType<typeof createMemoryOfflineStorage>;
beforeEach(() => {
  originalWebSocket = globals.WebSocket;
  globals.WebSocket = FakeWebSocket;
  FakeWebSocket.instances = [];
  storage = createMemoryOfflineStorage();
  setOfflineStorageForTests(storage);
});
afterEach(async () => {
  await store().disconnectSync();
  store().setDocument(null);
  setOfflineStorageForTests(undefined);
  globals.WebSocket = originalWebSocket;
});

const store = () => useMindMapStore.getState();
const settle = () => new Promise((resolve) => setTimeout(resolve, 80));
const titles = () => ["alpha", "beta"].map((id) => store().document!.nodes.get(id)!.title);
function queued(name: string) {
  const record = storage.records.get(`ws:${name}`)!;
  const doc = new Y.Doc();
  Y.applyUpdate(doc, record.state);
  const { nodes } = yDocToDocument(doc);
  return ["alpha", "beta"].map((id) => nodes.get(id)!.title);
}

async function open(name: string) {
  store().setDocument(note(name));
  store().connectSyncUrl(`ws://test/ws/${name}.md`);
  await settle();
}
/** The queue only holds edits against a state the server agreed to: seed it as after a sync. */
function seed(name: string) {
  const state = Y.encodeStateAsUpdate(documentToYDoc(note(name)));
  storage.records.set(`ws:${name}`, { state, base: state, savedAt: 1 });
}
const rename = async (id: string, title: string) => {
  yRenameNode(store().yDoc!, id, title);
  await settle();
};
/** What the "Discard" button of a tab does before the neighbour is opened. */
function discard() {
  store().discardUnsaved?.();
  store().markSaved(store().editRevision);
}
/** The note was open before and closed with the queue of an earlier visit in place. */
async function queueEarlier(name: string, id: string, title: string) {
  await open(name);
  await rename(id, title);
  await open("other");
}

describe("discarding the unsaved edits of a cloud note (#1373)", () => {
  test("a discarded offline edit does not come back and is not queued", async () => {
    seed("a");
    await open("a");
    await rename("alpha", "verworfen");
    expect(queued("a")).toEqual(["verworfen", "Beta"]);
    discard();
    await open("b");
    await settle();
    expect(queued("a")).toEqual(["Alpha", "Beta"]);
    await open("a");
    expect(titles()).toEqual(["Alpha", "Beta"]);
    expect(store().offlinePending).toBe(false);
  });

  test("an older offline edit that was not discarded stays", async () => {
    seed("a");
    await queueEarlier("a", "alpha", "Alpha-alt");
    await open("a");
    expect(titles()).toEqual(["Alpha-alt", "Beta"]);
    await rename("beta", "verworfen");
    discard();
    await open("other");
    expect(queued("a")).toEqual(["Alpha-alt", "Beta"]);
    await open("a");
    expect(titles()).toEqual(["Alpha-alt", "Beta"]);
    expect(store().offlinePending).toBe(true);
  });

  test("the queue of another note stays", async () => {
    seed("a");
    seed("b");
    await queueEarlier("b", "alpha", "Alpha-b");
    await open("a");
    await rename("alpha", "verworfen");
    discard();
    await open("other");
    expect(queued("b")).toEqual(["Alpha-b", "Beta"]);
  });

  test("what a second tab queued meanwhile is left alone", async () => {
    seed("a");
    await open("a");
    await rename("alpha", "verworfen");
    const second = documentToYDoc(note("a"));
    const base = Y.encodeStateAsUpdate(second);
    yRenameNode(second, "beta", "zweiter Tab");
    storage.records.set("ws:a", { state: Y.encodeStateAsUpdate(second), base, savedAt: 2 });
    discard();
    await open("other");
    await settle();
    expect(queued("a")).toEqual(["Alpha", "zweiter Tab"]);
  });

  test("what is typed while the discard is under way is not queued either", async () => {
    seed("a");
    await open("a");
    await rename("alpha", "verworfen");
    discard();
    await rename("beta", "auch verworfen");
    expect(queued("a")).toEqual(["verworfen", "Beta"]);
    await open("other");
    expect(queued("a")).toEqual(["Alpha", "Beta"]);
  });

  test("a discard that is taken back leaves a queue on hold as it is (#1378)", async () => {
    seed("a");
    await open("a");
    store().syncProvider!.holdQueue();
    await rename("alpha", "nicht gesichert");
    discard();
    discard();
    store().keepUnsaved?.();
    await settle();
    expect(queued("a")).toEqual(["Alpha", "Beta"]);
  });

  test("a discard that is taken back keeps the queue", async () => {
    seed("a");
    await open("a");
    await rename("alpha", "bleibt");
    discard();
    store().keepUnsaved?.();
    await rename("beta", "danach");
    await open("other");
    expect(queued("a")).toEqual(["bleibt", "danach"]);
  });

  /** The neighbour carries the same file path: another cloud note, or the same id in another workspace. */
  for (const [name, neighbour] of [
    ["another document id", { workspaceId: "ws", documentId: "b" }],
    ["another workspace", { workspaceId: "ws2", documentId: "a" }],
  ] as const) {
    test(`a neighbour with the same file path (${name}): only the discarded note loses its edit (#1373)`, async () => {
      const other = () => ({ ...note("a"), storage: { mode: "database" as const, ...neighbour, version: 1 } });
      const key = `${neighbour.workspaceId}:${neighbour.documentId}`;
      // The neighbour was closed with its own offline edit in the queue.
      const mine = documentToYDoc(other());
      const base = Y.encodeStateAsUpdate(mine);
      yRenameNode(mine, "alpha", "Nachbar-offline");
      seed("a");
      const seeded = storage.records.get("ws:a")!;
      storage.records.set(key, { state: Y.encodeStateAsUpdate(mine), base, savedAt: 1 });
      storage.records.set("ws:a", seeded);
      await open("a");
      await rename("beta", "verworfen");
      discard();
      store().setDocument(other());
      store().connectSyncUrl("ws://test/ws/neighbour.md");
      await settle();
      expect(queued("a")).toEqual(["Alpha", "Beta"]);
      expect(store().offlinePending).toBe(true);
      await open("other");
      const kept = new Y.Doc();
      Y.applyUpdate(kept, storage.records.get(key)!.state);
      expect([...yDocToDocument(kept).nodes.values()].map((node) => node.title)).toContain("Nachbar-offline");
    });
  }
});

describe("dropping the queue after the answer to a conflict dialog (#1419)", () => {
  test("@t1419 the queued edits of this session are gone and do not come back", async () => {
    seed("a");
    await open("a");
    await rename("alpha", "beantwortet");
    await store().discardSync(true);
    expect(storage.records.has("ws:a")).toBe(false);
    await open("a");
    expect(titles()).toEqual(["Alpha", "Beta"]);
  });

  test("@t1419 a queue that a second tab wrote is left alone", async () => {
    seed("a");
    await open("a");
    await rename("alpha", "beantwortet");
    const other = documentToYDoc(note("a"));
    const base = Y.encodeStateAsUpdate(other);
    yRenameNode(other, "beta", "zweiter Tab");
    const secondTab = { state: Y.encodeStateAsUpdate(other), base, savedAt: 2 };
    // Own write first, so that the second tab's record is the one found.
    await new Promise((resolve) => setTimeout(resolve, 600));
    storage.records.set("ws:a", secondTab);
    await store().discardSync(true);
    expect(storage.records.get("ws:a")).toEqual(secondTab);
  });
});
