import { describe, expect, test } from "bun:test";
import * as Y from "yjs";
import {
  documentToYDoc,
  listConflictCopies,
  parseFile,
  yDocToDocument,
  yUpdateContentDiff,
  yDeleteNode,
  yRenameNode,
} from "@bloommd/core/browser";
import { mergeUnsentWithQueue } from "./merge-unsent";

const MARKDOWN = `---
title: Offline
id: offline-1
---

# Wurzel <!-- bloommd:id=root -->

## Alpha <!-- bloommd:id=alpha -->
`;

describe("mergeUnsentWithQueue after the room wrote the note anew (#1567)", () => {
  test("a queued pure deletion becomes a conflict copy next to the loaded text", () => {
    const room = documentToYDoc(parseFile("offline.md", MARKDOWN));
    yUpdateContentDiff(room, "alpha", "", "alt");
    const base = Y.encodeStateAsUpdate(room);
    const device = new Y.Doc();
    Y.applyUpdate(device, base);
    yUpdateContentDiff(device, "alpha", "alt", "al");
    const written = yDocToDocument(room);
    written.nodes.get("alpha")!.content = "vom Raum";
    documentToYDoc(written, room);
    const loaded = Y.encodeStateAsUpdate(room);

    const merged = mergeUnsentWithQueue({
      screen: loaded,
      loaded,
      queue: { state: Y.encodeStateAsUpdate(device), base, savedAt: Date.UTC(2026, 11, 31), lineageId: "room-1" },
      device: "Gerät A",
    });

    const result = yDocToDocument(merged!);
    expect(result.nodes.get("alpha")!.content).toBe("vom Raum");
    expect(listConflictCopies(result).map((copy) => copy.content)).toEqual(["al"]);
  });
});

describe("mergeUnsentWithQueue for a node someone else deleted (#1418)", () => {
  test("a queued change becomes a conflict copy next to the loaded note, the node stays deleted", () => {
    const room = documentToYDoc(parseFile("offline.md", MARKDOWN));
    const base = Y.encodeStateAsUpdate(room);
    const device = new Y.Doc();
    Y.applyUpdate(device, base);
    yRenameNode(device, "alpha", "Alpha neu");
    yDeleteNode(room, "alpha");
    const loaded = Y.encodeStateAsUpdate(room);

    const merged = mergeUnsentWithQueue({
      screen: loaded,
      loaded,
      queue: { state: Y.encodeStateAsUpdate(device), base, savedAt: Date.UTC(2026, 11, 31), lineageId: "room-1" },
      device: "Gerät A",
    });

    const result = yDocToDocument(merged!);
    expect(result.nodes.has("alpha")).toBe(false);
    expect(listConflictCopies(result)).toMatchObject([{ originalId: "alpha", title: "Alpha neu", device: "Gerät A" }]);
  });
});
