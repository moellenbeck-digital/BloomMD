import { describe, expect, test } from "bun:test";
import * as Y from "yjs";
import { documentToYDoc, parseFile, yDocToDocument, yRenameNode } from "@bloommd/core";
import { MAX_RECONCILE_LOG_ENTRIES } from "./types";
import { createMemoryOfflineStorage, docFromRecord, hasPendingChanges, mergeRecords, type OfflineRecord } from "./offline-queue";

/** Two queues of one note that are put together instead of one replacing the other (#1580). */

const MARKDOWN = `---
title: Merge
id: merge-1
created: 2026-12-01
updated: 2026-12-01
---

# Wurzel <!-- bloommd:id=root -->

## Alpha <!-- bloommd:id=alpha -->

## Beta <!-- bloommd:id=beta -->

## Gamma <!-- bloommd:id=gamma -->
`;

const titleIn = (record: OfflineRecord | null, id: string): string | undefined =>
  record ? yDocToDocument(docFromRecord(record)).nodes.get(id)?.title : undefined;

const server = () => documentToYDoc(parseFile("merge.md", MARKDOWN));

/** One tab: the agreed state as `base`, one rename on top, and the update that rename made as log. */
function tab(id: string, title: string, options: { base?: Uint8Array; lineageId?: string; log?: boolean } = {}): OfflineRecord {
  const doc = new Y.Doc();
  const base = options.base ?? Y.encodeStateAsUpdate(server());
  Y.applyUpdate(doc, base);
  const updates: Uint8Array[] = [];
  doc.on("update", (update: Uint8Array) => updates.push(update));
  yRenameNode(doc, id, title);
  return {
    state: Y.encodeStateAsUpdate(doc),
    base,
    savedAt: 1,
    ...(options.lineageId ? { lineageId: options.lineageId, ...(options.log === false ? { logGone: true as const } : { log: updates }) } : {}),
  };
}

describe("mergeRecords (#1580)", () => {
  test("keeps the edits of both and the base", () => {
    const a = tab("alpha", "From A");
    const b = tab("beta", "From B");
    const merged = mergeRecords(a, b)!;

    expect(titleIn(merged, "alpha")).toBe("From A");
    expect(titleIn(merged, "beta")).toBe("From B");
    expect(merged.base).toEqual(a.base);
    expect(hasPendingChanges(merged.state, merged.base!)).toBe(true);
  });

  test("merging again with a part of it changes nothing (a tab writes more than once)", () => {
    const a = tab("alpha", "From A");
    const b = tab("beta", "From B");
    const merged = mergeRecords(a, b)!;
    const again = mergeRecords(merged, b)!;

    expect(titleIn(again, "alpha")).toBe("From A");
    expect(titleIn(again, "beta")).toBe("From B");
    expect(Y.equalSnapshots(Y.snapshot(docFromRecord(again)), Y.snapshot(docFromRecord(merged)))).toBe(true);
  });

  test("three tabs fold into one, in any order", () => {
    const records = [tab("alpha", "From A"), tab("beta", "From B"), tab("gamma", "From C")];
    for (const order of [[0, 1, 2], [2, 1, 0], [1, 2, 0]]) {
      const [first, ...rest] = order.map((index) => records[index]!);
      const merged = rest.reduce<OfflineRecord>((sum, next) => mergeRecords(sum, next)!, first!);
      expect(titleIn(merged, "alpha")).toBe("From A");
      expect(titleIn(merged, "beta")).toBe("From B");
      expect(titleIn(merged, "gamma")).toBe("From C");
    }
  });

  test("the older of two bases stays, whichever record holds it", () => {
    const older = tab("alpha", "From A");
    // The other tab was connected meanwhile: its base already holds a change the server made.
    const moved = server();
    yRenameNode(moved, "gamma", "Server");
    const newerBase = Y.encodeStateAsUpdate(moved);
    const newer = tab("beta", "From B", { base: newerBase });
    // The older tab's state must know the server change too for the comparison to be one of ancestors.
    const doc = docFromRecord(older);
    Y.applyUpdate(doc, newerBase);
    const olderSeen = { ...older, state: Y.encodeStateAsUpdate(doc) };

    for (const [stored, record] of [[olderSeen, newer], [newer, olderSeen]] as const) {
      const merged = mergeRecords(stored, record)!;
      expect(merged.base).toEqual(older.base);
      expect(titleIn(merged, "alpha")).toBe("From A");
      expect(titleIn(merged, "beta")).toBe("From B");
      expect(titleIn(merged, "gamma")).toBe("Server");
    }
  });

  test("the logs are put together in order, what both hold once", () => {
    const base = Y.encodeStateAsUpdate(server());
    const a = tab("alpha", "From A", { base, lineageId: "room" });
    const b = tab("beta", "From B", { base, lineageId: "room" });
    // An update both tabs received from the room sits in both logs.
    const shared = new Uint8Array([1, 2, 3]);
    a.log = [shared, ...a.log!];
    b.log = [shared, ...b.log!];
    const merged = mergeRecords(a, b)!;

    expect(merged.lineageId).toBe("room");
    expect(merged.log).toEqual([shared, a.log[1]!, b.log[1]!]);
  });

  test("the log of the record on the older base comes first", () => {
    const moved = server();
    yRenameNode(moved, "gamma", "Server");
    const newer = tab("beta", "From B", { base: Y.encodeStateAsUpdate(moved), lineageId: "room" });
    const older = tab("alpha", "From A", { lineageId: "room" });
    const doc = docFromRecord(older);
    Y.applyUpdate(doc, newer.base!);
    const olderSeen = { ...older, state: Y.encodeStateAsUpdate(doc) };

    expect(mergeRecords(newer, olderSeen)!.log).toEqual([...older.log!, ...newer.log!]);
  });

  test("a log that is missing on one side is missing in the result", () => {
    const base = Y.encodeStateAsUpdate(server());
    const a = tab("alpha", "From A", { base, lineageId: "room" });
    const b = tab("beta", "From B", { base, lineageId: "room", log: false });
    const merged = mergeRecords(a, b)!;

    expect(merged.log).toBeUndefined();
    expect(merged.logGone).toBe(true);
    expect(titleIn(merged, "beta")).toBe("From B");
  });

  test("a log over the cap is dropped, as the provider does", () => {
    const base = Y.encodeStateAsUpdate(server());
    const a = tab("alpha", "From A", { base, lineageId: "room" });
    const b = tab("beta", "From B", { base, lineageId: "room" });
    a.log = Array.from({ length: MAX_RECONCILE_LOG_ENTRIES }, (_, index) => new Uint8Array([index % 251, Math.floor(index / 251)]));
    const merged = mergeRecords(a, b)!;

    expect(merged.logGone).toBe(true);
    expect(merged.log).toBeUndefined();
  });

  test("another history cannot be put together", () => {
    expect(mergeRecords(tab("alpha", "A", { lineageId: "room-1" }), tab("beta", "B", { lineageId: "room-2" }))).toBeNull();
    expect(mergeRecords(tab("alpha", "A", { lineageId: "room-1" }), tab("beta", "B"))).toBeNull();
  });

  test("bases that are no ancestors of each other cannot be put together", () => {
    const one = server();
    yRenameNode(one, "gamma", "Server one");
    const two = server();
    yRenameNode(two, "gamma", "Server two");
    // Two servers' worth of different histories for the same nodes: neither base holds the other.
    const a = tab("alpha", "A", { base: Y.encodeStateAsUpdate(one) });
    const b = tab("beta", "B", { base: Y.encodeStateAsUpdate(two) });
    expect(mergeRecords(a, b)).toBeNull();
  });

  test("a record without a base cannot be put together", () => {
    expect(mergeRecords(tab("alpha", "A"), { ...tab("beta", "B"), base: null })).toBeNull();
  });
});

describe("the memory storage puts queues together (#1580)", () => {
  test("a second tab's write keeps the first tab's input", async () => {
    const storage = createMemoryOfflineStorage();
    await storage.saveIfContained("k", tab("alpha", "From A"));
    expect(await storage.saveIfContained("k", tab("beta", "From B"))).toBe(true);

    const record = await storage.load("k");
    expect(titleIn(record, "alpha")).toBe("From A");
    expect(titleIn(record, "beta")).toBe("From B");
  });

  test("a queue of another history is refused and the stored one stays", async () => {
    const storage = createMemoryOfflineStorage();
    await storage.saveIfContained("k", tab("alpha", "From A", { lineageId: "room-1" }));
    expect(await storage.saveIfContained("k", tab("beta", "From B", { lineageId: "room-2" }))).toBe(false);

    const record = await storage.load("k");
    expect(titleIn(record, "alpha")).toBe("From A");
    expect(titleIn(record, "beta")).toBe("Beta");
  });

  test("a tab alone writes as before", async () => {
    const storage = createMemoryOfflineStorage();
    const first = tab("alpha", "One");
    await storage.saveIfContained("k", first);
    const doc = docFromRecord(first);
    yRenameNode(doc, "alpha", "Two");
    const second = { ...first, state: Y.encodeStateAsUpdate(doc) };

    expect(await storage.saveIfContained("k", second)).toBe(true);
    expect(await storage.load("k")).toEqual(second);
  });
});
