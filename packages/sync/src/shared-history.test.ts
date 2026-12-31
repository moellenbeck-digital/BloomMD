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
import { CAPABILITY_RECONCILE_DIFF, MSG_DEVICE, MSG_LINEAGE, MSG_RECONCILE, MSG_RECONCILE_DIFF, stateFromDifference } from "./offline-merge";
import * as decoding from "lib0/decoding";
import { createRoomManager, type RoomManager } from "./rooms";
import { processSyncClientMessage } from "./server";
import { createSyncTelemetry } from "./observability";
import { MAX_RECONCILE_LOG_BYTES } from "./reconcile-log";
import type { SyncRoom, WebSocketData } from "./types";

// Counterexamples for the shared Yjs history (#861): the test device builds its Y.Doc from the room's
// state and keeps the log of its changes (own and received), as the real client will (#1099).
// PR 3 (server checks the history id the device names): a device that names the room's history is
// not another note when ids differ, and its handshake answer is not repaired.
// PR 1a (#1099, server takes the log): the device sends the log after `local`; the server compares
// against the base plus the longest prefix of the log the room already has.
// Known limits (#1096): a test named "known limit" pins today's result on purpose; its comment says
// the wanted result. What is left needs a change of the protocol that the log does not cover: the
// state as a difference (#1099). The device's own value that is gone from its Y.Doc is solved: the
// log holds it (#1099, part 2).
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
/** The log appendix after `local`: a count, then the updates (varUint8Array each). */
const logAppendix = (entries: Uint8Array[]): Array<number | Uint8Array> => [entries.length, ...entries];
const reconcileFrame = (base: Uint8Array, local: Uint8Array, appendix: Array<number | Uint8Array> = []) =>
  frame(MSG_RECONCILE, "Laptop", base, local, ...appendix);

/**
 * The frame of a device that sends its local state as a difference to `base` (MSG_RECONCILE_DIFF,
 * #1099): base whole, what `base` does not have, the state vector of the local state, the log.
 */
const differenceFrame = (base: Uint8Array, local: Uint8Array, appendix: Array<number | Uint8Array> = []) =>
  frame(MSG_RECONCILE_DIFF, "Laptop", base, Y.diffUpdate(local, Y.encodeStateVectorFromUpdate(base)), Y.encodeStateVectorFromUpdate(local), ...appendix);

/**
 * A client that got the room's history (applyUpdate only). `base` moves only with a server answer.
 * `log` holds every update of its document since `base`, own and received, in order.
 * `sendsLog` false: a client from before the log (it sends nothing after `local`).
 */
class Device {
  doc = new Y.Doc();
  base: Uint8Array;
  log: Uint8Array[] = [];
  closed: number[] = [];
  /** Technical events the server wrote while it handled this device's messages (JSON lines). */
  events: string[] = [];
  private telemetry = createSyncTelemetry({ write: (line) => this.events.push(line) });
  /** The bytes after `local` in the reconcile frame; a test replaces it to send a damaged appendix. */
  appendix = (): Array<number | Uint8Array> => (this.sendsLog ? logAppendix(this.log) : []);
  /** The history id a client keeps from the room state it built its document from; null: a client that sends no claim. */
  claim: string | null;
  constructor(private room: SyncRoom, clientID = 100, claimsHistory = true, private sendsLog = true) {
    this.claim = claimsHistory ? room.lineageId : null;
    this.doc.clientID = clientID;
    this.receive();
    this.base = Y.encodeStateAsUpdate(this.doc);
    this.doc.on("update", (update: Uint8Array) => this.log.push(update));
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
    handleSyncMessage(this.room.yDoc, reconcileFrame(this.base, Y.encodeStateAsUpdate(this.doc), this.appendix()), ws, this.room, this.telemetry);
    if (answerLost) return;
    handleSyncMessage(this.room.yDoc, syncFrame(1, Y.encodeStateAsUpdate(this.doc, serverVector)), ws, this.room);
    if (this.closed.length > 0) return;
    this.receive();
    this.base = Y.encodeStateAsUpdate(this.doc);
    this.log = [];
  }
}

const roomNode = (room: SyncRoom, id = "alpha") => yDocToDocument(room.yDoc).nodes.get(id)!;
const copies = (room: SyncRoom) => listConflictCopies(yDocToDocument(room.yDoc)).map((copy) => copy.title);
const copyContents = (room: SyncRoom) => listConflictCopies(yDocToDocument(room.yDoc)).map((copy) => copy.content);
const allTitles = (room: SyncRoom) => [roomNode(room).title, ...copies(room)];

describe("answer lost: the edit arrived, the device does not know (#861)", () => {
  const paths: Array<[string, (device: Device, title: string) => void]> = [
    ["a live update", (device, title) => device.sendLive(() => device.rename(title))],
    ["a reconcile", (device, title) => { device.rename(title); device.reconnect({ answerLost: true }); }],
  ];
  for (const [name, send] of paths) {
    // The log names the edit that arrived, so the merge starts from "Alpha 1" and the take-back counts.
    test(`after ${name}: taken back offline, the take-back holds`, async () => {
      const { room } = await openRoom();
      const device = new Device(room);
      send(device, "Alpha 1");
      expect(roomNode(room).title).toBe("Alpha 1");
      device.rename("Alpha");
      device.reconnect();
      expect(roomNode(room).title).toBe("Alpha");
      expect(copies(room)).toEqual([]);
    });

    test(`after ${name}: typed further offline, the new value and no conflict copy`, async () => {
      const { room } = await openRoom();
      const device = new Device(room);
      send(device, "Alpha 1");
      device.rename("Alpha 12");
      device.reconnect();
      expect(roomNode(room).title).toBe("Alpha 12");
      expect(copies(room)).toEqual([]);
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

  // The own value is gone from the device's Y.Doc (the other value wins in Yjs), but its log entry holds
  // it and the room lacks it (#1099). Rule A as for the higher id: the device's value stays in the node,
  // the room's value becomes the copy. The result does not depend on the random client id.
  test("own client id lower: both values survive, as with the higher id (node and conflict copy)", async () => {
    const { room, own } = await concurrent(100);
    expect(own.title()).toBe("Fremd");
    own.reconnect();
    expect(roomNode(room).title).toBe("Eigen");
    expect(copies(room)).toHaveLength(1);
    expect(copies(room)[0]).toContain("Fremd");
    expect(own.closed).toEqual([]);
  });

  test("own client id lower: the same reconcile delivered again changes nothing", async () => {
    const { room, own } = await concurrent(100);
    own.reconnect({ answerLost: true });
    expect(roomNode(room).title).toBe("Eigen");
    const after = Y.encodeStateAsUpdate(room.yDoc);
    own.reconnect({ answerLost: true });
    expect(Y.encodeStateAsUpdate(room.yDoc)).toEqual(after);
    expect(copies(room)).toHaveLength(1);
  });

  test("own client id lower: after the answer, a later reconnect with an empty log adds no copy", async () => {
    const { room, own } = await concurrent(100);
    own.reconnect();
    own.reconnect();
    expect(roomNode(room).title).toBe("Eigen");
    expect(copies(room)).toHaveLength(1);
  });

  test("own client id lower: the room's value changed again before the reconcile, both its newest value and the own one survive", async () => {
    const { room, own } = await concurrent(100);
    const third = new Device(room, 250);
    third.sendLive(() => third.rename("Dritt"));
    own.reconnect();
    expect(roomNode(room).title).toBe("Eigen");
    expect(copies(room)).toHaveLength(1);
    expect(copies(room)[0]).toContain("Dritt");
  });

  test("own client id lower, a field of the same node typed after the drop: the node keeps the own title, the content edit", async () => {
    const { room } = await openRoom();
    const own = new Device(room, 100);
    const other = new Device(room, 200);
    own.rename("Eigen");
    other.sendLive(() => other.rename("Fremd"));
    own.receive();
    own.write("Alter Text, ergänzt");
    own.reconnect();
    expect(roomNode(room).title).toBe("Eigen");
    expect(roomNode(room).content).toBe("Alter Text, ergänzt");
    expect(copies(room)).toHaveLength(1);
    expect(copies(room)[0]).toContain("Fremd");
  });

  test("own client id lower: a lost value on one node does not touch another node the room changed", async () => {
    const { room } = await openRoom();
    const own = new Device(room, 100);
    const other = new Device(room, 200);
    own.rename("Eigen");
    other.sendLive(() => { other.rename("Fremd"); other.rename("Beta neu", "beta"); });
    own.receive();
    own.reconnect();
    expect(roomNode(room).title).toBe("Eigen");
    expect(roomNode(room, "beta").title).toBe("Beta neu");
    expect(copies(room)).toHaveLength(1);
  });

  test("an entry the room has makes no copy: the device's value arrived, the other one came later", async () => {
    const { room } = await openRoom();
    const own = new Device(room, 100);
    const other = new Device(room, 200);
    own.sendLive(() => own.rename("Eigen")); // arrived, the answer was lost
    other.sendLive(() => other.rename("Fremd")); // concurrent: the room settles it as live editing does
    own.receive();
    const settled = roomNode(room).title;
    own.reconnect();
    expect(roomNode(room).title).toBe(settled);
    expect(copies(room)).toEqual([]);
  });

  test("a received value the device then took back: no copy of the first own value", async () => {
    const { room } = await openRoom();
    const own = new Device(room, 100);
    const other = new Device(room, 200);
    own.rename("Eigen");
    other.sendLive(() => other.rename("Fremd"));
    own.receive();
    own.rename("Eigen"); // typed on top of the received value, the same words again
    own.reconnect();
    expect(roomNode(room).title).toBe("Eigen");
    expect(copies(room).filter((title) => title.includes("Eigen"))).toEqual([]);
  });

  // An own edit that builds on a received value needs that value in the own edits. Only the entries
  // that close the gap come in: the value another client wrote on another node does not bring back
  // the received value of the first node.
  test("own client id lower: an edit typed on top of a received value of a third client does not bring back the lost one", async () => {
    const { room } = await openRoom();
    const own = new Device(room, 100);
    const other = new Device(room, 200);
    const third = new Device(room, 250);
    own.rename("Eigen");
    other.sendLive(() => other.rename("Fremd"));
    own.receive();
    third.sendLive(() => third.rename("Beta neu", "beta"));
    own.receive();
    own.rename("Beta neu, ergänzt", "beta");
    own.reconnect();
    expect(roomNode(room).title).toBe("Eigen");
    expect(roomNode(room, "beta").title).toBe("Beta neu, ergänzt");
    // The copy of beta is today's: the first entry the room lacks, so "Beta neu" is not in the agreed state.
    expect(copies(room).filter((title) => title.includes("Fremd"))).toHaveLength(1);
    expect(copies(room).filter((title) => title.includes("Beta neu"))).toHaveLength(1);
    expect(copies(room)).toHaveLength(2);
  });

  // Known limit (#1099): a client's entries build on each other, so an own edit on top of its later value
  // needs all its earlier entries, and with them the received value that wins over the own one. The
  // own edits then show the received value, too. Wanted: the lost "Eigen" as a copy. Today: as before the log.
  test("own client id lower: an edit typed on top of a later value of the same other client keeps the old result (known limit)", async () => {
    const { room } = await openRoom();
    const own = new Device(room, 100);
    const other = new Device(room, 200);
    own.rename("Eigen");
    other.sendLive(() => other.rename("Fremd"));
    own.receive();
    other.sendLive(() => other.rename("Beta neu", "beta"));
    own.receive();
    own.rename("Beta neu, ergänzt", "beta");
    own.reconnect();
    expect(roomNode(room).title).toBe("Fremd");
    expect(roomNode(room, "beta").title).toBe("Beta neu, ergänzt");
    expect(copies(room).filter((title) => title.includes("Eigen") || title.includes("Fremd"))).toEqual([]);
  });

  /** The lost-value case of above plus a change to how the device reports it; `old` is today's result. */
  async function lostWith(configure: (device: Device, room: SyncRoom) => void) {
    const { room } = await openRoom();
    const own = new Device(room, 100);
    configure(own, room);
    const other = new Device(room, 200);
    own.rename("Eigen");
    other.sendLive(() => other.rename("Fremd"));
    own.receive();
    own.reconnect();
    return { room, own };
  }
  const today = (room: SyncRoom) => {
    expect(roomNode(room).title).toBe("Fremd");
    expect(copies(room)).toEqual([]);
  };

  test("a lost value: a device without a log gets today's result", async () => {
    const { room } = await openRoom();
    const own = new Device(room, 100, true, false);
    const other = new Device(room, 200);
    own.rename("Eigen");
    other.sendLive(() => other.rename("Fremd"));
    own.receive();
    own.reconnect();
    today(room);
  });

  test("a lost value: a device without a claim gets today's result", async () => {
    const { room } = await lostWith((device) => { device.claim = null; });
    today(room);
  });

  test("a lost value: a device that names another history gets today's result", async () => {
    const { room } = await lostWith((device) => { device.claim = "another-history"; });
    today(room);
  });

  const damagedLog: Array<[string, () => Array<number | Uint8Array>]> = [
    ["a count above the entries that follow", () => [5, new Uint8Array([0, 0])]],
    ["an entry that is no update", () => [1, new Uint8Array([255, 255, 255, 255])]],
  ];
  for (const [name, appendix] of damagedLog) {
    test(`a lost value: a damaged appendix (${name}) gives today's result, the reconcile still arrives`, async () => {
      const { room, own } = await lostWith((device) => { device.appendix = appendix; });
      today(room);
      expect(own.closed).toEqual([]);
    });
  }

  test("a lost value: a log over the cap gives today's result", async () => {
    const { room } = await openRoom();
    const own = new Device(room, 100);
    const other = new Device(room, 200);
    own.rename("Eigen");
    other.sendLive(() => other.rename("Fremd"));
    own.receive();
    own.write("x".repeat(MAX_RECONCILE_LOG_BYTES), "beta");
    own.reconnect();
    today(room);
    expect(own.closed).toEqual([]);
  });

  test("a lost value: a log with structures the device does not hold gives today's result", async () => {
    const { room } = await openRoom();
    const own = new Device(room, 100);
    const other = new Device(room, 200);
    const stranger = new Y.Doc();
    stranger.clientID = 777;
    Y.applyUpdate(stranger, Y.encodeStateAsUpdate(room.yDoc));
    const before = Y.encodeStateVector(stranger);
    yRenameNode(stranger, "beta", "Fake");
    own.rename("Eigen");
    other.sendLive(() => other.rename("Fremd"));
    own.receive();
    own.log.unshift(Y.encodeStateAsUpdate(stranger, before));
    own.reconnect();
    today(room);
    expect(allTitles(room).join("\n")).not.toContain("Fake");
  });

  // The log holds the other value the device received, and the room has it: the merge starts from it.
  test("typed on top of the other value after the drop: the new value and no conflict copy", async () => {
    const { room } = await openRoom();
    const own = new Device(room);
    const other = new Device(room, 200);
    other.sendLive(() => other.rename("Fremd"));
    own.receive();
    own.rename("Fremd, ergänzt");
    own.reconnect();
    expect(roomNode(room).title).toBe("Fremd, ergänzt");
    expect(copies(room)).toEqual([]);
  });
});

describe("the device's own value that lost to another value: deletion, partial loss, restore (#1099, #861)", () => {
  /** The device (client id 100) typed "Eigen" offline; the room has "Fremd" instead; the device received it. */
  async function lostTitle() {
    const { manager, room } = await openRoom();
    const own = new Device(room, 100);
    const other = new Device(room, 200);
    own.rename("Eigen");
    other.sendLive(() => other.rename("Fremd"));
    own.receive();
    expect(own.title()).toBe("Fremd");
    return { manager, room, own, other };
  }
  const nodeIds = (room: SyncRoom) => [...yDocToDocument(room.yDoc).nodes.keys()];
  /** Every title in the room: all nodes (conflict copies are nodes, too). */
  const everyTitle = (room: SyncRoom) => [...yDocToDocument(room.yDoc).nodes.values()].map((node) => node.title);

  test("lost value, then another device deletes the node: the node stays deleted, nothing is revived", async () => {
    const { room, own, other } = await lostTitle();
    other.sendLive(() => yDeleteNode(other.doc, "alpha"));
    own.receive();
    own.reconnect();
    expect(nodeIds(room)).not.toContain("alpha");
    expect(nodeIds(room)).toContain("beta");
    expect(everyTitle(room).join("\n")).not.toContain("Eigen");
    expect(own.closed).toEqual([]);
  });

  test("lost value, then the device deletes the node itself: the node stays deleted, nothing is revived", async () => {
    const { room, own } = await lostTitle();
    yDeleteNode(own.doc, "alpha");
    own.reconnect();
    expect(nodeIds(room)).not.toContain("alpha");
    expect(nodeIds(room)).toContain("beta");
    expect(everyTitle(room).join("\n")).not.toContain("Eigen");
    expect(own.closed).toEqual([]);
  });

  test("lost value, the node deleted, the same reconcile delivered again changes nothing", async () => {
    const { room, own, other } = await lostTitle();
    other.sendLive(() => yDeleteNode(other.doc, "alpha"));
    own.receive();
    own.reconnect({ answerLost: true });
    const after = Y.encodeStateAsUpdate(room.yDoc);
    own.reconnect({ answerLost: true });
    expect(Y.encodeStateAsUpdate(room.yDoc)).toEqual(after);
    expect(nodeIds(room)).not.toContain("alpha");
  });

  test("partial loss, two fields of one node: only the lost title is saved, the content stays, one copy", async () => {
    const { room } = await openRoom();
    const own = new Device(room, 100);
    const other = new Device(room, 200);
    own.rename("Eigen");
    own.write("Alter Text, ergänzt");
    other.sendLive(() => other.rename("Fremd"));
    own.receive();
    own.reconnect();
    expect(roomNode(room).title).toBe("Eigen");
    expect(roomNode(room).content).toBe("Alter Text, ergänzt");
    expect(copies(room)).toHaveLength(1);
    expect(copies(room)[0]).toContain("Fremd");
    expect(copyContents(room).filter((content) => content.includes("ergänzt"))).toEqual([]);
  });

  test("partial loss, two nodes: only the lost node is saved, the other keeps the own value, no copy of it", async () => {
    const { room } = await openRoom();
    const own = new Device(room, 100);
    const other = new Device(room, 200);
    own.rename("Eigen");
    own.rename("Beta eigen", "beta");
    other.sendLive(() => other.rename("Fremd"));
    own.receive();
    own.reconnect();
    expect(roomNode(room).title).toBe("Eigen");
    expect(roomNode(room, "beta").title).toBe("Beta eigen");
    expect(copies(room)).toHaveLength(1);
    expect(copies(room)[0]).toContain("Fremd");
    expect(everyTitle(room).filter((title) => title.includes("Beta"))).toEqual(["Beta eigen"]);
  });

  test("partial loss: the same reconcile delivered again adds no second copy", async () => {
    const { room } = await openRoom();
    const own = new Device(room, 100);
    const other = new Device(room, 200);
    own.rename("Eigen");
    own.rename("Beta eigen", "beta");
    other.sendLive(() => other.rename("Fremd"));
    own.receive();
    own.reconnect({ answerLost: true });
    const after = Y.encodeStateAsUpdate(room.yDoc);
    own.reconnect({ answerLost: true });
    expect(Y.encodeStateAsUpdate(room.yDoc)).toEqual(after);
    expect(copies(room)).toHaveLength(1);
  });

  /** Restore from the version history: the open room's document is replaced as a whole. */
  async function restore(manager: RoomManager, room: SyncRoom, change: (nodes: ReturnType<typeof yDocToDocument>["nodes"]) => void) {
    const next = yDocToDocument(room.yDoc);
    change(next.nodes);
    expect((await manager.replaceRoomDocument(FILE, next)).replaced).toBe(true);
  }

  // Known limit (#1099): a pure deletion that arrived live, then a restore from the version history puts
  // back exactly the base text (as a full write; the Y.Text is replaced). The deletion's entries are known
  // to the room, so nothing tells it from a deletion that never arrived. Wanted: the restored text
  // "Alter Text" holds, as it does after the take-back by an input (see #1100). Today: the deletion is
  // written again, the restored text is gone (the restore is undone without a trace).
  test("a pure deletion that arrived live, taken back by a restore from the version history, is written again (known limit)", async () => {
    const { manager, room } = await openRoom();
    const device = new Device(room);
    device.sendLive(() => device.write("Alter"));
    expect(roomNode(room).content).toBe("Alter");
    await restore(manager, room, (nodes) => { nodes.get("alpha")!.content = "Alter Text"; });
    expect(roomNode(room).content).toBe("Alter Text");
    device.reconnect();
    expect(roomNode(room).content).toBe("Alter");
    expect(copies(room)).toEqual([]);
  });

  test("a title that arrived live, taken back by a restore from the version history: the take-back holds, the input stays as a copy", async () => {
    const { manager, room } = await openRoom();
    const device = new Device(room);
    device.sendLive(() => device.rename("Alpha 1"));
    await restore(manager, room, (nodes) => { nodes.get("alpha")!.title = "Alpha"; });
    expect(roomNode(room).title).toBe("Alpha");
    device.reconnect();
    expect(roomNode(room).title).toBe("Alpha");
    // Yjs cannot tell it from an input that reached the room after the restore (#1568): a copy.
    expect(copies(room)).toEqual(["Alpha 1"]);
  });

  // An input that already arrived in one node, and a pure deletion in a node the room replaced by a
  // restore: the restored text stays, the text without the deleted part is kept as a copy (#1567).
  test("an input that arrived in one node and a pure deletion in a node the room replaced: the deletion stays visible as a copy", async () => {
    const { manager, room } = await openRoom();
    const device = new Device(room);
    device.sendLive(() => device.write("Neu", "beta"));
    device.write("Alter");
    await restore(manager, room, (nodes) => { nodes.get("alpha")!.title = "Alpha 2"; });
    device.reconnect();
    expect(roomNode(room, "beta").content).toBe("Neu");
    expect(roomNode(room).content).toBe("Alter Text");
    expect(listConflictCopies(yDocToDocument(room.yDoc))).toMatchObject([{ originalId: "alpha", content: "Alter" }]);
  });

  // Found with the test above (#1099): the loss does not need the other input. A pure deletion in a node
  // whose entry the room replaced by a restore (here: the restore changes its title) does not arrive
  // either; the room keeps the text the device deleted. Wanted: "Alter", as the guard's rewrite of an
  // entry arrives (#1096, "a pure offline text deletion arrives"). Today: the deletion is lost.
  test("a pure deletion in a node whose title the room changed by a restore stays visible as a copy (#1567)", async () => {
    const { manager, room } = await openRoom();
    const device = new Device(room);
    device.write("Alter");
    await restore(manager, room, (nodes) => { nodes.get("alpha")!.title = "Alpha 2"; });
    device.reconnect();
    expect(roomNode(room).title).toBe("Alpha 2");
    expect(roomNode(room).content).toBe("Alter Text");
    expect(listConflictCopies(yDocToDocument(room.yDoc))).toMatchObject([{ originalId: "alpha", content: "Alter" }]);
  });

  // Control: the restore replaces another node; the deletion arrives next to the input that arrived.
  test("control: an input that arrived and a pure deletion, the room replaced another node: the deletion arrives", async () => {
    const { manager, room } = await openRoom();
    const device = new Device(room);
    device.sendLive(() => device.write("Neu", "beta"));
    device.write("Alter");
    await restore(manager, room, (nodes) => { nodes.get("beta")!.title = "Beta 2"; });
    device.reconnect();
    expect(roomNode(room, "beta").content).toBe("Neu");
    expect(roomNode(room).content).toBe("Alter");
  });
});

describe("the device's change log (#1099)", () => {
  /** Arrived live: "Alpha 1". Offline: "Alpha 12". With the log the title is the new value and there is no copy. */
  async function typedFurther(configure: (device: Device, room: SyncRoom) => void = () => undefined) {
    const { room } = await openRoom();
    const device = new Device(room);
    configure(device, room);
    device.sendLive(() => device.rename("Alpha 1"));
    device.rename("Alpha 12");
    device.reconnect();
    return { room, device };
  }
  const withoutLog = (room: SyncRoom) => {
    expect(roomNode(room).title).toBe("Alpha 12");
    expect(copies(room)).toHaveLength(1);
    expect(copies(room)[0]).toContain("Alpha 1");
  };

  test("an entry the room does not have keeps its edit: the other value is a conflict copy, nothing is lost", async () => {
    const { room } = await openRoom();
    const device = new Device(room);
    const other = new Device(room, 200);
    device.rename("Offline"); // never reached the room
    other.sendLive(() => other.rename("Fremd"));
    device.reconnect();
    expect(roomNode(room).title).toBe("Offline");
    expect(copies(room)).toHaveLength(1);
    expect(copies(room)[0]).toContain("Fremd");
  });

  test("an offline edit the room lacks is not hidden by a change received after it", async () => {
    const { room } = await openRoom();
    const device = new Device(room, 300); // its own value wins in Yjs
    const other = new Device(room, 200);
    device.rename("Offline"); // first entry: the room lacks it
    other.sendLive(() => other.rename("Fremd"));
    device.receive(); // second entry: the room has it
    expect(device.title()).toBe("Offline");
    device.reconnect();
    expect(roomNode(room).title).toBe("Offline");
    expect(copies(room)).toHaveLength(1);
    expect(copies(room)[0]).toContain("Fremd");
  });

  test("a log with structures the room does not know is ignored", async () => {
    const { room } = await openRoom();
    const device = new Device(room);
    const stranger = new Y.Doc();
    stranger.clientID = 777;
    Y.applyUpdate(stranger, Y.encodeStateAsUpdate(room.yDoc));
    const before = Y.encodeStateVector(stranger);
    yRenameNode(stranger, "alpha", "Fake");
    device.sendLive(() => device.rename("Alpha 1"));
    device.log.unshift(Y.encodeStateAsUpdate(stranger, before));
    device.rename("Alpha 12");
    device.reconnect();
    withoutLog(room);
    expect(allTitles(room).join("\n")).not.toContain("Fake");
  });

  const damaged: Array<[string, () => Array<number | Uint8Array>]> = [
    ["a count above the entries that follow", () => [5, new Uint8Array([0, 0])]],
    ["a count no message could hold", () => [1_000_000_000, new Uint8Array([0, 0])]],
    ["an entry that is no update", () => [1, new Uint8Array([255, 255, 255, 255])]],
  ];
  for (const [name, appendix] of damaged) {
    test(`a damaged appendix (${name}) counts as no log, the reconcile still arrives`, async () => {
      const { room, device } = await typedFurther((device) => { device.appendix = appendix; });
      withoutLog(room);
      expect(device.closed).toEqual([]);
      expect(device.events.some((line) => line.includes('"offline.log"') && line.includes('"dropped"'))).toBe(true);
    });
  }

  test("a log over the cap is ignored as a whole, the reconcile still arrives", async () => {
    const { room } = await openRoom();
    const device = new Device(room);
    device.sendLive(() => device.rename("Alpha 1"));
    device.rename("Alpha 12");
    device.write("x".repeat(MAX_RECONCILE_LOG_BYTES)); // one valid entry that alone fills the cap
    device.reconnect();
    withoutLog(room);
    expect(roomNode(room).content).toHaveLength(MAX_RECONCILE_LOG_BYTES);
    expect(device.closed).toEqual([]);
    expect(device.events.some((line) => line.includes('"offline.log"') && line.includes('"dropped"'))).toBe(true);
  });

  test("the log of a device that names another history is ignored", async () => {
    const { room, device } = await typedFurther((device) => { device.claim = "another-history"; });
    withoutLog(room);
    expect(device.events.some((line) => line.includes('"offline.log"'))).toBe(false);
  });

  test("a device without a claim sends its log for nothing: the old result", async () => {
    const { room } = await typedFurther((device) => { device.claim = null; });
    withoutLog(room);
  });

  test("an old device that sends no appendix gets the old result", async () => {
    const { room } = await openRoom();
    const device = new Device(room, 100, true, false);
    device.sendLive(() => device.rename("Alpha 1"));
    device.rename("Alpha 12");
    device.reconnect();
    withoutLog(room);
  });

  test("an empty log changes nothing", async () => {
    const { room } = await openRoom();
    const device = new Device(room);
    device.rename("Offline");
    device.appendix = () => logAppendix([]);
    device.reconnect();
    expect(roomNode(room).title).toBe("Offline");
    expect(copies(room)).toEqual([]);
  });

  const deliveries: Array<[string, (device: Device) => void, string]> = [
    ["taken back", (device) => device.rename("Alpha"), "Alpha"],
    ["typed further", (device) => device.rename("Alpha 12"), "Alpha 12"],
  ];
  for (const [name, edit, title] of deliveries) {
    test(`the same reconcile delivered again changes nothing: ${name}`, async () => {
      const { room } = await openRoom();
      const device = new Device(room);
      device.sendLive(() => device.rename("Alpha 1"));
      edit(device);
      device.reconnect({ answerLost: true });
      expect(roomNode(room).title).toBe(title);
      const after = Y.encodeStateAsUpdate(room.yDoc);
      device.reconnect({ answerLost: true });
      expect(Y.encodeStateAsUpdate(room.yDoc)).toEqual(after);
      expect(copies(room)).toEqual([]);
    });
  }

  // A pure deletion (a backspace) has no structures. It is no proof that the room lacks an edit: a
  // later entry with structures that the room has builds on it.
  describe("a deletion without structures, then typing; both are in the room", () => {
    test("own backspace, then typing, both arrived live: no copy, the newest text", async () => {
      const { room } = await openRoom();
      const device = new Device(room);
      device.sendLive(() => device.write("Alter"));
      device.sendLive(() => device.write("Alter!"));
      expect(roomNode(room).content).toBe("Alter!");
      device.reconnect();
      expect(roomNode(room).content).toBe("Alter!");
      expect(copies(room)).toEqual([]);
    });

    test("the same, with an own edit of another node offline: no copy of the text", async () => {
      const { room } = await openRoom();
      const device = new Device(room);
      device.sendLive(() => device.write("Alter"));
      device.sendLive(() => device.write("Alter!"));
      device.rename("Beta neu", "beta");
      device.reconnect();
      expect(roomNode(room).content).toBe("Alter!");
      expect(roomNode(room, "beta").title).toBe("Beta neu");
      expect(copies(room)).toEqual([]);
    });

    test("another device's deletion, then its typing; the device saw both: no copy", async () => {
      const { room } = await openRoom();
      const device = new Device(room);
      const other = new Device(room, 200);
      // The device sees each live update of the other one as its own entry in its log.
      other.doc.on("update", (update: Uint8Array) => Y.applyUpdate(device.doc, update));
      other.sendLive(() => other.write("Alter"));
      other.sendLive(() => other.write("Alter!"));
      expect(device.log).toHaveLength(2);
      expect(yDocToDocument(device.doc).nodes.get("alpha")!.content).toBe("Alter!");
      device.reconnect();
      expect(roomNode(room).content).toBe("Alter!");
      expect(copies(room)).toEqual([]);
    });

    test("another device's deletion and typing, an own edit of another node offline: no copy of the text", async () => {
      const { room } = await openRoom();
      const device = new Device(room);
      const other = new Device(room, 200);
      other.doc.on("update", (update: Uint8Array) => Y.applyUpdate(device.doc, update));
      other.sendLive(() => other.write("Alter"));
      other.sendLive(() => other.write("Alter!"));
      device.rename("Beta neu", "beta");
      device.reconnect();
      expect(roomNode(room).content).toBe("Alter!");
      expect(copies(room)).toEqual([]);
    });

    // The deletion arrived, the typing after it did not (its answer was lost): the log holds the
    // deletion, the typing is lacking. The own edits must not show the text that was deleted.
    test("own backspace arrived live, the typing after it was lost: the node has the typing, no revived text (R2)", async () => {
      const { room } = await openRoom();
      const device = new Device(room);
      device.sendLive(() => device.rename("Beta 1", "beta")); // an entry before the deletion
      device.sendLive(() => device.write("Alter"));
      device.write("Alter!"); // never reached the room
      device.reconnect();
      expect(roomNode(room).content).toBe("Alter!");
      expect(copyContents(room)).toEqual(["Alter"]);
    });

    test("the deletion is the first entry of the log, the typing was lost: no revived text (R4)", async () => {
      const { room } = await openRoom();
      const device = new Device(room);
      device.sendLive(() => device.write("Alter Tex"));
      device.write("Alter Tex!");
      device.reconnect();
      expect(roomNode(room).content).toBe("Alter Tex!");
      expect(copyContents(room)).toEqual(["Alter Tex"]);
    });

    for (const clientID of [100, 300]) {
      test(`another device's deletion seen, an own typing lost (client id ${clientID}): no revived text (R5)`, async () => {
        const { room } = await openRoom();
        const device = new Device(room, clientID);
        const other = new Device(room, 200);
        other.sendLive(() => other.write("Alte"));
        device.receive();
        device.write("Alte?"); // never reached the room
        device.reconnect();
        expect(roomNode(room).content).toBe("Alte?");
        expect(copyContents(room)).toEqual(["Alte"]);
      });
    }

    test("the answer was lost after the deletion and the typing arrived: the same", async () => {
      const { room } = await openRoom();
      const device = new Device(room);
      device.write("Alter");
      device.write("Alter!");
      device.reconnect({ answerLost: true });
      expect(roomNode(room).content).toBe("Alter!");
      device.reconnect({ answerLost: true });
      expect(roomNode(room).content).toBe("Alter!");
      expect(copies(room)).toEqual([]);
    });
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

    // After the rewrite another device changed the same text: the room keeps it, the device's text is
    // kept as one copy, also when the same message is delivered twice (#1567).
    test(`${name}: a pure offline text deletion on a text the room changed meanwhile, at most one copy (#1567)`, async () => {
      const { manager, room } = await openRoom();
      const device = new Device(room);
      device.write("Alter");
      await rewrite(manager, room);
      const other = new Device(room, 200);
      other.sendLive(() => other.write("Alter Text, ergänzt"));
      device.reconnect({ answerLost: true });
      device.reconnect();
      expect(roomNode(room).content).toBe("Alter Text, ergänzt");
      // Known limit: the guard's rewrite does not lead back to the device's entry, so no copy there.
      expect(listConflictCopies(yDocToDocument(room.yDoc)).map((copy) => copy.content)).toEqual(name === "full write" ? ["Alter"] : []);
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

describe("large note: one small offline edit, 1000 nodes (#861, #1099)", () => {
  /** A room with 999 nodes of `contentBytes` characters each; the device renames the first node offline. */
  async function largeNote(contentBytes: number) {
    const nodes = Array.from({ length: 999 }, (_, i) => `## Knoten ${i} <!-- bloommd:id=n${i} -->\n\n${"x".repeat(contentBytes)}\n`);
    const { room } = await openRoom(note(nodes.join("\n")));
    const device = new Device(room);
    device.rename("Offline", "n0");
    const markdownBytes = serializeToMarkdown(yDocToDocument(room.yDoc)).length;
    return { room, device, markdownBytes, local: Y.encodeStateAsUpdate(device.doc) };
  }
  async function send(room: SyncRoom, message: Uint8Array) {
    const closed: number[] = [];
    const state = { roomKey: room.key, permission: "write" as const, descriptor: { key: room.key, filename: FILE } };
    const result = await processSyncClientMessage({ authorize: async () => "write" }, state, room, socket(closed), message, MAX_MESSAGE_BYTES);
    return { result, closed };
  }
  async function reconnectLarge(contentBytes: number) {
    const { room, device, markdownBytes, local } = await largeNote(contentBytes);
    const { result, closed } = await send(room, reconcileFrame(device.base, local));
    return { room, result, closed, markdownBytes };
  }

  test("about 290 KB of Markdown: the whole reconcile fits into one message", async () => {
    const { room, result, markdownBytes } = await reconnectLarge(270);
    expect(markdownBytes).toBeGreaterThan(280_000);
    expect(result).toBe("processed");
    expect(roomNode(room, "n0").title).toBe("Offline");
  }, 30_000);

  // The whole frame (base and local, each whole) is over the limit from about 420 KB of Markdown;
  // without the capability the connection closes, as before the difference format.
  test("about 420 KB of Markdown, whole frame (a server without the capability is not asked): over the limit, as before", async () => {
    const { room, result, closed, markdownBytes } = await reconnectLarge(400);
    expect(markdownBytes).toBeLessThan(MAX_MESSAGE_BYTES / 2);
    expect(closed).toEqual([1009]); // "Message too large"
    expect(result).not.toBe("processed");
    expect(roomNode(room, "n0").title).toBe("Knoten 0");
  }, 30_000);

  test("about 420 KB of Markdown: the reconcile fits into one message", async () => {
    const { room, device, markdownBytes, local } = await largeNote(400);
    const message = differenceFrame(device.base, local);
    expect(markdownBytes).toBeGreaterThan(400_000);
    expect(message.length).toBeLessThan(MAX_MESSAGE_BYTES);
    const { result, closed } = await send(room, message);
    expect(closed).toEqual([]);
    expect(result).toBe("processed");
    expect(roomNode(room, "n0").title).toBe("Offline");
    expect(copies(room)).toEqual([]);
  }, 30_000);

  test("about 700 KB of Markdown, 1000 nodes: the reconcile fits into one message", async () => {
    const { room, device, markdownBytes, local } = await largeNote(700);
    const message = differenceFrame(device.base, local);
    expect(markdownBytes).toBeGreaterThan(700_000);
    expect(message.length).toBeLessThan(MAX_MESSAGE_BYTES);
    const { result, closed } = await send(room, message);
    expect(closed).toEqual([]);
    expect(result).toBe("processed");
    expect(roomNode(room, "n0").title).toBe("Offline");
    expect(yDocToDocument(room.yDoc).nodes.size).toBe(1000);
  }, 30_000);

  test("the difference gives the same room as the whole frame, with a conflict (rule A) and a log", async () => {
    const edit = (device: Device, other: Device) => {
      device.rename("Offline", "n0");
      other.sendLive(() => other.rename("Fremd", "n0"));
    };
    const outcome = async (asDifference: boolean) => {
      const nodes = Array.from({ length: 50 }, (_, i) => `## Knoten ${i} <!-- bloommd:id=n${i} -->\n\ntext ${i}\n`);
      const { room } = await openRoom(note(nodes.join("\n")));
      const device = new Device(room);
      const other = new Device(room, 200);
      edit(device, other);
      const local = Y.encodeStateAsUpdate(device.doc);
      const message = (asDifference ? differenceFrame : reconcileFrame)(device.base, local, logAppendix(device.log));
      const closed: number[] = [];
      const ws = socket(closed);
      handleSyncMessage(room.yDoc, frame(MSG_LINEAGE, room.lineageId), ws, room);
      handleSyncMessage(room.yDoc, message, ws, room);
      return { title: roomNode(room, "n0").title, copies: copies(room), closed };
    };
    const whole = await outcome(false);
    const difference = await outcome(true);
    expect(difference).toEqual(whole);
    expect(whole.copies).toHaveLength(1);
  });

  // Yjs splits structures when it takes a difference in (order of 10 to 20 bytes per change), and deleted ranges
  // come with it. A reconstructed state may therefore be bigger than base plus difference by far more
  // than a fixed slack; a bound of that kind rejected honest sessions with ~100 scattered edits.
  describe("many scattered edits in a large note: the difference is as good as the whole frame", () => {
    /** 999 nodes of 400 characters (about 430 KB); the device edits `edits` of them and deletes one node. */
    async function scattered(edits: number) {
      const nodes = Array.from({ length: 999 }, (_, i) => `## Knoten ${i} <!-- bloommd:id=n${i} -->\n\n${"x".repeat(400)}\n`);
      const { room } = await openRoom(note(nodes.join("\n")));
      const device = new Device(room);
      const contents = device.doc.getMap<Y.Text>("nodeContents");
      for (let k = 0; k < edits; k++) {
        const text = contents.get(`n${(k * 6) % 997}`)!;
        const at = 10 + ((k * 13) % 300);
        if (k % 2) text.delete(at, 2);
        else text.insert(at, `ä${k}`);
      }
      yDeleteNode(device.doc, "n998");
      return { room, device, local: Y.encodeStateAsUpdate(device.doc) };
    }

    for (const edits of [5, 50, 100, 150, 300]) {
      test(`${edits} scattered edits and a deleted node: the state from the difference is the local state`, async () => {
        const { device, local } = await scattered(edits);
        const difference = Y.diffUpdate(local, Y.encodeStateVectorFromUpdate(device.base));
        const state = stateFromDifference(device.base, difference, Y.encodeStateVector(device.doc));
        const rebuilt = new Y.Doc();
        Y.applyUpdate(rebuilt, state);
        expect(Y.encodeStateVector(rebuilt)).toEqual(Y.encodeStateVector(device.doc));
        expect(yDocToDocument(rebuilt)).toEqual(yDocToDocument(device.doc));
        expect(device.base.length + difference.length).toBeGreaterThan(400_000);
      }, 30_000);
    }

    test("the room is the same after the difference and after the whole frame, with a node deleted and a conflict", async () => {
      const outcome = async (asDifference: boolean) => {
        const { room, device } = await scattered(150);
        const other = new Device(room, 200);
        other.sendLive(() => other.rename("Fremd", "n0"));
        device.rename("Offline", "n0");
        const local = Y.encodeStateAsUpdate(device.doc);
        const message = (asDifference ? differenceFrame : reconcileFrame)(device.base, local, logAppendix(device.log));
        const closed: number[] = [];
        const ws = socket(closed);
        handleSyncMessage(room.yDoc, frame(MSG_LINEAGE, room.lineageId), ws, room);
        handleSyncMessage(room.yDoc, message, ws, room);
        const document = yDocToDocument(room.yDoc);
        return { title: roomNode(room, "n0").title, copies: copies(room), closed, nodes: document.nodes.size, content: document.nodes.get("n6")!.content, gone: document.nodes.has("n998") };
      };
      const whole = await outcome(false);
      const difference = await outcome(true);
      expect(difference).toEqual(whole);
      expect(whole.gone).toBe(false);
      expect(whole.copies).toHaveLength(1);
    }, 60_000);
  });

  test("the same message again changes nothing", async () => {
    const { room, device, local } = await largeNote(100);
    const message = differenceFrame(device.base, local);
    await send(room, message);
    const afterFirst = Y.encodeStateAsUpdate(room.yDoc);
    await send(room, message);
    await send(room, message);
    expect(Y.encodeStateAsUpdate(room.yDoc)).toEqual(afterFirst);
    expect(roomNode(room, "n0").title).toBe("Offline");
    expect(copies(room)).toEqual([]);
  }, 30_000);

  describe("a difference that does not fit: no loss, the ordinary sync follows", () => {
    const attempt = async (build: (device: Device, local: Uint8Array) => Uint8Array) => {
      const { room } = await openRoom();
      const device = new Device(room);
      device.rename("Offline");
      const local = Y.encodeStateAsUpdate(device.doc);
      const closed: number[] = [];
      const ws = socket(closed);
      const before = Y.encodeStateAsUpdate(room.yDoc);
      handleSyncMessage(room.yDoc, build(device, local), ws, room);
      expect(Y.encodeStateAsUpdate(room.yDoc)).toEqual(before); // nothing taken from the broken message
      // The ordinary sync that follows brings the edit in; it is not guarded away (the connection did reconcile).
      handleSyncMessage(room.yDoc, syncFrame(1, Y.encodeStateAsUpdate(device.doc, Y.encodeStateVector(room.yDoc))), ws, room);
      return { room, closed };
    };

    test("a difference that builds on structures the base does not have (open dependency)", async () => {
      // Two entries of another client; only the second is sent, so its predecessor is missing.
      const other = new Y.Doc();
      other.clientID = 778;
      other.getMap("m").set("a", 1);
      const afterFirst = Y.encodeStateVector(other);
      other.getMap("m").set("b", 2);
      const orphan = Y.encodeStateAsUpdate(other, afterFirst);
      const { room, closed } = await attempt((device, local) =>
        frame(MSG_RECONCILE_DIFF, "Laptop", device.base, orphan, Y.encodeStateVectorFromUpdate(local)));
      expect(closed).toEqual([]);
      expect(roomNode(room).title).toBe("Offline"); // the ordinary sync merged it
    });

    test("a state vector that is not the one the difference gives", async () => {
      const { room, closed } = await attempt((device, local) =>
        frame(MSG_RECONCILE_DIFF, "Laptop", device.base, Y.diffUpdate(local, Y.encodeStateVectorFromUpdate(device.base)), Y.encodeStateVectorFromUpdate(device.base)));
      expect(closed).toEqual([]);
      expect(roomNode(room).title).toBe("Offline");
    });

    test("a message that cuts off inside the difference", async () => {
      const { room, closed } = await attempt((device, local) =>
        differenceFrame(device.base, local).slice(0, -20));
      expect(closed).toEqual([]);
      expect(roomNode(room).title).toBe("Offline");
    });

    test("a difference without a base", async () => {
      const { room, closed } = await attempt((_device, local) =>
        frame(MSG_RECONCILE_DIFF, "Laptop", new Uint8Array(0), local, Y.encodeStateVectorFromUpdate(local)));
      expect(closed).toEqual([]);
      expect(roomNode(room).title).toBe("Offline");
    });
  });

  test("a client that may only read: the difference changes nothing", async () => {
    const { room, device, local } = await largeNote(100);
    const closed: number[] = [];
    const state = { roomKey: room.key, permission: "read" as const, descriptor: { key: room.key, filename: FILE } };
    const result = await processSyncClientMessage({ authorize: async () => "read" }, state, room, socket(closed), differenceFrame(device.base, local), MAX_MESSAGE_BYTES);
    expect(result).toBe("ignored");
    expect(roomNode(room, "n0").title).toBe("Knoten 0");
  }, 30_000);
});

describe("capability in the MSG_LINEAGE answer (#1099)", () => {
  function answerOf(room: SyncRoom, claim = "") {
    const sent: Uint8Array[] = [];
    const ws = { data: { roomName: FILE }, readyState: 1, send: () => 0, sendBinary: (data: Uint8Array) => sent.push(data), close: () => undefined } as unknown as ServerWebSocket<WebSocketData>;
    handleSyncMessage(room.yDoc, frame(MSG_LINEAGE, claim), ws, room);
    return sent[0]!;
  }

  test("the answer names the history id and the capability", async () => {
    const { room } = await openRoom();
    const decoder = decoding.createDecoder(answerOf(room, room.lineageId));
    expect(decoding.readVarUint(decoder)).toBe(MSG_LINEAGE);
    expect(decoding.readVarString(decoder)).toBe(room.lineageId);
    expect(decoding.readVarUint(decoder) & CAPABILITY_RECONCILE_DIFF).toBe(CAPABILITY_RECONCILE_DIFF);
    expect(decoding.hasContent(decoder)).toBe(false);
  });

  test("a client that reads only the id (as before the capabilities) gets the same id and no error", async () => {
    const { room } = await openRoom();
    const decoder = decoding.createDecoder(answerOf(room));
    // The old reading: type, id, nothing else.
    expect(decoding.readVarUint(decoder)).toBe(MSG_LINEAGE);
    expect(decoding.readVarString(decoder)).toBe(room.lineageId);
  });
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
