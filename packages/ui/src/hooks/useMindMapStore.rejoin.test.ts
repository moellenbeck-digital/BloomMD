import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import * as Y from "yjs";
import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import * as syncProtocol from "y-protocols/sync";
import { documentToYDoc, parseFile, yDocToDocument, yRenameNode } from "@bloommd/core";
import * as mergeUnsent from "../sync/merge-unsent";
import { createMemoryOfflineStorage, docFromRecord } from "../sync/offline-queue";
import { MSG_RECONCILE, MSG_SYNC } from "../sync/types";
import { getOfflineStorage, setOfflineStorageForTests, useMindMapStore } from "./useMindMapStore";

const MARKDOWN = `---
title: Rejoin
id: rejoin-1
created: 2026-11-20
updated: 2026-11-20
---

# Wurzel <!-- bloommd:id=root -->

## Alpha <!-- bloommd:id=alpha -->
`;

/** Answers the sync handshake from its own document while `server` is set, like a reachable server. */
class FakeWebSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSED = 3;
  static instances: FakeWebSocket[] = [];
  readyState = FakeWebSocket.CONNECTING;
  binaryType = "";
  sent: Uint8Array[] = [];
  server: Y.Doc | null = null;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: Uint8Array }) => void) | null = null;
  onclose: ((event: { code: number; reason?: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(public url: string) {
    FakeWebSocket.instances.push(this);
  }
  send(data: Uint8Array) {
    this.sent.push(data);
    const decoder = decoding.createDecoder(data);
    if (!this.server || decoding.readVarUint(decoder) !== MSG_SYNC) return;
    const answer = encoding.createEncoder();
    encoding.writeVarUint(answer, MSG_SYNC);
    syncProtocol.readSyncMessage(decoder, answer, this.server, this);
    if (encoding.length(answer) > 1) queueMicrotask(() => this.onmessage?.({ data: encoding.toUint8Array(answer) }));
  }
  open(server: Y.Doc) {
    this.server = server;
    this.readyState = FakeWebSocket.OPEN;
    this.onopen?.();
  }
  drop() {
    this.readyState = FakeWebSocket.CLOSED;
    this.onclose?.({ code: 1006 });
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

const settle = () => new Promise((resolve) => setTimeout(resolve, 10));
const alpha = (state: Uint8Array) => {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, state);
  return yDocToDocument(doc).nodes.get("alpha")?.title;
};

/** Title and text of Beta in the base of the reconcile: what the server is told it had already agreed to. */
function reconciledBeta(socket: FakeWebSocket) {
  for (const frame of socket.sent) {
    const decoder = decoding.createDecoder(frame);
    if (decoding.readVarUint(decoder) !== MSG_RECONCILE) continue;
    decoding.readVarString(decoder); // device label
    const doc = new Y.Doc();
    Y.applyUpdate(doc, decoding.readVarUint8Array(decoder));
    const beta = yDocToDocument(doc).nodes.get("beta");
    return `${beta?.title}|${beta?.content.trim()}`;
  }
  return null;
}

/** The title of Alpha in the base and the state of the reconcile a socket sent, if it sent one. */
function reconciled(socket: FakeWebSocket) {
  for (const frame of socket.sent) {
    const decoder = decoding.createDecoder(frame);
    if (decoding.readVarUint(decoder) !== MSG_RECONCILE) continue;
    decoding.readVarString(decoder); // device label
    return { base: alpha(decoding.readVarUint8Array(decoder)), state: alpha(decoding.readVarUint8Array(decoder)) };
  }
  return null;
}

/** Connected, then the server is gone, one edit, the room is left and joined again at once. */
async function editLeaveRejoin(rejoins: number) {
  const store = useMindMapStore.getState;
  const server = documentToYDoc(parseFile("rejoin.md", MARKDOWN));
  store().setDocument(parseFile("rejoin.md", MARKDOWN));
  store().connectSyncUrl("ws://test/ws/rejoin.md");
  await settle();
  FakeWebSocket.instances.at(-1)!.open(server);
  await settle();
  FakeWebSocket.instances.at(-1)!.drop();
  yRenameNode(store().yDoc!, "alpha", "Alpha-neu");
  for (let round = 0; round < rejoins; round += 1) {
    await store().disconnectSync();
    store().connectSyncUrl("ws://test/ws/rejoin.md");
    await settle();
  }
  const socket = FakeWebSocket.instances.at(-1)!;
  socket.open(server);
  await settle();
  return socket;
}

describe("store: leaving and joining the room again keeps unsent input (#1290)", () => {
  for (const [name, storage] of [["without a local queue", () => null], ["with a local queue", createMemoryOfflineStorage]] as const) {
    for (const rejoins of [1, 2]) {
      test(`${name}, ${rejoins}x: the new session reconciles the edit`, async () => {
        setOfflineStorageForTests(storage());
        const socket = await editLeaveRejoin(rejoins);
        expect(reconciled(socket)).toEqual({ base: "Alpha", state: "Alpha-neu" });
        expect(useMindMapStore.getState().document?.nodes.get("alpha")?.title).toBe("Alpha-neu");
      });
    }
  }
});

/** File mode: typed after joining again, while the local queue is still being read (#1304). */
describe("store: input typed while a file note is joined again (#1304)", () => {
  const BETA = `${MARKDOWN}\n## Beta <!-- bloommd:id=beta -->\n`;
  const store = useMindMapStore.getState;
  const socket = () => FakeWebSocket.instances.at(-1)!;
  const titleOf = (id: string) => store().document?.nodes.get(id)?.title;
  const join = () => store().connectSyncUrl("ws://test/ws/rejoin.md");

  /** Opens the file note and joins its room once. */
  async function joined() {
    const server = documentToYDoc(parseFile("rejoin.md", BETA));
    store().setDocument(parseFile("rejoin.md", BETA));
    join();
    await settle();
    socket().open(server);
    await settle();
    return server;
  }

  test("everything delivered before: the rename is sent as an edit", async () => {
    setOfflineStorageForTests(createMemoryOfflineStorage());
    const server = await joined();
    await store().disconnectSync();
    join();
    store().renameNode("alpha", "Alpha-neu");
    await settle();
    socket().open(server);
    await settle();
    expect(titleOf("alpha")).toBe("Alpha-neu");
    expect(reconciled(socket())).toEqual({ base: "Alpha", state: "Alpha-neu" });
  });

  test("with queued edits: both renames are kept and sent", async () => {
    setOfflineStorageForTests(createMemoryOfflineStorage());
    const server = await joined();
    socket().drop();
    store().renameNode("beta", "Beta-offline");
    await store().disconnectSync();
    join();
    store().renameNode("alpha", "Alpha-neu");
    await settle();
    socket().open(server);
    await settle();
    expect(titleOf("alpha")).toBe("Alpha-neu");
    expect(titleOf("beta")).toBe("Beta-offline");
    expect(reconciled(socket())).toEqual({ base: "Alpha", state: "Alpha-neu" });
  });

  test("queue of an earlier page session: neither side replaces the other", async () => {
    setOfflineStorageForTests(createMemoryOfflineStorage());
    const server = await joined();
    socket().drop();
    store().renameNode("beta", "Beta-offline");
    // The queue is written shortly after an edit.
    await new Promise((resolve) => setTimeout(resolve, 60));
    await store().disconnectSync();
    // A new page: the file is read again, only the local queue knows the edit.
    store().setDocument(null);
    await settle();
    store().setDocument(parseFile("rejoin.md", BETA));
    join();
    store().renameNode("alpha", "Alpha-neu");
    await settle();
    socket().open(server);
    await settle();
    expect(titleOf("alpha")).toBe("Alpha-neu");
    expect(titleOf("beta")).toBe("Beta-offline");
    expect(reconciled(socket())).toEqual({ base: "Alpha", state: "Alpha-neu" });
    // Not yet saved to the file.
    expect(store().editRevision).toBeGreaterThan(store().savedRevision);
  });

  test("shared local file: the queued edit and what is typed while joining are both kept (#1285, #1304)", async () => {
    setOfflineStorageForTests(createMemoryOfflineStorage());
    const server = await joined();
    socket().drop();
    store().renameNode("beta", "Beta-offline");
    // The queue is written shortly after an edit.
    await new Promise((resolve) => setTimeout(resolve, 60));
    await store().disconnectSync();
    store().setDocument(null);
    await settle();
    store().setDocument(parseFile("rejoin.md", BETA));
    store().connectSyncUrl("ws://test/ws/rejoin.md", undefined, undefined, { localFile: true });
    store().renameNode("alpha", "Alpha-neu");
    await settle();
    socket().open(server);
    await settle();
    expect(titleOf("alpha")).toBe("Alpha-neu");
    expect(titleOf("beta")).toBe("Beta-offline");
    expect(store().document!.filePath).toBe("rejoin.md");
    expect(store().document!.storage).toBeUndefined();
    // Not yet saved to the file, and this client is the one to write it.
    expect(store().editRevision).toBeGreaterThan(store().savedRevision);
    expect(store().clientWritesFile).toBe(true);
  });

  describe("input typed before the session is set up, e.g. while the ticket is fetched (#1370)", () => {
    const shared = () => store().connectSyncUrl("ws://test/ws/rejoin.md", undefined, undefined, { localFile: true });

    /** A new page: the file is read again. `queued` was typed offline; `markdown` is what the file holds by now. */
    async function reopened(file = "rejoin.md", markdown = BETA, queued = () => store().renameNode("beta", "Beta-offline")) {
      setOfflineStorageForTests(createMemoryOfflineStorage());
      const server = await joined();
      socket().drop();
      queued();
      // The queue is written shortly after an edit.
      await new Promise((resolve) => setTimeout(resolve, 60));
      await store().disconnectSync();
      store().setDocument(null);
      await settle();
      store().setDocument(parseFile(file, markdown));
      return server;
    }

    for (const [name, connect] of [["file note", join], ["shared local file", shared]] as const) {
      test(`${name}: the input stays and goes to the room as an edit`, async () => {
        const server = await reopened();
        store().renameNode("alpha", "Alpha-neu");
        connect();
        await settle();
        socket().open(server);
        await settle();
        expect(titleOf("alpha")).toBe("Alpha-neu");
        expect(titleOf("beta")).toBe("Beta-offline");
        expect(reconciled(socket())).toEqual({ base: "Alpha", state: "Alpha-neu" });
        expect(store().editRevision).toBeGreaterThan(store().savedRevision);
      });

      test(`${name}: typing on after connecting does not turn the early input into agreed state`, async () => {
        const server = await reopened();
        store().renameNode("alpha", "Alpha-neu");
        connect();
        store().updateNodeContent("root", "danach");
        await settle();
        socket().open(server);
        await settle();
        expect(titleOf("alpha")).toBe("Alpha-neu");
        expect(titleOf("beta")).toBe("Beta-offline");
        expect(store().document!.nodes.get("root")!.content.trim()).toBe("danach");
        expect(reconciled(socket())).toEqual({ base: "Alpha", state: "Alpha-neu" });
      });
    }

    // The file was saved before the page was closed, so it already holds what the server has not seen.
    const SAVED = [
      ["title", BETA.replace("## Beta", "## Beta-offline"), () => store().renameNode("beta", "Beta-offline"), () => expect(titleOf("beta")).toBe("Beta-offline")],
      ["text", BETA.replace("id=beta -->\n", "id=beta -->\n\noffline-text\n"), () => store().updateNodeContent("beta", "offline-text"), () => expect(store().document!.nodes.get("beta")!.content.trim()).toBe("offline-text")],
      ["deletion", MARKDOWN, () => store().deleteNodeAction("beta"), () => expect(titleOf("beta")).toBeUndefined()],
    ] as const;
    for (const [name, connect] of [["file note", join], ["shared local file", shared]] as const) {
      for (const [what, markdown, queued, check] of SAVED) {
        for (const when of ["before", "after"] as const) {
          test(`${name}: a saved ${what} survives input typed ${when} connecting`, async () => {
            const server = await reopened("rejoin.md", markdown, queued);
            if (when === "before") store().renameNode("alpha", "Alpha-neu");
            connect();
            if (when === "after") store().renameNode("alpha", "Alpha-neu");
            await settle();
            socket().open(server);
            await settle();
            expect(titleOf("alpha")).toBe("Alpha-neu");
            check();
            // Compared with what the server last agreed to, not with the file.
            const sent = reconciled(socket());
            expect(sent).toEqual({ base: "Alpha", state: "Alpha-neu" });
            expect(reconciledBeta(socket())).toBe("Beta|");
          });
        }
      }
    }

    // Typing over the queued text itself must not undo the other queued edits.
    for (const [name, connect] of [["file note", join], ["shared local file", shared]] as const) {
      for (const when of ["before", "after"] as const) {
        test(`${name}: typing on a node changed offline, ${when} connecting, keeps the other offline edits`, async () => {
          const markdown = BETA.replace("## Alpha", "## Alpha-offline").replace("## Beta", "## Beta-offline");
          const server = await reopened("rejoin.md", markdown, () => {
            store().renameNode("alpha", "Alpha-offline");
            store().renameNode("beta", "Beta-offline");
          });
          if (when === "before") store().renameNode("beta", "Beta-neu");
          connect();
          if (when === "after") store().renameNode("beta", "Beta-neu");
          await settle();
          socket().open(server);
          await settle();
          expect(titleOf("alpha")).toBe("Alpha-offline");
          expect(titleOf("beta")).toBe("Beta-neu");
          expect(reconciled(socket())).toEqual({ base: "Alpha", state: "Alpha-offline" });
          expect(reconciledBeta(socket())).toBe("Beta|");
        });
      }
    }

    test("without a queue the input is sent as an edit too", async () => {
      setOfflineStorageForTests(createMemoryOfflineStorage());
      const server = documentToYDoc(parseFile("rejoin.md", BETA));
      store().setDocument(parseFile("rejoin.md", BETA));
      store().renameNode("alpha", "Alpha-neu");
      join();
      await settle();
      socket().open(server);
      await settle();
      expect(titleOf("alpha")).toBe("Alpha-neu");
      expect(reconciled(socket())).toEqual({ base: "Alpha", state: "Alpha-neu" });
    });

    test("typed between leaving the room and joining it again", async () => {
      setOfflineStorageForTests(createMemoryOfflineStorage());
      const server = await joined();
      await store().disconnectSync();
      store().renameNode("alpha", "Alpha-neu");
      join();
      await settle();
      socket().open(server);
      await settle();
      expect(titleOf("alpha")).toBe("Alpha-neu");
      expect(reconciled(socket())).toEqual({ base: "Alpha", state: "Alpha-neu" });
    });

    test("a file renamed outside keeps its new path in the shared document", async () => {
      const server = await reopened("umbenannt.md");
      // The queue belongs to the document id, not to the file name.
      join();
      store().renameNode("alpha", "Alpha-neu");
      await settle();
      socket().open(server);
      await settle();
      expect(titleOf("beta")).toBe("Beta-offline");
      expect(store().document!.filePath).toBe("umbenannt.md");
      expect(store().yDoc!.getMap("meta").get("filePath")).toBe("umbenannt.md");
    });
  });

  describe("the queue and the typed input cannot be merged, then the room is left and joined again (#1343)", () => {
    const shared = () => store().connectSyncUrl("ws://test/ws/rejoin.md", undefined, undefined, { localFile: true });
    let merge: ReturnType<typeof spyOn> | undefined;
    afterEach(() => merge?.mockRestore());

    /** A new page whose queue holds Beta-offline; Alpha-neu is typed, and the two cannot be merged. */
    async function heldApart(connect: () => void) {
      setOfflineStorageForTests(createMemoryOfflineStorage());
      const server = await joined();
      socket().drop();
      store().renameNode("beta", "Beta-offline");
      // The queue is written shortly after an edit.
      await new Promise((resolve) => setTimeout(resolve, 60));
      await store().disconnectSync();
      store().setDocument(null);
      await settle();
      store().setDocument(parseFile("rejoin.md", BETA));
      merge = spyOn(mergeUnsent, "mergeUnsentWithQueue").mockReturnValue(null);
      connect();
      store().renameNode("alpha", "Alpha-neu");
      await settle();
      return server;
    }

    /** The queued title of Beta, as the local storage holds it. */
    async function queuedBeta() {
      const storage = getOfflineStorage() as ReturnType<typeof createMemoryOfflineStorage>;
      const record = [...storage.records.values()][0];
      return record ? yDocToDocument(docFromRecord(record)).nodes.get("beta")?.title : undefined;
    }

    for (const [name, connect] of [["file note", join], ["shared local file", shared]] as const) {
      test(`${name}: the typed input and the old entry both stay, and the input reaches the room`, async () => {
        const server = await heldApart(connect);
        for (let round = 0; round < 2; round += 1) {
          await store().disconnectSync();
          connect();
          await settle();
          expect(titleOf("alpha")).toBe("Alpha-neu");
          expect(await queuedBeta()).toBe("Beta-offline");
        }
        socket().open(server);
        await settle();
        expect(titleOf("alpha")).toBe("Alpha-neu");
        expect(reconciled(socket())).toEqual({ base: "Alpha", state: "Alpha-neu" });
        expect(await queuedBeta()).toBe("Beta-offline");
      });

      test(`${name}: left again before the queue was read, the input stays`, async () => {
        await heldApart(connect);
        await store().disconnectSync();
        connect();
        await store().disconnectSync();
        connect();
        await settle();
        expect(titleOf("alpha")).toBe("Alpha-neu");
        expect(await queuedBeta()).toBe("Beta-offline");
      });

      test(`${name}: input typed while the room is left does not turn the earlier input into agreed state`, async () => {
        const server = await heldApart(connect);
        await store().disconnectSync();
        store().updateNodeContent("root", "danach");
        connect();
        await settle();
        socket().open(server);
        await settle();
        expect(titleOf("alpha")).toBe("Alpha-neu");
        expect(store().document!.nodes.get("root")!.content.trim()).toBe("danach");
        expect(reconciled(socket())).toEqual({ base: "Alpha", state: "Alpha-neu" });
        expect(await queuedBeta()).toBe("Beta-offline");
      });
    }

    test("once the input was delivered, the old entry is taken up as before", async () => {
      const server = await heldApart(join);
      socket().open(server);
      await settle();
      merge!.mockRestore();
      await store().disconnectSync();
      join();
      await settle();
      expect(titleOf("beta")).toBe("Beta-offline");
    });
  });

  /** A new page whose local queue holds `queued`, while `typed` is entered before the queue is read. */
  async function bothChanged(queued: () => void, typed: () => void) {
    setOfflineStorageForTests(createMemoryOfflineStorage());
    const server = await joined();
    socket().drop();
    queued();
    // The queue is written shortly after an edit.
    await new Promise((resolve) => setTimeout(resolve, 60));
    await store().disconnectSync();
    store().setDocument(null);
    await settle();
    store().setDocument(parseFile("rejoin.md", BETA));
    join();
    typed();
    await settle();
    socket().open(server);
    await settle();
    return [...store().document!.nodes.values()];
  }

  test("the same title changed on both sides: one keeps the node, the other a conflict copy", async () => {
    const nodes = await bothChanged(() => store().renameNode("alpha", "Alpha-offline"), () => store().renameNode("alpha", "Alpha-neu"));
    const titles = nodes.map((node) => node.title);
    const copy = titles.find((title) => title.startsWith("Konflikt: "));
    expect(copy).toBeDefined();
    expect([titleOf("alpha"), copy!].join(" | ")).toContain("Alpha-neu");
    expect([titleOf("alpha"), copy!].join(" | ")).toContain("Alpha-offline");
  });

  test("the same text changed on both sides: both texts are kept", async () => {
    const nodes = await bothChanged(() => store().updateNodeContent("alpha", "Text offline"), () => store().updateNodeContent("alpha", "Text neu"));
    expect(nodes.some((node) => node.title.startsWith("Konflikt: "))).toBe(true);
    expect(nodes.map((node) => node.content.trim()).sort()).toEqual(expect.arrayContaining(["Text neu", "Text offline"]));
  });
});

test("a room that still carries the old file name does not rename the open note (#1211)", () => {
  const store = useMindMapStore.getState;
  store().setDocument(parseFile("ganz-neu.md", MARKDOWN));
  const yDoc = store().yDoc!;
  // What the room sends after a rename: its meta still has the old name, together with a node change.
  yDoc.transact(() => {
    yDoc.getMap("meta").set("filePath", "start.md");
    yRenameNode(yDoc, "alpha", "Alpha-neu");
  }, "remote");

  expect(store().document!.nodes.get("alpha")!.title).toBe("Alpha-neu");
  expect(store().document!.filePath).toBe("ganz-neu.md");
});
