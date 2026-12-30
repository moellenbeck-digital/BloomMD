import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { parseFile } from "@bloommd/core";
import { createMemoryOfflineStorage } from "../sync/offline-queue";
import { getPendingNodeInput } from "../utils/pendingNodeInput";
import { setOfflineStorageForTests, useMindMapStore } from "./useMindMapStore";

const MARKDOWN = `---
title: Rejoin
id: rejoin-1461
---

# Wurzel <!-- bloommd:id=root -->

## Alpha <!-- bloommd:id=alpha -->
`;

/** A server that cannot be reached: every edit stays in the offline queue. */
class SilentWebSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSED = 3;
  readyState = SilentWebSocket.CONNECTING;
  binaryType = "";
  send() {}
  close() {
    this.readyState = SilentWebSocket.CLOSED;
  }
  addEventListener() {}
}

const globals = globalThis as unknown as { WebSocket: unknown };
let originalWebSocket: unknown;
beforeEach(() => {
  originalWebSocket = globals.WebSocket;
  globals.WebSocket = SilentWebSocket;
  setOfflineStorageForTests(createMemoryOfflineStorage());
});
afterEach(async () => {
  await useMindMapStore.getState().disconnectSync();
  useMindMapStore.getState().setDocument(null);
  setOfflineStorageForTests(undefined);
  globals.WebSocket = originalWebSocket;
});

const store = useMindMapStore.getState;
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const join = () => store().connectSyncUrl("ws://test/ws/rejoin.md");

// A rename leaves the room and joins it again; the queue read there replaces the document (#1461).
describe("store: the queue read on joining again replaces the document, the view stays (#1461)", () => {
  const open = () => store().setDocument(parseFile("rejoin.md", MARKDOWN));

  /** An edit waits in the queue, the room was left and is joined again. */
  async function editAndLeave() {
    open();
    join();
    await wait(10);
    store().renameNode("root", "Umbenannt");
    await store().disconnectSync();
  }

  /** The note is opened anew with the queue of an earlier page session; `during` runs while that queue is read. */
  async function openWithQueue<T>(during: () => T) {
    await editAndLeave();
    store().setDocument(null);
    open();
    const before = store().yDoc;
    join();
    return { result: during(), before };
  }

  /** What the button "Kind anlegen" does. */
  function createChild() {
    const id = store().addChildNode("alpha", "Neuer Knoten")!;
    store().setSelectedNodeId(id);
    store().requestAutoEditNode(id);
    return id;
  }

  test("the selected node stays selected", async () => {
    await editAndLeave();
    store().setSelectedNodeId("alpha");
    const before = store().yDoc;
    join();
    await wait(10);
    expect(store().yDoc === before).toBe(false);
    expect(store().document?.nodes.get("root")?.title).toBe("Umbenannt");
    expect(store().selectedNodeId).toBe("alpha");
    expect(store().selectedNodeIds).toEqual(["alpha"]);
  });

  test("the name field of a new node still opens", async () => {
    const { result: id, before } = await openWithQueue(createChild);
    await wait(60);
    expect(store().yDoc === before).toBe(false);
    expect(store().document?.nodes.get("root")?.title).toBe("Umbenannt");
    expect(store().document?.nodes.get(id)?.title).toBe("Neuer Knoten");
    expect(store().selectedNodeId).toBe(id);
    expect(store().autoEditNodeId).toBe(id);
  });

  test("letters typed before the field opens are kept", async () => {
    const { result: id } = await openWithQueue(() => {
      const created = createChild();
      getPendingNodeInput()!.text = "Id";
      return created;
    });
    await wait(60);
    expect(getPendingNodeInput()?.nodeId).toBe(id);
    expect(getPendingNodeInput()?.text).toBe("Id");
    expect(getPendingNodeInput()?.owner === store().yDoc).toBe(true);
  });

  test("after another node was selected no field opens", async () => {
    await openWithQueue(() => { createChild(); store().setSelectedNodeId("alpha"); });
    await wait(60);
    expect(store().selectedNodeId).toBe("alpha");
    expect(store().autoEditNodeId).toBeNull();
    expect(getPendingNodeInput()).toBeNull();
  });

  test("opening another note takes nothing over", async () => {
    await openWithQueue(createChild);
    store().setDocument(parseFile("andere.md", MARKDOWN.replace("rejoin-1461", "andere-1461")));
    await wait(60);
    expect(store().selectedNodeId).toBe("root");
    expect(store().autoEditNodeId).toBeNull();
  });
});
