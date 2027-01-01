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
  "# Quelle <!-- bloommd:id=root01 -->",
  "",
  '## Plan <!-- bloommd:id=plan01 --> <!-- bloommd:meta={"kind":"topic","relations":[{"target":"Arbeit/Ziel.md#erg01","label":"liefert"}]} -->',
  "",
  '## Fehlt <!-- bloommd:id=fehlt01 --> <!-- bloommd:meta={"kind":"topic","relations":[{"target":"Arbeit/Ziel.md#weg99"}]} -->',
  "",
  '## Gesperrt <!-- bloommd:id=gesperrt01 --> <!-- bloommd:meta={"kind":"topic","relations":[{"target":"Privat/Geheim.md#x1"}]} -->',
  "",
  '## Ungeklaert <!-- bloommd:id=ungeklaert01 --> <!-- bloommd:meta={"kind":"topic","relations":[{"target":"gibt-es-nicht"}]} -->',
  "",
].join("\n");
const GOAL = ["---", "title: Ziel-Titel", "---", "", "# Ziel-Titel <!-- bloommd:id=root01 -->", "", "## Ergebnis <!-- bloommd:id=erg01 -->", ""].join("\n");

const FILES = ["Quelle.md", "Arbeit/Ziel.md", "Privat/Geheim.md"];

describe("node panel: relation into another map (#882)", () => {
  let root: Root | null = null;
  let container: HTMLDivElement;
  let reads: string[];

  beforeEach(() => {
    actEnvironment.IS_REACT_ACT_ENVIRONMENT = true;
    reads = [];
    useMindMapStore.getState().setDocument(parseFile("Quelle.md", SOURCE));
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
      list: async () => FILES.map((filename) => ({ filename, frontmatter: parseFile(filename, "# x\n").frontmatter })),
      read: async (filename: string) => {
        reads.push(filename);
        if (filename === "Privat/Geheim.md") throw new Error("403");
        return parseFile(filename, filename === "Arbeit/Ziel.md" ? GOAL : SOURCE);
      },
      create: async () => {},
      write: async () => ({}),
      remove: async () => {},
      rename: async (_from: string, to: string) => ({ filename: to }),
    },
    api: { linkPreview: async () => ({}) },
  });

  async function open(title: string) {
    const node = [...useMindMapStore.getState().document!.nodes.values()].find((entry) => entry.title === title)!;
    useMindMapStore.getState().setSelectedNodeId(node.id);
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

  const entries = () => [...container.querySelectorAll<HTMLElement>("[data-testid='node-cross-map-relation']")];

  test("shows the target node's title and its map's title, plus the label", async () => {
    await open("Plan");
    const [entry] = entries();
    expect(entries()).toHaveLength(1);
    expect(entry!.tagName).toBe("BUTTON");
    expect(entry!.textContent).toContain("Ergebnis");
    expect(entry!.textContent).toContain("aus Ziel-Titel");
    expect(entry!.textContent).toContain("liefert");
  });

  test("a valid relation into another map is not counted as unresolved", async () => {
    await open("Plan");
    expect(container.querySelector("[data-testid='unresolved-node-references']")).toBeNull();
  });

  test("a click opens the target map and selects the target node", async () => {
    await open("Plan");
    await act(async () => { entries()[0]!.click(); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 30)); });
    const state = useMindMapStore.getState();
    expect(state.document?.filePath).toBe("Arbeit/Ziel.md");
    expect(state.selectedNodeId).toBe("erg01");
  });

  test("a host that switches maps itself gets the click, the panel loads nothing on its own", async () => {
    await open("Plan");
    const requests: { file: string; link: { targetNodeId: string | null } }[] = [];
    const host = (event: Event) => {
      event.preventDefault();
      requests.push((event as CustomEvent).detail);
    };
    window.addEventListener("bloommd:open-map-link", host);
    const before = useMindMapStore.getState().document;
    reads = [];
    try {
      await act(async () => { entries()[0]!.click(); });
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 30)); });
    } finally {
      window.removeEventListener("bloommd:open-map-link", host);
    }
    expect(requests).toHaveLength(1);
    expect(requests[0]!.file).toBe("Arbeit/Ziel.md");
    expect(requests[0]!.link.targetNodeId).toBe("erg01");
    expect(reads).toEqual([]);
    expect(useMindMapStore.getState().document).toBe(before);
  });

  test("a target that is gone says so and does not navigate", async () => {
    await open("Fehlt");
    const [entry] = entries();
    expect(entry!.tagName).not.toBe("BUTTON");
    expect(entry!.dataset.state).toBe("missing");
    expect(entry!.textContent).toContain("Ziel fehlt");
    const before = useMindMapStore.getState().document;
    await act(async () => { entry!.click(); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 30)); });
    expect(useMindMapStore.getState().document).toBe(before);
    expect(container.querySelector("[data-testid='unresolved-node-references']")).toBeNull();
  });

  test("a map the reader cannot open says not available, without a title", async () => {
    await open("Gesperrt");
    const [entry] = entries();
    expect(entry!.dataset.state).toBe("unavailable");
    expect(entry!.textContent).toContain("nicht verfügbar");
    expect(entry!.textContent).not.toContain("x1");
    expect(entry!.textContent).not.toContain("Geheim");
    expect(entry!.tagName).not.toBe("BUTTON");
  });

  test("a relation to a node that is not there in the same map is still reported as unresolved", async () => {
    await open("Ungeklaert");
    expect(entries()).toHaveLength(0);
    expect(container.querySelector("[data-testid='unresolved-node-references']")?.textContent).toContain("1 Verknüpfung(en) ungeklärt");
  });
});

afterAll(() => {
  for (const key of DOM_GLOBALS) {
    if (globalsBefore[key] === undefined) delete (globalThis as Record<string, unknown>)[key];
    else (globalThis as Record<string, unknown>)[key] = globalsBefore[key];
  }
});
