import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { createRoot, type Root } from "react-dom/client";
import { act, type ReactNode } from "react";
import { installDom } from "./test-dom";

type FlowProps = {
  fitView?: boolean;
  defaultViewport?: { x: number; y: number; zoom: number };
  onMoveEnd?: (event: unknown, viewport: { x: number; y: number; zoom: number }) => void;
};
let flowProps: FlowProps = {};
mock.module("@xyflow/react", () => ({
  Background: () => null,
  Controls: () => null,
  Handle: () => null,
  Position: { Left: "left", Right: "right", Top: "top", Bottom: "bottom" },
  Panel: ({ children }: { children?: ReactNode }) => <>{children}</>,
  PanOnScrollMode: { Free: "free" },
  ReactFlowProvider: ({ children }: { children?: ReactNode }) => <>{children}</>,
  ReactFlow: (props: FlowProps & { children?: ReactNode }) => {
    flowProps = props;
    return <div>{props.children}</div>;
  },
}));
const { WorkspaceMap } = await import("./WorkspaceMap");

let restoreDom: (() => void) | undefined;
let root: Root;

beforeEach(() => {
  restoreDom = installDom();
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  flowProps = {};
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(() => {
  act(() => root.unmount());
  restoreDom?.();
});

test("without a remembered view the map fits itself", () => {
  act(() => root.render(<WorkspaceMap files={[]} workspaceKey="t439-fit" />));
  expect(flowProps.fitView).toBe(true);
  expect(flowProps.defaultViewport).toBeUndefined();
});

test("a remembered view is restored instead of fitting again, and moves are reported", () => {
  const saved = { x: 12, y: -30, zoom: 0.4 };
  const reported: Array<{ x: number; y: number; zoom: number }> = [];
  act(() => root.render(<WorkspaceMap files={[]} workspaceKey="t439-restore" viewport={saved} onViewportChange={(view) => reported.push(view)} />));
  expect(flowProps.fitView).toBe(false);
  expect(flowProps.defaultViewport).toEqual(saved);
  const next = { x: 1, y: 2, zoom: 1.5 };
  flowProps.onMoveEnd?.(null, next);
  expect(reported).toEqual([next]);
});
