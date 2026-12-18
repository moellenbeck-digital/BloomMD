import { describe, expect, test } from "bun:test";
import * as Y from "yjs";
import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import { baseWithLoggedEdits, MAX_RECONCILE_LOG_BYTES, readReconcileLog } from "./reconcile-log";

/** Applies `edit` to `doc` and returns the update it produced. */
function update(doc: Y.Doc, edit: () => void): Uint8Array {
  let produced: Uint8Array | null = null;
  const listener = (next: Uint8Array) => { produced = next; };
  doc.on("update", listener);
  edit();
  doc.off("update", listener);
  return produced!;
}

const text = (doc: Y.Doc) => doc.getText("t").toString();

/** A room and a device document that start from the same state. */
function pair(initial = "Alter Text") {
  const room = new Y.Doc();
  room.clientID = 1;
  room.getText("t").insert(0, initial);
  const device = new Y.Doc();
  device.clientID = 2;
  Y.applyUpdate(device, Y.encodeStateAsUpdate(room));
  return { room, device, base: Y.encodeStateAsUpdate(room) };
}

function appendix(entries: Uint8Array[], count = entries.length) {
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, count);
  for (const entry of entries) encoding.writeVarUint8Array(encoder, entry);
  return decoding.createDecoder(encoding.toUint8Array(encoder));
}

describe("readReconcileLog", () => {
  test("no appendix is no log", () => {
    expect(readReconcileLog(decoding.createDecoder(new Uint8Array()))).toEqual([]);
  });

  test("reads the entries in order", () => {
    const entries = [new Uint8Array([1, 2]), new Uint8Array([3])];
    expect(readReconcileLog(appendix(entries))).toEqual(entries);
  });

  test("a count above the entries that follow is unreadable", () => {
    expect(() => readReconcileLog(appendix([new Uint8Array([1])], 3))).toThrow();
  });

  test("the cap counts the sum of all entries, and exactly the cap is allowed", () => {
    const half = new Uint8Array(MAX_RECONCILE_LOG_BYTES / 2);
    expect(readReconcileLog(appendix([half, half]))).toHaveLength(2);
    expect(() => readReconcileLog(appendix([half, half, new Uint8Array(1)]))).toThrow();
  });
});

describe("baseWithLoggedEdits", () => {
  test("without entries the base stays", () => {
    const { room, base } = pair();
    expect(baseWithLoggedEdits(room, base, [])).toBe(base);
  });

  test("an entry the room has moves the starting point", () => {
    const { room, device, base } = pair();
    const entry = update(device, () => device.getText("t").insert(10, "!"));
    Y.applyUpdate(room, entry);
    const start = new Y.Doc();
    Y.applyUpdate(start, baseWithLoggedEdits(room, base, [entry]));
    expect(text(start)).toBe("Alter Text!");
  });

  test("it ends before the first entry the room lacks; a later entry the room has does not extend it", () => {
    const { room, device, base } = pair();
    const first = update(device, () => device.getText("t").insert(10, "!"));
    const other = new Y.Doc();
    other.clientID = 3;
    Y.applyUpdate(other, base);
    const second = update(other, () => other.getText("t").insert(0, "> "));
    Y.applyUpdate(room, second); // the room has the second entry, not the first
    expect(baseWithLoggedEdits(room, base, [first, second])).toBe(base);
  });

  test("an entry with structures the room does not know ends the log", () => {
    const { room, device, base } = pair();
    const known = update(device, () => device.getText("t").insert(10, "!"));
    Y.applyUpdate(room, known);
    const unknown = update(device, () => device.getText("t").insert(0, "x"));
    const start = new Y.Doc();
    Y.applyUpdate(start, baseWithLoggedEdits(room, base, [known, unknown]));
    expect(text(start)).toBe("Alter Text!");
  });

  test("a pure deletion is never counted, also when the room deleted the same characters itself", () => {
    const { room, device, base } = pair();
    const deletion = update(device, () => device.getText("t").delete(5, 5));
    room.getText("t").delete(5, 5); // the room replaced that text on its own
    expect(baseWithLoggedEdits(room, base, [deletion])).toBe(base);
  });

  test("an entry with an open dependency leaves the base", () => {
    const { room, device, base } = pair();
    update(device, () => device.getText("t").insert(10, "!"));
    const dependent = update(device, () => device.getText("t").insert(11, "?")); // needs the entry before it
    Y.applyUpdate(room, Y.encodeStateAsUpdate(device));
    expect(baseWithLoggedEdits(room, base, [dependent])).toBe(base);
  });

  test("an entry that is no update throws, the caller falls back to the base", () => {
    const { room, base } = pair();
    expect(() => baseWithLoggedEdits(room, base, [new Uint8Array([255, 255, 255, 255])])).toThrow();
  });
});
