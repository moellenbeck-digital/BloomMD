import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { Window } from "happy-dom";
import type { Root } from "react-dom/client";
import { parseFile } from "@bloommd/core/browser";

/** Ticket #1267, marker @t1267: node and task commands in the palette. */
const actEnvironment = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
const DOM_GLOBALS = ["window", "document", "navigator", "HTMLElement", "HTMLInputElement", "KeyboardEvent", "localStorage", "Event", "CustomEvent", "requestAnimationFrame"];
const globalsBefore = Object.fromEntries(DOM_GLOBALS.map((key) => [key, (globalThis as Record<string, unknown>)[key]]));
const win = new Window({ url: "https://bloommd.test/app" });
for (const key of DOM_GLOBALS.slice(0, -1)) (globalThis as Record<string, unknown>)[key] = key === "window" ? win : (win as unknown as Record<string, unknown>)[key];
globalThis.requestAnimationFrame = ((callback: FrameRequestCallback) => setTimeout(() => callback(Date.now()), 0) as unknown as number) as typeof requestAnimationFrame;

const React = await import("react");
const { act } = React;
const { createRoot } = await import("react-dom/client");
const { LocaleProvider } = await import("../i18n/LocaleContext");
const { useMindMapStore } = await import("../hooks/useMindMapStore");
const { CommandPalette } = await import("./CommandPalette");

const store = () => useMindMapStore.getState();
const id = (title: string) => [...store().document!.nodes.values()].find((node) => node.title === title)!.id;
const meta = (title: string) => store().document!.nodes.get(id(title))!.metadata;

describe("command palette: node commands @t1267", () => {
  let root: Root | null = null;
  let container: HTMLDivElement;
  let closed = 0;
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    actEnvironment.IS_REACT_ACT_ENVIRONMENT = true;
    closed = 0;
    globalThis.fetch = (async () => ({ ok: true, json: async () => ({ files: [] }) })) as unknown as typeof fetch;
    store().setDocument(parseFile("test.md", "# Root\n\n## A\n\n## B\n\n## C\n"));
    store().setSelectedNodeId(id("B"));
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await new Promise((resolve) => setTimeout(resolve, 80));
    act(() => root?.unmount());
    root = null;
    document.body.innerHTML = "";
    globalThis.fetch = originalFetch;
    store().setDocument(null);
    useMindMapStore.setState({ canvasMode: "map" });
    actEnvironment.IS_REACT_ACT_ENVIRONMENT = false;
  });

  async function open(props: { nodesOnly?: boolean; locale?: "de" | "en" } = {}) {
    await act(async () => {
      root!.render(
        <LocaleProvider initialLocale={props.locale ?? "de"}>
          <CommandPalette open nodesOnly={props.nodesOnly} initialScope={props.nodesOnly ? "nodes" : "all"} onClose={() => { closed += 1; }} onNew={() => undefined} onSave={() => undefined} onImport={() => undefined} onExport={() => undefined} onReload={() => undefined} />
        </LocaleProvider>,
      );
    });
  }

  const commands = () => [...container.querySelectorAll<HTMLElement>("[data-command-id^='node-cmd-']")].map((element) => element.dataset.commandId!.replace("node-cmd-", ""));
  const command = (name: string) => container.querySelector<HTMLButtonElement>(`[data-command-id='node-cmd-${name}']`)!;
  const run = async (name: string) => { await act(async () => { command(name).click(); }); };

  test("a topic offers make-task and the possible moves", async () => {
    await open();
    expect(commands()).toEqual(["make-task", "move-up", "move-down", "move-indent"]);
  });

  test("a task offers the statuses, marks the current one and edits due/assignee", async () => {
    store().setTaskStatus([id("B")], "make-task");
    await open();
    expect(commands()).toEqual(["status-open", "status-in_progress", "status-blocked", "status-done", "move-up", "move-down", "move-indent", "edit-task"]);
    expect(command("status-open").querySelector("[data-testid='command-current']")).not.toBeNull();
    expect(command("status-done").querySelector("[data-testid='command-current']")).toBeNull();
    await run("status-done");
    expect(meta("B")?.status).toBe("done");
    expect(closed).toBe(1);
  });

  test("a status applies to the three selected nodes", async () => {
    store().setTaskStatus([id("A"), id("B"), id("C")], "make-task");
    store().setSelectedNodeIds([id("A"), id("B"), id("C")]);
    await open();
    expect(commands()).toEqual(["status-open", "status-in_progress", "status-blocked", "status-done"]);
    await run("status-in_progress");
    expect(["A", "B", "C"].map((title) => meta(title)?.status)).toEqual(["in_progress", "in_progress", "in_progress"]);
  });

  test("a move command moves and closes", async () => {
    await open();
    await run("move-up");
    expect(store().document!.nodes.get(store().document!.rootId)!.children[0]).toBe(id("B"));
    expect(closed).toBe(1);
  });

  test("due/assignee opens the panel", async () => {
    store().setTaskStatus([id("B")], "make-task");
    store().setEditorVisible(false);
    await open();
    await run("edit-task");
    expect(store().editorVisible).toBe(true);
  });

  test("nothing without a selection, read-only or outside the map view", async () => {
    store().setSelectedNodeId(null);
    await open();
    expect(commands()).toEqual([]);
    await act(async () => { store().setSelectedNodeId(id("B")); useMindMapStore.setState({ readOnly: true }); });
    expect(commands()).toEqual([]);
    await act(async () => { useMindMapStore.setState({ readOnly: false, canvasMode: "outline" }); });
    expect(commands()).toEqual([]);
  });

  test("nodes-only palette (mobile): commands after the hits", async () => {
    await open({ nodesOnly: true, locale: "en" });
    expect(commands()).toContain("make-task");
    const input = container.querySelector<HTMLInputElement>("[data-testid='command-palette-input']")!;
    await act(async () => {
      input.dispatchEvent(new window.Event("focusin", { bubbles: true }) as unknown as Event);
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "a");
      for (const type of ["input", "keyup"]) input.dispatchEvent(new window.Event(type, { bubbles: true }) as unknown as Event);
    });
    const rows = [...container.querySelectorAll<HTMLElement>("[role='option']")].map((row) => row.dataset.commandId!);
    expect(rows[0]).toBe(`node-${id("A")}`);
    expect(rows.at(-1)).toStartWith("node-cmd-");
  });
});

afterAll(() => {
  for (const key of DOM_GLOBALS) {
    if (globalsBefore[key] === undefined) delete (globalThis as Record<string, unknown>)[key];
    else (globalThis as Record<string, unknown>)[key] = globalsBefore[key];
  }
});
