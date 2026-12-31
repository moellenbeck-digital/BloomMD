import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import type { ReactNode } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import type { Node } from "@xyflow/react";
import { installDom } from "./test-dom";

const flow = { transform: [0, 0, 0.2] as [number, number, number] };
let exporting = false;
mock.module("@xyflow/react", () => ({
  useStore: <T,>(select: (state: typeof flow) => T) => select(flow),
  useStoreApi: () => ({ getState: () => ({}) }),
  useReactFlow: () => ({}),
  ViewportPortal: ({ children }: { children: ReactNode }) => <>{children}</>,
}));
mock.module("../hooks/useMindMapStore", () => ({
  useMindMapStore: <T,>(select: (state: { exportRenderAll: boolean }) => T) => select({ exportRenderAll: exporting }),
}));
const { OverviewLabels } = await import("./OverviewLabels");

const nodes: Node[] = [{ id: "root", position: { x: 0, y: 0 }, data: { label: "Root", level: 1 } }];
let root: Root;
let container: HTMLElement;
const show = () => flushSync(() => root.render(<OverviewLabels nodes={nodes} />));

beforeEach(() => {
  installDom();
  flow.transform = [0, 0, 0.2];
  exporting = false;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  flushSync(() => root.unmount());
  container.remove();
});

test("writes the titles in the overview, at the inverse of the zoom (#1268)", () => {
  show();
  expect(container.textContent).toBe("Root");
  expect(container.querySelector<HTMLElement>('[data-testid="overview-label"]')!.style.transform).toContain("scale(5)");
});

test("an export has no overview labels (#1268)", () => {
  exporting = true;
  show();
  expect(container.innerHTML).toBe("");
});

test("no overview labels at a readable zoom (#1268)", () => {
  flow.transform = [0, 0, 0.8];
  show();
  expect(container.innerHTML).toBe("");
});
