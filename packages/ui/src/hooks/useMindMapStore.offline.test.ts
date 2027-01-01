import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import * as Y from "yjs";
import { documentToYDoc, listConflictCopies, parseFile, planOfflineMerge, yAddNode, yDocToDocument, yDeleteNode, yRenameNode } from "@bloommd/core";
import { createMemoryOfflineStorage } from "../sync/offline-queue";
import { offlineKey } from "../sync/offline-queue";
import { fileBaseRevisions, setOfflineStorageForTests, useMindMapStore } from "./useMindMapStore";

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
  close() {
    this.readyState = FakeWebSocket.CLOSED;
  }
  addEventListener(_type: string, listener: () => void) {
    listener();
  }
}

const globals = globalThis as unknown as { WebSocket: unknown };
let originalWebSocket: unknown;
beforeEach(() => {
  originalWebSocket = globals.WebSocket;
  globals.WebSocket = FakeWebSocket;
  FakeWebSocket.instances = [];
});
afterEach(async () => {
  await useMindMapStore.getState().disconnectSync();
  useMindMapStore.getState().setDocument(null);
  setOfflineStorageForTests(undefined);
  globals.WebSocket = originalWebSocket;
});

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
const titles = () => [...(useMindMapStore.getState().document?.nodes.values() ?? [])].map((node) => node.title);

function serverAndQueue() {
  const server = documentToYDoc(parseFile("offline.md", MARKDOWN));
  const base = Y.encodeStateAsUpdate(server);
  const local = new Y.Doc();
  Y.applyUpdate(local, base);
  yRenameNode(local, "alpha", "Alpha-A");
  yAddNode(local, "root", "Delta");
  return { server, base, local };
}

describe("store: offline queue restore", () => {
  test("queued offline edits replace the freshly loaded document and connect with the base", async () => {
    const { base, local } = serverAndQueue();
    const storage = createMemoryOfflineStorage();
    await storage.save("local:offline-1", { state: Y.encodeStateAsUpdate(local), base, savedAt: Date.now() });
    setOfflineStorageForTests(storage);

    // The page loads the file from the server as usual, then connects.
    useMindMapStore.getState().setDocument(parseFile("offline.md", MARKDOWN));
    expect(titles()).toContain("Alpha");
    useMindMapStore.getState().connectSyncUrl("ws://test/ws/offline.md");
    await settle();

    expect(titles()).toContain("Alpha-A");
    expect(titles()).toContain("Delta");
    expect(useMindMapStore.getState().offlinePending).toBe(true);
    expect(useMindMapStore.getState().syncProvider).not.toBeNull();
    expect(FakeWebSocket.instances).toHaveLength(1);
  });

  test("queued edits from before a rename keep the open document's filename (#798)", async () => {
    // The queue is keyed by the document id, which a rename keeps.
    const { base, local } = serverAndQueue();
    const storage = createMemoryOfflineStorage();
    await storage.save("local:offline-1", { state: Y.encodeStateAsUpdate(local), base, savedAt: Date.now() });
    setOfflineStorageForTests(storage);

    useMindMapStore.getState().setDocument(parseFile("renamed.md", MARKDOWN));
    useMindMapStore.getState().connectSyncUrl("ws://test/ws/renamed.md");
    await settle();

    expect(titles()).toContain("Alpha-A");
    expect(useMindMapStore.getState().document?.filePath).toBe("renamed.md");
    expect(useMindMapStore.getState().yDoc?.getMap("meta").get("filePath")).toBe("renamed.md");
  });

  test("without queued edits the loaded document stays", async () => {
    const { base } = serverAndQueue();
    const storage = createMemoryOfflineStorage();
    await storage.save("local:offline-1", { state: base, base, savedAt: Date.now() });
    setOfflineStorageForTests(storage);
    useMindMapStore.getState().setDocument(parseFile("offline.md", MARKDOWN));
    const before = useMindMapStore.getState().yDoc;
    useMindMapStore.getState().connectSyncUrl("ws://test/ws/offline.md");
    await settle();
    expect(useMindMapStore.getState().yDoc).toBe(before);
    expect(useMindMapStore.getState().offlinePending).toBe(false);
    expect(FakeWebSocket.instances).toHaveLength(1);
  });

  test("a disconnect while the queue loads cancels the connect", async () => {
    setOfflineStorageForTests(createMemoryOfflineStorage());
    useMindMapStore.getState().setDocument(parseFile("offline.md", MARKDOWN));
    useMindMapStore.getState().connectSyncUrl("ws://test/ws/offline.md");
    await useMindMapStore.getState().disconnectSync();
    await settle();
    expect(FakeWebSocket.instances).toHaveLength(0);
  });

  test("resolving a conflict copy adopts or discards it for the open document", async () => {
    const { server, base, local } = serverAndQueue();
    const other = new Y.Doc();
    Y.applyUpdate(other, base);
    yRenameNode(other, "alpha", "Alpha-B");
    planOfflineMerge(server, { base, local: Y.encodeStateAsUpdate(local), device: "Gerät A", at: Date.now() }).commit();
    planOfflineMerge(server, { base, local: Y.encodeStateAsUpdate(other), device: "Gerät B", at: Date.now() }).commit();
    useMindMapStore.getState().setDocument(yDocToDocument(server), server);

    const [copy] = listConflictCopies(useMindMapStore.getState().document!);
    expect(copy).toMatchObject({ title: "Alpha-A", originalId: "alpha" });
    useMindMapStore.getState().resolveConflict(copy!.id, "adopt");
    const document = useMindMapStore.getState().document!;
    expect(document.nodes.get("alpha")!.title).toBe("Alpha-A");
    expect(listConflictCopies(document)).toEqual([]);
  });
});

describe("store: offline queue and input typed before the session (#1248)", () => {
  const cloud = () => ({ ...parseFile("offline.md", MARKDOWN), storage: { mode: "database" as const, documentId: "offline-1", workspaceId: "w1", version: 1 } });
  const shownTexts = () => titles().map((title) => title.replace(/ \([^()]*, \d{4}-\d{2}-\d{2} \d{2}:\d{2}\)$/, ""));

  async function open(type: () => void) {
    const { base, local } = serverAndQueue();
    const storage = createMemoryOfflineStorage();
    const key = offlineKey({ workspaceId: "w1", documentId: "offline-1", filename: "offline.md" });
    await storage.save(key, { state: Y.encodeStateAsUpdate(local), base, savedAt: Date.now() });
    setOfflineStorageForTests(storage);
    useMindMapStore.getState().setDocument(cloud());
    type();
    useMindMapStore.getState().connectSyncUrl("ws://test/ws/offline.md", undefined, undefined, { permission: "write" });
    await settle();
    return { storage, key };
  }

  test("keeps the queued edits and the typed ones, and stores both against the loaded state", async () => {
    const { storage, key } = await open(() => {
      useMindMapStore.getState().renameNode("beta", "Beta NEU");
      yAddNode(useMindMapStore.getState().yDoc!, "gamma", "Kind NEU");
    });

    expect(shownTexts()).toEqual(expect.arrayContaining(["Alpha-A", "Delta", "Beta NEU", "Kind NEU", "Gamma"]));
    expect(shownTexts().some((title) => title.startsWith("Konflikt"))).toBe(false);
    expect(useMindMapStore.getState().offlinePending).toBe(true);
    const record = (await storage.load(key))!;
    const stored = new Y.Doc();
    Y.applyUpdate(stored, record.state);
    expect([...yDocToDocument(stored).nodes.values()].map((node) => node.title)).toEqual(expect.arrayContaining(["Alpha-A", "Delta", "Beta NEU", "Kind NEU"]));
    const agreed = new Y.Doc();
    Y.applyUpdate(agreed, record.base!);
    expect([...yDocToDocument(agreed).nodes.values()].map((node) => node.title).sort()).toEqual(["Alpha", "Beta", "Gamma", "Wurzel"]);
  });

  test("the same node in both: the typed text stays, the queued one becomes a conflict copy", async () => {
    await open(() => useMindMapStore.getState().renameNode("alpha", "Alpha getippt"));

    expect(useMindMapStore.getState().document?.nodes.get("alpha")?.title).toBe("Alpha getippt");
    expect(listConflictCopies(useMindMapStore.getState().document!).map((copy) => copy.title)).toEqual(["Alpha-A"]);
    expect(titles()).toContain("Delta");
  });

  test("input below a node the queue deleted keeps the node and the input", async () => {
    const { base, local } = serverAndQueue();
    yDeleteNode(local, "gamma");
    const storage = createMemoryOfflineStorage();
    const key = offlineKey({ workspaceId: "w1", documentId: "offline-1", filename: "offline.md" });
    await storage.save(key, { state: Y.encodeStateAsUpdate(local), base, savedAt: 1 });
    setOfflineStorageForTests(storage);
    useMindMapStore.getState().setDocument(cloud());
    yAddNode(useMindMapStore.getState().yDoc!, "gamma", "Kind NEU");
    useMindMapStore.getState().connectSyncUrl("ws://test/ws/offline.md", undefined, undefined, { permission: "write" });
    await settle();

    expect(titles()).toEqual(expect.arrayContaining(["Kind NEU", "Gamma", "Alpha-A"]));
    const stored = new Y.Doc();
    Y.applyUpdate(stored, (await storage.load(key))!.state);
    expect(yDocToDocument(stored).nodes.get("gamma")?.children).toHaveLength(1);
  });

  test("a queue that cannot be merged stays stored, and the input stays on screen", async () => {
    const { base, local } = serverAndQueue();
    const storage = createMemoryOfflineStorage();
    const key = offlineKey({ workspaceId: "w1", documentId: "offline-1", filename: "offline.md" });
    const record = { state: Y.encodeStateAsUpdate(local), base, savedAt: 1 };
    await storage.save(key, record);
    setOfflineStorageForTests(storage);
    // Another note under the same id: no node of the queue's base can be found in it.
    useMindMapStore.getState().setDocument({ ...parseFile("offline.md", "# Anders\n\n## Eins\n\n## Zwei\n"), storage: cloud().storage });
    const eins = [...useMindMapStore.getState().document!.nodes.values()].find((node) => node.title === "Eins")!;
    useMindMapStore.getState().renameNode(eins.id, "Eins NEU");
    useMindMapStore.getState().connectSyncUrl("ws://test/ws/offline.md", undefined, undefined, { permission: "write" });
    await settle();

    expect(titles()).toEqual(["Anders", "Eins NEU", "Zwei"]);
    expect(await storage.load(key)).toEqual(record);
    expect(FakeWebSocket.instances).toHaveLength(1);
  });
});

describe("store: input not yet delivered when the room is left (#1248)", () => {
  const cloud = () => ({ ...parseFile("offline.md", MARKDOWN), storage: { mode: "database" as const, documentId: "offline-1", workspaceId: "w1", version: 1 } });
  const key = offlineKey({ workspaceId: "w1", documentId: "offline-1", filename: "offline.md" });
  const join = () => useMindMapStore.getState().connectSyncUrl("ws://test/ws/offline.md", undefined, undefined, { permission: "write" });
  const store = () => useMindMapStore.getState();
  const titlesOf = (state: Uint8Array) => {
    const doc = new Y.Doc();
    Y.applyUpdate(doc, state);
    return [...yDocToDocument(doc).nodes.values()].map((node) => node.title).sort();
  };
  const loaded = ["Alpha", "Beta", "Gamma", "Wurzel"];

  // The socket never opens: the sync server is not reachable, so nothing typed here gets delivered.
  async function leaveAndJoinAgain(before: () => void, between: () => void = () => undefined) {
    const storage = createMemoryOfflineStorage();
    setOfflineStorageForTests(storage);
    store().setDocument(cloud());
    join();
    await settle();
    before();
    await settle();
    await store().disconnectSync();
    between();
    await settle();
    join();
    await settle();
    await settle();
    return (await storage.load(key))!;
  }

  function expectStillQueued(record: { state: Uint8Array; base: Uint8Array | null }, expected: string[]) {
    expect(titlesOf(record.base!)).toEqual(loaded);
    expect(titlesOf(record.state)).toEqual(expected);
    expect(titles().sort()).toEqual(expected);
    expect(store().offlinePending).toBe(true);
    // What the server makes of it: everything typed arrives, nothing twice, no conflict copy.
    const server = documentToYDoc(parseFile("offline.md", MARKDOWN));
    planOfflineMerge(server, { base: record.base!, local: record.state, device: "x", at: Date.now() }).commit();
    expect([...yDocToDocument(server).nodes.values()].map((node) => node.title).sort()).toEqual(expected);
  }

  test("a changed title stays queued", async () => {
    const record = await leaveAndJoinAgain(() => store().renameNode("alpha", "Alpha OFFLINE"));
    expectStillQueued(record, ["Alpha OFFLINE", "Beta", "Gamma", "Wurzel"]);
  });

  test("an added, a deleted and a moved node stay queued", async () => {
    const record = await leaveAndJoinAgain(() => {
      store().addChildNode("alpha", "Neu");
      store().deleteNodeAction("beta");
      store().moveNode("gamma", "alpha");
    });
    expectStillQueued(record, ["Alpha", "Gamma", "Neu", "Wurzel"]);
  });

  test("input between leaving and joining again is queued too", async () => {
    const record = await leaveAndJoinAgain(
      () => store().renameNode("alpha", "Alpha OFFLINE"),
      () => {
        store().renameNode("alpha", "Alpha SPAETER");
        store().addChildNode("gamma", "Danach");
      },
    );
    expectStillQueued(record, ["Alpha SPAETER", "Beta", "Danach", "Gamma", "Wurzel"]);
  });
});

describe("store: file saves beside the sync session (#1251)", () => {
  const note = () => ({ ...parseFile("offline.md", MARKDOWN), fileRevision: "read" });
  const store = () => useMindMapStore.getState();

  test("a queue restored after a save over the API is compared with what was saved, not with its base", async () => {
    const storage = createMemoryOfflineStorage();
    setOfflineStorageForTests(storage);
    store().setDocument(note());
    store().connectSync("ws://test/ws/offline.md");
    await settle();
    store().renameNode("alpha", "Alpha-A");
    store().setFileRevision("offline.md", "saved");
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(storage.records.get("local:offline-1")?.savedRevision).toBe("saved");

    await store().disconnectSync();
    store().setDocument(null);
    store().setDocument(note());
    store().connectSync("ws://test/ws/offline.md");
    await settle();
    expect(titles()).toContain("Alpha-A");
    expect(fileBaseRevisions(store().document!)).toEqual(["saved"]);
  });

  test("discarding after the room was left drops what that session still held", async () => {
    const storage = createMemoryOfflineStorage();
    setOfflineStorageForTests(storage);
    store().setDocument(note());
    store().connectSync("ws://test/ws/offline.md");
    await settle();
    store().renameNode("alpha", "Alpha-A");
    await new Promise((resolve) => setTimeout(resolve, 80));
    await store().disconnectSync();

    await store().discardSync();
    await new Promise((resolve) => setTimeout(resolve, 80));

    expect(storage.records.size).toBe(0);
  });

  test("adopting the stored note drops the queue and keeps selection and collapsed nodes", async () => {
    const storage = createMemoryOfflineStorage();
    setOfflineStorageForTests(storage);
    store().setDocument(note());
    store().connectSync("ws://test/ws/offline.md");
    await settle();
    store().renameNode("alpha", "Alpha-A");
    store().setSelectedNodeId("beta");
    useMindMapStore.setState({ collapsedIds: new Set(["gamma"]) });
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(storage.records.size).toBe(1);

    // The file has no node ids: every read invents new ones.
    const written = parseFile("offline.md", MARKDOWN.replace("## Alpha ", "## Alpha-A ").replace(/ <!-- bloommd:id=\w+ -->/g, ""));
    expect(await store().adoptStored({ ...written, fileRevision: "saved" })).toBe(true);
    const id = (title: string) => [...store().document!.nodes.values()].find((node) => node.title === title)!.id;
    expect(store().syncProvider).toBeNull();
    expect(storage.records.size).toBe(0);
    expect(store().selectedNodeId).toBe(id("Beta"));
    expect([...store().collapsedIds]).toEqual([id("Gamma")]);
    expect(fileBaseRevisions(store().document!)).toEqual(["saved"]);
  });
});
