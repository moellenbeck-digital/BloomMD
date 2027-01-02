import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { act, forwardRef } from "react";
import type { Root } from "react-dom/client";
import { Window } from "happy-dom";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseFile, serializeToMarkdown, yDocToDocument, type MindMapDocument } from "@bloommd/core";
import { readdir } from "node:fs/promises";

// Ticket #1406: "keep my version" may only replace the version the conflict dialog showed.
// The page, the store and the save route run for real; the shared UI, the sign-in, the storage
// selection and the sync server are replaced.

// No dependency of the app itself: the instance the store uses.
const Y = await import(Bun.resolveSync("yjs", join(import.meta.dir, "../../../../../packages/ui")));

const hadWindow = "window" in globalThis;
if (!hadWindow) Object.assign(globalThis, { window: new Window(), document: new Window().document });
const { createRoot } = await import("react-dom/client");
const { useMindMapStore, fileBaseRevisions, createMemoryOfflineStorage, setOfflineStorageForTests } = await import("@bloommd/ui");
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
let reload: () => Promise<void> = async () => undefined;
/** Set for the reload tests: with a sync server the page asks the store for a session. */
let syncUrl: string | undefined;
const nothing = () => null;
const t = new Proxy({}, { get: (_, key) => String(key) });

mock.module("@bloommd/ui", () => ({
  MindMapCanvas: nothing,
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
  KeepCopyBanner: nothing,
  keepAsCopy: async () => null,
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
      <button data-testid="conflict-reload" onClick={() => onResolve("reload")} />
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
/** Set: what the next saves are answered with instead of the save route (#1424). */
let refusal: { status: number; body: string } | null;
/** Set: runs after a save was refused as a conflict, before the app gets that answer (#1564). */
let whileSaving: (() => void) | null;
/** Note reads the server has answered. */
let reads = 0;
/** Set by the tests with a sync session: its server is never reachable. */
let syncServer = "";
/** Holds back note reads until released. */
let held: { waiting: number; release: Promise<void> } | null = null;

const json = (data: unknown) => new Response(JSON.stringify(data), { headers: { "Content-Type": "application/json" } });

async function answer(url: string, init?: { method?: string; body?: string }): Promise<Response> {
  const path = url.split("?")[0]!;
  if (syncServer && path === "/api/config") return json({ syncUrl: syncServer });
  if (syncServer && path === "/api/sync-ticket") return json({ websocketUrl: `${syncServer}a` });
  const name = /^\/api\/mindmaps\/([^/]+)$/.exec(path)?.[1];
  if (name) {
    const request = new Request(`http://localhost${url}`, { method: init?.method ?? "GET", body: init?.body, headers: { "Content-Type": "application/json", Origin: "http://localhost" } });
    const params = { params: Promise.resolve({ filename: decodeURIComponent(name) }) };
    if (init?.method !== "PUT") {
      if (held) {
        held.waiting += 1;
        await held.release;
      }
      const read = await route.GET(request, params);
      reads += 1;
      return read;
    }
    const response = refusal ? new Response(refusal.body, { status: refusal.status }) : await route.PUT(request, params);
    statuses.push(response.status);
    if (response.status === 409) whileSaving?.();
    return response;
  }
  // Only the file store of this test can create a note; the database stand-in answers as before.
  if (mode === "file" && path === "/api/mindmaps" && init?.method === "POST") return listRoute.POST(new Request(`http://localhost${url}`, { method: "POST", body: init.body, headers: { "Content-Type": "application/json", Origin: "http://localhost" } }));
  if (path === "/api/config") return json({ syncUrl });
  if (path === "/api/sync-ticket") return json({ websocketUrl: "ws://test/ws/a.md", permission: "write" });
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

/** The note is open with an edit, someone else wrote "Fremd-1", and saving showed the dialog. */
async function conflictingSave(first = note("Fremd-1")) {
  // The note is on screen since the mount, so its path says nothing about this opening. An edit made while
  // the read is under way is saved first (#1262): that second save would answer after the dialog opened.
  const readsBefore = reads;
  await act(async () => openNote("a.md"));
  // With a sync session the note of the mount is already joined and is not read again.
  if (syncServer) await until(() => useMindMapStore.getState().syncProvider !== null);
  else await until(() => reads > readsBefore);
  for (let i = 0; i < 10; i += 1) await tick();
  await until(() => useMindMapStore.getState().document?.filePath.endsWith("a.md") === true);
  await act(async () => {
    const { document: doc, updateNodeContent } = useMindMapStore.getState();
    updateNodeContent(doc!.rootId, "Meine Eingabe");
  });
  await foreign(first);
  await act(async () => void (await save()));
  await until(() => shown("conflict-theirs") !== null);
  statuses = [];
}

/** Clicks and waits for the answer of the save. */
async function keepMine() {
  const before = statuses.length;
  await act(async () => (document.querySelector('[data-testid="conflict-keep-mine"]') as HTMLElement).click());
  await until(() => statuses.length > before);
  for (let i = 0; i < 10; i += 1) await tick();
}

const env = ["BLOOMMD_DIR", "BLOOMMD_STORAGE_MODE", "BLOOMMD_LOCK_DIR"] as const;
const previousEnv = env.map((name) => process.env[name]);
beforeAll(async () => {
  root_ = await mkdtemp(join(tmpdir(), "bloommd-page-conflict-"));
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
  refusal = null;
  whileSaving = null;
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

for (const storageMode of ["file", "database"] as const) {
  describe(`keep my version, ${storageMode} mode (#1406)`, () => {
    beforeEach(async () => {
      mode = storageMode;
      await mount();
    });

    test("nothing changed since the dialog opened: mine is stored", async () => {
      await conflictingSave();
      await keepMine();
      expect(statuses).toEqual([200]);
      expect(await stored()).toContain("Meine Eingabe");
      expect(shown("conflict-theirs")).toBeNull();
    });

    test("typed while the refused save was under way: it is part of mine (#1564)", async () => {
      whileSaving = () => {
        whileSaving = null;
        // A new node replaces the document object, unlike text typed into an existing one.
        const { document: doc, addChildNode } = useMindMapStore.getState();
        addChildNode(doc!.rootId, "Danach getippt");
      };
      await conflictingSave();
      expect(shown("conflict-mine")).toContain("Danach getippt");
      await keepMine();
      expect(await stored()).toContain("Danach getippt");
    });

    test("a later change is asked about again, then mine replaces exactly that one", async () => {
      await conflictingSave();
      await foreign(note("Fremd-2"));
      await keepMine();
      expect(await stored()).toBe(note("Fremd-2"));
      expect(shown("conflict-theirs")).toContain("Fremd-2");
      expect(shown("conflict-mine")).toContain("Meine Eingabe");
      await keepMine();
      expect(statuses).toEqual([409, 200]);
      expect(await stored()).toContain("Meine Eingabe");
      expect(shown("conflict-theirs")).toBeNull();
    });
  });
}

describe("keep my version, file mode: what the file looks like (#1406)", () => {
  beforeEach(async () => {
    mode = "file";
    await mount();
  });

  test("a file the app would write differently (YAML head, CRLF, loose spacing) is not asked about twice", async () => {
    await conflictingSave("---\r\ntitle: a\r\nfremd: 1\r\n---\r\n\r\n# a\r\n\r\n\r\n\r\n## Fremd-1\r\n* Punkt\r\nText   \r\n");
    await keepMine();
    expect(statuses).toEqual([200]);
    expect(await stored()).toContain("Meine Eingabe");
  });

  test("the file was deleted or renamed meanwhile: nothing is created and mine stays in the dialog", async () => {
    await conflictingSave();
    await rm(join(root_, "a.md"));
    await keepMine();
    expect(statuses[0]).toBeGreaterThanOrEqual(400);
    expect(await Bun.file(join(root_, "a.md")).exists()).toBe(false);
    expect(shown("conflict-mine")).toContain("Meine Eingabe");
  });
});

// The answer to the dialog drops what it settled from the offline queue (#1419), and nothing else.
describe("conflict dialog with a sync session (#1419)", () => {
  let queue: ReturnType<typeof createMemoryOfflineStorage>;
  let records: Map<string, Parameters<typeof queue.save>[1]>;
  let load: typeof queue.load;
  let clear: typeof queue.clearIfUnchanged;
  /** How often the queue was removed. */
  let cleared: number;

  const titles = (doc: MindMapDocument) => [...doc.nodes.values()].map((node) => node.title);
  const queuedTitles = () => [...records.values()].flatMap((record) => {
    const doc = new Y.Doc();
    Y.applyUpdate(doc, record.state);
    return titles(yDocToDocument(doc));
  });
  const screenTitles = () => titles(useMindMapStore.getState().document!);
  const answerDialog = (testId: string) => act(async () => (document.querySelector(`[data-testid="${testId}"]`) as HTMLElement).click());

  beforeEach(async () => {
    // Leaving the page ends the session 250 ms later: the timer of the test before must not end this one.
    await new Promise((resolve) => setTimeout(resolve, 300));
    mode = "database";
    syncServer = "ws://127.0.0.1:9/ws/";
    queue = createMemoryOfflineStorage();
    records = new Map();
    cleared = 0;
    const { save: write, load: read, clearIfUnchanged: remove } = queue;
    queue.save = async (key, record) => {
      records.set(key, record);
      await write.call(queue, key, record);
    };
    // The session writes through the checked write (#1580): what it stored is what the queue now holds.
    const { saveIfContained: writeChecked } = queue;
    queue.saveIfContained = async (key, record) => {
      const stored = await writeChecked.call(queue, key, record);
      if (stored) records.set(key, (await read.call(queue, key))!);
      return stored;
    };
    load = (key) => read.call(queue, key);
    clear = async (key, record) => {
      cleared += 1;
      records.delete(key);
      return remove.call(queue, key, record);
    };
    queue.load = load;
    queue.clearIfUnchanged = clear;
    setOfflineStorageForTests(queue);
    await mount();
    await conflictingSave();
    await until(() => useMindMapStore.getState().syncProvider !== null && queuedTitles().length > 0);
  });
  afterEach(async () => {
    held = null;
    await act(async () => useMindMapStore.getState().discardSync());
    setOfflineStorageForTests(undefined);
    syncServer = "";
  });

  for (const choice of ["conflict-keep-mine", "conflict-reload", "conflict-save-copy"]) {
    test(`${choice}: a rename while the note is loading is kept`, async () => {
      let release!: () => void;
      held = { waiting: 0, release: new Promise<void>((resolve) => { release = resolve; }) };
      await answerDialog(choice);
      await until(() => held!.waiting > 0);
      await act(async () => {
        const { document: doc, renameNode } = useMindMapStore.getState();
        renameNode([...doc!.nodes.values()].find((node) => node.id !== doc!.rootId)!.id, "Beim Laden umbenannt");
      });
      await act(async () => release());
      held = null;
      await until(() => useMindMapStore.getState().syncProvider !== null);
      await until(() => screenTitles().includes("Beim Laden umbenannt"));
      expect(queuedTitles()).toContain("Beim Laden umbenannt");
      expect(cleared).toBe(0);
    });

    test(`${choice}: without new input the settled edits leave the queue`, async () => {
      await answerDialog(choice);
      // The join after it stores a new record, so the removal itself is what counts.
      await until(() => cleared === 1 && useMindMapStore.getState().syncProvider !== null);
    });
  }

  for (const choice of ["conflict-keep-mine", "conflict-reload", "conflict-save-copy"]) {
    test(`${choice}: a session rebuilt under the dialog keeps its queue, even at the same edit count`, async () => {
      // A queue restored late replaces the document and counts edits from the start again.
      const shown = useMindMapStore.getState().editRevision;
      await act(async () => {
        const { document: doc, setDocument, connectSyncUrl } = useMindMapStore.getState();
        setDocument(doc);
        connectSyncUrl("ws://127.0.0.1:9/ws/a.md");
      });
      await until(() => useMindMapStore.getState().syncProvider !== null && useMindMapStore.getState().offlinePending);
      await act(async () => {
        const { document: doc, updateNodeContent } = useMindMapStore.getState();
        for (let i = 0; i < shown; i += 1) updateNodeContent(doc!.rootId, `Später ${i}`);
      });
      expect(useMindMapStore.getState().editRevision).toBe(shown);
      cleared = 0;
      await answerDialog(choice);
      for (let i = 0; i < 40; i += 1) await tick();
      expect(cleared).toBe(0);
    });
  }

  // "mine" is what is on screen when the dialog is answered (#1564): input it holds is settled with it.
  for (const [choice, dropped] of [["conflict-keep-mine", 1], ["conflict-save-copy", 1], ["conflict-reload", 0]] as const) {
    test(`${choice}: input typed under the dialog ${dropped ? "is stored and leaves" : "stays in"} the queue`, async () => {
      await act(async () => {
        const { document: doc, renameNode } = useMindMapStore.getState();
        renameNode([...doc!.nodes.values()].find((node) => node.id !== doc!.rootId)!.id, "Unter dem Dialog");
      });
      await until(() => queuedTitles().includes("Unter dem Dialog"));
      cleared = 0;
      await answerDialog(choice);
      // The removal is what counts, and a busy machine needs more than a fixed wait for it.
      if (dropped) await until(() => cleared === dropped && useMindMapStore.getState().syncProvider !== null);
      for (let i = 0; i < 40; i += 1) await tick();
      await until(() => useMindMapStore.getState().syncProvider !== null);
      expect(cleared).toBe(dropped);
      if (choice === "conflict-keep-mine") expect(await stored()).toContain("Unter dem Dialog");
    });
  }

  // The save that opens the dialog already holds input made while it was under way (#1564).
  for (const choice of ["conflict-keep-mine", "conflict-save-copy"] as const) {
    test(`${choice}: input typed while the refused save was under way leaves the queue`, async () => {
      // A second conflict: the dialog of this save is the one under test.
      await answerDialog("conflict-reload");
      await until(() => shown("conflict-theirs") === null && screenTitles().includes("Fremd-1") && useMindMapStore.getState().syncProvider !== null);
      whileSaving = () => {
        whileSaving = null;
        const { document: doc, addChildNode } = useMindMapStore.getState();
        addChildNode(doc!.rootId, "Beim Speichern getippt");
      };
      await act(async () => {
        const { document: doc, updateNodeContent } = useMindMapStore.getState();
        updateNodeContent(doc!.rootId, "Zweite Eingabe");
      });
      await foreign(note("Fremd-2"));
      await act(async () => void (await save()));
      await until(() => shown("conflict-theirs") !== null);
      await until(() => queuedTitles().includes("Beim Speichern getippt"));
      cleared = 0;
      await answerDialog(choice);
      await until(() => cleared === 1 && useMindMapStore.getState().syncProvider !== null);
      for (let i = 0; i < 40; i += 1) await tick();
      // "keep mine": stored once. The join after it queues the stored note, which holds it. "save copy":
      // the note stays theirs, so nothing of the input may be left to arrive in it.
      if (choice === "conflict-keep-mine") expect((await stored()).split("Beim Speichern getippt").length).toBe(2);
      else expect(queuedTitles()).not.toContain("Beim Speichern getippt");
    });
  }

  // The second answer is refused too, and input made meanwhile goes into the new "mine" with its revision (#1419).
  test("asked again after a second refusal: input taken into mine leaves the queue with the next answer", async () => {
    await foreign(note("Fremd-2"));
    whileSaving = () => {
      whileSaving = null;
      const { document: doc, addChildNode } = useMindMapStore.getState();
      addChildNode(doc!.rootId, "Vor der Nachfrage getippt");
    };
    cleared = 0;
    await keepMine();
    await until(() => shown("conflict-theirs")?.includes("Fremd-2") === true);
    expect(shown("conflict-mine")).toContain("Vor der Nachfrage getippt");
    await until(() => queuedTitles().includes("Vor der Nachfrage getippt"));
    expect(cleared).toBe(0);
    await keepMine();
    await until(() => cleared === 1 && useMindMapStore.getState().syncProvider !== null);
    expect(statuses).toEqual([409, 200]);
    expect((await stored()).split("Vor der Nachfrage getippt").length).toBe(2);
  });

  test("the stored note is on screen before the queue has been read, so no input can fall between", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let reading = false;
    queue.load = async (key) => {
      reading = true;
      await gate;
      return load(key);
    };
    await answerDialog("conflict-reload");
    await until(() => reading);
    expect(screenTitles()).toContain("Fremd-1");
    queue.load = load;
    await act(async () => release());
    await until(() => useMindMapStore.getState().syncProvider !== null);
  });

  test("a queue that cannot be removed does not leave the sync off", async () => {
    queue.clearIfUnchanged = async () => { throw new Error("storage"); };
    await answerDialog("conflict-reload");
    await until(() => screenTitles().includes("Fremd-1") && useMindMapStore.getState().syncProvider !== null);
    queue.clearIfUnchanged = clear;
  });
});

// The offline queue of a file note is kept under the document id: a copy that keeps the id of its
// original shares that entry, and opening the copy lays the original's unsent changes over it.
describe("save copy, file mode: the copy is a note of its own", () => {
  class OfflineSocket {
    static OPEN = 1;
    static CONNECTING = 0;
    static CLOSED = 3;
    readyState = 0;
    binaryType = "";
    send() {}
    close() {
      this.readyState = 3;
    }
    addEventListener(_type: string, listener: () => void) {
      listener();
    }
  }
  let previousSocket: typeof WebSocket;

  beforeEach(async () => {
    mode = "file";
    previousSocket = globalThis.WebSocket;
    globalThis.WebSocket = OfflineSocket as unknown as typeof WebSocket;
    await writeFile(join(root_, "a.md"), `---\nid: original-1\n---\n${note("Kind")}`);
    await mount();
  });

  afterEach(async () => {
    await act(async () => useMindMapStore.getState().disconnectSync());
    setOfflineStorageForTests(undefined);
    globalThis.WebSocket = previousSocket;
    for (const name of await readdir(root_)) if (name.includes("-kopie-")) await rm(join(root_, name));
  });

  test("unsent changes of the original do not replace the copy when it is opened", async () => {
    await conflictingSave(`---\nid: original-1\n---\n${note("Fremd-1")}`);
    await act(async () => (document.querySelector('[data-testid="conflict-save-copy"]') as HTMLElement).click());
    let copyName: string | undefined;
    for (let i = 0; i < 500 && !copyName; i += 1) {
      await tick();
      copyName = (await readdir(root_)).find((name) => name.includes("-kopie-"));
    }
    for (let i = 0; i < 10; i += 1) await tick();
    const copy = await readFile(join(root_, copyName!), "utf8");
    expect(copy).toContain("Meine Eingabe");

    // Later the original is edited without a connection: the store itself queues the change.
    const queue = createMemoryOfflineStorage();
    setOfflineStorageForTests(queue);
    const original = parseFile("a.md", await stored());
    await act(async () => {
      useMindMapStore.getState().setDocument(original);
      useMindMapStore.getState().connectSyncUrl("ws://test/ws/a.md");
    });
    for (let i = 0; i < 20; i += 1) await tick();
    const child = [...useMindMapStore.getState().document!.nodes.values()].find((node) => node.title === "Fremd-1")!;
    await act(async () => useMindMapStore.getState().renameNode(child.id, "Nur im Original"));
    await act(async () => useMindMapStore.getState().disconnectSync());
    expect(queue.records.has("local:original-1")).toBe(true);

    await act(async () => {
      useMindMapStore.getState().setDocument(parseFile(copyName!, copy));
      useMindMapStore.getState().connectSyncUrl(`ws://test/ws/${copyName}`);
    });
    for (let i = 0; i < 20; i += 1) await tick();

    const onScreen = serializeToMarkdown(useMindMapStore.getState().document!);
    expect(onScreen).toContain("Meine Eingabe");
    expect(onScreen).not.toContain("Nur im Original");
    // The original's unsent change stays queued for the original.
    expect(queue.records.has("local:original-1")).toBe(true);
  });

  for (const { name, status, body, told } of [
    { name: "a 409 without code or conflict", status: 409, body: JSON.stringify({ error: "Document changed on the server. Reload before saving again." }), told: "Document changed on the server. Reload before saving again." },
    { name: "a 503 without code", status: 503, body: JSON.stringify({ error: "Try again later." }), told: "Try again later." },
    { name: "a 503 that is not JSON (a proxy page)", status: 503, body: "<html>Service Unavailable</html>", told: "Der Server hat die Änderung abgelehnt (HTTP 503)" },
  ]) {
    test(`${name} is told and keeps the input (#1424)`, async () => {
      await act(async () => openNote("a.md"));
      await until(() => useMindMapStore.getState().document?.filePath.endsWith("a.md") === true);
      for (let i = 0; i < 10; i += 1) await tick();
      await act(async () => {
        const { document: doc, updateNodeContent } = useMindMapStore.getState();
        updateNodeContent(doc!.rootId, "Meine Eingabe");
      });
      refusal = { status, body };
      let result: unknown;
      await act(async () => void (result = await save().catch((error: unknown) => error)));

      expect(result).toBe(false);
      expect(document.body.textContent).toContain(told);
      expect(serializeToMarkdown(useMindMapStore.getState().document!)).toContain("Meine Eingabe");
    });
  }
});

// "Reload" replaces the document, which ends its sync session.
for (const storageMode of ["file", "database"] as const) {
  describe(`reload, ${storageMode} mode (#1213)`, () => {
    const actions = useMindMapStore.getState();
    let joins = 0;
    const settle = async () => {
      for (let i = 0; i < 10; i += 1) await tick();
    };

    beforeEach(async () => {
      mode = storageMode;
      syncUrl = "ws://test";
      joins = 0;
      // The session itself is not under test: only that the page asks for one.
      useMindMapStore.setState({ connectSync: () => void (joins += 1), connectSyncUrl: () => void (joins += 1) });
      await writeFile(join(root_, "a.md"), `---\nid: note-a\n---\n${note("Kind")}`);
      await mount();
    });

    afterEach(() => {
      syncUrl = undefined;
      useMindMapStore.setState({ connectSync: actions.connectSync, connectSyncUrl: actions.connectSyncUrl });
    });

    test("the loaded note gets a sync session again", async () => {
      await until(() => joins > 0);
      await settle();
      const before = joins;
      await foreign(`---\nid: note-a\n---\n${note("Neu")}`);
      await act(async () => reload());
      await until(() => [...useMindMapStore.getState().document!.nodes.values()].some((node) => node.title === "Neu"));
      await until(() => joins > before);
      await settle();
      expect(joins).toBe(before + 1);
    });
  });
}
