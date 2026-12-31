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
let save: () => Promise<unknown> = async () => undefined;
let renameRoot: (title: string) => Promise<void> = async () => undefined;
let resolveConflict: ((resolution: "reload") => Promise<void>) | null = null;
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
  UnsentNotesBanner: nothing,
  ConflictDialog: ({ onResolve }: { onResolve: (resolution: "reload") => Promise<void> }) => {
    resolveConflict = onResolve;
    return null;
  },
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
let heldRename: ((ok?: boolean) => Promise<void>) | null;
let held: Map<string, () => Promise<void>>;
let holding: Set<string>;
/** The next save is refused because the stored note moved on. */
let refuseSave: boolean;

const markdown = (name: string) => `# ${name}\n\n## Kind\n`;
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });

function answer(url: string, init?: { method?: string; body?: string }): Promise<Response> {
  const path = url.split("?")[0]!;
  const name = /^\/api\/mindmaps\/(.+)$/.exec(path)?.[1];
  if (name && init?.method === "PUT") {
    if (!refuseSave) return Promise.resolve(json({}));
    refuseSave = false;
    return Promise.resolve(json({ conflict: { markdown: markdown("anders"), version: 2 } }, 409));
  }
  if (name && init?.method === "PATCH") {
    const { newFilename } = JSON.parse(init.body!) as { newFilename: string };
    return new Promise((resolve) => {
      heldRename = (ok = true) =>
        act(async () => resolve(ok ? json({ success: true, newFilename, newFilePath: newFilename }) : json({ code: "FILE_RENAME_FAILED" }, 500)));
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
      held.set(name, () => act(async () => resolve(note())));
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
const rootTitle = () => {
  const doc = useMindMapStore.getState().document!;
  return doc.nodes.get(doc.rootId)!.title;
};
const notice = () => document.querySelector('[data-testid="app-notice"]')?.textContent ?? "";
const settle = async () => {
  for (let i = 0; i < 20; i += 1) await tick();
};

async function startRename() {
  await until(() => joins.includes("a.md"));
  await act(async () => void renameRoot("Neu"));
  await until(() => heldRename !== null);
}

/** Starts a reload and returns the answer of the server, still to be delivered. */
async function askForStored(run: () => Promise<unknown> = () => reload()) {
  holding.add("a.md");
  await act(async () => void run());
  await until(() => held.has("a.md"));
  const loaded = held.get("a.md")!;
  holding.delete("a.md");
  joins = [];
  return loaded;
}

beforeEach(async () => {
  previous = GLOBALS.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]);
  window = new Window({ url: "http://localhost/app" });
  joins = [];
  heldRename = null;
  refuseSave = false;
  resolveConflict = null;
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
  test("the old name is not joined again, the user is told, and the rename ends on the new one", async () => {
    await startRename();
    const loaded = await askForStored();
    await loaded();
    await settle();
    expect(joins).toEqual([]);
    expect(notice()).toContain("Nicht neu geladen");
    await heldRename!();
    await until(() => joins.includes("neu.md"));
    expect(joins).not.toContain("a.md");
    expect(openFile()).toBe("neu.md");
  });

  test("an answer that arrives after the rename is not applied, and the user is told", async () => {
    await startRename();
    const loaded = await askForStored();
    await heldRename!();
    await until(() => openFile() === "neu.md");
    await loaded();
    await settle();
    expect(notice()).toContain("Nicht neu geladen");
    expect(openFile()).toBe("neu.md");
    expect(rootTitle()).toBe("Neu");
    expect(joins).not.toContain("a.md");
  });

  test("\"load the stored version\" in the conflict dialog is not dropped without a word", async () => {
    await until(() => joins.includes("a.md"));
    refuseSave = true;
    await act(async () => void save());
    await until(() => resolveConflict !== null);
    await startRename();
    const loaded = await askForStored(() => resolveConflict!("reload"));
    await loaded();
    await settle();
    expect(notice()).toContain("Nicht neu geladen");
    // Nothing on screen was replaced.
    expect(rootTitle()).toBe("Neu");
    await heldRename!();
    await until(() => openFile() === "neu.md");
  });

  test("a refused rename after the answer leaves the old note and title", async () => {
    await startRename();
    const loaded = await askForStored();
    await loaded();
    await settle();
    await heldRename!(false);
    await until(() => rootTitle() === "a");
    await settle();
    expect(openFile()).toBe("a.md");
    expect(joins).not.toContain("neu.md");
  });

  test("an answer that arrives after a refused rename leaves the old note and title", async () => {
    await startRename();
    const loaded = await askForStored();
    await heldRename!(false);
    await until(() => rootTitle() === "a");
    await loaded();
    await settle();
    expect(openFile()).toBe("a.md");
    expect(rootTitle()).toBe("a");
    expect(joins).not.toContain("neu.md");
  });
});
