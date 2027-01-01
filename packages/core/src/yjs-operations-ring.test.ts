import { describe, expect, test } from "bun:test";
import * as Y from "yjs";
import { parseFile, serializeToMarkdown } from "./parser";
import type { MindMapDocument } from "./types";
import { yDeleteNode, yMoveNode } from "./yjs-operations";
import { documentToYDoc } from "./yjs-bridge";

// #996: merged collaboration data can list a node below its own descendant. The walks in the
// Y.Doc operations and the Markdown writer must end on such data instead of overflowing the stack.

const FILE = "# Wurzel\n\n## A\n\n### B\n\n## X\n";

/** A tree whose node `b` lists `a` as a child again: a ring below the root. */
function ringYDoc(): { yDoc: Y.Doc; ids: Record<string, string> } {
  const document = parseFile("ring.md", FILE);
  const ids = Object.fromEntries([...document.nodes.values()].map((n) => [n.title, n.id]));
  const yDoc = documentToYDoc(document);
  const nodes = yDoc.getMap<Y.Map<unknown>>("nodes");
  (nodes.get(ids["B"]!)!.get("children") as Y.Array<string>).push([ids["A"]!]);
  return { yDoc, ids };
}

describe("Y.Doc operations on a ring (#996)", () => {
  test("yDeleteNode removes the ring members once and ends", () => {
    const { yDoc, ids } = ringYDoc();
    yDeleteNode(yDoc, ids["A"]!);
    const left = [...yDoc.getMap<Y.Map<unknown>>("nodes").keys()].sort();
    expect(left).toEqual([ids["Wurzel"]!, ids["X"]!].sort());
  });

  test("yMoveNode over a ring ends", () => {
    const { yDoc, ids } = ringYDoc();
    expect(() => yMoveNode(yDoc, ids["X"]!, ids["B"]!)).not.toThrow(RangeError);
    const again = ringYDoc();
    expect(() => yMoveNode(again.yDoc, again.ids["A"]!, again.ids["X"]!)).not.toThrow(RangeError);
  });
});

describe("Markdown writer on a ring (#996)", () => {
  test("serializeToMarkdown writes each node once and ends", () => {
    const document = parseFile("ring.md", FILE);
    const byTitle = new Map([...document.nodes.values()].map((n) => [n.title, n]));
    byTitle.get("B")!.children.push(byTitle.get("A")!.id);
    const text = serializeToMarkdown(document as MindMapDocument);
    expect(text.match(/^## A$/gm)?.length).toBe(1);
    expect(text.match(/^### B$/gm)?.length).toBe(1);
  });
});
