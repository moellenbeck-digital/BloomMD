import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { act, forwardRef } from "react";
import type { Root } from "react-dom/client";
import { Window } from "happy-dom";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseFile, serializeToMarkdown, type MindMapDocument } from "@bloommd/core";
import { readdir } from "node:fs/promises";

// Ticket #1378: a device whose queue the server refuses for good keeps its version as a copy.
// The page, the store, the action, its banner and the file routes run for real; the rest of the shared
// UI, the sign-in, the storage selection and the sync server are replaced.

const hadWindow = "window" in globalThis;
if (!hadWindow) Object.assign(globalThis, { window: new Window(), document: new Window().document });
const { createRoot } = await import("react-dom/client");
const { useMindMapStore, fileBaseRevisions, createMemoryOfflineStorage, setOfflineStorageForTests, KeepCopyBanner, keepAsCopy, LocaleProvider } = await import("@bloommd/ui");
if (!hadWindow) {
  Reflect.deleteProperty(globalThis, "window");
  Reflect.deleteProperty(globalThis, "document");
}

let mode: "file" | "database" = "file";
let root_: string;
/** The stored note in database mode. */
let cloud: { markdown: string; version: number };

const storage = () => ({ mode: "database" as const, documentId: "22222222-2222-4222-8222-222222222222", workspaceId: "33333333-3333-4333-8333-333333333333", version: cloud.version });
const cloudDocument = (): MindMapDocument => ({ ...parseFile("a.md", cloud.markdown), storage: storage() });

// File mode is the real storage on a temp folder; database mode reads the note from memory.
const { getMindmapStorage: fileStorage } = await import("../../lib/mindmap-storage");
mock.module("../../lib/auth", () => ({
  getApiRequestIdentity: async () => mode === "file"
    ? { authKind: "anonymous" }
    : { authKind: "session", userId: "11111111-1111-4111-8111-111111111111", email: "tester@example.test" },
}));
mock.module("../../lib/mindmap-storage", () => ({
  getMindmapStorage: async (...args: Parameters<typeof fileStorage>) => mode === "file" ? fileStorage(...args) : { mode: "database", workspace: { role: "owner" }, read: async () => cloudDocument() },
}));
mock.module("../../lib/agent-audit", () => ({ auditAgentWrite: async () => undefined }));
mock.module("../../lib/sync-room-status", () => {
  class SyncMutationError extends Error {
    constructor(public code: string, public status: number, message: string) {
      super(message);
    }
  }
  const unused = async () => { throw new Error("not used in this test"); };
  return {
    SyncMutationError,
    // The version rule of the sync server (rooms.ts, writeDocumentSnapshot): none given, none checked.
    writeThroughSyncServer: async (_id: string, input: { markdown: string; expectedVersion?: number }) => {
      if (input.expectedVersion != null && input.expectedVersion !== cloud.version) throw new SyncMutationError("VERSION_CONFLICT", 409, "changed");
      cloud = { markdown: input.markdown, version: cloud.version + 1 };
      return { filePath: "a.md", frontmatter: {}, storage: storage(), version: cloud.version };
    },
    renameThroughSyncServer: unused,
    deleteThroughSyncServer: unused,
    createThroughSyncServer: unused,
  };
});

let openNote: (filename: string) => void = () => undefined;
let save: () => Promise<unknown> = async () => undefined;
const nothing = () => null;
const t = new Proxy({}, { get: (_, key) => String(key) });

mock.module("@bloommd/ui", () => ({
  MindMapCanvas: nothing,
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
  KeepCopyBanner,
  keepAsCopy,
  UnsentChangeBanner: nothing,
  UnsentNotesBanner: ({ onOpen }: { onOpen: (filename: string) => void }) => {
    openNote = onOpen;
    return null;
  },
  ConflictDialog: ({ mine, theirs, onResolve }: { mine: string; theirs: string; onResolve: (resolution: string) => void }) => (
    <div>
      <pre data-testid="conflict-mine">{mine}</pre>
      <pre data-testid="conflict-theirs">{theirs}</pre>
      <button data-testid="conflict-keep-mine" onClick={() => onResolve("keep-mine")} />
      <button data-testid="conflict-save-copy" onClick={() => onResolve("save-copy")} />
    </div>
  ),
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
const route = await import("../api/mindmaps/[filename]/route");
const listRoute = await import("../api/mindmaps/route");

const GLOBALS = ["window", "document", "navigator", "localStorage", "HTMLElement", "Node", "Event", "CustomEvent", "EventSource", "fetch", "IS_REACT_ACT_ENVIRONMENT"] as const;

let window: Window;
let root: Root;
let previous: [string, PropertyDescriptor | undefined][];
let statuses: number[];
/** Note reads the server has answered. */
let reads = 0;

const json = (data: unknown) => new Response(JSON.stringify(data), { headers: { "Content-Type": "application/json" } });

async function answer(url: string, init?: { method?: string; body?: string }): Promise<Response> {
  const path = url.split("?")[0]!;
  const name = /^\/api\/mindmaps\/([^/]+)$/.exec(path)?.[1];
  if (name) {
    const request = new Request(`http://localhost${url}`, { method: init?.method ?? "GET", body: init?.body, headers: { "Content-Type": "application/json", Origin: "http://localhost" } });
    const params = { params: Promise.resolve({ filename: decodeURIComponent(name) }) };
    if (init?.method !== "PUT") {
      const read = await route.GET(request, params);
      reads += 1;
      return read;
    }
    const response = await route.PUT(request, params);
    statuses.push(response.status);
    return response;
  }
  if (path === "/api/mindmaps" && init?.method === "POST") return listRoute.POST(new Request(`http://localhost${url}`, { method: "POST", body: init.body, headers: { "Content-Type": "application/json", Origin: "http://localhost" } }));
  if (path === "/api/mindmaps") return json({ files: [{ filename: "a.md" }] });
  return json({});
}

const tick = () => act(async () => new Promise<void>((resolve) => setTimeout(resolve, 2)));
async function until(done: () => boolean) {
  for (let i = 0; i < 500 && !done(); i += 1) await tick();
  expect(done()).toBe(true);
}
const shown = (testId: string) => document.querySelector(`[data-testid="${testId}"]`)?.textContent ?? null;

const note = (child: string) => `# a\n\n## ${child}\n`;
const stored = async () => mode === "file" ? readFile(join(root_, "a.md"), "utf8") : cloud.markdown;
/** A change from outside the app. */
async function foreign(markdown: string) {
  if (mode === "file") await writeFile(join(root_, "a.md"), markdown);
  else cloud = { markdown, version: cloud.version + 1 };
}

const env = ["BLOOMMD_DIR", "BLOOMMD_STORAGE_MODE", "BLOOMMD_LOCK_DIR"] as const;
const previousEnv = env.map((name) => process.env[name]);
beforeAll(async () => {
  root_ = await mkdtemp(join(tmpdir(), "bloommd-page-keep-copy-"));
  process.env.BLOOMMD_DIR = root_;
  process.env.BLOOMMD_STORAGE_MODE = "filesystem";
  process.env.BLOOMMD_LOCK_DIR = join(root_, "locks");
});
afterAll(async () => {
  env.forEach((name, index) => {
    if (previousEnv[index] === undefined) delete process.env[name];
    else process.env[name] = previousEnv[index];
  });
  await rm(root_, { recursive: true, force: true });
});

beforeEach(async () => {
  previous = GLOBALS.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]);
  window = new Window({ url: "http://localhost/app" });
  statuses = [];
  reads = 0;
  await writeFile(join(root_, "a.md"), note("Kind"));
  cloud = { markdown: note("Kind"), version: 1 };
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
});

async function mount() {
  await act(async () => root.render(<Home />));
  await until(() => useMindMapStore.getState().document !== null);
}

afterEach(async () => {
  await act(async () => root.unmount());
  await window.happyDOM.close();
  for (const [name, descriptor] of previous) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else Reflect.deleteProperty(globalThis, name);
  }
});

class Socket {
  static OPEN = 1;
  static CONNECTING = 0;
  static CLOSED = 3;
  static instances: Socket[] = [];
  readyState = 0;
  binaryType = "";
  onclose: ((event: { code: number; reason?: string }) => void) | null = null;
  constructor() {
    Socket.instances.push(this);
  }
  send() {}
  close() {
    this.readyState = 3;
  }
  addEventListener(_type: string, listener: () => void) {
    listener();
  }
}

const original = `---\nid: original-1\n---\n${note("Kind")}`;
const titles = () => [...useMindMapStore.getState().document!.nodes.values()].map((node) => node.title);
const click = (testId: string) => act(async () => (document.querySelector(`[data-testid="${testId}"]`) as HTMLElement).click());
async function ticks(count = 30) {
  for (let i = 0; i < count; i += 1) await tick();
}

/** Opens the note; its path says nothing about whether this read has arrived. */
async function open(filename: string) {
  const readsBefore = reads;
  await act(async () => openNote(filename));
  await until(() => reads > readsBefore);
  await ticks(10);
}

describe("keep my version as a copy, on the page (#1378)", () => {
  let previousSocket: typeof WebSocket;
  let queue: ReturnType<typeof createMemoryOfflineStorage>;

  beforeEach(async () => {
    mode = "file";
    previousSocket = globalThis.WebSocket;
    globalThis.WebSocket = Socket as unknown as typeof WebSocket;
    Socket.instances = [];
    queue = createMemoryOfflineStorage();
    setOfflineStorageForTests(queue);
    await writeFile(join(root_, "a.md"), original);
    await mount();
  });

  afterEach(async () => {
    await act(async () => useMindMapStore.getState().disconnectSync());
    setOfflineStorageForTests(undefined);
    globalThis.WebSocket = previousSocket;
    for (const name of await readdir(root_)) if (name.includes("-kopie-")) await rm(join(root_, name));
  });

  /** An edit the server never took, then the refusal that every retry repeats. */
  async function stuck() {
    await open("a.md");
    await until(() => titles().includes("Kind"));
    await act(async () => useMindMapStore.getState().connectSyncUrl("ws://test/ws/a.md"));
    await ticks();
    const child = [...useMindMapStore.getState().document!.nodes.values()].find((node) => node.title === "Kind")!;
    await act(async () => useMindMapStore.getState().renameNode(child.id, "Nur auf diesem Geraet"));
    await ticks();
    await act(async () => Socket.instances.at(-1)!.onclose?.({ code: 4014, reason: "document-conflict" }));
    await ticks();
    expect(queue.records.has("local:original-1")).toBe(true);
    expect(shown("keep-copy-banner")).not.toBeNull();
  }

  test("out with one click: the copy is stored, the note is untouched, a reload stays clean, the copy opens", async () => {
    await stuck();
    await click("keep-copy-button");
    await until(() => shown("keep-copy-open") !== null);
    await ticks();

    const copies = (await readdir(root_)).filter((name) => name.includes("-kopie-"));
    expect(copies).toHaveLength(1);
    const copy = await readFile(join(root_, copies[0]!), "utf8");
    expect(copy).toContain("Nur auf diesem Geraet");
    expect(copy).not.toContain("id: original-1");
    expect(await readFile(join(root_, "a.md"), "utf8")).toBe(original);
    expect(titles()).toContain("Kind");
    expect(queue.records.has("local:original-1")).toBe(false);

    // Reload.
    await act(async () => root.unmount());
    useMindMapStore.setState({ document: null });
    const container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    await mount();
    await open("a.md");
    await until(() => titles().includes("Kind"));
    await act(async () => useMindMapStore.getState().connectSyncUrl("ws://test/ws/a.md"));
    await ticks();
    expect(titles()).not.toContain("Nur auf diesem Geraet");

    await open(copies[0]!);
    await until(() => titles().includes("Nur auf diesem Geraet"));
  });

  test("the copy is refused: nothing on screen, in the queue or in the note changes", async () => {
    await stuck();
    const before = queue.records.get("local:original-1")!;
    const real = globalThis.fetch;
    Object.defineProperty(globalThis, "fetch", { configurable: true, writable: true, value: async (url: string, init?: { method?: string; body?: string }) => init?.method === "POST" && url.startsWith("/api/mindmaps") ? new Response("{}", { status: 500 }) : answer(url, init) });
    await click("keep-copy-button");
    await ticks(60);
    Object.defineProperty(globalThis, "fetch", { configurable: true, writable: true, value: real });

    expect((await readdir(root_)).filter((name) => name.includes("-kopie-"))).toHaveLength(0);
    expect(queue.records.get("local:original-1")).toEqual(before);
    expect(titles()).toContain("Nur auf diesem Geraet");
    expect(await readFile(join(root_, "a.md"), "utf8")).toBe(original);
    expect(shown("keep-copy-button")).not.toBeNull();
  });
});
