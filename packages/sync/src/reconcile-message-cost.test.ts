import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ServerWebSocket } from "bun";
import * as Y from "yjs";
import * as encoding from "lib0/encoding";
import { listConflictCopies, yDocToDocument, yRenameNode, yUpdateContentDiff } from "@bloommd/core";
import { handleSyncMessage } from "./sync-handler";
import { MSG_LINEAGE, MSG_RECONCILE, MSG_RECONCILE_DIFF } from "./offline-merge";
import { createRoomManager, type RoomManager } from "./rooms";
import { createSyncTelemetry } from "./observability";
import { processSyncClientMessage } from "./server";
import { MAX_RECONCILE_LOG_ENTRIES } from "./reconcile-log";
import type { SyncRoom, WebSocketData } from "./types";

// Cost of one incoming message that carries device details (MSG_RECONCILE, MSG_RECONCILE_DIFF), #1125
// (follow-up to #861 and #1099). The tests measure how long the server works on one such message and
// pin a loose upper bound for each case. The bounds are far above the values measured on 22.12.2026
// (they stand in docs/offline-konflikt.md, "Aufwand je Meldung"), so a slower CI machine does not
// turn them red; they catch a change that makes a case several times worse.
// Measuring changes no behavior: the product code is not touched.

const FILE = "cost.md";
const MAX_MESSAGE_BYTES = 1024 * 1024; // default of SYNC_MAX_MESSAGE_BYTES
const note = (body: string) => `---\ntitle: Cost\nid: cost-1\ncreated: 2026-12-22\nupdated: 2026-12-22\n---\n\n# Wurzel <!-- bloommd:id=root -->\n\n${body}`;
const nodesOf = (count: number, bytes: number) =>
  note(Array.from({ length: count }, (_, i) => `## K ${i} <!-- bloommd:id=n${i} -->\n\n${"x".repeat(bytes)}\n`).join("\n"));

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function openRoom(markdown: string) {
  const dir = mkdtempSync(join(tmpdir(), "bloommd-cost-"));
  writeFileSync(join(dir, FILE), markdown);
  const manager: RoomManager = createRoomManager({ baseDir: dir, port: 0, persistDebounceMs: 60_000, destroyDelayMs: 60_000 });
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }), () => manager.shutdown().then(() => undefined));
  const room = await manager.getOrCreateRoom(FILE);
  room.yDoc.clientID = 1;
  return room;
}

function socket(closed: number[] = []) {
  return { data: { roomName: FILE }, readyState: 1, send: () => 0, sendBinary: () => 0, close: (code: number) => closed.push(code) } as unknown as ServerWebSocket<WebSocketData>;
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

/** A device document built from the room's state; `base` is that state. */
function device(room: SyncRoom) {
  const doc = new Y.Doc();
  doc.clientID = 100;
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(room.yDoc));
  return { doc, base: Y.encodeStateAsUpdate(doc) };
}

const wholeFrame = (base: Uint8Array, local: Uint8Array, appendix: Array<number | Uint8Array> = []) => frame(MSG_RECONCILE, "Laptop", base, local, ...appendix);
const differenceFrame = (base: Uint8Array, local: Uint8Array, appendix: Array<number | Uint8Array> = []) =>
  frame(MSG_RECONCILE_DIFF, "Laptop", base, Y.diffUpdate(local, Y.encodeStateVectorFromUpdate(base)), Y.encodeStateVectorFromUpdate(local), ...appendix);

/** Sends one message through the server's message path, after the device named the room's history. */
async function timedSend(room: SyncRoom, message: Uint8Array, telemetryLines?: string[]) {
  const closed: number[] = [];
  const ws = socket(closed);
  handleSyncMessage(room.yDoc, frame(MSG_LINEAGE, room.lineageId), ws, room);
  const state = { roomKey: room.key, permission: "write" as const, descriptor: { key: room.key, filename: FILE } };
  const telemetry = telemetryLines ? createSyncTelemetry({ write: (line) => telemetryLines.push(line) }) : undefined;
  const started = performance.now();
  const result = await processSyncClientMessage({ authorize: async () => "write" }, state, room, ws, message, MAX_MESSAGE_BYTES, () => false, telemetry);
  const ms = performance.now() - started;
  // `COST_REPORT=1 bun test packages/sync/src/reconcile-message-cost.test.ts` prints the measured values.
  if (process.env.COST_REPORT) console.info(`cost: frame ${message.length} bytes, ${Math.round(ms)} ms, ${result}`);
  return { result, closed, ms };
}

const copies = (room: SyncRoom) => listConflictCopies(yDocToDocument(room.yDoc));

describe("message size: the work of one message is bounded by the message limit (#1125)", () => {
  // Measured 22.12.2026: about 40 to 50 ms for each of these, on one Apple-silicon Mac (bun 1.4.5).
  // The limit here is 2 seconds: a regression of more than one order of magnitude.
  const MS_LIMIT = 2000;

  test("whole frame near the limit (999 nodes, about 900 KB), no conflict", async () => {
    const room = await openRoom(nodesOf(999, 270));
    const { doc, base } = device(room);
    yRenameNode(doc, "n0", "Offline");
    const message = wholeFrame(base, Y.encodeStateAsUpdate(doc));
    expect(message.length).toBeGreaterThan(MAX_MESSAGE_BYTES * 0.8);
    expect(message.length).toBeLessThan(MAX_MESSAGE_BYTES);
    const { result, closed, ms } = await timedSend(room, message);
    expect(result).toBe("processed");
    expect(closed).toEqual([]);
    expect(yDocToDocument(room.yDoc).nodes.get("n0")!.title).toBe("Offline");
    expect(ms).toBeLessThan(MS_LIMIT);
  }, 30_000);

  test("difference frame for a note of about 700 KB (999 nodes), no conflict", async () => {
    const room = await openRoom(nodesOf(999, 700));
    const { doc, base } = device(room);
    yRenameNode(doc, "n0", "Offline");
    const message = differenceFrame(base, Y.encodeStateAsUpdate(doc));
    expect(message.length).toBeGreaterThan(MAX_MESSAGE_BYTES * 0.8);
    expect(message.length).toBeLessThan(MAX_MESSAGE_BYTES);
    const { result, closed, ms } = await timedSend(room, message);
    expect(result).toBe("processed");
    expect(closed).toEqual([]);
    expect(yDocToDocument(room.yDoc).nodes.get("n0")!.title).toBe("Offline");
    expect(ms).toBeLessThan(MS_LIMIT);
  }, 30_000);

  test("a frame over the limit is refused with 1009 before the server reads it", async () => {
    const room = await openRoom(nodesOf(5, 10));
    const { closed, ms } = await timedSend(room, frame(MSG_RECONCILE, "Laptop", new Uint8Array(MAX_MESSAGE_BYTES + 1)));
    expect(closed).toEqual([1009]);
    expect(ms).toBeLessThan(MS_LIMIT);
  });
});

describe("log: the work of reading the change log is small (#1125)", () => {
  // Measured 22.12.2026: 45 ms for 9,000 entries; the cap is 10,000 entries (MAX_RECONCILE_LOG_ENTRIES).
  async function logCase(entryCount: number) {
    const room = await openRoom(nodesOf(20, 4));
    const { doc, base } = device(room);
    const log: Uint8Array[] = [];
    doc.on("update", (update: Uint8Array) => log.push(update));
    let content = "xxxx";
    for (let i = 0; i < entryCount; i++) {
      const next = `${content}a`;
      yUpdateContentDiff(doc, "n0", content, next);
      content = next;
    }
    expect(log).toHaveLength(entryCount);
    const lines: string[] = [];
    const message = wholeFrame(base, Y.encodeStateAsUpdate(doc), [log.length, ...log]);
    expect(message.length).toBeLessThan(MAX_MESSAGE_BYTES);
    const sent = await timedSend(room, message, lines);
    return { room, lines, content, ...sent };
  }

  test("a log of exactly the cap (10,000 entries) is read; the edits arrive", async () => {
    const { room, content, result, ms, lines } = await logCase(MAX_RECONCILE_LOG_ENTRIES);
    expect(result).toBe("processed");
    expect(yDocToDocument(room.yDoc).nodes.get("n0")!.content).toBe(content);
    expect(lines.filter((line) => line.includes("offline.log") && line.includes("dropped"))).toEqual([]);
    expect(ms).toBeLessThan(2000);
  }, 30_000);

  test("a log over the cap is dropped (no log, merge as before); the edits still arrive", async () => {
    const { room, content, result, ms, lines } = await logCase(MAX_RECONCILE_LOG_ENTRIES + 1);
    expect(result).toBe("processed");
    expect(yDocToDocument(room.yDoc).nodes.get("n0")!.content).toBe(content);
    expect(lines.filter((line) => line.includes("offline.log") && line.includes("dropped")).length).toBeGreaterThan(0);
    expect(ms).toBeLessThan(2000);
  }, 30_000);
});

describe("conflicts: the work grows faster than the message size (#1125; the limit per step is #1124)", () => {
  // Every node of the note is renamed on the device and in the room: one conflict copy per node.
  // Measured 22.12.2026, one message (difference frame), same Mac as above:
  //   300 conflicts   frame  205 KB   about    0.6 s
  //   1,000 conflicts frame  224 KB   about    4.2 s
  //   2,000 conflicts frame  424 KB   about   19 s   (single manual run, not in this file)
  //   2,500 conflicts frame  490 KB   about   33 s   (single manual run, not in this file)
  // The time grows about with the square of the conflicts, while the frame stays far below the
  // message limit. Nothing is lost; the cost is the time the server is busy with one message.
  async function conflictCase(count: number) {
    const room = await openRoom(nodesOf(count, 20));
    const { doc, base } = device(room);
    for (let i = 0; i < count; i++) {
      yRenameNode(doc, `n${i}`, `Offline ${i}`);
      yRenameNode(room.yDoc, `n${i}`, `Fremd ${i}`);
    }
    const message = differenceFrame(base, Y.encodeStateAsUpdate(doc));
    expect(message.length).toBeLessThan(MAX_MESSAGE_BYTES / 2);
    const sent = await timedSend(room, message);
    return { room, message, ...sent };
  }

  test("300 conflicts in one message: each gets a copy, in a few seconds at most", async () => {
    const { room, result, closed, ms } = await conflictCase(300);
    expect(result).toBe("processed");
    expect(closed).toEqual([]);
    expect(copies(room)).toHaveLength(300);
    expect(ms).toBeLessThan(10_000); // measured about 0.6 s
  }, 60_000);

  test("1,000 conflicts in one message: each gets a copy; the time is the known limit of #1124", async () => {
    const { room, result, closed, ms } = await conflictCase(1000);
    expect(result).toBe("processed");
    expect(closed).toEqual([]);
    expect(copies(room)).toHaveLength(1000);
    expect(ms).toBeLessThan(30_000); // measured about 4.2 s; a bound at 30 s catches a change for the worse
  }, 120_000);
});
