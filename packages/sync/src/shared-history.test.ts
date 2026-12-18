import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ServerWebSocket } from "bun";
import * as Y from "yjs";
import * as encoding from "lib0/encoding";
import {
  documentToYDoc, listConflictCopies, parseFile, serializeToMarkdown,
  yAddNode, yDeleteNode, yDocToDocument, yRenameNode, yUpdateContentDiff,
} from "@bloommd/core";
import { handleSyncMessage } from "./sync-handler";
import { MSG_DEVICE, MSG_LINEAGE, MSG_RECONCILE } from "./offline-merge";
import { createRoomManager, type RoomManager } from "./rooms";
import { processSyncClientMessage } from "./server";
import type { SyncRoom, WebSocketData } from "./types";

// Counterexamples for the shared Yjs history (#861): the test device builds its Y.Doc from the room's
// state. Every test states what happens today.
// PR 3 (server checks the history id the device names): a device that names the room's history is
// not another note when ids differ, and its handshake answer is not repaired.
// Known limits (#1096): a test named "known limit" pins today's result on purpose; its comment says
// the wanted result. All of them need a change of the protocol between device and server (#1099):
// the device says which edits it has seen (client log), or sends its state as a difference. Only
// then can the server tell an edit made on top of the room's change from a concurrent one.
// When such a limit is solved, the test flips: replace the pinned result by the wanted one.

const FILE = "shared.md";
const MAX_MESSAGE_BYTES = 1024 * 1024; // default of SYNC_MAX_MESSAGE_BYTES
const note = (body: string) => `---\ntitle: Shared\nid: shared-1\ncreated: 2026-11-20\nupdated: 2026-11-20\n---\n\n# Wurzel <!-- bloommd:id=root -->\n\n${body}`;
const SMALL = note("## Alpha <!-- bloommd:id=alpha -->\n\nAlter Text\n\n## Beta <!-- bloommd:id=beta -->\n");

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function openRoom(markdown = SMALL) {
  const dir = mkdtempSync(join(tmpdir(), "bloommd-shared-"));
  writeFileSync(join(dir, FILE), markdown);
  const manager: RoomManager = createRoomManager({ baseDir: dir, port: 0, persistDebounceMs: 60_000, destroyDelayMs: 60_000 });
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }), () => manager.shutdown().then(() => undefined));
  const room = await manager.getOrCreateRoom(FILE);
  room.yDoc.clientID = 1;
  return { manager, room };
}

function socket(closed: number[] = []) {
  return { data: { roomName: FILE }, readyState: 1, send: () => 0, sendBinary: () => 0, close: (code: number) => closed.push(code) } as unknown as ServerWebSocket<WebSocketData>;
}

/** One protocol message: numbers, strings and byte arrays in the order of the wire format. */
function frame(...parts: Array<number | string | Uint8Array>) {
  const encoder = encoding.createEncoder();
  for (const part of parts) {
    if (typeof part === "number") encoding.writeVarUint(encoder, part);
    else if (typeof part === "string") encoding.writeVarString(encoder, part);
    else encoding.writeVarUint8Array(encoder, part);
  }
  return encoding.toUint8Array(encoder);
}

/** MSG_SYNC (0): 1 answers the server's SyncStep1, 2 is a live update. */
const syncFrame = (type: 1 | 2, update: Uint8Array) => frame(0, type, update);
const reconcileFrame = (base: Uint8Array, local: Uint8Array) => frame(MSG_RECONCILE, "Laptop", base, local);

/** A client that got the room's history (applyUpdate only). `base` moves only with a server answer. */
class Device {
  doc = new Y.Doc();
  base: Uint8Array;
  closed: number[] = [];
  /** The history id a client keeps from the room state it built its document from; null: a client that sends no claim. */
  claim: string | null;
  constructor(private room: SyncRoom, clientID = 100, claimsHistory = true) {
    this.claim = claimsHistory ? room.lineageId : null;
    this.doc.clientID = clientID;
    this.receive();
    this.base = Y.encodeStateAsUpdate(this.doc);
  }
  /** What the room has and the device does not arrives. */
  receive() {
    Y.applyUpdate(this.doc, Y.encodeStateAsUpdate(this.room.yDoc, Y.encodeStateVector(this.doc)));
  }
  rename(title: string, id = "alpha") { yRenameNode(this.doc, id, title); }
  write(content: string, id = "alpha") { yUpdateContentDiff(this.doc, id, yDocToDocument(this.doc).nodes.get(id)!.content, content); }
  /** A live edit that reaches the room; no answer comes back, so `base` stays. */
  sendLive(edit: () => void) {
    const before = Y.encodeStateVector(this.doc);
    edit();
    handleSyncMessage(this.room.yDoc, syncFrame(2, Y.encodeStateAsUpdate(this.doc, before)), socket(), this.room);
  }
  title(id = "alpha") { return yDocToDocument(this.doc).nodes.get(id)!.title; }
  /** Device label, reconcile, then the SyncStep2 answer. `answerLost`: the room applies, the device learns nothing. */
  reconnect({ answerLost = false } = {}) {
    const ws = socket(this.closed);
    const serverVector = Y.encodeStateVector(this.room.yDoc);
    if (this.claim !== null) handleSyncMessage(this.room.yDoc, frame(MSG_LINEAGE, this.claim), ws, this.room);
    handleSyncMessage(this.room.yDoc, frame(MSG_DEVICE, "Laptop"), ws, this.room);
    handleSyncMessage(this.room.yDoc, reconcileFrame(this.base, Y.encodeStateAsUpdate(this.doc)), ws, this.room);
    if (answerLost) return;
    handleSyncMessage(this.room.yDoc, syncFrame(1, Y.encodeStateAsUpdate(this.doc, serverVector)), ws, this.room);
    if (this.closed.length > 0) return;
    this.receive();
    this.base = Y.encodeStateAsUpdate(this.doc);
  }
}

const roomNode = (room: SyncRoom, id = "alpha") => yDocToDocument(room.yDoc).nodes.get(id)!;
const copies = (room: SyncRoom) => listConflictCopies(yDocToDocument(room.yDoc)).map((copy) => copy.title);
const allTitles = (room: SyncRoom) => [roomNode(room).title, ...copies(room)];

describe("answer lost: the edit arrived, the device does not know (#861)", () => {
  const paths: Array<[string, (device: Device, title: string) => void]> = [
    ["a live update", (device, title) => device.sendLive(() => device.rename(title))],
    ["a reconcile", (device, title) => { device.rename(title); device.reconnect({ answerLost: true }); }],
  ];
  for (const [name, send] of paths) {
    // Known limit (#1099, client log): the history alone cannot tell an edit made on top of the room
    // from a concurrent one. Wanted: the taken-back title "Alpha". Today: the room keeps "Alpha 1".
    test(`after ${name}: taken back offline, the room keeps the title that arrived (known limit)`, async () => {
      const { room } = await openRoom();
      const device = new Device(room);
      send(device, "Alpha 1");
      expect(roomNode(room).title).toBe("Alpha 1");
      device.rename("Alpha");
      device.reconnect();
      expect(roomNode(room).title).toBe("Alpha 1");
    });

    // Known limit (#1099, client log). Wanted: "Alpha 12" and no conflict copy. Today: the device's
    // value stays and the title that arrived becomes a conflict copy.
    test(`after ${name}: typed further offline, a conflict copy of the title that arrived (known limit)`, async () => {
      const { room } = await openRoom();
      const device = new Device(room);
      send(device, "Alpha 1");
      device.rename("Alpha 12");
      device.reconnect();
      expect(roomNode(room).title).toBe("Alpha 12");
      expect(copies(room)).toHaveLength(1);
      expect(copies(room)[0]).toContain("Alpha 1");
    });
  }
});

describe("a change of another device arrives, then the line drops (#861)", () => {
  /** Both devices set the same title concurrently; only the other one's edit reaches the room. */
  async function concurrent(ownClientID: number) {
    const { room } = await openRoom();
    const own = new Device(room, ownClientID);
    const other = new Device(room, 200);
    own.rename("Eigen");
    other.sendLive(() => other.rename("Fremd"));
    own.receive();
    return { room, own };
  }

  test("own client id higher: both values survive (node and conflict copy)", async () => {
    const { room, own } = await concurrent(300);
    expect(own.title()).toBe("Eigen");
    own.reconnect();
    expect(roomNode(room).title).toBe("Eigen");
    expect(copies(room)).toHaveLength(1);
    expect(copies(room)[0]).toContain("Fremd");
  });

  // Known limit (design §3, decision §9.3; #1099): the own value is gone from the device's Y.Doc, so
  // nothing is left to send. Wanted: both values survive. Today: only the other one.
  test("own client id lower: only the other value survives (known limit)", async () => {
    const { room, own } = await concurrent(100);
    expect(own.title()).toBe("Fremd");
    own.reconnect();
    expect(allTitles(room).join("\n")).toContain("Fremd");
    expect(allTitles(room).join("\n")).not.toContain("Eigen");
  });

  // Known limit (#1099, client log): the room has the other value, the device saw it, but the room
  // does not know that. Wanted: "Fremd, ergänzt" and no conflict copy. Today: a copy of "Fremd".
  test("typed on top of the other value after the drop: a conflict copy of the other value (known limit)", async () => {
    const { room } = await openRoom();
    const own = new Device(room);
    const other = new Device(room, 200);
    other.sendLive(() => other.rename("Fremd"));
    own.receive();
    own.rename("Fremd, ergänzt");
    own.reconnect();
    expect(roomNode(room).title).toBe("Fremd, ergänzt");
    expect(copies(room)).toHaveLength(1);
    expect(copies(room)[0]).toContain("Fremd");
  });
});

describe("the running room rewrites its entries while a device is offline (#861)", () => {
  /** Full write on the open room (restore from the version history): only Beta differs. */
  async function fullWrite(manager: RoomManager, room: SyncRoom) {
    const next = yDocToDocument(room.yDoc);
    next.nodes.get("beta")!.title = "Beta neu";
    expect((await manager.replaceRoomDocument(FILE, next)).replaced).toBe(true);
  }

  /** A client with its own history (same ids, other seed) connects; the guard puts the entries back. */
  function oldClientJoins(room: SyncRoom) {
    const newer = new Device(room, 400);
    newer.sendLive(() => newer.rename("Beta neu", "beta"));
    const old = new Y.Doc();
    old.clientID = 0xffffffff; // its entries win the merge
    documentToYDoc(parseFile(FILE, SMALL), old);
    const entry = room.yDoc.getMap("nodes").get("alpha");
    handleSyncMessage(room.yDoc, syncFrame(1, Y.encodeStateAsUpdate(old)), socket(), room);
    expect(room.yDoc.getMap("nodes").get("alpha")).not.toBe(entry); // rewritten by the guard
    expect(roomNode(room, "beta").title).toBe("Beta neu");
    old.destroy();
  }

  const rewrites: Array<[string, (manager: RoomManager, room: SyncRoom) => Promise<void> | void]> = [
    ["full write", fullWrite],
    ["old client repaired by the guard", (_manager, room) => oldClientJoins(room)],
  ];
  for (const [name, rewrite] of rewrites) {
    test(`${name}: an offline title and an offline insertion arrive`, async () => {
      const { manager, room } = await openRoom();
      const device = new Device(room);
      device.rename("Offline");
      device.write("Alter Text und mehr");
      await rewrite(manager, room);
      device.reconnect();
      expect(roomNode(room).title).toBe("Offline");
      expect(roomNode(room).content).toBe("Alter Text und mehr");
      expect(roomNode(room, "beta").title).toBe("Beta neu");
    });

    // Not solved by any PR of the design (§5): the deletion only hits the replaced Y.Text.
    test(`${name}: a pure offline text deletion arrives`, async () => {
      const { manager, room } = await openRoom();
      const device = new Device(room);
      device.write("Alter");
      await rewrite(manager, room);
      device.reconnect();
      expect(roomNode(room).content).toBe("Alter");
    });
  }

  for (const [name, rewrite] of rewrites) {
    test(`${name}: a pure offline text deletion delivered again changes nothing`, async () => {
      const { manager, room } = await openRoom();
      const device = new Device(room);
      device.write("Alter");
      await rewrite(manager, room);
      device.reconnect({ answerLost: true });
      expect(roomNode(room).content).toBe("Alter");
      const after = Y.encodeStateAsUpdate(room.yDoc);
      device.reconnect({ answerLost: true });
      expect(Y.encodeStateAsUpdate(room.yDoc)).toEqual(after);
      expect(copies(room)).toEqual([]);
    });

    // Known limit (#1099): after the rewrite another device changed the same text. The device's
    // deletion leaves no trace in the room's Yjs state, so a second delivery of the same message
    // cannot be told from a first one, and the merge writes nothing. Wanted: a conflict copy. Today:
    // the room keeps the other text, without a copy.
    test(`${name}: a pure offline text deletion on a text the room changed meanwhile is not merged (known limit)`, async () => {
      const { manager, room } = await openRoom();
      const device = new Device(room);
      device.write("Alter");
      await rewrite(manager, room);
      const other = new Device(room, 200);
      other.sendLive(() => other.write("Alter Text, ergänzt"));
      device.reconnect();
      expect(roomNode(room).content).toBe("Alter Text, ergänzt");
      expect(copies(room)).toEqual([]);
    });
  }

  // An edit that carries new entries and is already in the room is not written again after another
  // device took it back to the base value. Only a pure deletion is written again (see below).
  const takenBack: Array<[string, (device: Device) => void, (other: Device) => void, () => string, string]> = [
    ["a title", (device) => device.rename("Alpha 1"), (other) => other.rename("Alpha"), () => roomNode(currentRoom).title, "Alpha"],
    ["an insertion", (device) => device.write("Alter Text und mehr"), (other) => other.write("Alter Text"), () => roomNode(currentRoom).content, "Alter Text"],
  ];
  let currentRoom: SyncRoom;
  for (const [name, edit, takeBack, read, base] of takenBack) {
    test(`an edit that arrived live and was taken back by another device stays taken back: ${name}`, async () => {
      const { room } = await openRoom();
      currentRoom = room;
      const device = new Device(room);
      device.sendLive(() => edit(device));
      const other = new Device(room, 200);
      other.sendLive(() => takeBack(other));
      expect(read()).toBe(base);
      device.reconnect();
      expect(read()).toBe(base);
      expect(copies(room)).toEqual([]);
    });
  }

  // Known limit (#1099): a deletion that arrived live and was taken back by a write of exactly the base
  // text. Its entries are known to the room, so nothing tells it from a deletion that never arrived.
  // Wanted: the text of the other device. Today: the deletion is written again.
  test("a pure deletion that arrived live and was taken back by another device is written again (known limit)", async () => {
    const { room } = await openRoom();
    const device = new Device(room);
    device.sendLive(() => device.write("Alter"));
    const other = new Device(room, 200);
    other.sendLive(() => other.write("Alter Text"));
    expect(roomNode(room).content).toBe("Alter Text");
    device.reconnect();
    expect(roomNode(room).content).toBe("Alter");
  });

  test("control: without a rewrite the pure text deletion arrives", async () => {
    const { room } = await openRoom();
    const device = new Device(room);
    device.write("Alter");
    device.reconnect();
    expect(roomNode(room).content).toBe("Alter");
  });
});

test("a viewer cannot change the room through reconcile, handshake answer or update", async () => {
  const { room } = await openRoom();
  const device = new Device(room);
  device.rename("Viewer");
  yAddNode(device.doc, "root", "Neu");
  const before = Y.encodeStateAsUpdate(room.yDoc);
  // The ticket still says "write", the database meanwhile says "read".
  const state = { roomKey: room.key, permission: "write" as const, descriptor: { key: room.key, filename: FILE, workspaceId: "ws", documentId: "doc", userId: "viewer" } };
  const local = Y.encodeStateAsUpdate(device.doc);
  for (const frame of [reconcileFrame(device.base, local), syncFrame(1, local), syncFrame(2, local)]) {
    expect(await processSyncClientMessage({ authorize: async () => "read" }, state, room, socket(), frame, MAX_MESSAGE_BYTES)).toBe("ignored");
  }
  expect(Y.encodeStateAsUpdate(room.yDoc)).toEqual(before);
});

describe("large note: one small offline edit, 1000 nodes (#861)", () => {
  async function reconnectLarge(contentBytes: number) {
    const nodes = Array.from({ length: 999 }, (_, i) => `## Knoten ${i} <!-- bloommd:id=n${i} -->\n\n${"x".repeat(contentBytes)}\n`);
    const { room } = await openRoom(note(nodes.join("\n")));
    const device = new Device(room);
    device.rename("Offline", "n0");
    const frame = reconcileFrame(device.base, Y.encodeStateAsUpdate(device.doc));
    const closed: number[] = [];
    const state = { roomKey: room.key, permission: "write" as const, descriptor: { key: room.key, filename: FILE } };
    const result = await processSyncClientMessage({ authorize: async () => "write" }, state, room, socket(closed), frame, MAX_MESSAGE_BYTES);
    return { room, result, closed, markdownBytes: serializeToMarkdown(yDocToDocument(room.yDoc)).length };
  }

  test("about 290 KB of Markdown: the reconcile fits into one message", async () => {
    const { room, result, markdownBytes } = await reconnectLarge(270);
    expect(markdownBytes).toBeGreaterThan(280_000);
    expect(result).toBe("processed");
    expect(roomNode(room, "n0").title).toBe("Offline");
  }, 30_000);

  // Known limit (#1099, diff format, needs a capability exchange): the reconcile carries the whole
  // state twice (base and local). Wanted: the device sends local as a difference to base, and the
  // reconcile fits. Today: the message is over the limit (1 MiB, not raised) and the connection closes.
  test("about 420 KB of Markdown: the reconcile is over the message limit (known limit)", async () => {
    const { room, result, closed, markdownBytes } = await reconnectLarge(400);
    expect(markdownBytes).toBeLessThan(MAX_MESSAGE_BYTES / 2);
    expect(closed).toEqual([1009]); // "Message too large"
    expect(result).not.toBe("processed");
    expect(roomNode(room, "n0").title).toBe("Knoten 0");
  }, 30_000);
});

// PR 3: with the same history (named by the device), missing and new ids are a delete and an add, not another note.
test("another device deletes a node and adds one: the offline edit is merged", async () => {
  const { room } = await openRoom();
  const device = new Device(room);
  const other = new Device(room, 200);
  device.rename("Offline");
  other.sendLive(() => {
    yDeleteNode(other.doc, "beta");
    yAddNode(other.doc, "root", "Delta");
  });
  device.reconnect();
  expect(device.closed).toEqual([]); // without the claim: 4014 "document-conflict"
  expect(roomNode(room).title).toBe("Offline");
  const titles = [...yDocToDocument(room.yDoc).nodes.values()].map((node) => node.title);
  expect(titles).toContain("Delta");
  expect(titles).not.toContain("Beta");
});
