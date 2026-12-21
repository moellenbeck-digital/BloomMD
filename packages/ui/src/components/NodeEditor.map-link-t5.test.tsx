import { afterAll, afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { Window } from "happy-dom";
import type { Root } from "react-dom/client";
import { parseFile } from "@bloommd/core/browser";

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
const { useMindMapStore } = await import("../hooks/useMindMapStore");
const { NodeEditor } = await import("./NodeEditor");
const { PlatformProvider } = await import("../platform/PlatformContext");


const SOURCE = [
  "# Quelle <!-- bloommd:id=q-root -->",
  "",
  "## Karte <!-- bloommd:id=q-karte -->",
  "",
  "[[nachbar.md]]",
  "[[nachbar.md#n-ziel|Ziel]]",
  "[[#q-andere|Innerhalb]]",
  "",
  "## Andere <!-- bloommd:id=q-andere -->",
  "",
].join("\n");
const NACHBAR = [
  "---",
  "title: Nachbar",
  "---",
  "",
  "# Nachbar <!-- bloommd:id=n-root -->",
  "",
  "## Ziel <!-- bloommd:id=n-ziel -->",
  "",
].join("\n");

// Cloud maps (#560): the API stores no `bloommd:id` comments, so node IDs are derived and only a heading anchor can name the target.
const CLOUD_SOURCE = SOURCE.replace(/ <!-- bloommd:id=[^>]*-->/g, "").replace("#n-ziel|Ziel", "#Ziel|Ziel").replace("[[#q-andere|Innerhalb]]", "[[#Andere|Innerhalb]]");
const CLOUD_NACHBAR = NACHBAR.replace(/ <!-- bloommd:id=[^>]*-->/g, "");

describe("node panel: map-link card to another map (#5)", () => {
  let root: Root | null = null;
  let container: HTMLDivElement;
  let reads: string[];
  let sourceMd = SOURCE;
  let nachbarMd = NACHBAR;

  beforeEach(() => {
    actEnvironment.IS_REACT_ACT_ENVIRONMENT = true;
    reads = [];
    sourceMd = SOURCE;
    nachbarMd = NACHBAR;
    useMindMapStore.getState().setDocument(parseFile("quelle.md", SOURCE));
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root?.unmount());
    root = null;
    document.body.innerHTML = "";
    useMindMapStore.getState().setDocument(null);
    actEnvironment.IS_REACT_ACT_ENVIRONMENT = false;
  });

  const adapter = () => ({
    files: {
      list: async () => ["quelle.md", "nachbar.md"].map((filename) => ({ filename, frontmatter: parseFile(filename, "# x\n").frontmatter })),
      read: async (filename: string) => {
        reads.push(filename);
        return parseFile(filename, filename === "nachbar.md" ? nachbarMd : sourceMd);
      },
      create: async () => {},
      write: async () => ({}),
      remove: async () => {},
      rename: async (_from: string, to: string) => ({ filename: to }),
    },
    api: { linkPreview: async () => ({}) },
  });

  async function openCards() {
    useMindMapStore.getState().setSelectedNodeId("q-karte");
    await act(async () => {
      root!.render(
        <LocaleProvider initialLocale="de">
          <PlatformProvider adapter={adapter()}>
            <NodeEditor />
          </PlatformProvider>
        </LocaleProvider>,
      );
    });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 30)); });
  }

  const cards = () => [...container.querySelectorAll<HTMLElement>("[data-testid='map-link-resource']")];
  const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 30)); });

  test("a link with an anchor opens the other map and selects the target node", async () => {
    await openCards();
    expect(cards()).toHaveLength(3);
    await act(async () => { cards()[1]!.click(); });
    await settle();
    const state = useMindMapStore.getState();
    expect(state.document?.filePath).toBe("nachbar.md");
    expect(state.selectedNodeId).toBe("n-ziel");
    expect(state.selectedNodeIds).toEqual(["n-ziel"]);
  });

  test("a cloud map without stored IDs: a heading anchor selects the target node", async () => {
    sourceMd = CLOUD_SOURCE;
    nachbarMd = CLOUD_NACHBAR;
    useMindMapStore.getState().setDocument(parseFile("quelle.md", CLOUD_SOURCE));
    const karte = [...useMindMapStore.getState().document!.nodes.values()].find((node) => node.title === "Karte")!;
    useMindMapStore.getState().setSelectedNodeId(karte.id);
    await act(async () => {
      root!.render(
        <LocaleProvider initialLocale="de">
          <PlatformProvider adapter={adapter()}>
            <NodeEditor />
          </PlatformProvider>
        </LocaleProvider>,
      );
    });
    await settle();
    expect(container.querySelector("[data-testid='broken-map-link']")).toBeNull();
    expect(cards()).toHaveLength(3);
    await act(async () => { cards()[1]!.click(); });
    await settle();
    const state = useMindMapStore.getState();
    expect(state.document?.filePath).toBe("nachbar.md");
    const ziel = [...state.document!.nodes.values()].find((node) => node.title === "Ziel")!;
    expect(ziel.id).not.toBe("n-ziel");
    expect(state.selectedNodeId).toBe(ziel.id);
  });

  test("the target is selected as soon as the new document is active, not after a timer", async () => {
    await openCards();
    // No wait after the click: a selection that only arrives from a setTimeout would still be the root here.
    await act(async () => { cards()[1]!.click(); });
    const state = useMindMapStore.getState();
    expect(state.document?.filePath).toBe("nachbar.md");
    expect(state.selectedNodeId).toBe("n-ziel");
  });

  test("a link to a map without an anchor opens it with the root selected", async () => {
    await openCards();
    await act(async () => { cards()[0]!.click(); });
    await settle();
    const state = useMindMapStore.getState();
    expect(state.document?.filePath).toBe("nachbar.md");
    expect(state.selectedNodeId).toBe("n-root");
  });

  test("a link to a node of the same map only moves the selection", async () => {
    await openCards();
    await act(async () => { cards()[2]!.click(); });
    await settle();
    const state = useMindMapStore.getState();
    expect(state.document?.filePath).toBe("quelle.md");
    expect(state.selectedNodeId).toBe("q-andere");
  });

  test("a map name without an anchor is not marked as broken", async () => {
    await openCards();
    expect(container.querySelector("[data-testid='broken-map-link']")).toBeNull();
  });

  test("a host that takes over the switch gets the file and the link, and the panel loads nothing itself", async () => {
    await openCards();
    const requests: Array<{ file: string; targetNodeId: string | null }> = [];
    const onRequest = (event: Event) => {
      const { file, link } = (event as CustomEvent<{ file: string; link: { targetNodeId: string | null } }>).detail;
      requests.push({ file, targetNodeId: link.targetNodeId });
      event.preventDefault();
    };
    window.addEventListener("bloommd:open-map-link", onRequest);
    try {
      const readsBefore = reads.length;
      await act(async () => { cards()[1]!.click(); });
      await settle();
      expect(requests).toEqual([{ file: "nachbar.md", targetNodeId: "n-ziel" }]);
      expect(reads.length).toBe(readsBefore);
      expect(useMindMapStore.getState().document?.filePath).toBe("quelle.md");
    } finally {
      window.removeEventListener("bloommd:open-map-link", onRequest);
    }
  });
});
