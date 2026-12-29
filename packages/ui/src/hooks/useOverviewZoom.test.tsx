import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import type { MouseEvent as ReactMouseEvent } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import type { Node } from "@xyflow/react";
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
