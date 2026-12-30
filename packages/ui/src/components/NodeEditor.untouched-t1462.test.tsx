import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { Window } from "happy-dom";
import type { Root } from "react-dom/client";
import { parseFile } from "@bloommd/core/browser";
import type { PlatformAdapter } from "../platform/platform-adapter";

const actEnvironment = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };

const win = new Window({ url: "https://bloommd.test/app" });
globalThis.window = win as unknown as Window & typeof globalThis.window;
globalThis.document = win.document as unknown as Document;
globalThis.navigator = win.navigator as unknown as Navigator;
globalThis.HTMLElement = win.HTMLElement as unknown as typeof HTMLElement;
globalThis.HTMLInputElement = win.HTMLInputElement as unknown as typeof HTMLInputElement;
globalThis.localStorage = win.localStorage as unknown as Storage;
globalThis.Event = win.Event as unknown as typeof Event;
globalThis.CustomEvent = win.CustomEvent as unknown as typeof CustomEvent;

// The rich-text editor is not what is tested here, and its bundle does not load outside a browser.
mock.module("@mdxeditor/editor", () => {
  const plugin = () => ({});
  const nothing = () => null;
  return {
    MDXEditor: nothing, headingsPlugin: plugin, listsPlugin: plugin, quotePlugin: plugin, thematicBreakPlugin: plugin,
    markdownShortcutPlugin: plugin, tablePlugin: plugin, codeBlockPlugin: plugin, codeMirrorPlugin: plugin,
    imagePlugin: plugin, linkPlugin: plugin, linkDialogPlugin: plugin, toolbarPlugin: plugin,
    BoldItalicUnderlineToggles: nothing, ListsToggle: nothing, BlockTypeSelect: nothing, CreateLink: nothing,
    InsertTable: nothing, InsertCodeBlock: nothing, InsertImage: nothing,
    useCodeBlockEditorContext: () => ({ setCode: () => {} }),
  };
});

const React = await import("react");
const { act } = React;
const { createRoot } = await import("react-dom/client");
const { LocaleProvider } = await import("../i18n/LocaleContext");
const { PlatformProvider } = await import("../platform/PlatformContext");
const { useMindMapStore } = await import("../hooks/useMindMapStore");
const { useKeepOpenFieldOnUnload } = await import("../hooks/useKeepOpenFieldOnUnload");
const { NodeEditor } = await import("./NodeEditor");

const heading = (title: string, id: string, meta: Record<string, string>) => `## ${title} <!-- bloommd:id=${id} --> <!-- bloommd:meta=${JSON.stringify(meta)} -->`;
const MAP = [
  "# Plan <!-- bloommd:id=root01 -->",
  "",
  heading("Aufgabe", "task01", { kind: "task", status: "blocked", blockedBy: "Unterschrift", due: "2026-10-03", assignee: "Ida" }),
  "",
  heading("Offen", "task02", { kind: "task", status: "open" }),
  "",
  heading("Quelle", "src001", { kind: "source", citation: "Seite 4", url: "https://example.com/a" }),
  "",
  heading("Portal", "port01", { kind: "portal", file: "ziel.md", targetNodeId: "abc123" }),
  "",
].join("\n");

const FIELDS = [
  { name: "date", node: "task01", key: "due", selector: "[data-testid='node-task-due']", stored: "2026-10-03", foreign: "2026-12-24", typed: "2026-11-04" },
  { name: "assignee", node: "task01", key: "assignee", selector: "[data-testid='node-task-assignee']", stored: "Ida", foreign: "Jan", typed: "Ole" },
  { name: "blocked by", node: "task01", key: "blockedBy", selector: "[data-testid='node-task-blocked-by']", stored: "Unterschrift", foreign: "Budget", typed: "Freigabe" },
  { name: "citation", node: "src001", key: "citation", selector: "input[data-commit-on-leave]:not([type='url'])", stored: "Seite 4", foreign: "Seite 7", typed: "Seite 9" },
  { name: "URL", node: "src001", key: "url", selector: "[data-testid='node-url-input']", stored: "https://example.com/a", foreign: "https://example.com/z", typed: "https://example.com/b" },
  { name: "target node", node: "port01", key: "targetNodeId", selector: "input[data-commit-on-leave]", stored: "abc123", foreign: "zzz999", typed: "def456" },
] as const;

describe("leaving an untouched metadata field writes nothing (#1462)", () => {
  let root: Root | null = null;
  let container: HTMLDivElement;
  const original = useMindMapStore.getState().updateNodeMetadata;
  let writes: Array<[string, unknown]>;
  const adapter = {
    files: { list: async () => [], read: async () => { throw new Error("not used"); } },
    api: { linkPreview: async () => { throw new Error("not used"); } },
  } as unknown as PlatformAdapter;

  beforeEach(() => {
    actEnvironment.IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement("div");
    document.body.appendChild(container);
    useMindMapStore.getState().setDocument(parseFile("plan.md", MAP));
    writes = [];
    useMindMapStore.setState({
      updateNodeMetadata: (nodeId, metadata) => {
        writes.push([nodeId, metadata]);
        original(nodeId, metadata);
      },
    });
  });

  afterEach(() => {
    act(() => root?.unmount());
    root = null;
    document.body.innerHTML = "";
    useMindMapStore.setState({ updateNodeMetadata: original });
    useMindMapStore.getState().setDocument(null);
    actEnvironment.IS_REACT_ACT_ENVIRONMENT = false;
  });

  function Harness() {
    useKeepOpenFieldOnUnload();
    return <NodeEditor />;
  }

  async function open(nodeId: string, selector: string) {
    useMindMapStore.getState().setSelectedNodeId(nodeId);
    root = createRoot(container);
    await act(async () => {
      root!.render(<LocaleProvider initialLocale="de"><PlatformProvider adapter={adapter}><Harness /></PlatformProvider></LocaleProvider>);
    });
    const input = container.querySelector<HTMLInputElement>(selector)!;
    await act(async () => { input.focus(); });
    return input;
  }

  async function type(input: HTMLInputElement, value: string) {
    const setter = Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, "value")!.set!;
    await act(async () => {
      setter.call(input, value);
      input.dispatchEvent(new win.Event("input", { bubbles: true }) as unknown as Event);
    });
  }

  const leave = async (input: HTMLInputElement) => { await act(async () => { input.blur(); }); };
  const metadataOf = (nodeId: string) => useMindMapStore.getState().document!.nodes.get(nodeId)!.metadata as Record<string, string> | undefined;
  /** A change of someone else, written past the editor's own save path. */
  const foreignChange = async (nodeId: string, patch: Record<string, string>) => {
    await act(async () => { original(nodeId, { ...metadataOf(nodeId), ...patch } as never); });
    writes.length = 0;
  };

  for (const field of FIELDS) {
    test(`${field.name}: leaving it unchanged does not save`, async () => {
      const input = await open(field.node, field.selector);
      await leave(input);
      expect(writes).toEqual([]);
      expect(metadataOf(field.node)?.[field.key]).toBe(field.stored);
    });

    test(`${field.name}: a foreign change that arrived while the field was open survives leaving it`, async () => {
      const input = await open(field.node, field.selector);
      await foreignChange(field.node, { [field.key]: field.foreign });
      await leave(input);
      expect(writes).toEqual([]);
      expect(metadataOf(field.node)?.[field.key]).toBe(field.foreign);
      expect(input.value, "the field shows the stored value").toBe(field.foreign);
    });

    test(`${field.name}: a changed value is still saved`, async () => {
      const input = await open(field.node, field.selector);
      await type(input, field.typed);
      await leave(input);
      expect(writes).toHaveLength(1);
      expect(metadataOf(field.node)?.[field.key]).toBe(field.typed);
    });

    test(`${field.name}: a changed value is saved once, a second leave without change does not save again`, async () => {
      const input = await open(field.node, field.selector);
      await type(input, field.typed);
      await leave(input);
      await act(async () => { input.focus(); });
      await leave(input);
      expect(writes).toHaveLength(1);
    });
  }

  for (const field of FIELDS.filter((f) => f.key === "due" || f.key === "assignee" || f.key === "blockedBy")) {
    test(`${field.name}: an emptied field is still removed`, async () => {
      const input = await open(field.node, field.selector);
      await type(input, "");
      await leave(input);
      expect(writes).toHaveLength(1);
      expect(metadataOf(field.node)).not.toHaveProperty(field.key);
    });
  }

  test("empty date that is absent: leaving writes nothing", async () => {
    const input = await open("task02", "[data-testid='node-task-due']");
    expect(input.value).toBe("");
    await leave(input);
    expect(writes).toEqual([]);
  });

  test("empty assignee that is absent: leaving writes nothing, also after typing and clearing again", async () => {
    const input = await open("task02", "[data-testid='node-task-assignee']");
    await leave(input);
    await act(async () => { input.focus(); });
    await type(input, "Ole");
    await type(input, "");
    await leave(input);
    expect(writes).toEqual([]);
  });

  test("a field emptied by someone else stays removed when leaving it unchanged", async () => {
    const input = await open("task01", "[data-testid='node-task-assignee']");
    await act(async () => { const { assignee: _gone, ...rest } = metadataOf("task01")!; original("task01", rest as never); });
    writes.length = 0;
    await leave(input);
    expect(writes).toEqual([]);
    expect(metadataOf("task01")).not.toHaveProperty("assignee");
  });

  test("closing the page with an untouched field writes nothing", async () => {
    await open("task01", "[data-testid='node-task-assignee']");
    await foreignChange("task01", { assignee: "Jan" });
    await act(async () => { window.dispatchEvent(new win.Event("beforeunload", { cancelable: true }) as unknown as Event); });
    expect(writes).toEqual([]);
    expect(metadataOf("task01")?.assignee).toBe("Jan");
  });
});
