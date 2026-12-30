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
let create: (doc: unknown) => Promise<boolean> = async () => false;
let renameRoot: (title: string) => Promise<void> = async () => undefined;
let reload: () => Promise<unknown> = async () => undefined;
const nothing = () => null;
const t = new Proxy({}, { get: (_, key) => String(key) });

mock.module("@bloommd/ui", () => ({
  MindMapCanvas: ({ onRootRename }: { onRootRename: (event: { newTitle: string }) => Promise<void> }) => {
    renameRoot = (newTitle) => onRootRename({ newTitle });
    return null;
  },
  ResizableEditor: nothing,
  Toolbar: forwardRef(function Toolbar({ onSaveFile, onNewFile, onReload }: { onSaveFile: (doc: unknown) => Promise<unknown>; onNewFile: (doc: unknown) => Promise<boolean>; onReload: () => Promise<unknown> }, _ref) {
    create = onNewFile;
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

// A folder opened from disk (#1244): x.md and y.md. A read named in `holding` waits like a request.
const folder = {
  name: "Ordner",
  refresh: async () => [{ path: "x.md" }, { path: "y.md" }],
  permissionState: async () => "readwrite",
  readTemplates: async () => [],
  write: async (path: string, text: string) => void written.push(`${path}: ${text}`),
  read: (path: string): Promise<string> => {
    const text = markdown(path.replace(".md", ""));
    if (!holding.has(path)) return Promise.resolve(text);
    // `ok = false`: the file turns out to be one that cannot be parsed.
    return new Promise((resolve) => {
      held.set(path, (ok = true) => act(async () => resolve(ok ? text : "---\na: [\n---\n")));
    });
  },
};
const browserWorkspace = await import("@/lib/browser-workspace");
const { readFolderNotes } = browserWorkspace;
mock.module("@/lib/browser-workspace", () => ({
  openBrowserWorkspace: async () => folder,
  supportsBrowserWorkspaces: () => true,
  readFolderNotes,
}));

const { default: Home } = await import("./page");

const GLOBALS = ["window", "document", "navigator", "localStorage", "HTMLElement", "Node", "Event", "CustomEvent", "EventSource", "fetch", "IS_REACT_ACT_ENVIRONMENT"] as const;

let window: Window;
let root: Root;
let previous: [string, PropertyDescriptor | undefined][];
let written: string[];
let held: Map<string, (ok?: boolean) => Promise<void>>;
let holding: Set<string>;
let refusedSaves = 0;

const markdown = (name: string) => `# ${name}\n\n## Kind\n`;
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });

function answer(url: string, init?: { method?: string; body?: string }): Promise<Response> {
  const path = url.split("?")[0]!;
  const name = /^\/api\/mindmaps\/(.+)$/.exec(path)?.[1];
  if (name && init?.method === "PUT") {
    if (refusedSaves > 0) {
      refusedSaves -= 1;
      return Promise.resolve(json({}, 500));
    }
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
  if (path === "/api/mindmaps" && init?.method === "POST") {
    const created = () => json({ filePath: "neu.md" });
    return new Promise((resolve) => {
      held.set("POST", () => act(async () => resolve(created())));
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
  refusedSaves = 0;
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

/** a.md is open; b.md and whatever else is named answer only when the test says so. */
async function answerHeld(name: string, ok = true) {
  const respond = held.get(name)!;
  held.delete(name);
  await respond(ok);
  await tick();
}
async function chooseBThenC() {
  holding.add("b.md").add("c.md");
  await act(async () => openNote("b.md"));
  await until(() => held.has("b.md"));
  await act(async () => openNote("c.md"));
  await until(() => held.has("c.md"));
}

describe("the last click wins (#1244)", () => {
  test("back on the open tab while another note loads: the open note stays", async () => {
    await act(async () => openNote("a.md"));
    await until(() => openFile() === "a.md" && tabs().length === 1);
    holding.add("b.md");
    await act(async () => openNote("b.md"));
    await until(() => held.has("b.md"));
    await click("mindmap-tab", 0);
    await answerHeld("b.md");
    expect(openFile()).toBe("a.md");
  });

  test("the later note cannot be loaded after the earlier one answered: the earlier one opens", async () => {
    await chooseBThenC();
    await answerHeld("b.md");
    await answerHeld("c.md", false);
    await until(() => openFile() === "b.md");
  });

  test("the later note cannot be loaded before the earlier one answered: the earlier one opens", async () => {
    await chooseBThenC();
    await answerHeld("c.md", false);
    await answerHeld("b.md");
    await until(() => openFile() === "b.md");
  });

  test("the later note opens: the earlier one stays away", async () => {
    await chooseBThenC();
    await answerHeld("b.md");
    await answerHeld("c.md");
    await until(() => openFile() === "c.md");
  });

  test("discarding a tab, then a click that fails: the neighbour opens and nothing is saved", async () => {
    await discardA();
    holding.add("c.md");
    await act(async () => openNote("c.md"));
    await until(() => held.has("c.md"));
    await answerHeld("c.md", false);
    await answerHeld("b.md");
    await until(() => openFile() === "b.md");
    expect(written).toEqual([]);
    expect(tabs().length).toBe(1);
  });

  test("another note chosen while a new one is being created stays on screen", async () => {
    let switched: Promise<boolean> = Promise.resolve(true);
    await act(async () => void (switched = create(parseFile("neu.md", markdown("neu")))));
    await until(() => held.has("POST"));
    await act(async () => openNote("b.md"));
    await until(() => openFile() === "b.md");
    await answerHeld("POST");
    await act(async () => void (await switched));
    expect(openFile()).toBe("b.md");
    expect(await switched).toBe(false);
  });

  test("a new note opens when the click made meanwhile fails", async () => {
    let switched: Promise<boolean> = Promise.resolve(false);
    await act(async () => void (switched = create(parseFile("neu.md", markdown("neu")))));
    await until(() => held.has("POST"));
    holding.add("c.md");
    await act(async () => openNote("c.md"));
    await until(() => held.has("c.md"));
    await answerHeld("c.md", false);
    await answerHeld("POST");
    await until(() => openFile() === "neu.md");
    expect(await switched).toBe(true);
  });
});

/** The folder is opened and shows its map; its files can be chosen from then on. */
async function openFolder() {
  await click("open-browser-workspace");
  await until(() => document.querySelector('select[aria-label="Local workspace file"] option[value="x.md"]') !== null);
}
const chooseFile = (path: string) =>
  act(async () => {
    const select = document.querySelector('select[aria-label="Local workspace file"]') as HTMLSelectElement;
    select.value = path;
    select.dispatchEvent(new window.Event("change", { bubbles: true }) as unknown as Event);
  });

describe("the last click wins with refused saves and folder files (#1244)", () => {
  test("saving for the later choice is refused once: the earlier one saves and opens", async () => {
    await act(async () => openNote("a.md"));
    await until(() => openFile() === "a.md");
    holding.add("b.md");
    await act(async () => openNote("b.md"));
    await until(() => held.has("b.md"));
    await type("noch nicht gespeichert");
    refusedSaves = 1;
    await act(async () => openNote("c.md"));
    await tick();
    expect(openFile()).toBe("a.md");
    await answerHeld("b.md");
    // Read again after saving.
    if (held.has("b.md")) await answerHeld("b.md");
    await until(() => openFile() === "b.md");
    expect(written.length).toBe(1);
    expect(written[0]).toContain("noch nicht gespeichert");
  });

  test("saving stays refused: the note and its input stay", async () => {
    await act(async () => openNote("a.md"));
    await until(() => openFile() === "a.md");
    holding.add("b.md");
    await act(async () => openNote("b.md"));
    await until(() => held.has("b.md"));
    await type("noch nicht gespeichert");
    refusedSaves = Infinity;
    await act(async () => openNote("c.md"));
    await tick();
    await answerHeld("b.md");
    await tick();
    expect(openFile()).toBe("a.md");
    expect(useMindMapStore.getState().editRevision).toBeGreaterThan(useMindMapStore.getState().savedRevision);
    expect(written).toEqual([]);
  });

  test("a folder file chosen later cannot be parsed: the earlier note opens", async () => {
    await openFolder();
    holding.add("b.md").add("x.md");
    await act(async () => openNote("b.md"));
    await until(() => held.has("b.md"));
    await chooseFile("x.md");
    await until(() => held.has("x.md"));
    await answerHeld("b.md");
    await answerHeld("x.md", false);
    await until(() => openFile() === "b.md");
  });

  test("an earlier folder file gives way to a later note, and opens when that fails", async () => {
    await openFolder();
    holding.add("x.md").add("c.md");
    await chooseFile("x.md");
    await until(() => held.has("x.md"));
    await act(async () => openNote("c.md"));
    await until(() => held.has("c.md"));
    await answerHeld("x.md");
    expect(openFile()).not.toBe("x.md");
    await answerHeld("c.md", false);
    await until(() => openFile() === "x.md");
  });

  test("a reload that keeps an unconfirmed rename is not replaced by an earlier click", async () => {
    await openFolder();
    await chooseFile("x.md");
    await until(() => openFile() === "x.md");
    holding.add("b.md").add("x.md");
    await act(async () => openNote("b.md"));
    await until(() => held.has("b.md"));
    await act(async () => void reload());
    await until(() => held.has("x.md"));
    const field = document.createElement("input");
    field.setAttribute("data-testid", "node-rename-input");
    document.body.appendChild(field);
    await answerHeld("b.md");
    await answerHeld("x.md");
    await tick();
    expect(openFile()).toBe("x.md");
  });

  test("a folder still being read keeps the discard until it has taken over", async () => {
    const { discardUnsaved, keepUnsaved } = useMindMapStore.getState();
    const calls: string[] = [];
    useMindMapStore.setState({ discardUnsaved: () => void calls.push("discard"), keepUnsaved: () => void calls.push("keep") });
    try {
      await discardA();
      holding.add("x.md");
      await click("open-browser-workspace");
      await until(() => held.has("x.md"));
      await answerB();
      // The discarded note is still on screen: its queued edits must stay held.
      expect(openFile()).toBe("a.md");
      expect(calls.at(-1)).toBe("discard");
      await answerHeld("x.md");
      await until(() => openFile() !== "a.md");
      expect(calls.at(-1)).toBe("keep");
      expect(written).toEqual([]);
    } finally {
      useMindMapStore.setState({ discardUnsaved, keepUnsaved });
    }
  });
});
