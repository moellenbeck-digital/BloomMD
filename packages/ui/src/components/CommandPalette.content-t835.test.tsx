// @t835 — the command palette finds text of maps that are not open.
import { afterAll, expect, test } from "bun:test";
import { Window } from "happy-dom";

const DOM_GLOBALS = ["document", "window", "navigator", "self", "localStorage", "Node", "Element", "HTMLElement", "HTMLInputElement", "HTMLTextAreaElement", "Event", "KeyboardEvent", "MouseEvent", "DocumentFragment", "MutationObserver", "ResizeObserver", "SVGElement", "ShadowRoot", "customElements", "getComputedStyle", "requestAnimationFrame", "cancelAnimationFrame", "IS_REACT_ACT_ENVIRONMENT"];
const originals = new Map(DOM_GLOBALS.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
const win = new Window({ url: "http://localhost/", width: 1280, height: 800 });
const set = (key: string, value: unknown) => Object.defineProperty(globalThis, key, { configurable: true, value, writable: true });
for (const key of DOM_GLOBALS) set(key, (win as unknown as Record<string, unknown>)[key]);
set("window", win);
set("self", win);
set("IS_REACT_ACT_ENVIRONMENT", true);

localStorage.setItem("bloommd-locale", "de");

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { parseFile } = await import("@bloommd/core/browser");
const { LocaleProvider } = await import("../i18n/LocaleContext");
const { useMindMapStore } = await import("../hooks/useMindMapStore");
const { CommandPalette } = await import("./CommandPalette");

const FILES: Record<string, string> = {
  "reisen.md": "# Reisen\n\n## Dienstreisen\n\n<!-- bloommd:meta={\"color\":\"red\"} -->\n\nFahrkarten bucht das Sekretariat. Der Schlüssel liegt am Empfang.\n",
  "urlaub.md": "# Urlaub\n\n## Antrag\n\nDen Urlaubsantrag unterschreibt die Leitung.\n",
  "zoo.md": "# Zoo\n\n## Nord\n\n### Notizen\n\nZebra eins.\n\n## Süd\n\n### Notizen\n\nZebra zwei.\n",
};
const mapFor = (filename: string) => parseFile(filename, `---\ntitle: ${filename.replace(".md", "")}\n---\n\n${FILES[filename]!}`);

const reads: string[] = [];
const originalFetch = globalThis.fetch;
globalThis.fetch = (async (input: RequestInfo | URL) => {
  const path = decodeURIComponent(new URL(String(input), "http://localhost/").pathname);
  if (path === "/api/mindmaps") {
    return Response.json({ files: [...Object.keys(FILES), "gesperrt.md"].map((filename) => ({ filename, frontmatter: { title: filename.replace(".md", "") } })) });
  }
  const filename = path.replace("/api/mindmaps/", "");
  reads.push(filename);
  if (!(filename in FILES)) return Response.json({ error: "forbidden" }, { status: 403 });
  const document = mapFor(filename);
  return Response.json({ ...document, nodes: Object.fromEntries(document.nodes) });
}) as typeof fetch;

const container = win.document.createElement("div");
win.document.body.append(container);
const root = createRoot(container as unknown as HTMLElement);
const opened: string[] = [];

const settle = () => React.act(async () => {
  await new Promise((resolve) => setTimeout(resolve, 20));
});
const render = (open: boolean, searchContents = true) => React.act(async () => {
  root.render(React.createElement(LocaleProvider, null, React.createElement(CommandPalette, {
    open, searchContents, onClose: () => {}, onNew: () => {}, onSave: () => {}, onImport: () => {}, onExport: () => {}, onReload: () => {},
    onOpenMindmap: (filename: string) => {
      opened.push(filename);
      useMindMapStore.getState().setDocument(mapFor(filename));
    },
  })));
});
const type = async (value: string) => {
  await React.act(async () => {
    const input = win.document.querySelector("input") as unknown as HTMLInputElement;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    for (const event of ["focusin", "input", "keyup"]) input.dispatchEvent(new (win.Event as unknown as typeof Event)(event, { bubbles: true }));
  });
  await settle();
};
const contentHits = () => [...win.document.querySelectorAll('[data-testid="command-palette-item-content"]')].map((item) => item.textContent ?? "");
const status = () => win.document.querySelector('[data-testid="command-palette-content-status"]')?.textContent ?? "";

afterAll(async () => {
  await React.act(async () => root.unmount());
  globalThis.fetch = originalFetch;
  for (const [key, descriptor] of originals) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else delete (globalThis as Record<string, unknown>)[key];
  }
});

test("a word from the text of an unopened map is found", async () => {
  await render(true);
  await type("Urlaubsantrag");
  expect(contentHits()).toHaveLength(1);
  expect(contentHits()[0]).toContain("urlaub");
  expect(contentHits()[0]).toContain("unterschreibt die Leitung");
});

test("several words must occur in the same map, in any order", async () => {
  await type("Dienstreisen Fahrkarten");
  expect(contentHits().join()).toContain("reisen");
  await type("Fahrkarten Urlaubsantrag");
  expect(contentHits()).toHaveLength(0);
});

test("node metadata is neither shown nor found", async () => {
  await type("Fahrkarten");
  expect(contentHits().join()).not.toContain("bloommd");
  await type("color");
  expect(contentHits()).toHaveLength(0);
});

test("a map the server refuses yields nothing and is reported", async () => {
  await type("gesperrtes Wort");
  expect(contentHits()).toHaveLength(0);
  expect(status()).toContain("Nicht alle");
});

test("each map is read once per opening", () => {
  expect(reads.sort()).toEqual(["gesperrt.md", "reisen.md", "urlaub.md", "zoo.md"]);
});

test("choosing a hit opens the map and selects the node", async () => {
  await type("Schlüssel");
  const hit = win.document.querySelector('[data-testid="command-palette-item-content"]') as unknown as HTMLElement;
  await React.act(async () => hit.click());
  await settle();
  expect(opened).toEqual(["reisen.md"]);
  const { document, selectedNodeId } = useMindMapStore.getState();
  expect(document!.nodes.get(selectedNodeId!)?.title).toBe("Dienstreisen");
});

test("of two nodes with the same title the chosen one is selected", async () => {
  // First from the unopened map, then again with that map open.
  for (let round = 0; round < 2; round++) {
    useMindMapStore.getState().setSelectedNodeId(null);
    await type("");
    await type("Zebra");
    const hits = [...win.document.querySelectorAll('[data-testid="command-palette-item-content"]')] as unknown as HTMLElement[];
    expect(hits).toHaveLength(2);
    await React.act(async () => hits[1]!.click());
    await settle();
    const { document, selectedNodeId } = useMindMapStore.getState();
    expect(document!.nodes.get(selectedNodeId!)?.content).toContain("Zebra zwei");
  }
});

test("opening the palette again reads nothing before a search word", async () => {
  await type("Urlaubsantrag");
  await render(false);
  reads.length = 0;
  await render(true);
  await settle();
  expect(reads).toEqual([]);
});

test("looking at nodes only and back does not read the maps again", async () => {
  await type("Urlaubsantrag");
  reads.length = 0;
  const scope = (label: string) => React.act(async () => {
    ([...win.document.querySelectorAll("button[aria-pressed]")].find((button) => button.textContent === label) as unknown as HTMLElement).click();
  });
  await scope("Knoten");
  await settle();
  expect(contentHits()).toHaveLength(0);
  expect(status()).toBe("");
  await scope("Alles");
  await settle();
  expect(contentHits()).toHaveLength(1);
  expect(reads).toEqual([]);
});

test("without searchContents no map is read", async () => {
  await render(false);
  await render(true, false);
  reads.length = 0;
  await type("Urlaubsantrag");
  expect(contentHits()).toHaveLength(0);
  expect(reads).toEqual([]);
});
