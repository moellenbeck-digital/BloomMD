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

// The app has no Yjs of its own; this is the one the shared package runs on.
const Y = (await import(Bun.resolveSync("yjs", join(import.meta.dir, "../../../../../packages/ui")))) as {
  Doc: new () => { getMap: (name: string) => { set: (key: string, value: unknown) => void; get: (key: string) => unknown } };
  applyUpdate: (doc: unknown, update: Uint8Array) => void;
  encodeStateAsUpdate: (doc: unknown) => Uint8Array;
};

const hadWindow = "window" in globalThis;
if (!hadWindow) Object.assign(globalThis, { window: new Window(), document: new Window().document });
const { createRoot } = await import("react-dom/client");
const { useMindMapStore, fileBaseRevisions, createMemoryOfflineStorage, setOfflineStorageForTests, KeepCopyBanner, keepAsCopy, LocaleProvider } = await import("@bloommd/ui");
if (!hadWindow) {
  Reflect.deleteProperty(globalThis, "window");
  Reflect.deleteProperty(globalThis, "document");
}

let mode: "file" | "database" = "file";
/** A file mode server with a sync server: its conflict dialog starts the note over. */
let fileSync = false;
let root_: string;
/** The stored note in database mode. */
let cloud: { markdown: string; version: number };
/** Notes created in database mode, by file name. */
let cloudCopies: Map<string, string>;
/** Sync tickets asked for, and how many of the next ones are refused. */
let tickets = 0;
let refusedTickets = 0;

const storage = () => ({ mode: "database" as const, documentId: "22222222-2222-4222-8222-222222222222", workspaceId: "33333333-3333-4333-8333-333333333333", version: cloud.version });
const cloudDocument = (name = "a.md"): MindMapDocument => {
  const copy = cloudCopies.get(name);
  return copy === undefined
    ? { ...parseFile("a.md", cloud.markdown), storage: storage() }
    : { ...parseFile(name, copy), storage: { ...storage(), documentId: "44444444-4444-4444-8444-444444444444", version: 1 } };
};

// File mode is the real storage on a temp folder; database mode reads the note from memory.
const { getMindmapStorage: fileStorage } = await import("../../lib/mindmap-storage");
mock.module("../../lib/auth", () => ({
  getApiRequestIdentity: async () => mode === "file"
    ? { authKind: "anonymous" }
    : { authKind: "session", userId: "11111111-1111-4111-8111-111111111111", email: "tester@example.test" },
}));
mock.module("../../lib/mindmap-storage", () => ({
  getMindmapStorage: async (...args: Parameters<typeof fileStorage>) => mode === "file" ? fileStorage(...args) : { mode: "database", workspace: { id: "33333333-3333-4333-8333-333333333333", role: "owner" }, read: async (name: string) => cloudDocument(name), list: async () => [] },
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
    createThroughSyncServer: async (input: { filename: string; markdown: string }) => {
      cloudCopies.set(input.filename, input.markdown);
      return { filePath: input.filename, frontmatter: {}, storage: cloudDocument(input.filename).storage, version: 1 };
    },
  };
});

let openNote: (filename: string) => void = () => undefined;
let save: () => Promise<unknown> = async () => undefined;
let reloadPage: () => Promise<unknown> = async () => undefined;
let openHistory: () => unknown = () => undefined;
let restore: (revision: unknown) => Promise<unknown> = async () => undefined;
const nothing = () => null;
const t = new Proxy({}, { get: (_, key) => String(key) });

mock.module("@bloommd/ui", () => ({
  MindMapCanvas: nothing,
  ResizableEditor: nothing,
  Toolbar: forwardRef(function Toolbar({ onSaveFile, onReload, onOpenHistory }: { onSaveFile: (doc: unknown) => Promise<unknown>; onReload: () => Promise<unknown>; onOpenHistory?: () => unknown }, _ref) {
    reloadPage = onReload;
    openHistory = () => onOpenHistory?.();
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
  NoteHistoryDialog: ({ onRestore }: { onRestore: (revision: unknown) => Promise<unknown> }) => {
    restore = onRestore;
    return null;
  },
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
      <button data-testid="conflict-reload" onClick={() => onResolve("reload")} />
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
  if (path === "/api/config") return json(mode === "database" || fileSync ? { syncUrl: "ws://test/ws" } : {});
  if (path === "/api/sync-ticket") {
    tickets += 1;
    if (refusedTickets > 0) {
      refusedTickets -= 1;
      return new Response("unavailable", { status: 503 });
    }
    return json({ websocketUrl: `ws://test/ws/a.md?ticket=${tickets}`, permission: "write" });
  }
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
  cloudCopies = new Map();
  tickets = 0;
  refusedTickets = 0;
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
  // With a sync server the page leaves its session 250 ms after unmounting: not into the next test.
  if (fileSync) await new Promise((resolve) => setTimeout(resolve, 300));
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
    // With a sync server the page opens and joins the note by itself.
    if (fileSync) await until(() => useMindMapStore.getState().syncProvider !== null);
    else {
      await open("a.md");
      await until(() => titles().includes("Kind"));
      await act(async () => useMindMapStore.getState().connectSyncUrl("ws://test/ws/a.md"));
    }
    await ticks();
    const child = [...useMindMapStore.getState().document!.nodes.values()].find((node) => node.title === "Kind")!;
    await act(async () => useMindMapStore.getState().renameNode(child.id, "Nur auf diesem Geraet"));
    await ticks();
    await act(async () => Socket.instances.at(-1)!.onclose?.({ code: 4014, reason: "document-conflict" }));
    // The button, not the banner: the banner also shows the outcome an earlier test left behind.
    await until(() => queue.records.has("local:original-1") && shown("keep-copy-button") !== null);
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

  test("opening the note again from the list keeps the conflict, its way out and the input (#1560)", async () => {
    await stuck();
    const provider = useMindMapStore.getState().syncProvider;

    await act(async () => openNote("a.md"));
    await ticks(60);

    expect(useMindMapStore.getState().syncProvider).toBe(provider);
    expect(useMindMapStore.getState().syncStatus).toBe("failed");
    expect(useMindMapStore.getState().syncFailure?.kind).toBe("document-conflict");
    expect(shown("keep-copy-button")).not.toBeNull();
    expect(titles()).toContain("Nur auf diesem Geraet");

    // Input made after the click goes where the earlier input went: into the queue of this device.
    const child = [...useMindMapStore.getState().document!.nodes.values()].find((node) => node.title === "Nur auf diesem Geraet")!;
    await act(async () => useMindMapStore.getState().renameNode(child.id, "Danach getippt"));
    await ticks();
    await click("keep-copy-button");
    await until(() => shown("keep-copy-open") !== null);
    await ticks();
    const copies = (await readdir(root_)).filter((name) => name.includes("-kopie-"));
    expect(copies).toHaveLength(1);
    expect(await readFile(join(root_, copies[0]!), "utf8")).toContain("Danach getippt");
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

  test("the copy is stored but cannot be read back: the message names it", async () => {
    await stuck();
    const real = globalThis.fetch as unknown as typeof answer;
    Object.defineProperty(globalThis, "fetch", { configurable: true, writable: true, value: async (url: string, init?: { method?: string; body?: string }) => !init?.method && url.includes("-kopie-") ? new Response("{}", { status: 500 }) : real(url, init) });
    await click("keep-copy-button");
    await until(() => shown("keep-copy-open") !== null);
    Object.defineProperty(globalThis, "fetch", { configurable: true, writable: true, value: real });

    expect((await readdir(root_)).filter((name) => name.includes("-kopie-"))).toHaveLength(1);
    expect(shown("keep-copy-banner")).toContain("keepCopyUnread keepCopyKept");
    expect(titles()).toContain("Nur auf diesem Geraet");
  });

  /** A second writer changes the queue while the shared note is read, and its copy is refused. */
  async function keptQueue() {
    await stuck();
    const real = globalThis.fetch as unknown as typeof answer;
    const mine = queue.records.get("local:original-1")!;
    let posts = 0;
    Object.defineProperty(globalThis, "fetch", { configurable: true, writable: true, value: async (url: string, init?: { method?: string; body?: string }) => {
      if (init?.method === "POST" && url.startsWith("/api/mindmaps") && (posts += 1) > 1) return new Response("{}", { status: 500 });
      if (posts === 1 && !init?.method && url.startsWith("/api/mindmaps/a.md")) {
        const theirs = new Y.Doc();
        Y.applyUpdate(theirs, mine.state);
        theirs.getMap("meta").set("preamble", "Fremd");
        await queue.save("local:original-1", { ...mine, state: Y.encodeStateAsUpdate(theirs), savedAt: mine.savedAt + 1 });
      }
      return real(url, init);
    } });
    await click("keep-copy-button");
    await until(() => shown("keep-copy-open") !== null);
    await ticks();
    Object.defineProperty(globalThis, "fetch", { configurable: true, writable: true, value: real });
  }

  const rename = async (from: string, to: string) => {
    const node = [...useMindMapStore.getState().document!.nodes.values()].find((entry) => entry.title === from)!;
    await act(async () => useMindMapStore.getState().renameNode(node.id, to));
    await ticks();
  };
  const unloadRefused = () => {
    const event = new window.Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  };
  const disabled = (testId: string) => (document.querySelector(`[data-testid="${testId}"]`) as HTMLButtonElement).disabled;

  test("queue-kept, then typing: the page warns, locks the copy and does not leave the note", async () => {
    await keptQueue();
    // What is on screen is in the copy: nothing to warn about yet.
    expect(shown("keep-copy-unstored")).toBeNull();
    expect(disabled("keep-copy-open")).toBe(false);

    await rename("Nur auf diesem Geraet", "Spaet getippt");
    expect(shown("keep-copy-unstored")).toBe("keepCopyUnstored");
    expect(disabled("keep-copy-open")).toBe(true);
    expect(unloadRefused()).toBe(true);

    const [copy] = (await readdir(root_)).filter((name) => name.includes("-kopie-"));
    await act(async () => openNote(copy!));
    await ticks(40);
    expect(titles()).toContain("Spaet getippt");
    expect(await readFile(join(root_, "a.md"), "utf8")).toBe(original);

    // The button is the way out: it copies what was typed and releases the queue.
    await click("keep-copy-button");
    await until(() => shown("keep-copy-unstored") === null && titles().includes("Kind"));
    await ticks();
    const texts = await Promise.all((await readdir(root_)).filter((name) => name.includes("-kopie-")).map((name) => readFile(join(root_, name), "utf8")));
    expect(texts.some((text) => text.includes("Spaet getippt"))).toBe(true);
    expect(unloadRefused()).toBe(false);
  });

  test("queue-kept, then typing: reload keeps the screen and says why", async () => {
    await keptQueue();
    await rename("Nur auf diesem Geraet", "Spaet getippt");

    await act(async () => void (await reloadPage()));
    await ticks();

    expect(titles()).toContain("Spaet getippt");
    expect(shown("app-notice")).toContain("Du bleibst im Dokument");
    // At the bottom: at the top the notice covers the button that is the way out.
    const place = document.querySelector('[data-testid="app-notice"]')!.getAttribute("class")!;
    expect(place).toContain("bottom-20");
    expect(place).not.toContain("top-16");
    expect(unloadRefused()).toBe(true);
  });

  test("queue-kept, then typing: an older version is not restored over it", async () => {
    await keptQueue();
    await rename("Nur auf diesem Geraet", "Spaet getippt");
    await act(async () => void (await openHistory()));
    await ticks();

    let refused = false;
    await act(async () => void (await restore({ id: "r1" }).catch(() => (refused = true))));
    await ticks();

    expect(refused).toBe(true);
    expect(titles()).toContain("Spaet getippt");
    expect(useMindMapStore.getState().syncProvider).not.toBeNull();
    expect(shown("app-notice")).toContain("Du bleibst im Dokument");
  });

  test("queue-kept: a save does not start the note over and drop the queued record", async () => {
    await keptQueue();
    const record = queue.records.get("local:original-1")!;

    await act(async () => void (await save()));
    await ticks(60);

    expect(statuses).toEqual([200]);
    expect(queue.records.get("local:original-1")).toEqual(record);
  });

  test("another tab queued after the refusal, this tab types on: both inputs are stored, nothing to warn about (#1580)", async () => {
    await stuck();
    await ticks();
    const mine = queue.records.get("local:original-1")!;
    const theirs = new Y.Doc();
    Y.applyUpdate(theirs, mine.state);
    theirs.getMap("meta").set("preamble", "Aus dem zweiten Tab");
    await queue.save("local:original-1", { ...mine, state: Y.encodeStateAsUpdate(theirs), savedAt: mine.savedAt + 2 });

    await rename("Nur auf diesem Geraet", "Weiter getippt");
    await until(() => {
      const stored = queue.records.get("local:original-1");
      if (!stored) return false;
      const doc = new Y.Doc();
      Y.applyUpdate(doc, stored.state);
      return doc.getMap("meta").get("preamble") === "Aus dem zweiten Tab" && new TextDecoder().decode(stored.state).includes("Weiter getippt");
    });
    expect(shown("keep-copy-unstored")).toBeNull();
    expect(unloadRefused()).toBe(false);
  });

  test("another tab queued under another history after the refusal, this tab types on: its record is not written over (#1564)", async () => {
    await stuck();
    await ticks();
    const mine = queue.records.get("local:original-1")!;
    const theirs = new Y.Doc();
    Y.applyUpdate(theirs, mine.state);
    theirs.getMap("meta").set("preamble", "Aus dem zweiten Tab");
    await queue.save("local:original-1", { ...mine, state: Y.encodeStateAsUpdate(theirs), savedAt: mine.savedAt + 2, lineageId: "another-room" });
    const record = queue.records.get("local:original-1")!;

    await rename("Nur auf diesem Geraet", "Weiter getippt");
    // The queue is written a moment after the edit.
    await until(() => shown("keep-copy-unstored") !== null);
    expect(queue.records.get("local:original-1")).toEqual(record);
    expect(unloadRefused()).toBe(true);

    await click("keep-copy-button");
    await until(() => shown("keep-copy-open") !== null && titles().includes("Kind"));
    await ticks();
    const texts = await Promise.all((await readdir(root_)).filter((name) => name.includes("-kopie-")).map((name) => readFile(join(root_, name), "utf8")));
    expect(texts.some((text) => text.includes("Weiter getippt"))).toBe(true);
    expect(texts.some((text) => text.includes("Aus dem zweiten Tab"))).toBe(true);
    expect(unloadRefused()).toBe(false);
  });

  describe("conflict dialog with a second tab (#1564)", () => {
  beforeAll(() => void (fileSync = true));
  afterAll(() => void (fileSync = false));

  /** A second tab queues input this session never had. */
  async function secondTab() {
    const mine = queue.records.get("local:original-1")!;
    const theirs = new Y.Doc();
    Y.applyUpdate(theirs, mine.state);
    theirs.getMap("meta").set("preamble", "Aus dem zweiten Tab");
    await queue.save("local:original-1", { ...mine, state: Y.encodeStateAsUpdate(theirs), savedAt: mine.savedAt + 2 });
    return queue.records.get("local:original-1")!;
  }

  /** The file changed outside: the next save opens the conflict dialog. */
  async function conflict() {
    await writeFile(join(root_, "a.md"), `---\nid: original-1\n---\n${note("Extern")}`);
    await act(async () => void (await save()));
    await until(() => shown("conflict-mine") !== null);
  }

  const withSecondTab = async () => (await Promise.all((await readdir(root_)).filter((name) => name.includes("-kopie-")).map(async (name) => ({ name, text: await readFile(join(root_, name), "utf8") })))).filter((copy) => copy.text.includes("Aus dem zweiten Tab"));

  for (const choice of ["reload", "keep-mine", "save-copy"]) {
    test(`queue-kept, conflict, ${choice}: what the second tab queued becomes a copy that the notice names (#1564)`, async () => {
      await keptQueue();
      await conflict();
      await secondTab();

      await click(`conflict-${choice}`);
      await until(() => !queue.records.get("local:original-1") && shown("app-notice") !== null);
      await ticks();

      const copies = await withSecondTab();
      expect(copies).toHaveLength(1);
      expect(copies[0]!.text).not.toContain("id: original-1");
      expect(shown("app-notice")).toContain("Sie liegen jetzt in der Kopie");
      // The other tab is dealt with: the banner no longer asks to close it.
      expect(shown("keep-copy-banner") ?? "").not.toContain("keepCopyQueueKept");
    });
  }

  test("conflict without a queue on hold: what the second tab queued becomes a copy too (#1564)", async () => {
    await stuck();
    await conflict();
    // Nothing of this session is written after the second tab.
    await ticks();
    await secondTab();

    await click("conflict-reload");
    await until(() => titles().includes("Extern"));
    await ticks();

    expect(await withSecondTab()).toHaveLength(1);
  });

  test("conflict, the copy is refused: the queue stays, the screen is not replaced, the dialog asks again (#1564)", async () => {
    await keptQueue();
    await conflict();
    const record = await secondTab();
    const real = globalThis.fetch as unknown as typeof answer;
    Object.defineProperty(globalThis, "fetch", { configurable: true, writable: true, value: async (url: string, init?: { method?: string; body?: string }) =>
      init?.method === "POST" && url.startsWith("/api/mindmaps") ? new Response("{}", { status: 500 }) : real(url, init) });

    await click("conflict-reload");
    await ticks(60);

    expect(queue.records.get("local:original-1")).toEqual(record);
    expect(titles()).toContain("Nur auf diesem Geraet");
    expect(shown("app-notice")).toContain("ließen sich nicht sichern");
    expect(shown("conflict-mine")).not.toBeNull();
    // Away from the dialog's buttons.
    expect(document.querySelector('[data-testid="app-notice"]')!.getAttribute("class")).toContain("top-2");

    // Once copies work again, the same choice goes through.
    Object.defineProperty(globalThis, "fetch", { configurable: true, writable: true, value: real });
    await click("conflict-reload");
    await until(() => titles().includes("Extern"));
    await ticks();
    expect(await withSecondTab()).toHaveLength(1);
    expect(queue.records.get("local:original-1")?.state).not.toEqual(record.state);
  });


  const allCopies = async () => Promise.all((await readdir(root_)).filter((name) => name.includes("-kopie-")).map((name) => readFile(join(root_, name), "utf8")));
  const copyPost = (url: string, init?: { method?: string }) => init?.method === "POST" && url.startsWith("/api/mindmaps");

  test("conflict, typing while the second tab is copied: its record stays, the notice names the copy (#1564)", async () => {
    await stuck();
    await conflict();
    await ticks();
    const record = await secondTab();
    const real = globalThis.fetch as unknown as typeof answer;
    Object.defineProperty(globalThis, "fetch", { configurable: true, writable: true, value: async (url: string, init?: { method?: string; body?: string }) => {
      if (copyPost(url, init)) {
        const node = [...useMindMapStore.getState().document!.nodes.values()].find((entry) => entry.title === "Nur auf diesem Geraet")!;
        useMindMapStore.getState().renameNode(node.id, "Waehrend der Kopie");
      }
      return real(url, init);
    } });

    await click("conflict-reload");
    await until(() => shown("app-notice") !== null);
    await ticks(60);
    Object.defineProperty(globalThis, "fetch", { configurable: true, writable: true, value: real });

    expect(queue.records.get("local:original-1")).toEqual(record);
    expect(titles()).toContain("Waehrend der Kopie");
    const [copy] = await withSecondTab();
    expect(shown("app-notice")).toContain("weitergetippt");
    expect(shown("app-notice")).toContain("bleiben vorgemerkt");
    expect(shown("app-notice")).toContain(`Angelegt wurde die Kopie „${copy!.name}“`);
    expect(shown("conflict-mine")).toContain("Waehrend der Kopie");
  });

  test("conflict asked again, then typing: the dialog is renewed with what is on screen (#1564)", async () => {
    await keptQueue();
    await conflict();
    await secondTab();
    const real = globalThis.fetch as unknown as typeof answer;
    Object.defineProperty(globalThis, "fetch", { configurable: true, writable: true, value: async (url: string, init?: { method?: string; body?: string }) => copyPost(url, init) ? new Response("{}", { status: 500 }) : real(url, init) });
    await click("conflict-reload");
    await ticks(60);
    await rename("Nur auf diesem Geraet", "Nach dem Dialog");
    // Refused once more: the next dialog carries the new text.
    await click("conflict-reload");
    await ticks(60);
    expect(shown("conflict-mine")).toContain("Nach dem Dialog");

    Object.defineProperty(globalThis, "fetch", { configurable: true, writable: true, value: real });
    await rename("Nach dem Dialog", "Zuletzt getippt");
    await click("conflict-save-copy");
    await until(() => !queue.records.get("local:original-1"));
    await ticks(60);
    expect((await allCopies()).some((text) => text.includes("Zuletzt getippt"))).toBe(true);
  });

  test("conflict, the copy cannot be read back: the notice names it all the same (#1564)", async () => {
    await keptQueue();
    await conflict();
    await secondTab();
    const real = globalThis.fetch as unknown as typeof answer;
    let posted = false;
    Object.defineProperty(globalThis, "fetch", { configurable: true, writable: true, value: async (url: string, init?: { method?: string; body?: string }) => {
      if (copyPost(url, init)) posted = true;
      return posted && !init?.method && url.includes("-kopie-") ? new Response("{}", { status: 500 }) : real(url, init);
    } });
    await click("conflict-reload");
    await ticks(60);
    Object.defineProperty(globalThis, "fetch", { configurable: true, writable: true, value: real });

    const [copy] = await withSecondTab();
    expect(shown("app-notice")).toContain(`die Kopie „${copy!.name}“. Sie ist vielleicht unvollständig.`);
    expect(queue.records.has("local:original-1")).toBe(true);
  });
  });

  test("the copy waits for the save that is under way", async () => {
    await stuck();
    const real = globalThis.fetch as unknown as typeof answer;
    let answerSave: () => void = () => undefined;
    const posts: string[] = [];
    Object.defineProperty(globalThis, "fetch", { configurable: true, writable: true, value: async (url: string, init?: { method?: string; body?: string }) => {
      if (init?.method === "PUT") return new Promise<Response>((resolve) => (answerSave = () => resolve(new Response("unavailable", { status: 500 }))));
      if (init?.method === "POST" && url.startsWith("/api/mindmaps")) posts.push(url);
      return real(url, init);
    } });
    let saving: Promise<unknown> = Promise.resolve();
    await act(async () => void (saving = save().catch(() => undefined)));
    await ticks();
    await click("keep-copy-button");
    await ticks(60);
    expect(posts).toHaveLength(0);

    await act(async () => answerSave());
    await act(async () => void (await saving));
    await until(() => shown("keep-copy-open") !== null);
    expect(posts.length).toBeGreaterThan(0);
    Object.defineProperty(globalThis, "fetch", { configurable: true, writable: true, value: real });
  });

  test("queue-kept with everything copied: the note can be left without writing it", async () => {
    await keptQueue();
    const [copy] = (await readdir(root_)).filter((name) => name.includes("-kopie-"));
    await click("keep-copy-open");
    await until(() => useMindMapStore.getState().document!.filePath.endsWith(copy!));
    expect(await readFile(join(root_, "a.md"), "utf8")).toBe(original);
    expect(statuses).toEqual([]);
    expect(queue.records.has("local:original-1")).toBe(true);
  });

  test("the copy has the same title: its tab says that it is the copy", async () => {
    await stuck();
    await click("keep-copy-button");
    await until(() => shown("keep-copy-open") !== null);
    expect(shown("mindmap-tab-copy")).toBeNull();
    await click("keep-copy-open");
    await until(() => shown("mindmap-tab-copy") !== null);
    expect(shown("mindmap-tab-copy")).toBe("(Kopie)");
    expect(document.querySelectorAll('[data-testid="mindmap-tab-copy"]')).toHaveLength(1);
  });
});

describe("keep my version as a copy, database mode (#1378)", () => {
  let previousSocket: typeof WebSocket;
  let queue: ReturnType<typeof createMemoryOfflineStorage>;
  const KEY_PART = "22222222-2222-4222-8222-222222222222";
  const sharedNote = `---\nid: original-1\n---\n${note("Kind")}`;

  beforeEach(async () => {
    mode = "database";
    previousSocket = globalThis.WebSocket;
    globalThis.WebSocket = Socket as unknown as typeof WebSocket;
    Socket.instances = [];
    queue = createMemoryOfflineStorage();
    setOfflineStorageForTests(queue);
    cloud = { markdown: sharedNote, version: 1 };
    await mount();
    await until(() => Socket.instances.length > 0);
    await ticks();
  });

  afterEach(async () => {
    await act(async () => useMindMapStore.getState().disconnectSync());
    setOfflineStorageForTests(undefined);
    globalThis.WebSocket = previousSocket;
    mode = "file";
  });

  async function stuck() {
    const child = [...useMindMapStore.getState().document!.nodes.values()].find((node) => node.title === "Kind")!;
    await act(async () => useMindMapStore.getState().renameNode(child.id, "Nur auf diesem Geraet"));
    await ticks();
    await act(async () => Socket.instances.at(-1)!.onclose?.({ code: 4014, reason: "document-conflict" }));
    // The banner follows the close after the provider's own saves: wait for it, not for a fixed time.
    await until(() => shown("keep-copy-button") !== null);
  }

  test("out with one click: the copy is created through the sync server, the shared note is not written", async () => {
    await stuck();
    const sockets = Socket.instances.length;
    await click("keep-copy-button");
    await until(() => shown("keep-copy-open") !== null && Socket.instances.length > sockets);
    await ticks();

    expect([...cloudCopies.values()].join()).toContain("Nur auf diesem Geraet");
    expect(cloud).toEqual({ markdown: sharedNote, version: 1 });
    expect(statuses).toEqual([]);
    expect(titles()).toContain("Kind");
    expect([...queue.records.keys()].filter((key) => key.includes(KEY_PART))).toEqual([]);
  });

  test("the ticket for joining again is refused: it is asked for again", async () => {
    await stuck();
    const sockets = Socket.instances.length;
    const before = tickets;
    refusedTickets = 1;
    await click("keep-copy-button");
    for (let i = 0; i < 1500 && Socket.instances.length === sockets; i += 1) await tick();

    expect(tickets).toBeGreaterThanOrEqual(before + 2);
    expect(Socket.instances.length).toBeGreaterThan(sockets);
  });
});
