import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { act } from "preact/test-utils";
import { createCanvasMount, type CanvasHeading, type CanvasMount, type CanvasProps } from "./canvas";
import type { CrossMapView } from "./cross-map-target";
import { installCanvasDom, resetPane } from "../scripts/canvas-test-env";

/**
 * Ticket #882: a relation into another note is shown as a marker on the node and as an entry in "Connections"
 * (title, note, click), instead of "Unresolved: …". Display only: nothing is written.
 */

const heading = (id: string, parentId: string | null, title: string, extra: Partial<CanvasHeading> = {}): CanvasHeading => ({
  id, parentId, level: parentId ? 2 : 1, title, content: "", children: [], kind: "heading", ...extra,
});

const headings = (relation = "Arbeit/Ziel.md#erg01") => {
  const list = [
    heading("r", null, "Map"),
    heading("a", "r", "Alpha", { metadata: { kind: "topic", relations: [{ target: relation, label: "liefert" }] } }),
    heading("b", "r", "Beta"),
  ];
  list[0]!.children = ["a", "b"];
  return list;
};

const calls: Array<[string, ...unknown[]]> = [];
const views: Record<string, CrossMapView> = {
  "Arbeit/Ziel.md#erg01": { resolution: { state: "ok", path: "Arbeit/Ziel.md", nodeId: "erg01", title: "Ergebnis" }, mapTitle: "Das Ziel" },
  "Arbeit/Ziel.md#weg": { resolution: { state: "missing" } },
  "Privat/Geheim.md#x1": { resolution: { state: "unavailable" } },
  "Note.md#b": { resolution: { state: "ok", path: "Note.md", nodeId: "b", title: "Beta" }, mapTitle: "Note" },
};
const actions = new Proxy({}, {
  get: (_target, name) => {
    if (name === "resolveCrossMapTarget") return (target: { path: string; nodeId: string }) => Promise.resolve(views[`${target.path}#${target.nodeId}`] ?? { resolution: { state: "missing" } });
    if (name === "openMapNode") return (...args: unknown[]) => { calls.push(["openMapNode", ...args]); };
    if (name === "persistLayout" || name === "reloadNote") return name === "persistLayout" ? () => {} : undefined;
    return (...args: unknown[]) => { calls.push([String(name), ...args]); return Promise.resolve(null); };
  },
}) as unknown as CanvasProps["actions"];

function props(overrides: Partial<CanvasProps> = {}): CanvasProps {
  return {
    filePath: "Note.md", headings: headings(), rootId: "r", files: [{ path: "Note.md", title: "Note" }], resources: [], backlinks: [],
    layout: { positions: {}, collapsed: [] }, canUndo: false, canRedo: false, showNodeContent: true, actions,
    initialSelection: "a", initialEditor: true, ...overrides,
  };
}

const wait = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));
let container: HTMLElement;
let mount: CanvasMount | null = null;
beforeAll(installCanvasDom);
afterEach(() => {
  act(() => mount?.unmount());
  mount = null;
  container?.remove();
  calls.length = 0;
  resetPane();
});

async function show(next: CanvasProps) {
  container ??= document.createElement("div");
  if (!container.isConnected) document.body.appendChild(container);
  mount ??= createCanvasMount(container);
  act(() => mount!.render(next));
  await act(() => wait(120));
}

const entries = () => [...container.querySelectorAll<HTMLElement>(".bloommd-cross-map-relation")];
const markers = () => [...container.querySelectorAll<HTMLElement>('[data-testid="node-cross-map-marker"]')];

describe("canvas: relation into another note", () => {
  test("the node carries a marker with the number of such relations, others do not", async () => {
    await show(props());
    expect(markers()).toHaveLength(1);
    expect(markers()[0]!.textContent).toBe("1");
    expect(markers()[0]!.closest("[data-id]")?.getAttribute("data-id")).toBe("a");
  });

  test("the marker raises no warning, with or without backlink mode", async () => {
    await show(props({ layout: { positions: {}, collapsed: [], backlinks: true }, linkResolver: { notePath: "Note.md", resolve: () => null } }));
    expect(container.querySelectorAll(".bloommd-backlink-warning")).toHaveLength(0);
  });

  test("Connections shows the target's title and the note instead of Unresolved", async () => {
    await show(props());
    expect(entries()).toHaveLength(1);
    expect(entries()[0]!.textContent).toContain("Ergebnis");
    expect(entries()[0]!.textContent).toContain("from Das Ziel");
    expect(entries()[0]!.textContent).toContain("liefert");
    expect(container.textContent).not.toContain("Unresolved");
    expect(entries()[0]!.querySelector("input, .bloommd-icon-control")).toBeNull();
  });

  test("the entry is in German for a German interface", async () => {
    await show(props({ locale: "de" }));
    expect(entries()[0]!.textContent).toContain("aus Das Ziel");
    expect(markers()[0]!.getAttribute("title")).toBe("1 Verweis(e) in andere Notizen");
  });

  test("a click opens the target note at the node", async () => {
    await show(props());
    act(() => entries()[0]!.querySelector<HTMLButtonElement>("button.bloommd-cross-map-open")!.click());
    await act(() => wait(20));
    expect(calls).toEqual([["openMapNode", "Arbeit/Ziel.md", "erg01"]]);
  });

  test("a target in this very note only focuses the node, no other note is opened", async () => {
    await show(props({ headings: headings("Note.md#b") }));
    act(() => entries()[0]!.querySelector<HTMLButtonElement>("button.bloommd-cross-map-open")!.click());
    await act(() => wait(40));
    expect(calls.filter(([name]) => name === "openMapNode")).toEqual([]);
  });

  test("a target that is gone says Target missing and cannot be clicked", async () => {
    await show(props({ headings: headings("Arbeit/Ziel.md#weg"), locale: "de" }));
    expect(entries()[0]!.dataset.state).toBe("missing");
    expect(entries()[0]!.textContent).toContain("Ziel fehlt");
    expect(entries()[0]!.querySelector("button")).toBeNull();
    act(() => entries()[0]!.click());
    await act(() => wait(20));
    expect(calls).toEqual([]);
  });

  test("a note that cannot be read is not available and shows no title", async () => {
    await show(props({ headings: headings("Privat/Geheim.md#x1"), locale: "de" }));
    expect(entries()[0]!.dataset.state).toBe("unavailable");
    expect(entries()[0]!.textContent).toContain("nicht verfügbar");
    expect(entries()[0]!.textContent).not.toContain("Geheim");
    expect(entries()[0]!.querySelector("button")).toBeNull();
  });

  test("a relation to a node of the same note keeps its row with label field and remove button", async () => {
    const list = headings("b");
    await show(props({ headings: list }));
    expect(entries()).toHaveLength(0);
    expect(container.querySelector(".bloommd-relation-list input")).not.toBeNull();
    expect(markers()).toHaveLength(0);
  });
});
