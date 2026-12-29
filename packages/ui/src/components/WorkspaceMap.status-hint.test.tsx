import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { createRoot, type Root } from "react-dom/client";
import { act, type ReactNode } from "react";
import { installDom } from "./test-dom";
import { useMindMapStore } from "../hooks/useMindMapStore";
import { translations } from "../i18n/translations";

mock.module("@xyflow/react", () => ({
  Background: () => null,
  Controls: () => null,
  Handle: () => null,
  Position: { Left: "left", Right: "right", Top: "top", Bottom: "bottom" },
  Panel: ({ children }: { children?: ReactNode }) => <>{children}</>,
  PanOnScrollMode: { Free: "free" },
  ReactFlowProvider: ({ children }: { children?: ReactNode }) => <>{children}</>,
  ReactFlow: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
const { WorkspaceMap } = await import("./WorkspaceMap");

let restoreDom: (() => void) | undefined;
let root: Root;

beforeEach(() => {
  restoreDom = installDom();
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(() => {
  act(() => root.unmount());
  useMindMapStore.getState().setStatusMessage(null);
  restoreDom?.();
});

const hint = () => document.querySelector('[role="status"]');
const dismissButton = () => document.querySelector<HTMLButtonElement>(`button[aria-label="${translations.de.dismissMessage}"]`);

test("@t19 the graph shows the status message with a dismiss button", () => {
  act(() => root.render(<WorkspaceMap files={[]} workspaceKey="t19-hint" />));
  expect(hint()).toBeNull();

  act(() => useMindMapStore.getState().setStatusMessage(translations.de.derivedWorkspaceSave));
  expect(hint()?.textContent).toContain(translations.de.derivedWorkspaceSave);
  expect(dismissButton()).not.toBeNull();
});

test("@t19 the dismiss button removes the hint and nothing else changes", () => {
  act(() => root.render(<WorkspaceMap files={[]} workspaceKey="t19-dismiss" />));
  act(() => useMindMapStore.getState().setStatusMessage(translations.de.derivedWorkspaceSave));

  act(() => dismissButton()!.click());

  expect(useMindMapStore.getState().statusMessage).toBeNull();
  expect(hint()).toBeNull();
});
