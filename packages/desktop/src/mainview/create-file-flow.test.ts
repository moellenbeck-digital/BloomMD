import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import React from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { Window } from "happy-dom";
import { FileStore } from "@bloommd/core";
import { isWorkspaceMindMap, parseFile, serializeToMarkdown, type MindMapDocument } from "@bloommd/core/browser";
import * as ui from "@bloommd/ui";
import { readLocalNote, saveLocalNote } from "../bun/local-note";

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
let sentBaseRevisions: (string[] | undefined)[] = [];
let saveFailure = false;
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
  openMindmap: async (filename: string) => { openedFiles += 1; return wire(await readLocalNote(disk, filename, sharedNote)); },
  createMindmap: async (filename: string, markdown: string) => {
    const doc = parseFile(join(directory, filename), markdown);
    await disk.write(doc);
    createdFilename = filename;
    createdMarkdown = markdown;
    createWritten = true;
    if (delayedCreation) await delayedCreation.promise;
    return wire(await readLocalNote(disk, filename, sharedNote));
  },
  serializeMindmap: async (doc: ReturnType<typeof wire>) => ({ markdown: serializeToMarkdown({ ...doc, nodes: new Map(Object.entries(doc.nodes)) }) }),
  saveMindmap: async (path: string, markdown: string, _storage?: unknown, version?: { baseRevisions?: string[]; overwrite?: boolean }) => {
    saveStarted = true;
    saveDestinations.push(connected);
    if (saveDelay) await saveDelay.promise;
    if (saveFailure) return { success: false, error: "SAVE_FAILED" };
    sentBaseRevisions.push(version?.baseRevisions);
    const saved = await saveLocalNote(disk, path, markdown, { baseRevisions: version?.overwrite ? undefined : version?.baseRevisions, shared: sharedNote });
    if (saved.success) saves += 1;
    return saved;
  },
  renameMindmap: async (oldFilename: string, newFilename: string) => {
    await rename(join(directory, oldFilename), join(directory, newFilename));
    createdFilename = newFilename;
    return { success: true, newFilename, newFilePath: join(directory, newFilename) };
  },
  onFileChanged: (callback: typeof fileChanged) => { fileChanged = callback; },
  chooseDirectory: async () => { folderSwitches += 1; return { path: directory }; },
  consumeExternalFile: async () => ({ kind: "folder", filename: null }),
  getConnectionMode: async () => ({ type: "local" }),
  listConnectionProfiles: async () => ({ profiles: [profile], active: connected ? { type: "remote", profileId: "server", url: profile.url } : { type: "local" } }),
  listFolders: async () => ({ folders: [] }),
  listTemplates: async () => ({ templates: await disk.readTemplates() }),
  getSharedDocument: async () => ({
    sharedDocument: sharedNote ? { localFilename: createdFilename, profileId: "p", profileName: "Test", workspaceId: "w", documentId: "d", cloudFilename: createdFilename, lastAcknowledgedMarkdownHash: "", lastKnownCloudVersion: 1, connectionState: "revoked" } : null,
  }),
  getBuildInfo: async () => null,
  getUpdateState: async () => ({ local: { channel: "dev" }, update: {} }),
  setApplicationLocale: async () => {},
  recordE2EState: async () => {},
  onConnectionModeChanged: () => {}, onExternalFileOpened: () => {}, onAboutRequested: () => {}, onCloseRequested: (callback: typeof closeHandler) => { closeHandler = callback; }, answerClose: async (intent: string, proceed: boolean) => { closeAnswers.push(`${intent}:${proceed}`); return { success: true }; }, onUpdateStatus: () => {},
  chooseResourceFile: () => {}, importFile: () => {}, choosePublicationFolder: () => {}, selectOpenFolderForPublication: () => {}, previewFolderPublication: () => {}, publishFolderAsWorkspace: () => {},
  listFolderShares: async () => ({ shares: [] }), getFolderActivity: () => {}, resolveFolderActivity: () => {}, disconnectFolderShare: () => {}, saveExport: () => {}, createFolder: () => {}, deleteMindmap: () => {}, listNoteHistory: () => {}, restoreNoteVersion: () => {},
  saveConnectionProfile: () => {},
  connectProfile: async () => {
    connections += 1;
    connected = true;
    return { success: true, profile, syncUrl: syncEnabled ? "ws://test.invalid" : "", workspace: { id: "remote", role: "owner" }, workspaces: [], files: await disk.list() };
  },
  useLocalConnection: async () => { localSwitches += 1; connected = false; return { success: true }; }, deleteConnectionProfile: () => {}, setConnectionProfileWorkspace: () => {},
  listRemoteWorkspaces: () => {}, selectRemoteWorkspace: () => {}, getSyncTicket: async () => ({ websocketUrl: "ws://test.invalid" }), getSharedSyncTicket: () => {}, listProfileWorkspaces: () => {},
  shareLocalMindmap: () => {}, unshareLocalMindmap: () => {}, updateSharedDocumentBinding: () => {}, readResource: () => {}, fetchLinkPreview: () => {}, openExternalUrl: () => {},
  submitFeedback: () => {}, checkForUpdate: () => {}, downloadUpdate: () => {}, applyUpdate: () => {},
}));
const { App } = await import("./App");

async function waitFor(condition: () => boolean) {
  const deadline = Date.now() + 2000;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error("Timed out waiting for desktop flow");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}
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
  sentBaseRevisions = [];
  saveFailure = false;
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
  flushSync(() => root!.render(React.createElement(App)));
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
  await waitFor(() => Boolean(container.querySelector('[data-testid="empty-workspace"]')));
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
  await waitFor(() => saves > before);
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
});

const copyNames = async () => (await disk.list()).map((entry) => entry.filename).filter((name) => name.includes("-kopie-"));

test("conflict dialog: save copy keeps both versions and reopens the stored one", async () => {
  await conflictingSave();
  const original = createdFilename;
  const theirs = await readFile(join(directory, original), "utf8");
  click("conflict-save-copy");
  await waitFor(() => !byId("conflict-dialog") && serializeToMarkdown(ui.useMindMapStore.getState().document!).includes("Changed externally"));
  const copies = await copyNames();
  expect(copies).toHaveLength(1);
  expect(await readFile(join(directory, copies[0]!), "utf8")).toContain("Must survive switching");
  expect(await readFile(join(directory, original), "utf8")).toBe(theirs);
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
  // happy-dom does not deliver typed input to React, so the handler is called directly.
  const props = Object.entries(input).find(([key]) => key.startsWith("__reactProps"))![1] as { onChange: (event: unknown) => void };
  flushSync(() => props.onChange({ target: { value: "Another title" } }));
  expect(input.value).toBe("Another title");
  click("rename-mindmap-submit");
  await waitFor(() => Boolean(byId("conflict-dialog")));
  expect(createdFilename).toBe(original);
  expect(await readFile(join(directory, original), "utf8")).toBe(theirs);
});

test("a shared note is saved without a base, and a conflict behaves as before", async () => {
  sharedNote = true;
  await editNewFile();
  await waitFor(() => saves > 0);
  await disk.write(parseFile(join(directory, createdFilename), "# Changed externally\n"));
  flushSync(() => ui.useMindMapStore.getState().updateNodeContent(ui.useMindMapStore.getState().document!.rootId, "Edited again"));
  click("toolbar-save");
  await waitFor(() => Boolean(byId("autosave-error")));
  expect(sentBaseRevisions.every((revisions) => revisions === undefined)).toBe(true);
  expect(byId("conflict-dialog")).toBeNull();
  expect(await readFile(join(directory, createdFilename), "utf8")).toContain("Changed externally");
});

test("a note shared while it is open is saved without a base from then on", async () => {
  await editNewFile();
  await waitFor(() => saves > 0);
  expect(sentBaseRevisions.at(-1)).toBeDefined();
  sharedNote = true;
  const before = saves;
  flushSync(() => ui.useMindMapStore.getState().updateNodeContent(ui.useMindMapStore.getState().document!.rootId, "Now shared"));
  click("toolbar-save");
  await waitFor(() => saves > before);
  expect(sentBaseRevisions.at(-1)).toBeUndefined();
  expect(ui.useMindMapStore.getState().fileBase).toBeNull();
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
  flushSync(() => root!.render(React.createElement(App)));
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
