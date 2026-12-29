import { describe, expect, test } from "bun:test";
import * as Y from "yjs";
import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import {
  baseWithLoggedEdits,
  statesFromLog,
  MAX_RECONCILE_LOG_BYTES,
  MAX_RECONCILE_LOG_ENTRIES,
  MAX_RECONCILE_LOG_WORK,
  readReconcileLog,
} from "./reconcile-log";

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

  test("the entry cap counts entries, and exactly the cap is allowed", () => {
    const tiny = new Uint8Array(1);
    expect(readReconcileLog(appendix(new Array(MAX_RECONCILE_LOG_ENTRIES).fill(tiny)))).toHaveLength(MAX_RECONCILE_LOG_ENTRIES);
    expect(() => readReconcileLog(appendix(new Array(MAX_RECONCILE_LOG_ENTRIES + 1).fill(tiny)))).toThrow();
  });

  test("a count above the entry cap is refused before any entry is read", () => {
    expect(() => readReconcileLog(appendix([], MAX_RECONCILE_LOG_ENTRIES + 1))).toThrow("too many entries");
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

/** The check as it was: one merge of the whole deleted set per entry. Only the tests use it. */
function roomHasEntryByMerge(room: Y.Doc, entry: Uint8Array): boolean {
  return Y.parseUpdateMeta(entry).to.size > 0 && Y.snapshotContainsUpdate(Y.snapshot(room), entry);
}

describe("baseWithLoggedEdits, work per entry", () => {
  /** A small seeded random generator, so a failing case can be replayed. */
  function random(seed: number) {
    let state = seed;
    return () => {
      state = (state * 1664525 + 1013904223) >>> 0;
      return state / 2 ** 32;
    };
  }

  test("it gives the same prefix as the check by merge, over many mixed logs", () => {
    for (let seed = 1; seed <= 150; seed++) {
      const next = random(seed);
      const { room, device, base } = pair("Alter Text mit etwas mehr Inhalt");
      const log: Uint8Array[] = [];
      for (let step = 0; step < 8; step++) {
        const length = device.getText("t").length;
        const entry = update(device, () => {
          if (next() < 0.4 && length > 2) device.getText("t").delete(Math.floor(next() * (length - 1)), 1);
          else if (next() < 0.5 && length > 4) {
            device.transact(() => {
              device.getText("t").insert(Math.floor(next() * length), "ab");
              device.getText("t").delete(Math.floor(next() * (length - 1)), 1);
            });
          } else device.getText("t").insert(Math.floor(next() * (length + 1)), "x");
        });
        log.push(entry);
      }
      for (const entry of log) if (next() < 0.7) Y.applyUpdate(room, entry);
      if (next() < 0.3) room.getText("t").delete(0, 3); // the room deleted text itself
      let prefix = 0;
      while (prefix < log.length && roomHasEntryByMerge(room, log[prefix]!)) prefix++;
      const expected = new Y.Doc();
      Y.applyUpdate(expected, base);
      for (const entry of log.slice(0, prefix)) Y.applyUpdate(expected, entry);
      const start = new Y.Doc();
      Y.applyUpdate(start, baseWithLoggedEdits(room, base, log));
      expect(Y.encodeStateVector(start)).toEqual(Y.encodeStateVector(expected));
      expect(text(start)).toBe(text(expected));
    }
  });

  test("many small entries against a room with many deleted ranges stay quick and keep the result", () => {
    const room = new Y.Doc();
    room.clientID = 1;
    const body = room.getText("t");
    body.insert(0, "a".repeat(36_000));
    room.transact(() => {
      for (let range = 11_999; range >= 0; range--) body.delete(3 * range + 1, 1); // 12,000 separate ranges
    });
    const device = new Y.Doc();
    device.clientID = 2;
    Y.applyUpdate(device, Y.encodeStateAsUpdate(room));
    const base = Y.encodeStateAsUpdate(room);
    const log: Uint8Array[] = [];
    for (let index = 0; index < 20_000; index++) {
      log.push(update(device, () => device.getText("t").insert(device.getText("t").length, "x")));
    }
    expect(log.reduce((sum, entry) => sum + entry.length, 0)).toBeLessThan(MAX_RECONCILE_LOG_BYTES);
    Y.applyUpdate(room, Y.encodeStateAsUpdate(device)); // the room has every entry

    const started = performance.now();
    const result = baseWithLoggedEdits(room, base, log);
    const elapsed = performance.now() - started;

    const start = new Y.Doc();
    Y.applyUpdate(start, result);
    expect(text(start)).toBe(text(room));
    expect(elapsed).toBeLessThan(500);
  });

  test("an entry with deletions counts only when the room deleted exactly those ranges", () => {
    const { room, device, base } = pair("0123456789");
    const entry = update(device, () => {
      device.transact(() => {
        device.getText("t").insert(10, "!");
        device.getText("t").delete(2, 2);
      });
    });
    Y.applyUpdate(room, Y.encodeStateAsUpdate(device));
    const withEntry = new Y.Doc();
    Y.applyUpdate(withEntry, baseWithLoggedEdits(room, base, [entry]));
    expect(text(withEntry)).toBe("01456789!");

    const other = pair("0123456789");
    const structuresOnly = update(other.device, () => other.device.getText("t").insert(10, "!"));
    const withDeletion = update(other.device, () => other.device.getText("t").delete(2, 2));
    Y.applyUpdate(other.room, structuresOnly); // the room lacks the deletion of the second entry's range
    const sameBase = baseWithLoggedEdits(other.room, other.base, [structuresOnly, withDeletion]);
    const kept = new Y.Doc();
    Y.applyUpdate(kept, sameBase);
    expect(text(kept)).toBe("0123456789!");
  });

  test("a log that needs more work than the limit throws, so the caller falls back to the base", () => {
    const { room, device, base } = pair();
    const log = [1, 2, 3].map((index) => update(device, () => device.getText("t").insert(10, String(index))));
    Y.applyUpdate(room, Y.encodeStateAsUpdate(device));
    expect(() => baseWithLoggedEdits(room, base, log, 3)).toThrow("more work");
    expect(baseWithLoggedEdits(room, base, log, MAX_RECONCILE_LOG_WORK)).not.toBe(base);
  });
});

describe("statesFromLog: the device's own edits the room lacks (#1099)", () => {
  /** The device writes "A", another client writes "B" at the same place, the room has only "B", the device received it. */
  function lostValue() {
    const room = new Y.Doc();
    room.clientID = 1;
    room.getMap("m").set("k", "start");
    const device = new Y.Doc();
    device.clientID = 100; // lower than the other: the other value wins in Yjs
    Y.applyUpdate(device, Y.encodeStateAsUpdate(room));
    const base = Y.encodeStateAsUpdate(room);
    const other = new Y.Doc();
    other.clientID = 200;
    Y.applyUpdate(other, base);
    const log: Uint8Array[] = [];
    device.on("update", (next: Uint8Array) => log.push(next));
    device.getMap("m").set("k", "A");
    const received = update(other, () => other.getMap("m").set("k", "B"));
    Y.applyUpdate(room, received);
    Y.applyUpdate(device, received);
    return { room, device, base, log };
  }
  const value = (state: Uint8Array | null) => {
    const doc = new Y.Doc();
    Y.applyUpdate(doc, state!);
    return doc.getMap("m").get("k");
  };

  test("the own value is in the state, the received one is not", () => {
    const { room, device, base, log } = lostValue();
    expect(device.getMap("m").get("k")).toBe("B");
    const states = statesFromLog(room, base, Y.encodeStateAsUpdate(device), log);
    expect(value(states.base)).toBe("start");
    expect(value(states.ownEdits)).toBe("A");
  });

  test("an entry the room has is no own edit", () => {
    const { room, device, base, log } = lostValue();
    Y.applyUpdate(room, Y.encodeStateAsUpdate(device)); // the first delivery was merged
    const states = statesFromLog(room, base, Y.encodeStateAsUpdate(device), log);
    expect(states.ownEdits).toBeNull();
    expect(value(states.base)).toBe("B");
  });

  test("a log without entries the room lacks gives no own edits", () => {
    const { room, device, base } = pair();
    const entry = update(device, () => device.getText("t").insert(10, "!"));
    Y.applyUpdate(room, entry);
    expect(statesFromLog(room, base, Y.encodeStateAsUpdate(device), [entry]).ownEdits).toBeNull();
  });

  test("an entry that holds a structure the device does not hold gives no own edits", () => {
    const { room, device, base, log } = lostValue();
    const stranger = new Y.Doc();
    stranger.clientID = 777;
    Y.applyUpdate(stranger, base);
    const fake = update(stranger, () => stranger.getMap("m").set("k", "Fake"));
    const states = statesFromLog(room, base, Y.encodeStateAsUpdate(device), [fake, ...log]);
    expect(states.ownEdits).toBeNull();
    expect(states.ownEditsError).toBeUndefined();
  });

  test("without the device's state there are no own edits (the base alone, as before)", () => {
    const { room, base, log } = lostValue();
    expect(statesFromLog(room, base, undefined, log).ownEdits).toBeNull();
  });

  // The loop that closes a gap must not scan the whole pool for each entry it applies. An entry that
  // never closes (it waits for a structure that is in no entry) makes the loop take every entry of
  // the pool in turn.
  test("a large pool and an entry that never closes: bounded work, fast", () => {
    const { room, device, base } = pair();
    const stranger = new Y.Doc();
    stranger.clientID = 999;
    Y.applyUpdate(stranger, base);
    const unseen = update(stranger, () => stranger.getText("t").insert(0, "?"));
    Y.applyUpdate(device, unseen); // received, but in no entry of the log
    const log: Uint8Array[] = [];
    device.on("update", (next: Uint8Array) => log.push(next));
    device.getText("t").insert(0, "x"); // builds on the unseen structure; the room lacks it
    // Small entries of another client that the room has and the device received.
    const other = new Y.Doc();
    other.clientID = 3;
    Y.applyUpdate(other, base);
    for (let index = 0; index < 10_000; index++) {
      const entry = update(other, () => other.getText("t").insert(other.getText("t").length, "."));
      Y.applyUpdate(room, entry);
      Y.applyUpdate(device, entry);
    }
    expect(log).toHaveLength(10_001);
    const local = Y.encodeStateAsUpdate(device);
    const started = performance.now();
    const states = statesFromLog(room, base, local, log, MAX_RECONCILE_LOG_WORK);
    const elapsed = performance.now() - started;
    expect(states.ownEdits).toBeNull();
    expect(elapsed).toBeLessThan(250);
  });

  // The entries that close a gap are applied one by one and Yjs merges its pending state again with
  // each: that work is charged, so a long chain costs the own edits and not the room's time.
  test("closing a long gap counts against the budget", () => {
    const { room, device, base } = pair();
    const log: Uint8Array[] = [];
    device.on("update", (next: Uint8Array) => log.push(next));
    const chain = 300;
    device.getText("t").insert(0, "a"); // lacking in the room, so the log is not a prefix the room has
    const other = new Y.Doc();
    other.clientID = 3;
    Y.applyUpdate(other, base);
    for (let index = 0; index < chain; index++) {
      const entry = update(other, () => other.getText("t").insert(other.getText("t").length, "."));
      Y.applyUpdate(room, entry);
      Y.applyUpdate(device, entry);
    }
    // The last entry never reached the room; it builds on the chain the room has.
    device.getText("t").insert(device.getText("t").length, "x");
    const local = Y.encodeStateAsUpdate(device);
    const closed = statesFromLog(room, base, local, log, MAX_RECONCILE_LOG_WORK);
    expect(closed.ownEdits).not.toBeNull();
    const starved = statesFromLog(room, base, local, log, 3_000);
    expect(starved.ownEdits).toBeNull();
    expect((starved.ownEditsError as Error | undefined)?.message).toContain("more work");
  });

  // The chain of the test above, with `chain` entries the room has and one entry it lacks.
  function gapChain(chain: number) {
    const { room, device, base } = pair();
    const log: Uint8Array[] = [];
    device.on("update", (next: Uint8Array) => log.push(next));
    device.getText("t").insert(0, "a");
    const other = new Y.Doc();
    other.clientID = 3;
    Y.applyUpdate(other, base);
    for (let index = 0; index < chain; index++) {
      const entry = update(other, () => other.getText("t").insert(other.getText("t").length, "."));
      Y.applyUpdate(room, entry);
      Y.applyUpdate(device, entry);
    }
    device.getText("t").insert(device.getText("t").length, "x");
    return { room, base, log, local: Y.encodeStateAsUpdate(device) };
  }

  // Measured with MAX_RECONCILE_LOG_WORK (100,000 units). The count is in work units, not time, so
  // the numbers are the same on every machine. If the cost per entry changes, this test names the new limit.
  test("the work budget closes a gap of 440 entries and not 441", () => {
    const ownEditsAt = (chain: number) => {
      const { room, base, log, local } = gapChain(chain);
      return statesFromLog(room, base, local, log, MAX_RECONCILE_LOG_WORK);
    };
    const GAP_LIMIT = 440;
    expect(ownEditsAt(GAP_LIMIT - 1).ownEdits).not.toBeNull();
    expect(ownEditsAt(GAP_LIMIT).ownEdits).not.toBeNull();
    const over = ownEditsAt(GAP_LIMIT + 1);
    expect(over.ownEdits).toBeNull();
    expect((over.ownEditsError as Error | undefined)?.message).toContain("more work");
    // The agreed state stays the one from before: the budget costs only the own edits.
    const { room, base, log } = gapChain(GAP_LIMIT + 1);
    expect(baseWithLoggedEdits(room, base, log)).toEqual(over.base);
  });

  // Client 3 has one entry [30, 100) in the log (the room has all of it) and `skipped` single-clock
  // entries [31, 32), [32, 33), ... that start after it and end before clock 50. The base holds
  // client 3 up to clock 50, so the entry the device lacks, which builds on clock 99, waits for
  // clock 50: the walk back over the ranges that start at or before 50 must pass the `skipped`
  // entries to reach [30, 100).
  function overlapping(skipped: number) {
    const { room, device, base: start } = pair();
    const other = new Y.Doc();
    other.clientID = 3;
    Y.applyUpdate(other, start);
    const lacking = update(device, () => device.getText("t").insert(0, "a")); // the room lacks it
    const singles: Uint8Array[] = [];
    let vectorAt30: Uint8Array | undefined;
    for (let index = 0; index < 100; index++) {
      if (index === 30) vectorAt30 = Y.encodeStateVector(other);
      singles.push(update(other, () => other.getText("t").insert(other.getText("t").length, ".")));
    }
    const wide = Y.encodeStateAsUpdate(other, vectorAt30);
    const baseDoc = new Y.Doc();
    Y.applyUpdate(baseDoc, start);
    for (const entry of singles.slice(0, 50)) Y.applyUpdate(baseDoc, entry);
    const base = Y.encodeStateAsUpdate(baseDoc);
    for (const entry of singles) {
      Y.applyUpdate(room, entry);
      Y.applyUpdate(device, entry);
    }
    // The last entry never reached the room; it builds on clock 99 of client 3.
    const building = update(device, () => device.getText("t").insert(device.getText("t").length, "x"));
    const log = [lacking, wide, ...singles.slice(31, 31 + skipped), building];
    return { room, base, log, local: Y.encodeStateAsUpdate(device) };
  }

  test("the search for the entry that closes a gap passes nine overlapping entries of one client", () => {
    const { room, base, log, local } = overlapping(9);
    const states = statesFromLog(room, base, local, log, MAX_RECONCILE_LOG_WORK);
    expect(states.ownEditsError).toBeUndefined();
    expect(states.ownEdits).not.toBeNull();
    const merged = new Y.Doc();
    Y.applyUpdate(merged, states.ownEdits!);
    const device = new Y.Doc();
    Y.applyUpdate(device, local);
    expect(text(merged)).toBe(text(device));
  });

  test("ten overlapping entries of one client end the search: no own edits, the agreed state stays", () => {
    const { room, base, log, local } = overlapping(10);
    const states = statesFromLog(room, base, local, log, MAX_RECONCILE_LOG_WORK);
    expect(states.ownEdits).toBeNull();
    expect(states.ownEditsError).toBeUndefined();
    // Same result as before the log: the agreed state is the base, and the room is not touched.
    expect(states.base).toEqual(base);
    expect(baseWithLoggedEdits(room, base, log)).toEqual(base);
  });

  test("running out of work costs the own edits, not the base", () => {
    const { room, device, base, log } = lostValue();
    const local = Y.encodeStateAsUpdate(device);
    // One unit per entry and one per structure and range for the first part: here it ends at the first entry.
    const first = statesFromLog(room, base, local, log, MAX_RECONCILE_LOG_WORK);
    expect(first.ownEdits).not.toBeNull();
    let spent: Error | undefined;
    for (let limit = 1; limit < 40 && !spent; limit++) {
      try {
        const states = statesFromLog(room, base, local, log, limit);
        if (states.ownEditsError) spent = states.ownEditsError as Error;
      } catch {
        // the first part ran out: the caller falls back to the base
      }
    }
    expect(spent?.message).toContain("more work");
    expect(statesFromLog(room, base, local, log, 1e9).base).toEqual(first.base);
  });
});
