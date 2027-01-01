import { describe, expect, test } from "bun:test";
import * as Y from "yjs";
import { documentToYDoc, parseFile, yDeleteNode, yDocToDocument, yMoveNode } from "@bloommd/core/browser";
import { mergeUnsentWithQueue } from "./merge-unsent";

const MARKDOWN = `---
title: Offline
id: offline-1
---

# Wurzel <!-- bloommd:id=root -->

## Alpha <!-- bloommd:id=alpha -->
`;

describe("mergeUnsentWithQueue for a node moved below a deleted one (#1582)", () => {
  test("the moved node stays in the note, once; the deleted node does not come back", () => {
    const room = documentToYDoc(parseFile("offline.md", `${MARKDOWN}\n## Beta <!-- bloommd:id=beta -->\n`));
    const base = Y.encodeStateAsUpdate(room);
    const device = new Y.Doc();
    Y.applyUpdate(device, base);
    yMoveNode(device, "beta", "alpha");
    yDeleteNode(room, "alpha");

    const merged = mergeUnsentWithQueue({
      screen: Y.encodeStateAsUpdate(room),
      loaded: Y.encodeStateAsUpdate(room),
      queue: { state: Y.encodeStateAsUpdate(device), base, savedAt: Date.UTC(2027, 0, 1), lineageId: "room-1" },
      device: "Gerät A",
    });

    const result = yDocToDocument(merged!, { rawChildren: true });
    expect(result.nodes.has("alpha")).toBe(false);
    expect(result.nodes.get("root")!.children).toEqual(["beta"]);
  });
});
