import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import type { MouseEvent as ReactMouseEvent } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import type { Node } from "@xyflow/react";
import { parseFile } from "@bloommd/core/browser";
import { installDom } from "../components/test-dom";

let jumps = 0;
const flow = {
  getViewport: () => ({ x: 0, y: 0, zoom: 0.2 }),
  setCenter: async () => { jumps += 1; return true; },
  // The tests pass flow coordinates as client coordinates.
  screenToFlowPosition: (point: { x: number; y: number }) => point,
};
mock.module("@xyflow/react", () => ({
  useReactFlow: () => flow,
  useStoreApi: () => ({ getState: () => ({ addSelectedNodes: () => {} }) }),
}));
const { useOverviewZoom } = await import("./useOverviewZoom");
const { useKeyboardShortcuts } = await import("./useKeyboardShortcuts");
const { useMindMapStore } = await import("./useMindMapStore");

const nodes: Node[] = [{ id: "root", position: { x: 0, y: 0 }, data: { label: "Root", level: 1 } }];
/** A point on the label of the root, which lies above the node. */
const ON_LABEL = { clientX: 10, clientY: -50 };
let api: ReturnType<typeof useOverviewZoom>;
let root: Root;

function Probe() {
  api = useOverviewZoom(nodes, "doc");
  return null;
}

/** A target on the canvas pane, optionally inside a node (`nodeClass`) and on a button of that node. */
function target({ nodeClass, button }: { nodeClass?: string; button?: boolean } = {}) {
  const pane = document.createElement("div");
  pane.className = "react-flow__pane";
  let element: HTMLElement = pane;
  if (nodeClass !== undefined) {
    element = pane.appendChild(document.createElement("div"));
    element.className = `react-flow__node ${nodeClass}`;
    element.setAttribute("data-id", "other");
  }
  if (button) element = element.appendChild(document.createElement("button"));
  return element;
}

const click = (element: HTMLElement, detail = 1, later = 0) =>
  ({ target: element, detail, timeStamp: performance.now() + later, stopPropagation: () => {}, ...ON_LABEL }) as unknown as ReactMouseEvent;
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

beforeEach(() => {
  installDom();
  jumps = 0;
  root = createRoot(document.createElement("div"));
  flushSync(() => root.render(<Probe />));
});
afterEach(() => {
  api.cancel();
  flushSync(() => root.unmount());
});

test("a click on a label over another node goes to the labelled node (#1268)", () => {
  expect(api.onLabelClick(click(target()))).toBe("root");
  expect(api.onLabelClick(click(target({ nodeClass: "" })))).toBe("root");
});

test("a selected node lies above the labels and keeps its click (#1268)", () => {
  expect(api.onLabelClick(click(target({ nodeClass: "selected" })))).toBeNull();
});

test("a button pressed with the keyboard has no position and hits no label (#1268)", () => {
  expect(api.onLabelClick(click(target({ nodeClass: "", button: true }), 0))).toBeNull();
});

test("the jump waits for the second click of a slow double click (#1268)", async () => {
  api.onLabelClick(click(target()));
  await wait(420);
  expect(jumps, "nothing has moved 420 ms after the first click").toBe(0);
  await wait(200);
  expect(jumps).toBe(1);
});

// A mouse counts the second click as `detail` 2; a double tap may report 1 or 2.
for (const detail of [2, 1]) {
  test(`a double click on a label zooms, the second click with detail ${detail} (#1268)`, async () => {
    api.onLabelClick(click(target()));
    api.cancel(); // the second pointerdown
    expect(api.onLabelClick(click(target(), detail))).toBe("root");
    await wait(600);
    expect(jumps).toBe(1);
  });
}

// The first tap selects the labelled node, and the touch area of its expand button reaches under the label.
test("the second tap of a double tap stays on the label although its node is selected now (#1268)", async () => {
  api.onLabelClick(click(target()));
  api.cancel();
  expect(api.onLabelClick(click(target({ nodeClass: "selected", button: true }), 1))).toBe("root");
  await wait(600);
  expect(jumps).toBe(1);
});

test("after the double click time a selected node keeps its click again (#1268)", () => {
  api.onLabelClick(click(target()));
  expect(api.onLabelClick(click(target({ nodeClass: "selected", button: true }), 1, 600))).toBeNull();
});

const noop = () => {};
const actions = {
  onNew: noop, onImport: noop, onExport: noop, onSave: noop, onReload: noop,
  onToggleFileBrowser: noop, onToggleCommandPalette: noop, onToggleHelp: noop,
};

/** The hook next to the real shortcuts, which stop many keys in the capture phase of `window`. */
function ShortcutProbe() {
  useKeyboardShortcuts(actions);
  api = useOverviewZoom(nodes, "doc");
  return <div id="mindmap-canvas" tabIndex={-1} />;
}

for (const key of ["ArrowDown", "Delete"]) {
  for (const focus of ["canvas", "body"]) {
    test(`${key} on the ${focus} drops the waiting jump, although the shortcut stops the event (#1268)`, async () => {
      const doc = parseFile("test.md", "# Root\n\n## First\n\n## Second\n");
      const first = doc.nodes.get(doc.rootId)!.children[0]!;
      useMindMapStore.setState({ document: doc, selectedNodeId: first, selectedNodeIds: [first], readOnly: false, canvasMode: "map" });
      const container = document.body.appendChild(document.createElement("div"));
      const shortcuts = createRoot(container);
      flushSync(() => shortcuts.render(<ShortcutProbe />));
      const canvas = container.querySelector<HTMLElement>("#mindmap-canvas")!;

      api.onLabelClick(click(target()));
      const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
      (focus === "canvas" ? canvas : document.body).dispatchEvent(event);
      expect(event.defaultPrevented, "the shortcut has taken the key").toBe(true);
      await wait(600);
      expect(jumps).toBe(0);
      flushSync(() => shortcuts.unmount());
    });
  }
}

test("unmounting removes the key listener (#1268)", () => {
  const removed: unknown[] = [];
  const remove = window.removeEventListener.bind(window);
  window.removeEventListener = ((type: string, listener: EventListener, capture?: boolean) => {
    if (type === "keydown" && capture === true) removed.push(listener);
    remove(type, listener, capture);
  }) as typeof window.removeEventListener;
  flushSync(() => root.unmount());
  expect(removed).toContain(api.cancel);
});
