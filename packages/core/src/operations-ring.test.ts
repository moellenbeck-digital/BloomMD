import { describe, expect, test } from "bun:test";
import { deleteNode, moveNode } from "./operations";
import { parseFile } from "./parser";
import type { MindMapDocument, MindMapNode } from "./types";

// #996: merged collaboration data can list a node below its own descendant. The walks in the
// operations must end on such data instead of overflowing the stack.

function node(id: string, parentId: string | null, children: string[], level: number): MindMapNode {
  return { id, parentId, level, title: id, content: "", children };
}

function ringDocument(): MindMapDocument {
  const base = parseFile("ring.md", "# Base\n");
  const nodes = [
    node("root", null, ["a", "x"], 1),
    node("a", "root", ["b"], 2),
    node("b", "a", ["a"], 3), // b lists a again: a ring below the root
    node("x", "root", [], 2),
  ];
  return { ...base, rootId: "root", nodes: new Map(nodes.map((n) => [n.id, n])) };
}

describe("operations on a ring (#996)", () => {
  test("deleteNode removes the ring members once and ends", () => {
    const doc = ringDocument();
    deleteNode(doc, "a");
    expect([...doc.nodes.keys()].sort()).toEqual(["root", "x"]);
    expect(doc.nodes.get("root")!.children).toEqual(["x"]);
  });

  test("moveNode over a ring ends", () => {
    const doc = ringDocument();
    expect(() => moveNode(doc, "x", "b")).not.toThrow(RangeError);
    const again = ringDocument();
    expect(() => moveNode(again, "a", "x")).not.toThrow(RangeError);
  });
});
