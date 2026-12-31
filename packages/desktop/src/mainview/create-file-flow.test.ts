import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import React from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { Window } from "happy-dom";
import { FileStore } from "@bloommd/core";
import { documentToYDoc, hashSharedDocumentMarkdown, isWorkspaceMindMap, parseFile, parseFrontmatter, serializeForTransport, serializeToMarkdown, yDocToDocument, type MindMapDocument } from "@bloommd/core/browser";
import * as ui from "@bloommd/ui";
import { readLocalNote, saveLocalNote } from "../bun/local-note";
import { sharedBindingsAfterRename } from "../bun/shared-local-file";
import { resolveSharedConflict } from "./shared-conflict";
import { DesktopSharedMirror } from "./shared-mirror-file";

// Exercise the real App, Toolbar and Yjs store; only canvas rendering and native RPC are replaced.
mock.module("@bloommd/ui", () => ({
  ...ui,
  MindMapCanvas: () => React.createElement("div", { id: "mindmap-canvas", tabIndex: 0 }),
  ResizableEditor: () => null,
}));

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}
function wire(doc: MindMapDocument) { return { ...doc, nodes: Object.fromEntries(doc.nodes) }; }
let directory: string;
let disk: FileStore;
let fileChanged: (filename: string) => void;
let delayedWorkspace: ReturnType<typeof deferred<ReturnType<typeof wire>>> | null;
let workspaceReadStarted = false;
let delayedCreation: ReturnType<typeof deferred<void>> | null = null;
let createWritten = false;
let workspaceReads = 0;
let createdFilename = "";
let createdMarkdown = "";
let saves = 0;
let sharedNote = false;
// A connected share of one file against a real sync server in this process (#1285 step B).
let share: any = null;
let shareUrl = "";
/** Set: what app connections opened after the first one send does not reach the server until released. */
let hold: { after: number; queued: (() => void)[] } | null = null;
let sentBaseRevisions: (string[] | undefined)[] = [];
let saveFailure = false;
let backupAvailable = true;
let backupDelay: ReturnType<typeof deferred<void>> | null = null;
let backupStarted = false;
let createFailure = false;
let importResult: () => Promise<any> = async () => ({ filePath: null });
let renameFailure = false;
let saveDelay: ReturnType<typeof deferred<void>> | null = null;
let saveStarted = false;
let connected = false;
let syncEnabled = false;
let connections = 0;
let localSwitches = 0;
let folderSwitches = 0;
let saveDestinations: boolean[] = [];
let closeHandler: ((intent: "close" | "quit") => void) | null = null;
let closeAnswers: string[] = [];
// The desktop side of opening a file from outside (#1376).
let holdHandler: (() => Promise<{ saved: boolean }>) | null = null;
let abortHandler: ((reason?: "no-answer") => void) | null = null;
let externalHandler: ((open: { kind: "file" | "folder"; filename: string | null }) => void) | null = null;
let coldStartFile: string | null = null;
const profile = { id: "server", name: "Testserver", url: "https://bloommd.test", tokenRef: "test", createdAt: "", updatedAt: "" };
let openedFiles = 0;
const realConnectSyncUrl = ui.useMindMapStore.getState().connectSyncUrl;
let root: Root | null = null;
let container: HTMLDivElement;
let win: Window;
const pendingLists = new Set<Promise<unknown>>();

mock.module("./rpc", () => ({
  listMindmaps: async () => {
    const request = disk.list();
    pendingLists.add(request);
    try { return { files: await request }; }
    finally { pendingLists.delete(request); }
  },
  openWorkspace: async () => {
    workspaceReads += 1;
    const snapshot = wire(await disk.readWorkspaceMindMap());
    if (delayedWorkspace) {
      workspaceReadStarted = true;
      return delayedWorkspace.promise;
    }
    return snapshot;
  },
  openMindmap: async (filename: string) => { openedFiles += 1; return wire(await readLocalNote(disk, filename)); },
  createMindmap: async (filename: string, markdown: string) => {
    if (createFailure) throw new Error("CREATE_FAILED");
    const doc = parseFile(join(directory, filename), markdown);
    await disk.write(doc);
    createdFilename = filename;
    createdMarkdown = markdown;
    createWritten = true;
    if (delayedCreation) await delayedCreation.promise;
    return wire(await readLocalNote(disk, filename));
  },
  serializeMindmap: async (doc: ReturnType<typeof wire>) => ({ markdown: serializeToMarkdown({ ...doc, nodes: new Map(Object.entries(doc.nodes)) }) }),
  saveMindmap: async (path: string, markdown: string, _storage?: unknown, version?: { baseRevisions?: string[]; overwrite?: boolean }) => {
    saveStarted = true;
    saveDestinations.push(connected);
    if (saveDelay) await saveDelay.promise;
    if (saveFailure) return { success: false, error: "SAVE_FAILED" };
    sentBaseRevisions.push(version?.baseRevisions);
    // The handler resolves a filename of the open folder.
    const saved = await saveLocalNote(disk, path.startsWith("/") ? path : join(directory, path), markdown, { baseRevisions: version?.overwrite ? undefined : version?.baseRevisions });
    if (saved.success) saves += 1;
    return saved;
  },
  renameMindmap: async (oldFilename: string, newFilename: string) => {
    if (renameFailure) return { success: false, error: "RENAME_FAILED" };
    await rename(join(directory, oldFilename), join(directory, newFilename));
    createdFilename = newFilename;
    if (share) {
      const moved = sharedBindingsAfterRename({ sharedDocumentBindings: [{ localFilename: share.localFilename, profileId: "p", binding: share }] }, directory, oldFilename, newFilename);
      if (moved) share = { ...share, localFilename: moved.sharedDocumentBindings![0]!.localFilename };
    }
    return { success: true, newFilename, newFilePath: join(directory, newFilename) };
  },
  onFileChanged: (callback: typeof fileChanged) => { fileChanged = callback; },
  chooseDirectory: async () => { folderSwitches += 1; return { path: directory }; },
  consumeExternalFile: async () => coldStartFile ? { kind: "file", filename: coldStartFile } : { kind: "folder", filename: null },
  getConnectionMode: async () => ({ type: "local" }),
  listConnectionProfiles: async () => ({ profiles: [profile], active: connected ? { type: "remote", profileId: "server", url: profile.url } : { type: "local" } }),
  listFolders: async () => ({ folders: [] }),
  listTemplates: async () => ({ templates: await disk.readTemplates() }),
  getSharedDocument: async (filename: string) => ({
    sharedDocument: share ? (share.localFilename === filename ? { ...share } : null) : sharedNote ? { localFilename: createdFilename, profileId: "p", profileName: "Test", workspaceId: "w", documentId: "d", cloudFilename: createdFilename, lastAcknowledgedMarkdownHash: "", lastKnownCloudVersion: 1, connectionState: "revoked" } : null,
  }),
  getBuildInfo: async () => null,
  getUpdateState: async () => ({ local: { channel: "dev" }, update: {} }),
  setApplicationLocale: async () => {},
  recordE2EState: async () => {},
  onConnectionModeChanged: () => {}, onExternalFileOpened: (callback: typeof externalHandler) => { externalHandler = callback; }, onHoldForExternalOpen: (callback: typeof holdHandler) => { holdHandler = callback; }, onExternalOpenAborted: (callback: typeof abortHandler) => { abortHandler = callback; }, onAboutRequested: () => {}, onCloseRequested: (callback: typeof closeHandler) => { closeHandler = callback; }, answerClose: async (intent: string, proceed: boolean) => { closeAnswers.push(`${intent}:${proceed}`); return { success: true }; }, onUpdateStatus: () => {},
  chooseResourceFile: () => {}, importFile: async () => importResult(),
  choosePublicationFolder: () => {}, selectOpenFolderForPublication: () => {}, previewFolderPublication: () => {}, publishFolderAsWorkspace: () => {},
  listFolderShares: async () => ({ shares: [] }), getFolderActivity: () => {}, resolveFolderActivity: () => {}, disconnectFolderShare: () => {}, saveExport: () => {}, createFolder: () => {}, deleteMindmap: () => {}, listNoteHistory: () => {}, restoreNoteVersion: () => {},
  backupNote: async (path: string, markdown: string) => {
    backupStarted = true;
    if (backupDelay) await backupDelay.promise;
    if (!backupAvailable) return { success: false };
    await disk.addBackups(path.startsWith("/") ? path.slice(directory.length + 1) : path, [markdown]);
    return { success: true };
  },
  saveConnectionProfile: () => {},
  connectProfile: async () => {
    connections += 1;
    connected = true;
    return { success: true, profile, syncUrl: syncEnabled ? "ws://test.invalid" : "", workspace: { id: "remote", role: "owner" }, workspaces: [], files: await disk.list() };
  },
  useLocalConnection: async () => { localSwitches += 1; connected = false; return { success: true }; }, deleteConnectionProfile: () => {}, setConnectionProfileWorkspace: () => {},
  listRemoteWorkspaces: () => {}, selectRemoteWorkspace: () => {}, getSyncTicket: async () => ({ websocketUrl: "ws://test.invalid" }), // As in the app, the room is the cloud file of the binding, whatever the local file is called.
  getSharedSyncTicket: async () => ({ websocketUrl: shareUrl + share.cloudFilename }), listProfileWorkspaces: () => {},
  shareLocalMindmap: () => {}, unshareLocalMindmap: () => {}, updateSharedDocumentBinding: async (filename: string, binding: object) => {
    if (share?.localFilename !== filename) return { success: false };
    share = { ...share, ...binding };
    return { success: true, sharedDocument: { ...share } };
  }, readResource: () => {}, fetchLinkPreview: () => {}, openExternalUrl: () => {},
  submitFeedback: () => {}, checkForUpdate: () => {}, downloadUpdate: () => {}, applyUpdate: () => {},
}));
const { App } = await import("./App");
const { createDesktopPlatformAdapter } = await import("./platform-adapter");
const desktopRpc = await import("./rpc");
const { createExternalOpenGate } = await import("../bun/external-open");

async function waitFor(condition: () => boolean, diagnostics?: () => object) {
  const deadline = Date.now() + 2000;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error("Timed out waiting for desktop flow" + (diagnostics ? " " + JSON.stringify(diagnostics()) : ""));
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}
// The save button stays disabled while a save runs.
const saveIdle = () => !container.querySelector<HTMLButtonElement>('[data-testid="toolbar-save"]')!.disabled;
function click(id: string) {
  const button = container.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`);
  expect(button).not.toBeNull();
  flushSync(() => button!.click());
}
beforeEach(async () => {
  ui.useMindMapStore.setState({ connectSyncUrl: () => { if (syncEnabled) ui.useMindMapStore.setState({ syncStatus: "connected" }); } });
  directory = await mkdtemp(join(tmpdir(), "bloommd-create-flow-"));
  disk = new FileStore({ baseDir: directory, backupsEnabled: false });
  await disk.write(parseFile(join(directory, "existing.md"), "# Existing\n"));
  ui.useMindMapStore.getState().setStatusMessage(null);
  delayedWorkspace = null;
  workspaceReadStarted = false;
  delayedCreation = null;
  createWritten = false;
  workspaceReads = 0;
  createdFilename = "";
  createdMarkdown = "";
  saves = 0;
  sharedNote = false;
  share = null;
  sentBaseRevisions = [];
  saveFailure = false;
  backupAvailable = true;
  backupDelay = null;
  backupStarted = false;
  createFailure = false;
  importResult = async () => ({ filePath: null });
  renameFailure = false;
  saveDelay = null;
  saveStarted = false;
  connected = false;
  syncEnabled = false;
  connections = 0;
  localSwitches = 0;
  folderSwitches = 0;
  saveDestinations = [];
  closeHandler = null;
  closeAnswers = [];
  holdHandler = null;
  abortHandler = null;
  externalHandler = null;
  coldStartFile = null;
  openedFiles = 0;
  win = new Window({ url: "https://bloommd.test/desktop" });
  globalThis.window = win as unknown as typeof window;
  globalThis.document = win.document as unknown as Document;
  globalThis.localStorage = win.localStorage;
  globalThis.navigator = win.navigator as unknown as Navigator;
  globalThis.HTMLElement = win.HTMLElement as unknown as typeof HTMLElement;
  globalThis.requestAnimationFrame = (callback) => setTimeout(() => callback(0), 0) as unknown as number;
  globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  // As in main.tsx: without the desktop adapter the command palette would ask a web server.
  const adapter = createDesktopPlatformAdapter(desktopRpc as unknown as Parameters<typeof createDesktopPlatformAdapter>[0]);
  flushSync(() => root!.render(React.createElement(ui.PlatformProvider, { adapter, children: React.createElement(App) })));
  await waitFor(() => isWorkspaceMindMap(ui.useMindMapStore.getState().document) && Boolean(container.querySelector('[data-testid="toolbar-new"]')));
});
afterEach(async () => {
  if (root) flushSync(() => root?.unmount());
  root = null;
  ui.useMindMapStore.getState().setDocument(null);
  ui.useMindMapStore.setState({ connectSyncUrl: realConnectSyncUrl });
  await Promise.all(pendingLists);
  await rm(directory, { recursive: true, force: true });
  await win.happyDOM.close();
});

test("folder → create file → nodes → save keeps the file active despite a late workspace refresh", async () => {
  delayedWorkspace = deferred();
  const staleWorkspace = wire(await disk.readWorkspaceMindMap());
  fileChanged("existing.md");
  await waitFor(() => workspaceReadStarted);
  await createFile();
  await waitFor(() => Boolean(createdFilename) && !isWorkspaceMindMap(ui.useMindMapStore.getState().document));
  delayedWorkspace.resolve(staleWorkspace);
  await new Promise((resolve) => setTimeout(resolve, 30));
  expect(isWorkspaceMindMap(ui.useMindMapStore.getState().document)).toBe(false);
  const store = ui.useMindMapStore.getState();
  const doc = store.document!;
  flushSync(() => {
    for (const title of ["Rolle", "Name", "Icon"]) expect(store.addChildNode(doc.rootId, title)).not.toBeNull();
  });
  click("toolbar-save");
  await waitFor(() => saves === 1 && Boolean(container.querySelector("[data-testid=toolbar-save] .lucide-check")));
  const markdown = await readFile(join(directory, createdFilename), "utf8");
  const restored = parseFile(createdFilename, markdown);
  expect([...restored.nodes.values()].map((node) => node.title)).toEqual([doc.frontmatter.title, "Rolle", "Name", "Icon"]);
});

test("a delayed watcher notification for the newly created file preserves nodes entered before saving", async () => {
  await createFile();
  await waitFor(() => Boolean(createdFilename) && !isWorkspaceMindMap(ui.useMindMapStore.getState().document));
  const store = ui.useMindMapStore.getState();
  const doc = store.document!;
  flushSync(() => {
    for (const title of ["Rolle", "Name", "Icon"]) store.addChildNode(doc.rootId, title);
  });
  fileChanged(createdFilename);
  await waitFor(() => openedFiles > 0);
  await new Promise((resolve) => setTimeout(resolve, 30));
  expect(ui.useMindMapStore.getState().document!.nodes.size).toBe(4);
  click("toolbar-save");
  await waitFor(() => saves === 1 && Boolean(container.querySelector("[data-testid=toolbar-save] .lucide-check")));
  const markdown = await readFile(join(directory, createdFilename), "utf8");
  expect([...parseFile(createdFilename, markdown).nodes.values()].map((node) => node.title)).toEqual([doc.frontmatter.title, "Rolle", "Name", "Icon"]);
});

test("a watcher event between creating the file on disk and receiving the RPC response cannot reopen the workspace", async () => {
  delayedCreation = deferred<void>();
  await createFile();
  await waitFor(() => createWritten);
  const previousReads = workspaceReads;
  fileChanged(createdFilename);
  await new Promise((resolve) => setTimeout(resolve, 30));
  expect(workspaceReads).toBe(previousReads);
  delayedCreation.resolve();
  await waitFor(() => !isWorkspaceMindMap(ui.useMindMapStore.getState().document));
  expect(ui.useMindMapStore.getState().document!.filePath).toBe(join(directory, createdFilename));
  expect(ui.useMindMapStore.getState().readOnly).toBe(false);
});

test("actual external edits still reload a clean document but cannot overwrite unsaved nodes", async () => {
  await createFile();
  await waitFor(() => Boolean(createdFilename) && !isWorkspaceMindMap(ui.useMindMapStore.getState().document));
  const doc = ui.useMindMapStore.getState().document!;
  const filePath = doc.filePath;
  const external = parseFile(filePath, serializeToMarkdown(doc) + "\n## External\n");
  await disk.write(external);
  fileChanged(createdFilename);
  await waitFor(() => ui.useMindMapStore.getState().document!.nodes.size === 2);
  flushSync(() => ui.useMindMapStore.getState().addChildNode(doc.rootId, "Local unsaved"));
  const externallyChanged = parseFile(filePath, serializeToMarkdown(external) + "\n## Another external edit\n");
  await disk.write(externallyChanged);
  fileChanged(createdFilename);
  await waitFor(() => Boolean(ui.useMindMapStore.getState().statusMessage));
  const current = ui.useMindMapStore.getState().document!;
  const currentRoot = current.nodes.get(current.rootId)!;
  expect(current.nodes.size).toBe(3);
  expect(currentRoot.title).toBe(doc.frontmatter.title);
  expect(currentRoot.children.map((id) => current.nodes.get(id)!.title)).toEqual(["External", "Local unsaved"]);
  expect(saves).toBe(0);
  const onDisk = parseFile(filePath, await readFile(filePath, "utf8"));
  expect([...onDisk.nodes.values()].map((node) => node.title)).toEqual([doc.frontmatter.title, "External", "Another external edit"]);
});

test("choose an empty folder → create file → add nodes → save writes every heading", async () => {
  await rm(join(directory, "existing.md"));
  click("file-browser-toggle");
  click("change-folder");
  // The empty view shows before the folder switch ends. Until then the shell is inert and "new" does nothing.
  await waitFor(() => Boolean(container.querySelector('[data-testid="empty-workspace"]')) && !container.querySelector('[data-testid="app-shell"][inert]'));
  await createFile();
  await waitFor(() => Boolean(createdFilename) && Boolean(ui.useMindMapStore.getState().document));
  const store = ui.useMindMapStore.getState();
  const doc = store.document!;
  flushSync(() => {
    for (const title of ["Rolle", "Name", "Icon"]) expect(store.addChildNode(doc.rootId, title)).not.toBeNull();
  });
  click("toolbar-save");
  await waitFor(() => saves === 1 && Boolean(container.querySelector("[data-testid=toolbar-save] .lucide-check")));
  const restored = await disk.read(createdFilename);
  expect([...restored.nodes.values()].map((node) => node.title)).toEqual([doc.frontmatter.title, "Rolle", "Name", "Icon"]);
});

/**
 * Types into a field. React DOM is imported before this test creates its window, so it may not
 * listen for `input` events; a changed value is also picked up on `keyup`, which is sent too.
 */
function setValue(element: HTMLInputElement | HTMLSelectElement, value: string) {
  const prototype = element instanceof win.HTMLSelectElement ? win.HTMLSelectElement.prototype : win.HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(element, value);
  const events = element instanceof win.HTMLSelectElement ? ["change"] : ["input", "keyup"];
  for (const type of events) flushSync(() => element.dispatchEvent(new win.Event(type, { bubbles: true }) as unknown as Event));
}
const byId = <T extends HTMLElement>(id: string) => container.querySelector<T>(`[data-testid="${id}"]`);
async function openFileDialog() {
  click(isWorkspaceMindMap(ui.useMindMapStore.getState().document) ? "toolbar-new" : "toolbar-create-from-template");
  await waitFor(() => Boolean(byId("create-entry-dialog")));
}

test("Neu aus Vorlage creates a file from a built-in template and opens it", async () => {
  await openFileDialog();
  const select = byId<HTMLSelectElement>("create-entry-template")!;
  expect(select.value).toBe("");
  setValue(select, "cornell");
  setValue(byId<HTMLInputElement>("create-entry-name")!, "Biologie 1");
  click("create-entry-submit");
  await waitFor(() => createdFilename === "Biologie 1.md");

  const doc = parseFile("Biologie 1.md", createdMarkdown);
  expect(doc.frontmatter.title).toBe("Biologie 1");
  expect([...doc.nodes.values()].map((node) => node.title)).toEqual(["Biologie 1", "Stichwörter", "Notizen", "Zusammenfassung"]);
  expect(createdMarkdown).not.toContain("{{");
  // The store adds node ids when it writes the file, so compare the structure, not the text.
  const onDisk = await disk.read("Biologie 1.md");
  expect([...onDisk.nodes.values()].map((node) => node.title)).toEqual(["Biologie 1", "Stichwörter", "Notizen", "Zusammenfassung"]);
  await waitFor(() => !isWorkspaceMindMap(ui.useMindMapStore.getState().document));
});

test("the template list includes own templates from Vorlagen/, filled with title and date", async () => {
  await mkdir(join(directory, "Vorlagen"));
  await writeFile(join(directory, "Vorlagen", "Wochenplan.md"), "# {{title}}\n\nStand {{date}} {{andere}}\n");
  await openFileDialog();
  await waitFor(() => (byId<HTMLSelectElement>("create-entry-template")?.options.length ?? 0) === 7);
  const select = byId<HTMLSelectElement>("create-entry-template")!;
  expect(Array.from(select.options).at(-1)?.textContent).toBe("Wochenplan");
  setValue(select, "custom:Vorlagen/Wochenplan.md");
  setValue(byId<HTMLInputElement>("create-entry-name")!, "KW 44");
  click("create-entry-submit");
  await waitFor(() => createdFilename === "KW 44.md");
  expect(createdMarkdown).toMatch(/# KW 44\n\nStand \d{4}-\d{2}-\d{2} \{\{andere\}\}\n$/);
});

test("without a template the new file is the usual blank one", async () => {
  await openFileDialog();
  setValue(byId<HTMLInputElement>("create-entry-name")!, "Leer");
  click("create-entry-submit");
  await waitFor(() => createdFilename === "Leer.md");
  const doc = parseFile("Leer.md", createdMarkdown);
  expect([...doc.nodes.values()].map((node) => node.title)).toEqual(["Leer"]);
});


async function createFile() {
  click("toolbar-new");
  if (byId("create-entry-dialog")) {
    setValue(byId<HTMLInputElement>("create-entry-name")!, "Testnotiz");
    click("create-entry-submit");
  }
}

test("returning to the overview saves edits without renaming the file and restores selection", async () => {
  await disk.write(parseFile(join(directory, "Source Notes.md"), "# Source Notes\n"));
  fileChanged("Source Notes.md");
  await waitFor(() => [...ui.useMindMapStore.getState().document!.nodes.values()].some((node) => node.metadata?.file === "Source Notes.md"));
  const overview = ui.useMindMapStore.getState().document!;
  const file = [...overview.nodes.values()].find((node) => node.metadata?.kind === "file" && node.metadata.file === "Source Notes.md")!;
  flushSync(() => ui.useMindMapStore.getState().setSelectedNodeId(file.id));
  // The legacy resource event is retained for existing hosts and exercises the same loader.
  window.dispatchEvent(new win.CustomEvent("bloommd:open-resource", { detail: { kind: "file", file: "Source Notes.md" } }) as unknown as Event);
  await waitFor(() => !isWorkspaceMindMap(ui.useMindMapStore.getState().document));
  const doc = ui.useMindMapStore.getState().document!;
  flushSync(() => {
    ui.useMindMapStore.getState().updateNodeContent(doc.rootId, "Saved on return");
    ui.useMindMapStore.getState().addChildNode(doc.rootId, "Child");
  });
  click("workspace-breadcrumb");
  await waitFor(() => isWorkspaceMindMap(ui.useMindMapStore.getState().document));
  expect(await readFile(join(directory, "Source Notes.md"), "utf8")).toContain("Saved on return");
  expect(ui.useMindMapStore.getState().selectedNodeId).toBe(file.id);
  expect([...ui.useMindMapStore.getState().document!.nodes.values()].some((node) => node.title === "Child")).toBe(true);
  // A late watcher refresh preserves both selection and forward navigation.
  fileChanged("Source Notes.md");
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(ui.useMindMapStore.getState().selectedNodeId).toBe(file.id);
  expect(byId<HTMLButtonElement>("forward-to-file")?.disabled).toBe(false);
});

async function editNewFile() {
  await createFile();
  await waitFor(() => Boolean(createdFilename) && !isWorkspaceMindMap(ui.useMindMapStore.getState().document));
  flushSync(() => ui.useMindMapStore.getState().updateNodeContent(ui.useMindMapStore.getState().document!.rootId, "Must survive switching"));
}
function selectConnection(label: string) {
  if (!byId("file-drawer")) click("file-browser-toggle");
  click("connection-switcher");
  const button = [...byId("connection-switcher-menu")!.querySelectorAll("button")].find((button) => button.textContent?.includes(label));
  expect(button).toBeDefined();
  flushSync(() => button!.click());
}

test("autosave persists node content without a save click and clears dirty state", async () => {
  await editNewFile();
  await waitFor(() => saves === 1);
  expect(await readFile(join(directory, createdFilename), "utf8")).toContain("Must survive switching");
  await waitFor(() => ui.useMindMapStore.getState().editRevision === ui.useMindMapStore.getState().savedRevision);
});

test("local to server saves in the old destination before connecting", async () => {
  await editNewFile();
  selectConnection("Testserver");
  await waitFor(() => connections === 1);
  expect(saves).toBe(1);
  expect(saveDestinations).toEqual([false]);
  expect(await readFile(join(directory, createdFilename), "utf8")).toContain("Must survive switching");
  await waitFor(() => !container.querySelector('[inert]'));
});

test("failed save blocks server switch and folder picker, preserves document and allows retry", async () => {
  await editNewFile();
  const identity = ui.useMindMapStore.getState().yDoc;
  saveFailure = true;
  selectConnection("Testserver");
  await waitFor(() => Boolean(byId("autosave-error")));
  expect(connections).toBe(0);
  expect(ui.useMindMapStore.getState().yDoc).toBe(identity);
  click("change-folder");
  await waitFor(() => !container.querySelector('[inert]'));
  expect(folderSwitches).toBe(0);
  saveFailure = false;
  const retry = byId("autosave-error")!.querySelector("button")!;
  flushSync(() => retry.click());
  await waitFor(() => saves === 1 && !byId("autosave-error"));
});

test("switch waits for an ongoing save and saves edits made during that write", async () => {
  await editNewFile();
  saveDelay = deferred();
  click("toolbar-save");
  await waitFor(() => saveStarted);
  flushSync(() => ui.useMindMapStore.getState().updateNodeContent(ui.useMindMapStore.getState().document!.rootId, "Newer edit"));
  selectConnection("Testserver");
  expect(connections).toBe(0);
  saveDelay.resolve();
  await waitFor(() => connections === 1);
  expect(saves).toBe(2);
  expect(saveDestinations).toEqual([false, false]);
  expect(await readFile(join(directory, createdFilename), "utf8")).toContain("Newer edit");
  await waitFor(() => !container.querySelector('[inert]'));
});

test("server REST fallback saves before switching to local and a failure blocks switching", async () => {
  selectConnection("Testserver");
  await waitFor(() => connected && Boolean(ui.useMindMapStore.getState().document) && !isWorkspaceMindMap(ui.useMindMapStore.getState().document) && !byId("connection-switcher-menu") && !container.querySelector('[inert]'));
  flushSync(() => ui.useMindMapStore.getState().updateNodeContent(ui.useMindMapStore.getState().document!.rootId, "Remote edits"));
  saveFailure = true;
  selectConnection("Lokal");
  await waitFor(() => Boolean(byId("autosave-error")));
  expect(localSwitches).toBe(0);
  expect(connected).toBe(true);
  saveFailure = false;
  const local = [...byId("connection-switcher-menu")!.querySelectorAll("button")].find((button) => button.textContent?.includes("Lokal"))!;
  flushSync(() => local.click());
  await waitFor(() => localSwitches === 1 && !container.querySelector('[inert]'));
  expect(saveDestinations).toEqual([true, true]);
  expect(await readFile(join(directory, "existing.md"), "utf8")).toContain("Remote edits");
});


test("a connected cloud room must persist before local switching; disconnect never bypasses this", async () => {
  syncEnabled = true;
  selectConnection("Testserver");
  await waitFor(() => connected && Boolean(ui.useMindMapStore.getState().document) && !isWorkspaceMindMap(ui.useMindMapStore.getState().document) && !byId("connection-switcher-menu") && !container.querySelector('[inert]'));
  flushSync(() => ui.useMindMapStore.getState().updateNodeContent(ui.useMindMapStore.getState().document!.rootId, "Waiting for server persistence"));
  selectConnection("Lokal");
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(localSwitches).toBe(0);
  expect(saves).toBe(0); // No competing REST overwrite of a live room.
  flushSync(() => ui.useMindMapStore.setState({ syncStatus: "disconnected" }));
  await waitFor(() => Boolean(byId("autosave-error")) && !container.querySelector('[inert]'));
  expect(localSwitches).toBe(0);
  expect(ui.useMindMapStore.getState().document!.nodes.get(ui.useMindMapStore.getState().document!.rootId)!.content).toBe("Waiting for server persistence");
  // The sync server eventually stores the document. Only its durable readback permits switching.
  await disk.write(ui.useMindMapStore.getState().document!);
  flushSync(() => ui.useMindMapStore.setState({ syncStatus: "connected" }));
  const local = [...byId("connection-switcher-menu")!.querySelectorAll("button")].find((button) => button.textContent?.includes("Lokal"))!;
  flushSync(() => local.click());
  await waitFor(() => localSwitches === 1 && !container.querySelector('[inert]'));
  expect(saves).toBe(0);
});


test("autosave does not overwrite a conflicting external edit", async () => {
  await editNewFile();
  await disk.write(parseFile(join(directory, createdFilename), "# Changed externally\n"));
  click("toolbar-save");
  await waitFor(() => Boolean(byId("autosave-error")));
  expect(saves).toBe(0);
  expect(container.ownerDocument.querySelector("[data-testid=conflict-dialog]")).not.toBeNull();
  expect(await readFile(join(directory, createdFilename), "utf8")).toContain("Changed externally");
  const current = ui.useMindMapStore.getState().document!;
  expect(current.nodes.get(current.rootId)!.content).toBe("Must survive switching");
});

async function conflictingSave() {
  await editNewFile();
  await disk.write(parseFile(join(directory, createdFilename), "# Changed externally\n"));
  click("toolbar-save");
  await waitFor(() => Boolean(byId("conflict-dialog")));
}

test("conflict dialog: keep mine replaces the file and the next save passes", async () => {
  await conflictingSave();
  click("conflict-keep-mine");
  await waitFor(() => !byId("conflict-dialog") && !byId("autosave-error"));
  expect(await readFile(join(directory, createdFilename), "utf8")).toContain("Must survive switching");
  flushSync(() => ui.useMindMapStore.getState().updateNodeContent(ui.useMindMapStore.getState().document!.rootId, "After the conflict"));
  const before = saves;
  click("toolbar-save");
  await waitFor(() => saves > before && saveIdle());
  expect(await readFile(join(directory, createdFilename), "utf8")).toContain("After the conflict");
  expect(byId("conflict-dialog")).toBeNull();
});

test("conflict dialog: reload takes the file and leaves it as it is", async () => {
  await conflictingSave();
  const theirs = await readFile(join(directory, createdFilename), "utf8");
  click("conflict-reload");
  await waitFor(() => ui.useMindMapStore.getState().document!.nodes.size > 0 && serializeToMarkdown(ui.useMindMapStore.getState().document!).includes("Changed externally"));
  expect(await readFile(join(directory, createdFilename), "utf8")).toBe(theirs);
  expect(byId("conflict-dialog")).toBeNull();
  const backups = await Promise.all((await disk.listBackups(createdFilename)).map((entry) => disk.readBackup(createdFilename, entry.id)));
  expect(backups.filter((markdown) => markdown!.includes("Must survive switching"))).toHaveLength(1);
});

test("conflict dialog: reload keeps a copy where there is no history to add to", async () => {
  backupAvailable = false;
  await conflictingSave();
  click("conflict-reload");
  await waitFor(() => !byId("conflict-dialog") && serializeToMarkdown(ui.useMindMapStore.getState().document!).includes("Changed externally"));
  const copies = await copyNames();
  expect(copies).toHaveLength(1);
  expect(await readFile(join(directory, copies[0]!), "utf8")).toContain("Must survive switching");
});

const historyOf = async (filename: string) =>
  Promise.all((await disk.listBackups(filename)).map((entry) => disk.readBackup(filename, entry.id)));
const shell = () => byId("app-shell")!;

test("conflict dialog: reload takes no input until the stored version is shown (#1322)", async () => {
  await conflictingSave();
  backupDelay = deferred();
  click("conflict-reload");
  await waitFor(() => backupStarted);
  expect(shell().hasAttribute("inert")).toBe(true);
  const key = new win.KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true });
  win.dispatchEvent(key);
  expect(key.defaultPrevented).toBe(true);
  backupDelay.resolve();
  await waitFor(() => !shell().hasAttribute("inert") && serializeToMarkdown(ui.useMindMapStore.getState().document!).includes("Changed externally"));
});

test("conflict dialog: reload backs up what was typed after the refused save (#1322)", async () => {
  await conflictingSave();
  flushSync(() => ui.useMindMapStore.getState().updateNodeContent(ui.useMindMapStore.getState().document!.rootId, "Typed after the refused save"));
  click("conflict-reload");
  await waitFor(() => !byId("conflict-dialog") && serializeToMarkdown(ui.useMindMapStore.getState().document!).includes("Changed externally"));
  expect((await historyOf(createdFilename)).filter((markdown) => markdown!.includes("Typed after the refused save"))).toHaveLength(1);
});

test("conflict dialog: nothing is loaded when neither backup nor copy can be written (#1322)", async () => {
  backupAvailable = false;
  await conflictingSave();
  createFailure = true;
  const theirs = await readFile(join(directory, createdFilename), "utf8");
  const opened = openedFiles;
  click("conflict-reload");
  await waitFor(() => openedFiles > opened && Boolean(byId("conflict-dialog")) && !shell().hasAttribute("inert"));
  await new Promise((resolve) => setTimeout(resolve, 30));
  const current = ui.useMindMapStore.getState().document!;
  expect(current.nodes.get(current.rootId)!.content).toBe("Must survive switching");
  expect(await readFile(join(directory, createdFilename), "utf8")).toBe(theirs);
  expect(await copyNames()).toHaveLength(0);
});

test("an unchanged note deleted outside gives way to the overview", async () => {
  await editNewFile();
  await waitFor(() => saves === 1 && ui.useMindMapStore.getState().editRevision === ui.useMindMapStore.getState().savedRevision);
  const reads = workspaceReads;
  await rm(join(directory, createdFilename));
  fileChanged(createdFilename);
  await waitFor(() => workspaceReads > reads && isWorkspaceMindMap(ui.useMindMapStore.getState().document));
});

test("conflict dialog: a deleted file keeps the note behind the dialog, also after reload", async () => {
  await savingDeletedFile();
  const note = ui.useMindMapStore.getState().document!.filePath;
  const reads = workspaceReads;
  const opened = openedFiles;
  fileChanged(createdFilename);
  await new Promise((resolve) => setTimeout(resolve, 30));
  click("conflict-reload");
  await waitFor(() => openedFiles > opened && Boolean(byId("conflict-dialog")));
  await new Promise((resolve) => setTimeout(resolve, 30));
  expect(workspaceReads).toBe(reads);
  expect(ui.useMindMapStore.getState().document!.filePath).toBe(note);
  expect(await disk.listBackups(createdFilename)).toHaveLength(0);
});

test("conflict dialog: keep mine asks again when the file changed while the dialog was open", async () => {
  await conflictingSave();
  await disk.write(parseFile(join(directory, createdFilename), "# Changed a second time\n"));
  const second = await readFile(join(directory, createdFilename), "utf8");
  click("conflict-keep-mine");
  await waitFor(() => Boolean(byId("conflict-diff")?.textContent?.includes("Changed a second time")));
  expect(await readFile(join(directory, createdFilename), "utf8")).toBe(second);
  click("conflict-keep-mine");
  await waitFor(() => !byId("conflict-dialog") && !byId("autosave-error"));
  expect(await readFile(join(directory, createdFilename), "utf8")).toContain("Must survive switching");
});

async function savingDeletedFile() {
  await editNewFile();
  await rm(join(directory, createdFilename));
  click("toolbar-save");
  await waitFor(() => Boolean(byId("conflict-dialog")));
}

test("conflict dialog: keep mine brings back a file deleted elsewhere", async () => {
  await savingDeletedFile();
  click("conflict-keep-mine");
  await waitFor(() => !byId("conflict-dialog") && !byId("autosave-error"));
  expect(await readFile(join(directory, createdFilename), "utf8")).toContain("Must survive switching");
});

test("conflict dialog: keep mine asks again when the deleted file came back", async () => {
  await savingDeletedFile();
  await disk.write(parseFile(join(directory, createdFilename), "# Came back\n"));
  const back = await readFile(join(directory, createdFilename), "utf8");
  click("conflict-keep-mine");
  await waitFor(() => Boolean(byId("conflict-diff")?.textContent?.includes("Came back")));
  expect(await readFile(join(directory, createdFilename), "utf8")).toBe(back);
});

const copyNames = async () => (await disk.list()).map((entry) => entry.filename).filter((name) => name.includes("-kopie-"));

test("conflict dialog: save copy keeps both versions and reopens the stored one", async () => {
  await conflictingSave();
  const original = createdFilename;
  const theirs = await readFile(join(directory, original), "utf8");
  // The note on screen; the external write above has no id of its own.
  const originalId = ui.useMindMapStore.getState().document!.frontmatter.id;
  expect(originalId).toBeTruthy();
  click("conflict-save-copy");
  await waitFor(() => !byId("conflict-dialog") && serializeToMarkdown(ui.useMindMapStore.getState().document!).includes("Changed externally"));
  const copies = await copyNames();
  expect(copies).toHaveLength(1);
  expect(await readFile(join(directory, copies[0]!), "utf8")).toContain("Must survive switching");
  expect(await readFile(join(directory, original), "utf8")).toBe(theirs);
  // With the original's id both would share one offline queue (#1450).
  const id = parseFrontmatter(await readFile(join(directory, copies[0]!), "utf8")).data.id;
  expect(id).toBeTruthy();
  expect(id).not.toBe(originalId);
});

test("conflict dialog: save copy after the file was deleted continues in the copy", async () => {
  await editNewFile();
  const original = createdFilename;
  await rm(join(directory, original));
  click("toolbar-save");
  await waitFor(() => Boolean(byId("conflict-dialog")));
  click("conflict-save-copy");
  await waitFor(() => !byId("conflict-dialog") && Boolean(ui.useMindMapStore.getState().document?.filePath.includes("-kopie-")));
  await new Promise((resolve) => setTimeout(resolve, 30));
  expect(byId("conflict-dialog")).toBeNull();
  expect(await copyNames()).toHaveLength(1);
  await expect(readFile(join(directory, original), "utf8")).rejects.toThrow();
});

const typeAfterRefusedSave = () => flushSync(() => ui.useMindMapStore.getState().updateNodeContent(ui.useMindMapStore.getState().document!.rootId, "Typed after the refused save"));
function expectInputBlocked() {
  expect(shell().hasAttribute("inert")).toBe(true);
  const key = new win.KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true });
  win.dispatchEvent(key);
  expect(key.defaultPrevented).toBe(true);
}

test("conflict dialog: keep mine writes what was typed after the refused save (#1557)", async () => {
  await conflictingSave();
  typeAfterRefusedSave();
  click("conflict-keep-mine");
  await waitFor(() => !byId("conflict-dialog") && !shell().hasAttribute("inert"));
  expect(await readFile(join(directory, createdFilename), "utf8")).toContain("Typed after the refused save");
  await waitFor(() => serializeToMarkdown(ui.useMindMapStore.getState().document!).includes("Typed after the refused save"));
});

test("conflict dialog: keep mine shows the current input when it has to ask again (#1557)", async () => {
  await conflictingSave();
  typeAfterRefusedSave();
  await disk.write(parseFile(join(directory, createdFilename), "# Changed a second time\n"));
  click("conflict-keep-mine");
  await waitFor(() => Boolean(byId("conflict-diff")?.textContent?.includes("Changed a second time")));
  expect(byId("conflict-diff")!.textContent).toContain("Typed after the refused save");
});

test("conflict dialog: keep mine takes no input until the file is written (#1557)", async () => {
  await conflictingSave();
  saveDelay = deferred();
  saveStarted = false;
  click("conflict-keep-mine");
  await waitFor(() => saveStarted);
  expectInputBlocked();
  saveDelay.resolve();
  await waitFor(() => !shell().hasAttribute("inert") && !byId("conflict-dialog"));
});

test("conflict dialog: save copy holds what was typed after the refused save (#1557)", async () => {
  await conflictingSave();
  typeAfterRefusedSave();
  click("conflict-save-copy");
  await waitFor(() => !byId("conflict-dialog") && serializeToMarkdown(ui.useMindMapStore.getState().document!).includes("Changed externally"));
  const copies = await copyNames();
  expect(copies).toHaveLength(1);
  expect(await readFile(join(directory, copies[0]!), "utf8")).toContain("Typed after the refused save");
});

test("conflict dialog: save copy takes no input until the stored version is shown (#1557)", async () => {
  await conflictingSave();
  delayedCreation = deferred();
  createWritten = false;
  click("conflict-save-copy");
  await waitFor(() => createWritten);
  expectInputBlocked();
  delayedCreation.resolve();
  await waitFor(() => !shell().hasAttribute("inert") && serializeToMarkdown(ui.useMindMapStore.getState().document!).includes("Changed externally"));
});

test("renaming over a foreign change shows the conflict and keeps the file and its name", async () => {
  await editNewFile();
  await waitFor(() => saves > 0);
  const original = createdFilename;
  await disk.write(parseFile(join(directory, original), "# Changed externally\n"));
  const theirs = await readFile(join(directory, original), "utf8");
  click("file-browser-toggle");
  const item = () => [...container.querySelectorAll('[data-testid="file-drawer-item"]')].find((element) => element.textContent?.includes(original));
  await waitFor(() => Boolean(item()));
  flushSync(() => item()!.dispatchEvent(new win.MouseEvent("contextmenu", { bubbles: true }) as unknown as Event));
  click("file-context-rename");
  await waitFor(() => Boolean(byId("rename-mindmap-input")));
  // The dialog resets its draft in a mount effect. Typing before that effect ran is overwritten.
  await new Promise((resolve) => setTimeout(resolve, 30));
  const input = byId("rename-mindmap-input") as HTMLInputElement;
  // The dialog is lazy: it is in the DOM before React has run its mount effect, which sets the draft to
  // the current title and would undo a change made before. React queued it with setImmediate, so it runs first.
  await new Promise((resolve) => setImmediate(resolve));
  // happy-dom does not deliver typed input to React, so the handler is called directly.
  const props = Object.entries(input).find(([key]) => key.startsWith("__reactProps"))![1] as { onChange: (event: unknown) => void };
  flushSync(() => props.onChange({ target: { value: "Another title" } }));
  expect(input.value).toBe("Another title");
  click("rename-mindmap-submit");
  await waitFor(() => Boolean(byId("conflict-dialog")));
  expect(createdFilename).toBe(original);
  expect(await readFile(join(directory, original), "utf8")).toBe(theirs);
});

test("a note whose share was revoked keeps the check against foreign changes", async () => {
  sharedNote = true;
  await editNewFile();
  await waitFor(() => saves > 0);
  await disk.write(parseFile(join(directory, createdFilename), "# Changed externally\n"));
  flushSync(() => ui.useMindMapStore.getState().updateNodeContent(ui.useMindMapStore.getState().document!.rootId, "Edited again"));
  click("toolbar-save");
  await waitFor(() => Boolean(byId("conflict-dialog")));
  expect(sentBaseRevisions.at(-1)).toBeDefined();
  expect(await readFile(join(directory, createdFilename), "utf8")).toContain("Changed externally");
});

function toggleAutosave() {
  if (!byId("toolbar-autosave")) click("toolbar-help-menu");
  click("toolbar-autosave");
}
const statusText = () => byId("autosave-status")!.textContent;

test("@t556 Autosave is on by default and the status says so", async () => {
  click("toolbar-help-menu");
  expect(byId("toolbar-autosave")!.getAttribute("role")).toBe("menuitemcheckbox");
  expect(byId("toolbar-autosave")!.getAttribute("aria-checked")).toBe("true");
  expect(container.querySelector("#autosave-setting-hint")?.textContent).toContain("Schreibpause");
  click("toolbar-help-menu");
  await createFile();
  await waitFor(() => Boolean(createdFilename) && !isWorkspaceMindMap(ui.useMindMapStore.getState().document));
  expect(statusText()).toBe("Gespeichert · Autosave an");
});

test("@t556 Autosave off: no timed save, the status reports unsaved changes, manual save still writes", async () => {
  await editNewFile();
  toggleAutosave();
  expect(byId("toolbar-autosave")!.getAttribute("aria-checked")).toBe("false");
  expect(statusText()).toBe("Ungespeicherte Änderungen · Autosave aus");
  await new Promise((resolve) => setTimeout(resolve, 1150));
  expect(saves).toBe(0);
  expect(statusText()).toBe("Ungespeicherte Änderungen · Autosave aus");
  expect(ui.useMindMapStore.getState().editRevision).toBeGreaterThan(ui.useMindMapStore.getState().savedRevision);
  click("toolbar-save");
  await waitFor(() => saves === 1);
  expect(await readFile(join(directory, createdFilename), "utf8")).toContain("Must survive switching");
  await waitFor(() => statusText() === "Gespeichert · Autosave aus");
});

test("@t556 Autosave preference survives an App remount; turning it on saves pending edits and the status follows", async () => {
  toggleAutosave();
  flushSync(() => root!.unmount());
  ui.useMindMapStore.getState().setDocument(null);
  root = createRoot(container);
  // As in main.tsx: without the desktop adapter the command palette would ask a web server.
  const adapter = createDesktopPlatformAdapter(desktopRpc as unknown as Parameters<typeof createDesktopPlatformAdapter>[0]);
  flushSync(() => root!.render(React.createElement(ui.PlatformProvider, { adapter, children: React.createElement(App) })));
  await waitFor(() => isWorkspaceMindMap(ui.useMindMapStore.getState().document) && Boolean(byId("toolbar-new")));
  click("toolbar-help-menu");
  expect(byId("toolbar-autosave")!.getAttribute("aria-checked")).toBe("false");
  click("toolbar-help-menu");
  await editNewFile();
  expect(statusText()).toBe("Ungespeicherte Änderungen · Autosave aus");
  toggleAutosave();
  expect(byId("toolbar-autosave")!.getAttribute("aria-checked")).toBe("true");
  await waitFor(() => saves === 1);
  await waitFor(() => statusText() === "Gespeichert · Autosave an");
});

test("@t556 Autosave off still saves before the document is left (overview, other file)", async () => {
  await editNewFile();
  toggleAutosave();
  click("toolbar-help-menu");
  click("workspace-breadcrumb");
  await waitFor(() => isWorkspaceMindMap(ui.useMindMapStore.getState().document));
  expect(saves).toBe(1);
  expect(await readFile(join(directory, createdFilename), "utf8")).toContain("Must survive switching");
});

test("@t556 Autosave off cannot bypass the save guard when switching to a server", async () => {
  toggleAutosave();
  click("toolbar-help-menu");
  await editNewFile();
  saveFailure = true;
  selectConnection("Testserver");
  await waitFor(() => Boolean(byId("autosave-error")) && !container.querySelector('[inert]'));
  expect(connections).toBe(0);
  expect(ui.useMindMapStore.getState().document!.nodes.get(ui.useMindMapStore.getState().document!.rootId)!.content).toBe("Must survive switching");
});

test("@t556 Autosave off retains the early safety save when leaving the window", async () => {
  toggleAutosave();
  click("toolbar-help-menu");
  await editNewFile();
  window.dispatchEvent(new win.Event("blur") as unknown as Event);
  await waitFor(() => saves === 1);
});

test("@t556 Autosave off does not switch off cloud saving: no switch and no autosave label for a server", async () => {
  toggleAutosave();
  click("toolbar-help-menu");
  selectConnection("Testserver");
  await waitFor(() => connected && Boolean(ui.useMindMapStore.getState().document) && !isWorkspaceMindMap(ui.useMindMapStore.getState().document) && !byId("connection-switcher-menu") && !container.querySelector('[inert]'));
  click("toolbar-help-menu");
  expect(byId("toolbar-autosave")).toBeNull();
  click("toolbar-help-menu");
  flushSync(() => ui.useMindMapStore.getState().updateNodeContent(ui.useMindMapStore.getState().document!.rootId, "Cloud edit"));
  expect(statusText()).not.toContain("Autosave");
  await waitFor(() => saves === 1);
  expect(saveDestinations).toEqual([true]);
});

test("@t1218 importing a file saves the open note first", async () => {
  await editNewFile();
  toggleAutosave();
  const previous = createdFilename;
  let onDiskWhenAsked = "";
  importResult = async () => {
    onDiskWhenAsked = await readFile(join(directory, previous), "utf8");
    return { ...await desktopRpc.openMindmap("existing.md"), filePath: join(directory, "existing.md") };
  };
  await choosePaletteItem("Markdown oder OPML importieren");
  await waitFor(() => ui.useMindMapStore.getState().document?.filePath === join(directory, "existing.md"));
  expect(onDiskWhenAsked).toContain("Must survive switching");
});

test("@t1218 a failed save keeps the import dialog closed and the note open", async () => {
  await editNewFile();
  toggleAutosave();
  saveFailure = true;
  let asked = 0;
  importResult = async () => { asked += 1; return { filePath: null }; };
  const before = ui.useMindMapStore.getState().document!.filePath;
  await choosePaletteItem("Markdown oder OPML importieren");
  await waitFor(() => Boolean(byId("autosave-error")));
  expect(asked).toBe(0);
  expect(ui.useMindMapStore.getState().document!.filePath).toBe(before);
});

// --- Ticket #1376: a file opened from the Finder or a link ---
// The palette is the third way to leave a note; it has to save like the file list does (#1218).
async function choosePaletteItem(text: string) {
  click("toolbar-search");
  const item = () => [...container.querySelectorAll<HTMLButtonElement>('[role="option"]')].find((element) => element.textContent?.includes(text));
  await waitFor(() => Boolean(item()));
  flushSync(() => item()!.click());
}

test("@t1218 switching notes through the command palette saves the open note first", async () => {
  await editNewFile();
  toggleAutosave();
  await choosePaletteItem("existing.md");
  await waitFor(() => ui.useMindMapStore.getState().document?.filePath === join(directory, "existing.md"));
  expect(await readFile(join(directory, createdFilename), "utf8")).toContain("Must survive switching");
});

test("@t1218 a failed save keeps the note open when the palette asks for another one", async () => {
  await editNewFile();
  toggleAutosave();
  saveFailure = true;
  const before = ui.useMindMapStore.getState().document!.filePath;
  await choosePaletteItem("existing.md");
  await waitFor(() => Boolean(byId("autosave-error")));
  expect(ui.useMindMapStore.getState().document!.filePath).toBe(before);
  expect(ui.useMindMapStore.getState().document!.nodes.get(ui.useMindMapStore.getState().document!.rootId)!.content).toBe("Must survive switching");
});

test("@t1218 a map created from a palette template saves the open note first", async () => {
  await editNewFile();
  toggleAutosave();
  const previous = createdFilename;
  await choosePaletteItem("Neue Projektvorlage");
  await waitFor(() => createdFilename.startsWith("project-"));
  await waitFor(() => Boolean(ui.useMindMapStore.getState().document?.filePath.endsWith(createdFilename)));
  expect(await readFile(join(directory, previous), "utf8")).toContain("Must survive switching");
});

test("@t1218 sharing another note from the file list saves the open note first", async () => {
  await editNewFile();
  toggleAutosave();
  click("file-browser-toggle");
  const item = () => [...container.querySelectorAll('[data-testid="file-drawer-item"]')].find((element) => element.textContent?.toLowerCase().includes("existing"));
  await waitFor(() => Boolean(item()));
  flushSync(() => item()!.dispatchEvent(new win.MouseEvent("contextmenu", { bubbles: true }) as unknown as Event));
  click("file-context-share");
  await waitFor(() => ui.useMindMapStore.getState().document?.filePath === join(directory, "existing.md"));
  expect(await readFile(join(directory, createdFilename), "utf8")).toContain("Must survive switching");
});

describe("opening a file from outside (#1376)", () => {
  const folders: string[] = [];
  let holds = 0;
  let blocked = 0;
  let gate: ReturnType<typeof createExternalOpenGate>;
  beforeEach(() => {
    holds = 0;
    blocked = 0;
    gate = createExternalOpenGate({
      viewReady: () => true,
      holdView: async () => { holds += 1; return holdHandler!(); },
      releaseView: () => abortHandler!(),
      onBlocked: () => { blocked += 1; },
    });
  });
  afterEach(async () => { await Promise.all(folders.splice(0).map((folder) => rm(folder, { recursive: true, force: true }))); });
  async function outside(name: string) {
    const folder = await mkdtemp(join(tmpdir(), "bloommd-outside-"));
    folders.push(folder);
    const store = new FileStore({ baseDir: folder, backupsEnabled: false });
    await store.write(parseFile(join(folder, name), `# ${name}\n`));
    return { folder, name, open: () => gate(async () => { directory = folder; disk = store; externalHandler!({ kind: "file", filename: name }); }) };
  }
  const shown = () => ui.useMindMapStore.getState().document?.filePath;
  async function typedNote() {
    const home = directory;
    folders.push(home);
    await editNewFile();
    return join(home, createdFilename);
  }

  test("input typed right before is saved into the old folder first", async () => {
    const old = await typedNote();
    const target = await outside("other.md");
    await target.open();
    await waitFor(() => shown() === join(target.folder, target.name));
    expect(await readFile(old, "utf8")).toContain("Must survive switching");
    expect(await readFile(join(target.folder, target.name), "utf8")).not.toContain("Must survive switching");
    expect((await readdir(target.folder)).filter((file) => file.endsWith(".md"))).toEqual(["other.md"]);
    expect(saves).toBe(1);
    await waitFor(() => !container.querySelector("[inert]"));
  });

  test("nothing changed: nothing is written", async () => {
    const target = await outside("other.md");
    await target.open();
    await waitFor(() => shown() === join(target.folder, target.name));
    expect(holds).toBe(1);
    expect(saveStarted).toBe(false);
  });

  for (const failure of ["write", "conflict"] as const) {
    test(`a ${failure} failure keeps the note open, switches nothing and shows why`, async () => {
      const old = await typedNote();
      const home = directory;
      const identity = ui.useMindMapStore.getState().yDoc;
      if (failure === "write") saveFailure = true;
      else await writeFile(old, "# Foreign version\n");
      const target = await outside("other.md");
      expect(await target.open()).toBe(false);
      expect(blocked).toBe(1);
      expect(directory).toBe(home);
      expect(ui.useMindMapStore.getState().yDoc).toBe(identity);
      await waitFor(() => Boolean(byId("autosave-error")) && !container.querySelector('[data-testid="app-shell"][inert]'));
      if (failure === "conflict") expect(await readFile(old, "utf8")).toBe("# Foreign version\n");
    });
  }

  test("input is blocked between saving and the switch", async () => {
    await typedNote();
    await holdHandler!();
    await waitFor(() => Boolean(container.querySelector('[data-testid="app-shell"][inert]')));
    abortHandler!();
    await waitFor(() => !container.querySelector('[data-testid="app-shell"][inert]'));
  });

  test("a save that outlasts the wait says that the file was not opened (#1379)", async () => {
    const old = await typedNote();
    const home = directory;
    saveDelay = deferred();
    // What the desktop process sees after 60 s: the request fails while the view is still saving.
    const late = createExternalOpenGate({
      viewReady: () => true,
      holdView: async () => {
        void holdHandler!();
        await waitFor(() => saveStarted);
        throw new Error("RPC request timed out.");
      },
      releaseView: (reason) => abortHandler!(reason),
      onBlocked: () => { blocked += 1; },
    });
    expect(await late(async () => { directory = "never"; })).toBe(false);
    const message = () => ui.useMindMapStore.getState().statusMessage ?? "";
    await waitFor(() => /was not opened|wurde nicht geöffnet/.test(message()));
    saveDelay.resolve();
    await waitFor(() => !container.querySelector('[data-testid="app-shell"][inert]'));
    expect(directory).toBe(home);
    expect(await readFile(old, "utf8")).toContain("Must survive switching");
    expect(message()).toMatch(/was not opened|wurde nicht geöffnet/);
  });

  test("a save already running is waited for", async () => {
    const old = await typedNote();
    saveDelay = deferred();
    click("toolbar-save");
    await waitFor(() => saveStarted);
    flushSync(() => ui.useMindMapStore.getState().updateNodeContent(ui.useMindMapStore.getState().document!.rootId, "Newer edit"));
    const target = await outside("other.md");
    const opened = target.open();
    await waitFor(() => holds === 1);
    expect(directory).not.toBe(target.folder);
    saveDelay.resolve();
    expect(await opened).toBe(true);
    // The gate is done once the view is told; the view still reads the file, which the cleanup removes.
    await waitFor(() => shown() === join(target.folder, target.name));
    expect(await readFile(old, "utf8")).toContain("Newer edit");
  });

  test("several quick opens end on the last file and lose nothing", async () => {
    const old = await typedNote();
    const first = await outside("first.md");
    const second = await outside("second.md");
    const third = await outside("third.md");
    await Promise.all([first.open(), second.open(), third.open()]);
    await waitFor(() => shown() === join(third.folder, third.name));
    // The replaced opens end with their list request; none of them may show its file afterwards.
    await waitFor(() => pendingLists.size === 0);
    expect(shown()).toBe(join(third.folder, third.name));
    expect(await readFile(old, "utf8")).toContain("Must survive switching");
    for (const target of [first, second, third]) expect(await readFile(join(target.folder, target.name), "utf8")).not.toContain("Must survive switching");
    expect(saves).toBe(1);
  });

  for (const gone of ["file", "folder"] as const) {
    test(`the ${gone} is gone before it is read: shown, nothing stays blocked or lost`, async () => {
      const old = await typedNote();
      const target = await outside("other.md");
      const rejected: unknown[] = [];
      const onRejected = (reason: unknown) => { rejected.push(reason); };
      process.on("unhandledRejection", onRejected);
      try {
        await rm(gone === "file" ? join(target.folder, target.name) : target.folder, { recursive: true });
        expect(await target.open()).toBe(true);
        await waitFor(() => rejected.length > 0 || ui.useMindMapStore.getState().statusMessage !== null);
        expect(rejected).toEqual([]);
        await waitFor(() => !container.querySelector("[inert]"));
        // The note of the old folder is saved and no longer shown: nothing can be typed into it and lost.
        expect(ui.useMindMapStore.getState().document).toBeNull();
        expect(await readFile(old, "utf8")).toContain("Must survive switching");
        const next = await outside("next.md");
        await next.open();
        await waitFor(() => shown() === join(next.folder, next.name));
      } finally {
        process.off("unhandledRejection", onRejected);
      }
    });
  }

  test("cold start with a file opens it without writing", async () => {
    flushSync(() => root!.unmount());
    ui.useMindMapStore.getState().setDocument(null);
    coldStartFile = "existing.md";
    root = createRoot(container);
    // As in main.tsx: without the desktop adapter the command palette would ask a web server.
  const adapter = createDesktopPlatformAdapter(desktopRpc as unknown as Parameters<typeof createDesktopPlatformAdapter>[0]);
  flushSync(() => root!.render(React.createElement(ui.PlatformProvider, { adapter, children: React.createElement(App) })));
    await waitFor(() => shown() === join(directory, "existing.md"));
    expect(holds).toBe(0);
    expect(saveStarted).toBe(false);
  });
});

// --- Ticket #552: ungesicherte Änderungen beim Schließen/Beenden sichern (Cmd+W, Cmd+Q, Menüs „Fenster schließen“/„Beenden“) ---
// Der native Teil (Menü, Tastenkürzel, Fensterereignisse) ruft `closeGuard` (close-guard.test.ts); hier läuft die Renderer-Seite
// mit der echten App: Sichern vor der Antwort an den Desktop-Prozess, Fehlerdialog, Sicherung bei Fokusverlust/mouseleave.
const ONE_SECOND_AUTOSAVE_MS = 1000;

for (const intent of ["close", "quit"] as const) {
  const label = intent === "close" ? "Cmd+W / Menü Fenster schließen" : "Cmd+Q / Menü Beenden";
  test(`@t552 ${label}: saves the pending edit at once, without the 1 s autosave wait, then answers ${intent}`, async () => {
    await editNewFile();
    expect(saves).toBe(0);
    const started = Date.now();
    closeHandler!(intent);
    await waitFor(() => closeAnswers.length === 1);
    expect(Date.now() - started).toBeLessThan(ONE_SECOND_AUTOSAVE_MS);
    expect(closeAnswers).toEqual([`${intent}:true`]);
    expect(saves).toBe(1);
    expect(await readFile(join(directory, createdFilename), "utf8")).toContain("Must survive switching");
    expect(container.querySelector('[role="alertdialog"]')).toBeNull();
  });
}

test("@t552 Autosave off: closing still saves the pending edit before the window goes", async () => {
  toggleAutosave();
  click("toolbar-help-menu");
  await editNewFile();
  closeHandler!("close");
  await waitFor(() => closeAnswers.length === 1);
  expect(closeAnswers).toEqual(["close:true"]);
  expect(await readFile(join(directory, createdFilename), "utf8")).toContain("Must survive switching");
});

test("@t552 a clean document closes at once without writing", async () => {
  closeHandler!("close");
  await waitFor(() => closeAnswers.length === 1);
  expect(closeAnswers).toEqual(["close:true"]);
  expect(saves).toBe(0);
});

for (const intent of ["close", "quit"] as const) {
  test(`@t552 failed save before ${intent}: dialog offers Cancel, the window stays open (no answer) and Cancel keeps the change`, async () => {
    await editNewFile();
    saveFailure = true;
    closeHandler!(intent);
    await waitFor(() => Boolean(container.querySelector('[role="alertdialog"]')));
    expect(closeAnswers).toEqual([]);
    expect(container.querySelector('[data-testid="close-failure-cancel"]')!.textContent).toBe("Abbrechen");
    expect(container.querySelector('[data-testid="close-failure-discard"]')!.textContent).toBe(intent === "close" ? "Ohne Speichern schließen" : "Ohne Speichern beenden");
    flushSync(() => container.querySelector<HTMLButtonElement>('[data-testid="close-failure-cancel"]')!.click());
    await waitFor(() => closeAnswers.length === 1);
    expect(closeAnswers).toEqual([`${intent}:false`]);
    expect(container.querySelector('[role="alertdialog"]')).toBeNull();
    const state = ui.useMindMapStore.getState();
    expect(state.document!.nodes.get(state.document!.rootId)!.content).toBe("Must survive switching");
    expect(state.editRevision).toBeGreaterThan(state.savedRevision);
    expect(saves).toBe(0);
  });

  test(`@t552 failed save before ${intent}: "Ohne Speichern" lets the ${intent === "close" ? "window close" : "app quit"}`, async () => {
    await editNewFile();
    saveFailure = true;
    closeHandler!(intent);
    await waitFor(() => Boolean(container.querySelector('[role="alertdialog"]')));
    flushSync(() => container.querySelector<HTMLButtonElement>('[data-testid="close-failure-discard"]')!.click());
    await waitFor(() => closeAnswers.length === 1);
    expect(closeAnswers).toEqual([`${intent}:true`]);
    expect(container.querySelector('[role="alertdialog"]')).toBeNull();
  });
}

test("@t552 after Cancel the next close request saves again and goes through once the write works", async () => {
  await editNewFile();
  saveFailure = true;
  closeHandler!("close");
  await waitFor(() => Boolean(container.querySelector('[role="alertdialog"]')));
  flushSync(() => container.querySelector<HTMLButtonElement>('[data-testid="close-failure-cancel"]')!.click());
  await waitFor(() => closeAnswers.length === 1);
  saveFailure = false;
  closeHandler!("close");
  await waitFor(() => closeAnswers.length === 2);
  expect(closeAnswers).toEqual(["close:false", "close:true"]);
  expect(await readFile(join(directory, createdFilename), "utf8")).toContain("Must survive switching");
});

test("@t552 losing the window focus saves the pending edit at once (early save, title-bar close button)", async () => {
  await editNewFile();
  const started = Date.now();
  window.dispatchEvent(new win.Event("blur") as unknown as Event);
  await waitFor(() => saves === 1);
  expect(Date.now() - started).toBeLessThan(ONE_SECOND_AUTOSAVE_MS);
});

test("@t552 the pointer leaving the window saves the pending edit at once (early save, title-bar close button)", async () => {
  await editNewFile();
  const started = Date.now();
  document.documentElement.dispatchEvent(new win.MouseEvent("mouseleave") as unknown as Event);
  await waitFor(() => saves === 1);
  expect(Date.now() - started).toBeLessThan(ONE_SECOND_AUTOSAVE_MS);
});

// Acceptance T1 to T7 of the shared note: the real App, a real sync server, a second participant.
// The app keeps an offline queue (IndexedDB); happy-dom has none. Both ways are run (#1372).
for (const queued of [false, true]) describe(`shared note against a sync server (#1285), ${queued ? "with" : "without"} an offline queue`, () => {
  // Loaded by a computed path: the server is no dependency of the desktop package.
  const syncSource = (name: string): Promise<any> => import(join(import.meta.dir, "../../../sync/src", name));
  let serverDir = "";
  let server: ReturnType<typeof Bun.serve> | null = null;
  let peers: { destroy: () => void }[] = [];
  let opened = 0;
  const yjs = () => import(Bun.resolveSync("yjs", join(import.meta.dir, "../../../ui")));
  const store = () => ui.useMindMapStore.getState();
  const note = (text: string) => `---\ntitle: Plan\nid: plan-1\n---\n\n# Plan <!-- bloommd:id=root -->\n\n${text}\n`;
  const pause = (ms = 150) => new Promise((resolve) => setTimeout(resolve, ms));
  const file = (name: string) => readFile(join(directory, name), "utf8");
  const content = (doc: MindMapDocument) => doc.nodes.get(doc.rootId)!.content;
  const type = (text: string) => flushSync(() => store().updateNodeContent(store().document!.rootId, text));

  beforeEach(async () => {
    ui.setOfflineStorageForTests(queued ? ui.createMemoryOfflineStorage() : null);
    serverDir = await mkdtemp(join(tmpdir(), "bloommd-shared-server-"));
    const { createRoomManager } = await syncSource("rooms.ts");
    const { createSyncServer } = await syncSource("server.ts");
    const config = { baseDir: serverDir, port: 0, persistDebounceMs: 20, destroyDelayMs: 5_000 };
    const { app, websocket } = createSyncServer(createRoomManager(config), config);
    const order = new WeakMap<object, number>();
    opened = 0;
    hold = null;
    server = Bun.serve({
      port: 0,
      fetch: app.fetch,
      websocket: {
        ...websocket,
        open: (ws: any) => { order.set(ws, ++opened); return (websocket as any).open?.(ws); },
        message: (ws: any, message: any) => {
          const deliver = () => (websocket as any).message(ws, message);
          if (hold && order.get(ws)! > hold.after) hold.queued.push(deliver);
          else return deliver();
        },
      },
    });
    shareUrl = `ws://127.0.0.1:${server.port}/ws/`;
    ui.useMindMapStore.setState({ connectSyncUrl: realConnectSyncUrl });
  });
  afterEach(async () => {
    for (const peer of peers.splice(0)) peer.destroy();
    await store().disconnectSync();
    // Stop first: the server persists with a delay and would write into the removed folder.
    await pause(60);
    server?.stop(true);
    ui.setOfflineStorageForTests(undefined);
    await rm(serverDir, { recursive: true, force: true });
  });

  /** A share whose room holds what the cloud holds: the metadata name the cloud file, not a path of the server. */
  const publish = async (name: string, text: string) => {
    await writeFile(join(serverDir, name), note(text));
    await writeFile(join(directory, name), note(text));
    share = {
      localFilename: name, profileId: "p", profileName: "Test", workspaceId: "w1", documentId: "plan-1", cloudFilename: name,
      lastAcknowledgedMarkdownHash: hashSharedDocumentMarkdown(serializeForTransport(await readLocalNote(disk, name))),
      lastKnownCloudVersion: 1, connectionState: "connected",
    };
    const owner = await join2(name);
    owner.meta("filePath", name);
    owner.meta("storage", { mode: "database", workspaceId: "w1", documentId: "plan-1" });
    await roomHas(name, "storage", (value) => value !== undefined);
  };
  /** Resolves once a new connection to the room is told the value: the server has it. */
  const roomHas = async (name: string, key: string, matches: (value: unknown) => boolean) => {
    const probe = await join2(name);
    await waitFor(() => matches(probe.get(key)), () => ({ key, received: probe.get(key) }));
  };
  const openInApp = (name: string) => window.dispatchEvent(new win.CustomEvent("bloommd:open-resource", { detail: { kind: "file", file: name } }) as unknown as Event);
  /** A shared note, open in the app and joined to its room. */
  const joined = async (name: string, text = `Stand ${name}`) => {
    await publish(name, text);
    openInApp(name);
    await waitFor(() => store().document?.filePath.endsWith(name) === true && store().syncStatus === "connected" && store().syncProvider?.isSynced() === true && Boolean(byId("desktop-share-local-document")));
  };
  const open = async (name: string, text?: string) => {
    await joined(name, text);
    await pause();
  };
  const join2 = async (name: string) => {
    const { Doc } = await yjs();
    const doc = new Doc();
    const provider = new ui.SyncProvider({ url: shareUrl + name, doc });
    peers.push(provider);
    provider.connect();
    await waitFor(() => provider.isSynced() && yDocToDocument(doc).nodes.size > 0);
    return {
      text: () => content(yDocToDocument(doc)),
      title: () => yDocToDocument(doc).frontmatter.title,
      meta: (key: string, value: unknown) => { doc.getMap("meta").set(key, value); },
      get: (key: string): unknown => doc.getMap("meta").get(key),
      type: async (text: string) => {
        const next = yDocToDocument(doc);
        next.nodes.set(next.rootId, { ...next.nodes.get(next.rootId)!, content: text });
        documentToYDoc(next, doc);
        await pause();
      },
    };
  };
  const external = (name: string, text: string) => writeFile(join(directory, name), note(text));
  // The button stays disabled while the save runs. A fixed pause alone let a slow save be asserted too early.
  const save = async () => {
    click("toolbar-save");
    await waitFor(saveIdle);
    await pause();
  };
  /** Saves and waits until the file holds the text. */
  const saveUntil = async (text: string) => {
    click("toolbar-save");
    await waitFor(() => saveIdle() && readFileSync(join(directory, "plan.md"), "utf8").includes(text));
  };
  const openShareDialog = async () => {
    click("desktop-share-local-document");
    await waitFor(() => Boolean(shareButton("local")));
  };
  const shareButton = (source: "local" | "cloud") => [...container.querySelectorAll("button")]
    .find((button) => (source === "local" ? /Lokale Version|Keep local/ : /Cloud-Version verwenden|Use cloud/).test(button.textContent ?? ""));
  const choose = async (source: "local" | "cloud") => { flushSync(() => shareButton(source)!.click()); await pause(300); };
  const goOffline = async () => {
    store().syncProvider!.disconnect();
    await waitFor(() => store().syncStatus !== "connected");
  };
  const connectAgain = async () => {
    store().syncProvider!.connect();
    await waitFor(() => store().syncProvider?.isSynced() === true);
  };
  const reconnect = async () => {
    await connectAgain();
    await pause(300);
  };
  const copies = async () => Promise.all((await disk.list()).filter((entry) => entry.filename.includes("-kopie-")).map((entry) => file(entry.filename)));

  test("T1: a foreign change followed by typing overwrites none of ten notes", async () => {
    const overwritten: string[] = [];
    for (let i = 0; i < 10; i++) {
      const name = `plan-${i}.md`;
      await open(name);
      await external(name, "Fremde Fassung");
      type("Meine Fassung");
      await save();
      if (!(await file(name)).includes("Fremde Fassung") || share.connectionState !== "conflict") overwritten.push(name);
    }
    expect(overwritten).toEqual([]);
  }, 40_000);

  test("T2: the watcher after the input ends in the conflict, file and room unchanged", async () => {
    await open("plan.md");
    const other = await join2("plan.md");
    await external("plan.md", "Fremde Fassung");
    type("Meine Fassung");
    await pause();
    fileChanged("plan.md");
    await pause(300);
    await save();
    expect(share.connectionState).toBe("conflict");
    expect(await file("plan.md")).toContain("Fremde Fassung");
    expect(other.text()).toBe("Meine Fassung");
    expect(content(store().document!)).toBe("Meine Fassung");
    expect(byId("conflict-dialog")).toBeNull();
    expect(byId("autosave-status")!.textContent).toContain("Konflikt, Datei nicht gespeichert");
  });

  test("T2: the watcher before the input takes the change into the unchanged room (variant A)", async () => {
    await open("plan.md");
    const other = await join2("plan.md");
    await external("plan.md", "Fremde Fassung");
    fileChanged("plan.md");
    await waitFor(() => other.text() === "Fremde Fassung" && content(store().document!) === "Fremde Fassung");
    type("Fremde Fassung und meine");
    await save();
    expect(store().document!.filePath).toBe(join(directory, "plan.md"));
    expect(share.connectionState).toBe("connected");
    expect(await file("plan.md")).toContain("Fremde Fassung und meine");
  });

  test("T3: a room and a file that both changed while disconnected end in the choice, the room is kept", async () => {
    await open("plan.md");
    const other = await join2("plan.md");
    await goOffline();
    await other.type("Eingabe von zwei");
    await external("plan.md", "Fremde Fassung");
    await reconnect();
    expect(share.connectionState).toBe("conflict");
    expect(other.text()).toBe("Eingabe von zwei");
    expect(await file("plan.md")).toContain("Fremde Fassung");
    await openShareDialog();
  });

  test("T4: typing during the conflict makes Local ask again, and the room version is kept as a copy", async () => {
    await open("plan.md");
    const other = await join2("plan.md");
    await external("plan.md", "Fremde Fassung");
    type("Meine Fassung");
    await pause();
    await openShareDialog();
    await other.type("Eingabe von zwei");
    await choose("local");
    expect(other.text()).toBe("Eingabe von zwei");
    expect(share.connectionState).toBe("conflict");
    expect(await file("plan.md")).toContain("Fremde Fassung");
    expect(container.textContent).toMatch(/inzwischen geändert|has changed in the meantime/);
    await choose("local");
    await waitFor(() => other.text() === "Fremde Fassung" && share.connectionState === "connected");
    expect((await copies()).filter((copy) => copy.includes("Eingabe von zwei"))).toHaveLength(1);
  });

  test("T5: after the watcher and a save there is one choice, it ends the conflict with one copy", async () => {
    await open("plan.md");
    const other = await join2("plan.md");
    await external("plan.md", "Fremde Fassung");
    await other.type("Eingabe von zwei");
    fileChanged("plan.md");
    await pause();
    type("Meine Fassung");
    await save();
    expect(byId("conflict-dialog")).toBeNull();
    await openShareDialog();
    await choose("cloud");
    await waitFor(() => share.connectionState === "connected");
    await save();
    expect(share.connectionState).toBe("connected");
    expect(byId("conflict-dialog")).toBeNull();
    expect(await file("plan.md")).toContain("Meine Fassung");
    const kept = await copies();
    expect(kept).toHaveLength(1);
    expect(kept[0]).toContain("Fremde Fassung");
    const id = parseFrontmatter(kept[0]!).data.id;
    expect(id).toBeTruthy();
    expect(id).not.toBe("plan-1");
  });

  test("T13: input of another participant alone does not write over a file changed from outside", async () => {
    await open("plan.md");
    const other = await join2("plan.md");
    // No watcher event and no input in this app: only the room moves.
    await external("plan.md", "Fremde Fassung");
    await other.type("Eingabe von zwei");
    await waitFor(() => share.connectionState === "conflict");
    await save();
    expect(await file("plan.md")).toContain("Fremde Fassung");
    expect(other.text()).toBe("Eingabe von zwei");
    expect(share.connectionState).toBe("conflict");
  });

  test("T6: both participants typing without a foreign change is no conflict", async () => {
    await open("plan.md");
    const other = await join2("plan.md");
    for (const round of [1, 2, 3]) {
      type(`App ${round}`);
      await save();
      await other.type(`Zwei ${round}`);
      fileChanged("plan.md");
      // The room reaches the file asynchronously: wait for the mirror write, then let the rest settle.
      await waitFor(() => readFileSync(join(directory, "plan.md"), "utf8").includes(`Zwei ${round}`));
      await pause();
      expect(share.connectionState).toBe("connected");
      expect(content(store().document!)).toBe(`Zwei ${round}`);
      expect(await file("plan.md")).toContain(`Zwei ${round}`);
    }
    expect(store().document!.filePath).toBe(join(directory, "plan.md"));
    expect(byId("conflict-dialog")).toBeNull();
  });

  test("T8: saving offline is no conflict, neither for later input nor after reconnecting", async () => {
    await joined("plan.md");
    const other = await join2("plan.md");
    await goOffline();
    type("Offline eins");
    await saveUntil("Offline eins");
    const reads = openedFiles;
    fileChanged("plan.md");
    await waitFor(() => openedFiles > reads);
    expect(share.connectionState).toBe("connected");
    type("Offline zwei");
    await saveUntil("Offline zwei");
    expect(byId("autosave-error")).toBeNull();
    type("Offline drei, noch nicht gespeichert");
    await connectAgain();
    await waitFor(() => other.text() === "Offline drei, noch nicht gespeichert");
    await saveUntil("Offline drei");
    expect(share.connectionState).toBe("connected");
  });

  test("T11: a room that moved while the app saved offline is not written over that file unasked", async () => {
    await joined("plan.md");
    const other = await join2("plan.md");
    await goOffline();
    type("Offline eins");
    await saveUntil("Offline eins");
    const saved = await file("plan.md");
    // Text above the first heading: the app's own offline edit does not touch it, so both merge.
    other.meta("preamble", "Von zwei");
    // Every new room already has an empty preamble. Wait for the other client's actual edit.
    await roomHas("plan.md", "preamble", (value) => value === "Von zwei");
    await connectAgain();
    await waitFor(
      () => share.connectionState === "conflict" && store().document!.preamble === "Von zwei" && other.text() === "Offline eins",
      () => ({
        queued, connection: share.connectionState, sync: store().syncStatus,
        preamble: store().document?.preamble, roomPreamble: store().yDoc?.getMap("meta").get("preamble"),
        otherText: other.text(), fileUnchanged: readFileSync(join(directory, "plan.md"), "utf8") === saved,
      }),
    );
    expect(await file("plan.md")).toBe(saved);
    // The room holds both changes; only the file still waits for the person's choice.
    expect(store().yDoc!.getMap("meta").get("preamble")).toBe("Von zwei");
    expect(store().document!.preamble).toBe("Von zwei");
    expect(content(store().document!)).toBe("Offline eins");
    expect(other.text()).toBe("Offline eins");
  });

  test("T12: a preamble of another participant survives typing and saving without a connection", async () => {
    await open("plan.md");
    const other = await join2("plan.md");
    other.meta("preamble", "Von zwei");
    await pause(300);
    expect(await file("plan.md")).toContain("Von zwei");
    await goOffline();
    type("Offline eins");
    await save();
    expect(await file("plan.md")).toContain("Offline eins");
    expect(await file("plan.md")).toContain("Von zwei");
    await reconnect();
    await save();
    expect(await file("plan.md")).toContain("Von zwei");
    expect(store().yDoc!.getMap("meta").get("preamble")).toBe("Von zwei");
  });

  test("T9: typing before the session is synced does not overwrite a file changed while the app was closed", async () => {
    await publish("plan.md", "Stand");
    await writeFile(join(serverDir, "plan.md"), note("Stand"));
    const other = await join2("plan.md");
    await other.type("Stand im Raum");
    await external("plan.md", "Fremde Fassung");
    // The first connection fetches the room state for the screen; the session after it gets no answer.
    hold = { after: opened + 1, queued: [] };
    openInApp("plan.md");
    await waitFor(() => store().document?.filePath.endsWith("plan.md") === true && content(store().document!) === "Stand im Raum" && Boolean(byId("desktop-share-local-document")));
    await pause();
    expect(store().syncProvider?.isSynced()).not.toBe(true);
    type("Meine Eingabe");
    await save();
    expect(await file("plan.md")).toContain("Fremde Fassung");
    expect(byId("autosave-error")).not.toBeNull();
    const queued = hold.queued;
    hold = null;
    for (const deliver of queued) deliver();
    await waitFor(() => share.connectionState === "conflict");
    await pause(300);
    expect(await file("plan.md")).toContain("Fremde Fassung");
    expect(other.text()).toBe("Meine Eingabe");
  }, 15_000);

  test("T10: Cloud overwrites only the file version that was kept as a copy", async () => {
    let onDisk = note("Fremde Fassung");
    const mirror = new DesktopSharedMirror({
      binding: { workspaceId: "w1", documentId: "plan-1", cloudFilename: "plan.md", localFilename: "plan.md", lastAcknowledgedMarkdownHash: "old", lastKnownCloudVersion: 1, connectionState: "conflict" } as never,
      file: {
        readMarkdown: async () => onDisk,
        writeMarkdown: async (markdown) => { onDisk = markdown; },
      },
      readRoomMarkdown: async () => note("Raum"),
      publishLocalMarkdown: async () => ({ kind: "acknowledged", cloudVersion: 1 }),
    });
    await expect(resolveSharedConflict("cloud", {
      mirror,
      seenRoom: null,
      readFile: async () => onDisk,
      readRoom: async () => note("Raum"),
      // Another program writes while the copy is being made.
      saveCopy: async () => { onDisk = note("Noch neuer"); },
    })).rejects.toThrow("SHARED_DOCUMENT_CONFLICT_CONFLICT");
    expect(onDisk).toContain("Noch neuer");
  });

  test("T18: a queued room state is not written while the room cannot be read", async () => {
    let onDisk = note("Stand in der Datei");
    const agreed = hashSharedDocumentMarkdown(onDisk);
    const mirror = new DesktopSharedMirror({
      binding: { schemaVersion: 1, serverOrigin: "https://bloommd.test", workspaceId: "w1", documentId: "plan-1", cloudFilename: "plan.md", localFilename: "plan.md", lastAcknowledgedMarkdownHash: agreed, lastKnownCloudVersion: 1, connectionState: "connected" } as never,
      file: {
        readMarkdown: async () => onDisk,
        writeMarkdown: async (markdown) => { onDisk = markdown; },
      },
      readRoomMarkdown: async () => { throw new Error("SYNC_OFFLINE"); },
      publishLocalMarkdown: async () => ({ kind: "acknowledged", cloudVersion: 1 }),
    });
    expect((await mirror.applyRemoteMarkdown(note("Alter Stand"), 1)).kind).toBe("offline");
    expect(onDisk).toContain("Stand in der Datei");
    expect(mirror.getBinding().lastAcknowledgedMarkdownHash).toBe(agreed);
  });

  /** Renames the open plan.md in the file list, as a person does. */
  const renamePlan = async (title: string) => {
    // The file list learns about the note the same way it does in the app.
    fileChanged("plan.md");
    click("file-browser-toggle");
    const item = () => [...container.querySelectorAll('[data-testid="file-drawer-item"]')].find((element) => element.textContent?.includes("plan.md"));
    await waitFor(() => Boolean(item()));
    flushSync(() => item()!.dispatchEvent(new win.MouseEvent("contextmenu", { bubbles: true }) as unknown as Event));
    click("file-context-rename");
    await waitFor(() => Boolean(byId("rename-mindmap-input")));
    // The dialog sets the old name after it appears: typing before that would be overwritten.
    const input = byId("rename-mindmap-input") as HTMLInputElement;
    // So the value is entered until it is still there at the next look.
    await waitFor(() => {
      if (input.value === title) return true;
      const props = Object.entries(input).find(([key]) => key.startsWith("__reactProps"))![1] as { onChange: (event: unknown) => void };
      flushSync(() => props.onChange({ target: { value: title } }));
      return false;
    });
    click("rename-mindmap-submit");
  };
  test("T7: a renamed shared file keeps its share, the old file stays away", async () => {
    await open("plan.md");
    await renamePlan("Neuer Titel");
    await waitFor(() => share.localFilename !== "plan.md" && store().document?.filePath.endsWith(share.localFilename) === true && store().syncProvider?.isSynced() === true);
    await pause(300);
    type("Nach dem Umbenennen");
    await save();
    expect(await file(share.localFilename)).toContain("Nach dem Umbenennen");
    expect(share.connectionState).toBe("connected");
    await expect(file("plan.md")).rejects.toThrow();
  });

  test("T14: a rename without a connection does not let the old room state replace the offline input", async () => {
    await joined("plan.md");
    const other = await join2("plan.md");
    await goOffline();
    type("Offline eins");
    await renamePlan("Neuer Titel");
    // Nobody else typed: the local version goes up without a choice (#1363).
    await waitFor(() => other.title() === "Neuer Titel" && other.text() === "Offline eins" && share.connectionState === "connected");
    expect(await file(share.localFilename)).toContain("Offline eins");
    expect(await file(share.localFilename)).toContain("Neuer Titel");
  });

  test("T15: a rename without a connection while another participant typed ends in the choice", async () => {
    await open("plan.md");
    const other = await join2("plan.md");
    await goOffline();
    type("Offline eins");
    await other.type("Eingabe von zwei");
    await renamePlan("Neuer Titel");
    await waitFor(() => share.localFilename !== "plan.md" && store().syncProvider?.isSynced() === true);
    await pause(300);
    expect(await file(share.localFilename)).toContain("Offline eins");
    if (queued) {
      // The queued input is merged into the room: what was typed here stands, the other text is kept as a conflict copy.
      expect(other.text()).toBe("Offline eins");
      expect([...store().document!.nodes.values()].map((node) => node.content).sort()).toEqual(["Eingabe von zwei", "Offline eins"]);
    } else expect(other.text()).toBe("Eingabe von zwei");
    expect(share.connectionState).toBe("conflict");
  });

  test("T17: a rename that fails without a connection is taken back and keeps the offline input", async () => {
    await open("plan.md");
    const other = await join2("plan.md");
    await goOffline();
    type("Offline eins");
    renameFailure = true;
    await renamePlan("Neuer Titel");
    await waitFor(() => Boolean(byId("rename-mindmap-error")) && store().syncProvider?.isSynced() === true);
    await waitFor(() => other.text() === "Offline eins" && share.connectionState === "connected");
    expect(share.localFilename).toBe("plan.md");
    const kept = await file("plan.md");
    expect(kept).toContain("Offline eins");
    expect(kept).not.toContain("Neuer Titel");
    expect(other.title()).toBe("Plan");
    expect(store().document!.filePath).toBe(join(directory, "plan.md"));
    await expect(file("neuer-titel.md")).rejects.toThrow();
  });

  /** Opens a second, unshared note and comes back to the shared one. */
  const leaveAndReturn = async () => {
    await writeFile(join(directory, "andere.md"), "# Andere\n");
    openInApp("andere.md");
    await pause(300);
    openInApp("plan.md");
    await pause(600);
  };

  test("T16: input that could not be saved while disconnected is not lost by opening another note", async () => {
    await open("plan.md");
    await goOffline();
    await external("plan.md", "Fremde Fassung");
    type("Meine Eingabe");
    await save();
    expect(byId("autosave-error")).not.toBeNull();
    await leaveAndReturn();
    const kept = [await file("plan.md"), ...await copies(), ...[...store().document!.nodes.values()].map((node) => node.content)];
    expect(kept.some((text) => text.includes("Meine Eingabe"))).toBe(true);
    expect(await file("plan.md")).toContain("Fremde Fassung");
  });
});
