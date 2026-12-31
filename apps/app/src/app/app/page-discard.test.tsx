import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { act, forwardRef } from "react";
import type { Root } from "react-dom/client";
import { Window } from "happy-dom";
import { parseFile } from "@bloommd/core/browser";

// Ticket #1358: the page itself runs here; only the shared UI around it is replaced, the store is real.
// The order of the answers is set by the test, never by timing.

const hadWindow = "window" in globalThis;
if (!hadWindow) Object.assign(globalThis, { window: new Window(), document: new Window().document });
const { createRoot } = await import("react-dom/client");
// Loaded before the package is replaced below, so that the store and its helpers are the real ones.
const { useMindMapStore, fileBaseRevisions } = await import("@bloommd/ui");
if (!hadWindow) {
  Reflect.deleteProperty(globalThis, "window");
  Reflect.deleteProperty(globalThis, "document");
}

let openNote: (filename: string) => void = () => undefined;
let save: () => Promise<unknown> = async () => undefined;
let renameRoot: (title: string) => Promise<void> = async () => undefined;
const nothing = () => null;
const t = new Proxy({}, { get: (_, key) => String(key) });

mock.module("@bloommd/ui", () => ({
  MindMapCanvas: ({ onRootRename }: { onRootRename: (event: { newTitle: string }) => Promise<void> }) => {
    renameRoot = (newTitle) => onRootRename({ newTitle });
    return null;
  },
  ResizableEditor: nothing,
  Toolbar: forwardRef(function Toolbar({ onSaveFile }: { onSaveFile: (doc: unknown) => Promise<unknown> }, _ref) {
    save = () => onSaveFile(useMindMapStore.getState().document);
    return null;
  }),
  FileBrowser: nothing,
  WorkspaceMap: nothing,
  WorkspaceHealth: nothing,
  CreateEntryDialog: nothing,
  CommandPalette: nothing,
  ConflictCopyBanner: nothing,
  HelpModal: nothing,
  AboutDialog: nothing,
  NoteHistoryDialog: nothing,
  RenameMindmapDialog: nothing,
  SyncStatus: nothing,
  KeepCopyBanner: nothing,
  keepAsCopy: async () => null,
  UnsentChangeBanner: nothing,
  UnsentNotesBanner: ({ onOpen }: { onOpen: (filename: string) => void }) => {
    openNote = onOpen;
    return null;
  },
  ConflictDialog: nothing,
  WorkspaceLoadNotice: nothing,
  PlatformProvider: ({ children }: { children: unknown }) => children,
  usePlatform: () => platform,
  createWebPlatformAdapter: () => platform,
  useMindMapStore,
  fileBaseRevisions,
  useKeepOpenFieldOnUnload: () => undefined,
  useKeyboardShortcuts: () => undefined,
  useLocale: () => locale,
  useTheme: () => theme,
  useVisualViewport: () => undefined,
  VIEWPORT_ROOT_CLASS: "",
  requestNodeFocus: () => undefined,
  OPEN_MAP_LINK_EVENT: "bloommd:open-map-link",
  mapLinkSelection: () => null,
  resolveWorkspaceSourceNode: () => undefined,
  workspaceCreationFolder: () => "",
  loadIssueExplanation: () => "",
  isTypingFocused: () => false,
}));

const platform = { files: { list: async () => [] }, api: {} };
const locale = { t, locale: "de" };
const theme = { theme: "light" };

const { default: Home } = await import("./page");

const GLOBALS = ["window", "document", "navigator", "localStorage", "HTMLElement", "Node", "Event", "CustomEvent", "EventSource", "fetch", "IS_REACT_ACT_ENVIRONMENT"] as const;

let window: Window;
let root: Root;
let previous: [string, PropertyDescriptor | undefined][];
let written: string[];
let held: Map<string, (ok?: boolean) => Promise<void>>;
let holding: Set<string>;

const markdown = (name: string) => `# ${name}\n\n## Kind\n`;
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });

function answer(url: string, init?: { method?: string; body?: string }): Promise<Response> {
  const path = url.split("?")[0]!;
  const name = /^\/api\/mindmaps\/(.+)$/.exec(path)?.[1];
  if (name && init?.method === "PUT") {
    written.push(`${name}: ${(JSON.parse(init.body!) as { markdown: string }).markdown}`);
    return Promise.resolve(json({}));
  }
  if (name) {
    const note = () => {
      const doc = parseFile(name, markdown(name.replace(".md", "")));
      return json({ ...doc, nodes: Object.fromEntries(doc.nodes) });
    };
    if (!holding.has(name)) return Promise.resolve(note());
    return new Promise((resolve) => {
      held.set(name, (ok = true) => act(async () => resolve(ok ? note() : json({}, 500))));
    });
  }
  if (path === "/api/mindmaps") return Promise.resolve(json({ files: ["a.md", "b.md", "c.md"].map((filename) => ({ filename })) }));
  return Promise.resolve(json({}));
}

const tick = () => act(async () => new Promise<void>((resolve) => setTimeout(resolve, 0)));
async function until(done: () => boolean) {
  for (let i = 0; i < 200 && !done(); i += 1) await tick();
  expect(done()).toBe(true);
}
const openFile = () => useMindMapStore.getState().document?.filePath;
const tabs = () => [...document.querySelectorAll('[data-testid="mindmap-tab"]')];
const click = (testId: string, index = 0) =>
  act(async () => (document.querySelectorAll(`[data-testid="${testId}"]`)[index] as HTMLElement).click());
const type = (text: string) =>
  act(async () => {
    const { document: doc, updateNodeContent } = useMindMapStore.getState();
    updateNodeContent(doc!.rootId, text);
  });

/** a.md and b.md are tabs, a.md is open with an unsaved edit, and discarding it waits for b.md. */
async function discardA() {
  await act(async () => openNote("b.md"));
  await until(() => openFile() === "b.md" && tabs().length === 2);
  await act(async () => openNote("a.md"));
  await until(() => openFile() === "a.md");
  await type("verworfen");
  holding.add("b.md");
  await click("mindmap-tab-close", 0);
  await click("mindmap-tab-close-discard");
  await until(() => held.has("b.md"));
}

async function answerB(ok = true) {
  const respond = held.get("b.md")!;
  held.delete("b.md");
  await respond(ok);
  await tick();
}

beforeEach(async () => {
  previous = GLOBALS.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]);
  window = new Window({ url: "http://localhost/app" });
  written = [];
  held = new Map();
  holding = new Set();
  useMindMapStore.setState({ document: null });
  class Events {
    addEventListener() {}
    close() {}
  }
  const values: Record<(typeof GLOBALS)[number], unknown> = {
    window,
    document: window.document,
    navigator: window.navigator,
    localStorage: window.localStorage,
    HTMLElement: window.HTMLElement,
    Node: window.Node,
    Event: window.Event,
    CustomEvent: window.CustomEvent,
    EventSource: Events,
    fetch: answer,
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  for (const name of GLOBALS) Object.defineProperty(globalThis, name, { configurable: true, writable: true, value: values[name] });
  const container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => root.render(<Home />));
  await until(() => openFile() !== undefined);
});

afterEach(async () => {
  await act(async () => root.unmount());
  await window.happyDOM.close();
  for (const [name, descriptor] of previous) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else Reflect.deleteProperty(globalThis, name);
  }
});

describe("discarding the edits of a tab (#1358)", () => {
  test("typing on while the neighbour loads saves nothing", async () => {
    await discardA();
    await type("verworfen und weiter");
    await answerB();
    // The former loop reads the neighbour a second time after saving.
    if (held.has("b.md")) await answerB();
    await until(() => openFile() === "b.md");
    expect(written).toEqual([]);
    expect(tabs().length).toBe(1);
  });

  test("the save command during that time saves nothing either", async () => {
    await discardA();
    await act(async () => void (await save()));
    expect(written).toEqual([]);
    await answerB();
    expect(openFile()).toBe("b.md");
  });

  test("a title typed during that time saves nothing", async () => {
    await discardA();
    await act(async () => renameRoot("Neuer Titel"));
    await answerB();
    if (held.has("b.md")) await answerB();
    expect(written).toEqual([]);
    expect(openFile()).toBe("b.md");
  });

  test("another map chosen during that time saves nothing", async () => {
    await discardA();
    await type("verworfen und weiter");
    await act(async () => openNote("c.md"));
    await until(() => openFile() === "c.md");
    await answerB();
    expect(written).toEqual([]);
    expect(openFile()).toBe("c.md");
  });

  test("the neighbour cannot be loaded: the note stays, and later input is saved on leaving", async () => {
    await discardA();
    await answerB(false);
    expect(openFile()).toBe("a.md");
    await type("neu getippt");
    await act(async () => openNote("c.md"));
    await until(() => openFile() === "c.md");
    expect(written.length).toBe(1);
    expect(written[0]).toContain("neu getippt");
  });

  test("back on the discarded tab while the neighbour loads: later input is saved on leaving", async () => {
    await discardA();
    await click("mindmap-tab", 0);
    await answerB();
    expect(openFile()).toBe("a.md");
    await type("neu getippt");
    await act(async () => openNote("c.md"));
    await until(() => openFile() === "c.md");
    expect(written.length).toBe(1);
  });

  test("the store is told to drop the queued edits, and to keep them when the choice is taken back (#1373)", async () => {
    const { discardUnsaved, keepUnsaved } = useMindMapStore.getState();
    const calls: string[] = [];
    useMindMapStore.setState({ discardUnsaved: () => void calls.push("discard"), keepUnsaved: () => void calls.push("keep") });
    try {
      await discardA();
      // Earlier openings end with "keep" as well; what counts is that nothing takes the discard back yet.
      expect(calls.at(-1)).toBe("discard");
      await click("mindmap-tab", 0);
      expect(calls.at(-1)).toBe("keep");
      await answerB();
    } finally {
      useMindMapStore.setState({ discardUnsaved, keepUnsaved });
    }
  });

  test("an edit of another tab is still saved on leaving it", async () => {
    await discardA();
    await answerB();
    await type("in b geschrieben");
    await act(async () => openNote("c.md"));
    await until(() => openFile() === "c.md");
    expect(written.length).toBe(1);
    expect(written[0]).toStartWith("b.md: ");
  });
});
