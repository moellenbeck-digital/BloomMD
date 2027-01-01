import { describe, expect, test } from "bun:test";
import type * as Y from "yjs";
import { documentToYDoc, parseFile } from "@bloommd/core";
import { repairHandshake, snapshotNodes } from "./handshake-guard";

const FILE = `# Wurzel <!-- bloommd:id=root -->

## Zweig <!-- bloommd:id=a --> <!-- bloommd:meta={"kind":"task","status":"done"} -->
`;

const entry = (yDoc: Y.Doc) => yDoc.getMap<Y.Map<unknown>>("nodes").get("a")!;

describe("repairHandshake", () => {
  test("the same metadata in another key order is not a change (#1001)", () => {
    const yDoc = documentToYDoc(parseFile("f.md", FILE));
    const before = snapshotNodes(yDoc);
    entry(yDoc).set("metadata", { status: "done", kind: "task" });
    expect(repairHandshake(yDoc, before)).toEqual([]);
  });

  test("changed metadata is put back", () => {
    const yDoc = documentToYDoc(parseFile("f.md", FILE));
    const before = snapshotNodes(yDoc);
    entry(yDoc).set("metadata", { kind: "task", status: "open" });
    expect(repairHandshake(yDoc, before)).toEqual(["a"]);
    expect(snapshotNodes(yDoc).get("a")!.metadata?.status).toBe("done");
  });
});
