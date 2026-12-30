import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { parseFile } from "@bloommd/core/browser";
import { useMindMapStore } from "./useMindMapStore";
import { moveNodeByCommand, toggleTasksDone } from "./node-commands";

/** Ticket #1267, marker @t1267: move nodes and set tasks without dragging or the side panel. */
const MARKDOWN = [
  "# Root", "",
  "## A", "",
  "## B", "", "### B1", "",
  "## C", "",
].join("\n");

const store = () => useMindMapStore.getState();
const id = (title: string) => [...store().document!.nodes.values()].find((node) => node.title === title)!.id;
const children = (title: string) => store().document!.nodes.get(id(title))!.children.map((child) => store().document!.nodes.get(child)!.title);
const meta = (title: string) => store().document!.nodes.get(id(title))!.metadata;

describe("node commands @t1267", () => {
  beforeEach(() => store().setDocument(parseFile("test.md", MARKDOWN)));
  afterEach(() => store().setDocument(null));

  test("up and down reorder among siblings", () => {
    moveNodeByCommand(id("B"), "up");
    expect(children("Root")).toEqual(["B", "A", "C"]);
    moveNodeByCommand(id("B"), "down");
    expect(children("Root")).toEqual(["A", "B", "C"]);
  });

  test("indent goes under the previous sibling and opens it", () => {
    store().toggleCollapse(id("B"));
    moveNodeByCommand(id("C"), "indent");
    expect(children("Root")).toEqual(["A", "B"]);
    expect(children("B")).toEqual(["B1", "C"]);
    expect(store().collapsedIds.has(id("B"))).toBe(false);
  });

  test("outdent goes behind the former parent", () => {
    moveNodeByCommand(id("B1"), "outdent");
    expect(children("Root")).toEqual(["A", "B", "B1", "C"]);
    expect(children("B")).toEqual([]);
  });

  test("root and edges do nothing and add no undo step", () => {
    const before = children("Root");
    moveNodeByCommand(id("Root"), "down");
    moveNodeByCommand(id("A"), "up");
    moveNodeByCommand(id("A"), "indent");
    moveNodeByCommand(id("A"), "outdent");
    moveNodeByCommand(id("C"), "down");
    expect(children("Root")).toEqual(before);
    expect(store().undoManager!.canUndo()).toBe(false);
  });

  test("the depth limit keeps the order and says why", () => {
    store().setDocument(parseFile("deep.md", "# Root\n\n## L2\n\n### L3\n\n#### L4\n\n##### L5\n\n###### First\n\n###### Second\n"));
    moveNodeByCommand(id("Second"), "indent");
    expect(children("L5")).toEqual(["First", "Second"]);
    expect(store().statusMessage).toBeTruthy();
  });

  test("one undo restores one move, even right after another one", () => {
    moveNodeByCommand(id("C"), "up");
    moveNodeByCommand(id("C"), "up");
    store().undo();
    expect(children("Root")).toEqual(["A", "C", "B"]);
  });

  test("make-task only converts topics and keeps their fields", () => {
    store().updateNodeMetadata(id("A"), { kind: "topic", citation: "note.md" });
    store().updateNodeMetadata(id("B"), { kind: "source", url: "https://example.test" });
    store().setTaskStatus([id("A"), id("B"), id("C")], "make-task");
    expect(meta("A")).toEqual({ kind: "task", status: "open", citation: "note.md" });
    expect(meta("B")).toEqual({ kind: "source", url: "https://example.test" });
    expect(meta("C")).toEqual({ kind: "task", status: "open" });
  });

  test("make-task drops a stale blockedBy", () => {
    store().updateNodeMetadata(id("A"), { kind: "topic", blockedBy: "Offer" });
    store().setTaskStatus([id("A")], "make-task");
    expect(meta("A")).toEqual({ kind: "task", status: "open" });
  });

  test("a move keeps content, fields and the subtree", () => {
    store().setDocument(parseFile("kept.md", "# Root\n\n## A\n\n## B\n\nText of B\n\n### B1\n\nText of B1\n\n## C\n"));
    store().setTaskStatus([id("B"), id("B1")], "make-task");
    const snapshot = () => ["B", "B1"].map((title) => {
      const node = store().document!.nodes.get(id(title))!;
      return { id: node.id, content: node.content, metadata: node.metadata, children: node.children };
    });
    const before = snapshot();
    expect(before[0]!.content).toContain("Text of B");
    for (const move of ["up", "down", "indent", "outdent"] as const) moveNodeByCommand(id("B"), move);
    expect(snapshot()).toEqual(before);
  });

  test("a status for several tasks is one undo step; topics stay topics", () => {
    store().setTaskStatus([id("A"), id("B")], "make-task");
    store().setTaskStatus([id("A"), id("B"), id("C")], "blocked");
    expect([meta("A")?.status, meta("B")?.status, meta("C")]).toEqual(["blocked", "blocked", undefined]);
    store().setTaskStatus([id("A"), id("B")], "done");
    store().undo();
    expect([meta("A")?.status, meta("B")?.status]).toEqual(["blocked", "blocked"]);
  });

  test("toggle: done if anything is open, open again if all are done", () => {
    store().setTaskStatus([id("A"), id("B")], "make-task");
    store().setTaskStatus([id("A")], "done");
    toggleTasksDone([id("A"), id("B")]);
    expect([meta("A")?.status, meta("B")?.status]).toEqual(["done", "done"]);
    toggleTasksDone([id("A"), id("B")]);
    expect([meta("A")?.status, meta("B")?.status]).toEqual(["open", "open"]);
  });

  test("undo after a status on a just created node keeps the node", () => {
    const created = store().addChildNode(store().document!.rootId, "New")!;
    store().setSelectedNodeId(created);
    store().undoManager!.stopCapturing();
    store().setTaskStatus([created], "make-task");
    store().undo();
    expect(store().document!.nodes.has(created)).toBe(true);
    expect(store().document!.nodes.get(created)!.metadata?.kind).not.toBe("task");
  });

  test("read-only: nothing changes", () => {
    useMindMapStore.setState({ readOnly: true });
    moveNodeByCommand(id("B"), "up");
    store().setTaskStatus([id("A")], "make-task");
    expect(children("Root")).toEqual(["A", "B", "C"]);
    expect(meta("A")).toBeUndefined();
  });
});
