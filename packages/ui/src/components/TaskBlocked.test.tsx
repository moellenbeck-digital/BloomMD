import { afterAll, afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { Window } from "happy-dom";
import type { Root } from "react-dom/client";
import { parseFile } from "@bloommd/core/browser";
import type { PlatformAdapter } from "../platform/platform-adapter";

const actEnvironment = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };

const DOM_GLOBALS = ["window", "document", "navigator", "HTMLElement", "HTMLInputElement", "HTMLTextAreaElement", "KeyboardEvent", "localStorage", "Event", "CustomEvent", "requestAnimationFrame"];
const globalsBefore = Object.fromEntries(DOM_GLOBALS.map((key) => [key, (globalThis as Record<string, unknown>)[key]]));
const win = new Window({ url: "https://bloommd.test/app" });
globalThis.window = win as unknown as Window & typeof globalThis.window;
globalThis.document = win.document as unknown as Document;
globalThis.navigator = win.navigator as unknown as Navigator;
globalThis.HTMLElement = win.HTMLElement as unknown as typeof HTMLElement;
globalThis.localStorage = win.localStorage as unknown as Storage;
globalThis.Event = win.Event as unknown as typeof Event;
globalThis.CustomEvent = win.CustomEvent as unknown as typeof CustomEvent;

// The rich-text editor is not what is tested here, and its bundle does not load outside a browser.
mock.module("@mdxeditor/editor", () => {
  const plugin = () => ({});
  const nothing = () => null;
  return {
    MDXEditor: nothing,
    headingsPlugin: plugin,
    listsPlugin: plugin,
    quotePlugin: plugin,
    thematicBreakPlugin: plugin,
    markdownShortcutPlugin: plugin,
    tablePlugin: plugin,
    codeBlockPlugin: plugin,
    codeMirrorPlugin: plugin,
    imagePlugin: plugin,
    linkPlugin: plugin,
    linkDialogPlugin: plugin,
    toolbarPlugin: plugin,
    BoldItalicUnderlineToggles: nothing,
    ListsToggle: nothing,
    BlockTypeSelect: nothing,
    CreateLink: nothing,
    InsertTable: nothing,
    InsertCodeBlock: nothing,
    InsertImage: nothing,
    useCodeBlockEditorContext: () => ({ setCode: () => {} }),
  };
});

const React = await import("react");
const { act } = React;
const { createRoot } = await import("react-dom/client");
const { LocaleProvider } = await import("../i18n/LocaleContext");
const { PlatformProvider } = await import("../platform/PlatformContext");
const { useMindMapStore } = await import("../hooks/useMindMapStore");
const { NodeEditor } = await import("./NodeEditor");
const { MindMapNode } = await import("./MindMapNode");
const { ReactFlowProvider } = await import("@xyflow/react");

const meta = (value: Record<string, string>) => `<!-- bloommd:meta=${JSON.stringify({ kind: "task", ...value })} -->`;
const MAP = [
  "# Plan <!-- bloommd:id=root01 -->",
  "",
  `## Antrag <!-- bloommd:id=antrag --> ${meta({ status: "blocked", blockedBy: "unter1" })}`,
  "",
  `## Unterschrift <!-- bloommd:id=unter1 --> ${meta({ status: "open" })}`,
  "",
].join("\n");

describe("blocked tasks in the node panel and on the node", () => {
  let root: Root | null = null;
  let container: HTMLDivElement;
  const adapter = {
    files: { list: async () => [], read: async () => { throw new Error("not used"); } },
    api: { linkPreview: async () => { throw new Error("not used"); } },
  } as unknown as PlatformAdapter;

  beforeEach(() => {
    actEnvironment.IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement("div");
    document.body.appendChild(container);
    useMindMapStore.getState().setDocument(parseFile("plan.md", MAP));
    useMindMapStore.getState().setSelectedNodeId("antrag");
    dropPosition = undefined;
  });

  afterEach(() => {
    act(() => root?.unmount());
    root = null;
    document.body.innerHTML = "";
    useMindMapStore.getState().setDocument(null);
    actEnvironment.IS_REACT_ACT_ENVIRONMENT = false;
  });

  /** Set by a test to show the drop line as while dragging over the node. */
  let dropPosition: "before" | "after" | "inside" | undefined;

  /** The panel and the selected node, fed from the store like on the canvas. */
  function Harness({ locale }: { locale: "de" | "en" }) {
    const node = useMindMapStore((state) => state.nodes.find((entry) => entry.id === "antrag"))!;
    return (
      <LocaleProvider initialLocale={locale}>
        <PlatformProvider adapter={adapter}>
          <ReactFlowProvider>
            <MindMapNode id="antrag" data={dropPosition ? { ...node.data, dropPosition } : node.data} type="mindmap" dragging={false} draggable={false} selectable isConnectable={false} deletable={false} zIndex={0} positionAbsoluteX={0} positionAbsoluteY={0} />
          </ReactFlowProvider>
          <NodeEditor />
        </PlatformProvider>
      </LocaleProvider>
    );
  }

  const flush = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
  async function mount(locale: "de" | "en" = "de") {
    root = createRoot(container);
    await act(async () => { root!.render(<Harness locale={locale} />); });
    await flush();
  }
  const query = <T extends HTMLElement>(testId: string) => container.querySelector<T>(`[data-testid='${testId}']`);
  const metadata = () => useMindMapStore.getState().document!.nodes.get("antrag")!.metadata;
  const toggle = () => container.querySelector<HTMLButtonElement>("button[aria-label='Aufgabe umschalten'], button[aria-label='Toggle task']")!;

  async function selectStatus(value: string) {
    const select = query<HTMLSelectElement>("node-task-status")!;
    await act(async () => {
      select.value = value;
      select.dispatchEvent(new win.Event("change", { bubbles: true }) as unknown as Event);
    });
    await flush();
  }

  async function enterReason(value: string) {
    const input = query<HTMLInputElement>("node-task-blocked-by")!;
    const setter = Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, "value")!.set!;
    await act(async () => {
      setter.call(input, value);
      input.dispatchEvent(new win.Event("input", { bubbles: true }) as unknown as Event);
    });
    await act(async () => { input.dispatchEvent(new win.Event("focusout", { bubbles: true }) as unknown as Event); });
    await flush();
  }

  test("shows status and reason in words, with the title of a referenced node", async () => {
    await mount();
    expect(query("node-task-blocked")!.textContent).toBe("Blockiert: Unterschrift");
    expect(query<HTMLSelectElement>("node-task-status")!.value).toBe("blocked");
    expect(query<HTMLSelectElement>("node-task-status")!.selectedOptions[0]!.textContent).toBe("Blockiert");
    expect(query<HTMLInputElement>("node-task-blocked-by")!.value).toBe("unter1");
    expect(query("node-task-blocked-by-title")!.textContent).toBe("→ Unterschrift");
  });

  // No layout engine here: the height is the same when everything in the flow of the node is the same.
  test.each([
    ["without date and person", {}],
    ["with date and a long name", { due: "2026-10-03", assignee: "Alexandra Beispiel-Mustermann und Team Nordwest" }],
  ])("the marker adds nothing to the flow of the node (%s)", async (_name, facts) => {
    const reason = "Unterschrift der Abteilungsleitung auf dem Antrag";
    await mount();
    const set = async (value: Record<string, string>) => {
      await act(async () => { useMindMapStore.getState().updateNodeMetadata("antrag", { kind: "task", ...facts, ...value }); });
      await flush();
    };
    const inFlow = () => [...container.querySelector("[data-testid='mindmap-node']")!.children]
      .filter((child) => !child.classList.contains("absolute"))
      .map((child) => `${child.tagName} ${child.getAttribute("class")} ${child.textContent}`);
    await set({ status: "open" });
    const open = inFlow();
    await set({ status: "blocked", blockedBy: reason });
    expect(inFlow()).toEqual(open);
    const marker = query("node-task-blocked")!;
    expect(marker.parentElement!.classList.contains("absolute")).toBe(true);
    expect(marker.textContent).toBe(`Blockiert: ${reason}`);
    expect(marker.getAttribute("title")).toBe(`Blockiert durch: ${reason}`);
    // Icon and word keep their size on one line; only the reason is cut.
    expect(marker.classList.contains("whitespace-nowrap")).toBe(true);
    expect(marker.querySelector("svg")!.classList.contains("shrink-0")).toBe(true);
    const [word, rest] = [...marker.querySelector(":scope > span")!.children];
    expect([word!.textContent, word!.classList.contains("shrink-0")]).toEqual(["Blockiert", true]);
    expect(rest!.classList.contains("truncate")).toBe(true);
  });

  // The layout counts every node as 44 px high: a facts row that wraps makes the node taller and overlaps its siblings.
  test("date and long name stay on one line: the name is cut, the date is whole, the title has the full name", async () => {
    const name = "Alexandra Beispiel-Mustermann und Team Nordwest";
    await mount();
    await act(async () => { useMindMapStore.getState().updateNodeMetadata("antrag", { kind: "task", status: "open", due: "2026-10-03", assignee: name }); });
    await flush();
    const facts = query("node-task-facts")!;
    expect(facts.classList.contains("flex-nowrap")).toBe(true);
    expect(facts.classList.contains("flex-wrap")).toBe(false);
    const chip = query("node-task-assignee")!;
    expect(chip.getAttribute("title")).toBe(`Verantwortlich: ${name}`);
    expect(chip.classList.contains("min-w-0")).toBe(true);
    expect(chip.classList.contains("whitespace-nowrap")).toBe(true);
    const label = [...chip.children].find((child) => child.textContent === name)!;
    expect(label.classList.contains("truncate")).toBe(true);
    expect(chip.querySelector("svg")!.classList.contains("shrink-0")).toBe(true);
    const due = facts.firstElementChild!;
    expect(due.textContent).toBe("2026-10-03");
    expect(due.classList.contains("shrink-0")).toBe(true);
    expect(due.classList.contains("whitespace-nowrap")).toBe(true);
  });

  test("a reason is stored trimmed, can be cleared, and keeps the status", async () => {
    await mount("en");
    await enterReason("  Approval from Ida ");
    expect(metadata()).toEqual({ kind: "task", status: "blocked", blockedBy: "Approval from Ida" });
    expect(query("node-task-blocked")!.textContent).toBe("Blocked: Approval from Ida");
    expect(query("node-task-blocked-by-title")).toBeNull();
    await enterReason("   ");
    expect(metadata()).toEqual({ kind: "task", status: "blocked" });
    expect(query("node-task-blocked")!.textContent).toBe("Blocked");
  });

  test("another status removes the reason, and it does not come back with blocked", async () => {
    await mount();
    await selectStatus("in_progress");
    expect(metadata()).toEqual({ kind: "task", status: "in_progress" });
    expect(query("node-task-blocked")).toBeNull();
    expect(query("node-task-blocked-by")).toBeNull();
    await selectStatus("blocked");
    expect(metadata()).toEqual({ kind: "task", status: "blocked" });
    expect(query<HTMLInputElement>("node-task-blocked-by")!.value).toBe("");
  });

  // No layout engine here: the classes are what the browser turns into hit testing and stacking.
  test("on touch the marker lets taps through to the checkbox, with the mouse it keeps its tooltip", async () => {
    await mount();
    const marker = query("node-task-blocked")!;
    expect(marker.classList.contains("pointer-events-auto")).toBe(true);
    expect(marker.classList.contains("pointer-coarse:pointer-events-none")).toBe(true);
    expect(marker.getAttribute("title")).toBe("Blockiert durch: Unterschrift");
  });

  test("the drop line below a blocked task lies over the marker and the toolbar clears it", async () => {
    dropPosition = "after";
    await mount();
    const line = query("drop-after")!;
    expect(line.classList.contains("z-10")).toBe(true);
    expect(line.classList.contains("pointer-events-none")).toBe(true);
    // The marker reaches 10px (-bottom-2.5) below the node; the toolbar starts 12px (mt-3) below it.
    expect(query("node-task-blocked")!.parentElement!.classList.contains("-bottom-2.5")).toBe(true);
    expect(query("node-action-toolbar")!.classList.contains("mt-3")).toBe(true);
  });

  test("the checkbox on the node finishes a blocked task and drops the reason", async () => {
    await mount();
    await act(async () => { toggle().click(); });
    await flush();
    expect(metadata()).toEqual({ kind: "task", status: "done" });
    expect(query("node-task-blocked")).toBeNull();
    await act(async () => { toggle().click(); });
    await flush();
    expect(metadata()).toEqual({ kind: "task", status: "open" });
  });
});
