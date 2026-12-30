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
  { name: "date", node: "task01", key: "due", selector: "[data-testid='node-task-due']", stored: "2026-10-03", typed: "2026-11-04" },
  { name: "assignee", node: "task01", key: "assignee", selector: "[data-testid='node-task-assignee']", stored: "Ida", typed: "Ole" },
  { name: "blocked by", node: "task01", key: "blockedBy", selector: "[data-testid='node-task-blocked-by']", stored: "Unterschrift", typed: "Freigabe" },
  { name: "citation", node: "src001", key: "citation", selector: "input[data-commit-on-leave]:not([type='url'])", stored: "Seite 4", typed: "Seite 9" },
  { name: "URL", node: "src001", key: "url", selector: "[data-testid='node-url-input']", stored: "https://example.com/a", typed: "https://example.com/b" },
  { name: "target node", node: "port01", key: "targetNodeId", selector: "input[data-commit-on-leave]", stored: "abc123", typed: "def456" },
] as const;

describe("reload while a metadata field is open (#1305)", () => {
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
  });

  afterEach(() => {
    act(() => root?.unmount());
    root = null;
    document.body.innerHTML = "";
    useMindMapStore.getState().setDocument(null);
    actEnvironment.IS_REACT_ACT_ENVIRONMENT = false;
  });

  function Harness() {
    useKeepOpenFieldOnUnload();
    return <NodeEditor />;
  }

  async function open(field: (typeof FIELDS)[number]) {
    useMindMapStore.getState().setSelectedNodeId(field.node);
    root = createRoot(container);
    await act(async () => {
      root!.render(<LocaleProvider initialLocale="de"><PlatformProvider adapter={adapter}><Harness /></PlatformProvider></LocaleProvider>);
    });
    const input = container.querySelector<HTMLInputElement>(field.selector)!;
    expect(input.value).toBe(field.stored);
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

  /** True when the page asks before it goes. */
  async function reload() {
    const event = new win.Event("beforeunload", { cancelable: true }) as unknown as Event;
    await act(async () => { window.dispatchEvent(event); });
    return event.defaultPrevented;
  }

  const stored = (field: (typeof FIELDS)[number]) => useMindMapStore.getState().document!.nodes.get(field.node)!.metadata?.[field.key];

  for (const field of FIELDS) {
    test(`${field.name}: an emptied field keeps the stored value and only asks`, async () => {
      const input = await open(field);
      await type(input, "");
      expect(await reload()).toBe(true);
      expect(stored(field)).toBe(field.stored);
      expect(document.activeElement, "the field is not left").toBe(input);
    });

    test(`${field.name}: a typed value is taken over`, async () => {
      const input = await open(field);
      await type(input, field.typed);
      await reload();
      expect(stored(field)).toBe(field.typed);
    });
  }

  // What the browser reports for a date with an empty segment or for half a URL.
  test.each([FIELDS[0], FIELDS[4]])("$name: half edited input keeps the stored value and only asks", async (field) => {
    const input = await open(field);
    await type(input, field.name === "date" ? "" : "htt");
    Object.defineProperty(input, "validity", { configurable: true, value: { valid: false, badInput: field.name === "date" } });
    expect(await reload()).toBe(true);
    expect(stored(field)).toBe(field.stored);
  });

  // While the year is typed, the date field reports 0002, 0020, 0202 as complete dates.
  test("date: a half typed year does not replace the stored date", async () => {
    const field = FIELDS[0];
    const input = await open(field);
    await type(input, "0002-10-03");
    expect(await reload()).toBe(true);
    expect(stored(field)).toBe(field.stored);
  });

  // A date field with an emptied segment reports "" and validity.badInput (#1349); only a fully emptied one is "no date".
  async function leave(badInput: boolean) {
    const input = await open(FIELDS[0]);
    await type(input, "");
    Object.defineProperty(input, "validity", { configurable: true, value: { valid: !badInput, badInput } });
    await act(async () => { input.blur(); });
    return stored(FIELDS[0]);
  }

  test("date: leaving a half edited field keeps the stored date (#1349)", async () => {
    expect(await leave(true)).toBe(FIELDS[0].stored);
  });

  test("date: leaving a fully emptied field removes the date", async () => {
    expect(await leave(false)).toBeUndefined();
  });

  // @t1422 — a change from elsewhere (second device, undo) reaches the open node; leaving the field must not write the old value back.
  const changeElsewhere = (field: (typeof FIELDS)[number]) => act(async () => {
    const { document: doc, updateNodeMetadata } = useMindMapStore.getState();
    updateNodeMetadata(field.node, { ...doc!.nodes.get(field.node)!.metadata!, [field.key]: field.typed });
  });

  for (const field of FIELDS) {
    test(`@t1422 ${field.name}: the open field shows a change from elsewhere and leaving it keeps that value`, async () => {
      const input = await open(field);
      await changeElsewhere(field);
      const shown = input.value;
      await act(async () => { input.blur(); });
      expect(stored(field)).toBe(field.typed);
      expect(shown).toBe(field.typed);
    });
  }

  test("@t1422 date: what is being typed stays when a change from elsewhere arrives", async () => {
    const input = await open(FIELDS[0]);
    await type(input, "2027-03-03");
    await changeElsewhere(FIELDS[0]);
    expect(input.value).toBe("2027-03-03");
    await act(async () => { input.blur(); });
    expect(stored(FIELDS[0])).toBe("2027-03-03");
  });

  test("@t1422 date: a later change from elsewhere is followed after an own entry", async () => {
    const input = await open(FIELDS[0]);
    await type(input, "2027-03-03");
    await act(async () => { input.blur(); });
    await changeElsewhere(FIELDS[0]);
    expect(input.value).toBe(FIELDS[0].typed);
    await act(async () => { input.focus(); });
    await act(async () => { input.blur(); });
    expect(stored(FIELDS[0])).toBe(FIELDS[0].typed);
  });

  test("@t1422 date: a half typed date is not replaced by a change from elsewhere", async () => {
    const input = await open(FIELDS[0]);
    await type(input, "");
    Object.defineProperty(input, "validity", { configurable: true, value: { valid: false, badInput: true } });
    await changeElsewhere(FIELDS[0]);
    expect(input.value).toBe("");
    await act(async () => { input.blur(); });
    expect(stored(FIELDS[0])).toBe(FIELDS[0].typed);
  });

  async function setBadInput(input: HTMLInputElement, badInput: boolean) {
    Object.defineProperty(input, "validity", { configurable: true, value: { valid: !badInput, badInput } });
  }
  const press = (input: HTMLInputElement, key: string) => act(async () => {
    input.dispatchEvent(new win.KeyboardEvent("keydown", { key, bubbles: true }) as unknown as Event);
  });
  const EMPTY_DATE = { ...FIELDS[0], node: "task02", stored: "" } as unknown as (typeof FIELDS)[number];

  test("@t1422 empty date: a half typed day is not replaced by a change from elsewhere", async () => {
    const input = await open(EMPTY_DATE);
    await setBadInput(input, true);
    await changeElsewhere(EMPTY_DATE);
    expect(input.value).toBe("");
  });

  test("@t1422 empty date: deleting the half typed day and leaving keeps the date set elsewhere", async () => {
    const input = await open(EMPTY_DATE);
    await setBadInput(input, true);
    await changeElsewhere(EMPTY_DATE);
    await setBadInput(input, false);
    await act(async () => { input.blur(); });
    expect(stored(EMPTY_DATE)).toBe(FIELDS[0].typed);
    expect(input.value).toBe(FIELDS[0].typed);
  });

  // A first digit can leave the value as it was (day "1" of 01, meant as 15).
  test("@t1422 date: a change from elsewhere between two digits does not mix into the entry", async () => {
    const input = await open(FIELDS[0]);
    await press(input, "1");
    await changeElsewhere(FIELDS[0]);
    expect(input.value).toBe(FIELDS[0].stored);
    await press(input, "5");
    await type(input, "2026-10-15");
    await act(async () => { input.blur(); });
    expect(stored(FIELDS[0])).toBe("2026-10-15");
  });

  test("@t1422 date: after a digit without a new value, leaving shows the date from elsewhere", async () => {
    const input = await open(FIELDS[0]);
    await press(input, "1");
    await changeElsewhere(FIELDS[0]);
    await act(async () => { input.blur(); });
    expect(stored(FIELDS[0])).toBe(FIELDS[0].typed);
    expect(input.value).toBe(FIELDS[0].typed);
  });

  test("@t1422 date: the Tab key does not stop the field from following", async () => {
    const input = await open(FIELDS[0]);
    await press(input, "Tab");
    await changeElsewhere(FIELDS[0]);
    expect(input.value).toBe(FIELDS[0].typed);
  });

  test("@t1422 portal map: a later change from elsewhere is followed after an own choice", async () => {
    const list = adapter.files.list;
    adapter.files.list = (async () => [{ filename: "ziel.md", frontmatter: { title: "Ziel" } }]) as unknown as typeof list;
    useMindMapStore.getState().setSelectedNodeId("port01");
    root = createRoot(container);
    await act(async () => {
      root!.render(<LocaleProvider initialLocale="de"><PlatformProvider adapter={adapter}><Harness /></PlatformProvider></LocaleProvider>);
    });
    const select = container.querySelector<HTMLSelectElement>("[data-testid='node-portal-map-select']")!;
    const set = (file: string) => act(async () => {
      const { document: doc, updateNodeMetadata } = useMindMapStore.getState();
      updateNodeMetadata("port01", { ...doc!.nodes.get("port01")!.metadata!, file });
    });
    // The user picks "no map" in the list; that is stored at once.
    const setter = Object.getOwnPropertyDescriptor(win.HTMLSelectElement.prototype, "value")!.set!;
    await act(async () => {
      setter.call(select, "");
      select.dispatchEvent(new win.Event("change", { bubbles: true }) as unknown as Event);
    });
    expect(useMindMapStore.getState().document!.nodes.get("port01")!.metadata?.file).toBe("");
    await set("ziel.md");
    adapter.files.list = list;
    expect(select.value).toBe("ziel.md");
  });
});
