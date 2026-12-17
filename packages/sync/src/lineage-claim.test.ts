import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ServerWebSocket } from "bun";
import * as Y from "yjs";
import * as encoding from "lib0/encoding";
import * as decoding from "lib0/decoding";
import { documentToYDoc, parseFile, yAddNode, yDeleteNode, yDocToDocument, yRenameNode } from "@bloommd/core";
import { handleSyncMessage, isReadOnlyMessageAllowed } from "./sync-handler";
import { MSG_DEVICE, MSG_LINEAGE, MSG_RECONCILE } from "./offline-merge";
import { createRoomManager, type RoomManager } from "./rooms";
import { processSyncClientMessage } from "./server";
import { createFileLineageStore } from "./lineage";
import { createSyncTelemetry } from "./observability";
import type { SyncRoom, WebSocketData } from "./types";

// The device names the history it built its state from (#861, PR 3). The server compares the name
// with the room's own. A wrong or missing name leaves everything as it was.

const FILE = "claim.md";
const NOTE = "---\ntitle: Claim\nid: claim-1\ncreated: 2026-11-20\nupdated: 2026-11-20\n---\n\n# Wurzel <!-- bloommd:id=root -->\n\n## Alpha <!-- bloommd:id=alpha -->\n\nText\n\n## Beta <!-- bloommd:id=beta -->\n";

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function open(dir = mkdtempSync(join(tmpdir(), "bloommd-claim-"))) {
  writeFileSync(join(dir, FILE), NOTE);
  const manage = () => createRoomManager({ baseDir: dir, port: 0, persistDebounceMs: 60_000, destroyDelayMs: 60_000 });
  const manager: RoomManager = manage();
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }), () => manager.shutdown().then(() => undefined));
  return { dir, manager, manage };
}

function socket(sent: Uint8Array[] = [], closed: number[] = []) {
  return {
    data: { roomName: FILE },
    readyState: 1,
    send: () => 0,
    sendBinary: (message: Uint8Array) => { sent.push(message); return 0; },
    close: (code: number) => closed.push(code),
  } as unknown as ServerWebSocket<WebSocketData>;
}

function frame(...parts: Array<number | string | Uint8Array>) {
  const encoder = encoding.createEncoder();
  for (const part of parts) {
    if (typeof part === "number") encoding.writeVarUint(encoder, part);
    else if (typeof part === "string") encoding.writeVarString(encoder, part);
    else encoding.writeVarUint8Array(encoder, part);
  }
  return encoding.toUint8Array(encoder);
}

const answerOf = (message: Uint8Array) => {
  const decoder = decoding.createDecoder(message);
  expect(decoding.readVarUint(decoder)).toBe(MSG_LINEAGE);
  return decoding.readVarString(decoder);
};
const titles = (room: SyncRoom) => [...yDocToDocument(room.yDoc).nodes.values()].map((node) => node.title);

/** A device with the room's state that is offline; another device then deletes Beta and adds Delta. */
async function otherNodeIds(offlineNode = "alpha") {
  const { manager } = open();
  const room = await manager.getOrCreateRoom(FILE);
  room.yDoc.clientID = 1;
  const device = new Y.Doc();
  device.clientID = 100;
  Y.applyUpdate(device, Y.encodeStateAsUpdate(room.yDoc));
  const base = Y.encodeStateAsUpdate(device);
  yRenameNode(device, offlineNode, "Offline");
  yDeleteNode(room.yDoc, "beta");
  yAddNode(room.yDoc, "root", "Delta");
  const reconnect = (claim: string | null) => {
    const closed: number[] = [];
    const ws = socket([], closed);
    if (claim !== null) handleSyncMessage(room.yDoc, frame(MSG_LINEAGE, claim), ws, room);
    handleSyncMessage(room.yDoc, frame(MSG_DEVICE, "Laptop"), ws, room);
    handleSyncMessage(room.yDoc, frame(MSG_RECONCILE, "Laptop", base, Y.encodeStateAsUpdate(device)), ws, room);
    return closed;
  };
  return { room, reconnect };
}

describe("the server names the history of the room", () => {
  test("a request without a claim is answered with the room's id", async () => {
    const { manager } = open();
    const room = await manager.getOrCreateRoom(FILE);
    const sent: Uint8Array[] = [];
    handleSyncMessage(room.yDoc, frame(MSG_LINEAGE), socket(sent), room);
    expect(sent).toHaveLength(1);
    expect(answerOf(sent[0]!)).toBe(room.lineageId);
    expect(room.lineageId.length).toBeGreaterThan(10);
  });

  test("a claim is answered the same way, right or wrong", async () => {
    const { manager } = open();
    const room = await manager.getOrCreateRoom(FILE);
    for (const claim of [room.lineageId, "another-room"]) {
      const sent: Uint8Array[] = [];
      handleSyncMessage(room.yDoc, frame(MSG_LINEAGE, claim), socket(sent), room);
      expect(answerOf(sent[0]!)).toBe(room.lineageId);
    }
  });

  test("an unreadable claim counts as no claim and changes nothing", async () => {
    const { manager } = open();
    const room = await manager.getOrCreateRoom(FILE);
    const ws = socket();
    handleSyncMessage(room.yDoc, new Uint8Array([MSG_LINEAGE, 200]), ws, room);
    expect(room.offline?.sharedHistory?.has(ws) ?? false).toBe(false);
  });

  test("two rooms of the same file name have different ids; a room opened again from the same file starts a new history", async () => {
    const { manager } = open();
    const first = await manager.getOrCreateRoom(FILE);
    const second = await open().manager.getOrCreateRoom(FILE);
    expect(second.lineageId).not.toBe(first.lineageId);
  });

  test("a room that continues its stored history keeps the id", async () => {
    const { dir, manager, manage } = open();
    const first = await manager.getOrCreateRoom(FILE);
    first.yDoc.transact(() => yRenameNode(first.yDoc, "alpha", "Alpha 2"));
    await manager.persistRoom(first);
    await manager.shutdown();
    const again = manage();
    cleanups.push(() => again.shutdown().then(() => undefined));
    const reopened = await again.getOrCreateRoom(FILE);
    expect(reopened.lineageId).toBe(first.lineageId);
    expect(dir).toBeTruthy();
  });

  test("a file changed while the server was down starts a new history with a new id", async () => {
    const { dir, manager, manage } = open();
    const first = await manager.getOrCreateRoom(FILE);
    await manager.persistRoom(first);
    await manager.shutdown();
    writeFileSync(join(dir, FILE), NOTE.replace("## Alpha", "## Alpha von aussen"));
    const again = manage();
    cleanups.push(() => again.shutdown().then(() => undefined));
    const reopened = await again.getOrCreateRoom(FILE);
    expect(reopened.lineageId).not.toBe(first.lineageId);
  });
});

describe("what a claim changes", () => {
  test("a right claim: ids that differ from the room are a deletion and an addition, the offline edit is merged", async () => {
    const { room, reconnect } = await otherNodeIds();
    expect(reconnect(room.lineageId)).toEqual([]);
    expect(titles(room)).toContain("Offline");
    expect(titles(room)).toContain("Delta");
    expect(titles(room)).not.toContain("Beta");
  });

  test("a right claim: an offline edit of a node another device deleted is dropped, as it is for the same id (delete wins)", async () => {
    // Pinned on purpose (review of #1093): the claim widens the cases that follow this existing rule.
    const { room, reconnect } = await otherNodeIds("beta");
    expect(reconnect(room.lineageId)).toEqual([]);
    expect(titles(room)).not.toContain("Offline");
    expect(titles(room)).not.toContain("Beta");
    expect(titles(room)).toContain("Delta");
  });

  test("no claim: the connection is refused as before (4014), nothing is merged", async () => {
    const { room, reconnect } = await otherNodeIds();
    const before = Y.encodeStateAsUpdate(room.yDoc);
    expect(reconnect(null)).toEqual([4014]);
    expect(Y.encodeStateAsUpdate(room.yDoc)).toEqual(before);
  });

  test("a wrong claim: the connection is refused as before (4014), nothing is merged", async () => {
    const { room, reconnect } = await otherNodeIds();
    const before = Y.encodeStateAsUpdate(room.yDoc);
    expect(reconnect("another-room")).toEqual([4014]);
    expect(Y.encodeStateAsUpdate(room.yDoc)).toEqual(before);
  });

  test("a claim holds for its own connection only", async () => {
    const { room, reconnect } = await otherNodeIds();
    handleSyncMessage(room.yDoc, frame(MSG_LINEAGE, room.lineageId), socket(), room);
    expect(reconnect(null)).toEqual([4014]);
  });

  test("a handshake answer of a claimed connection is not repaired; of an unclaimed one it is", async () => {
    for (const claimed of [true, false]) {
      const { manager } = open();
      const room = await manager.getOrCreateRoom(FILE);
      const ws = socket();
      if (claimed) handleSyncMessage(room.yDoc, frame(MSG_LINEAGE, room.lineageId), ws, room);
      // A client with its own history (same ids, other seed) that renamed Alpha: its entries win the merge.
      const old = new Y.Doc();
      old.clientID = 0xffffffff;
      documentToYDoc(parseFile(FILE, NOTE), old);
      yRenameNode(old, "alpha", "Aus fremder Historie");
      handleSyncMessage(room.yDoc, frame(0, 1, Y.encodeStateAsUpdate(old)), ws, room);
      expect(yDocToDocument(room.yDoc).nodes.get("alpha")!.title).toBe(claimed ? "Aus fremder Historie" : "Alpha");
      old.destroy();
    }
  });
});

// Old clients send no claim (#861, #1097). The server treats them as it did before the claim existed:
// a handshake answer may not change a node, and a reconcile with other ids is refused (4014).
// Nothing is inferred from what the client holds. Rooms with old and new clients side by side keep both rules.
describe("a client without a claim (legacy path)", () => {
  const counters = () => {
    const telemetry = createSyncTelemetry({ write: () => undefined });
    return telemetry;
  };
  /** A device with its own history (same ids, other seed) that renamed Alpha. */
  const foreign = (title: string, clientID = 0xffffffff) => {
    const old = new Y.Doc();
    old.clientID = clientID;
    documentToYDoc(parseFile(FILE, NOTE), old);
    yRenameNode(old, "alpha", title);
    return old;
  };

  test("old and new client in one room: the claim of the new client does not reach the old one", async () => {
    const { manager } = open();
    const room = await manager.getOrCreateRoom(FILE);
    const modern = socket();
    const legacy = socket();
    handleSyncMessage(room.yDoc, frame(MSG_LINEAGE, room.lineageId), modern, room);
    handleSyncMessage(room.yDoc, frame(MSG_DEVICE, "Alt"), legacy, room);
    expect(room.offline?.sharedHistory?.has(modern)).toBe(true);
    expect(room.offline?.sharedHistory?.has(legacy) ?? false).toBe(false);
  });

  test("old and new client in one room: the old client's handshake answer is repaired, the new client's edit stays", async () => {
    const { manager } = open();
    const room = await manager.getOrCreateRoom(FILE);
    const modern = socket();
    const legacy = socket();
    const telemetry = counters();
    handleSyncMessage(room.yDoc, frame(MSG_LINEAGE, room.lineageId), modern, room, telemetry);
    const first = foreign("Vom neuen Client", 0xfffffffd);
    handleSyncMessage(room.yDoc, frame(0, 1, Y.encodeStateAsUpdate(first)), modern, room, telemetry);
    expect(yDocToDocument(room.yDoc).nodes.get("alpha")!.title).toBe("Vom neuen Client");
    expect(telemetry.snapshot().counters.sync_handshake_guarded_total ?? 0).toBe(0);
    const second = foreign("Vom alten Client");
    handleSyncMessage(room.yDoc, frame(0, 1, Y.encodeStateAsUpdate(second)), legacy, room, telemetry);
    expect(yDocToDocument(room.yDoc).nodes.get("alpha")!.title).toBe("Vom neuen Client");
    expect(telemetry.snapshot().counters.sync_handshake_guarded_total).toBe(1);
    expect(telemetry.snapshot().counters.sync_handshake_repaired_total).toBe(1);
    first.destroy();
    second.destroy();
  });

  test("a handshake answer without a change is counted as guarded, not as repaired", async () => {
    const { manager } = open();
    const room = await manager.getOrCreateRoom(FILE);
    const telemetry = counters();
    const device = new Y.Doc();
    Y.applyUpdate(device, Y.encodeStateAsUpdate(room.yDoc));
    handleSyncMessage(room.yDoc, frame(0, 1, Y.encodeStateAsUpdate(device)), socket(), room, telemetry);
    expect(telemetry.snapshot().counters.sync_handshake_guarded_total).toBe(1);
    expect(telemetry.snapshot().counters.sync_handshake_repaired_total ?? 0).toBe(0);
    device.destroy();
  });

  test("a connection that sent an offline reconcile is not counted as legacy, with or without a claim", async () => {
    for (const claimed of [false, true]) {
      const { manager } = open();
      const room = await manager.getOrCreateRoom(FILE);
      const telemetry = counters();
      const ws = socket();
      const closed: number[] = [];
      ws.close = ((code: number) => closed.push(code)) as typeof ws.close;
      const device = new Y.Doc();
      Y.applyUpdate(device, Y.encodeStateAsUpdate(room.yDoc));
      const state = Y.encodeStateAsUpdate(device);
      if (claimed) handleSyncMessage(room.yDoc, frame(MSG_LINEAGE, room.lineageId), ws, room, telemetry);
      handleSyncMessage(room.yDoc, frame(MSG_DEVICE, "Laptop"), ws, room, telemetry);
      handleSyncMessage(room.yDoc, frame(MSG_RECONCILE, "Laptop", state, state), ws, room, telemetry);
      handleSyncMessage(room.yDoc, frame(0, 1, Y.encodeStateAsUpdate(device)), ws, room, telemetry);
      expect(closed).toEqual([]);
      expect(telemetry.snapshot().counters.sync_handshake_guarded_total ?? 0).toBe(0);
      device.destroy();
    }
  });

  test("an unreadable claim leaves the connection on the legacy path", async () => {
    const { manager } = open();
    const room = await manager.getOrCreateRoom(FILE);
    const telemetry = counters();
    const ws = socket();
    handleSyncMessage(room.yDoc, new Uint8Array([MSG_LINEAGE, 200]), ws, room, telemetry);
    const old = foreign("Unlesbar");
    handleSyncMessage(room.yDoc, frame(0, 1, Y.encodeStateAsUpdate(old)), ws, room, telemetry);
    expect(yDocToDocument(room.yDoc).nodes.get("alpha")!.title).toBe("Alpha");
    expect(telemetry.snapshot().counters.sync_handshake_guarded_total).toBe(1);
    old.destroy();
  });

  test("a viewer cannot change the room, with or without a claim", async () => {
    // The viewer filter acts before the handshake guard, so the claim does not matter for a viewer.
    for (const claim of [false, true]) {
      const { manager } = open();
      const room = await manager.getOrCreateRoom(FILE);
      const ws = socket();
      const state = { roomKey: room.key, permission: "read" as const, descriptor: { key: room.key, filename: FILE, workspaceId: "ws", documentId: "doc", userId: "viewer" } };
      const read = { authorize: async () => "read" as const };
      const old = foreign("Betrachter");
      const before = Y.encodeStateAsUpdate(room.yDoc);
      if (claim) await processSyncClientMessage(read, state, room, ws, frame(MSG_LINEAGE, room.lineageId), 1024 * 1024);
      expect(room.offline?.sharedHistory?.has(ws) ?? false).toBe(claim);
      expect(await processSyncClientMessage(read, state, room, ws, frame(0, 1, Y.encodeStateAsUpdate(old)), 1024 * 1024)).toBe("ignored");
      expect(Y.encodeStateAsUpdate(room.yDoc)).toEqual(before);
      old.destroy();
    }
  });
});

describe("a viewer", () => {
  test("may ask for the history id, and still cannot change the room", async () => {
    expect(isReadOnlyMessageAllowed(frame(MSG_LINEAGE, "x"))).toBe(true);
    expect(isReadOnlyMessageAllowed(frame(MSG_DEVICE, "x"))).toBe(false);
    const { manager } = open();
    const room = await manager.getOrCreateRoom(FILE);
    const ws = socket();
    const state = { roomKey: room.key, permission: "write" as const, descriptor: { key: room.key, filename: FILE, workspaceId: "ws", documentId: "doc", userId: "viewer" } };
    const read = { authorize: async () => "read" as const };
    expect(await processSyncClientMessage(read, state, room, ws, frame(MSG_LINEAGE, room.lineageId), 1024 * 1024)).not.toBe("ignored");
    // Claimed, but a viewer: a handshake answer with a change is still ignored.
    const device = new Y.Doc();
    Y.applyUpdate(device, Y.encodeStateAsUpdate(room.yDoc));
    yRenameNode(device, "alpha", "Viewer");
    const before = Y.encodeStateAsUpdate(room.yDoc);
    expect(await processSyncClientMessage(read, state, room, ws, frame(0, 1, Y.encodeStateAsUpdate(device)), 1024 * 1024)).toBe("ignored");
    expect(Y.encodeStateAsUpdate(room.yDoc)).toEqual(before);
  });
});

describe("the file store keeps the id", () => {
  test("saved and loaded", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bloommd-claim-store-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const store = createFileLineageStore(dir);
    await store.save("a.md", { id: "id-1", state: new Uint8Array([1]), content: "c", version: 1, authors: [] });
    expect((await store.load("a.md"))?.id).toBe("id-1");
  });
});
