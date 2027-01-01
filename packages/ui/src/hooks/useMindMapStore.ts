import * as Y from "yjs";
import { create } from "zustand";
import { useKeepCopyStore } from "../sync/keep-copy-state";
import type { MindMapDocument, MindMapNodeMetadata } from "@bloommd/core/browser";
import {
  HeadingDepthError,
  MAX_HEADING_LEVEL,
  isWorkspaceMindMap,
  documentToYDoc,
  yDocToDocument,
  contentRevision,
  serializeToMarkdown,
  yRenameNode,
  yMoveNode,
  yUpdateContentDiff,
  yAddNode,
  yDeleteNode,
  yUpdateFrontmatter,
  yUpdateNodeMetadata,
  yResolveConflict,
  hashSharedDocumentMarkdown,
  serializeForTransport,
  withTaskStatus,
} from "@bloommd/core/browser";
import type { Node, Edge } from "@xyflow/react";
import { forgetLayout, type EdgeMode, type MindMapNodeData } from "./useMindMapLayout";
import { initialWorkspaceCollapse } from "./workspace-view";
import { watchReplacedTitles, type ReplacedTitle } from "./title-replacement";
import { canReuseVisibleLayout, computeVisibleLayout, rememberVisibleLayout } from "./visible-layout";
import { SyncProvider, type OfflineQueueOptions } from "../sync/SyncProvider";
import {
  createIndexedDbOfflineStorage,
  docFromRecord,
  hasQueuedEdits,
  isContainedIn,
  offlineKey,
  resolveDeviceLabel,
  type OfflineStorage,
} from "../sync/offline-queue";
import { isTypingFocused, requestRoomState, watchForInput, type RoomStateRequest } from "../sync/room-state";
import { mergeUnsentWithQueue } from "../sync/merge-unsent";
import { currentTabId, deliverClosedTabs, openTabQueue } from "../sync/tab-queue";
import { SYNC_ORIGIN, type AwarenessIdentity, type SyncFailure, type SyncStatus } from "../sync/types";
import { cancelPendingNodeFocus, requestNodeFocus } from "../utils/nodeFocus";
import { beginPendingNodeInput, dropPendingNodeInput } from "../utils/pendingNodeInput";

export interface RemoteUser {
  clientID: number;
  name: string;
  email?: string;
  color: string;
  selectedNodeId: string | null;
}

export type CanvasMode = "map" | "outline" | "presentation" | "reading";
export type TaskChange = NonNullable<MindMapNodeMetadata["status"]> | "make-task";

/** Pan/zoom of the map canvas, mirrors the React Flow viewport. */
export interface MapViewport {
  x: number;
  y: number;
  zoom: number;
}

/** What "Back to map" restores after the read-only reading mode. */
export interface ReadingReturnState {
  mode: Exclude<CanvasMode, "reading">;
  /** Identifies the document the state belongs to; selection and position only apply to that document. */
  documentKey: string | null;
  selectedNodeId: string | null;
  selectedNodeIds: string[];
  focusNodeId: string | null;
  editorVisible: boolean;
  viewport: MapViewport | null;
}

function documentKeyOf(doc: MindMapDocument | null): string | null {
  return doc ? `${doc.frontmatter.id}:${doc.filePath}` : null;
}

export interface BranchSnapshot {
  title: string;
  content: string;
  metadata?: MindMapNodeMetadata;
  children: BranchSnapshot[];
}

export interface LocalViewState {
  focusNodeId: string | null;
  collapsedIds: string[];
  edgeMode: EdgeMode;
}

interface MindMapState {
  layoutPending: boolean;
  layoutFailed: boolean;
  document: MindMapDocument | null;
  readOnly: boolean;
  nodes: Node<MindMapNodeData>[];
  edges: Edge[];
  selectedNodeId: string | null;
  selectedNodeIds: string[];
  autoEditNodeId: string | null;
  lastCreatedNodeId: string | null;
  lastCreatedParentId: string | null;
  lastCreatedInitialTitle: string | null;
  /** Newest title of this person that a concurrent rename replaced (#1306). */
  replacedTitle: ReplacedTitle | null;
  dismissReplacedTitle: () => void;
  restoreReplacedTitle: () => void;
  editorVisible: boolean;
  collapsedIds: Set<string>;
  yDoc: Y.Doc | null;
  undoManager: Y.UndoManager | null;
  syncProvider: SyncProvider | null;
  syncStatus: SyncStatus;
  syncFailure: SyncFailure | null;
  /** Edits made while disconnected that the server has not merged yet (kept locally across reloads). */
  offlinePending: boolean;
  /** A change too large for one sync message is not confirmed by the server (#1274). */
  unsentLargeChange: boolean;
  remoteUsers: RemoteUser[];
  edgeMode: EdgeMode;
  canvasMode: CanvasMode;
  /** Set while the reading mode is open; "Back to map" restores it. */
  readingReturn: ReadingReturnState | null;
  /** Last pan/zoom of the map canvas of the open document. */
  mapViewport: MapViewport | null;
  /** One-shot: the map canvas mounts with this viewport instead of fitting the whole map. */
  restoreViewport: MapViewport | null;
  /** While a map export runs, the canvas mounts every node instead of only those in view. */
  exportRenderAll: boolean;
  focusNodeId: string | null;
  copiedBranches: BranchSnapshot[];
  /** Last blocked structural edit, shown to the user and cleared on the next successful action. */
  statusMessage: string | null;
  /**
   * Counts local edits to the open document (remote sync updates are not counted). The document is
   * unsaved while `editRevision > savedRevision`; both restart at 0 whenever a document is loaded.
   */
  editRevision: number;
  savedRevision: number;

  setStatusMessage: (message: string | null) => void;
  /** Drops the status message only while it is exactly `message`; any other message stays. */
  clearStatusMessageIf: (message: string) => void;
  /** Records that everything up to `revision` is persisted (saved, or held by a connected sync room). */
  markSaved: (revision: number) => void;
  /** `yDocOverride` installs an existing Y.Doc (restored offline state) instead of building one from `doc`. */
  setDocument: (doc: MindMapDocument | null, yDocOverride?: Y.Doc) => void;
  /** Resolves an offline conflict copy: adopt its version into the node, or just delete the copy. */
  resolveConflict: (copyId: string, resolution: "adopt" | "discard") => void;
  setDocumentFilePath: (filePath: string) => void;
  setStorageMetadata: (storage: MindMapDocument["storage"]) => void;
  /** File mode (#1251): the content of the file this session may write over. `shared` is what it held when it left the room, which the sync server writes into the file. */
  fileBase: { path: string; saved: string; shared?: string } | null;
  setFileRevision: (filePath: string, revision: string) => void;
  /** The client writes the joined note's file itself (desktop shared note): the room does not. */
  clientWritesFile: boolean;
  /** Such a note shows the state of the room, which is not what its file held when it was loaded. */
  screenFromRoom: boolean;
  /** Leaves the room and drops the queued edits of this note: the user chose another version. */
  /** `onlyOwn` keeps a queue that holds edits this session does not know (#1419). */
  discardSync: (onlyOwn?: boolean) => Promise<void>;
  /** The session `discardSync` would drop, with its queue: the open one, or the one left for this note. */
  sessionToDrop: () => SyncProvider | null;
  /**
   * The user discards the unsaved edits of this cloud note (#1373). Takes effect when the note is left:
   * its offline queue then holds what it held before those edits.
   */
  discardUnsaved: () => void;
  /** The discard did not happen: the note stayed, or the user chose to save it. */
  keepUnsaved: () => void;
  /** Replaces a session that cannot deliver its queue with the stored note; its queue is the caller's (#1378). */
  replaceStuckSession: (stored: MindMapDocument) => void;
  /**
   * Replaces the open file note by what is stored: drops the session and the queued edits, keeps the
   * view. False when another document was opened meanwhile.
   */
  adoptStored: (stored: MindMapDocument) => Promise<boolean>;
  loadFromSync: (filePath: string, syncUrl: string, awarenessIdentity?: AwarenessIdentity) => void;
  connectSync: (syncUrl: string, awarenessIdentity?: AwarenessIdentity) => void;
  /**
   * `roomState` is for cloud notes only: the document is then built from the state of the room, if
   * that is possible before any input. `permission` is the right named by the ticket. `localFile`
   * marks a shared note whose file this client writes itself (#1285): it too starts from the room,
   * keeps its own path, and its saves stay checked while connected.
   */
  connectSyncUrl: (websocketUrl: string, refreshUrl?: () => Promise<string>, awarenessIdentity?: AwarenessIdentity, roomState?: { permission?: "read" | "write"; localFile?: boolean }) => void;
  retrySync: () => void;
  disconnectSync: () => Promise<void>;
  /**
   * Call before fetching a sync ticket. The returned check is true once the room was left in the
   * meantime: that ticket must not be used to join it any more.
   */
  watchRoomDeparture: () => () => boolean;
  setSelectedNodeId: (id: string | null) => void;
  revealNode: (id: string) => void;
  setSelectedNodeIds: (ids: string[]) => void;
  setAutoEditNodeId: (id: string | null) => void;
  /** Request inline rename after React Flow has mounted a newly-created node. */
  requestAutoEditNode: (id: string) => void;
  setEditorVisible: (visible: boolean) => void;
  toggleEditor: () => void;
  toggleCollapse: (nodeId: string) => void;
  updateNodeContent: (nodeId: string, content: string) => void;
  updateNodeMetadata: (nodeId: string, metadata: MindMapNodeMetadata | undefined) => void;
  /** Status for every selected task, or new tasks from topics: one transaction, one undo (#1267). */
  setTaskStatus: (nodeIds: string[], change: TaskChange) => void;
  renameNode: (nodeId: string, newTitle: string) => void;
  moveNode: (nodeId: string, newParentId: string, index?: number) => void;
  addChildNode: (parentId: string, title: string) => string | null;
  addSiblingNode: (nodeId: string, title: string) => string | null;
  deleteNodeAction: (nodeId: string) => string | null;
  undo: () => string | null;
  redo: () => string | null;
  canUndo: () => boolean;
  canRedo: () => boolean;
  relayout: () => void;
  setEdgeMode: (mode: EdgeMode) => void;
  setCanvasMode: (mode: CanvasMode) => void;
  /** Opens the read-only reading mode and remembers where "Back to map" returns to. */
  enterReadingMode: () => void;
  /** Leaves the reading mode and restores the previous mode, selection and map position. */
  exitReadingMode: () => void;
  setMapViewport: (viewport: MapViewport) => void;
  setExportRenderAll: (renderAll: boolean) => void;
  setFocusNodeId: (nodeId: string | null) => void;
  copyBranches: (nodeIds?: string[]) => BranchSnapshot[];
  pasteBranches: (parentId?: string) => string[];
  applyViewState: (view: LocalViewState) => void;
}

let layoutWorkerFactory: (() => Worker) | null = null;
let activeLayoutWorker: Worker | null = null;
let layoutGeneration = 0;

/** Hosts opt into their bundler's worker entrypoint; other consumers remain synchronous. */
export function configureLayoutWorker(factory: (() => Worker) | null): void {
  cancelLayout();
  layoutWorkerFactory = factory;
}

function cancelLayout(): void {
  layoutGeneration += 1;
  activeLayoutWorker?.terminate();
  activeLayoutWorker = null;
}

function computeLayout(
  doc: MindMapDocument, collapsedIds: Set<string>, focusNodeId: string | null, edgeMode: EdgeMode,
): ReturnType<typeof computeVisibleLayout> {
  cancelLayout();
  if (!layoutWorkerFactory) return computeVisibleLayout(doc, collapsedIds, focusNodeId, edgeMode);
  if (canReuseVisibleLayout(doc, collapsedIds, focusNodeId)) {
    // Cheap without dagre: no worker, and the change shows at once instead of after the old geometry.
    if (useMindMapStore.getState().layoutPending || useMindMapStore.getState().layoutFailed) useMindMapStore.setState({ layoutPending: false, layoutFailed: false });
    return computeVisibleLayout(doc, collapsedIds, focusNodeId, edgeMode);
  }
  const generation = layoutGeneration;
  const previous = useMindMapStore.getState();
  // Do not carry another document's geometry into a new workspace.
  const retained = previous.document?.filePath === doc.filePath
    ? { nodes: previous.nodes, edges: previous.edges } : { nodes: [], edges: [] };
  useMindMapStore.setState({ layoutPending: true, layoutFailed: false });
  const fail = (error: unknown) => {
    if (generation !== layoutGeneration) return;
    console.error("Background layout failed", error);
    if (typeof window !== "undefined") window.dispatchEvent(new window.CustomEvent("bloommd:layout-error", { detail: typeof error === "object" && error !== null && "message" in error ? String(error.message) : String(error) }));
    cancelLayout();
    useMindMapStore.setState({ layoutPending: false, layoutFailed: true });
  };
  try {
    const worker = layoutWorkerFactory();
    activeLayoutWorker = worker;
    worker.onmessage = (event: MessageEvent<ReturnType<typeof computeVisibleLayout>>) => {
      if (generation !== layoutGeneration) return;
      worker.terminate();
      activeLayoutWorker = null;
      rememberVisibleLayout(doc, collapsedIds, focusNodeId, event.data.nodes);
      useMindMapStore.setState({ ...event.data, layoutPending: false, layoutFailed: false });
      if (typeof window !== "undefined") window.dispatchEvent(new window.CustomEvent("bloommd:layout-ready", { detail: { nodeCount: event.data.nodes.length } }));
    };
    worker.onerror = fail;
    worker.onmessageerror = fail;
    worker.postMessage({ doc, collapsedIds, focusNodeId, edgeMode });
  } catch (error) {
    fail(error);
  }
  return retained;
}

function fallbackForRemovedSelection(
  previousDoc: MindMapDocument | null,
  currentDoc: MindMapDocument,
  selectedNodeId: string | null,
): string | null {
  if (!selectedNodeId || currentDoc.nodes.has(selectedNodeId)) return null;

  const previousNode = previousDoc?.nodes.get(selectedNodeId);
  const parentId = previousNode?.parentId;
  if (parentId && currentDoc.nodes.has(parentId)) return parentId;
  return currentDoc.rootId;
}

function newlyPresentNodeId(previousDoc: MindMapDocument | null, currentDoc: MindMapDocument): string | null {
  for (const node of currentDoc.nodes.values()) {
    if (!previousDoc?.nodes.has(node.id)) return node.id;
  }
  return null;
}

function buildSyncWebSocketUrl(syncUrl: string, filename: string): string {
  let base = syncUrl.endsWith("/") ? syncUrl.slice(0, -1) : syncUrl;
  let token: string | undefined;

  try {
    const parsed = new URL(syncUrl);
    token ??= parsed.searchParams.get("token") ?? undefined;
    parsed.search = "";
    base = parsed.toString().replace(/\/$/, "");
  } catch {
    // Keep the original string for relative or non-standard URLs.
  }

  const url = `${base}/ws/${encodeURIComponent(filename)}`;
  if (!token) return url;
  return `${url}?token=${encodeURIComponent(token)}`;
}

/** Bumped by every connect and disconnect; a connect that waits for the local queue checks it. */
let connectEpoch = 0;
// Counts the times the room was left: a ticket that arrives afterwards must not join again.
let leaveCount = 0;
let pendingRoomState: RoomStateRequest | null = null;
/** The session left by `disconnectSync`; the next one on the same document takes over its unsent edits. */
let leftSession: { doc: Y.Doc; provider: SyncProvider } | null = null;

/** Gives up a running read of the room state; its connection is closed. */
function cancelRoomState(): RoomStateRequest | null {
  const pending = pendingRoomState;
  pendingRoomState = null;
  pending?.cancel();
  return pending;
}

function contentHash(doc: MindMapDocument): string {
  return hashSharedDocumentMarkdown(serializeForTransport(doc));
}

/** The room's content under the path of the local file: its metadata would name another file and end the check for foreign changes (#1285). */
function asLocalFile(room: MindMapDocument, current: MindMapDocument): MindMapDocument {
  const { storage: _fromYDoc, ...rest } = room;
  return { ...rest, filePath: current.filePath };
}

/** The right comes from the ticket or the loaded note, never from the metadata of the Y.Doc. */
function keepPermission(next: MindMapDocument, current: MindMapDocument | null, localFile: boolean): MindMapDocument {
  if (localFile && current) return asLocalFile(next, current);
  const permission = current?.storage?.permission;
  if (!next.storage || next.storage.permission === permission) return next;
  const { permission: _fromYDoc, ...storage } = next.storage;
  return { ...next, storage: { ...storage, ...(permission ? { permission } : {}) } };
}
/**
 * Which file is open is decided on this screen. A room can still carry the name the note had before a
 * rename; taking it over would connect the old name again ("Workspace file not found", #1211).
 */
function keepOpenFile(next: MindMapDocument, current: MindMapDocument | null): MindMapDocument {
  return current && next.filePath !== current.filePath ? { ...next, filePath: current.filePath } : next;
}
let offlineStorage: OfflineStorage | null | undefined;
export function getOfflineStorage(): OfflineStorage | null {
  if (offlineStorage === undefined) offlineStorage = createIndexedDbOfflineStorage();
  return offlineStorage;
}

/** Test seam: replaces the browser's IndexedDB queue (undefined restores the default lookup). */
export function setOfflineStorageForTests(storage: OfflineStorage | null | undefined): void {
  offlineStorage = storage;
}

/**
 * The cloud note as it was loaded, until a sync session takes it. Edits made while no session could
 * be set up (no network, no ticket) are compared with this state, so the server merges them like
 * offline edits instead of taking them as already agreed (#1248).
 */
let loadedState: { doc: Y.Doc; state: Uint8Array } | null = null;
/**
 * The same for a file note: its state when it was loaded or its room was left, with the revision of
 * that moment. Taken before any session, so input typed while one is prepared counts as typed
 * (#1370). Saving the file does not move it: the server has not seen that yet.
 */
let fileNoteState: { doc: Y.Doc; state: Uint8Array; revision: number } | null = null;
/**
 * A file note whose typed input could not be merged with the queue: its session keeps no local queue,
 * so only this remembers that the input has reached no server yet, with the state the server last
 * agreed to (#1343).
 */
let heldApart: { doc: Y.Doc; base: Uint8Array } | null = null;
/** The open cloud note as it was before its first unsaved edit without a connection (#1373). */
let cleanState: { doc: Y.Doc; state: Uint8Array; revision: number } | null = null;
let pendingDiscard: { doc: Y.Doc; provider: SyncProvider; kept: Uint8Array; release: boolean } | null = null;
const CLOSED_TAB_FIRST_MS = 500;
const CLOSED_TAB_EVERY_MS = 5_000;

const CLOSED_TAB_REFUSED = "Ungesendete Änderungen eines geschlossenen Tabs konnten nicht eingearbeitet werden. Sie bleiben auf diesem Gerät gespeichert; beim erneuten Öffnen der Notiz werden sie angezeigt.";

const CLOSED_TAB_READ_ONLY = "Ungesendete Änderungen eines geschlossenen Tabs wurden nicht übertragen, weil für diese Notiz derzeit kein Schreibrecht besteht. Sie bleiben auf diesem Gerät gespeichert.";

/** While `isCurrent`, sends what closed tabs of this note left queued, one by one (#1580). */
function watchClosedTabs(input: Omit<Parameters<typeof deliverClosedTabs>[0], "skip" | "isStale"> & { isSynced: () => boolean; isCurrent: () => boolean }): void {
  const { isSynced, isCurrent, ...delivery } = input;
  const skip = new Set<string>();
  const round = async () => {
    if (!isCurrent()) return;
    // Only behind this session's own queue, and only while the server answers.
    if (isSynced()) {
      await deliverClosedTabs({ ...delivery, skip, isStale: () => !isCurrent() }).catch((error: unknown) => {
        console.warn("[BloomMD] Queued edits of closed tabs could not be delivered:", { error: error instanceof Error ? error.name : "unknown" });
      });
    }
    setTimeout(() => void round(), CLOSED_TAB_EVERY_MS);
  };
  setTimeout(() => void round(), CLOSED_TAB_FIRST_MS);
}

/** A session put its queue on hold by itself (#1564): the page warns about input that is stored nowhere. */
function warnUnstored(yDoc: unknown, savedRevision: number): void {
  if (useKeepCopyStore.getState().kept?.yDoc !== yDoc) useKeepCopyStore.setState({ kept: { yDoc, copiedRevision: savedRevision } });
}
function revisionOfState(state: Uint8Array): string {
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, state);
    return contentRevision(serializeToMarkdown(yDocToDocument(doc)));
  } catch {
    return ""; // Unreadable: the next save asks instead of overwriting.
  } finally {
    doc.destroy();
  }
}

/** Two notes can carry the same file path (another cloud document or workspace, a local file): only all three name one. */
function isSameNote(a: MindMapDocument | null, b: MindMapDocument | null): boolean {
  return a?.filePath === b?.filePath && a?.storage?.workspaceId === b?.storage?.workspaceId && a?.storage?.documentId === b?.storage?.documentId;
}

/** Called before the status leaves "connected": until then the sync server wrote what this session shows. */
function keepSharedRevision(): void {
  const { syncStatus, document: doc, fileBase } = useMindMapStore.getState();
  if (syncStatus !== "connected" || !doc || doc.storage || fileBase?.path !== doc.filePath) return;
  useMindMapStore.setState({ fileBase: { ...fileBase, shared: contentRevision(serializeToMarkdown(doc)) } });
}

/** Old node id → new node id, for nodes at the same place with the same title. */
function matchNodeIds(from: MindMapDocument, to: MindMapDocument): Map<string, string> {
  const ids = new Map<string, string>();
  const walk = (a: string, b: string) => {
    const left = from.nodes.get(a);
    const right = to.nodes.get(b);
    if (!left || !right || left.title !== right.title) return;
    ids.set(a, b);
    left.children.forEach((child, index) => right.children[index] && walk(child, right.children[index]));
  };
  walk(from.rootId, to.rootId);
  return ids;
}

/** The versions of a file the client may write over; undefined for cloud notes (they carry a version). */
export function fileBaseRevisions(doc: MindMapDocument): string[] | undefined {
  if (doc.storage) return undefined;
  if (doc.fileRevision) return [doc.fileRevision];
  const { fileBase: base, syncStatus, clientWritesFile } = useMindMapStore.getState();
  // A connected room is authoritative and writes the file itself: there is nothing to compare.
  if (base?.path !== doc.filePath || (syncStatus === "connected" && !clientWritesFile)) return undefined;
  return base.shared ? [base.saved, base.shared] : [base.saved];
}

function emitSyncE2EEvent(name: string, detail: Record<string, unknown>) {
  if (typeof window === "undefined") return;
  try {
    // Use the window's own CustomEvent: a DOM shim (tests) rejects events of another realm.
    const EventCtor = (window as unknown as { CustomEvent?: typeof CustomEvent }).CustomEvent ?? CustomEvent;
    window.dispatchEvent(new EventCtor(`bloommd:sync:${name}`, { detail }));
  } catch {
    // The event is only an observation point for tests; it must never break syncing.
  }
}

/**
 * Structural edits can be refused by the core operations (heading depth, circular moves). The
 * refusal must reach the user instead of looking like an unresponsive canvas.
 */
function reportBlockedEdit(set: (partial: Partial<MindMapState>) => void, error: unknown): null {
  const message = error instanceof Error ? error.message : "This change is not possible.";
  console.warn("[bloommd] structural edit blocked:", message);
  set({ statusMessage: message });
  return null;
}

/** Local edits advance the revision; updates that arrive from the sync server do not. */
function localEditUpdate(revision: number, origin: unknown): { editRevision: number } | Record<string, never> {
  return origin === SYNC_ORIGIN ? {} : { editRevision: revision + 1 };
}

let requestAutoEditToken = 0;
let titleWatch: ReturnType<typeof watchReplacedTitles> | null = null;

/** Raises the replaced-title notice for this document and drops it once that title changes again. */
function watchTitleNotice(yDoc: Y.Doc): void {
  titleWatch = watchReplacedTitles(yDoc, (replacedTitle) => useMindMapStore.setState({ replacedTitle }));
  yDoc.on("afterTransaction", () => {
    const { replacedTitle: replaced, yDoc: current } = useMindMapStore.getState();
    const title = replaced && yDoc.getMap<Y.Map<unknown>>("nodes").get(replaced.nodeId)?.get("title");
    if (replaced && current === yDoc && title !== replaced.newTitle) useMindMapStore.setState({ replacedTitle: null });
  });
}

function scheduleAfterRender(callback: () => void): void {
  if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
    window.requestAnimationFrame(() => window.requestAnimationFrame(callback));
    return;
  }
  setTimeout(() => setTimeout(callback, 0), 0);
}

function isAutoEditTargetVisible(id: string): boolean {
  if (typeof document === "undefined") return true;
  const canvas = document.querySelector<HTMLElement>("#mindmap-canvas .react-flow") ?? document.getElementById("mindmap-canvas");
  if (!canvas || !canvas.clientWidth || !canvas.clientHeight) return true;
  const node = document.querySelector<HTMLElement>(`[data-node-id="${id}"]`);
  if (!node) return false;
  const bounds = node.getBoundingClientRect();
  const viewport = canvas.getBoundingClientRect();
  return bounds.left >= viewport.left && bounds.top >= viewport.top &&
    bounds.right <= viewport.right && bounds.bottom <= viewport.bottom;
}

export const useMindMapStore = create<MindMapState>((set, get) => ({
  layoutPending: false,
  layoutFailed: false,
  document: null,
  readOnly: false,
  nodes: [],
  edges: [],
  selectedNodeId: null,
  selectedNodeIds: [],
  autoEditNodeId: null,
  lastCreatedNodeId: null,
  lastCreatedParentId: null,
  lastCreatedInitialTitle: null,
  replacedTitle: null,
  editorVisible: false,
  collapsedIds: new Set(),
  yDoc: null,
  undoManager: null,
  syncProvider: null,
  syncStatus: "disconnected" as SyncStatus,
  offlinePending: false,
  unsentLargeChange: false,
  syncFailure: null,
  remoteUsers: [],
  edgeMode: "hierarchy",
  canvasMode: "map",
  readingReturn: null,
  mapViewport: null,
  restoreViewport: null,
  exportRenderAll: false,
  focusNodeId: null,
  copiedBranches: [],
  statusMessage: null,
  editRevision: 0,
  savedRevision: 0,

  setStatusMessage: (statusMessage) => set({ statusMessage }),
  clearStatusMessageIf: (message) => set((state) => (state.statusMessage === message ? { statusMessage: null } : {})),
  markSaved: (revision) => {
    // Saved without a session (Save button): the server holds this state now, later edits compare with it.
    const { yDoc, editRevision } = get();
    if (yDoc && loadedState?.doc === yDoc && revision >= editRevision) loadedState = { ...loadedState, state: Y.encodeStateAsUpdate(yDoc) };
    set((state) => (revision > state.savedRevision ? { savedRevision: Math.min(revision, state.editRevision) } : {}));
  },

  resolveConflict: (copyId, resolution) => {
    const { yDoc } = get();
    if (yDoc) yResolveConflict(yDoc, copyId, resolution);
  },

  fileBase: null,
  clientWritesFile: false,
  screenFromRoom: false,

  setFileRevision: (path, saved) => {
    set({ fileBase: { path, saved } });
    const { document: open, syncProvider } = get();
    if (open?.filePath === path) syncProvider?.noteStored(saved);
  },

  discardUnsaved: () => {
    const { yDoc, syncProvider, savedRevision } = get();
    const provider = syncProvider ?? (leftSession && leftSession.doc === yDoc ? leftSession.provider : null);
    // Without the state of the last save the queue stays as it is: rather too much than too little.
    if (!yDoc || !provider || cleanState?.doc !== yDoc || cleanState.revision !== savedRevision) return;
    const first = provider.holdQueue();
    // A queue held before the discard (#1378) stays on hold when the discard is taken back.
    pendingDiscard = { doc: yDoc, provider, kept: cleanState.state, release: first || (pendingDiscard?.provider === provider && pendingDiscard.release) };
  },

  keepUnsaved: () => {
    if (pendingDiscard?.release) pendingDiscard.provider.releaseQueue();
    pendingDiscard = null;
  },

  sessionToDrop: () => {
    const { syncProvider, yDoc } = get();
    return syncProvider ?? (leftSession && leftSession.doc === yDoc ? leftSession.provider : null);
  },

  discardSync: async (onlyOwn) => {
    leaveCount += 1;
    connectEpoch += 1;
    const { syncProvider, yDoc } = get();
    // A session already left still holds its unsent edits for the next one (#1290): they go too.
    const provider = syncProvider ?? (leftSession && leftSession.doc === yDoc ? leftSession.provider : null);
    leftSession = null;
    loadedState = null;
    set({ syncProvider: null, syncStatus: "disconnected", syncFailure: null, unsentLargeChange: false, remoteUsers: [], offlinePending: false });
    await provider?.discardAndDestroy(onlyOwn);
  },

  replaceStuckSession: (stored) => {
    leaveCount += 1;
    connectEpoch += 1;
    get().syncProvider?.retire();
    leftSession = null;
    loadedState = null;
    set({ syncProvider: null, syncStatus: "disconnected", syncFailure: null, unsentLargeChange: false, remoteUsers: [], offlinePending: false });
    get().setDocument(stored);
  },

  adoptStored: async (stored) => {
    const { document: current, selectedNodeId, selectedNodeIds, focusNodeId, collapsedIds, mapViewport, restoreViewport, statusMessage } = get();
    if (!current) return false;
    await get().discardSync();
    if (get().document?.filePath !== current.filePath) return false;
    get().setDocument(stored);
    const next = get().document!;
    // The stored note was parsed anew: follow both trees to find the nodes of the view again.
    const ids = matchNodeIds(current, next);
    const kept = selectedNodeIds.flatMap((id) => ids.get(id) ?? []);
    const selected = (selectedNodeId && ids.get(selectedNodeId)) || next.rootId;
    const focus = (focusNodeId && ids.get(focusNodeId)) || null;
    const collapsed = new Set([...collapsedIds].flatMap((id) => ids.get(id) ?? []));
    const { nodes, edges } = computeLayout(next, collapsed, focus, get().edgeMode);
    set({ collapsedIds: collapsed, focusNodeId: focus, nodes, edges, selectedNodeId: selected, selectedNodeIds: kept.length ? kept : [selected], mapViewport, restoreViewport, statusMessage });
    return true;
  },

  setDocument: (loaded, yDocOverride) => {
    // The revision is kept beside the document: the Y.Doc does not carry it, and every save moves it.
    const { fileRevision, ...rest } = loaded ?? ({} as Partial<MindMapDocument>);
    const doc = loaded && (rest as MindMapDocument);
    set({ screenFromRoom: false });
    if (fileRevision) set({ fileBase: { path: doc!.filePath, saved: fileRevision } });
    else if (get().fileBase?.path !== doc?.filePath) set({ fileBase: null });
    cancelRoomState();
    cancelPendingNodeFocus();
    requestAutoEditToken += 1;
    dropPendingNodeInput();
    set({ autoEditNodeId: null });
    cancelLayout();
    // A status message belongs to the document it was raised for; never carry it across navigation.
    set({ layoutPending: false, layoutFailed: false, statusMessage: null, editRevision: 0, savedRevision: 0, offlinePending: false, mapViewport: null, restoreViewport: null });
    if (pendingDiscard && pendingDiscard.doc === get().yDoc && !isSameNote(doc, get().document)) {
      void pendingDiscard.provider.discardQueuedAfter(pendingDiscard.kept).catch((error: unknown) => {
        console.warn("[BloomMD] Discarded edits could not be removed from the offline queue:", { error: error instanceof Error ? error.name : "unknown" });
      });
      pendingDiscard = null;
    }
    // Cleanup previous sync provider FIRST (before destroying Y.Doc)
    const prevProvider = get().syncProvider;
    if (prevProvider) prevProvider.destroy();

    // Cleanup previous Y.Doc
    const prev = get().yDoc;
    if (prev) prev.destroy();

    // Handle null/reset case
    if (!doc) {
      set({ replacedTitle: null, yDoc: null, undoManager: null, syncProvider: null, syncStatus: "disconnected", syncFailure: null, unsentLargeChange: false, remoteUsers: [], document: null, readOnly: false, nodes: [], edges: [], selectedNodeId: null, selectedNodeIds: [], lastCreatedNodeId: null, lastCreatedParentId: null, lastCreatedInitialTitle: null });
      return;
    }

    // Create Y.Doc from MindMapDocument
    const yDoc = yDocOverride ?? documentToYDoc(doc);

    // UndoManager tracks structural changes AND content edits
    const undoManager = new Y.UndoManager(
      [yDoc.getMap("nodes"), yDoc.getMap("nodeContents")],
      { captureTimeout: 500 },
    );
    watchTitleNotice(yDoc);

    // Observe structural changes → recompute layout + fix stale selection
    const yNodes = yDoc.getMap("nodes");
    let observedDocument: MindMapDocument | null = doc;
    yNodes.observeDeep((_events, transaction) => {
      const open = get().document;
      const currentDoc = keepOpenFile(keepPermission(yDocToDocument(yDoc), open, get().clientWritesFile), open);
      const { collapsedIds, focusNodeId, edgeMode } = get();
      const { nodes, edges } = computeLayout(currentDoc, collapsedIds, focusNodeId, edgeMode);

      const sel = get().selectedNodeId;
      const fallbackId = fallbackForRemovedSelection(observedDocument, currentDoc, sel);
      const selectionUpdate = fallbackId
        ? { selectedNodeId: fallbackId, selectedNodeIds: [fallbackId] }
        : {};

      set({ document: currentDoc, nodes, edges, ...selectionUpdate, ...localEditUpdate(get().editRevision, transaction.origin) });
      observedDocument = currentDoc;
      if (fallbackId) requestNodeFocus(fallbackId);
    });

    // Observe content changes (remote edits) → update document for editor re-render
    const yNodeContents = yDoc.getMap<Y.Text>("nodeContents");
    yNodeContents.observeDeep((_events, transaction) => {
      const currentDoc = get().document;
      if (!currentDoc) return;

      let changed = false;
      const updatedNodes = new Map(currentDoc.nodes);

      for (const [id, node] of updatedNodes) {
        const yText = yNodeContents.get(id)?.toString() ?? "";
        if (yText !== node.content) {
          updatedNodes.set(id, { ...node, content: yText });
          changed = true;
        }
      }

      if (changed) {
        const updatedDoc = { ...currentDoc, nodes: updatedNodes };
        const { collapsedIds, focusNodeId, edgeMode } = get();
        const { nodes, edges } = computeLayout(updatedDoc, collapsedIds, focusNodeId, edgeMode);
        set({ document: updatedDoc, nodes, edges, ...localEditUpdate(get().editRevision, transaction.origin) });
      }
    });

    yDoc.on("beforeTransaction", () => {
      const state = get();
      if (state.yDoc !== yDoc || state.syncStatus === "connected" || state.editRevision > state.savedRevision || state.document?.storage?.mode !== "database") return;
      cleanState = { doc: yDoc, state: Y.encodeStateAsUpdate(yDoc), revision: state.editRevision };
    });

    // What sits outside the nodes must follow the room too: a later save writes this document (#1285).
    yDoc.getMap("meta").observe((event, transaction) => {
      const currentDoc = get().document;
      if (!currentDoc || !["preamble", "frontmatter", "references"].some((key) => event.keysChanged.has(key))) return;
      const { preamble, frontmatter, references } = yDocToDocument(yDoc);
      set({ document: { ...currentDoc, preamble, frontmatter, references }, ...localEditUpdate(get().editRevision, transaction.origin) });
    });

    // Initial layout + select root node. Workspace documents should show cross-links immediately.
    const collapsedIds = initialWorkspaceCollapse(doc, get().document, get().collapsedIds);
    const edgeMode = doc.derived?.kind === "workspace" ? "all" : get().edgeMode;
    const { nodes, edges } = computeLayout(doc, collapsedIds, null, edgeMode);
    loadedState = !yDocOverride && doc.storage?.mode === "database" ? { doc: yDoc, state: Y.encodeStateAsUpdate(yDoc) } : null;
    fileNoteState = !yDocOverride && doc.storage?.mode !== "database" ? { doc: yDoc, state: Y.encodeStateAsUpdate(yDoc), revision: get().editRevision } : null;
    set({ replacedTitle: null, collapsedIds, yDoc, undoManager, syncProvider: null, syncStatus: "disconnected", syncFailure: null, unsentLargeChange: false, remoteUsers: [], document: doc, readOnly: isWorkspaceMindMap(doc) || doc.storage?.permission === "read", nodes, edges, selectedNodeId: doc.rootId, selectedNodeIds: [doc.rootId], lastCreatedNodeId: null, lastCreatedParentId: null, lastCreatedInitialTitle: null, focusNodeId: null, edgeMode });
  },

  setStorageMetadata: (storage) => {
    const { document: doc, yDoc } = get();
    if (!doc) return;
    if (yDoc) {
      yDoc.getMap("meta").set("storage", storage ? structuredClone(storage) : null);
    }
    set({ document: { ...doc, storage }, readOnly: isWorkspaceMindMap(doc) || storage?.permission === "read" });
  },

  setDocumentFilePath: (filePath) => {
    const { document: doc, yDoc } = get();
    if (!doc) return;
    if (yDoc) yDoc.getMap("meta").set("filePath", filePath);
    const base = get().fileBase;
    set({ document: { ...doc, filePath }, ...(base?.path === doc.filePath ? { fileBase: { ...base, path: filePath } } : {}) });
  },

  loadFromSync: (filePath, syncUrl, awarenessIdentity) => {
    cancelRoomState();
    cancelPendingNodeFocus();
    cancelLayout();
    set({ layoutPending: false, layoutFailed: false });
    // Cleanup previous state
    const prevProvider = get().syncProvider;
    if (prevProvider) prevProvider.destroy();
    const prev = get().yDoc;
    if (prev) prev.destroy();

    // Create empty Y.Doc — sync server will populate it via SyncStep1
    const yDoc = new Y.Doc();

    const undoManager = new Y.UndoManager(
      [yDoc.getMap("nodes"), yDoc.getMap("nodeContents")],
      { captureTimeout: 500 },
    );

    watchTitleNotice(yDoc);

    // Observe structural changes → recompute layout when sync data arrives
    const yNodes = yDoc.getMap("nodes");
    let observedDocument: MindMapDocument | null = null;
    yNodes.observeDeep(() => {
      const currentDoc = yDocToDocument(yDoc);
      // Skip if doc has no nodes yet (still waiting for sync)
      if (currentDoc.nodes.size === 0) return;
      const { collapsedIds, focusNodeId, edgeMode } = get();
      const { nodes, edges } = computeLayout(currentDoc, collapsedIds, focusNodeId, edgeMode);
      const sel = get().selectedNodeId;
      const fallbackId = fallbackForRemovedSelection(observedDocument, currentDoc, sel);
      const selectionUpdate = fallbackId
        ? { selectedNodeId: fallbackId, selectedNodeIds: [fallbackId] }
        : {};
      set({ document: currentDoc, nodes, edges, ...selectionUpdate });
      observedDocument = currentDoc;
      if (fallbackId) requestNodeFocus(fallbackId);
    });

    // Observe content changes
    const yNodeContents = yDoc.getMap<Y.Text>("nodeContents");
    yNodeContents.observeDeep(() => {
      const currentDoc = get().document;
      if (!currentDoc) return;
      let changed = false;
      const updatedNodes = new Map(currentDoc.nodes);
      for (const [id, node] of updatedNodes) {
        const yText = yNodeContents.get(id)?.toString() ?? "";
        if (yText !== node.content) {
          updatedNodes.set(id, { ...node, content: yText });
          changed = true;
        }
      }
      if (changed) {
        const updatedDoc = { ...currentDoc, nodes: updatedNodes };
        const { collapsedIds, focusNodeId, edgeMode } = get();
        const { nodes, edges } = computeLayout(updatedDoc, collapsedIds, focusNodeId, edgeMode);
        set({ document: updatedDoc, nodes, edges });
      }
    });

    // Set initial empty state
    set({
      yDoc, undoManager, replacedTitle: null,
      syncProvider: null, syncStatus: "disconnected", syncFailure: null, unsentLargeChange: false, remoteUsers: [],
      document: null, readOnly: false, nodes: [], edges: [],
      selectedNodeId: null,
      selectedNodeIds: [],
      lastCreatedNodeId: null,
      lastCreatedParentId: null,
      lastCreatedInitialTitle: null,
    });

    // Connect sync immediately — server will populate the Y.Doc
    const filename = filePath.split("/").pop() ?? "";
    if (!filename) return;

    const url = buildSyncWebSocketUrl(syncUrl, filename);
    const provider = new SyncProvider({
      url,
      doc: yDoc,
      awarenessIdentity,
      onUnsentLargeChange: (unsent) => set({ unsentLargeChange: unsent }),
      onStatusChange: (status) => {
        set({ syncStatus: status, ...(status !== "failed" ? { syncFailure: null } : {}) });
        // Keep the last known collaborators during an automatic reconnect. Explicit provider
        // destruction and access revocation clear presence below.
      },
      onAccessRevoked: () => {
        set({
          readOnly: true,
          syncStatus: "disconnected",
          remoteUsers: [],
          statusMessage: "Der Zugriff auf diesen Workspace wurde entzogen.",
        });
      },
      onFailure: (failure) => set({ syncFailure: failure, remoteUsers: [] }),
      // The last write of a note already left must not replace what is reported for the open one (#1564).
      onForeignQueued: () => {
        if (get().yDoc === yDoc) warnUnstored(yDoc, get().savedRevision);
      },
      onAwarenessChange: (states) => {
        const localClientID = yDoc.clientID;
        const users: RemoteUser[] = [];
        for (const [clientID, state] of states) {
          if (clientID === localClientID || !state) continue;
          users.push({
            clientID,
            name: state.name ?? `User ${clientID % 1000}`,
            email: state.email,
            color: state.color ?? "#999",
            selectedNodeId: state.selectedNodeId ?? null,
          });
        }
        set({ remoteUsers: users });
      },
    });

    set({ syncProvider: provider, syncStatus: "connecting" });
    provider.connect();
  },

  connectSync: (syncUrl, awarenessIdentity) => {
    const doc = get().document;
    if (!doc) return;
    const filename = doc.filePath.split("/").pop() ?? "";
    if (!filename) return;
    const websocketUrl = buildSyncWebSocketUrl(syncUrl, filename);
    emitSyncE2EEvent("connect", {});
    get().connectSyncUrl(websocketUrl, undefined, awarenessIdentity);
  },

  connectSyncUrl: (websocketUrl, refreshUrl, awarenessIdentity, roomState) => {
    const { yDoc, syncProvider: existing, document: doc } = get();
    if (!yDoc || !doc) return;

    // Closing the earlier session also queues its latest state, before the queue is read below. Destroying
    // it here also keeps it from storing later updates: only the new session may.
    const previous = existing ?? (leftSession?.doc === yDoc ? leftSession.provider : null);
    // A session left for another copy of the note may still have an edit to queue: before the read below.
    leftSession?.provider.flushQueue();
    leftSession = null;
    previous?.disconnect();
    // A session of another document is not carried over: `existing` is always the open document's.
    const unsent = previous?.unsent() ?? null;
    previous?.destroy();
    // Delivered meanwhile: the note is no longer apart from its queue. Without an earlier session (left
    // again before the queue was read) nothing changes.
    if (previous && heldApart?.doc === yDoc) heldApart = unsent ? { doc: yDoc, base: unsent.base } : null;
    const localFile = roomState?.localFile === true;
    set({ unsentLargeChange: false, clientWritesFile: localFile });
    cancelRoomState();
    const epoch = ++connectEpoch;
    // A ticket for reading holds for every way into the session. Only the store changes: the right
    // to write never comes from here, nor from the Y.Doc.
    if (roomState?.permission === "read" && doc.storage) {
      set({ document: { ...doc, storage: { ...doc.storage, permission: "read" } }, readOnly: true });
    }
    const launch = (yDoc: Y.Doc, offline?: OfflineQueueOptions, base?: Uint8Array, lineageId?: string, baseIsGuess?: boolean) => {
    loadedState = null;
    fileNoteState = null;
    const provider = new SyncProvider({
      url: websocketUrl,
      doc: yDoc,
      awarenessIdentity,
      refreshUrl,
      offline,
      base,
      lineageId,
      baseIsGuess,
      onUnsentLargeChange: (unsent) => set({ unsentLargeChange: unsent }),
      onStatusChange: (status) => {
        emitSyncE2EEvent("status", { status });
        if (status !== "connected") keepSharedRevision();
        set({ syncStatus: status, ...(status !== "failed" ? { syncFailure: null } : {}) });
        // Keep the last known collaborators during an automatic reconnect. Explicit provider
        // destruction and access revocation clear presence below.
      },
      onAccessRevoked: () => {
        emitSyncE2EEvent("access-revoked", {});
        set({
          readOnly: true,
          syncStatus: "disconnected",
          remoteUsers: [],
          statusMessage: "Der Zugriff auf diesen Workspace wurde entzogen.",
        });
      },
      onFailure: (failure) => {
        emitSyncE2EEvent("failure", { ...failure });
        set({ syncFailure: failure, remoteUsers: [] });
      },
      // The last write of a note already left must not replace what is reported for the open one (#1564).
      onForeignQueued: () => {
        if (get().yDoc === yDoc) warnUnstored(yDoc, get().savedRevision);
      },
      onAwarenessChange: (states) => {
        const localClientID = yDoc.clientID;
        const users: RemoteUser[] = [];
        for (const [clientID, state] of states) {
          if (clientID === localClientID || !state) continue;
          users.push({
            clientID,
            name: state.name ?? `User ${clientID % 1000}`,
            email: state.email,
            color: state.color ?? "#999",
            selectedNodeId: state.selectedNodeId ?? null,
          });
        }
        set({ remoteUsers: users });
      },
    });

    // Without the right to write the server answers but keeps nothing: the queued edits must not count
    // as delivered. They are written down once and then left as they are.
    if ((offline?.base || base) && (roomState?.permission === "read" || get().document?.storage?.permission === "read")) {
      provider.releaseQueue(); // writes the queue now
      provider.holdQueue();
    }

    // A session set up while a discard is under way writes nothing either.
    if (pendingDiscard?.doc === yDoc) {
      provider.holdQueue();
      pendingDiscard = { ...pendingDiscard, provider };
    }
    set({ syncProvider: provider, syncStatus: "connecting" });
    provider.connect();

    const locks = globalThis.navigator?.locks;
    if (offline?.lockKey && locks) {
      watchClosedTabs({
        storage: offline.storage,
        noteKey: offline.lockKey,
        ownKey: offline.key,
        locks,
        device: offline.device,
        connection: async () => ({ url: refreshUrl ? await refreshUrl() : websocketUrl, refreshUrl }),
        // As for a restored queue: which file is open stays as it is (#798).
        prepare: () => {
          const open = get().document;
          return (closed) => {
            const meta = closed.getMap("meta");
            if (!open) return;
            if (JSON.stringify(meta.get("storage") ?? null) !== JSON.stringify(open.storage ?? null)) {
              meta.set("storage", open.storage ? structuredClone(open.storage) : null);
            }
            if (meta.get("filePath") !== open.filePath) meta.set("filePath", open.filePath);
          };
        },
        onRefused: () => set({ statusMessage: CLOSED_TAB_REFUSED }),
        onReadOnly: () => set({ statusMessage: CLOSED_TAB_READ_ONLY }),
        isSynced: () => provider.isSynced(),
        isCurrent: () => get().syncProvider === provider && get().yDoc === yDoc,
      });
    }

    // Broadcast current selection if any
    const sel = get().selectedNodeId;
    if (sel) {
      provider.setLocalAwarenessField("selectedNodeId", sel);
    }
    };

    // Only for a note without any input so far: neither a document that holds edits nor an open
    // editor may be replaced. A shared local note starts from the room as well (#1285): merging a
    // document seeded from the file could replace the room's values. The file itself is not touched.
    const { editRevision, autoEditNodeId, undoManager } = get();
    const input = roomState && (localFile || doc.storage?.mode === "database") && !editRevision && !autoEditNodeId
      && !undoManager?.undoStack.length && !isTypingFocused()
      ? watchForInput(yDoc)
      : null;
    // Taken before anything is awaited: an edit made while waiting must not count as agreed.
    const startState = input && yDoc.getMap("nodes").size > 0 ? Y.encodeStateAsUpdate(yDoc) : undefined;
    const isStale = () => epoch !== connectEpoch || get().yDoc !== yDoc;
    // A file note keeps no loaded state of its own: what is typed while it is joined is compared with
    // the note as it was when joining (#1304).
    const joinedAs = doc.storage?.mode === "database" ? null
      : fileNoteState?.doc === yDoc ? fileNoteState
      : { state: Y.encodeStateAsUpdate(yDoc), revision: editRevision };
    // The state the note was loaded with, if something was typed since: what is compared with that
    // state has not reached any server. Asked late, as typing goes on while the queue is read.
    const typedSince = () => {
      // Input the session held apart could not deliver is older than this join, and still typed (#1343).
      if (heldApart?.doc === yDoc) return heldApart.base;
      if (joinedAs) return get().editRevision > joinedAs.revision ? joinedAs.state : undefined;
      return get().editRevision && loadedState?.doc === yDoc ? loadedState.state : undefined;
    };

    /** Replaces the freshly loaded document by the state of the room and keeps the view. */
    const adoptRoomState = (roomDoc: Y.Doc): boolean => {
      const current = get().document;
      if (!current) return false;
      const room = yDocToDocument(roomDoc);
      if ((!localFile && room.filePath !== current.filePath) || !room.nodes.has(room.rootId)) return false;
      const { selectedNodeId, selectedNodeIds, focusNodeId, collapsedIds, mapViewport, restoreViewport, statusMessage } = get();
      const readOnly = roomState?.permission === "read" || current.storage?.permission === "read";
      set({ syncProvider: null });
      get().setDocument(current.storage ? { ...room, storage: { ...current.storage, ...(readOnly ? { permission: "read" as const } : {}) } } : asLocalFile(room, current), roomDoc);
      const next = get().document!;
      const kept = selectedNodeIds.filter((id) => next.nodes.has(id));
      const selected = selectedNodeId && next.nodes.has(selectedNodeId) ? selectedNodeId : next.rootId;
      const focus = focusNodeId && next.nodes.has(focusNodeId) ? focusNodeId : null;
      const { nodes, edges } = computeLayout(next, collapsedIds, focus, get().edgeMode);
      set({ collapsedIds, focusNodeId: focus, nodes, edges, selectedNodeId: selected, selectedNodeIds: kept.length ? kept : [selected], mapViewport, restoreViewport, statusMessage });
      if (selected !== next.rootId) requestNodeFocus(selected);
      return true;
    };

    const start = async (offline?: OfflineQueueOptions) => {
      // Edits the earlier session could not deliver: without its base they would count as agreed and
      // the server would put them back (#1290). The log goes along only where a queue can keep it.
      if (unsent && get().yDoc === yDoc) {
        input?.stop();
        if (offline) {
          launch(yDoc, { ...offline, base: unsent.base, log: unsent.log, logGone: unsent.logGone }, undefined, unsent.lineageId, unsent.baseIsGuess);
        } else {
          launch(yDoc, undefined, unsent.base, undefined, unsent.baseIsGuess);
        }
        return;
      }
      if (!input) {
        launch(yDoc, offline, typedSince());
        return;
      }
      const request = input.touched() ? null : requestRoomState(websocketUrl);
      pendingRoomState = request;
      // An input ends the waiting at once, so the session starts without further delay.
      input.onInput(() => request?.cancel());
      const roomDoc = (await request?.doc) ?? null;
      input.stop();
      if (pendingRoomState === request) pendingRoomState = null;
      if (isStale()) {
        roomDoc?.destroy();
        return;
      }
      const fromFile = localFile ? contentHash(get().document!) : "";
      if (roomDoc && !input.touched() && adoptRoomState(roomDoc)) {
        if (localFile) set({ screenFromRoom: contentHash(get().document!) !== fromFile });
        // The document is the room's own history now: name it, so the server need not guess.
        launch(roomDoc, offline, undefined, request?.lineageId() ?? undefined);
        return;
      }
      roomDoc?.destroy();
      const base = input.touched() ? startState : undefined;
      if (offline) launch(yDoc, base ? { ...offline, base } : offline);
      else launch(yDoc, undefined, base);
    };

    const storage = getOfflineStorage();
    if (!storage) {
      if (input) set({ syncProvider: null, syncStatus: "connecting" });
      void start();
      return;
    }
    // Offline edits queued by an earlier session replace the freshly loaded document before the
    // connection starts, so the server can merge them (conflict rule A) instead of losing them.
    const filename = doc.filePath.split("/").pop() ?? doc.filePath;
    const noteKey = offlineKey({
      workspaceId: doc.storage?.workspaceId,
      documentId: doc.storage?.documentId ?? doc.frontmatter.id,
      filename,
    });
    set({ syncStatus: "connecting" });
    const shared = async () => ({ key: noteKey, release: undefined, record: await storage.load(noteKey).catch(() => null) });
    // With Web Locks this tab has an entry of its own (#1580).
    const locks = globalThis.navigator?.locks;
    const queued = !locks ? shared() : currentTabId(locks)
      .then((tabId) => openTabQueue({ storage, noteKey, tabId, locks }))
      .then(async ({ key, release }) => ({ key, release, record: await storage.load(key).catch(() => null) }))
      .catch(shared);
    const restore = ({ key, record }: { key: string; record: Awaited<ReturnType<OfflineStorage["load"]>> }): Promise<void> | void => {
      if (isStale()) {
        input?.stop();
        return;
      }
      const offline: OfflineQueueOptions = {
        key,
        ...(key !== noteKey ? { lockKey: noteKey } : {}),
        storage,
        device: resolveDeviceLabel(),
        base: null,
        onQueueChange: (pending) => set({ offlinePending: pending }),
      };
      if (!hasQueuedEdits(record)) return start(offline);
      input?.stop();
      const loaded = typedSince();
      if (loaded) {
        const screen = Y.encodeStateAsUpdate(yDoc);
        if (isContainedIn(record.state, screen)) {
          // The room was left and joined again on this page: the screen already holds the queue, and
          // merging the two would compare the document with itself. The log only fits if it is complete.
          const log = isContainedIn(screen, record.state) ? { log: record.log, logGone: record.logGone } : {};
          launch(yDoc, { ...offline, base: record.base, ...log }, undefined, record.lineageId);
          set({ offlinePending: true });
          return;
        }
        // Both the queue and what was typed here are unsaved: neither may replace the other (#1248).
        const merged = mergeUnsentWithQueue({ screen, loaded, queue: record, device: offline.device, fromFile: Boolean(joinedAs) });
        // The queue may still carry the name the file had before it was renamed outside.
        const openPath = get().document?.filePath ?? doc.filePath;
        if (merged && joinedAs && merged.getMap("meta").get("filePath") !== openPath) merged.getMap("meta").set("filePath", openPath);
        if (merged && adoptRoomState(merged)) {
          // What the server last agreed to: for a file note the base of the queue, never the file.
          const base = joinedAs ? record.base : loaded;
          const lineageId = joinedAs ? record.lineageId : undefined;
          void storage.save(key, { state: Y.encodeStateAsUpdate(merged), base, savedAt: Date.now(), ...(lineageId ? { lineageId } : {}), ...(record.savedRevision && joinedAs ? { savedRevision: record.savedRevision } : {}) }).catch(() => undefined);
          // What was typed into a file note is still to be saved to its file.
          set({ offlinePending: true, ...(joinedAs ? { editRevision: 1 } : {}) });
          if (joinedAs) {
            // As without input: the queued edits were made on an older state of the file (#1251).
            const fileBase = get().fileBase;
            if (fileBase) set({ fileBase: { path: fileBase.path, saved: record.savedRevision ?? (record.base ? revisionOfState(record.base) : "") } });
          }
          launch(merged, { ...offline, base, ...(joinedAs ? { savedRevision: record.savedRevision } : {}) }, undefined, lineageId);
          return;
        }
        // They cannot be brought together: the typed input goes out without the queue, which stays
        // stored as it is and is delivered when the note is opened the next time.
        merged?.destroy();
        if (joinedAs) heldApart = { doc: yDoc, base: loaded };
        launch(yDoc, undefined, loaded);
        return;
      }
      const restored = docFromRecord(record);
      const currentStorage = get().document?.storage ?? null;
      const meta = restored.getMap("meta");
      if (JSON.stringify(meta.get("storage") ?? null) !== JSON.stringify(currentStorage)) {
        meta.set("storage", currentStorage ? structuredClone(currentStorage) : null);
      }
      // A rename keeps the document id, and with it the queue. The queued edits bring content; which
      // file is open stays as it is, or the old name would be connected and written again (#798).
      const openFilePath = get().document?.filePath ?? doc.filePath;
      if (meta.get("filePath") !== openFilePath) meta.set("filePath", openFilePath);
      get().setDocument(yDocToDocument(restored), restored);
      // The queued edits were made on an older state of the file than the one just read (#1251).
      const fileBase = get().fileBase;
      if (fileBase) set({ fileBase: { path: fileBase.path, saved: record.savedRevision ?? (record.base ? revisionOfState(record.base) : "") } });
      set({ offlinePending: true });
      launch(restored, { ...offline, base: record.base, log: record.log, logGone: record.logGone, savedRevision: record.savedRevision }, undefined, record.lineageId);
    };
    // The hold on the entry ends once the session has its own.
    void queued.then((found) => Promise.resolve(restore(found)).finally(() => found.release?.()));
  },

  retrySync: () => {
    get().syncProvider?.retry();
  },

  watchRoomDeparture: () => {
    const seen = leaveCount;
    return () => seen !== leaveCount;
  },

  disconnectSync: async () => {
    leaveCount += 1;
    connectEpoch += 1;
    const { syncProvider, yDoc, document: doc } = get();
    if (syncProvider && yDoc) leftSession = { doc: yDoc, provider: syncProvider };
    // What is not delivered now, and what is typed from here on, reaches no server until the next
    // session. It is compared with the last agreed state; the screen may hold more than that.
    if (syncProvider && yDoc && doc?.storage?.mode === "database") {
      const agreed = syncProvider.agreedBase();
      loadedState = agreed ? { doc: yDoc, state: agreed } : null;
    }
    const left = syncProvider && yDoc && doc?.storage?.mode !== "database"
      ? { doc: yDoc, state: Y.encodeStateAsUpdate(yDoc), revision: get().editRevision }
      : null;
    if (left) fileNoteState = left;
    await cancelRoomState()?.closed;
    keepSharedRevision();
    if (syncProvider) await syncProvider.disconnectAndWait();
    // Without input meanwhile, what arrived from the room while leaving belongs to the state left.
    if (left && fileNoteState === left && get().yDoc === left.doc && get().editRevision === left.revision) {
      fileNoteState = { ...left, state: Y.encodeStateAsUpdate(left.doc) };
    }
    // Another document may have been opened and joined meanwhile: its session stays.
    const joined = get().syncProvider;
    if (joined && joined !== syncProvider) return;
    set({ syncProvider: null, syncStatus: "disconnected", syncFailure: null, unsentLargeChange: false, remoteUsers: [] });
  },

  setSelectedNodeId: (id) => {
    const current = get();
    if (current.selectedNodeId === id && (id === null ? current.selectedNodeIds.length === 0 : current.selectedNodeIds.length === 1 && current.selectedNodeIds[0] === id)) {
      return;
    }
    // A delayed creation/reveal must not override a more recent pointer or keyboard selection.
    cancelPendingNodeFocus();
    requestAutoEditToken += 1;
    dropPendingNodeInput();
    // When deselecting, also close the editor
    const creationUpdate = current.lastCreatedNodeId && current.lastCreatedNodeId !== id
      ? { lastCreatedNodeId: null, lastCreatedParentId: null, lastCreatedInitialTitle: null }
      : {};
    if (id === null) {
      set({ selectedNodeId: null, selectedNodeIds: [], editorVisible: false, autoEditNodeId: null, ...creationUpdate });
    } else {
      set({ selectedNodeId: id, selectedNodeIds: [id], autoEditNodeId: null, ...creationUpdate });
    }
    // Broadcast selection to remote users
    const { syncProvider } = get();
    if (syncProvider) {
      syncProvider.setLocalAwarenessField("selectedNodeId", id);
    }
  },
  setSelectedNodeIds: (ids) => {
    const unique = Array.from(new Set(ids));
    const current = get().selectedNodeIds;
    if (current.length === unique.length && current.every((id, index) => id === unique[index])) return;
    if (get().selectedNodeId !== (unique.at(-1) ?? null)) {
      cancelPendingNodeFocus();
      requestAutoEditToken += 1;
      dropPendingNodeInput();
      set({ autoEditNodeId: null });
    }
    set({ selectedNodeIds: unique, selectedNodeId: unique.at(-1) ?? null });
  },
  setAutoEditNodeId: (id) => {
    // Manual rename requests (R, file import, etc.) supersede a delayed create request.
    requestAutoEditToken += 1;
    set({ autoEditNodeId: id });
  },
  requestAutoEditNode: (id) => {
    const token = ++requestAutoEditToken;
    const owner = get().yDoc;
    const isCurrent = () => token === requestAutoEditToken && get().yDoc === owner
      && get().selectedNodeId === id && Boolean(get().document?.nodes.has(id));
    // Clear a previous one-shot request first. Otherwise a stale request can be consumed by
    // an older node while React Flow is reconciling a delete/create sequence.
    set({ autoEditNodeId: null });
    if (get().readOnly) dropPendingNodeInput();
    else beginPendingNodeInput(id, owner);
    scheduleAfterRender(() => {
      if (!isCurrent()) return;
      requestNodeFocus(id);
      const startedAt = Date.now();
      let retriedReveal = false;
      const editWhenVisible = () => {
        if (!isCurrent()) return;
        const elapsed = Date.now() - startedAt;
        if (isAutoEditTargetVisible(id) || elapsed >= 1500) {
          set({ autoEditNodeId: id });
          return;
        }
        if (elapsed >= 450 && !retriedReveal) {
          retriedReveal = true;
          requestNodeFocus(id);
        }
        window.setTimeout(editWhenVisible, 50);
      };
      editWhenVisible();
    });
  },
  revealNode: (id) => {
    const { document: doc, collapsedIds, edgeMode } = get();
    if (!doc?.nodes.has(id)) return;
    const next = new Set(collapsedIds);
    const seen = new Set<string>();
    let parent = doc.nodes.get(id)?.parentId;
    while (parent && !seen.has(parent)) {
      seen.add(parent);
      next.delete(parent);
      parent = doc.nodes.get(parent)?.parentId;
    }
    const layout = computeLayout(doc, next, null, edgeMode);
    set({ ...layout, collapsedIds: next, focusNodeId: null, canvasMode: "map", editorVisible: false, readingReturn: null, restoreViewport: null });
    get().setSelectedNodeId(id);
    requestNodeFocus(id, true, true);
  },
  // The reading mode shows no editor panel; nothing opens it while reading.
  setEditorVisible: (visible) => set((state) => ({ editorVisible: visible && state.canvasMode !== "reading" })),
  toggleEditor: () => {
    const { selectedNodeId, editorVisible, canvasMode } = get();
    if (!selectedNodeId || canvasMode === "reading") return;
    set({ editorVisible: !editorVisible });
  },

  toggleCollapse: (nodeId) => {
    const { document: doc, collapsedIds, focusNodeId, edgeMode } = get();
    if (!doc) return;

    const next = new Set(collapsedIds);
    if (next.has(nodeId)) {
      next.delete(nodeId);
    } else {
      next.add(nodeId);
    }

    const { nodes, edges } = computeLayout(doc, next, focusNodeId, edgeMode);
    set({ collapsedIds: next, nodes, edges });
  },

  updateNodeContent: (nodeId, content) => {
    const { yDoc, document: doc, readOnly } = get();
    if (readOnly) { reportBlockedEdit(set, new Error("This workspace is read-only.")); return; }
    if (!yDoc || !doc) return;

    // Character-level diff update for proper CRDT merge during collaboration
    const oldContent = doc.nodes.get(nodeId)?.content ?? "";
    yUpdateContentDiff(yDoc, nodeId, oldContent, content);

    // Update the local document reference directly for immediate read-back
    const node = doc.nodes.get(nodeId);
    if (node) {
      node.content = content;
      set({ document: { ...doc } });
    }
  },

  updateNodeMetadata: (nodeId, metadata) => {
    const { yDoc, readOnly } = get();
    if (readOnly) { reportBlockedEdit(set, new Error("This workspace is read-only.")); return; }
    if (!yDoc) return;
    yUpdateNodeMetadata(yDoc, nodeId, metadata);
  },

  setTaskStatus: (nodeIds, change) => {
    const { yDoc, document: doc, undoManager, readOnly } = get();
    if (readOnly) { reportBlockedEdit(set, new Error("This workspace is read-only.")); return; }
    if (!yDoc || !doc) return;
    const updates = nodeIds.flatMap((nodeId): Array<[string, MindMapNodeMetadata]> => {
      const node = doc.nodes.get(nodeId);
      if (!node) return [];
      const metadata = node.metadata;
      if (change === "make-task") {
        // Only topics: another type would lose what its fields hold.
        return (metadata?.kind ?? "topic") === "topic" ? [[nodeId, withTaskStatus({ ...metadata, kind: "task" }, "open")]] : [];
      }
      return metadata?.kind === "task" && metadata.status !== change ? [[nodeId, withTaskStatus(metadata, change)]] : [];
    });
    if (updates.length === 0) return;
    undoManager?.stopCapturing();
    yDoc.transact(() => {
      for (const [nodeId, metadata] of updates) yUpdateNodeMetadata(yDoc, nodeId, metadata);
    });
    undoManager?.stopCapturing();
    // Otherwise undo would treat the next step as "remove the node just created".
    set({ statusMessage: null, lastCreatedNodeId: null, lastCreatedParentId: null, lastCreatedInitialTitle: null });
  },

  dismissReplacedTitle: () => set({ replacedTitle: null }),

  restoreReplacedTitle: () => {
    const replaced = get().replacedTitle;
    if (!replaced) return;
    set({ replacedTitle: null });
    if (get().document?.nodes.has(replaced.nodeId)) get().renameNode(replaced.nodeId, replaced.title);
  },

  renameNode: (nodeId, newTitle) => {
    const { yDoc, document: doc, readOnly } = get();
    if (readOnly) { reportBlockedEdit(set, new Error("This workspace is read-only.")); return; }
    if (!yDoc || !doc) return;

    yDoc.transact(() => {
      yRenameNode(yDoc, nodeId, newTitle);
      // When renaming the root node, also update the frontmatter title
      if (nodeId === doc.rootId) {
        yUpdateFrontmatter(yDoc, "title", newTitle);
      }
    });
    // The root title also names the document and its file; restoring it is not a plain rename.
    if (nodeId !== doc.rootId) titleWatch?.remember(nodeId);
    if (get().replacedTitle?.nodeId === nodeId) set({ replacedTitle: null });
    if (get().lastCreatedNodeId !== nodeId) {
      set({ lastCreatedNodeId: null, lastCreatedParentId: null, lastCreatedInitialTitle: null });
    }
    // → nodes.observeDeep callback updates store automatically
  },

  moveNode: (nodeId, newParentId, index) => {
    const { yDoc, readOnly } = get();
    if (readOnly) { reportBlockedEdit(set, new Error("This workspace is read-only.")); return; }
    if (!yDoc) return;

    try {
      yMoveNode(yDoc, nodeId, newParentId, index);
      set({ statusMessage: null, lastCreatedNodeId: null, lastCreatedParentId: null, lastCreatedInitialTitle: null });
      // → nodes.observeDeep callback updates store automatically
    } catch (error) {
      // Circular move or too deep → tell the user and relayout to reset the visual state.
      reportBlockedEdit(set, error);
      const { document: doc, collapsedIds, focusNodeId, edgeMode } = get();
      if (doc) {
        const { nodes, edges } = computeLayout(doc, collapsedIds, focusNodeId, edgeMode);
        set({ nodes, edges });
      }
    }
  },

  addChildNode: (parentId, title) => {
    const { yDoc, readOnly } = get();
    if (readOnly) return reportBlockedEdit(set, new Error("This workspace is read-only."));
    if (!yDoc) return null;
    try {
      const id = yAddNode(yDoc, parentId, title);
      set({ statusMessage: null, lastCreatedNodeId: id, lastCreatedParentId: parentId, lastCreatedInitialTitle: title });
      return id;
    } catch (error) {
      return reportBlockedEdit(set, error);
    }
    // → nodes.observeDeep callback updates store automatically
  },

  addSiblingNode: (nodeId, title) => {
    const { yDoc, document: doc, readOnly } = get();
    if (readOnly) return reportBlockedEdit(set, new Error("This workspace is read-only."));
    if (!yDoc || !doc) return null;
    const node = doc.nodes.get(nodeId);
    if (!node?.parentId) return null; // Can't add sibling to root
    try {
      const id = yAddNode(yDoc, node.parentId, title);
      set({ statusMessage: null, lastCreatedNodeId: id, lastCreatedParentId: node.parentId, lastCreatedInitialTitle: title });
      return id;
    } catch (error) {
      return reportBlockedEdit(set, error);
    }
    // → nodes.observeDeep callback updates store automatically
  },

  deleteNodeAction: (nodeId) => {
    const { yDoc, document: doc, readOnly } = get();
    if (readOnly) { reportBlockedEdit(set, new Error("This workspace is read-only.")); return null; }
    if (!yDoc || !doc) return null;
    if (nodeId === doc.rootId) return null; // Can't delete root
    const node = doc.nodes.get(nodeId);
    if (!node?.parentId) return null; // Root has no parent — extra safety
    const parentId = node.parentId;
    yDeleteNode(yDoc, nodeId);
    const currentDoc = get().document;
    const fallbackId = currentDoc?.nodes.has(parentId) ? parentId : currentDoc?.rootId ?? null;
    if (fallbackId) get().setSelectedNodeId(fallbackId);
    set({ lastCreatedNodeId: null, lastCreatedParentId: null, lastCreatedInitialTitle: null });
    if (fallbackId) requestNodeFocus(fallbackId);
    return fallbackId;
    // → nodes.observeDeep callback updates store automatically
  },

  undo: () => {
    if (get().readOnly) { reportBlockedEdit(set, new Error("This workspace is read-only.")); return null; }
    const { undoManager: um, document: beforeDoc, selectedNodeId, lastCreatedNodeId, lastCreatedParentId, lastCreatedInitialTitle } = get();
    if (!um || !um.canUndo()) return null;

    let focusId = selectedNodeId;
    const shouldUndoNewNode = Boolean(
      lastCreatedNodeId && selectedNodeId === lastCreatedNodeId && beforeDoc?.nodes.has(lastCreatedNodeId),
    );

    if (shouldUndoNewNode && lastCreatedNodeId) {
      // A first rename may have been captured separately from the insertion. Consume that rename
      // and the insertion as one user-facing undo, but do not cross unrelated edits in the stack.
      um.undo();
      const afterFirstUndo = get().document?.nodes.get(lastCreatedNodeId);
      if (afterFirstUndo && afterFirstUndo.title === lastCreatedInitialTitle && um.canUndo()) {
        um.undo();
      }
      const currentDoc = get().document;
      focusId = lastCreatedParentId && currentDoc?.nodes.has(lastCreatedParentId)
        ? lastCreatedParentId
        : currentDoc?.rootId ?? null;
      set({ lastCreatedNodeId: null, lastCreatedParentId: null, lastCreatedInitialTitle: null });
    } else {
      um.undo();
      const currentDoc = get().document;
      const restoredId = beforeDoc && currentDoc ? newlyPresentNodeId(beforeDoc, currentDoc) : null;
      if (restoredId) {
        focusId = restoredId;
      } else if (!currentDoc?.nodes.has(focusId ?? "")) {
        const previousNode = beforeDoc && focusId ? beforeDoc.nodes.get(focusId) : undefined;
        focusId = previousNode?.parentId && currentDoc?.nodes.has(previousNode.parentId)
          ? previousNode.parentId
          : currentDoc?.rootId ?? null;
      }
    }

    if (focusId) {
      get().setSelectedNodeId(focusId);
      requestNodeFocus(focusId);
    }
    return focusId;
  },

  redo: () => {
    if (get().readOnly) { reportBlockedEdit(set, new Error("This workspace is read-only.")); return null; }
    const { undoManager: um, document: beforeDoc, selectedNodeId } = get();
    if (!um || !um.canRedo()) return null;
    um.redo();
    const currentDoc = get().document;
    const restoredId = beforeDoc && currentDoc ? newlyPresentNodeId(beforeDoc, currentDoc) : null;
    const selectedParentId = beforeDoc && selectedNodeId ? beforeDoc.nodes.get(selectedNodeId)?.parentId : null;
    const focusId = restoredId
      ?? (selectedNodeId && currentDoc?.nodes.has(selectedNodeId)
        ? selectedNodeId
        : selectedParentId && currentDoc?.nodes.has(selectedParentId)
          ? selectedParentId
          : currentDoc?.rootId ?? null);
    if (focusId) {
      get().setSelectedNodeId(focusId);
      requestNodeFocus(focusId);
    }
    return focusId;
  },

  canUndo: () => get().undoManager?.canUndo() ?? false,
  canRedo: () => get().undoManager?.canRedo() ?? false,

  relayout: () => {
    const { document: doc, collapsedIds, focusNodeId, edgeMode } = get();
    if (!doc) return;
    // Asked for by name: compute again, do not answer from the kept positions.
    forgetLayout();
    const { nodes, edges } = computeLayout(doc, collapsedIds, focusNodeId, edgeMode);
    set({ nodes, edges });
  },

  setEdgeMode: (edgeMode) => {
    const { document: doc, collapsedIds, focusNodeId } = get();
    if (!doc) {
      set({ edgeMode });
      return;
    }
    const { nodes, edges } = computeLayout(doc, collapsedIds, focusNodeId, edgeMode);
    set({ edgeMode, nodes, edges });
  },

  setCanvasMode: (canvasMode) => {
    const current = get().canvasMode;
    if (canvasMode === current) return;
    if (canvasMode === "reading") {
      get().enterReadingMode();
      return;
    }
    if (current === "reading") {
      get().exitReadingMode();
      // A host that asks for a specific mode (e.g. the export, which needs the map) wins over the remembered one.
      if (get().canvasMode !== canvasMode) set({ canvasMode, restoreViewport: null });
      return;
    }
    set({ canvasMode, restoreViewport: null });
  },
  setMapViewport: (mapViewport) => set({ mapViewport }),
  enterReadingMode: () => {
    const state = get();
    if (state.canvasMode === "reading") return;
    const readingReturn: ReadingReturnState = {
      mode: state.canvasMode,
      documentKey: documentKeyOf(state.document),
      selectedNodeId: state.selectedNodeId,
      selectedNodeIds: state.selectedNodeIds,
      focusNodeId: state.focusNodeId,
      editorVisible: state.editorVisible,
      viewport: state.canvasMode === "map" ? state.mapViewport : null,
    };
    set({ canvasMode: "reading", readingReturn, editorVisible: false, restoreViewport: null });
  },
  exitReadingMode: () => {
    const state = get();
    if (state.canvasMode !== "reading") return;
    const saved = state.readingReturn;
    if (!saved) {
      set({ canvasMode: "map", restoreViewport: null });
      return;
    }
    const doc = state.document;
    const sameDocument = doc !== null && saved.documentKey === documentKeyOf(doc);
    if (!sameDocument || !doc) {
      // The document was switched while reading (tab, link, file browser): only the mode returns.
      set({ canvasMode: saved.mode, readingReturn: null, restoreViewport: null });
      return;
    }
    const selectedNodeIds = saved.selectedNodeIds.filter((id) => doc.nodes.has(id));
    const selectedNodeId = saved.selectedNodeId && doc.nodes.has(saved.selectedNodeId) ? saved.selectedNodeId : null;
    const focusNodeId = saved.focusNodeId && doc.nodes.has(saved.focusNodeId) ? saved.focusNodeId : null;
    set({
      canvasMode: saved.mode,
      readingReturn: null,
      selectedNodeId,
      selectedNodeIds,
      editorVisible: saved.editorVisible && selectedNodeId !== null,
      restoreViewport: saved.mode === "map" ? saved.viewport : null,
    });
    if (focusNodeId !== state.focusNodeId) get().setFocusNodeId(focusNodeId);
  },
  setExportRenderAll: (exportRenderAll) => set({ exportRenderAll }),

  setFocusNodeId: (focusNodeId) => {
    const { document: doc, collapsedIds, edgeMode } = get();
    if (!doc) return;
    const validFocus = focusNodeId && doc.nodes.has(focusNodeId) ? focusNodeId : null;
    const { nodes, edges } = computeLayout(doc, collapsedIds, validFocus, edgeMode);
    set({ focusNodeId: validFocus, nodes, edges });
  },

  copyBranches: (nodeIds) => {
    const doc = get().document;
    if (!doc) return [];
    const requested = nodeIds?.length ? nodeIds : get().selectedNodeIds;
    const selected = new Set(requested.length ? requested : get().selectedNodeId ? [get().selectedNodeId!] : []);
    const roots = [...selected].filter((id) => {
      let parentId = doc.nodes.get(id)?.parentId ?? null;
      // Merged collaboration data can hold a circle of parents (#860).
      const seen = new Set([id]);
      while (parentId && !seen.has(parentId)) {
        if (selected.has(parentId)) return false;
        seen.add(parentId);
        parentId = doc.nodes.get(parentId)?.parentId ?? null;
      }
      return doc.nodes.has(id);
    });
    const snapshot = (id: string, path = new Set<string>()): BranchSnapshot => {
      const node = doc.nodes.get(id)!;
      const below = new Set(path).add(id);
      return {
        title: node.title,
        content: node.content,
        ...(node.metadata ? { metadata: structuredClone(node.metadata) } : {}),
        children: node.children.filter((child) => !below.has(child)).map((child) => snapshot(child, below)),
      };
    };
    const copiedBranches = roots.map((id) => snapshot(id));
    set({ copiedBranches });
    return copiedBranches;
  },

  pasteBranches: (parentId) => {
    const { yDoc, document: doc, copiedBranches, selectedNodeId, readOnly } = get();
    if (readOnly) return reportBlockedEdit(set, new Error("This workspace is read-only.")) ?? [];
    if (!yDoc || !doc || copiedBranches.length === 0) return [];
    const targetId = parentId ?? selectedNodeId ?? doc.rootId;
    const target = doc.nodes.get(targetId);
    if (!target) return [];

    // Checked before the transaction starts: a rejection mid-paste would leave half a branch behind.
    const branchDepth = (branch: BranchSnapshot): number =>
      1 + Math.max(0, ...branch.children.map(branchDepth));
    const deepest = Math.max(0, ...copiedBranches.map(branchDepth));
    if (target.level + deepest > MAX_HEADING_LEVEL) {
      return reportBlockedEdit(set, new HeadingDepthError()) ?? [];
    }

    const created: string[] = [];
    const insert = (branch: BranchSnapshot, target: string): string => {
      const id = yAddNode(yDoc, target, branch.title, branch.content);
      if (branch.metadata) yUpdateNodeMetadata(yDoc, id, branch.metadata);
      for (const child of branch.children) insert(child, id);
      return id;
    };
    yDoc.transact(() => {
      for (const branch of copiedBranches) created.push(insert(branch, targetId));
    });
    if (created.length > 0) set({ selectedNodeId: created[0]!, selectedNodeIds: created, statusMessage: null });
    return created;
  },

  applyViewState: (view) => {
    const doc = get().document;
    if (!doc) return;
    const collapsedIds = new Set(view.collapsedIds.filter((id) => doc.nodes.has(id)));
    const focusNodeId = view.focusNodeId && doc.nodes.has(view.focusNodeId) ? view.focusNodeId : null;
    const { nodes, edges } = computeLayout(doc, collapsedIds, focusNodeId, view.edgeMode);
    set({ collapsedIds, focusNodeId, edgeMode: view.edgeMode, nodes, edges });
  },
}));
