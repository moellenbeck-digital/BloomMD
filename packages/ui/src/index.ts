export { MindMapCanvas, type MindMapCanvasProps } from "./components/MindMapCanvas";
export { MindMapPreview, type MindMapPreviewProps } from "./components/MindMapPreview";
export { MindMapNode } from "./components/MindMapNode";
export { MindMapEdge } from "./components/MindMapEdge";
export { LazyNodeEditor } from "./components/LazyNodeEditor";
export { ResizableEditor } from "./components/ResizableEditor";
export { Toolbar, type ToolbarHandle } from "./components/Toolbar";
export { buildExportFile, bytesToBase64, downloadExportFile, EXPORT_FORMATS, exportFilename, type ExportFile, type ExportFormat } from "./export/export-file";
export { buildTextExport } from "./export/export-file";
export { DELIVER_EXPORT_EVENT, type DeliverExportDetail } from "./visuals/visual-export";
export { exportMapFile } from "./export/run-map-export";
export { MapExportError } from "./export/capture-map";
export { FileBrowser, fileEntryIsActive } from "./components/FileBrowser";
export { CommandPalette } from "./components/CommandPalette";
export { HelpModal } from "./components/HelpModal";
export { AboutDialog, type AboutBuildInfo, type AboutDialogPlatform, type AboutDialogProps, type AboutUpdateInfo } from "./components/AboutDialog";
export { FileContextMenu } from "./components/FileContextMenu";
export { RenameMindmapDialog, type RenameMindmapDialogProps } from "./components/RenameMindmapDialog";
export { useMindMapStore, configureLayoutWorker, fileBaseRevisions } from "./hooks/useMindMapStore";
// For tests of the host apps that run with an offline queue (#1372).
export { setOfflineStorageForTests } from "./hooks/useMindMapStore";
export { createMemoryOfflineStorage } from "./sync/offline-queue";
export type { CanvasMode, BranchSnapshot, LocalViewState } from "./hooks/useMindMapStore";
export { useKeyboardShortcuts, focusRichEditorWhenReady } from "./hooks/useKeyboardShortcuts";
export { layoutMindMap, type MindMapNodeData, type EdgeMode, type EdgeRelation, type RootRenameEvent } from "./hooks/useMindMapLayout";
export { LocaleProvider, useLocale } from "./i18n/LocaleContext";
export { useTheme, type Theme } from "./hooks/useTheme";
export {
  THEME_PRESETS,
  contrastRatio,
  deriveCustomTokens,
  isHexColor,
  validateCustomTheme,
  type CustomTheme,
  type CustomThemeError,
  type CustomThemeValidation,
  type ThemeBase,
  type ThemePreset,
} from "./utils/theme-custom";
export { ThemeCustomDialog, type ThemeCustomDialogProps } from "./components/ThemeCustomDialog";
export { requestNodeFocus } from "./utils/nodeFocus";
export { OPEN_MAP_LINK_EVENT, mapLinkSelection, type OpenMapLinkRequest } from "./utils/mapLinkNavigation";
export { workspaceCreationFolder, resolveWorkspaceSourceNode, type WorkspaceSourceTarget } from "./utils/workspaceSource";
export { useVisualViewport } from "./hooks/useVisualViewport";
export { VIEWPORT_ROOT_CLASS, VIEWPORT_ROOT_FILL_CLASS } from "./utils/visual-viewport";
export { type Locale, type Translations } from "./i18n/translations";
export { SyncProvider } from "./sync/SyncProvider";
export { SyncStatus } from "./components/SyncStatus";
export { UnsentChangeBanner } from "./components/UnsentChangeBanner";
export { KeepCopyBanner } from "./components/KeepCopyBanner";
export { keepAsCopy, keepQueuedElsewhere, keptQueueLeave, writeAndReadBack, type KeepCopyDeps, type KeepCopyOutcome } from "./sync/keep-as-copy";
export { useKeepOpenFieldOnUnload } from "./hooks/useKeepOpenFieldOnUnload";
export { UnsentNotesBanner } from "./components/UnsentNotesBanner";
export {
  SYNC_ORIGIN,
  type SyncStatus as SyncStatusType,
  type SyncFailure,
  type SyncFailureKind,
  type AwarenessIdentity,
  type AwarenessUserState,
} from "./sync/types";
export { getPresenceInitials, getPresenceLabel } from "./sync/presence";
export { type RemoteUser } from "./hooks/useMindMapStore";
export { ConflictDialog, type ConflictResolution } from "./components/ConflictDialog";
export { ConflictCopyBadge } from "./components/ConflictCopyBadge";
export { ConflictCopyBanner, type ConflictCopyBannerProps } from "./components/ConflictCopyBanner";
export { NoteHistoryDialog, type NoteHistoryDialogProps } from "./components/NoteHistoryDialog";
export { WorkspaceMap, type WorkspaceMapProps, type WorkspaceMapViewport } from "./components/WorkspaceMap";
export { GraphLayerControls, type GraphLayerControlsProps } from "./components/GraphLayerControls";
export { layoutWorkspaceMap, type WorkspaceMapNodeData } from "./hooks/useWorkspaceMapLayout";
export { WorkspaceHealth, type WorkspaceHealthProps } from "./components/WorkspaceHealth";
export { CreateEntryDialog, type CreateEntryDialogProps, type CreateEntryKind } from "./components/CreateEntryDialog";
export { InkAttachmentsContext, inkEmbedNames, appendInkEmbed, type InkAttachments } from "./ink/attachments";
export {
  PlatformError,
  hydrateDocument,
  isPlatformError,
  type LinkPreview,
  type PlatformAdapter,
  type PlatformApi,
  type PlatformErrorCode,
  type PlatformFiles,
  type PlatformWriteResult,
  type SerializedMindMapDocument,
} from "./platform/platform-adapter";
export { PlatformProvider, usePlatform } from "./platform/PlatformContext";
export { createWebPlatformAdapter, type WebPlatformAdapterOptions } from "./platform/web-adapter";

export { WorkspaceLoadNotice, loadIssueExplanation } from "./components/WorkspaceLoadNotice";
export { isTypingFocused } from "./sync/room-state";
