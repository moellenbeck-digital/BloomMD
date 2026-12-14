import { expect, test } from "bun:test";
import { parseFile, type MindMapDocument, type MindMapNode } from "@bloommd/core/browser";
import { computeVisibleLayout } from "./visible-layout";

function node(id: string, parentId: string | null, children: string[], level = 1): MindMapNode {
  return { id, parentId, level, title: id, content: "", children };
}

function docOf(rootId: string, nodes: MindMapNode[]): MindMapDocument {
  const base = parseFile("cycle.md", "# Base\n");
  return { ...base, rootId, nodes: new Map(nodes.map((n) => [n.id, n])) };
}

test("a normal tree keeps every node and one hierarchy edge per child (#989)", () => {
  const doc = parseFile("tree.md", "# Root\n\n## A\n\n### A1\n\n## B\n");
  const result = computeVisibleLayout(doc, new Set(), null, "hierarchy");
  expect(result.nodes).toHaveLength(doc.nodes.size);
  expect(result.edges).toHaveLength(doc.nodes.size - 1);
});

test("children that point back to an ancestor do not overflow the stack (#989)", () => {
  // Shape seen after two seeds with different structure merged in one Y.Doc:
  // the synthetic root lists `main` as child and `main` lists the root as child.
  const doc = docOf("root", [
    node("root", null, ["x", "y", "main"]),
    node("x", "root", [], 2),
    node("y", "root", [], 2),
    node("main", "root", ["a", "b", "root", "x"]),
    node("a", "main", [], 3),
    node("b", "main", [], 3),
  ]);
  const result = computeVisibleLayout(doc, new Set(), null, "hierarchy");
  expect(result.nodes.map((n) => n.id).sort()).toEqual(["a", "b", "main", "root", "x", "y"]);
});

test("a node that lists itself as child does not overflow the stack (#989)", () => {
  const doc = docOf("root", [node("root", null, ["root", "c"]), node("c", "root", [], 2)]);
  const result = computeVisibleLayout(doc, new Set(), null, "hierarchy");
  expect(result.nodes.map((n) => n.id).sort()).toEqual(["c", "root"]);
});

test("a cycle below a focus node does not overflow the stack (#989)", () => {
  const doc = docOf("root", [
    node("root", null, ["m"]),
    node("m", "root", ["n"], 2),
    node("n", "m", ["m"], 3),
  ]);
  const result = computeVisibleLayout(doc, new Set(), "m", "hierarchy");
  expect(result.nodes.map((n) => n.id).sort()).toEqual(["m", "n"]);
});

test("a ring without a node that has no parent still shows the map from the root id (#996)", () => {
  const doc = docOf("a", [node("a", "b", ["b"], 1), node("b", "a", ["a"], 2)]);
  const result = computeVisibleLayout(doc, new Set(), null, "hierarchy");
  expect(result.nodes.map((n) => n.id).sort()).toEqual(["a", "b"]);
});

test("a map without any node and without a matching root id stays empty and does not throw (#996)", () => {
  const doc = docOf("missing", []);
  const result = computeVisibleLayout(doc, new Set(), null, "hierarchy");
  expect(result.nodes).toEqual([]);
});
