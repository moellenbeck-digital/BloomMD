"use client";

import { loadMindmap } from "./load-mindmap";

import {
  useEffect,
  useState,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  type FormEvent,
} from "react";
import {
  ArrowLeft,
  ArrowRight,
  Bot,
  Check,
  CheckCircle2,
  Cloud,
  FolderOpen,
  HelpCircle,
  Info,
  Keyboard,
  Menu,
  MousePointer2,
  Plus,
  Save,
  Send,
  ShieldCheck,
  X,
} from "lucide-react";
import { cloudAreaOf } from "@bloommd/core/agent-ledger";
import { nameAfterRenames, trackRename, type PendingRenames } from "./pending-renames";
import { areasOfFiles, filenameInArea, renamedCloudFilename } from "./map-area";
import {
  MindMapCanvas,
  ResizableEditor,
  Toolbar,
  FileBrowser,
  WorkspaceMap,
  WorkspaceHealth,
  CreateEntryDialog,
  type CreateEntryKind,
  CommandPalette,
  ConflictCopyBanner,
  HelpModal,
  AboutDialog,
  NoteHistoryDialog,
  RenameMindmapDialog,
  SyncStatus,
  UnsentChangeBanner,
  KeepCopyBanner,
  keepAsCopy,
  keepQueuedElsewhere,
  writeAndReadBack,
  keptQueueLeave,
  useKeepOpenFieldOnUnload,
  UnsentNotesBanner,
  useMindMapStore,
  useKeyboardShortcuts,
  useLocale,
  type RootRenameEvent,
  useTheme,
  requestNodeFocus,
  OPEN_MAP_LINK_EVENT,
  mapLinkSelection,
  type OpenMapLinkRequest,
  useVisualViewport,
  VIEWPORT_ROOT_CLASS,
  type ToolbarHandle,
  type AboutBuildInfo,
  ConflictDialog,
  PlatformProvider,
  usePlatform,
  createWebPlatformAdapter,
  resolveWorkspaceSourceNode,
  workspaceCreationFolder,
  type WorkspaceSourceTarget,
  type WorkspaceMapViewport,
  type LocalViewState,
  loadIssueExplanation,
  WorkspaceLoadNotice,
  fileBaseRevisions, isTypingFocused,
} from "@bloommd/ui";
import {
  buildWorkspaceMindMap,
  fileRevisionOf,
  filenameForTitleInPath,
  findConflictCopyOriginal,
  isWorkspaceMindMap,
  parseConflictCopy,
  parseFile,
  serializeToMarkdown,
  withNewDocumentId,
  serializeForTransport,
  type MindMapDocument,
  type MindMapListEntry,
  type MindMapNode,
  type NoteRevision,
  type WorkspaceFileInput,
  workspaceLoadIssue,
  type WorkspaceLoadIssue,
} from "@bloommd/core/browser";
import {
  openBrowserWorkspace,
  FolderFileChangedError,
  rereadAfterFolderConflict,
  resolveFolderConflict,
  supportsBrowserWorkspaces,
  type BrowserWorkspace,
  type BrowserWorkspaceEntry,
  readFolderNotes,
} from "@/lib/browser-workspace";
import { getBuildInfo, type BloomMDBuildInfo } from "@/lib/build-info";
import { createStarterMarkdown } from "@/lib/starter-markdown";
import { publicMarketingUrl } from "@/lib/deployment";
import { withAppLocale } from "@/lib/locale";
import { keepJoining, SyncTicketError, type SessionProblem } from "@/lib/sync-join";
import { WorkspaceManager } from "./WorkspaceManager";
import { WorkspaceAgentPanel } from "./WorkspaceAgentPanel";
import { badgeCount } from "./agent-proposal-batch";
import { useOpenProposalCount } from "./useOpenProposalCount";
import { ShareLinksDialog } from "./ShareLinksDialog";
import { NodeComments } from "./NodeComments";
import { KnowledgeReleaseBanner } from "./KnowledgeReleaseBanner";
import {
  backTarget,
  closeTab,
  parseStoredTabs,
  removeTab,
  renameTabFile,
  serializeTabs,
  tabKey,
  upsertTab,
  type OpenTab,
  type TabIdentity,
  type TabOrigin,
  isLocalDoc,
  renamedDocumentPath,
} from "./document-tabs";
import { isHistoryAvailable } from "./history-access";

const ONBOARDING_STORAGE_KEY = "bloommd_onboarding_seen";
const OPEN_TABS_STORAGE_KEY = "bloommd_open_tabs";
/** The file name of a copy of one's own version; a taken name gets a suffix from the server. */
const isKeptCopy = (filename: string) => /-kopie-\d{13}(-[0-9a-f]{8})?\.md$/i.test(filename);
const ACTIVE_WORKSPACE_STORAGE_KEY = "bloommd_active_workspace";
const docsUrl = `${publicMarketingUrl()}/docs`;
const appBuildInfo = getBuildInfo("app", { publicOnly: true });

function toAboutBuildInfo(buildInfo: BloomMDBuildInfo): AboutBuildInfo {
  return {
    product: buildInfo.product,
    package: buildInfo.packageName,
    deployment: buildInfo.deployment,
    version: buildInfo.version,
    sha: buildInfo.gitSha ?? "—",
    shortSha: buildInfo.shortSha ?? "—",
    tag: buildInfo.gitTag ?? "—",
    buildTime: buildInfo.buildTime ?? "—",
    channel: "hosted",
    displayVersion: buildInfo.displayVersion,
  };
}

const appCopy = {
  de: {
    noMindmaps: "Keine Mindmaps verfügbar.",
    readDenied:
      "Schreibzugriff auf diesen Ordner wurde abgelehnt. Änderungen können nicht gespeichert werden.",
    noFolder: "Es ist kein Ordner geöffnet.",
    derived:
      "Workspace-Ansichten sind abgeleitet. Öffne einen Datei-Node, um die Markdown-Datei zu bearbeiten und zu speichern.",
    syncActive:
      "Dieses Dokument ist gerade in einer Sync-Sitzung aktiv. Änderungen werden über die Verbindung gespeichert.",
    noSession:
      "Noch nicht gespeichert: Es besteht keine Sync-Verbindung. Die App versucht es weiter. Bitte die Seite nicht neu laden.",
    noSessionSignIn:
      "Noch nicht gespeichert: Deine Anmeldung ist abgelaufen. Lade die Seite nicht neu. Melde dich in einem neuen Tab an und klicke dann hier auf Speichern.",
    noSessionForbidden:
      "Noch nicht gespeichert: Du hast keinen Zugriff auf diese Notiz. Sichere deine Eingabe, bevor du die Seite verlässt.",
    noSessionNotFound:
      "Noch nicht gespeichert: Die Notiz wurde nicht gefunden. Sichere deine Eingabe, bevor du die Seite verlässt.",
    reloadKept: "Nicht neu geladen, damit deine inzwischen gemachte Eingabe erhalten bleibt.",
    saveRefused: "Nicht gespeichert: Der Server hat die Änderung abgelehnt (HTTP %status%). Deine Eingabe bleibt hier, bitte erneut speichern.",
    syncFailed:
      "Dieses Dokument konnte nicht über die aktive Sync-Sitzung gespeichert werden. Bitte Verbindung prüfen und erneut versuchen.",
    quotaReached:
      "Dein Speicherplatz ist erreicht: Die letzte Änderung wurde nicht gespeichert. Lesen, Export und Löschen sowie das Verkleinern von Notizen sind weiterhin möglich. Den Verbrauch siehst du unter Konto → Speicher.",
    noUrl: "Keine URL hinterlegt.",
    previewUnavailable: "Für diese Ressource ist keine Vorschau verfügbar.",
    openWorkspaceFirst:
      "Öffne zuerst einen lokalen Workspace, um diese Datei als Vorschau anzuzeigen.",
    noFile:
      "Für diesen Knoten ist keine Datei hinterlegt. Öffne den Knoten-Editor und trage unter „Datei“ einen Pfad ein, der im Workspace liegt.",
    localPreview:
      "Diese Datei liegt in einem lokalen Ordner. Öffne zuerst einen Ordner, dann lässt sie sich anzeigen.",
    renameFailed: "Workspace konnte nicht umbenannt werden.",
    fileRenameFailed: "Datei konnte nicht umbenannt werden.",
    createFailed: "Die Mindmap konnte nicht angelegt werden. Die geöffnete Mindmap bleibt unverändert.",
    fileRenameConflict: "Eine Mindmap mit diesem Dateinamen existiert bereits.",
    fileRenameRoomActive: "Umbenennen nicht möglich: Die Mindmap ist auf einem anderen Gerät oder Tab geöffnet. Schließe sie dort und versuche es erneut.",
    deleteRoomActive: "Löschen nicht möglich: Die Mindmap ist auf einem anderen Gerät oder Tab geöffnet. Schließe sie dort und versuche es erneut.",
    fileRenameRoomPending: "Umbenennen noch nicht möglich: Die Mindmap wird noch gespeichert, bitte gleich erneut versuchen.",
    deleteRoomPending: "Löschen noch nicht möglich: Die Mindmap wird noch gespeichert, bitte gleich erneut versuchen.",
    feedbackFailed: "Feedback konnte nicht gesendet werden.",
    feedbackThanks: "Danke, dein Feedback ist im Beta-Board angekommen.",
    fileBrowser: "Datei-Browser öffnen (Cmd+O)",
    backToWorkspace: "Zur Workspace-Übersicht",
    documentTabs: "Geöffnete Dokumente",
    closeTab: "Tab schließen",
    tabUnsaved: "Ungespeicherte Änderungen",
    backToMap: "Zurück zur Karte",
    backToDocument: "Zurück zu",
    otherTabKept: "Ein anderer Tab hatte Eingaben zu dieser Notiz vorgemerkt. Sie liegen jetzt in der Kopie „%name%“.",
    otherTabNotKept: "Die Eingaben eines anderen Tabs zu dieser Notiz ließen sich nicht sichern. Sie bleiben vorgemerkt, die Fassung auf dem Bildschirm wurde nicht ersetzt.",
    otherTabPartCopy: "Angelegt wurde die Kopie „%name%“. Sie ist vielleicht unvollständig.",
    typedDuringCopy: "Während des Sicherns wurde weitergetippt. Die Fassung auf dem Bildschirm wurde nicht ersetzt.",
    otherTabStillQueued: "Die Eingaben des anderen Tabs bleiben vorgemerkt.",
    copyMade: "Angelegt wurde die Kopie „%name%“.",
    leaveBlocked:
      "Die Änderungen an diesem Dokument konnten nicht gespeichert werden. Du bleibst im Dokument, damit nichts verloren geht. Zum Verwerfen das Tab schließen und „Verwerfen“ wählen.",
    closeUnsavedTitle: "Ungespeicherte Änderungen",
    tabCopy: "Kopie",
    closeUnsavedBody: "hat Änderungen, die noch nicht gespeichert sind.",
    saveAndClose: "Speichern und schließen",
    discardAndClose: "Verwerfen und schließen",
    cancelClose: "Abbrechen",
    forwardToFile: "Zur zuletzt geöffneten Datei",
    mapView: "Kartenansicht",
    documentView: "Dokument",
    workspaceView: "Workspace",
    createFolder: "+ Ordner",
    createFile: "+ Datei",
    check: "Prüfen",
    local: "Lokal",
    readOnly: "Nur Lesen",
    shortcuts: "Shortcuts",
    documentation: "Dokumentation",
    feedback: "Feedback senden",
    account: "Account und Abrechnung",
    firstSteps: "Erste Schritte",
    save: "Speichern",
    feedbackDialog: "Beta-Feedback senden",
    close: "Schließen",
    cancel: "Abbrechen",
    send: "Feedback senden",
    sending: "Sende…",
    onboarding: "Erste Schritte",
    understood: "Verstanden",
    showShortcuts: "Shortcuts anzeigen",
    showNode: "Node anzeigen",
    closeNotice: "Hinweis schließen",
  },
  en: {
    noMindmaps: "No mindmaps available.",
    readDenied:
      "Write access to this folder was denied. Changes cannot be saved.",
    noFolder: "No folder is open.",
    derived:
      "Workspace views are derived. Open a file node to edit and save the Markdown file.",
    syncActive:
      "This document is active in a sync session. Changes are saved through the connection.",
    noSession:
      "Your changes are not saved: there is no sync connection. The app keeps trying. Do not reload the page.",
    noSessionSignIn:
      "Your changes are not saved: your sign-in has expired. Do not reload the page. Sign in in a new tab, then click Save here.",
    noSessionForbidden:
      "Your changes are not saved: you do not have access to this note. Keep a copy of your input before you leave the page.",
    noSessionNotFound:
      "Your changes are not saved: the note was not found. Keep a copy of your input before you leave the page.",
    reloadKept: "Not reloaded, so that what you typed meanwhile is kept.",
    saveRefused: "Not saved: the server refused the change (HTTP %status%). Your input stays here, please save again.",
    syncFailed:
      "This document could not be saved through the active sync session. Check the connection and try again.",
    quotaReached:
      "Your storage quota is reached: the last change was not saved. You can still read, export and delete your data, and shrink notes. See Account → Storage for your usage.",
    noUrl: "No URL is configured.",
    previewUnavailable: "No preview is available for this resource.",
    openWorkspaceFirst: "Open a local workspace first to preview this file.",
    noFile:
      "This node has no file configured. Open the node editor and add a path under File that exists in the workspace.",
    localPreview:
      "This file is in a local folder. Open a folder first to view it.",
    renameFailed: "Could not rename workspace.",
    fileRenameFailed: "Could not rename the file.",
    createFailed: "Could not create the mind map. The open mind map stays as it is.",
    fileRenameConflict: "A mindmap with this filename already exists.",
    fileRenameRoomActive: "Cannot rename: the mind map is open on another device or tab. Close it there and try again.",
    deleteRoomActive: "Cannot delete: the mind map is open on another device or tab. Close it there and try again.",
    fileRenameRoomPending: "Cannot rename yet: the mind map is still being saved. Please try again in a moment.",
    deleteRoomPending: "Cannot delete yet: the mind map is still being saved. Please try again in a moment.",
    feedbackFailed: "Could not send feedback.",
    feedbackThanks: "Thanks, your feedback reached the beta board.",
    fileBrowser: "Open file browser (Cmd+O)",
    backToWorkspace: "Back to workspace overview",
    documentTabs: "Open documents",
    closeTab: "Close tab",
    tabUnsaved: "Unsaved changes",
    backToMap: "Back to the map",
    backToDocument: "Back to",
    otherTabKept: "Another tab had queued input for this note. It is now in the copy “%name%”.",
    otherTabNotKept: "Another tab’s input for this note could not be saved. It stays queued, and the version on screen was not replaced.",
    otherTabPartCopy: "The copy “%name%” was created. It may be incomplete.",
    typedDuringCopy: "You kept typing while this was being saved. The version on screen was not replaced.",
    otherTabStillQueued: "The other tab’s input stays queued.",
    copyMade: "The copy “%name%” was created.",
    leaveBlocked:
      "The changes to this document could not be saved. You stay in the document so nothing is lost. To drop them, close the tab and choose Discard.",
    closeUnsavedTitle: "Unsaved changes",
    tabCopy: "copy",
    closeUnsavedBody: "has changes that are not saved yet.",
    saveAndClose: "Save and close",
    discardAndClose: "Discard and close",
    cancelClose: "Cancel",
    forwardToFile: "Forward to the previously opened file",
    mapView: "Map view",
    documentView: "Document",
    workspaceView: "Workspace",
    createFolder: "+ Folder",
    createFile: "+ File",
    check: "Check",
    local: "Local",
    readOnly: "Read only",
    shortcuts: "Shortcuts",
    documentation: "Documentation",
    feedback: "Send feedback",
    account: "Account and billing",
    firstSteps: "Getting started",
    save: "Save",
    feedbackDialog: "Send beta feedback",
    close: "Close",
    cancel: "Cancel",
    send: "Send feedback",
    sending: "Sending…",
    onboarding: "Getting started",
    understood: "Got it",
    showShortcuts: "Show shortcuts",
    showNode: "Show node",
    closeNotice: "Close notice",
  },
} as const;

function setActiveWorkspaceCookie(workspaceId: string) {
  document.cookie = `bloommd_workspace=${encodeURIComponent(workspaceId)}; Path=/; SameSite=Lax`;
}

function clearActiveWorkspaceContext() {
  window.localStorage.removeItem(ACTIVE_WORKSPACE_STORAGE_KEY);
  document.cookie = "bloommd_workspace=; Max-Age=0; Path=/; SameSite=Lax";
}

interface ApiListResponse {
  files: Array<{
    filename: string;
    frontmatter: MindMapDocument["frontmatter"];
  }>;
  storageMode?: "filesystem" | "database";
  workspace?: WorkspaceInfo | null;
  loadIssues?: WorkspaceLoadIssue[];
}

interface WorkspaceInfo {
  id: string;
  name: string;
  slug: string;
  kind: "personal" | "team";
  role: "owner" | "editor" | "viewer";
}

interface WorkspaceAgentActivityTask {
  nodeId: string | null;
  status: "queued" | "running" | "proposed" | "completed" | "failed";
  proposals: Array<{ status: "pending" | "rejected" | "applied" | "stale" }>;
}

interface WorkspaceAgentActivity {
  activeAgentCount: number;
  tasks: WorkspaceAgentActivityTask[];
}

type RenameResult =
  { success: true; filename: string } | { success: false; message: string };

interface ResourcePreviewRequest {
  kind?: string;
  file?: string;
  /** Inline Markdown images name exactly one file; file nodes and Obsidian embeds may match by name. */
  exact?: boolean;
  respond: (
    result: { url: string; revokeOnCleanup?: boolean; blob?: Blob } | { error: string },
  ) => void;
}

interface AppNotice {
  message: string;
  nodeId?: string;
  nodeTitle?: string;
}

function workspaceQuery(workspaceId?: string | null) {
  return workspaceId ? `?workspace=${encodeURIComponent(workspaceId)}` : "";
}


/**
 * A refused rename can still sit in a shared room: another client kept it open, and a rename that was
 * not confirmed yet can come back on rejoining without the undo made while away (#838). Once the room shows the refused title again, it is
 * undone there like any edit. Only exactly that title is replaced, once; returns how to stop watching.
 */
function undoRefusedTitle(refused: string, previous: string, stillOpen: () => boolean): () => void {
  let unsubscribe = () => {};
  let done = false;
  const stop = () => {
    done = true;
    clearTimeout(timer);
    unsubscribe();
  };
  // The state of the room arrives right after joining; later the title is left to the people in it.
  const timer = setTimeout(stop, 10_000);
  const check = () => {
    const { document, syncStatus, renameNode } = useMindMapStore.getState();
    if (done || syncStatus !== "connected" || !document || !stillOpen()) return;
    if (document.nodes.get(document.rootId)?.title !== refused && document.frontmatter.title !== refused) return;
    stop();
    renameNode(document.rootId, previous);
  };
  // Not inside the store update that reports the merge.
  unsubscribe = useMindMapStore.subscribe(() => queueMicrotask(check));
  check();
  return stop;
}

function documentWithRootTitle(
  doc: MindMapDocument,
  title: string,
): MindMapDocument {
  const root = doc.nodes.get(doc.rootId);
  if (!root) throw new Error("Mindmap root is missing.");
  const nodes = new Map(doc.nodes);
  nodes.set(doc.rootId, { ...root, title });
  return {
    ...doc,
    nodes,
    frontmatter: { ...doc.frontmatter, title },
  };
}

async function loadInitialMindmap(
  preferredFilename: string,
  workspaceId?: string | null,
): Promise<{
  document: MindMapDocument;
  filename: string;
  workspace: WorkspaceInfo | null;
  loadIssues: WorkspaceLoadIssue[];
}> {
  const res = await fetch(`/api/mindmaps${workspaceQuery(workspaceId)}`);
  if (!res.ok) throw new Error(await res.text());

  const data = (await res.json()) as ApiListResponse;
  if (data.files.length === 0) {
    const created = await fetch(`/api/mindmaps${workspaceQuery(workspaceId)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        filename: "welcome.md",
        markdown: createStarterMarkdown(),
      }),
    });
    if (!created.ok) throw new Error(await created.text());
    // The server picks another name when an unreadable welcome.md is already there.
    const { filePath } = (await created.json()) as { filePath: string };
    const welcome = filePath.split(/[\\/]/).pop() ?? "welcome.md";
    return {
      document: await loadMindmap(welcome, workspaceId),
      filename: welcome,
      workspace: data.workspace ?? null,
      loadIssues: data.loadIssues ?? [],
    };
  }
  const preferred = data.files.find(
    (file) => file.filename === preferredFilename,
  );
  const filename = preferred?.filename ?? data.files[0]?.filename;

  if (!filename) {
    throw new Error("No mindmaps available.");
  }

  return {
    document: await loadMindmap(filename, workspaceId),
    filename,
    workspace: data.workspace ?? null,
    loadIssues: data.loadIssues ?? [],
  };
}

/**
 * Hands the shared UI its file and API access. Requests carry the workspace the page has open;
 * without one the server falls back to the workspace cookie, as the shared components did before
 * they went through an adapter.
 */
export default function Home() {
  const workspaceIdRef = useRef<string | null>(null);
  const baseAdapter = useMemo(
    () => createWebPlatformAdapter({ workspaceId: () => workspaceIdRef.current }),
    [],
  );
  // The opened folder is host state: it decides how the overview opens a source file and whether it promises editing.
  const [workspaceHost, setWorkspaceHost] = useState<WebWorkspaceHost | undefined>(undefined);
  const platformAdapter = useMemo(
    () => (workspaceHost ? { ...baseAdapter, workspace: workspaceHost } : baseAdapter),
    [baseAdapter, workspaceHost],
  );
  return (
    <PlatformProvider adapter={platformAdapter}>
      <HomeContent workspaceIdRef={workspaceIdRef} onWorkspaceHost={setWorkspaceHost} />
    </PlatformProvider>
  );
}

type WebWorkspaceHost = NonNullable<ReturnType<typeof createWebPlatformAdapter>["workspace"]>;

/** The open document if it is still the note of `doc`: same room, or same file and id (a room can be joined again). */
function openNote(doc: MindMapDocument, room: unknown): MindMapDocument | null {
  const { document: open, yDoc } = useMindMapStore.getState();
  const same = open && (yDoc === room
    || (open.filePath === doc.filePath && open.storage?.documentId === doc.storage?.documentId));
  return same ? open : null;
}

function HomeContent({
  workspaceIdRef,
  onWorkspaceHost,
}: {
  workspaceIdRef: { current: string | null };
  onWorkspaceHost: (host: WebWorkspaceHost | undefined) => void;
}) {
  const { t, locale } = useLocale();
  const platformAdapter = usePlatform();
  const copy = appCopy[locale];
  const localizedDocsUrl = `${docsUrl}${locale === "en" ? "?lang=en" : "?lang=de"}`;
  const { theme } = useTheme();
  const setDocument = useMindMapStore((s) => s.setDocument);
  const setDocumentFilePath = useMindMapStore((s) => s.setDocumentFilePath);
  const selectedNodeId = useMindMapStore((s) => s.selectedNodeId);
  const editorVisible = useMindMapStore((s) => s.editorVisible);
  const readingMode = useMindMapStore((s) => s.canvasMode === "reading");
  const setEditorVisible = useMindMapStore((s) => s.setEditorVisible);
  const document = useMindMapStore((s) => s.document);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  /**
   * Recoverable messages.
   *
   * Kept apart from `error`, which replaces the entire app with a red line — correct for "the
   * document could not be loaded", catastrophic for "this node has no file attached". The user
   * should be told what went wrong and keep working.
   */
  const [missingTab, setMissingTab] = useState<OpenTab | null>(null);
  const [notice, setNotice] = useState<AppNotice | null>(null);
  const [fileBrowserOpen, setFileBrowserOpen] = useState(false);
  // Files that could not be loaded, from the server list and from a folder opened in the browser (#1261).
  const [serverLoadIssues, setServerLoadIssues] = useState<WorkspaceLoadIssue[]>([]);
  const [folderLoadIssues, setFolderLoadIssues] = useState<WorkspaceLoadIssue[]>([]);
  useVisualViewport();
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyCanRestore, setHistoryCanRestore] = useState(true);
  const [conflictCopyOriginal, setConflictCopyOriginal] = useState<{ filename: string; original: string | null } | null>(null);
  const [helpOpen, setHelpOpen] = useState(false);
  const [aboutOpen, setAboutOpen] = useState(false);
  const [aboutBuildInfo, setAboutBuildInfo] = useState<AboutBuildInfo>(() =>
    toAboutBuildInfo(appBuildInfo),
  );
  const [onboardingOpen, setOnboardingOpen] = useState(false);
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const [feedbackStartedAt, setFeedbackStartedAt] = useState(() => Date.now());
  const [feedbackSubmitting, setFeedbackSubmitting] = useState(false);
  const [feedbackResult, setFeedbackResult] = useState<{
    kind: "success" | "error";
    message: string;
    issueUrl?: string;
  } | null>(null);
  const [conflict, setConflict] = useState<{
    filename: string;
    mine: string;
    theirs: string;
    theirVersion: number | null;
    /** The note the dialog was opened for, and its workspace. */
    workspaceId: string | null;
    documentId: string | undefined;
    /** The edit revision `mine` was taken at, and the session it counts in: a rebuilt one starts over. */
    revision: number;
    /** Where `mine` was taken again later (#1564); without it `mine` is the one of the save. */
    mineRevision?: number;
    yDoc: unknown;
    /** A note of a folder opened in the browser: the file itself, not the server. */
    folder?: true;
  } | null>(null);
  /** The edit state the open conflict dialog was asked with. */
  const askedAtRef = useRef<{ yDoc: unknown; editRevision: number } | null>(null);
  useEffect(() => {
    const { yDoc, editRevision } = useMindMapStore.getState();
    askedAtRef.current = conflict ? { yDoc, editRevision } : null;
  }, [conflict]);
  const [renameTarget, setRenameTarget] = useState<{
    filename: string;
    title: string;
  } | null>(null);
  const [renameError, setRenameError] = useState<string | null>(null);
  const [renameRevealFilename, setRenameRevealFilename] = useState<
    string | null
  >(null);
  const [openTabs, setOpenTabs] = useState<OpenTab[]>([]);
  const [closeRequestKey, setCloseRequestKey] = useState<string | null>(null);
  /** Origin to attach to the tab of the next document opened from the map or from another document. */
  const pendingTabOriginRef = useRef<{ key: string; origin: TabOrigin } | null>(null);
  const toolbarRef = useRef<ToolbarHandle>(null);
  const tabScrollerRef = useRef<HTMLDivElement>(null);
  const initialLoadStartedRef = useRef(false);
  const currentFileRef = useRef("typescript-basics.md");
  const [workspaceNavigationPending, setWorkspaceNavigationPending] =
    useState(false);
  const forwardLocalFileRef = useRef<string | null>(null);
  /** Selection and view of the file left via Back, handed back when Forward reopens it. */
  const leftFileStateRef = useRef<{ filePath: string; selection: string | null; view: LocalViewState } | null>(null);
  /** View of the workspace map on its last visit; Back restores it instead of fitting again. */
  const workspaceMapViewportRef = useRef<WorkspaceMapViewport | null>(null);
  const [forwardLocalFileAvailable, setForwardLocalFileAvailable] =
    useState(false);
  const syncDisconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  const browserWorkspaceRef = useRef<BrowserWorkspace | null>(null);
  const [browserWorkspaceName, setBrowserWorkspaceName] = useState<
    string | null
  >(null);
  const [browserWorkspaceFiles, setBrowserWorkspaceFiles] = useState<
    BrowserWorkspaceEntry[]
  >([]);
  const [browserWorkspaceSupported, setBrowserWorkspaceSupported] =
    useState(false);
  const [workspacePermission, setWorkspacePermission] = useState<
    "readwrite" | "read" | "denied"
  >("readwrite");
  const [cloudWorkspace, setCloudWorkspace] = useState<WorkspaceInfo | null>(
    null,
  );
  // Layout effect: it must run before the effects of children that load files for this workspace.
  useLayoutEffect(() => {
    workspaceIdRef.current = cloudWorkspace?.id ?? null;
  }, [cloudWorkspace?.id, workspaceIdRef]);
  const [workspaceRenameOpen, setWorkspaceRenameOpen] = useState(false);
  const [workspaceAgentOpen, setWorkspaceAgentOpen] = useState(false);
  const [nodeAgentOpen, setNodeAgentOpen] = useState(false);
  const [agentActivity, setAgentActivity] = useState<WorkspaceAgentActivity>({
    activeAgentCount: 0,
    tasks: [],
  });
  const selectedAgentNode = (() => {
    if (!document || !selectedNodeId) return null;
    const node = document.nodes.get(selectedNodeId);
    if (!node) return null;
    const titles: string[] = [];
    let current: MindMapNode | undefined = node;
    // Crossed moves of two devices leave a circle of parents until the server repair arrives (#860).
    const seen = new Set<string>();
    while (current && !seen.has(current.id)) {
      seen.add(current.id);
      titles.unshift(current.title);
      current = current.parentId
        ? document.nodes.get(current.parentId)
        : undefined;
    }
    return {
      id: node.id,
      title: node.title,
      path: titles.join(" → "),
      content: node.content,
    };
  })();
  const localWorkspaceActive = Boolean(
    browserWorkspaceName &&
    document &&
    (isWorkspaceMindMap(document) ||
      isLocalDoc(document, browserWorkspaceFiles)),
  );
  // Open proposals of agent tokens: the badge at the button to the agent panel, only for the workspace owner (#1298).
  const openProposals = badgeCount(
    useOpenProposalCount(cloudWorkspace?.id, Boolean(cloudWorkspace && cloudWorkspace.role === "owner" && !localWorkspaceActive), workspaceAgentOpen || nodeAgentOpen),
  );

  const editRevision = useMindMapStore((s) => s.editRevision);
  const savedRevision = useMindMapStore((s) => s.savedRevision);
  const syncStatus = useMindMapStore((s) => s.syncStatus);
  const documentReadOnly = useMindMapStore((s) => s.readOnly);
  // A viewer of a cloud workspace creates and saves nothing there; a local folder is the person's own (#838).
  const canWrite = localWorkspaceActive || cloudWorkspace?.role !== "viewer";
  // A connected sync room already holds every edit, so only unsynced or offline edits are "unsaved".
  const hasUnsavedChanges = Boolean(
    document &&
    !isWorkspaceMindMap(document) &&
    !documentReadOnly &&
    syncStatus !== "connected" &&
    editRevision > savedRevision,
  );
  useEffect(() => {
    if (syncStatus === "connected" && editRevision > savedRevision) {
      useMindMapStore.getState().markSaved(editRevision);
    }
  }, [editRevision, savedRevision, syncStatus]);
  useKeepOpenFieldOnUnload();

  // A reload would lose an edit of a cloud note that neither the server nor the local queue holds (#1248).
  const offlinePending = useMindMapStore((s) => s.offlinePending);
  const unkeptCloudEdit = hasUnsavedChanges && !offlinePending && document?.storage?.mode === "database";
  useEffect(() => {
    if (!unkeptCloudEdit) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [unkeptCloudEdit]);

  const currentWorkspaceId = cloudWorkspace?.id ?? null;
  // Areas of the cloud maps, for "new map in area" and the area field of the rename dialog (#838).
  const [cloudAreas, setCloudAreas] = useState<string[]>([]);
  useEffect(() => {
    setCloudAreas([]);
    if (!currentWorkspaceId) return;
    let cancelled = false;
    platformAdapter.files
      .list()
      .then((files) => {
        if (!cancelled) setCloudAreas(areasOfFiles(files.map((file) => file.filename)));
      })
      .catch((error: unknown) => console.error("[BloomMD] Areas could not be loaded:", error instanceof Error ? error.name : "unknown"));
    return () => {
      cancelled = true;
    };
  }, [currentWorkspaceId, document?.filePath, platformAdapter]);
  const newMapAreas = useMemo(
    () => cloudAreas.map((area) => ({ label: area, filenameFor: (filename: string) => filenameInArea(area, filename) })),
    [cloudAreas],
  );
  const tabIdentityOf = (doc: MindMapDocument): TabIdentity =>
    browserWorkspaceRef.current &&
    isLocalDoc(doc, browserWorkspaceFiles)
      ? { source: "local", workspaceId: null, filename: doc.filePath }
      : {
          source: "cloud",
          workspaceId: currentWorkspaceId,
          filename: doc.filePath.split("/").pop() || doc.filePath,
        };
  const activeTabKey =
    document && !isWorkspaceMindMap(document) ? tabKey(tabIdentityOf(document)) : null;
  const activeTabKeyRef = useRef<string | null>(null);
  activeTabKeyRef.current = activeTabKey;
  const visibleTabs = openTabs.filter((tab) =>
    tab.source === "local"
      ? Boolean(browserWorkspaceName)
      : tab.workspaceId === currentWorkspaceId,
  );

  const refreshAgentActivity = useCallback(async () => {
    if (
      !cloudWorkspace ||
      localWorkspaceActive ||
      document?.storage?.mode !== "database" ||
      document.storage.workspaceId !== cloudWorkspace.id
    ) {
      setAgentActivity({ activeAgentCount: 0, tasks: [] });
      return;
    }
    try {
      const [agentsResponse, tasksResponse] = await Promise.all([
        fetch(
          `/api/workspaces/${encodeURIComponent(cloudWorkspace.id)}/agents`,
          { cache: "no-store" },
        ),
        fetch(
          `/api/workspaces/${encodeURIComponent(cloudWorkspace.id)}/agent-tasks`,
          { cache: "no-store" },
        ),
      ]);
      if (!agentsResponse.ok || !tasksResponse.ok)
        throw new Error("Workspace agents could not be loaded.");
      const agents = (await agentsResponse.json()) as {
        agents?: Array<{ status: "active" | "revoked" }>;
      };
      const tasks = (await tasksResponse.json()) as {
        tasks?: WorkspaceAgentActivityTask[];
      };
      setAgentActivity({
        activeAgentCount:
          agents.agents?.filter((agent) => agent.status === "active").length ??
          0,
        tasks: tasks.tasks ?? [],
      });
    } catch (error) {
      console.error("[BloomMD] Workspace agent activity unavailable:", error);
      setAgentActivity({ activeAgentCount: 0, tasks: [] });
    }
  }, [
    cloudWorkspace,
    document?.storage?.mode,
    document?.storage?.workspaceId,
    localWorkspaceActive,
  ]);

  useEffect(() => {
    void refreshAgentActivity();
    if (
      !cloudWorkspace ||
      localWorkspaceActive ||
      document?.storage?.mode !== "database" ||
      document.storage.workspaceId !== cloudWorkspace.id
    )
      return;
    const events = new EventSource(
      `/api/workspaces/${encodeURIComponent(cloudWorkspace.id)}/agent-events`,
    );
    events.addEventListener(
      "workspace-agent",
      () => void refreshAgentActivity(),
    );
    const timer = window.setInterval(() => void refreshAgentActivity(), 60_000);
    return () => {
      events.close();
      window.clearInterval(timer);
    };
  }, [refreshAgentActivity]);

  const selectedAgentActivity = selectedNodeId
    ? agentActivity.tasks
        .filter((task) => task.nodeId === selectedNodeId)
        .reduce(
          (summary, task) => ({
            queuedOrRunning:
              summary.queuedOrRunning +
              (task.status === "queued" || task.status === "running" ? 1 : 0),
            pendingProposals:
              summary.pendingProposals +
              task.proposals.filter((proposal) => proposal.status === "pending")
                .length,
          }),
          { queuedOrRunning: 0, pendingProposals: 0 },
        )
    : { queuedOrRunning: 0, pendingProposals: 0 };

  useEffect(() => {
    if (!aboutOpen) return;

    let cancelled = false;
    void fetch("/api/version", { cache: "no-store" })
      .then(async (response) => {
        if (!response.ok)
          throw new Error(`Build info request failed with ${response.status}`);
        return response.json() as Promise<BloomMDBuildInfo>;
      })
      .then((buildInfo) => {
        if (!cancelled) setAboutBuildInfo(toAboutBuildInfo(buildInfo));
      })
      .catch((error: unknown) => {
        if (!cancelled)
          console.error("[BloomMD] Web build info unavailable:", error);
      });

    return () => {
      cancelled = true;
    };
  }, [aboutOpen]);
  const [workspaceNameDraft, setWorkspaceNameDraft] = useState("");
  const [workspaceRenaming, setWorkspaceRenaming] = useState(false);

  const [mapView, setMapView] = useState<"document" | "workspace">("document");
  // Only the save hint of the derived graph view belongs to that view; every other message stays.
  const derivedSaveHintRef = useRef(t.derivedWorkspaceSave);
  derivedSaveHintRef.current = t.derivedWorkspaceSave;
  useEffect(() => {
    useMindMapStore.getState().clearStatusMessageIf(derivedSaveHintRef.current);
  }, [mapView]);
  const [healthOpen, setHealthOpen] = useState(false);
  const [createKind, setCreateKind] = useState<CreateEntryKind | null>(null);
  /** Folder preselected in the create dialog: the folder selected in the overview, otherwise the top level. */
  const [createParent, setCreateParent] = useState("");
  const [workspaceGraphFiles, setWorkspaceGraphFiles] = useState<
    WorkspaceFileInput[]
  >([]);
  const [workspaceMapError, setWorkspaceMapError] = useState<string | null>(
    null,
  );
  const [syncUrl, setSyncUrl] = useState("");
  // Why the open cloud note has no sync session, and a counter that starts joining it anew.
  const [sessionProblem, setSessionProblem] = useState<SessionProblem | null>(null);
  const [sessionAttempt, setSessionAttempt] = useState(0);

  const showNotice = useCallback((message: string, nodeId?: string | null) => {
    const state = useMindMapStore.getState();
    const affectedNodeId = nodeId ?? state.selectedNodeId;
    const affectedNode = affectedNodeId
      ? state.document?.nodes.get(affectedNodeId)
      : undefined;
    setNotice({
      message,
      nodeId: affectedNode?.id ?? affectedNodeId ?? undefined,
      nodeTitle: affectedNode?.title,
    });
  }, []);

  // The sync server refused to save because the storage quota is reached (#380, close code 4013):
  // the edit is still on screen, so say plainly that it is not stored and what still works.
  const syncFailureKind = useMindMapStore((s) => s.syncFailure?.kind);
  useEffect(() => {
    if (syncFailureKind === "quota-exceeded") showNotice(copy.quotaReached);
  }, [copy.quotaReached, showNotice, syncFailureKind]);

  const hasSession = useMindMapStore((s) => s.syncProvider !== null);
  const notSaving = sessionProblem !== null && !hasSession && hasUnsavedChanges;
  const noSessionText = {
    retry: copy.noSession,
    "sign-in": copy.noSessionSignIn,
    forbidden: copy.noSessionForbidden,
    "not-found": copy.noSessionNotFound,
  }[sessionProblem ?? "retry"];
  // A session set up by someone else (rejoin after a restore or rename) settles the problem.
  useEffect(() => {
    if (hasSession) setSessionProblem(null);
  }, [hasSession]);

  /** A read-only link to the open cloud map, copied for sending to colleagues. */
  const [shareLinksTarget, setShareLinksTarget] = useState<{ filename: string; workspaceId: string | null } | null>(null);
  const shareReadOnlyLink = useCallback(() => {
    const current = useMindMapStore.getState().document;
    if (current?.storage?.mode !== "database") return;
    setShareLinksTarget({ filename: currentFileRef.current || current.filePath, workspaceId: current.storage.workspaceId ?? null });
  }, []);

  const focusNoticeNode = useCallback((nodeId: string) => {
    const doc = useMindMapStore.getState().document;
    if (!doc?.nodes.has(nodeId)) return;
    setMapView("document");
    setHealthOpen(false);
    useMindMapStore.getState().setSelectedNodeId(nodeId);
    setNotice(null);
  }, []);

  const clearLocalForwardNavigation = useCallback(() => {
    forwardLocalFileRef.current = null;
    setForwardLocalFileAvailable(false);
  }, []);

  /** A copy of a note beside it, read back (#1378). */
  const writeNoteCopy = useCallback(async (filename: string, workspaceId: string | null, markdown: string) => {
    const copyName = filename.replace(/\.md$/i, "") + `-kopie-${Date.now()}.md`;
    const post = async () => {
      const response = await fetch(`/api/mindmaps${workspaceQuery(workspaceId)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ filename: copyName, markdown }),
      });
      const created = (await response.json().catch(() => ({}))) as { filePath?: string };
      const name = response.ok ? created.filePath?.split("/").pop() : undefined;
      if (!name) throw new Error(`Copy refused (${response.status})`);
      return name;
    };
    // The copy exists once written: a read-back that fails or gets no answer still names it.
    return writeAndReadBack(post, (name) => loadMindmap(name, workspaceId));
  }, []);

  /** A file note starts over from `stored`, without dropping what another tab queued (#1564). */
  const adoptStored = useCallback(
    async (stored: MindMapDocument, filename: string) => {
      const kept = await keepQueuedElsewhere(stored, (markdown) => writeNoteCopy(filename, null, markdown));
      if (!kept.ok) {
        const made = kept.copies.length ? (kept.typed ? copy.copyMade : copy.otherTabPartCopy).replace("%name%", kept.copies.join(", ")) : "";
        const said = kept.typed ? [copy.typedDuringCopy, kept.foreign ? copy.otherTabStillQueued : "", made] : [copy.otherTabNotKept, made];
        showNotice(said.filter(Boolean).join(" "), null);
        return "not-kept" as const;
      }
      const adopted = await useMindMapStore.getState().adoptStored(stored);
      if (kept.copies.length) showNotice(copy.otherTabKept.replace("%name%", kept.copies.join(", ")), null);
      return adopted ? ("adopted" as const) : ("left" as const);
    },
    [copy, showNotice, writeNoteCopy],
  );

  /**
   * Writes the document to wherever it lives. `"saved"` means the content is persisted (or held by
   * a connected sync room); `"blocked"` means it is not — a conflict or sync notice was shown. Failures throw.
   */
  const writeDocument = useCallback(
    async (doc: MindMapDocument): Promise<"saved" | "blocked"> => {
      if (isWorkspaceMindMap(doc)) {
        showNotice(copy.derived, null);
        return "blocked";
      }
      // Edits made while the request is in flight stay unsaved: only this revision is marked.
      const savedRevision = useMindMapStore.getState().editRevision;
      // The answer applies to the note it was written for.
      const written = useMindMapStore.getState().yDoc;
      const onScreen = () => useMindMapStore.getState().yDoc === written;
      const saved = (): "saved" => {
        if (onScreen()) useMindMapStore.getState().markSaved(savedRevision);
        return "saved";
      };
      const workspace = browserWorkspaceRef.current;
      if (
        workspace &&
        isLocalDoc(doc, browserWorkspaceFiles)
      ) {
        const mine = serializeToMarkdown(doc);
        try {
          await workspace.write(doc.filePath, mine);
        } catch (error) {
          if (!(error instanceof FolderFileChangedError)) throw error;
          setConflict({ filename: doc.filePath, mine, theirs: error.theirs, theirVersion: null, workspaceId: null, documentId: doc.storage?.documentId, revision: savedRevision, yDoc: written, folder: true });
          return "blocked";
        }
        return saved();
      }
      // Yjs room persistence is authoritative while connected. When disconnected, the API sends a
      // version-checked snapshot to the sync server; it never writes a cloud document directly.
      if (useMindMapStore.getState().syncStatus === "connected") return saved();
      const filename = currentFileRef.current || doc.filePath;
      const response = await fetch(
        `/api/mindmaps/${encodeURIComponent(filename)}${workspaceQuery(doc.storage?.mode === "database" ? doc.storage.workspaceId : null)}`,
        {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            markdown: serializeForTransport(doc),
            expectedVersion: doc.storage?.version,
            baseRevisions: fileBaseRevisions(doc),
          }),
        },
      );
      if (response.status === 413) {
        // The account's storage quota (#380): the server words the refusal (usage, limit, what still works).
        const payload = (await response.json().catch(() => ({}))) as { code?: string; error?: string };
        showNotice(payload.code === "QUOTA_EXCEEDED" && payload.error ? payload.error : copy.quotaReached, doc.rootId);
        return "blocked";
      }
      if (response.status === 409 || response.status === 503) {
        // Someone else saved first. Hand the user the other version instead of an error string —
        // "reload before saving again" throws away their work without showing what they would lose.
        // The body can be read only once, and a proxy may answer with a page instead of JSON (#1424).
        const payload = ((await response.json().catch(() => null)) ?? {}) as {
          code?: string;
          error?: string;
          conflict?: { markdown: string; version: number | null };
        };
        if (
          payload.code === "SYNC_ROOM_ACTIVE" ||
          payload.code === "SYNC_ROOM_PENDING"
        ) {
          showNotice(copy.syncActive, doc.rootId);
          return "blocked";
        }
        if (
          payload.code === "SYNC_ROOM_DEGRADED" ||
          payload.code === "SYNC_ROOM_SAVE_FAILED" ||
          payload.code === "SYNC_MUTATION_UNAVAILABLE"
        ) {
          showNotice(copy.syncFailed, doc.rootId);
          return "blocked";
        }
        if (payload.conflict) {
          // Typed while the request was under way: "mine" is the note as it is now (#1564).
          const latest = onScreen() ? (useMindMapStore.getState().document ?? doc) : doc;
          setConflict({
            filename,
            mine: serializeToMarkdown(latest),
            theirs: payload.conflict.markdown,
            theirVersion: payload.conflict.version,
            workspaceId: doc.storage?.mode === "database" ? doc.storage.workspaceId : null,
            documentId: doc.storage?.documentId,
            revision: savedRevision,
            // The revision "mine" was taken at: an answer that stores it also settles that input (#1419).
            mineRevision: onScreen() ? useMindMapStore.getState().editRevision : savedRevision,
            yDoc: written,
          });
          return "blocked";
        }
        showNotice(payload.error || copy.saveRefused.replace("%status%", String(response.status)), doc.rootId);
        return "blocked";
      }
      if (!response.ok) throw new Error(await response.text());
      const result = (await response.json()) as {
        storage?: MindMapDocument["storage"];
        fileRevision?: string;
      };
      if (result.storage && onScreen())
        useMindMapStore.getState().setStorageMetadata(result.storage);
      if (result.fileRevision && useMindMapStore.getState().document?.filePath === doc.filePath)
        useMindMapStore.getState().setFileRevision(doc.filePath, result.fileRevision);
      // A file note saved past its sync session: the queue still holds what the file now has. Joined
      // again, the room would take it a second time (double nodes), so the note starts over (#1251).
      const startsOver = () => {
        const state = useMindMapStore.getState();
        // A queue on hold (#1378) may hold another writer's edits: starting over would drop them.
        return state.syncProvider !== null && state.syncStatus !== "connected" && keptQueueLeave() === null && openNote(doc, written) !== null
          && !state.document?.storage && state.editRevision === savedRevision && !state.autoEditNodeId && !isTypingFocused();
      };
      if (result.fileRevision && startsOver()) {
        const stored = await loadMindmap(filename).catch(() => null);
        // Only the version just written: a change made since must go through the conflict check.
        if (stored?.fileRevision === result.fileRevision && startsOver() && (await adoptStored(stored, filename)) === "adopted") {
          await connectDocumentSyncRef.current(stored);
          return "saved";
        }
      }
      return saved();
    },
    [adoptStored, browserWorkspaceFiles, copy.derived, copy.quotaReached, copy.saveRefused, copy.syncActive, copy.syncFailed, showNotice],
  );

  // Saves run one after the other, so that each names the version the one before it wrote (#1251).
  const saveTailRef = useRef<Promise<unknown>>(Promise.resolve());
  const inSaveOrder = useCallback(<T,>(write: () => Promise<T>): Promise<T> => {
    const run = saveTailRef.current.then(write);
    saveTailRef.current = run.catch(() => undefined);
    return run;
  }, []);
  /** The note whose edits were discarded on closing its tab: nothing of it is written while it is leaving (#1358). */
  const discardedRef = useRef<unknown>(null);
  const persistDocument = useCallback(
    (doc: MindMapDocument) => {
      const asked = useMindMapStore.getState().yDoc;
      return inSaveOrder(async () => {
        // Write the note as it is now, and only while it is the open one.
        const open = openNote(doc, asked);
        return open && useMindMapStore.getState().yDoc !== discardedRef.current ? writeDocument(open) : "superseded";
      });
    },
    [inSaveOrder, writeDocument],
  );

  /** Toolbar and shortcut save. True if the note was saved and is still the open one. */
  const saveDocument = useCallback(
    async (doc: MindMapDocument) => {
      const asked = useMindMapStore.getState().yDoc;
      return (await persistDocument(doc)) === "saved" && openNote(doc, asked) !== null;
    },
    [persistDocument],
  );

  /**
   * Called before the open document is replaced. Pending edits are saved first; if that fails the
   * switch is refused and the user stays in the document with a visible message, never a silent loss.
   * Edits are safe without a save while a connected sync room holds them (see the effect marking them saved).
   */
  const settleCurrentDocument = useCallback(async (): Promise<boolean> => {
    const state = useMindMapStore.getState();
    const current = state.document;
    if (!current || isWorkspaceMindMap(current) || state.readOnly) return true;
    if (state.yDoc === discardedRef.current) return true;
    // A queue on hold after a failed way out (#1378): leaving writes nothing, so only copied input may be left.
    const kept = keptQueueLeave();
    if (kept === "safe") return true;
    if (kept === "unstored") {
      showNotice(copy.leaveBlocked, null);
      return false;
    }
    if (state.editRevision <= state.savedRevision) return true;
    try {
      // Input made while a save is under way is saved too. Someone who keeps typing stays in the note.
      for (let attempt = 0; attempt < 5; attempt += 1) {
        const outcome = await persistDocument(current);
        if (outcome === "superseded") return false;
        if (outcome === "blocked") break;
        const now = useMindMapStore.getState();
        if (!openNote(current, state.yDoc) || now.editRevision <= now.savedRevision) return true;
      }
    } catch (saveError) {
      console.error("[BloomMD] Saving before leaving the document failed:", saveError);
    }
    showNotice(copy.leaveBlocked, null);
    return false;
  }, [copy.leaveBlocked, persistDocument, showNotice]);


  /** Changes the tab list and keeps the stored copy (cloud tabs only) in step. */
  const updateTabs = useCallback((change: (tabs: OpenTab[]) => OpenTab[]) => {
    setOpenTabs((tabs) => {
      const next = change(tabs);
      if (next !== tabs) {
        try {
          window.localStorage.setItem(OPEN_TABS_STORAGE_KEY, serializeTabs(next));
        } catch (storageError) {
          console.warn("[BloomMD] Open tabs could not be stored:", storageError);
        }
      }
      return next;
    });
  }, []);

  /** Remembers where the document about to open came from; its tab picks that up when it is created. */
  const rememberTabOrigin = useCallback((identity: TabIdentity, origin: TabOrigin | undefined) => {
    pendingTabOriginRef.current = origin ? { key: tabKey(identity), origin } : null;
  }, []);

  // Counts what the user chose to see: a cloud map still waiting to open gives way to any later choice.
  const openRequestRef = useRef(0);

  /**
   * A discard lasts until the latest opening has ended: a note still on screen then (failed read,
   * back to its tab) is saved like any other again, so later input is not lost.
   */
  const endingDiscard = useCallback(async (opening: Promise<boolean>): Promise<boolean> => {
    // Read before the first await: the number of the opening just started.
    const request = openRequestRef.current;
    try {
      return await opening;
    } finally {
      if (request === openRequestRef.current) {
        discardedRef.current = null;
        useMindMapStore.getState().keepUnsaved();
      }
    }
  }, []);

  /** Resolves to false, without opening anything, when pending edits could not be saved first. */
  const readLocalFile = useCallback(
    async (
      path: string,
      preserveForwardNavigation = false,
      origin?: TabOrigin,
      /** Asked after the read: true leaves the open document on screen. */
      keepScreen?: () => boolean,
    ): Promise<boolean> => {
      const workspace = browserWorkspaceRef.current;
      if (!workspace) return false;
      const request = ++openRequestRef.current;
      if (!(await settleCurrentDocument())) return false;
      if (!preserveForwardNavigation) clearLocalForwardNavigation();
      let doc: MindMapDocument;
      let markdown: string;
      for (;;) {
        const revision = useMindMapStore.getState().editRevision;
        markdown = await workspace.read(path);
        try {
          doc = parseFile(path, markdown);
        } catch (parseError) {
          const issue = workspaceLoadIssue(path, parseError);
          setFolderLoadIssues((issues) => [...issues.filter((entry) => entry.path !== path), issue]);
          showNotice(`${path}: ${loadIssueExplanation(issue, locale)}`, null);
          return false;
        }
        // A later click wins.
        if (keepScreen?.() || request !== openRequestRef.current) return false;
        // Input made during the read is saved first; then the file is read again.
        if (useMindMapStore.getState().editRevision === revision) break;
        if (!(await settleCurrentDocument())) return false;
      }
      workspace.adopt(path, markdown);
      currentFileRef.current = path;
      rememberTabOrigin({ source: "local", workspaceId: null, filename: path }, origin);
      setDocument(doc);
      setMapView("document");
      return true;
    },
    [clearLocalForwardNavigation, locale, rememberTabOrigin, setDocument, settleCurrentDocument, showNotice],
  );

  const openLocalFile = useCallback(
    (...args: Parameters<typeof readLocalFile>) => endingDiscard(readLocalFile(...args)),
    [endingDiscard, readLocalFile],
  );

  /** Opens the real file behind an overview node; for a heading it selects exactly that section (fails closed if it changed). */
  const openOverviewSource = useCallback(
    async (target: WorkspaceSourceTarget) => {
      const origin: TabOrigin | undefined = activeTabKeyRef.current
        ? { kind: "document", key: activeTabKeyRef.current }
        : undefined;
      const opened = await openLocalFile(target.file, false, origin);
      if (!opened || !target.heading) return;
      const store = useMindMapStore.getState();
      const current = store.document;
      const nodeId = current && !isWorkspaceMindMap(current) ? resolveWorkspaceSourceNode(current, target) : undefined;
      if (!nodeId) {
        store.setStatusMessage(t.sourceHeadingChanged);
        return;
      }
      store.setSelectedNodeId(nodeId);
      requestNodeFocus(nodeId);
    },
    [openLocalFile, t.sourceHeadingChanged],
  );

  useEffect(() => {
    onWorkspaceHost(
      browserWorkspaceName
        ? { openSource: openOverviewSource, canEdit: workspacePermission === "readwrite" }
        : undefined,
    );
  }, [browserWorkspaceName, onWorkspaceHost, openOverviewSource, workspacePermission]);

  const loadBrowserWorkspaceDocument = useCallback(
    async (
      workspace: BrowserWorkspace,
      files: BrowserWorkspaceEntry[],
      source = "browser-workspace",
      /** Asked once the folder is read; false keeps what is on screen. */
      takeOver?: () => Promise<boolean>,
    ) => {
      openRequestRef.current += 1;
      const MAX_FILES = 500;
      const entries = files.slice(0, MAX_FILES);
      const { files: loaded, issues } = await readFolderNotes(workspace, entries);
      if (takeOver && !(await takeOver())) return;
      clearLocalForwardNavigation();
      setWorkspaceMapError(
        files.length > MAX_FILES
          ? locale === "en"
            ? `Large workspace: the map shows the first ${MAX_FILES} of ${files.length} files.`
            : `Sehr großer Workspace: die Karte zeigt die ersten ${MAX_FILES} von ${files.length} Dateien.`
          : null,
      );

      setFolderLoadIssues(issues);
      setWorkspaceGraphFiles(loaded);
      currentFileRef.current = source;
      setDocument(
        buildWorkspaceMindMap(loaded, {
          title: workspace.name,
          source: workspace.name,
        }),
      );
      setMapView("document");
    },
    [clearLocalForwardNavigation, setDocument],
  );

  const chooseBrowserWorkspace = useCallback(async () => {
    try {
      const workspace = await openBrowserWorkspace();
      const files = await workspace.refresh();
      const permission = await workspace.permissionState();
      // The open note is saved first, while its own folder is still the current one.
      const takeOver = async () => {
        if (!(await settleCurrentDocument())) return false;
        // A note of the previous folder that is still being read no longer applies.
        openRequestRef.current += 1;
        browserWorkspaceRef.current = workspace;
        workspaceMapViewportRef.current = null;
        leftFileStateRef.current = null;
        clearLocalForwardNavigation();
        updateTabs((tabs) => (tabs.some((tab) => tab.source === "local") ? tabs.filter((tab) => tab.source !== "local") : tabs));
        setBrowserWorkspaceName(workspace.name);
        setBrowserWorkspaceFiles(files);
        setFolderLoadIssues([]);
        setWorkspaceRenameOpen(false);
        setWorkspacePermission(permission);
        return true;
      };
      if (files[0]) await loadBrowserWorkspaceDocument(workspace, files, "browser-workspace", takeOver);
      else await takeOver();
    } catch (workspaceError) {
      if ((workspaceError as DOMException).name !== "AbortError")
        setError(String(workspaceError));
    }
  }, [clearLocalForwardNavigation, loadBrowserWorkspaceDocument, settleCurrentDocument, updateTabs]);

  /**
   * Asks for write access to a folder that was opened read-only.
   *
   * Must run from a click. Browsers reject a permission request that no user gesture triggered,
   * which is also why this is not attempted automatically on load.
   */
  const requestWorkspaceWriteAccess = useCallback(async () => {
    const workspace = browserWorkspaceRef.current;
    if (!workspace) return;
    const granted = await workspace.requestWriteAccess();
    setWorkspacePermission(
      granted ? "readwrite" : await workspace.permissionState(),
    );
    if (!granted) setError(copy.readDenied);
  }, []);

  /**
   * Creates a folder or a Markdown file in the opened folder.
   *
   * Refreshes the listing afterwards rather than guessing what changed: the workspace is a real
   * directory that other programs can touch, so the filesystem stays the source of truth.
   */
  const createEntry = useCallback(
    async (kind: CreateEntryKind, path: string, templateContent?: string) => {
      const workspace = browserWorkspaceRef.current;
      if (!workspace) throw new Error(copy.noFolder);

      if (kind === "folder") {
        await workspace.createFolder(path);
        // A folder holds no Markdown yet, so the file listing is unchanged; the map derives folders
        // from file paths and will show it once something lives in it.
        showNotice(
          `Ordner „${path}" angelegt. Er erscheint in der Karte, sobald eine Datei darin liegt.`,
          null,
        );
        return;
      }

      const created = await workspace.createFile(
        path,
        templateContent ?? `# ${path.split("/").pop()?.replace(/\.md$/i, "") ?? "Neu"}\n\n`,
      );
      setBrowserWorkspaceFiles(await workspace.refresh());
      if (!(await openLocalFile(created))) return;
      // Same one-shot as the desktop app: the new file's title starts in rename mode with keyboard focus.
      const state = useMindMapStore.getState();
      const rootId = state.document?.rootId;
      if (rootId && currentFileRef.current === created && state.selectedNodeId === rootId && !state.editorVisible) {
        state.requestAutoEditNode(rootId);
      }
    },
    [locale, openLocalFile],
  );

  /** Own templates are the .md files in the workspace folder `Vorlagen`; without it there are none. */
  const loadCustomTemplates = useCallback(
    async () => (await browserWorkspaceRef.current?.readTemplates()) ?? [],
    [],
  );

  /** The Markdown files of the folder opened from disk, for the literature list (#5). */
  const loadLocalMapFiles = useCallback(async (): Promise<WorkspaceFileInput[]> => {
    const workspace = browserWorkspaceRef.current;
    if (!workspace) return [];
    const loaded: WorkspaceFileInput[] = [];
    for (const entry of browserWorkspaceFiles.slice(0, 500)) {
      try {
        loaded.push({ path: entry.path, markdown: await workspace.read(entry.path) });
      } catch {
        loaded.push({ path: entry.path, markdown: "" });
      }
    }
    return loaded;
  }, [browserWorkspaceFiles]);

  /**
   * Reads the whole workspace so cross-file links can be extracted.
   *
   * The graph is derived from file contents rather than an index, which keeps a BloomMD workspace an
   * ordinary folder — but it does mean reading every file. Capped so that opening the map on a very
   * large vault degrades to a partial map with a visible notice instead of freezing the tab.
   */
  const loadWorkspaceGraph = useCallback(async () => {
    const workspace = browserWorkspaceRef.current;
    if (!workspace) {
      setWorkspaceGraphFiles([]);
      return;
    }
    const MAX_FILES = 500;
    const entries = browserWorkspaceFiles.slice(0, MAX_FILES);
    setWorkspaceMapError(
      browserWorkspaceFiles.length > MAX_FILES
        ? locale === "en"
          ? `Large workspace: the map shows the first ${MAX_FILES} of ${browserWorkspaceFiles.length} files.`
          : `Sehr großer Workspace: die Karte zeigt die ersten ${MAX_FILES} von ${browserWorkspaceFiles.length} Dateien.`
        : null,
    );

    const { files: loaded, issues } = await readFolderNotes(workspace, entries);
    setFolderLoadIssues(issues);
    setWorkspaceGraphFiles(loaded);
  }, [browserWorkspaceFiles, locale]);

  useEffect(() => {
    if (mapView === "workspace" || healthOpen) void loadWorkspaceGraph();
  }, [mapView, healthOpen, loadWorkspaceGraph]);

  /** A queue on hold (#1378): input that is in no copy would be lost with the replaced document. */
  const refusedForUnstoredInput = useCallback(() => {
    if (keptQueueLeave() !== "unstored") return false;
    showNotice(copy.leaveBlocked, null);
    return true;
  }, [copy.leaveBlocked, showNotice]);

  /** Cloud notes whose rename is under way. */
  const pendingRenamesRef = useRef<PendingRenames>(new Map());
  const reload = useCallback(async (keepInput?: boolean, loaded?: () => Promise<void> | undefined) => {
    // Input made while the answer is on its way would be lost with the replaced document (#1247).
    const before = useMindMapStore.getState();
    const keepScreen = () => {
      if (keepInput !== true) return false;
      const now = useMindMapStore.getState();
      const keep =
        now.yDoc !== before.yDoc ||
        now.editRevision !== before.editRevision ||
        window.document.querySelector('[data-testid="node-rename-input"]') !== null ||
        window.document.activeElement?.matches('[data-testid="node-editor"] :is(input, textarea, [contenteditable="true"])') === true;
      if (keep && now.yDoc === before.yDoc) showNotice(copy.reloadKept);
      return keep;
    };
    // Use the currently loaded document's filename, not the initial default
    const current = useMindMapStore.getState().document;
    const filename = currentFileRef.current || current?.filePath;
    if (!filename) return;
    if (current && isWorkspaceMindMap(current) && browserWorkspaceRef.current) {
      const files = await browserWorkspaceRef.current.refresh();
      setBrowserWorkspaceFiles(files);
      await loadBrowserWorkspaceDocument(
        browserWorkspaceRef.current,
        files,
        "reload-browser-workspace",
      );
      return;
    }
    if (
      current &&
      browserWorkspaceRef.current &&
      isLocalDoc(current, browserWorkspaceFiles)
    ) {
      await openLocalFile(current.filePath, false, undefined, keepScreen);
      return;
    }
    const doc = await loadMindmap(filename, cloudWorkspace?.id);
    // Load into the requested note only.
    const open = useMindMapStore.getState().document;
    if ((currentFileRef.current || open?.filePath) !== filename || open?.storage?.documentId !== current?.storage?.documentId) {
      // The same note under a new name: renamed while the answer was on its way. That is said, not dropped.
      if (open?.storage && open.storage.documentId === current?.storage?.documentId) showNotice(copy.reloadKept);
      return;
    }
    // A rename of this note is under way: its answer settles the name, so nothing is joined under the old one.
    if (pendingRenamesRef.current.has(filename)) return showNotice(copy.reloadKept);
    if (keepScreen() || refusedForUnstoredInput()) return;
    // No `await` between `loaded` and `setDocument`: input made there would be in neither.
    const dropped = loaded?.();
    setDocument(doc);
    // A queue that could not be removed stays; the note still has to sync again.
    await dropped?.catch((error: unknown) => {
      console.warn("[BloomMD] Settled edits could not be removed from the offline queue:", { error: error instanceof Error ? error.name : "unknown" });
    });
    // The new document has no session, and the same note does not rerun the effect that joins (#1213).
    // The conflict dialog passes an argument only for a cloud note, whose settled edits `loaded` drops
    // first (#1419): otherwise it must not bring the discarded edits back.
    if (keepInput !== undefined) setSessionAttempt((attempt) => attempt + 1);
  }, [
    browserWorkspaceFiles,
    cloudWorkspace?.id,
    copy.reloadKept,
    loadBrowserWorkspaceDocument,
    openLocalFile,
    refusedForUnstoredInput,
    setDocument,
    showNotice,
  ]);

  /** Reload by toolbar or shortcut: refused while the edits exist on this screen only (#1248). */
  const reloadOnRequest = useCallback(async () => {
    if (!notSaving) await reload(true);
  }, [notSaving, reload]);

  /**
   * Resolves to false, without opening anything, when pending edits could not be saved first
   * or a later call asked for another map.
   */
  const loadAndOpenMindmap = useCallback(
    async (requested: string, origin?: TabOrigin): Promise<boolean> => {
      const request = ++openRequestRef.current;
      // A note being renamed is opened once the rename is answered: its sync session would make the
      // server refuse the rename, with the new title left under the old file name (#1221).
      const filename = pendingRenamesRef.current.has(requested)
        ? await nameAfterRenames(pendingRenamesRef.current, requested)
        : requested;
      if (request !== openRequestRef.current) return false;
      const { document: open, syncProvider, syncStatus, syncFailure } = useMindMapStore.getState();
      // The note on screen is not loaded again while its sync session is up or starting: session and latest
      // input stay as they are. Without a session, or after it failed, the click saves and loads as usual.
      // Not after a document conflict: loading again would drop the status, the way out and later input (#1560).
      const conflicted = syncStatus === "failed" && syncFailure?.kind === "document-conflict";
      if (
        (syncProvider !== null || syncStatus === "connecting") &&
        (syncStatus !== "failed" || conflicted) &&
        open &&
        currentFileRef.current === filename &&
        !isWorkspaceMindMap(open) &&
        !(browserWorkspaceRef.current && isLocalDoc(open, browserWorkspaceFiles))
      ) {
        setMapView("document");
        return true;
      }
      if (!(await settleCurrentDocument())) return false;
      clearLocalForwardNavigation();
      let doc: MindMapDocument;
      for (;;) {
        const revision = useMindMapStore.getState().editRevision;
        doc = await loadMindmap(filename, cloudWorkspace?.id);
        // A later click wins, also the one that went back to the note still on screen.
        if (request !== openRequestRef.current) return false;
        // Input made while the answer was on its way is saved first; then the note is read again.
        if (useMindMapStore.getState().editRevision === revision) break;
        if (!(await settleCurrentDocument())) return false;
      }
      currentFileRef.current = filename;
      rememberTabOrigin(
        {
          source: "cloud",
          workspaceId: cloudWorkspace?.id ?? null,
          filename: filename.split("/").pop() || filename,
        },
        origin,
      );
      setDocument(doc);
      return true;
    },
    [browserWorkspaceFiles, clearLocalForwardNavigation, cloudWorkspace?.id, rememberTabOrigin, setDocument, settleCurrentDocument],
  );

  const openMindmapChecked = useCallback(
    (...args: Parameters<typeof loadAndOpenMindmap>) => endingDiscard(loadAndOpenMindmap(...args)),
    [endingDiscard, loadAndOpenMindmap],
  );

  /**
   * New map, import and template: saves the open document, creates the file and then opens it under
   * the name the server gave it, so document and save target change together. When creating fails,
   * the open document stays.
   */
  const createMindmap = useCallback(
    async (draft: MindMapDocument): Promise<boolean> => {
      if (!(await settleCurrentDocument())) return false;
      try {
        const response = await fetch(`/api/mindmaps${workspaceQuery(cloudWorkspace?.id)}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            filename: draft.filePath.endsWith(".md") ? draft.filePath : `${draft.filePath}.md`,
            markdown: serializeToMarkdown(draft),
          }),
        });
        const created = (await response.json().catch(() => ({}))) as { filePath?: string; code?: string; error?: string };
        if (!response.ok || !created.filePath) {
          showNotice(created.code === "QUOTA_EXCEEDED" && created.error ? created.error : copy.createFailed, null);
          return false;
        }
        const opened = await openMindmapChecked(created.filePath.split("/").pop() || created.filePath);
        if (opened) setMapView("document");
        return opened;
      } catch (createError) {
        console.error("[BloomMD] Creating a map failed:", createError);
        showNotice(copy.createFailed, null);
        return false;
      }
    },
    [cloudWorkspace?.id, copy.createFailed, openMindmapChecked, settleCurrentDocument, showNotice],
  );

  const openMindmap = useCallback(
    async (filename: string) => {
      await openMindmapChecked(filename);
    },
    [openMindmapChecked],
  );

  /** Activates a tab. The tab itself never moves; only the document changes. */
  const openTab = useCallback(
    async (tab: OpenTab) => {
      if (tab.key === activeTabKey) {
        openRequestRef.current += 1;
        discardedRef.current = null;
        useMindMapStore.getState().keepUnsaved();
        setMapView("document");
        return;
      }
      setMissingTab(null);
      const attempt = openRequestRef.current + 1;
      try {
        if (tab.source === "local") await openLocalFile(tab.filename);
        else await openMindmapChecked(tab.filename);
      } catch (openError) {
        console.error("[BloomMD] Opening a tab failed:", openError);
        if (attempt !== openRequestRef.current) return;
        if (openError instanceof Error && openError.name === "DOCUMENT_NOT_FOUND") {
          setMissingTab(tab);
        } else showNotice(String(openError), null);
      }
    },
    [activeTabKey, openLocalFile, openMindmapChecked, showNotice],
  );

  /** Closes a tab; closing the open one first opens its neighbour (right, else left). */
  const performTabClose = useCallback(
    async (key: string) => {
      if (key === activeTabKey) {
        const { neighbour } = closeTab(openTabs, visibleTabs, key);
        if (!neighbour) return;
        const opened =
          neighbour.source === "local"
            ? await openLocalFile(neighbour.filename)
            : await openMindmapChecked(neighbour.filename);
        if (!opened) return;
      }
      updateTabs((tabs) => removeTab(tabs, key));
    },
    [activeTabKey, openLocalFile, openMindmapChecked, openTabs, updateTabs, visibleTabs],
  );

  const requestTabClose = useCallback(
    (key: string) => {
      if (visibleTabs.length <= 1) return;
      if (key === activeTabKey && hasUnsavedChanges) {
        setCloseRequestKey(key);
        return;
      }
      void performTabClose(key).catch((closeError: unknown) => {
        console.error("[BloomMD] Closing a tab failed:", closeError);
        showNotice(String(closeError), null);
      });
    },
    [activeTabKey, hasUnsavedChanges, performTabClose, showNotice, visibleTabs.length],
  );

  const handleBackToWorkspace = useCallback(() => {
    // A document opened from another document returns to it; otherwise back leads to the map.
    const documentOrigin = backTarget(openTabs, activeTabKey, false);
    if (documentOrigin?.kind === "document" && !workspaceNavigationPending && mapView === "document") {
      void openTab(documentOrigin.tab);
      return true;
    }
    const workspace = browserWorkspaceRef.current;
    const current = useMindMapStore.getState().document;
    if (
      workspaceNavigationPending ||
      mapView !== "document" ||
      !workspace ||
      !current ||
      isWorkspaceMindMap(current) ||
      !isLocalDoc(current, browserWorkspaceFiles)
    ) {
      return false;
    }

    const store = useMindMapStore.getState();
    leftFileStateRef.current = {
      filePath: current.filePath,
      selection: store.selectedNodeId,
      view: { collapsedIds: [...store.collapsedIds], focusNodeId: store.focusNodeId, edgeMode: store.edgeMode },
    };
    forwardLocalFileRef.current = current.filePath;
    setForwardLocalFileAvailable(true);
    setHealthOpen(false);
    setMapView("workspace");
    return true;
  }, [activeTabKey, browserWorkspaceFiles, mapView, openTab, openTabs, workspaceNavigationPending]);

  const handleForwardToFile = useCallback(() => {
    const workspace = browserWorkspaceRef.current;
    const path = forwardLocalFileRef.current;
    if (
      workspaceNavigationPending ||
      mapView !== "workspace" ||
      !workspace ||
      !path ||
      !browserWorkspaceFiles.some((entry) => entry.path === path)
    ) {
      if (path && !browserWorkspaceFiles.some((entry) => entry.path === path))
        clearLocalForwardNavigation();
      return false;
    }

    setWorkspaceNavigationPending(true);
    void openLocalFile(path, true)
      .then((opened) => {
        const saved = leftFileStateRef.current;
        const store = useMindMapStore.getState();
        const reopened = store.document;
        if (!opened || !saved || saved.filePath !== path || !reopened || reopened.filePath !== path) return;
        store.applyViewState(saved.view);
        if (saved.selection && reopened.nodes.has(saved.selection)) store.setSelectedNodeId(saved.selection);
      })
      .catch((error: unknown) => {
        console.error(
          "[BloomMD] Returning to the previously opened local file failed:",
          error,
        );
        showNotice(
          error instanceof Error
            ? error.message
            : "Die Datei konnte nicht geöffnet werden.",
          null,
        );
      })
      .finally(() => setWorkspaceNavigationPending(false));
    return true;
  }, [
    browserWorkspaceFiles,
    clearLocalForwardNavigation,
    mapView,
    openLocalFile,
    showNotice,
    workspaceNavigationPending,
  ]);

  useEffect(() => {
    const openUrl = (event: Event) => {
      const detail = (
        event as CustomEvent<{
          url?: string;
          respond?: (result: { opened: true } | { error: string }) => void;
        }>
      ).detail;
      event.preventDefault();
      if (!detail.url) {
        detail.respond?.({ error: copy.noUrl });
        return;
      }
      window.open(detail.url, "_blank", "noopener,noreferrer");
      detail.respond?.({ opened: true });
    };

    // Back from a linked document returns to the document the link was followed in.
    const linkOrigin = (): TabOrigin | undefined =>
      activeTabKeyRef.current ? { kind: "document", key: activeTabKeyRef.current } : undefined;

    const openResource = (event: Event) => {
      const detail = (
        event as CustomEvent<{
          nodeId?: string;
          kind?: string;
          file?: string;
          targetNodeId?: string;
          /** 1-based PDF page, set when a `[[file.pdf#page=n]]` link was clicked. */
          page?: number;
        }>
      ).detail;
      const workspace = browserWorkspaceRef.current;

      // Every branch below used to `return` without a word when something was missing, so the
      // button simply did nothing and gave the user no way to find out why. A control that looks
      // enabled has to either work or explain itself.
      if (!detail.file) {
        showNotice(copy.noFile, detail.nodeId);
        return;
      }

      const resolvedPath = workspace?.resolvePath(detail.file) ?? null;

      if (detail.kind === "file" || detail.kind === "pdf") {
        if (!workspace) {
          showNotice(copy.localPreview, detail.nodeId);
          return;
        }
        if (!resolvedPath) {
          showNotice(
            `„${detail.file}“ wurde im geöffneten Ordner nicht gefunden — oder der Name kommt mehrfach vor.`,
            detail.nodeId,
          );
          return;
        }
        if (
          detail.kind === "file" &&
          browserWorkspaceFiles.some((entry) => entry.path === resolvedPath)
        ) {
          void openLocalFile(resolvedPath, false, linkOrigin()).catch((openError) =>
            showNotice(String(openError), detail.nodeId),
          );
          return;
        }
        void workspace
          .openResource(resolvedPath, detail.kind === "pdf" ? detail.page : undefined)
          .catch((openError) => showNotice(String(openError), detail.nodeId));
        return;
      }

      if (detail.kind !== "portal") {
        showNotice(
          `Für den Knotentyp „${detail.kind ?? "unbekannt"}“ gibt es nichts zu öffnen.`,
          detail.nodeId,
        );
        return;
      }
      // Like a map link: a cloud map's portal means the cloud map, even if the folder has that name too.
      const source = useMindMapStore.getState().document;
      const fromFolder = Boolean(source && (isWorkspaceMindMap(source) || isLocalDoc(source, browserWorkspaceFiles)));
      const localMapPath =
        fromFolder &&
        resolvedPath &&
        browserWorkspaceFiles.some((entry) => entry.path === resolvedPath)
          ? resolvedPath
          : null;
      const openTarget = localMapPath
        ? openLocalFile(localMapPath, false, linkOrigin())
        : openMindmapChecked(detail.file, linkOrigin());
      void openTarget
        .then((opened) => {
          if (
            opened &&
            detail.targetNodeId &&
            useMindMapStore.getState().document?.nodes.has(detail.targetNodeId)
          ) {
            useMindMapStore.getState().setSelectedNodeId(detail.targetNodeId);
          }
        })
        .catch((openError) => showNotice(String(openError), detail.nodeId));
    };
    // A map link in the node panel (card, backlink, relation) pointing at another map. The page does
    // every such switch itself, so the save target moves with the map: a local file from a local
    // document, otherwise the cloud map. Both save pending edits first and record the tab origin.
    const openMapLinkRequest = (event: Event) => {
      const { file, link } = (event as CustomEvent<OpenMapLinkRequest>).detail;
      const source = useMindMapStore.getState().document;
      const localPath =
        source && isLocalDoc(source, browserWorkspaceFiles)
          ? (browserWorkspaceRef.current?.resolvePath(file) ?? null)
          : null;
      const target = browserWorkspaceFiles.some((entry) => entry.path === localPath) ? localPath : null;
      event.preventDefault();
      void (target ? openLocalFile(target, false, linkOrigin()) : openMindmapChecked(file, linkOrigin()))
        .then((opened) => {
          if (!opened) return;
          const store = useMindMapStore.getState();
          const active = store.document;
          if (!active) return;
          const nodeId = mapLinkSelection(link, target ?? file, active);
          store.setSelectedNodeId(nodeId);
          requestNodeFocus(nodeId);
        })
        .catch((openError) => showNotice(String(openError)));
    };
    window.addEventListener("bloommd:open-url", openUrl);
    window.addEventListener("bloommd:open-resource", openResource);
    window.addEventListener(OPEN_MAP_LINK_EVENT, openMapLinkRequest);
    return () => {
      window.removeEventListener("bloommd:open-url", openUrl);
      window.removeEventListener("bloommd:open-resource", openResource);
      window.removeEventListener(OPEN_MAP_LINK_EVENT, openMapLinkRequest);
    };
  }, [
    browserWorkspaceFiles,
    copy,
    openLocalFile,
    openMindmap,
    openMindmapChecked,
    showNotice,
  ]);

  useEffect(() => {
    const previewResource = (event: Event) => {
      const detail = (event as CustomEvent<ResourcePreviewRequest>).detail;
      const workspace = browserWorkspaceRef.current;
      if (!detail.file || (detail.kind !== "file" && detail.kind !== "pdf")) {
        detail.respond({
          error: "Für diese Ressource ist keine Vorschau verfügbar.",
        });
        return;
      }
      if (!workspace) {
        detail.respond({
          error:
            "Öffne zuerst einen lokalen Workspace, um diese Datei als Vorschau anzuzeigen.",
        });
        return;
      }

      const resolvedPath = detail.exact
        ? workspace.resourcePaths().includes(detail.file)
          ? detail.file
          : null
        : workspace.resolvePath(detail.file);
      if (!resolvedPath) {
        detail.respond({
          error: `„${detail.file}“ wurde im geöffneten Ordner nicht gefunden — oder der Name kommt mehrfach vor.`,
        });
        return;
      }

      // The file goes along with its URL: "Save image" reads the bytes from it, since the page's
      // content security policy does not let `fetch` request a blob: URL.
      void workspace
        .resourceFile(resolvedPath)
        .then((file) =>
          detail.respond({ url: URL.createObjectURL(file), revokeOnCleanup: true, blob: file }),
        )
        .catch((previewError) =>
          detail.respond({ error: String(previewError) }),
        );
    };
    window.addEventListener("bloommd:preview-resource", previewResource);
    return () =>
      window.removeEventListener("bloommd:preview-resource", previewResource);
  }, []);

  useEffect(() => {
    setBrowserWorkspaceSupported(supportsBrowserWorkspaces());
    setOpenTabs(parseStoredTabs(window.localStorage.getItem(OPEN_TABS_STORAGE_KEY)));
  }, []);

  // Every opened document gets a tab (appended, never reordered); title changes update it in place.
  useEffect(() => {
    if (!document || isWorkspaceMindMap(document)) return;
    const identity = tabIdentityOf(document);
    const key = tabKey(identity);
    const pending = pendingTabOriginRef.current;
    const origin = pending?.key === key ? pending.origin : undefined;
    if (pending?.key === key) pendingTabOriginRef.current = null;
    updateTabs((tabs) =>
      upsertTab(
        tabs,
        { ...identity, title: document.frontmatter.title || identity.filename },
        { activeKey: key, unsavedKeys: new Set(), origin },
      ),
    );
    // tabIdentityOf reads exactly the values listed here.
  }, [activeTabKey, browserWorkspaceFiles, currentWorkspaceId, document?.filePath, document?.frontmatter.title, updateTabs]);

  useKeyboardShortcuts({
    onNew: () => toolbarRef.current?.triggerNew(),
    onImport: () => toolbarRef.current?.triggerImport(),
    onExport: () => toolbarRef.current?.triggerExport(),
    onSave: () => toolbarRef.current?.triggerSave(),
    onReload: reloadOnRequest,
    onToggleFileBrowser: () => setFileBrowserOpen((o) => !o),
    onToggleCommandPalette: () => setCommandPaletteOpen((o) => !o),
    onToggleHelp: () => setHelpOpen((o) => !o),
    onBackToWorkspace: handleBackToWorkspace,
    onForwardToFile: handleForwardToFile,
    // Declared further down; only ever called from an event.
    onRootRename: (event) => handleRootRename(event),
  });

  const documentId = useMindMapStore(
    (s) => s.document?.storage?.documentId ?? s.document?.frontmatter.id,
  );

  const connectDocumentSync = useCallback(
    async (current: MindMapDocument, isCurrent: () => boolean = () => true) => {
      if (!syncUrl || isWorkspaceMindMap(current)) return;

      if (current.storage?.mode === "database") {
        const filename = currentFileRef.current || current.filePath;
        const requestTicket = async () =>
          fetch("/api/sync-ticket", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              filename,
              workspaceId: current.storage?.workspaceId,
            }),
          }).then(async (response) => {
            if (!response.ok) throw new SyncTicketError(response.status, await response.text());
            return response.json() as Promise<{
              websocketUrl: string;
              permission?: "read" | "write";
              identity?: { name?: string | null; email?: string | null };
            }>;
          });
        const roomWasLeft = useMindMapStore.getState().watchRoomDeparture();
        const { websocketUrl, permission, identity } = await requestTicket();
        if (roomWasLeft() || !isCurrent() || useMindMapStore.getState().document?.storage?.documentId !== current.storage.documentId) return;
        useMindMapStore
          .getState()
          .connectSyncUrl(
            websocketUrl,
            async () => (await requestTicket()).websocketUrl,
            identity,
            { permission },
          );
        return;
      }

      if (isCurrent()) useMindMapStore.getState().connectSync(syncUrl);
    },
    [syncUrl],
  );

  /** Joins the room again after an action that had to leave it; a failure is retried like a first join. */
  const rejoinSession = useCallback(
    async (current: MindMapDocument, isCurrent: () => boolean, failure: string) => {
      await connectDocumentSync(current, isCurrent).catch((reconnectError: unknown) => {
        console.warn(failure, reconnectError);
        setSessionAttempt((attempt) => attempt + 1);
      });
    },
    [connectDocumentSync],
  );
  const connectDocumentSyncRef = useRef(connectDocumentSync);
  connectDocumentSyncRef.current = connectDocumentSync;

  // A file name alone does not say which document is open: a folder file and a cloud map can share it.
  const openDocumentIsLocal = useCallback(() => {
    const doc = useMindMapStore.getState().document;
    return Boolean(
      doc && browserWorkspaceRef.current && !isWorkspaceMindMap(doc) && isLocalDoc(doc, browserWorkspaceFiles),
    );
  }, [browserWorkspaceFiles]);
  const isOpenCloudFile = useCallback(
    (filename: string) => currentFileRef.current === filename && !openDocumentIsLocal(),
    [openDocumentIsLocal],
  );

  // Rename, delete and restore wait for the server; the user may open another note meanwhile.
  const isStillOpen = useCallback(
    (filename: string, workspaceId: string | undefined) =>
      isOpenCloudFile(filename) && useMindMapStore.getState().document?.storage?.workspaceId === workspaceId,
    [isOpenCloudFile],
  );

  /** The way out of a `document-conflict` (#1378): in save order, so that no save runs beside it. */
  const keepMyVersion = useCallback(
    async () => {
      const doc = useMindMapStore.getState().document;
      if (!doc) return;
      const filename = currentFileRef.current || doc.filePath;
      const workspaceId = doc.storage?.mode === "database" ? doc.storage.workspaceId : null;
      await keepAsCopy({
        writeCopy: (markdown) => writeNoteCopy(filename, workspaceId, markdown),
        loadShared: () => loadMindmap(filename, workspaceId),
        connect: (stored) => rejoinSession(stored, () => isStillOpen(filename, stored.storage?.workspaceId), "[BloomMD] Joining the shared note again failed:"),
        inputOpen: () => isTypingFocused() || window.document.querySelector('[data-testid="node-rename-input"]') !== null,
      }, inSaveOrder);
    },
    [inSaveOrder, isStillOpen, rejoinSession, writeNoteCopy],
  );

  const persistDocumentBeforeRename = useCallback(
    async (doc: MindMapDocument, filename: string) => {
      const response = await fetch(
        `/api/mindmaps/${encodeURIComponent(filename)}${workspaceQuery(doc.storage?.mode === "database" ? doc.storage.workspaceId : null)}`,
        {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            markdown: serializeForTransport(doc),
            expectedVersion: doc.storage?.version,
            baseRevisions: fileBaseRevisions(doc),
          }),
        },
      );
      const payload = (await response.json().catch(() => ({}))) as {
        storage?: MindMapDocument["storage"];
        fileRevision?: string;
        error?: string;
      };
      if (!response.ok) throw new Error(payload.error || copy.fileRenameFailed);
      if (payload.fileRevision && useMindMapStore.getState().document?.filePath === doc.filePath)
        useMindMapStore.getState().setFileRevision(doc.filePath, payload.fileRevision);
      // Renaming an inactive file must not overwrite the storage metadata of the file currently
      // open in the canvas.
      if (payload.storage && isOpenCloudFile(filename))
        useMindMapStore.getState().setStorageMetadata(payload.storage);
      return { storage: payload.storage, fileRevision: payload.fileRevision };
    },
    [copy.fileRenameFailed, isOpenCloudFile],
  );

  const stopTitleUndoRef = useRef<() => void>(() => {});
  const performRename = useCallback(
    // `fromOpenDocument`: the title of the open document changed. The file list only ever names cloud maps.
    async (oldFilename: string, title: string, options: { area?: string; fromOpenDocument?: boolean } = {}): Promise<RenameResult> => {
      const { area, fromOpenDocument = false } = options;
      // In a cloud workspace the area is the front of the file name; a rename must not drop it (#838).
      const newFilename =
        cloudWorkspace && !(fromOpenDocument && openDocumentIsLocal())
          ? renamedCloudFilename(oldFilename, title, area)
          : filenameForTitleInPath(oldFilename, title);
      // A new rename decides the title again.
      stopTitleUndoRef.current();
      const store = useMindMapStore.getState();
      const isActiveFile = isOpenCloudFile(oldFilename);
      // A file of the local folder exists only in that folder: the server API knows neither file nor
      // directory (its PUT answered 500/ENOENT). Set the title and save it into the folder like any
      // other edit; the filename stays, the folder has no rename.
      const localWorkspace = browserWorkspaceRef.current;
      if (
        fromOpenDocument &&
        currentFileRef.current === oldFilename &&
        localWorkspace &&
        store.document &&
        openDocumentIsLocal()
      ) {
        try {
          store.renameNode(store.document.rootId, title);
          const after = useMindMapStore.getState();
          const revision = after.editRevision;
          if (after.document) await localWorkspace.write(oldFilename, serializeToMarkdown(after.document));
          useMindMapStore.getState().markSaved(revision);
          return { success: true, filename: oldFilename };
        } catch (error) {
          console.error("[BloomMD] Saving the title into the local folder failed:", error instanceof Error ? error.name : "unknown");
          return { success: false, message: copy.fileRenameFailed };
        }
      }
      const activeDocument = isActiveFile ? store.document : null;
      // A cloud map joins its room after a ticket request, and nothing in the store shows that
      // request. So it is always left, which also gives up a join that is still on its way.
      const inSyncRoom =
        isActiveFile &&
        Boolean(syncUrl) &&
        (activeDocument?.storage?.mode === "database" || store.syncProvider !== null || store.syncStatus !== "disconnected");
      const reconnectRemote =
        inSyncRoom && activeDocument?.storage?.mode === "database";
      // Only a connected room holds the new title. Otherwise it is saved like that of any other map,
      // after the room was left.
      const roomTakesTitle = store.syncStatus === "connected";
      let leftRoom = false;
      let targetDocument = activeDocument;
      let renamedInactiveDocument: MindMapDocument | null = null;
      let previousTitle: string | undefined;
      let titleChanged = false;
      let titlePersistedBeforeRename = false;
      // The connected room holds the new title and the server stores it, also if it then refuses the rename.
      let roomSavesTitle = false;
      // Held before the first await: only this note is written, whatever is open later.
      const session = isActiveFile ? store.yDoc : null;
      const workspaceId = activeDocument?.storage?.workspaceId;
      const sameSession = () => useMindMapStore.getState().yDoc === session;
      let heldDocument: MindMapDocument | null = null;

      // In the save order: a save still under way is answered first, and the note and its base are
      // read when the request goes out. Otherwise it conflicts with that save (#1251).
      const persistRenamedDocument = (rollback = false) => inSaveOrder(async () => {
        if (!titleChanged) return;
        let documentToPersist = isActiveFile ? heldDocument : renamedInactiveDocument;
        if (!documentToPersist) return;
        if (isActiveFile && sameSession()) {
          documentToPersist = useMindMapStore.getState().document!;
        } else if (isActiveFile) {
          // Leaving the note saves its pending edits, so the title may be stored already.
          const stored = await loadMindmap(oldFilename, workspaceId ?? cloudWorkspace?.id);
          if (stored.frontmatter.title === documentToPersist.frontmatter.title) {
            heldDocument = stored;
            titlePersistedBeforeRename = true;
            return;
          }
          // A file may have changed meanwhile: only the title goes onto what it holds now.
          if (rollback || !stored.storage) documentToPersist = documentWithRootTitle(stored, documentToPersist.frontmatter.title!);
        }
        const revisionBeforeSave = useMindMapStore.getState().editRevision;
        const { storage, fileRevision } = await persistDocumentBeforeRename(documentToPersist, oldFilename);
        titlePersistedBeforeRename = true;
        if (!isActiveFile) {
          // A rollback writes over what was just saved.
          if (renamedInactiveDocument) renamedInactiveDocument = { ...renamedInactiveDocument, fileRevision };
          return;
        }
        heldDocument = { ...documentToPersist, storage: storage ?? documentToPersist.storage, fileRevision };
        // The whole open document was written, so its edits up to here are saved.
        if (sameSession()) useMindMapStore.getState().markSaved(revisionBeforeSave);
      });

      // The rename is done by then: a session that cannot be joined again does not undo it.
      const rejoinRoom = async (filename: string) => {
        if (!isStillOpen(filename, workspaceId)) return;
        await rejoinSession(
          useMindMapStore.getState().document!,
          () => isStillOpen(filename, workspaceId),
          "[BloomMD] Cloud sync is unavailable:",
        );
      };

      try {
        // A sidebar rename may target a file that is not open. Load that document so its root node
        // and frontmatter title are updated together with the filename.
        if (!targetDocument)
          targetDocument = await loadMindmap(oldFilename, cloudWorkspace?.id);
        const root = targetDocument.nodes.get(targetDocument.rootId);
        previousTitle = root?.title ?? targetDocument.frontmatter.title;
        titleChanged = Boolean(
          previousTitle !== title || targetDocument.frontmatter.title !== title,
        );
        if (titleChanged) {
          if (isActiveFile) {
            store.renameNode(targetDocument.rootId, title);
            heldDocument = useMindMapStore.getState().document;
          } else {
            renamedInactiveDocument = documentWithRootTitle(
              targetDocument,
              title,
            );
          }
        }

        if (newFilename === oldFilename) {
          if (!reconnectRemote) await persistRenamedDocument();
          else if (!roomTakesTitle && titleChanged) {
            await store.disconnectSync();
            leftRoom = true;
            await persistRenamedDocument();
            await rejoinRoom(oldFilename);
          }
          return { success: true, filename: oldFilename };
        }

        if (reconnectRemote) {
          // Closing the room first lets the sync server flush the title change before the filename
          // mutation. Refresh only the storage metadata afterwards; the local Y.Doc remains active.
          await store.disconnectSync();
          leftRoom = true;
          roomSavesTitle = roomTakesTitle && titleChanged;
          if (!roomTakesTitle) await persistRenamedDocument();
          const latest = await loadMindmap(
            oldFilename,
            activeDocument?.storage?.workspaceId ?? cloudWorkspace?.id,
          );
          if (latest.storage && isStillOpen(oldFilename, workspaceId))
            useMindMapStore.getState().setStorageMetadata(latest.storage);
        } else {
          await persistRenamedDocument();
          // A file's room is addressed by its filename. Leave it before the rename: whatever it
          // received afterwards would be saved under the old name (#798).
          if (inSyncRoom && isStillOpen(oldFilename, workspaceId)) {
            await store.disconnectSync();
            leftRoom = true;
          }
        }

        const response = await fetch(
          `/api/mindmaps/${encodeURIComponent(oldFilename)}${workspaceQuery(activeDocument?.storage?.mode === "database" ? activeDocument.storage.workspaceId : cloudWorkspace?.id)}`,
          {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ newFilename }),
          },
        );
        const payload = (await response.json().catch(() => ({}))) as {
          success?: boolean;
          newFilePath?: string;
          newFilename?: string;
          version?: number;
          code?: string;
          error?: string;
        };
        if (!response.ok || !payload.success || !payload.newFilePath) {
          const error = new Error(payload.error || copy.fileRenameFailed);
          error.name = payload.code || "FILE_RENAME_FAILED";
          throw error;
        }

        const actualFilename =
          payload.newFilename ||
          payload.newFilePath.split("/").pop() ||
          newFilename;
        updateTabs((tabs) =>
          renameTabFile(
            tabs,
            { source: "cloud", workspaceId: cloudWorkspace?.id ?? null, filename: oldFilename },
            actualFilename,
          ),
        );
        const stillOpen = isActiveFile && isStillOpen(oldFilename, workspaceId);
        if (stillOpen) {
          currentFileRef.current = actualFilename;
          // Keep the directory the server document was loaded with: in file mode it is what sets the
          // path apart from a folder file of the new name (see isLocalDoc).
          const loadedPath = useMindMapStore.getState().document?.filePath ?? "";
          setDocumentFilePath(renamedDocumentPath(loadedPath, oldFilename, actualFilename));
          const currentStorage = useMindMapStore.getState().document?.storage;
          if (payload.version != null && currentStorage?.mode === "database") {
            useMindMapStore
              .getState()
              .setStorageMetadata({
                ...currentStorage,
                version: payload.version,
              });
          }
        }
        if (stillOpen && reconnectRemote) await rejoinRoom(actualFilename);
        return { success: true, filename: actualFilename };
      } catch (error) {
        console.error("[BloomMD] File rename failed:", error);
        const current = useMindMapStore.getState();
        if (activeDocument && titleChanged && previousTitle) {
          if (sameSession()) {
            current.renameNode(activeDocument.rootId, previousTitle);
          } else if (heldDocument) {
            heldDocument = documentWithRootTitle(heldDocument, previousTitle);
          }
        }
        if (titlePersistedBeforeRename) {
          try {
            if (isActiveFile && activeDocument) {
              await persistRenamedDocument(true);
            } else if (renamedInactiveDocument && previousTitle) {
              const restored = documentWithRootTitle(renamedInactiveDocument, previousTitle);
              await inSaveOrder(() => persistDocumentBeforeRename(restored, oldFilename));
            }
          } catch (rollbackError) {
            console.error(
              "[BloomMD] Failed to roll back persisted file title:",
              rollbackError,
            );
          }
        } else if (roomSavesTitle && previousTitle) {
          // Undoing it on the canvas only reaches the server if the room is joined again in time.
          try {
            const stored = await loadMindmap(oldFilename, workspaceId ?? cloudWorkspace?.id);
            if (stored.frontmatter.title === title)
              await persistDocumentBeforeRename(documentWithRootTitle(stored, previousTitle), oldFilename);
          } catch (rollbackError) {
            console.error("[BloomMD] Failed to roll back the title stored by the room:", rollbackError);
          }
        }
        const conflict =
          error instanceof Error &&
          (error.name === "DOCUMENT_NAME_CONFLICT" ||
            error.name === "DOCUMENT_FILENAME_CONFLICT");
        const errorCode = error instanceof Error ? error.name : "";
        const message = conflict
          ? t.renameConflict
          : errorCode === "SYNC_ROOM_ACTIVE"
            ? copy.fileRenameRoomActive
            : errorCode === "SYNC_ROOM_PENDING"
              ? copy.fileRenameRoomPending
              : copy.fileRenameFailed;
        showNotice(message, activeDocument?.rootId);
        if (leftRoom && activeDocument && isStillOpen(oldFilename, workspaceId)) {
          await rejoinSession(
            activeDocument,
            () => isOpenCloudFile(oldFilename),
            "[BloomMD] Failed to reconnect after rename error:",
          );
          if (titleChanged && previousTitle && previousTitle !== title)
            stopTitleUndoRef.current = undoRefusedTitle(title, previousTitle, () => isStillOpen(oldFilename, workspaceId));
        }
        return { success: false, message };
      }
    },
    [
      browserWorkspaceFiles,
      cloudWorkspace,
      connectDocumentSync,
      rejoinSession,
      isOpenCloudFile,
      isStillOpen,
      openDocumentIsLocal,
      t.renameConflict,
      copy.fileRenameRoomActive,
      copy.fileRenameRoomPending,
      copy.fileRenameFailed,
      persistDocumentBeforeRename,
      inSaveOrder,
      setDocumentFilePath,
      updateTabs,
      showNotice,
      syncUrl,
    ],
  );

  const renameFileForTitle = useCallback(
    (oldFilename: string, title: string, options?: { area?: string; fromOpenDocument?: boolean }) => {
      const result = performRename(oldFilename, title, options);
      trackRename(pendingRenamesRef.current, oldFilename, result);
      return result;
    },
    [performRename],
  );

  const handleRootRename = useCallback(
    async ({ newTitle }: RootRenameEvent) => {
      const store = useMindMapStore.getState();
      const current = store.document;
      const filename = currentFileRef.current;
      // A discarded note keeps the new title on screen only: a rename would write the whole note.
      if (!current || !filename || isWorkspaceMindMap(current) || store.yDoc === discardedRef.current) {
        if (current) store.renameNode(current.rootId, newTitle);
        return;
      }
      await renameFileForTitle(filename, newTitle, { fromOpenDocument: true });
    },
    [renameFileForTitle],
  );

  // Version history of the open note (local folder or cloud; notes of a browser-local workspace have none)
  const historyAvailable = isHistoryAvailable({
    mapView,
    hasDocument: Boolean(document),
    isWorkspaceMindMap: Boolean(document && isWorkspaceMindMap(document)),
    localWorkspaceActive,
  });
  // The banner shares the column with the canvas only while it is shown, so other notes keep their layout.
  const showConflictBanner = Boolean(
    mapView === "document" &&
      conflictCopyOriginal &&
      conflictCopyOriginal.filename === currentFileRef.current,
  );

  const historyUrl = useCallback(() => {
    const current = useMindMapStore.getState().document;
    const filename = currentFileRef.current || current?.filePath || "";
    return `/api/mindmaps/${encodeURIComponent(filename)}/history${workspaceQuery(current?.storage?.mode === "database" ? current.storage.workspaceId : null)}`;
  }, []);

  const openHistory = useCallback(async () => {
    if (!historyAvailable) return;
    const store = useMindMapStore.getState();
    const current = store.document;
    if (!current || isWorkspaceMindMap(current)) return;
    // A save is what puts the previous version into the history: write what is still open first.
    // A note in a connected cloud session is persisted by its room.
    if (current.storage?.mode !== "database" || store.syncStatus !== "connected") {
      await toolbarRef.current?.triggerSave();
    }
    setHistoryCanRestore(true);
    setHistoryOpen(true);
  }, [historyAvailable]);

  const loadHistory = useCallback(async (): Promise<NoteRevision[]> => {
    const response = await fetch(historyUrl());
    if (!response.ok) throw new Error(`History request failed with HTTP ${response.status}`);
    const data = (await response.json()) as { revisions?: NoteRevision[]; canRestore?: boolean };
    setHistoryCanRestore(data.canRestore === true);
    return data.revisions ?? [];
  }, [historyUrl]);

  const restoreHistoryVersion = useCallback(
    async (revision: NoteRevision) => {
      const store = useMindMapStore.getState();
      const activeDocument = store.document;
      const filename = currentFileRef.current;
      if (!activeDocument || !filename || refusedForUnstoredInput()) throw new Error("RESTORE_FAILED");
      const activeStorage =
        activeDocument.storage?.mode === "database" ? activeDocument.storage : null;
      const reconnect = Boolean(
        syncUrl &&
        (activeStorage || store.syncProvider !== null || store.syncStatus !== "disconnected"),
      );
      const stillCurrent = () => isStillOpen(filename, activeDocument.storage?.workspaceId);
      // Built before the first await: it names the open document.
      const url = historyUrl();
      const rejoin = async (current: MindMapDocument, failure: string) => {
        if (!reconnect || !stillCurrent()) return;
        await rejoinSession(current, stillCurrent, failure);
      };
      try {
        // The sync server rejects document mutations while this client still occupies the room.
        if (reconnect) await store.disconnectSync();
        const response = await fetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ revisionId: revision.id }),
        });
        if (!response.ok) {
          const payload = (await response.json().catch(() => null)) as {
            code?: string;
          } | null;
          throw new Error(payload?.code ?? "RESTORE_FAILED");
        }
      } catch (error) {
        await rejoin(activeDocument, "[BloomMD] Failed to reconnect after a failed restore:");
        throw error;
      }
      // Another note was opened meanwhile: it stays as it is.
      if (!stillCurrent()) return;
      // Show the restored note, then join the session again.
      let restored: MindMapDocument;
      try {
        restored = await loadMindmap(filename, activeStorage?.workspaceId ?? cloudWorkspace?.id);
      } catch (error) {
        await rejoin(activeDocument, "[BloomMD] Failed to reconnect after a restore:");
        throw error;
      }
      if (!stillCurrent()) return;
      setDocument(restored);
      await rejoin(restored, "[BloomMD] Failed to reconnect after a restore:");
    },
    [cloudWorkspace?.id, connectDocumentSync, historyUrl, isStillOpen, refusedForUnstoredInput, rejoinSession, setDocument, syncUrl],
  );

  // The release button on the open card (#1596): the sync server refuses to store a map that this client still occupies, so the
  // session is left for the call, the stored map is shown afterwards and the session is joined again (as for a restore).
  const sendWithClosedSession = useCallback(
    async (send: () => Promise<Response>): Promise<Response> => {
      const store = useMindMapStore.getState();
      const activeDocument = store.document;
      const filename = currentFileRef.current;
      if (!activeDocument || !filename) return send();
      if (refusedForUnstoredInput()) throw new Error("RELEASE_BLOCKED");
      const activeStorage = activeDocument.storage?.mode === "database" ? activeDocument.storage : null;
      const reconnect = Boolean(syncUrl && (activeStorage || store.syncProvider !== null || store.syncStatus !== "disconnected"));
      const stillCurrent = () => isStillOpen(filename, activeDocument.storage?.workspaceId);
      const rejoin = async (current: MindMapDocument, failure: string) => {
        if (!reconnect || !stillCurrent()) return;
        await rejoinSession(current, stillCurrent, failure);
      };
      let response: Response;
      try {
        if (reconnect) await store.disconnectSync();
        response = await send();
      } catch (error) {
        await rejoin(activeDocument, "[BloomMD] Failed to reconnect after a failed release:");
        throw error;
      }
      if (!response.ok) {
        await rejoin(activeDocument, "[BloomMD] Failed to reconnect after a refused release:");
        return response;
      }
      if (!stillCurrent()) return response;
      let stored: MindMapDocument;
      try {
        stored = await loadMindmap(filename, activeStorage?.workspaceId ?? cloudWorkspace?.id);
      } catch {
        await rejoin(activeDocument, "[BloomMD] Failed to reconnect after a release:");
        return response;
      }
      if (!stillCurrent()) return response;
      setDocument(stored);
      await rejoin(stored, "[BloomMD] Failed to reconnect after a release:");
      return response;
    },
    [cloudWorkspace?.id, isStillOpen, refusedForUnstoredInput, rejoinSession, setDocument, syncUrl],
  );

  // Conflict copies point to their original, when it still exists.
  useEffect(() => {
    const filename = currentFileRef.current;
    if (!document || isWorkspaceMindMap(document) || localWorkspaceActive || !parseConflictCopy(filename)) {
      setConflictCopyOriginal(null);
      return;
    }
    let cancelled = false;
    const workspaceId = document.storage?.mode === "database" ? document.storage.workspaceId : cloudWorkspace?.id;
    void fetch(`/api/mindmaps${workspaceQuery(workspaceId)}`)
      .then(async (response) => (response.ok ? ((await response.json()) as { files?: Array<{ filename: string }> }) : null))
      .then((data) => {
        if (!cancelled) setConflictCopyOriginal({ filename, original: data?.files ? findConflictCopyOriginal(filename, data.files) : null });
      })
      .catch((error: unknown) => {
        console.error("[BloomMD] Looking up the original of a conflict copy failed:", error);
        if (!cancelled) setConflictCopyOriginal({ filename, original: null });
      });
    return () => {
      cancelled = true;
    };
  }, [cloudWorkspace?.id, document?.filePath, document?.storage?.mode, localWorkspaceActive]);

  const handleRenameFromSidebar = useCallback(
    (filename: string, title: string) => {
      if (cloudWorkspace?.role === "viewer") {
        showNotice(copy.readDenied);
        return;
      }
      const store = useMindMapStore.getState();
      const currentTitle =
        isOpenCloudFile(filename)
          ? store.document?.frontmatter.title
          : undefined;
      setRenameError(null);
      setRenameTarget({ filename, title: currentTitle || title });
      setFileBrowserOpen(false);
    },
    [cloudWorkspace?.role, copy.readDenied, isOpenCloudFile, showNotice],
  );

  const handleDeleteMindmap = useCallback(
    async (filename: string) => {
      if (cloudWorkspace?.role === "viewer") {
        showNotice(copy.readDenied);
        return;
      }

      const store = useMindMapStore.getState();
      const isActiveFile = isOpenCloudFile(filename);
      const activeDocument = isActiveFile ? store.document : null;
      const activeStorage =
        activeDocument?.storage?.mode === "database"
          ? activeDocument.storage
          : null;
      const reconnectRemote = Boolean(isActiveFile && activeStorage && syncUrl);
      let deleteCompleted = false;
      const workspaceId = activeStorage?.workspaceId ?? cloudWorkspace?.id;
      const query = workspaceQuery(workspaceId);

      try {
        if (reconnectRemote) {
          // The sync server rejects document mutations while this client still occupies the room.
          await store.disconnectSync();
        }

        const response = await fetch(
          `/api/mindmaps/${encodeURIComponent(filename)}${query}`,
          { method: "DELETE" },
        );
        const payload = (await response.json().catch(() => null)) as {
          code?: string;
          error?: string;
        } | null;
        if (!response.ok) {
          const error = new Error(payload?.error ?? t.deleteFailed);
          error.name = payload?.code ?? "DELETE_FAILED";
          throw error;
        }
        deleteCompleted = true;
        updateTabs((tabs) =>
          removeTab(tabs, tabKey({ source: "cloud", workspaceId: cloudWorkspace?.id ?? null, filename })),
        );

        if (!isActiveFile || !isStillOpen(filename, activeDocument?.storage?.workspaceId)) return;

        currentFileRef.current = "";
        setDocument(null);
        const filesResponse = await fetch(`/api/mindmaps${query}`);
        if (!filesResponse.ok) throw new Error(t.filesLoadFailed);
        const filesPayload = (await filesResponse.json()) as {
          files?: Array<{ filename: string }>;
        };
        const nextFile = filesPayload.files?.[0];
        if (nextFile && !currentFileRef.current) await openMindmap(nextFile.filename);
      } catch (error) {
        console.error("[BloomMD] Delete mindmap failed:", error);
        if (
          !deleteCompleted &&
          reconnectRemote &&
          activeDocument &&
          isStillOpen(filename, activeDocument.storage?.workspaceId)
        ) {
          await rejoinSession(
            activeDocument,
            () => isStillOpen(filename, activeDocument.storage?.workspaceId),
            "[BloomMD] Failed to reconnect after delete error:",
          );
        }
        const errorCode = error instanceof Error ? error.name : "";
        const message =
          errorCode === "SYNC_ROOM_ACTIVE"
            ? copy.deleteRoomActive
            : errorCode === "SYNC_ROOM_PENDING"
              ? copy.deleteRoomPending
              : errorCode === "VERSION_CONFLICT"
              ? t.documentConflict
              : deleteCompleted
                ? t.filesLoadFailed
                : t.deleteFailed;
        showNotice(message);
      }
    },
    [
      cloudWorkspace?.id,
      cloudWorkspace?.role,
      connectDocumentSync,
      rejoinSession,
      copy.readDenied,
      copy.deleteRoomActive,
      copy.deleteRoomPending,
      isOpenCloudFile,
      isStillOpen,
      openMindmap,
      setDocument,
      showNotice,
      syncUrl,
      updateTabs,
      t.deleteFailed,
      t.documentConflict,
      t.filesLoadFailed,
    ],
  );

  const renameFocusNodeIdRef = useRef<string | null>(null);
  const submitRename = useCallback(
    async (title: string, area?: string) => {
      if (!renameTarget) return false;
      const renameStore = useMindMapStore.getState();
      const wasActiveFile = isOpenCloudFile(renameTarget.filename);
      const focusNodeId = wasActiveFile
        ? (renameStore.selectedNodeId ?? renameStore.document?.rootId ?? null)
        : null;
      setRenameError(null);
      const result = await renameFileForTitle(renameTarget.filename, title, { area });
      if (!result.success) {
        setRenameError(result.message);
        return false;
      }
      setRenameRevealFilename(result.filename);
      // The dialog is still mounted in this tick. Focus the node once it is gone (effect below),
      // otherwise the unmount and the re-measure after the rename can undo the focus (#1187).
      renameFocusNodeIdRef.current = focusNodeId;
      setRenameTarget(null);
      return true;
    },
    [isOpenCloudFile, renameFileForTitle, renameTarget],
  );

  useEffect(() => {
    if (renameTarget) return;
    const nodeId = renameFocusNodeIdRef.current;
    if (!nodeId) return;
    renameFocusNodeIdRef.current = null;
    requestNodeFocus(nodeId);
  }, [renameTarget]);

  useEffect(() => {
    if (initialLoadStartedRef.current) return;
    initialLoadStartedRef.current = true;
    const loadWorkspace = async () => {
      const params = new URLSearchParams(window.location.search);
      let requestedWorkspaceId =
        params.get("workspace") ||
        window.localStorage.getItem(ACTIVE_WORKSPACE_STORAGE_KEY);
      const invitationToken = params.get("workspaceInvite");
      if (invitationToken) {
        const language = params.get("lang");
        const inviteQuery = language
          ? `?lang=${encodeURIComponent(language)}`
          : "";
        window.location.replace(
          `/invite/${encodeURIComponent(invitationToken)}${inviteQuery}`,
        );
        return null;
      }
      try {
        return await loadInitialMindmap(
          currentFileRef.current,
          requestedWorkspaceId,
        );
      } catch (error) {
        // A workspace can disappear while a tab is open (for example after an
        // invitation is revoked). Do not strand the user on a global Error page:
        // clear the stale context and retry the personal workspace once. If the
        // personal workspace is also unavailable, the original error still reaches
        // the visible recovery state below.
        if (!requestedWorkspaceId) throw error;
        clearActiveWorkspaceContext();
        params.delete("workspace");
        window.history.replaceState(
          {},
          "",
          `${window.location.pathname}${params.toString() ? `?${params.toString()}` : ""}`,
        );
        requestedWorkspaceId = null;
        return loadInitialMindmap(currentFileRef.current);
      }
    };
    loadWorkspace()
      .then((result) => {
        if (!result) return;
        const { document: doc, filename, workspace, loadIssues } = result;
        currentFileRef.current = filename;
        setServerLoadIssues(loadIssues);
        setCloudWorkspace(workspace);
        if (workspace) {
          window.localStorage.setItem(
            ACTIVE_WORKSPACE_STORAGE_KEY,
            workspace.id,
          );
          setActiveWorkspaceCookie(workspace.id);
        }
        setWorkspaceNameDraft(workspace?.name ?? "");
        setDocument(doc);
        setLoading(false);
      })
      .catch((err) => {
        setError(String(err));
        setLoading(false);
      });
  }, [setDocument]);

  useEffect(() => {
    if (window.localStorage.getItem(ONBOARDING_STORAGE_KEY) !== "1") {
      setOnboardingOpen(true);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/config")
      .then(async (response) => {
        if (!response.ok) throw new Error(await response.text());
        return response.json() as Promise<{ syncUrl?: string }>;
      })
      .then((config) => {
        if (!cancelled) setSyncUrl(config.syncUrl ?? "");
      })
      .catch((configError) => {
        console.warn(
          "[BloomMD] Runtime config could not be loaded:",
          configError,
        );
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const closeOnboarding = useCallback(() => {
    window.localStorage.setItem(ONBOARDING_STORAGE_KEY, "1");
    setOnboardingOpen(false);
  }, []);

  const openFeedbackDialog = useCallback(() => {
    setFeedbackStartedAt(Date.now());
    setFeedbackResult(null);
    setFeedbackOpen(true);
  }, []);

  const startWorkspaceRename = useCallback(() => {
    if (!cloudWorkspace) return;
    setWorkspaceNameDraft(cloudWorkspace.name);
    setWorkspaceRenameOpen(true);
  }, [cloudWorkspace]);

  const cancelWorkspaceRename = useCallback(() => {
    setWorkspaceNameDraft(cloudWorkspace?.name ?? "");
    setWorkspaceRenameOpen(false);
  }, [cloudWorkspace]);

  const submitWorkspaceRename = useCallback(
    async (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      if (!cloudWorkspace) return;
      setWorkspaceRenaming(true);
      try {
        const response = await fetch("/api/workspaces", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            workspaceId: cloudWorkspace.id,
            name: workspaceNameDraft,
          }),
        });
        const payload = (await response.json().catch(() => ({}))) as {
          workspace?: WorkspaceInfo;
          error?: string;
        };
        if (!response.ok || !payload.workspace)
          throw new Error(payload.error || copy.renameFailed);
        setCloudWorkspace(payload.workspace);
        setWorkspaceNameDraft(payload.workspace.name);
        setWorkspaceRenameOpen(false);
      } catch (renameError) {
        showNotice(
          renameError instanceof Error
            ? renameError.message
            : copy.renameFailed,
          null,
        );
      } finally {
        setWorkspaceRenaming(false);
      }
    },
    [cloudWorkspace, showNotice, workspaceNameDraft],
  );

  const switchCloudWorkspace = useCallback(
    (workspace: WorkspaceInfo) => {
      window.localStorage.setItem(ACTIVE_WORKSPACE_STORAGE_KEY, workspace.id);
      setActiveWorkspaceCookie(workspace.id);
      // The language lives in `?lang=` (#1026); carry it over or the new page starts on German (#1036).
      window.location.assign(
        withAppLocale(`/app?workspace=${encodeURIComponent(workspace.id)}`, locale),
      );
    },
    [locale],
  );

  const submitFeedback = useCallback(
    async (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      setFeedbackSubmitting(true);
      setFeedbackResult(null);
      const targetForm = event.currentTarget;
      const formData = new FormData(targetForm);
      formData.set(
        "route",
        `${window.location.pathname}${window.location.search}`,
      );
      try {
        const response = await fetch("/api/feedback", {
          method: "POST",
          body: formData,
        });
        const payload = (await response.json().catch(() => ({}))) as {
          error?: string;
          issueUrl?: string;
        };
        if (!response.ok) throw new Error(payload.error || copy.feedbackFailed);
        setFeedbackResult({
          kind: "success",
          message: copy.feedbackThanks,
          issueUrl: payload.issueUrl,
        });
        targetForm.reset();
        setFeedbackStartedAt(Date.now());
      } catch (feedbackError) {
        setFeedbackResult({
          kind: "error",
          message:
            feedbackError instanceof Error
              ? feedbackError.message
              : copy.feedbackFailed,
        });
      } finally {
        setFeedbackSubmitting(false);
      }
    },
    [],
  );

  // Auto-connect to sync server when document changes
  useEffect(() => {
    if (!documentId || !syncUrl) return;
    if (syncDisconnectTimerRef.current) {
      clearTimeout(syncDisconnectTimerRef.current);
      syncDisconnectTimerRef.current = null;
    }
    let cancelled = false;
    const current = useMindMapStore.getState().document;
    if (!current) return;
    if (
      browserWorkspaceRef.current &&
      isLocalDoc(current, browserWorkspaceFiles)
    )
      return;

    // Without a ticket there is no session and nothing would ever send what the user types (#1248):
    // ask again until it works, at once when the network comes back.
    const loop = keepJoining({
      join: (isCurrent) => connectDocumentSync(current, () => !cancelled && isCurrent()),
      hasSession: () => {
        const state = useMindMapStore.getState();
        return state.syncProvider !== null || state.syncStatus !== "disconnected";
      },
      wasLeft: useMindMapStore.getState().watchRoomDeparture(),
      onProblem: (problem, syncError) => {
        if (cancelled) return;
        if (problem) console.warn("[BloomMD] Cloud sync is unavailable:", syncError);
        setSessionProblem(problem);
      },
    });
    const reconnect = () => {
      const state = useMindMapStore.getState();
      if (state.syncProvider) state.retrySync();
      else loop.reconnect();
    };
    window.addEventListener("online", reconnect);

    return () => {
      cancelled = true;
      loop.stop();
      window.removeEventListener("online", reconnect);
      setSessionProblem(null);
      syncDisconnectTimerRef.current = setTimeout(() => {
        syncDisconnectTimerRef.current = null;
        useMindMapStore.getState().disconnectSync();
      }, 250);
    };
  }, [
    browserWorkspaceFiles,
    connectDocumentSync,
    document?.filePath,
    documentId,
    sessionAttempt,
    syncUrl,
  ]);

  // The active tab must always be in the visible part of the tab scroller (#1209): after every tab switch,
  // after tabs open, close or get renamed, and whenever the scroller or a tab changes its size (window resize,
  // header re-wrap, unsaved dot). Only `scrollLeft` of the scroller moves; the page itself never scrolls.
  const tabScrollSignature = visibleTabs.map((tab) => `${tab.key}\u0000${tab.title}`).join("\u0001");
  useEffect(() => {
    const scroller = tabScrollerRef.current;
    if (!scroller || typeof ResizeObserver === "undefined") return;
    const reveal = () => {
      const tabs = [...scroller.querySelectorAll<HTMLElement>('[role="tab"]')];
      const index = tabs.findIndex((tab) => tab.getAttribute("aria-selected") === "true");
      if (index < 0) return;
      const close = scroller.querySelectorAll<HTMLElement>('[data-testid="mindmap-tab-close"]')[index];
      const frame = scroller.getBoundingClientRect();
      const left = tabs[index]!.getBoundingClientRect().left - frame.left + scroller.scrollLeft;
      const right = (close ?? tabs[index]!).getBoundingClientRect().right - frame.left + scroller.scrollLeft;
      if (left < scroller.scrollLeft) scroller.scrollLeft = left;
      else if (right > scroller.scrollLeft + scroller.clientWidth) {
        // Not wider than the scroller: otherwise the start of the tab wins.
        scroller.scrollLeft = Math.min(left, right - scroller.clientWidth);
      }
    };
    const observer = new ResizeObserver(reveal);
    observer.observe(scroller);
    for (const tab of scroller.querySelectorAll('[role="tab"]')) observer.observe(tab);
    reveal();
    return () => observer.disconnect();
  }, [activeTabKey, tabScrollSignature, loading, hasUnsavedChanges]);

  if (loading) {
    return (
      <div className="h-dvh flex items-center justify-center">
        <div
          suppressHydrationWarning
          className="text-[var(--color-ink-faint)] text-lg font-[var(--font-display,Outfit,sans-serif)]"
        >
          {t.loading}
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="h-dvh flex items-center justify-center">
        <div className="text-red-500">{error}</div>
      </div>
    );
  }

  const localFileOpen = Boolean(
    browserWorkspaceName &&
    document &&
    !isWorkspaceMindMap(document) &&
    isLocalDoc(document, browserWorkspaceFiles),
  );
  const canNavigateBack =
    localFileOpen && mapView === "document" && !workspaceNavigationPending;
  const canNavigateForward =
    Boolean(
      browserWorkspaceName &&
      mapView === "workspace" &&
      forwardLocalFileAvailable &&
      forwardLocalFileRef.current &&
      browserWorkspaceFiles.some(
        (entry) => entry.path === forwardLocalFileRef.current,
      ),
    ) && !workspaceNavigationPending;

  // The active tab keeps full-contrast text: the brand orange on the light tint misses WCAG AA.
  const tabShell = (active: boolean) =>
    active
      ? "border-[#FF6B35]/50 bg-[var(--color-bloom-light)] text-[var(--color-ink)]"
      : "border-[var(--color-border)] bg-[var(--color-surface)] text-[var(--color-ink-muted)] hover:bg-[var(--color-surface-sunken)] hover:text-[var(--color-ink)]";
  const tabBack =
    mapView === "document" && !workspaceNavigationPending
      ? backTarget(openTabs, activeTabKey, canNavigateBack)
      : null;
  const tabBackLabel =
    tabBack?.kind === "document"
      ? `${copy.backToDocument} „${tabBack.tab.title}“`
      : copy.backToMap;
  const closeRequestTab = closeRequestKey
    ? openTabs.find((tab) => tab.key === closeRequestKey)
    : undefined;

  return (
    <div className={`${VIEWPORT_ROOT_CLASS} flex flex-col bg-[var(--color-surface)]`} data-testid="app-root">
      <WorkspaceLoadNotice
        issues={browserWorkspaceName ? folderLoadIssues : serverLoadIssues}
        failed={false}
        locale={locale}
        onRetry={async () => {
          if (browserWorkspaceName) {
            const workspace = browserWorkspaceRef.current;
            if (!workspace) return;
            const files = await workspace.refresh();
            setBrowserWorkspaceFiles(files);
            const current = useMindMapStore.getState().document;
            if (current && isWorkspaceMindMap(current)) {
              await loadBrowserWorkspaceDocument(workspace, files, "reload-browser-workspace");
              return;
            }
            const read = await readFolderNotes(workspace, files.slice(0, 500));
            setFolderLoadIssues(read.issues);
            setWorkspaceGraphFiles(read.files);
            return;
          }
          const response = await fetch(`/api/mindmaps${workspaceQuery(cloudWorkspace?.id)}`);
          if (!response.ok) throw new Error(`Listing failed: ${response.status}`);
          setServerLoadIssues(((await response.json()) as ApiListResponse).loadIssues ?? []);
        }}
      />
      {/* Header */}
      {/*
        From `sm` the header wraps instead of overflowing (#1209): a full row keeps its single 52 px height, a crowded one
        gets a second row. Items never shrink below their content, so nothing covers the tab bar and nothing leaves the window.
      */}
      <header className="relative z-40 min-h-13 shrink-0 overflow-visible border-b border-[var(--color-border)] bg-[var(--color-surface-raised)] flex items-center px-2 sm:flex-wrap sm:gap-y-1 sm:px-4 sm:py-1 h-13 sm:h-auto" data-testid="app-header">
        <button
          onClick={() => setFileBrowserOpen(true)}
          data-testid="open-file-browser"
          className="mr-3 p-2 pointer-coarse:p-[13px] rounded-lg hover:bg-[var(--color-surface-sunken)] transition-colors text-[var(--color-ink-faint)] hover:text-[var(--color-ink)]"
          title={copy.fileBrowser}
        >
          <Menu size={18} />
        </button>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={theme === "dark" ? "/logo-dark.svg" : "/logo.svg"}
          alt="BloomMD"
          className="h-7"
        />
        <button
          type="button"
          onClick={() => setAboutOpen(true)}
          className="ml-2 flex h-9 w-9 pointer-coarse:h-11 pointer-coarse:w-11 shrink-0 items-center justify-center rounded-md text-[var(--color-ink-faint)] hover:bg-[var(--color-surface-sunken)] hover:text-[var(--color-ink)] sm:hidden"
          title={t.aboutTitle}
          aria-label={t.aboutTitle}
          data-testid="mobile-about"
        >
          <Info size={18} aria-hidden="true" />
        </button>
        {cloudWorkspace && !localWorkspaceActive && (
          <div
            className="hidden items-center gap-1 md:flex"
            data-testid="cloud-workspace-chip"
          >
            {workspaceRenameOpen ? (
              <form
                onSubmit={(event) => void submitWorkspaceRename(event)}
                className="ml-3 flex min-w-0 items-center gap-1"
              >
                <Cloud
                  size={15}
                  className="shrink-0 text-[#FF6B35]"
                  aria-hidden="true"
                />
                <input
                  value={workspaceNameDraft}
                  onChange={(event) =>
                    setWorkspaceNameDraft(event.target.value)
                  }
                  className="h-8 pointer-coarse:h-11 w-44 rounded-md border border-[var(--color-border)] bg-[var(--color-surface)] px-2 text-xs font-semibold text-[var(--color-ink)] outline-none focus:border-[#FF6B35]"
                  aria-label={
                    locale === "en"
                      ? "Cloud workspace name"
                      : "Cloud-Workspace-Name"
                  }
                  data-testid="workspace-name-input"
                  disabled={workspaceRenaming}
                />
                <button
                  type="submit"
                  className="flex h-8 w-8 pointer-coarse:h-11 pointer-coarse:w-11 shrink-0 items-center justify-center rounded-md text-[var(--color-ink-muted)] hover:bg-[var(--color-surface-sunken)] disabled:opacity-50"
                  aria-label={
                    locale === "en"
                      ? "Save workspace name"
                      : "Workspace-Namen speichern"
                  }
                  title={
                    locale === "en"
                      ? "Save workspace name"
                      : "Workspace-Namen speichern"
                  }
                  disabled={workspaceRenaming}
                  data-testid="save-workspace-name"
                >
                  <Check size={16} />
                </button>
                <button
                  type="button"
                  className="flex h-8 w-8 pointer-coarse:h-11 pointer-coarse:w-11 shrink-0 items-center justify-center rounded-md text-[var(--color-ink-muted)] hover:bg-[var(--color-surface-sunken)]"
                  aria-label={
                    locale === "en" ? "Cancel rename" : "Umbenennen abbrechen"
                  }
                  title={
                    locale === "en" ? "Cancel rename" : "Umbenennen abbrechen"
                  }
                  onClick={cancelWorkspaceRename}
                  disabled={workspaceRenaming}
                >
                  <X size={16} />
                </button>
              </form>
            ) : (
              <WorkspaceManager
                activeWorkspace={cloudWorkspace}
                onWorkspaceChange={switchCloudWorkspace}
                onRename={startWorkspaceRename}
                onManageAgents={() => setWorkspaceAgentOpen(true)}
                openProposals={openProposals}
              />
            )}
            <button
              type="button"
              onClick={() => setWorkspaceAgentOpen(true)}
              className="relative flex h-8 w-8 pointer-coarse:h-11 pointer-coarse:w-11 shrink-0 items-center justify-center rounded text-[var(--color-ink-faint)] hover:bg-[var(--color-surface-sunken)] hover:text-[#FF6B35]"
              title={
                openProposals
                  ? locale === "en"
                    ? `Assign OpenClaw · ${openProposals} open proposals`
                    : `OpenClaw beauftragen · ${openProposals} offene Vorschläge`
                  : locale === "en" ? "Assign OpenClaw" : "OpenClaw beauftragen"
              }
              aria-label={
                openProposals
                  ? locale === "en"
                    ? `Assign OpenClaw, ${openProposals} open proposals`
                    : `OpenClaw beauftragen, ${openProposals} offene Vorschläge`
                  : locale === "en" ? "Assign OpenClaw" : "OpenClaw beauftragen"
              }
              data-testid="open-workspace-agent"
            >
              <Bot size={16} />
              {openProposals !== null && (
                <span
                  className="absolute -right-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-[#FF6B35] px-1 text-[10px] font-semibold leading-none text-white"
                  data-testid="open-proposals-badge"
                >
                  {openProposals > 99 ? "99+" : openProposals}
                </span>
              )}
            </button>
          </div>
        )}
        {cloudWorkspace?.role === "viewer" && !localWorkspaceActive && (
          <span
            className="ml-2 hidden rounded-md border border-amber-500/30 bg-amber-500/10 px-2 py-1 text-[11px] font-semibold text-amber-700 md:inline dark:text-amber-300"
            data-testid="workspace-read-only"
          >
            Nur Lesen
          </span>
        )}
        {browserWorkspaceName && (
          <div
            className="ml-3 flex items-center gap-1 rounded-md bg-[var(--color-surface-sunken)] p-0.5"
            role="group"
            aria-label={copy.mapView}
          >
            <button
              type="button"
              data-testid="workspace-navigation-back"
              onClick={handleBackToWorkspace}
              disabled={!canNavigateBack}
              title={`${copy.backToWorkspace} (Cmd/Ctrl+←)`}
              aria-label={copy.backToWorkspace}
              className="flex h-7 w-7 pointer-coarse:h-11 pointer-coarse:w-11 shrink-0 items-center justify-center rounded text-[var(--color-ink-faint)] transition hover:bg-[var(--color-surface-raised)] hover:text-[var(--color-ink)] disabled:cursor-not-allowed disabled:opacity-35"
            >
              <ArrowLeft size={14} aria-hidden="true" />
            </button>
            <button
              type="button"
              data-testid="workspace-navigation-forward"
              onClick={handleForwardToFile}
              disabled={!canNavigateForward}
              title={`${copy.forwardToFile} (Cmd/Ctrl+→)`}
              aria-label={copy.forwardToFile}
              className="flex h-7 w-7 pointer-coarse:h-11 pointer-coarse:w-11 shrink-0 items-center justify-center rounded text-[var(--color-ink-faint)] transition hover:bg-[var(--color-surface-raised)] hover:text-[var(--color-ink)] disabled:cursor-not-allowed disabled:opacity-35"
            >
              <ArrowRight size={14} aria-hidden="true" />
            </button>
            <button
              type="button"
              data-testid="map-view-document"
              aria-pressed={mapView === "document"}
              onClick={() => setMapView("document")}
              title={copy.documentView}
              className={`h-7 pointer-coarse:h-11 rounded px-2 text-xs font-semibold transition ${
                mapView === "document"
                  ? "bg-[var(--color-surface-raised)] text-[var(--color-ink)] shadow-sm"
                  : "text-[var(--color-ink-faint)]"
              }`}
            >
              {copy.documentView}
            </button>
            <button
              type="button"
              data-testid="map-view-workspace"
              aria-pressed={mapView === "workspace"}
              onClick={() => {
                if (!handleBackToWorkspace()) setMapView("workspace");
              }}
              title={copy.workspaceView}
              className={`h-7 pointer-coarse:h-11 rounded px-2 text-xs font-semibold transition ${
                mapView === "workspace"
                  ? "bg-[var(--color-surface-raised)] text-[var(--color-ink)] shadow-sm"
                  : "text-[var(--color-ink-faint)]"
              }`}
            >
              {copy.workspaceView}
            </button>
            <button
              type="button"
              data-testid="create-folder"
              onClick={() => setCreateKind("folder")}
              title={copy.createFolder}
              className="h-7 pointer-coarse:h-11 rounded px-2 text-xs font-semibold text-[var(--color-ink-faint)] hover:text-[var(--color-ink)]"
            >
              {copy.createFolder}
            </button>
            <button
              type="button"
              data-testid="create-file"
              onClick={() => {
                setCreateParent(workspaceCreationFolder(useMindMapStore.getState().document, useMindMapStore.getState().selectedNodeId));
                setCreateKind("file");
              }}
              title={copy.createFile}
              className="h-7 pointer-coarse:h-11 rounded px-2 text-xs font-semibold text-[var(--color-ink-faint)] hover:text-[var(--color-ink)]"
            >
              {copy.createFile}
            </button>
            <button
              type="button"
              data-testid="open-workspace-health"
              aria-pressed={healthOpen}
              onClick={() => setHealthOpen((open) => !open)}
              title={copy.check}
              className={`h-7 pointer-coarse:h-11 rounded px-2 text-xs font-semibold transition ${
                healthOpen
                  ? "bg-[var(--color-surface-raised)] text-[var(--color-ink)] shadow-sm"
                  : "text-[var(--color-ink-faint)]"
              }`}
            >
              {copy.check}
            </button>
          </div>
        )}
        {localWorkspaceActive && (
          <div
            className="ml-2 hidden min-w-0 items-center gap-1.5 rounded-md border border-emerald-600/25 bg-emerald-500/10 px-2.5 py-1.5 text-xs text-emerald-700 2xl:flex dark:text-emerald-300"
            data-testid="local-workspace-chip"
          >
            <ShieldCheck
              size={15}
              className="shrink-0"
              aria-label="Local workspace"
            />
            <span className="shrink-0 font-semibold">{copy.local}</span>
            <span className="max-w-40 truncate font-semibold">
              {browserWorkspaceName}
            </span>
          </div>
        )}
        {document && (
          <div className="ml-3 hidden items-center gap-2 2xl:flex">
            <div className="w-px h-5 bg-[var(--color-border)]" />
            <span className="text-sm text-[var(--color-ink-faint)] font-[var(--font-display,Outfit,sans-serif)]">
              {document.frontmatter.title}
            </span>
            <SyncStatus />
          </div>
        )}
        {visibleTabs.length > 0 && (
          <div
            className={`ml-3 flex min-w-0 max-w-[42vw] items-center gap-1 ${
              // With two or more tabs the bar keeps room for the active tab, its close button and the back button
              // (160 + 24 + 4 px, plus 28 + 4 px); on touch screens the controls are 44 px.
              visibleTabs.length > 1 ? "sm:min-w-[15rem] sm:pointer-coarse:min-w-[17rem]" : ""
            }`}
            data-testid="mindmap-tabs"
          >
            {tabBack && (
              <button
                type="button"
                data-testid="mindmap-tab-back"
                onClick={() => void handleBackToWorkspace()}
                title={`${tabBackLabel} (Cmd/Ctrl+←)`}
                aria-label={tabBackLabel}
                className="flex h-7 w-7 pointer-coarse:h-11 pointer-coarse:w-11 shrink-0 items-center justify-center rounded text-[var(--color-ink-faint)] transition hover:bg-[var(--color-surface-sunken)] hover:text-[var(--color-ink)]"
              >
                <ArrowLeft size={14} aria-hidden="true" />
              </button>
            )}
            {/*
              Tabs and their close buttons are siblings in one grid, not nested: a tablist may only own
              tabs, and a button inside a tab is a nested control. `contents` keeps both groups in the
              grid so each close button still sits right behind its tab.
            */}
            <div ref={tabScrollerRef} data-testid="mindmap-tab-scroller" className="grid min-w-0 auto-cols-max grid-flow-col items-stretch overflow-x-auto">
              <div role="tablist" aria-label={copy.documentTabs} className="contents">
                {visibleTabs.map((tab, index) => {
                  const active = tab.key === activeTabKey;
                  const unsaved = active && hasUnsavedChanges;
                  return (
                    <button
                      key={tab.key}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      style={{ gridColumn: index * 2 + 1, gridRow: 1 }}
                      onClick={() => void openTab(tab)}
                      onMouseDown={(event) => {
                        // Keeps the browser from starting autoscroll on a middle click.
                        if (event.button === 1) event.preventDefault();
                      }}
                      onAuxClick={(event) => {
                        if (event.button !== 1) return;
                        event.preventDefault();
                        requestTabClose(tab.key);
                      }}
                      className={`flex max-w-40 items-center gap-1.5 rounded-l-md border border-r-0 py-1 pointer-coarse:min-h-11 pl-2.5 pr-1 text-xs font-medium transition-colors ${tabShell(active)}`}
                      title={`${tab.title} — ${tab.filename}`}
                      data-testid="mindmap-tab"
                      data-filename={tab.filename}
                      data-unsaved={unsaved ? "true" : undefined}
                    >
                      {unsaved && (
                        <span
                          aria-hidden="true"
                          className="h-1.5 w-1.5 shrink-0 rounded-full bg-[#FF6B35]"
                          data-testid="mindmap-tab-unsaved"
                        />
                      )}
                      <span className="truncate">{tab.title}</span>
                      {/* A kept copy has the title of its original (#1378): the tab says which one is open. */}
                      {isKeptCopy(tab.filename) && <span className="shrink-0 text-[var(--color-ink-faint)]" data-testid="mindmap-tab-copy">({copy.tabCopy})</span>}
                      {unsaved && <span className="sr-only">{copy.tabUnsaved}</span>}
                    </button>
                  );
                })}
              </div>
              <div className="contents">
                {visibleTabs.map((tab, index) => (
                  <button
                    key={tab.key}
                    type="button"
                    data-testid="mindmap-tab-close"
                    data-filename={tab.filename}
                    disabled={visibleTabs.length <= 1}
                    style={{ gridColumn: index * 2 + 2, gridRow: 1 }}
                    onClick={() => requestTabClose(tab.key)}
                    aria-label={`${copy.closeTab}: ${tab.title}`}
                    title={`${copy.closeTab}: ${tab.title}`}
                    className={`mr-1 flex w-6 pointer-coarse:w-11 shrink-0 items-center justify-center rounded-r-md border border-l-0 text-xs transition-colors hover:bg-black/10 disabled:cursor-not-allowed disabled:opacity-35 disabled:hover:bg-transparent ${tabShell(tab.key === activeTabKey)}`}
                  >
                    <X size={12} aria-hidden="true" />
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}
        {browserWorkspaceSupported && (
          <div className="ml-2 hidden min-w-0 items-center gap-1 md:flex">
            <button
              type="button"
              onClick={() => void chooseBrowserWorkspace()}
              className="flex h-9 w-9 pointer-coarse:h-11 pointer-coarse:w-11 shrink-0 items-center justify-center rounded-md text-[var(--color-ink-faint)] hover:bg-[var(--color-surface-sunken)] hover:text-[var(--color-ink)]"
              title="Open local Markdown folder"
              aria-label="Open local Markdown folder"
              data-testid="open-browser-workspace"
            >
              <FolderOpen size={18} />
            </button>
            {browserWorkspaceName && (
              <>
                <ShieldCheck
                  size={15}
                  className="shrink-0 text-emerald-600"
                  aria-label="Local workspace"
                />
                {workspacePermission === "read" && (
                  // Finding this out from a failed save is too late. The prompt has to come from a
                  // click: browsers reject a permission request that no gesture triggered.
                  <button
                    type="button"
                    data-testid="workspace-readonly"
                    onClick={() => void requestWorkspaceWriteAccess()}
                    title={
                      locale === "en"
                        ? "This folder is read-only. Click to request write access."
                        : "Dieser Ordner ist nur zum Lesen freigegeben. Klicken, um Schreibzugriff anzufragen."
                    }
                    className="inline-flex h-7 pointer-coarse:h-11 shrink-0 items-center gap-1 rounded-md border border-amber-500/40 bg-amber-500/10 px-2 text-xs font-semibold text-amber-700 hover:bg-amber-500/20 dark:text-amber-400"
                  >
                    {copy.readOnly}
                  </button>
                )}
                <select
                  value={localFileOpen ? document?.filePath : ""}
                  onChange={(event) => void openLocalFile(event.target.value)}
                  className="hidden h-8 pointer-coarse:h-11 max-w-44 rounded-md border border-[var(--color-border)] bg-[var(--color-surface-raised)] px-2 text-xs text-[var(--color-ink)] md:block"
                  title={browserWorkspaceName}
                  aria-label="Local workspace file"
                >
                  <option value="" disabled>
                    {browserWorkspaceName}
                  </option>
                  {browserWorkspaceFiles.map((entry) => (
                    <option key={entry.path} value={entry.path}>
                      {entry.path}
                    </option>
                  ))}
                </select>
              </>
            )}
          </div>
        )}
        <div className="ml-4 hidden items-center gap-2 rounded-md border border-[var(--color-border)] bg-[var(--color-surface)] px-2.5 py-1.5 text-xs text-[var(--color-ink-muted)] 2xl:flex">
          <Keyboard size={14} className="text-[#FF6B35]" />
          <span>{copy.shortcuts}</span>
          <kbd className="rounded border border-[var(--color-border)] bg-[var(--color-surface-raised)] px-1.5 py-0.5 font-[var(--font-mono,monospace)] text-[10px] text-[var(--color-ink)]">
            ?
          </kbd>
        </div>
        <div
          className="pointer-events-none ml-2 hidden shrink-0 rounded-md border border-[var(--color-border)] bg-[var(--color-surface)] px-2.5 py-1.5 font-[var(--font-mono,monospace)] text-[11px] text-[var(--color-ink-muted)] 2xl:block"
          title={appBuildInfo.gitSha ?? appBuildInfo.displayVersion}
          data-testid="app-build-version"
        >
          {appBuildInfo.version}
          {appBuildInfo.shortSha ? ` · ${appBuildInfo.shortSha}` : ""}
        </div>
        <div className="ml-auto flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => void toolbarRef.current?.triggerSave()}
            disabled={!canWrite || documentReadOnly}
            className="disabled:opacity-30 flex h-9 w-9 pointer-coarse:h-11 pointer-coarse:w-11 shrink-0 items-center justify-center rounded-md text-[var(--color-ink-faint)] hover:bg-[var(--color-surface-sunken)] sm:hidden"
            title={copy.save}
            aria-label={copy.save}
          >
            <Save size={18} />
          </button>
          <div className="hidden items-center sm:flex">
            <Toolbar
              ref={toolbarRef}
              onReload={reloadOnRequest}
              onSaveFile={saveDocument}
              onNewFile={createMindmap}
              derivedViewActive={mapView === "workspace"}
              canWrite={canWrite}
              newMapAreas={newMapAreas}
              onToggleHelp={() => setHelpOpen((o) => !o)}
              onOpenAbout={() => setAboutOpen(true)}
              onToggleCommandPalette={() => setCommandPaletteOpen(true)}
              onOpenFeedback={openFeedbackDialog}
              onOpenOnboarding={() => setOnboardingOpen(true)}
              docsHref={localizedDocsUrl}
              accountHref={`/account?lang=${locale}`}
              onShareLink={document?.storage?.mode === "database" && !localWorkspaceActive ? shareReadOnlyLink : undefined}
              onOpenHistory={historyAvailable ? () => void openHistory() : undefined}
            />
          </div>
        </div>
      </header>
      <UnsentChangeBanner />
      <KeepCopyBanner
        onKeep={() => void keepMyVersion()}
        onOpen={(filename) => {
          openMindmap(filename).catch((openError: unknown) => {
            console.error("[BloomMD] Opening the copy failed:", openError);
            showNotice(String(openError), null);
          });
        }}
      />
      <KnowledgeReleaseBanner
        filename={
          mapView === "document" && !localWorkspaceActive && document?.storage?.mode === "database" && !isWorkspaceMindMap(document)
            ? document.filePath.split("/").pop() || document.filePath
            : null
        }
        workspaceId={document?.storage?.mode === "database" ? document.storage.workspaceId ?? null : null}
        revision={document?.storage?.version ?? null}
        locale={locale}
        withClosedSession={sendWithClosedSession}
      />
      <UnsentNotesBanner
        workspaceId={cloudWorkspace?.id ?? null}
        onOpen={(filename) => {
          openMindmap(filename).catch((openError: unknown) => {
            console.error("[BloomMD] Opening a note with unsent changes failed:", openError);
            showNotice(String(openError), null);
          });
        }}
      />

      {/* Modals */}
      {closeRequestTab && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
          onKeyDown={(event) => {
            if (event.key === "Escape") setCloseRequestKey(null);
          }}
        >
          <div
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="tab-close-title"
            aria-describedby="tab-close-body"
            data-testid="mindmap-tab-close-confirm"
            className="w-full max-w-sm rounded-xl border border-[var(--color-border)] bg-[var(--color-surface-raised)] p-5 shadow-xl"
          >
            <h2 id="tab-close-title" className="text-base font-semibold text-[var(--color-ink)]">
              {copy.closeUnsavedTitle}
            </h2>
            <p id="tab-close-body" className="mt-2 text-sm text-[var(--color-ink-muted)]">
              „{closeRequestTab.title}“ {copy.closeUnsavedBody}
            </p>
            <div className="mt-4 flex flex-wrap justify-end gap-2">
              <button
                type="button"
                data-testid="mindmap-tab-close-cancel"
                onClick={() => setCloseRequestKey(null)}
                className="rounded-md border border-[var(--color-border)] px-3 py-1.5 text-sm text-[var(--color-ink-muted)] hover:bg-[var(--color-surface-sunken)]"
              >
                {copy.cancelClose}
              </button>
              <button
                type="button"
                data-testid="mindmap-tab-close-discard"
                onClick={() => {
                  const key = closeRequestTab.key;
                  setCloseRequestKey(null);
                  // Discarding is the explicit choice: the edits no longer block leaving the document.
                  const state = useMindMapStore.getState();
                  state.discardUnsaved();
                  state.markSaved(state.editRevision);
                  discardedRef.current = state.yDoc;
                  void performTabClose(key).catch((closeError: unknown) => {
                    console.error("[BloomMD] Closing a tab failed:", closeError);
                    showNotice(String(closeError), null);
                  });
                }}
                className="rounded-md border border-[var(--color-border)] px-3 py-1.5 text-sm text-red-600 hover:bg-[var(--color-surface-sunken)]"
              >
                {copy.discardAndClose}
              </button>
              <button
                type="button"
                data-testid="mindmap-tab-close-save"
                autoFocus
                onClick={() => {
                  const key = closeRequestTab.key;
                  setCloseRequestKey(null);
                  // A later choice to save overrides a discard that is still on its way.
                  discardedRef.current = null;
                  useMindMapStore.getState().keepUnsaved();
                  void performTabClose(key).catch((closeError: unknown) => {
                    console.error("[BloomMD] Closing a tab failed:", closeError);
                    showNotice(String(closeError), null);
                  });
                }}
                className="rounded-md bg-[#FF6B35] px-3 py-1.5 text-sm font-semibold text-white hover:opacity-90"
              >
                {copy.saveAndClose}
              </button>
            </div>
          </div>
        </div>
      )}
      {shareLinksTarget && (
        <ShareLinksDialog
          filename={shareLinksTarget.filename}
          workspaceId={shareLinksTarget.workspaceId}
          locale={locale === "de" ? "de" : "en"}
          onClose={() => setShareLinksTarget(null)}
        />
      )}
      <FileBrowser
        open={fileBrowserOpen}
        onClose={() => setFileBrowserOpen(false)}
        onOpen={openMindmap}
        onRename={handleRenameFromSidebar}
        onDelete={handleDeleteMindmap}
        revealFilename={renameRevealFilename}
      />
      {cloudWorkspace && !localWorkspaceActive && (
        <>
          <WorkspaceAgentPanel
            open={workspaceAgentOpen}
            onClose={() => setWorkspaceAgentOpen(false)}
            workspace={cloudWorkspace}
            document={
              document?.storage?.mode === "database" &&
              document.storage.workspaceId === cloudWorkspace.id
                ? {
                    id: document.storage.documentId,
                    filename: document.filePath,
                    workspaceId: document.storage.workspaceId,
                  }
                : null
            }
            locale={locale}
            onApplied={() => reload(false)}
          />
        </>
      )}
      {renameTarget && (
        <RenameMindmapDialog
          open
          filename={renameTarget.filename}
          title={renameTarget.title}
          error={renameError}
          area={
            cloudWorkspace
              ? {
                  initial: cloudAreaOf(renameTarget.filename),
                  suggestions: cloudAreas,
                  filenameFor: (title, area) => renamedCloudFilename(renameTarget.filename, title, area),
                }
              : undefined
          }
          onSubmit={submitRename}
          onClose={() => {
            setRenameTarget(null);
            setRenameError(null);
          }}
        />
      )}
      <CommandPalette
        open={commandPaletteOpen}
        onClose={() => setCommandPaletteOpen(false)}
        onNew={() => toolbarRef.current?.triggerNew()}
        onNewFile={createMindmap}
        onSave={() => void toolbarRef.current?.triggerSave()}
        onImport={() => toolbarRef.current?.triggerImport()}
        canWrite={canWrite}
        onExport={() => toolbarRef.current?.triggerExport()}
        onReload={() => void reloadOnRequest()}
        onOpenHistory={historyAvailable ? () => void openHistory() : undefined}
        onOpenMindmap={openMindmap}
        searchContents
        loadLocalMaps={browserWorkspaceFiles.length > 0 ? loadLocalMapFiles : undefined}
      />
      {historyOpen && document && (
        <NoteHistoryDialog
          filename={currentFileRef.current || document.filePath}
          loadRevisions={loadHistory}
          onRestore={restoreHistoryVersion}
          canRestore={historyCanRestore}
          onClose={() => setHistoryOpen(false)}
        />
      )}
      <HelpModal
        open={helpOpen}
        onClose={() => setHelpOpen(false)}
        versionLabel={appBuildInfo.displayVersion}
        showWorkspaceNavigationShortcut
      />
      <AboutDialog
        open={aboutOpen}
        onClose={() => setAboutOpen(false)}
        buildInfo={aboutBuildInfo}
        platform="web"
      />
      {feedbackOpen && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-[#1A1A1A]/25 p-4 backdrop-blur-sm sm:items-center">
          <section
            className="flex max-h-[92vh] w-full max-w-2xl flex-col overflow-y-auto rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-raised)] shadow-2xl"
            aria-label={copy.feedbackDialog}
            data-testid="feedback-dialog"
          >
            <div className="flex items-start justify-between gap-4 border-b border-[var(--color-border)] px-5 py-4">
              <div>
                <h2 className="text-lg font-semibold text-[var(--color-ink)]">
                  {copy.feedbackDialog}
                </h2>
                <p className="mt-1 text-sm leading-6 text-[var(--color-ink-muted)]">
                  {locale === "en"
                    ? "Screenshots help with triage. Do not upload private Markdown content, credentials or personal data belonging to third parties."
                    : "Screenshots helfen bei der Triage. Bitte keine privaten Markdown-Inhalte, Zugangsdaten oder personenbezogenen Daten Dritter hochladen."}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setFeedbackOpen(false)}
                className="rounded-md p-2 text-[var(--color-ink-faint)] hover:bg-[var(--color-surface-sunken)] hover:text-[var(--color-ink)]"
                aria-label={copy.close}
              >
                <X size={18} />
              </button>
            </div>
            <form
              onSubmit={(event) => void submitFeedback(event)}
              className="grid gap-4 px-5 py-5"
            >
              <input
                type="hidden"
                name="formStartedAt"
                value={feedbackStartedAt}
              />
              <input
                type="text"
                name="website"
                tabIndex={-1}
                autoComplete="off"
                className="hidden"
                aria-hidden="true"
              />
              <input type="hidden" name="route" value="" />
              <p
                className="rounded-md border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-2 font-[var(--font-mono,monospace)] text-xs text-[var(--color-ink-muted)]"
                data-testid="feedback-build-version"
              >
                {locale === "en" ? "Version" : "Version"}:{" "}
                {appBuildInfo.displayVersion}{" "}
                {locale === "en"
                  ? "is included automatically."
                  : "wird automatisch mitgesendet."}
              </p>
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="grid gap-1.5 text-sm font-semibold text-[var(--color-ink)]">
                  {locale === "en" ? "Type" : "Typ"}
                  <select
                    name="type"
                    defaultValue="bug"
                    className="h-10 rounded-md border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-sm font-normal text-[var(--color-ink)]"
                  >
                    <option value="bug">Bug</option>
                    <option value="idea">
                      {locale === "en" ? "Idea" : "Idee"}
                    </option>
                    <option value="question">
                      {locale === "en" ? "Question" : "Frage"}
                    </option>
                    <option value="ux">UX</option>
                  </select>
                </label>
                <label className="grid gap-1.5 text-sm font-semibold text-[var(--color-ink)]">
                  {locale === "en" ? "Area" : "Bereich"}
                  <select
                    name="area"
                    defaultValue="web"
                    className="h-10 rounded-md border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-sm font-normal text-[var(--color-ink)]"
                  >
                    <option value="web">Web</option>
                    <option value="desktop">Desktop</option>
                    <option value="sync">Sync</option>
                    <option value="docs">Docs</option>
                    <option value="other">
                      {locale === "en" ? "Other" : "Sonstiges"}
                    </option>
                  </select>
                </label>
              </div>
              <label className="grid gap-1.5 text-sm font-semibold text-[var(--color-ink)]">
                {locale === "en" ? "Description" : "Beschreibung"}
                <textarea
                  name="message"
                  required
                  minLength={10}
                  maxLength={5_000}
                  rows={6}
                  placeholder={
                    locale === "en"
                      ? "What happened, what did you expect, and which file or folder action was involved?"
                      : "Was ist passiert, was hast du erwartet, und welche Datei-/Ordneraktion war beteiligt?"
                  }
                  className="resize-y rounded-md border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-2 text-sm font-normal leading-6 text-[var(--color-ink)] placeholder:text-[var(--color-ink-faint)]"
                />
              </label>
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="grid gap-1.5 text-sm font-semibold text-[var(--color-ink)]">
                  {locale === "en"
                    ? "Screenshot (optional)"
                    : "Screenshot (optional)"}
                  <input
                    name="screenshots"
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    multiple
                    className="rounded-md border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-2 text-sm font-normal text-[var(--color-ink)] file:mr-3 file:rounded-md file:border-0 file:bg-[var(--color-surface-sunken)] file:px-3 file:py-1.5 file:text-sm file:font-semibold file:text-[var(--color-ink)]"
                  />
                  <span className="text-xs font-normal text-[var(--color-ink-faint)]">
                    {locale === "en"
                      ? "PNG, JPEG or WebP, max. 10 MB per file."
                      : "PNG, JPEG oder WebP, max. 10 MB je Datei."}
                  </span>
                </label>
                <label className="grid gap-1.5 text-sm font-semibold text-[var(--color-ink)]">
                  {locale === "en" ? "Video optional" : "Video optional"}
                  <input
                    name="video"
                    type="file"
                    accept="video/mp4,video/webm,video/quicktime"
                    className="rounded-md border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-2 text-sm font-normal text-[var(--color-ink)] file:mr-3 file:rounded-md file:border-0 file:bg-[var(--color-surface-sunken)] file:px-3 file:py-1.5 file:text-sm file:font-semibold file:text-[var(--color-ink)]"
                  />
                  <span className="text-xs font-normal text-[var(--color-ink-faint)]">
                    {locale === "en"
                      ? "Max. 50 MB. Short recordings are enough."
                      : "Max. 50 MB. Kurze Aufnahmen reichen."}
                  </span>
                </label>
              </div>
              {feedbackResult && (
                <div
                  role="status"
                  className={`rounded-md border px-3 py-2 text-sm ${
                    feedbackResult.kind === "success"
                      ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                      : "border-red-500/30 bg-red-500/10 text-red-700 dark:text-red-300"
                  }`}
                  data-testid="feedback-result"
                >
                  {feedbackResult.message}
                  {feedbackResult.issueUrl && (
                    <a
                      href={feedbackResult.issueUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="ml-2 font-semibold underline"
                    >
                      {locale === "en" ? "Open issue" : "Issue öffnen"}
                    </a>
                  )}
                </div>
              )}
              <div className="flex flex-col gap-2 border-t border-[var(--color-border)] pt-4 sm:flex-row sm:justify-end">
                <button
                  type="button"
                  onClick={() => setFeedbackOpen(false)}
                  className="inline-flex h-10 items-center justify-center rounded-md border border-[var(--color-border-strong)] bg-[var(--color-surface-raised)] px-4 text-sm font-semibold text-[var(--color-ink)] hover:bg-[var(--color-surface-sunken)]"
                >
                  {copy.cancel}
                </button>
                <button
                  type="submit"
                  disabled={feedbackSubmitting}
                  className="inline-flex h-10 items-center justify-center gap-2 rounded-md bg-[#FF6B35] px-4 text-sm font-semibold text-white hover:bg-[#E95F2F] disabled:cursor-not-allowed disabled:opacity-60"
                  data-testid="submit-feedback"
                >
                  {feedbackSubmitting ? <Save size={16} /> : <Send size={16} />}
                  {feedbackSubmitting ? copy.sending : copy.send}
                </button>
              </div>
            </form>
          </section>
        </div>
      )}
      {conflict && (
        <ConflictDialog
          filename={conflict.filename}
          mine={conflict.mine}
          theirs={conflict.theirs}
          onDismiss={() => setConflict(null)}
          onResolve={async (resolution) => {
            let pending = conflict;
            setConflict(null);
            // A file note: its queued edits and its room still hold "mine", which would return over the
            // chosen version with the next keystroke (#1251). Drop the session, load, join again.
            // The choice applies to this note only.
            const stillChosen = () => {
              const open = useMindMapStore.getState().document;
              return (currentFileRef.current || open?.filePath) === pending.filename && open?.storage?.documentId === pending.documentId;
            };
            // Typed while the dialog was open: "mine" is what is on screen now (#1564).
            const { document: onScreen, yDoc, editRevision } = useMindMapStore.getState();
            const asked = askedAtRef.current;
            if (!pending.folder && onScreen && asked && asked.yDoc === yDoc && editRevision > asked.editRevision && stillChosen()) {
              pending = { ...pending, mine: serializeToMarkdown(onScreen), mineRevision: editRevision };
            }
            // "mine" taken at this revision also holds the input made since the save: the answer settles it,
            // so it must not arrive again from the queue (#1419, #1564). "Reload" stores nothing, so such
            // input stays queued. Counted in revisions: the markdown carries the time it was written.
            const settledRevision = resolution !== "reload" && pending.mineRevision === editRevision ? editRevision : pending.revision;
            // Asked again with what is on screen now: input made meanwhile must be part of "mine".
            const askAgain = (patch: Partial<typeof pending> = {}) => {
              const { document: open, editRevision: now } = useMindMapStore.getState();
              const taken = stillChosen() && open ? { mine: serializeToMarkdown(open), mineRevision: now } : {};
              setConflict({ ...pending, ...patch, ...taken });
            };
            const showStored = async () => {
              if (!stillChosen()) return;
              const current = useMindMapStore.getState().document;
              const rejoinFile = Boolean(syncUrl && current && !current.storage && !isLocalDoc(current, browserWorkspaceFiles));
              if (!rejoinFile || !current) {
                // What the dialog showed is settled now: its queued edits must not arrive a second time
                // at the next join (#1419). Input made since, also while the note is loading, is in none
                // of the answers, so then the queue stays. Asked only when the note is there.
                const dropSettled = () => {
                  const now = useMindMapStore.getState();
                  return now.yDoc === pending.yDoc && now.editRevision === settledRevision ? now.discardSync(true) : undefined;
                };
                return current?.storage?.mode === "database" ? reload(false, dropSettled) : reload();
              }
              // Loaded first: the queued edits are only dropped once the chosen version is here.
              const stored = await loadMindmap(currentFileRef.current || current.filePath).catch(() => null);
              if (!stored) return askAgain();
              if (!stillChosen()) return;
              const adopted = await adoptStored(stored, currentFileRef.current || current.filePath);
              // The other tab's version is still queued: the dialog asks again.
              // "theirs" is what was just read: after "keep mine" the file no longer holds the old one.
              if (adopted === "not-kept") return askAgain({ theirs: serializeToMarkdown(stored), theirVersion: stored.storage?.version ?? pending.theirVersion });
              if (adopted === "adopted") await connectDocumentSync(stored);
            };
            if (pending.folder) {
              const workspace = browserWorkspaceRef.current;
              if (!workspace) return setConflict(pending);
              try {
                await resolveFolderConflict(workspace, { ...pending, path: pending.filename }, resolution, withNewDocumentId);
              } catch (error) {
                return setConflict(error instanceof FolderFileChangedError ? { ...pending, theirs: error.theirs } : pending);
              }
              if (resolution === "save-copy") setBrowserWorkspaceFiles(await workspace.refresh());
              if (!stillChosen()) return;
              await rereadAfterFolderConflict(resolution, {
                markSaved: () => useMindMapStore.getState().markSaved(useMindMapStore.getState().editRevision),
                hold: () => {
                  const held = useMindMapStore.getState().yDoc;
                  discardedRef.current = held;
                  return () => {
                    if (discardedRef.current === held) discardedRef.current = null;
                  };
                },
                // Input made during the read stays on screen.
                reread: () => reload(true),
              }).catch((readError: unknown) => showNotice(String(readError), null));
              return;
            }
            if (resolution === "reload") {
              await showStored();
              return;
            }
            if (resolution === "keep-mine") {
              // Replaces only the version the dialog showed, a later change is asked about again (#1406):
              // a file by its content, a database document by its version.
              const kept = await fetch(
                `/api/mindmaps/${encodeURIComponent(pending.filename)}${workspaceQuery(pending.workspaceId)}`,
                {
                  method: "PUT",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({
                    markdown: pending.mine,
                    expectedVersion: pending.theirVersion ?? undefined,
                    baseRevisions: [fileRevisionOf(pending.filename, pending.theirs)],
                  }),
                },
              );
              // Nothing is dropped before "mine" is stored.
              if (!kept.ok) {
                const newer = kept.status === 409 ? ((await kept.json()) as { conflict?: { markdown: string; version: number | null } }).conflict : undefined;
                return askAgain(newer ? { theirs: newer.markdown, theirVersion: newer.version } : {});
              }
              await showStored();
              return;
            }
            // Save copy: keep both versions instead of making the user pick a loser.
            const copyName =
              pending.filename.replace(/\.md$/i, "") +
              `-kopie-${Date.now()}.md`;
            const copied = await fetch(`/api/mindmaps${workspaceQuery(pending.workspaceId)}`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                filename: copyName,
                markdown: withNewDocumentId(pending.mine),
              }),
            });
            if (!copied.ok) return askAgain();
            await showStored();
          }}
        />
      )}

      {onboardingOpen && (
        <div className="fixed inset-0 z-40 flex items-end justify-center bg-[#1A1A1A]/20 p-4 backdrop-blur-sm sm:items-center">
          <section
            data-testid="onboarding-panel"
            // Scrollable: the panel grew past the viewport once the beta scope was added, which put
            // the footer buttons out of reach on short screens.
            className="flex max-h-[90vh] w-full max-w-xl flex-col overflow-y-auto rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-raised)] shadow-2xl"
            aria-label={`BloomMD ${copy.onboarding}`}
          >
            <div className="flex items-start justify-between gap-4 border-b border-[var(--color-border)] px-5 py-4">
              <div>
                <h2 className="text-lg font-semibold text-[var(--color-ink)]">
                  {copy.onboarding}
                </h2>
                <p className="mt-1 text-sm leading-6 text-[var(--color-ink-muted)]">
                  {locale === "en"
                    ? "BloomMD is faster when you know the canvas actions and shortcuts."
                    : "BloomMD ist schneller, wenn du die Canvas-Aktionen und Shortcuts kennst."}
                </p>
              </div>
              <button
                type="button"
                onClick={closeOnboarding}
                data-testid="close-onboarding"
                className="rounded-md p-2 text-[var(--color-ink-faint)] hover:bg-[var(--color-surface-sunken)] hover:text-[var(--color-ink)]"
                aria-label={copy.close}
              >
                <X size={18} />
              </button>
            </div>
            <div className="grid gap-3 px-5 py-5">
              {(locale === "en"
                ? [
                    {
                      icon: MousePointer2,
                      title: "Select a node",
                      detail:
                        "Click a node. The selection controls all structure shortcuts.",
                    },
                    {
                      icon: Plus,
                      title: "Extend the structure",
                      detail: "Press Tab for a child or Enter for a sibling.",
                    },
                    {
                      icon: Keyboard,
                      title: "Navigate",
                      detail:
                        "Use the arrow keys: right child, left parent, up/down siblings.",
                    },
                    {
                      icon: Save,
                      title: "Save",
                      detail: "Cmd+S writes the current Markdown file back.",
                    },
                    {
                      icon: HelpCircle,
                      title: "Open help",
                      detail: "Press ? or F1 for the complete shortcut list.",
                    },
                  ]
                : [
                    {
                      icon: MousePointer2,
                      title: "Node auswählen",
                      detail:
                        "Klicke eine Node an. Die Auswahl steuert alle Struktur-Shortcuts.",
                    },
                    {
                      icon: Plus,
                      title: "Struktur erweitern",
                      detail:
                        "Drücke Tab für ein Kind oder Enter für einen Sibling.",
                    },
                    {
                      icon: Keyboard,
                      title: "Navigieren",
                      detail:
                        "Nutze Pfeiltasten: rechts Kind, links Parent, hoch/runter Siblings.",
                    },
                    {
                      icon: Save,
                      title: "Speichern",
                      detail:
                        "Cmd+S schreibt die aktuelle Markdown-Datei zurück.",
                    },
                    {
                      icon: HelpCircle,
                      title: "Hilfe öffnen",
                      detail:
                        "Drücke ? oder F1 für die komplette Shortcut-Liste.",
                    },
                  ]
              ).map((item) => (
                <div
                  key={item.title}
                  className="flex gap-3 rounded-md border border-[var(--color-border)] bg-[var(--color-surface)] p-3"
                >
                  <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-[var(--color-bloom-light)] text-[#FF6B35]">
                    <item.icon size={18} />
                  </div>
                  <div>
                    <h3 className="text-sm font-semibold text-[var(--color-ink)]">
                      {item.title}
                    </h3>
                    <p className="mt-0.5 text-sm leading-5 text-[var(--color-ink-muted)]">
                      {item.detail}
                    </p>
                  </div>
                </div>
              ))}
            </div>
            <div
              className="border-t border-[var(--color-border)] px-5 py-4"
              data-testid="onboarding-beta-scope"
            >
              <h3 className="text-sm font-semibold text-[var(--color-ink)]">
                {locale === "en"
                  ? "What this beta includes"
                  : "Was in dieser Beta enthalten ist"}
              </h3>
              <p className="mt-1.5 text-sm leading-6 text-[var(--color-ink-muted)]">
                {locale === "en" ? (
                  <>
                    Web and desktop are the core. Team collaboration runs as a
                    beta through shared cloud workspaces.{" "}
                    <strong className="font-semibold text-[var(--color-ink)]">
                      Mobile is not available.
                    </strong>
                  </>
                ) : (
                  <>
                    Web und Desktop sind der Kern. Team-Kollaboration läuft als
                    Beta über gemeinsame Cloud-Workspaces.{" "}
                    <strong className="font-semibold text-[var(--color-ink)]">
                      Mobile ist nicht verfügbar.
                    </strong>
                  </>
                )}
              </p>
              <p className="mt-2 text-sm leading-6 text-[var(--color-ink-muted)]">
                {locale === "en"
                  ? "During the beta, do not upload anything whose loss would be a problem — no credentials or personal data of third parties. Work locally for real work."
                  : "Lade während der Beta nichts hoch, dessen Verlust ein Problem wäre — keine Zugangsdaten, keine personenbezogenen Daten Dritter. Für echte Arbeit lokal arbeiten."}
              </p>
              <div className="mt-3 flex flex-wrap gap-4 text-sm">
                <button
                  type="button"
                  onClick={openFeedbackDialog}
                  data-testid="onboarding-feedback-link"
                  className="inline-flex items-center gap-1.5 font-semibold text-[#C94D20] hover:underline"
                >
                  {locale === "en"
                    ? "Report feedback or a bug"
                    : "Feedback oder Bug melden"}
                </button>
                <a
                  href={localizedDocsUrl}
                  data-testid="onboarding-docs-link"
                  className="inline-flex items-center gap-1.5 font-semibold text-[#C94D20] hover:underline"
                >
                  {copy.documentation}
                </a>
                <a
                  href={`/beta?lang=${locale}`}
                  className="inline-flex items-center gap-1.5 font-semibold text-[#C94D20] hover:underline"
                >
                  {locale === "en" ? "View beta scope" : "Beta-Umfang ansehen"}
                </a>
              </div>
            </div>
            <div className="flex flex-col gap-2 border-t border-[var(--color-border)] px-5 py-4 sm:flex-row sm:justify-end">
              <button
                type="button"
                onClick={() => setHelpOpen(true)}
                data-testid="show-shortcuts-from-onboarding"
                className="inline-flex h-10 items-center justify-center gap-2 rounded-md border border-[var(--color-border-strong)] bg-[var(--color-surface-raised)] px-4 text-sm font-semibold text-[var(--color-ink)] hover:bg-[var(--color-surface-sunken)]"
              >
                <Keyboard size={16} />
                {copy.showShortcuts}
              </button>
              <button
                type="button"
                onClick={closeOnboarding}
                data-testid="accept-onboarding"
                className="inline-flex h-10 items-center justify-center gap-2 rounded-md bg-[#FF6B35] px-4 text-sm font-semibold text-white hover:bg-[#E95F2F]"
              >
                <CheckCircle2 size={16} />
                {copy.understood}
              </button>
            </div>
          </section>
        </div>
      )}

      {createKind && (
        <CreateEntryDialog
          kind={createKind}
          folders={browserWorkspaceRef.current?.folders() ?? []}
          defaultParent={createKind === "file" ? createParent : ""}
          loadCustomTemplates={loadCustomTemplates}
          onClose={() => setCreateKind(null)}
          onCreate={async (path, content) => {
            await createEntry(createKind, path, content);
            return path;
          }}
        />
      )}

      {/* Stays while the edits exist on this screen only; it must not cover the toolbar or take clicks. */}
      {notSaving && (
        <div
          role="alert"
          data-testid="unsaved-no-session"
          className="pointer-events-none fixed inset-x-4 bottom-20 z-50 mx-auto max-w-lg rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-center text-sm text-amber-900 shadow-lg"
        >
          {noSessionText}
        </div>
      )}
      {notice && (
        <div
          role="status"
          data-testid="app-notice"
          // While a queue is on hold (#1378) the way out is a button under the header: stay clear of it.
          // An open conflict dialog has its buttons at the bottom, and hides the one under the header.
          className={`fixed right-4 ${conflict ? "top-2" : keptQueueLeave() === null ? "top-16" : "bottom-20"} z-50 flex w-[min(32rem,calc(100vw-2rem))] items-start gap-3 rounded-md border border-amber-300 bg-amber-50 px-3 py-2.5 text-sm leading-5 text-amber-900 shadow-lg`}
        >
          <span className="min-w-0 flex-1">
            <span className="block">{notice.message}</span>
            {notice.nodeId && (
              <button
                type="button"
                onClick={() => focusNoticeNode(notice.nodeId!)}
                className="mt-1 inline-flex max-w-full items-center rounded text-xs font-semibold text-amber-950 underline underline-offset-2 hover:text-[#C94D20]"
                data-testid="app-notice-node-link"
              >
                <span className="truncate">
                  {copy.showNode}: {notice.nodeTitle || notice.nodeId}
                </span>
              </button>
            )}
          </span>
          <button
            type="button"
            onClick={() => setNotice(null)}
            aria-label={copy.closeNotice}
            className="shrink-0 rounded p-0.5 hover:bg-amber-100"
          >
            <X size={16} />
          </button>
        </div>
      )}

      {missingTab && (
        <div role="alertdialog" aria-modal="true" aria-label={t.missingNote} onKeyDown={(event) => { if (event.key === "Tab") event.preventDefault(); }} className="fixed inset-0 z-[60] flex items-center justify-center bg-[var(--color-paper)]">
          <div className="flex flex-col items-center gap-4 p-6">
            <p>{t.missingNote}</p>
            <p className="text-sm">{missingTab.title}</p>
            <button type="button" autoFocus className="rounded border px-4 py-2" onClick={() => {
              updateTabs((tabs) => removeTab(tabs, missingTab.key));
              setMissingTab(null);
            }}>{copy.closeTab}</button>
          </div>
        </div>
      )}
      {/* Main area */}
      <div className="flex flex-1 min-h-0">
        <div className={`h-full min-w-0 flex-1 ${showConflictBanner ? "flex flex-col" : ""}`}>
          {showConflictBanner && conflictCopyOriginal && (
            <ConflictCopyBanner
              filename={conflictCopyOriginal.filename}
              originalFilename={conflictCopyOriginal.original}
              onOpenOriginal={(original) => void openMindmap(original)}
            />
          )}
          <div className={showConflictBanner ? "min-h-0 flex-1" : "h-full"}>
          {mapView === "workspace" ? (
            <div className="relative h-full w-full">
              {workspaceMapError && (
                <p
                  data-testid="workspace-map-notice"
                  className="absolute inset-x-0 top-0 z-10 border-b border-[var(--color-border)] bg-[var(--color-surface-raised)] px-4 py-2 text-center text-xs text-[var(--color-ink-muted)]"
                >
                  {workspaceMapError}
                </p>
              )}
              <WorkspaceMap
                files={workspaceGraphFiles}
                workspaceKey={browserWorkspaceName ?? "cloud"}
                viewport={workspaceMapViewportRef.current}
                onViewportChange={(view) => { workspaceMapViewportRef.current = view; }}
                onOpenFile={(path) => {
                  void openLocalFile(path, false, { kind: "map" }).catch((openError: unknown) => {
                    console.error("[BloomMD] Opening a file from the map failed:", openError);
                    showNotice(String(openError), null);
                  });
                }}
              />
            </div>
          ) : (
            <MindMapCanvas
              onRootRename={handleRootRename}
              onAskAgent={
                cloudWorkspace &&
                !localWorkspaceActive &&
                document?.storage?.mode === "database" &&
                selectedAgentNode &&
                agentActivity.activeAgentCount > 0
                  ? () => {
                      setEditorVisible(true);
                      setNodeAgentOpen(true);
                    }
                  : undefined
              }
              agentActivity={selectedAgentActivity}
            />
          )}
          </div>
        </div>
        {healthOpen && (
          <div className="w-80 shrink-0">
            <WorkspaceHealth
              files={workspaceGraphFiles}
              resources={browserWorkspaceRef.current?.resourcePaths()}
              onClose={() => setHealthOpen(false)}
              onOpenFile={(path) => {
                void openLocalFile(path, false, { kind: "map" }).catch((openError: unknown) => {
                  console.error("[BloomMD] Opening a file from the health panel failed:", openError);
                  showNotice(String(openError), null);
                });
              }}
            />
          </div>
        )}
        {mapView === "document" &&
          !healthOpen &&
          !readingMode &&
          selectedNodeId &&
          (editorVisible || nodeAgentOpen) && (
            <ResizableEditor
              agentOpen={nodeAgentOpen}
              agentBadge={
                selectedAgentActivity.queuedOrRunning +
                selectedAgentActivity.pendingProposals
              }
              onAgentOpenChange={setNodeAgentOpen}
              footer={
                cloudWorkspace &&
                !localWorkspaceActive &&
                document?.storage?.mode === "database" &&
                document.storage.workspaceId === cloudWorkspace.id ? (
                  <NodeComments
                    workspaceId={document.storage.workspaceId}
                    filename={document.filePath}
                    nodeId={selectedNodeId}
                    locale={locale}
                  />
                ) : undefined
              }
              agentPanel={
                cloudWorkspace &&
                !localWorkspaceActive &&
                document?.storage?.mode === "database" &&
                selectedAgentNode ? (
                  <WorkspaceAgentPanel
                    open={nodeAgentOpen}
                    onClose={() => setNodeAgentOpen(false)}
                    workspace={cloudWorkspace}
                    document={
                      document.storage.workspaceId === cloudWorkspace.id
                        ? {
                            id: document.storage.documentId,
                            filename: document.filePath,
                            workspaceId: document.storage.workspaceId,
                          }
                        : null
                    }
                    locale={locale}
                    onApplied={async () => {
                      await reload(false);
                      await refreshAgentActivity();
                    }}
                    mode="node"
                    node={selectedAgentNode}
                    variant="sidebar"
                  />
                ) : undefined
              }
            />
          )}
      </div>
    </div>
  );
}
