import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { Window } from "happy-dom";
import React from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { parseFile } from "@bloommd/core/browser";
import { useKeyboardShortcuts } from "./useKeyboardShortcuts";
import { useMindMapStore } from "./useMindMapStore";

/** Ticket #1267, marker @t1267: keys for tasks and for moving nodes. */
const noop = () => undefined;
const actions = { onNew: noop, onImport: noop, onExport: noop, onSave: noop, onReload: noop, onToggleFileBrowser: noop, onToggleCommandPalette: noop, onToggleHelp: noop };

function installDom() {
  const win = new Window({ url: "https://bloommd.test/app" });
  globalThis.window = win as unknown as Window & typeof globalThis.window;
  globalThis.document = win.document as unknown as Document;
  globalThis.navigator = win.navigator as unknown as Navigator;
  globalThis.HTMLElement = win.HTMLElement as unknown as typeof HTMLElement;
  globalThis.KeyboardEvent = win.KeyboardEvent as unknown as typeof KeyboardEvent;
  globalThis.requestAnimationFrame = (callback: FrameRequestCallback) => { callback(0); return 0; };
}

function Harness() {
  useKeyboardShortcuts(actions);
  return <><div id="mindmap-canvas" tabIndex={-1} /><input data-testid="field" /><div className="mdxeditor"><div contentEditable data-testid="rich" /></div></>;
}

const store = () => useMindMapStore.getState();
const id = (title: string) => [...store().document!.nodes.values()].find((node) => node.title === title)!.id;
const order = () => store().document!.nodes.get(store().document!.rootId)!.children.map((child) => store().document!.nodes.get(child)!.title);
const meta = (title: string) => store().document!.nodes.get(id(title))!.metadata;

describe("useKeyboardShortcuts node commands @t1267", () => {
  let root: Root;
  let container: HTMLElement;

  beforeEach(() => {
    installDom();
    store().setDocument(parseFile("test.md", "# Root\n\n## A\n\n## B\n\n## C\n"));
    store().setSelectedNodeId(id("B"));
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    flushSync(() => root.render(<Harness />));
  });

  afterEach(async () => {
    await new Promise((resolve) => setTimeout(resolve, 80));
    root.unmount();
    store().setDocument(null);
  });

  const canvas = () => container.querySelector<HTMLElement>("#mindmap-canvas")!;
  function press(key: string, options: KeyboardEventInit = {}, target = canvas()) {
    const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...options });
    target.dispatchEvent(event);
    return event;
  }
  const move = { altKey: true, shiftKey: true };

  test("Alt+Shift+arrows move the selected node", () => {
    expect(press("ArrowUp", move).defaultPrevented).toBe(true);
    expect(order()).toEqual(["B", "A", "C"]);
    press("ArrowDown", move);
    expect(order()).toEqual(["A", "B", "C"]);
    press("ArrowRight", move);
    expect(order()).toEqual(["A", "C"]);
    expect(store().document!.nodes.get(id("B"))!.parentId).toBe(id("A"));
    press("ArrowLeft", move);
    expect(order()).toEqual(["A", "B", "C"]);
    expect(store().selectedNodeId).toBe(id("B"));
  });

  test("T makes a task, X checks it off and back", () => {
    expect(press("t").defaultPrevented).toBe(true);
    expect(meta("B")).toEqual({ kind: "task", status: "open" });
    press("x");
    expect(meta("B")?.status).toBe("done");
    press("x");
    expect(meta("B")?.status).toBe("open");
  });

  test("T and X act on the whole selection", () => {
    store().setSelectedNodeIds([id("A"), id("B")]);
    press("t");
    press("x");
    expect([meta("A")?.status, meta("B")?.status, meta("C")]).toEqual(["done", "done", undefined]);
  });

  test("T and X stay free where there is nothing to do", () => {
    expect(press("x").defaultPrevented).toBe(false);
    press("t");
    expect(press("t").defaultPrevented).toBe(false);
  });

  test("no effect in a text field or the editor", () => {
    for (const testid of ["field", "rich"]) {
      const target = container.querySelector<HTMLElement>(`[data-testid=${testid}]`)!;
      expect(press("ArrowUp", move, target).defaultPrevented).toBe(false);
      expect(press("t", {}, target).defaultPrevented).toBe(false);
    }
    expect(order()).toEqual(["A", "B", "C"]);
    expect(meta("B")).toBeUndefined();
  });

  test("no effect in reading mode or read-only", () => {
    useMindMapStore.setState({ canvasMode: "reading" });
    press("ArrowUp", move);
    press("t");
    useMindMapStore.setState({ canvasMode: "map", readOnly: true });
    press("ArrowUp", move);
    press("t");
    press("x");
    expect(order()).toEqual(["A", "B", "C"]);
    expect(meta("B")).toBeUndefined();
  });

  test("no effect in presentation and outline", () => {
    for (const canvasMode of ["presentation", "outline"] as const) {
      useMindMapStore.setState({ canvasMode });
      store().setSelectedNodeId(id("B"));
      expect(press("ArrowUp", move).defaultPrevented).toBe(false);
      expect(press("t").defaultPrevented).toBe(false);
      store().setTaskStatus([id("A")], "make-task");
      store().setSelectedNodeId(id("A"));
      expect(press("x").defaultPrevented).toBe(false);
      expect(meta("A")?.status).toBe("open");
    }
    expect(order()).toEqual(["A", "B", "C"]);
    expect(meta("B")).toBeUndefined();
  });

  test("browser shortcuts stay free", () => {
    expect(press("ArrowLeft", { altKey: true }).defaultPrevented).toBe(false);
    expect(press("t", { metaKey: true }).defaultPrevented).toBe(false);
    expect(press("x", { ctrlKey: true }).defaultPrevented).toBe(false);
    expect(press("T", { shiftKey: true }).defaultPrevented).toBe(false);
    expect(order()).toEqual(["A", "B", "C"]);
    expect(meta("B")).toBeUndefined();
  });
});
