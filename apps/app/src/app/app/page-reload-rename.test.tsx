import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { act, forwardRef } from "react";
import type { Root } from "react-dom/client";
import { Window } from "happy-dom";
import { parseFile } from "@bloommd/core/browser";

// Ticket #1213: a reload answered while the note is being renamed. The page and the store run for real.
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

let reload: () => Promise<void> = async () => undefined;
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
  Toolbar: forwardRef(function Toolbar({ onSaveFile, onReload }: { onSaveFile: (doc: unknown) => Promise<unknown>; onReload: () => Promise<void> }, _ref) {
    reload = onReload;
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
let realConnect: ReturnType<typeof useMindMapStore.getState>["connectSyncUrl"];
let previous: [string, PropertyDescriptor | undefined][];
/** File names a sync ticket was asked for. */
let joins: string[];
let heldRename: (() => Promise<void>) | null;
let held: Map<string, (ok?: boolean) => Promise<void>>;
let holding: Set<string>;

const markdown = (name: string) => `# ${name}\n\n## Kind\n`;
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });

function answer(url: string, init?: { method?: string; body?: string }): Promise<Response> {
  const path = url.split("?")[0]!;
  const name = /^\/api\/mindmaps\/(.+)$/.exec(path)?.[1];
  if (name && init?.method === "PUT") return Promise.resolve(json({}));
  if (name && init?.method === "PATCH") {
    const { newFilename } = JSON.parse(init.body!) as { newFilename: string };
    return new Promise((resolve) => {
      heldRename = () => act(async () => resolve(json({ success: true, newFilename, newFilePath: newFilename })));
    });
  }
  if (name) {
    const note = () => {
      const doc = parseFile(name, markdown(name.replace(".md", "")));
      const storage = { mode: "database", documentId: "22222222-2222-4222-8222-222222222222", workspaceId: "33333333-3333-4333-8333-333333333333", version: 1 };
      return json({ ...doc, storage, nodes: Object.fromEntries(doc.nodes) });
    };
    if (!holding.has(name)) return Promise.resolve(note());
    return new Promise((resolve) => {
      held.set(name, (ok = true) => act(async () => resolve(ok ? note() : json({}, 500))));
    });
  }
  if (path === "/api/config") return Promise.resolve(json({ syncUrl: "ws://127.0.0.1:1" }));
  if (path === "/api/sync-ticket") {
    joins.push((JSON.parse(init!.body!) as { filename: string }).filename);
    return Promise.resolve(json({ websocketUrl: "ws://127.0.0.1:1/room" }));
  }
  if (path === "/api/mindmaps") return Promise.resolve(json({ files: ["a.md", "b.md", "c.md"].map((filename) => ({ filename })) }));
  return Promise.resolve(json({}));
}

const tick = () => act(async () => new Promise<void>((resolve) => setTimeout(resolve, 0)));
async function until(done: () => boolean) {
  for (let i = 0; i < 500 && !done(); i += 1) await tick();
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
  joins = [];
  heldRename = null;
  // No server here: joining is recorded by the ticket request.
  realConnect = useMindMapStore.getState().connectSyncUrl;
  useMindMapStore.setState({ connectSyncUrl: () => useMindMapStore.setState({ syncStatus: "connecting" }) });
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
  useMindMapStore.setState({ connectSyncUrl: realConnect });
  for (const [name, descriptor] of previous) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else Reflect.deleteProperty(globalThis, name);
  }
});

describe("reload while the note is being renamed (#1213)", () => {
  test("the old name is not joined again, and the rename ends on the new one", async () => {
    await until(() => joins.includes("a.md"));
    await act(async () => void renameRoot("Neu"));
    await until(() => heldRename !== null);
    holding.add("a.md");
    await act(async () => void reload());
    await until(() => held.has("a.md"));
    const loaded = held.get("a.md")!;
    holding.delete("a.md");
    joins = [];
    await loaded();
    for (let i = 0; i < 20; i += 1) await tick();
    expect(joins).toEqual([]);
    await heldRename!();
    await until(() => joins.includes("neu.md"));
    expect(joins).not.toContain("a.md");
    expect(openFile()).toBe("neu.md");
  });
});
