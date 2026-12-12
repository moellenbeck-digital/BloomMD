/** Ticket #882: a node with relations into other maps carries a marker on the map. */
import { afterEach, expect, test } from "bun:test";
import React from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { ReactFlowProvider } from "@xyflow/react";
import { parseFile } from "@bloommd/core/browser";
import { MindMapNode } from "./MindMapNode";
import { useMindMapStore } from "../hooks/useMindMapStore";
import { installDom } from "./test-dom";

let root: Root | undefined;
afterEach(() => {
  if (root) flushSync(() => root?.unmount());
  root = undefined;
  useMindMapStore.getState().setDocument(null);
});

const MAP = [
  "# Quelle <!-- bloommd:id=root01 -->",
  "",
  '## Plan <!-- bloommd:id=plan01 --> <!-- bloommd:meta={"kind":"topic","relations":[{"target":"Arbeit/Ziel.md#erg01"},{"target":"Arbeit/Ziel.md#erg02"},{"target":"offen01"}]} -->',
  "",
  '## Offen <!-- bloommd:id=offen01 --> <!-- bloommd:meta={"kind":"topic","relations":[{"target":"plan01"}]} -->',
  "",
  "## Leer <!-- bloommd:id=leer01 -->",
  "",
].join("\n");

function mount(title: string) {
  installDom();
  useMindMapStore.getState().setDocument(parseFile("Quelle.md", MAP));
  const id = [...useMindMapStore.getState().document!.nodes.values()].find((node) => node.title === title)!.id;
  const node = useMindMapStore.getState().nodes.find((entry) => entry.id === id)!;
  const container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  flushSync(() => root!.render(<ReactFlowProvider>
    <MindMapNode id={id} data={node.data} selected={false} type="mindmap" dragging={false} draggable={false} selectable isConnectable={false} deletable={false} zIndex={0} positionAbsoluteX={0} positionAbsoluteY={0} />
  </ReactFlowProvider>));
  return container;
}

test("a node with relations into other maps shows the marker with their number", () => {
  const badge = mount("Plan").querySelector<HTMLElement>("[data-testid='node-cross-map-badge']")!;
  expect(badge).not.toBeNull();
  expect(badge.textContent).toBe("2");
  expect(badge.getAttribute("aria-label")).toBe("2 Verweis(e) in andere Maps");
});

test("a relation inside the map is no cross-map reference, and a node without relation has no marker", () => {
  expect(mount("Offen").querySelector("[data-testid='node-cross-map-badge']")).toBeNull();
  flushSync(() => root?.unmount());
  root = undefined;
  expect(mount("Leer").querySelector("[data-testid='node-cross-map-badge']")).toBeNull();
});
