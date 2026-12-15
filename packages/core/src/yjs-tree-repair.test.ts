import { describe, expect, test } from "bun:test";
import * as Y from "yjs";
import { parseFile, serializeToMarkdown } from "./parser";
import type { MindMapDocument } from "./types";
import { documentToYDoc, yDocToDocument } from "./yjs-bridge";
import { yAddNode, yMoveNode } from "./yjs-operations";
import { yEnsureTree } from "./yjs-tree-repair";

// #860: two sides move branches against each other; merged, the entries form a circle that no list
// reaches from the root. The merge result has to be a tree again, with every node shown once.

const MD = `---
title: Wurzel
id: "t860"
created: "2026-12-01T00:00:00Z"
updated: "2026-12-01T00:00:00Z"
---

# Wurzel

## Alpha

Alpha-Text.

### Alpha-Kind

## Beta

Beta-Text.

## Gamma
`;

function seedDocument(): MindMapDocument {
  return parseFile("t860.md", MD);
}

function seed(): { base: Y.Doc; ids: Record<string, string> } {
  const document = parseFile("t860.md", MD);
  const base = documentToYDoc(document);
  const ids: Record<string, string> = { root: document.rootId };
  for (const node of document.nodes.values()) ids[node.title] = node.id;
  return { base, ids };
}

/** An independent copy of a state, as another device would hold it. */
function copy(source: Y.Doc): Y.Doc {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(source));
  return doc;
}

/** The server room: takes the given updates in the given order. */
function merge(updates: Uint8Array[]): Y.Doc {
  const room = new Y.Doc();
  for (const update of updates) Y.applyUpdate(room, update);
  return room;
}

/** Walks from the root; fails on a node listed twice. Returns the ids in reading order. */
function reachable(document: MindMapDocument): string[] {
  const seen: string[] = [];
  const visit = (id: string) => {
    expect(seen).not.toContain(id);
    seen.push(id);
    for (const child of document.nodes.get(id)!.children) visit(child);
  };
  visit(document.rootId);
  return seen;
}

function expectTree(yDoc: Y.Doc): MindMapDocument {
  const document = yDocToDocument(yDoc);
  const shown = reachable(document);
  expect(new Set(shown)).toEqual(new Set(document.nodes.keys()));
  for (const id of shown) {
    const node = document.nodes.get(id)!;
    if (id !== document.rootId) {
      const parent = document.nodes.get(node.parentId!)!;
      expect(parent.children).toContain(id);
      expect(node.level).toBe(parent.level + 1);
    }
  }
  return document;
}

/** Markdown without the `updated:` stamp: the serializer sets it to the current time, so it differs between runs. */
function stableMarkdown(document: MindMapDocument): string {
  return serializeToMarkdown(document).replace(/^updated:.*$/m, "updated: <time>");
}

function titles(document: MindMapDocument): string[] {
  return [...document.nodes.values()].map((node) => node.title).sort();
}

describe("#860 crossed moves", () => {
  test("yEnsureTree turns the circle into a tree; no node is lost", () => {
    const { base, ids } = seed();
    const left = copy(base);
    const right = copy(base);
    yMoveNode(left, ids.Alpha!, ids.Beta!);
    yMoveNode(right, ids.Beta!, ids.Alpha!);
    const room = merge([Y.encodeStateAsUpdate(left), Y.encodeStateAsUpdate(right)]);
    const nodesBefore = titles(yDocToDocument(room));

    expect(yEnsureTree(room)).toBeGreaterThan(0);

    const document = expectTree(room);
    expect(titles(document)).toEqual(nodesBefore);
    const markdown = serializeToMarkdown(document);
    for (const text of ["# Wurzel", "Alpha", "Alpha-Kind", "Alpha-Text.", "Beta", "Beta-Text.", "Gamma"]) {
      expect(markdown).toContain(text);
    }
    // The branch with the circle hangs under the root, and Alpha-Kind stays with Alpha.
    expect(document.nodes.get(ids["Alpha-Kind"]!)!.parentId).toBe(ids.Alpha!);
  });

  test("three-way circle: A under B, B under C, C under A", () => {
    const { base, ids } = seed();
    const sides = [copy(base), copy(base), copy(base)];
    yMoveNode(sides[0]!, ids.Alpha!, ids.Beta!);
    yMoveNode(sides[1]!, ids.Beta!, ids.Gamma!);
    yMoveNode(sides[2]!, ids.Gamma!, ids.Alpha!);
    const room = merge(sides.map((side) => Y.encodeStateAsUpdate(side)));
    const before = titles(yDocToDocument(room));

    yEnsureTree(room);

    const document = expectTree(room);
    expect(titles(document)).toEqual(before);
    expect(serializeToMarkdown(document)).toContain("Gamma");
  });

  test("a circle with a larger subtree keeps the subtree and the levels fit", () => {
    const { base, ids } = seed();
    const deep = yAddNode(base, ids["Alpha-Kind"]!, "Tief");
    yAddNode(base, deep, "Tiefer");
    const left = copy(base);
    const right = copy(base);
    yMoveNode(left, ids.Alpha!, ids.Beta!);
    yMoveNode(right, ids.Beta!, ids.Alpha!);
    const room = merge([Y.encodeStateAsUpdate(left), Y.encodeStateAsUpdate(right)]);

    yEnsureTree(room);

    const document = expectTree(room);
    expect(serializeToMarkdown(document)).toContain("Tiefer");
  });

  test("a node moved under its own descendant on the other side (A under Alpha-Kind, Alpha-Kind unchanged by others)", () => {
    const { base, ids } = seed();
    const left = copy(base);
    const right = copy(base);
    // left: Alpha-Kind becomes a child of Beta. right: Beta becomes a child of Alpha-Kind's parent chain
    // by moving Beta under Alpha-Kind. Together: Beta -> Alpha-Kind -> Beta.
    yMoveNode(left, ids["Alpha-Kind"]!, ids.Beta!);
    yMoveNode(right, ids.Beta!, ids["Alpha-Kind"]!);
    const room = merge([Y.encodeStateAsUpdate(left), Y.encodeStateAsUpdate(right)]);
    const before = titles(yDocToDocument(room));

    yEnsureTree(room);

    const document = expectTree(room);
    expect(titles(document)).toEqual(before);
  });

  test("one node listed under two parents is kept once", () => {
    const { base, ids } = seed();
    const left = copy(base);
    const right = copy(base);
    yMoveNode(left, ids.Gamma!, ids.Alpha!);
    yMoveNode(right, ids.Gamma!, ids.Beta!);
    const room = merge([Y.encodeStateAsUpdate(left), Y.encodeStateAsUpdate(right)]);

    yEnsureTree(room);

    const document = expectTree(room);
    expect(serializeToMarkdown(document).match(/## ?#* ?Gamma|Gamma/g)).toHaveLength(1);
  });

  test("a healthy tree is not touched (no write, no new update)", () => {
    const { base } = seed();
    const room = copy(base);
    let updates = 0;
    room.on("update", () => { updates += 1; });
    expect(yEnsureTree(room)).toBe(0);
    expect(updates).toBe(0);
  });

  test("idempotent: a second repair changes nothing, and merging the same updates again gives the same state", () => {
    const { base, ids } = seed();
    const left = copy(base);
    const right = copy(base);
    yMoveNode(left, ids.Alpha!, ids.Beta!);
    yMoveNode(right, ids.Beta!, ids.Alpha!);
    const updates = [Y.encodeStateAsUpdate(left), Y.encodeStateAsUpdate(right)];
    const room = merge(updates);
    yEnsureTree(room);
    const once = stableMarkdown(yDocToDocument(room));

    expect(yEnsureTree(room)).toBe(0);
    // Delivering the original updates again (retry) leaves the repaired state in place.
    for (const update of updates) Y.applyUpdate(room, update);
    yEnsureTree(room);
    expect(stableMarkdown(yDocToDocument(room))).toBe(once);
  });

  test("convergence: the order of the updates does not change the result", () => {
    const { base, ids } = seed();
    const left = copy(base);
    const right = copy(base);
    yMoveNode(left, ids.Alpha!, ids.Beta!);
    yMoveNode(right, ids.Beta!, ids.Alpha!);
    const a = Y.encodeStateAsUpdate(left);
    const b = Y.encodeStateAsUpdate(right);

    const first = merge([a, b]);
    const second = merge([b, a]);
    // Repair after each update, as the room does.
    const stepwise = new Y.Doc();
    for (const update of [b, a]) {
      Y.applyUpdate(stepwise, update);
      yEnsureTree(stepwise);
    }
    yEnsureTree(first);
    yEnsureTree(second);

    const expected = stableMarkdown(yDocToDocument(first));
    expect(stableMarkdown(yDocToDocument(second))).toBe(expected);
    expect(stableMarkdown(yDocToDocument(stepwise))).toBe(expected);
    expectTree(stepwise);
  });

  test("two replicas that both repair and then exchange their updates still hold a tree with every node once", () => {
    const { base, ids } = seed();
    const left = copy(base);
    const right = copy(base);
    yMoveNode(left, ids.Alpha!, ids.Beta!);
    yMoveNode(right, ids.Beta!, ids.Alpha!);
    const one = merge([Y.encodeStateAsUpdate(left), Y.encodeStateAsUpdate(right)]);
    const two = merge([Y.encodeStateAsUpdate(right), Y.encodeStateAsUpdate(left)]);
    yEnsureTree(one);
    yEnsureTree(two);

    Y.applyUpdate(one, Y.encodeStateAsUpdate(two));
    Y.applyUpdate(two, Y.encodeStateAsUpdate(one));
    yEnsureTree(one);
    yEnsureTree(two);

    const document = expectTree(one);
    expect(titles(document)).toEqual(titles(seedDocument()));
    expect(stableMarkdown(yDocToDocument(two))).toBe(stableMarkdown(document));
  });
});
