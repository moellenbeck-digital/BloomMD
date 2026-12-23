import { describe, expect, test } from "bun:test";
import * as Y from "yjs";
import { parseFile, serializeToMarkdown } from "./parser";
import type { MindMapDocument } from "./types";
import { documentToYDoc, yDocToDocument } from "./yjs-bridge";
import { yUpdateNodeMetadata } from "./yjs-operations";
import { yEnsureTree } from "./yjs-tree-repair";

// #996: a client opens a file whose heading ids were not saved (#560). It derives other node ids
// than the live room holds for the same text, seeds its own Y.Doc and merges it into the room.
// Two roots then compete. The merge must give one tree with every text once; the room keeps its root.

const WITH_IDS = `# Wurzel <!-- bloommd:id=collab-root -->

Einleitung.

## Zweig A <!-- bloommd:id=collab-a -->

Text A.

## Zweig B <!-- bloommd:id=collab-b -->

Text B.

### Blatt <!-- bloommd:id=collab-leaf -->
`;

/** The live room (ids from the file as first loaded) and the file as saved afterwards (no ids). */
function room(): { room: Y.Doc; saved: string } {
  const live = documentToYDoc(parseFile("shared.md", WITH_IDS));
  return { room: live, saved: serializeToMarkdown(yDocToDocument(live)) };
}

function copy(source: Y.Doc): Y.Doc {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(source));
  return doc;
}

/**
 * The client's seed, merged into a copy of the room. Which seed owns the root entry is decided by an
 * id hash in a real merge, so the test fixes it: `flip` true: the client's root, else the room's.
 */
function mergeLateSeed(live: Y.Doc, saved: string, flip: boolean): Y.Doc {
  const clientDoc = parseFile("shared.md", saved);
  const merged = copy(live);
  Y.applyUpdate(merged, Y.encodeStateAsUpdate(documentToYDoc(clientDoc)));
  merged.getMap("meta").set("rootId", flip ? clientDoc.rootId : "collab-root");
  return merged;
}

function walk(document: MindMapDocument): string[] {
  const seen: string[] = [];
  const visit = (id: string) => {
    expect(seen).not.toContain(id);
    seen.push(id);
    for (const child of document.nodes.get(id)!.children) visit(child);
  };
  visit(document.rootId);
  return seen;
}

function expectOneTree(yDoc: Y.Doc): MindMapDocument {
  const document = yDocToDocument(yDoc);
  expect(new Set(walk(document))).toEqual(new Set(document.nodes.keys()));
  expect([...document.nodes.values()].filter((node) => node.parentId === null)).toHaveLength(1);
  return document;
}

const TEXTS = ["Blatt", "Wurzel", "Zweig A", "Zweig B"];
const titlesOf = (document: MindMapDocument) => [...document.nodes.values()].map((node) => node.title).sort();

describe("#996 a late seed with other ids", () => {
  test("setup: the derived ids really differ from the room's ids", () => {
    const { room: live, saved } = room();
    const client = documentToYDoc(parseFile("shared.md", saved));
    const clientIds = [...client.getMap("nodes").keys()];
    expect(clientIds).toHaveLength(4);
    for (const id of clientIds) expect(live.getMap("nodes").has(id)).toBe(false);
  });

  test("the room's root wins: a duplicate seed is dropped, every text stays once", () => {
    const { room: live, saved } = room();
    const merged = mergeLateSeed(live, saved, false);
    yEnsureTree(merged, undefined, "collab-root");
    const document = expectOneTree(merged);
    expect(document.rootId).toBe("collab-root");
    expect(titlesOf(document)).toEqual(TEXTS);
    expect(merged.getMap("nodeContents").size).toBe(4);
  });

  test("the late seed wins the root entry: the room's root is put back", () => {
    const { room: live, saved } = room();
    const merged = mergeLateSeed(live, saved, true);
    expect(merged.getMap("meta").get("rootId")).not.toBe("collab-root");
    yEnsureTree(merged, undefined, "collab-root");
    const document = expectOneTree(merged);
    expect(document.rootId).toBe("collab-root");
    expect(titlesOf(document)).toEqual(TEXTS);
  });

  test("without a known room root the result is still one tree with every text once", () => {
    const { room: live, saved } = room();
    for (const flip of [false, true]) {
      const merged = mergeLateSeed(live, saved, flip);
      yEnsureTree(merged);
      expect(titlesOf(expectOneTree(merged))).toEqual(TEXTS);
    }
  });

  test("an edit in the duplicate's text is not lost: that branch stays as a branch of the root", () => {
    const { room: live, saved } = room();
    const merged = mergeLateSeed(live, saved.replace("## Zweig A", "## Zweig A neu"), false);
    yEnsureTree(merged, undefined, "collab-root");
    const document = yDocToDocument(merged);
    expect(document.rootId).toBe("collab-root");
    expect(titlesOf(document)).toContain("Zweig A neu");
    expect(titlesOf(document)).toContain("Zweig A");
    const shown = walk(document);
    expect(new Set(shown)).toEqual(new Set(document.nodes.keys()));
  });

  test("a change only in the duplicate's metadata is not lost: the copy stays as a branch", () => {
    const { room: live, saved } = room();
    const clientDoc = parseFile("shared.md", saved);
    const client = documentToYDoc(clientDoc);
    const target = [...clientDoc.nodes.values()].find((n) => n.title === "Zweig B")!;
    client.getMap<Y.Map<unknown>>("nodes").get(target.id)!.set("metadata", { kind: "task", status: "done" });
    const merged = copy(live);
    Y.applyUpdate(merged, Y.encodeStateAsUpdate(client));
    merged.getMap("meta").set("rootId", "collab-root");
    yEnsureTree(merged, undefined, "collab-root");
    const kept = [...yDocToDocument(merged).nodes.values()].filter((n) => n.metadata?.status === "done");
    expect(kept.length).toBe(1);
    expect(walk(yDocToDocument(merged)).length).toBe(yDocToDocument(merged).nodes.size);
  });

  test("the same metadata in another key order is not a change: the late seed is dropped (#1001)", () => {
    const { room: live, saved } = room();
    const clientDoc = parseFile("shared.md", saved);
    const client = documentToYDoc(clientDoc);
    const target = [...clientDoc.nodes.values()].find((n) => n.title === "Zweig B")!;
    live.getMap<Y.Map<unknown>>("nodes").get("collab-b")!.set("metadata", { kind: "task", status: "done", extra: { a: 1, b: 2 } });
    client.getMap<Y.Map<unknown>>("nodes").get(target.id)!.set("metadata", { extra: { b: 2, a: 1 }, status: "done", kind: "task" });
    const merged = copy(live);
    Y.applyUpdate(merged, Y.encodeStateAsUpdate(client));
    merged.getMap("meta").set("rootId", "collab-root");
    yEnsureTree(merged, undefined, "collab-root");
    const document = yDocToDocument(merged);
    expect(titlesOf(document).filter((title) => title === "Zweig B")).toHaveLength(1);
    expect(walk(document)).toHaveLength(document.nodes.size);
  });

  /** The client seeds from `file`, `edit` changes its copy, then it merges into the room and the tree is repaired. */
  function lateSeed(live: Y.Doc, file: string, edit?: (client: Y.Doc, idOf: (title: string) => string) => void): MindMapDocument {
    const clientDoc = parseFile("shared.md", file);
    const client = documentToYDoc(clientDoc);
    edit?.(client, (title) => [...clientDoc.nodes.values()].find((n) => n.title === title)!.id);
    const merged = copy(live);
    Y.applyUpdate(merged, Y.encodeStateAsUpdate(client));
    merged.getMap("meta").set("rootId", "collab-root");
    yEnsureTree(merged, undefined, "collab-root");
    const document = yDocToDocument(merged);
    expect(walk(document)).toHaveLength(document.nodes.size);
    return document;
  }
  const copiesOf = (document: MindMapDocument, title: string) => titlesOf(document).filter((t) => t === title).length;

  test("metadata the room got meanwhile: a late seed without it is dropped, the metadata stays (#1001)", () => {
    const { room: live, saved } = room();
    yUpdateNodeMetadata(live, "collab-b", { kind: "task", status: "done" });
    const document = lateSeed(live, saved);
    expect(titlesOf(document)).toEqual(TEXTS);
    expect(document.nodes.get("collab-b")!.metadata).toEqual({ kind: "task", status: "done" });
  });

  test("metadata the room got meanwhile and a text change in the late seed: the copy stays (#1001)", () => {
    const { room: live, saved } = room();
    yUpdateNodeMetadata(live, "collab-b", { kind: "task", status: "done" });
    const document = lateSeed(live, saved.replace("Text A.", "Text A, neu."));
    expect([...document.nodes.values()].some((n) => n.content.includes("Text A, neu."))).toBe(true);
    expect(copiesOf(document, "Zweig B")).toBe(2);
  });

  test("metadata the room was seeded with and the late file no longer has: the copy stays (#1001)", () => {
    const { saved } = room();
    const withMetadata = documentToYDoc(parseFile("shared.md", WITH_IDS.replace("collab-b -->", 'collab-b --> <!-- bloommd:meta={"kind":"task","status":"done"} -->')));
    expect(yDocToDocument(withMetadata).nodes.get("collab-b")!.metadata?.status).toBe("done");
    expect(copiesOf(lateSeed(withMetadata, saved), "Zweig B")).toBe(2);
  });

  test("metadata the late client removed itself: the copy stays (#1001)", () => {
    const { room: live } = room();
    yUpdateNodeMetadata(live, "collab-b", { kind: "task", status: "done" });
    const { saved } = room();
    const document = lateSeed(live, saved, (client, idOf) => yUpdateNodeMetadata(client, idOf("Zweig B"), undefined));
    expect(copiesOf(document, "Zweig B")).toBe(2);
  });

  test("a kept second root and then a flip of the root entry: still one tree, no circle between the roots", () => {
    const { room: live, saved } = room();
    const merged = mergeLateSeed(live, saved.replace("## Zweig A", "## Zweig A neu"), false);
    yEnsureTree(merged);
    const otherRoot = [...merged.getMap<Y.Map<unknown>>("nodes").keys()].find((id) => id.startsWith("text-") && merged.getMap<Y.Map<unknown>>("nodes").get(id)!.get("parentId") === "collab-root");
    expect(otherRoot).toBeDefined();
    // The root entry now names the kept second root; its parent entry still names the old root.
    merged.getMap("meta").set("rootId", otherRoot);
    yEnsureTree(merged);
    yEnsureTree(merged);
    const document = expectOneTree(merged);
    expect(document.rootId).toBe(otherRoot as string);
    expect(titlesOf(document)).toContain("Zweig A neu");
    expect(titlesOf(document)).toContain("Zweig A");
  });

  test("a second repair changes nothing; both merge orders give the same texts", () => {
    const { room: live, saved } = room();
    const a = mergeLateSeed(live, saved, false);
    yEnsureTree(a, undefined, "collab-root");
    expect(yEnsureTree(a, undefined, "collab-root")).toBe(0);
    const b = copy(live);
    const client = documentToYDoc(parseFile("shared.md", saved));
    Y.applyUpdate(client, Y.encodeStateAsUpdate(b));
    Y.applyUpdate(b, Y.encodeStateAsUpdate(client));
    yEnsureTree(b, undefined, "collab-root");
    expect(titlesOf(yDocToDocument(b))).toEqual(titlesOf(yDocToDocument(a)));
  });
});

describe("#996 a ring without a root", () => {
  test("yEnsureTree does not throw and writes nothing when no root entry exists", () => {
    const yDoc = new Y.Doc();
    const nodes = yDoc.getMap<Y.Map<unknown>>("nodes");
    for (const [id, parent, child] of [["a", "b", "b"], ["b", "a", "a"]] as const) {
      const entry = new Y.Map<unknown>();
      entry.set("id", id);
      entry.set("parentId", parent);
      entry.set("level", 2);
      entry.set("title", id);
      const children = new Y.Array<string>();
      children.push([child]);
      entry.set("children", children);
      nodes.set(id, entry);
    }
    expect(yEnsureTree(yDoc)).toBe(0);
  });
});
