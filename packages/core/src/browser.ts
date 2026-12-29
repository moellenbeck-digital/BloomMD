export type {
  MindMapFrontmatter,
  MindMapNode,
  MindMapNodeKind,
  MindMapNodeMetadata,
  MindMapNodeRelation,
  MindMapReference,
  MindMapDocument,
  MindMapListEntry,
  FileStoreConfig,
} from "./types";

export { clipText, HeadingDepthError, MAX_HEADING_LEVEL } from "./types";
export { parseFile, serializeToMarkdown, serializeForTransport, stripBloomMdComments } from "./parser";
export { exportOpml, exportOpmlOutline, importOpml, OpmlError, type OpmlErrorCode, type OpmlImportResult, type OpmlOutlineNode } from "./opml";
export {
  CONFLICT_COPY_LABELS,
  conflictCopyPath,
  parseConflictCopy,
  isConflictCopy,
  findConflictCopyOriginal,
  type ConflictCopyInfo,
  type ConflictCopyLabel,
} from "./conflict-copy";
export { QUOTA_EXCEEDED_CLOSE_CODE, QUOTA_EXCEEDED_CODE } from "./account-quota";
export { NOTE_HISTORY_LIMIT, sortRevisionsNewestFirst, type NoteHistorySource, type NoteRevision } from "./note-history";
export { collapseUnchanged, diffLines, diffStats, type DiffKind, type DiffLine, type DiffStats } from "./diff";
export { addNode, deleteNode, moveNode, renameNode } from "./operations";
export { contentRevision, fileRevisionOf, overwritesForeignChange } from "./file-revision";
export { documentToYDoc, yDocToDocument } from "./yjs-bridge";
export {
  yAddNode,
  yDeleteNode,
  yMoveNode,
  yRenameNode,
  yUpdateNodeMetadata,
  yUpdateContent,
  yUpdateFrontmatter,
} from "./yjs-operations";
export { TREE_REPAIR_ORIGIN, touchesTree, yEnsureTree } from "./yjs-tree-repair";
export { yUpdateContentDiff } from "./yjs-content-sync";
export {
  SHARED_DOCUMENT_BINDING_SCHEMA_VERSION,
  createLocalSharedDocumentState,
  transitionSharedDocumentState,
  classifySharedDocumentMirrorWrite,
  hashSharedDocumentMarkdown,
  serializeSharedDocumentBinding,
  parseSharedDocumentBinding,
  validateSharedDocumentBinding,
  type SharedDocumentBinding,
  type SharedDocumentConnectionState,
  type SharedDocumentStateKind,
  type SharedDocumentState,
  type SharedDocumentEvent,
  type SharedDocumentMirrorWriteKind,
} from "./shared-document-binding";
export {
  SharedDocumentMirror,
  type SharedDocumentMirrorFileAdapter,
  type SharedDocumentMirrorPublishResult,
  type SharedDocumentMirrorResult,
  type SharedDocumentMirrorOptions,
} from "./shared-document-mirror";
export {
  WorkspaceSyncClient,
  type WorkspaceSyncFetch,
  type WorkspaceSyncClientConfig,
  type WorkspaceSyncWorkspace,
  type WorkspaceSyncContext,
  type WorkspaceSyncCreatedDocument,
  type WorkspaceSyncTicket,
} from "./workspace-sync-client";
export {
  buildWorkspaceGraph,
  extractLinks,
  graphCounts,
  filterWorkspaceGraph,
  matchPreset,
  GRAPH_PRESETS,
  DEFAULT_GRAPH_LAYERS,
  type GraphLayers,
  type GraphPreset,
  fileNodeId,
  folderNodeId,
  FILE_NODE_PREFIX,
  FOLDER_NODE_PREFIX,
  type WorkspaceGraph,
  type WorkspaceGraphOptions,
  type WorkspaceNode,
  type WorkspaceNodeKind,
  type WorkspaceEdge,
  type StructureEdge,
  type ReferenceEdge,
  type WorkspaceFileInput,
  type LinkResolution,
  type GraphCounts,
} from "./workspace-graph";
export {
  buildWorkspaceMindMap,
  headingNodeId,
  isWorkspaceMindMap,
  WORKSPACE_ROOT_NODE_ID,
  HEADING_NODE_PREFIX,
  type WorkspaceMindMapOptions,
} from "./workspace-document";
export {
  parsePdfLinkTarget,
  extractPdfLinks,
  extractPdfCitations,
  formatPdfLink,
  pdfPageUrl,
  buildPdfCitationNode,
  checkPdfLinks,
  resolvePdfResource,
  type PdfLink,
  type PdfCitation,
  type PdfCitationInput,
  type PdfCitationNode,
  type PdfLinkProblem,
} from "./pdf-links";
export {
  buildBibliography,
  readCitation,
  formatBibtex,
  formatBibliographyMarkdown,
  type Bibliography,
  type BibliographyEntry,
  type BibliographySkip,
  type BibliographyOptions,
} from "./bibliography";
export {
  lintWorkspace,
  knowledgeOwnershipFindings,
  teamBereichFolders,
  teamTemplateFindings,
  inTeamBereich,
  checkRoundtrip,
  type LintFinding,
  type LintResult,
  type LintSummary,
  type LintSeverity,
  type LintCode,
  type LintOptions,
} from "./workspace-lint";
export {
  buildWorkspaceIndex,
  type WorkspaceIndex,
  type WorkspaceIndexOptions,
  type WorkspaceIndexSummary,
  type WorkspaceIndexFinding,
  type WorkspaceIndexFindingCode,
  type IndexDocumentNode,
  type IndexHeadingNode,
  type IndexBacklink,
  type IndexBacklinks,
} from "./workspace-index";
export { readBoundaryFromRights, unrestrictedReadBoundary, type ReadBoundary } from "./read-boundary";
export { lineCitation, nodeCitations, type Citation, type CitationSection, type CitableDocument } from "./citation";
export {
  searchWorkspace,
  backlinksFor,
  type WorkspaceSearchQuery,
  type WorkspaceSearchHit,
  type BacklinkEntry,
} from "./workspace-search";
export {
  WORKSPACE_AGENT_TOOLS,
  callWorkspaceAgentTool,
  type WorkspaceAgentToolName,
  type WorkspaceAgentResult,
  type WorkspaceAgentContext,
} from "./workspace-agent";
export {
  IMAGE_EXTENSIONS,
  assetPathCandidates,
  describeAssetRejection,
  imageExtension,
  imageMimeType,
  isImagePath,
  resolveAssetPath,
  type AssetPathRejection,
  type AssetPathResult,
  type ImageRefSyntax,
} from "./asset-path";
export { extractImageRefs, type ImageRef } from "./image-refs";
// The pure path rules; `paths.ts` stays out of the browser bundle because it needs `node:path`.
export { filenameForTitle, filenameForTitleInPath, normalizeMarkdownPath, normalizeFolderPath } from "./path-rules";
export {
  addChildHeading,
  addSiblingHeading,
  copyHeadingBranch,
  deleteHeadingBranch,
  editHeading,
  ensureHeadingIds,
  findHeading,
  findHeadingParent,
  flattenHeadings,
  metadataEquals,
  moveHeadingBranch,
  parseHeadingTree,
  parseCrossMapRelationTarget,
  renameHeading,
  resolveCrossMapNode,
  updateHeadingContent,
  updateHeadingMetadata,
  withTaskStatus,
  type CrossMapRelationTarget,
  type CrossMapResolution,
  type MarkdownHeadingNode,
  type MarkdownNodeKind,
  type MarkdownNodeMetadata,
} from "./obsidian-markdown";
export {
  DEFAULT_TEMPLATE_FOLDER,
  builtInNoteTemplates,
  customTemplateTitle,
  isoDate,
  listNoteTemplates,
  normalizeTemplateFolder,
  renderNoteTemplate,
  selectTemplatePaths,
  titleFromPath,
  type BuiltInNoteTemplateId,
  type CustomNoteTemplate,
  type NoteTemplate,
  type NoteTemplateLocale,
} from "./note-templates";
export {
  CONFLICT_RELATION_LABEL,
  CONFLICT_TITLE_PREFIX,
  UNKNOWN_DEVICE,
  OfflineIdentityConflictError,
  OFFLINE_IDENTITY_CONFLICT_CLOSE_CODE,
  conflictCopyTitle,
  formatConflictTime,
  listConflictCopies,
  parseConflictCopyTitle,
  planOfflineMerge,
  yCreateConflictCopy,
  yResolveConflict,
  type ConflictAuthor,
  type NodeConflict,
  type OfflineMergeInput,
  type OfflineMergePlan,
  type ConflictCopyInfo as OfflineConflictCopy,
} from "./offline-conflict";

export { workspaceLoadIssue, type WorkspaceLoadIssue } from "./workspace-load-issue";

export { matchTextNodes, derivedNodeIds, encodeTextAnchor, decodeTextAnchor, resolveTextAnchor, textAnchor } from "./node-identity";

export { reconcileDocumentIds } from "./reconcile-document";
export { isQuestionLike, KEYWORD_SEARCH_HINTS, type KeywordSearchHintLocale } from "./search-hint";
export { hasReadableFrontmatter, parseFrontmatter, withNewDocumentId } from "./frontmatter";
export { keepSource } from "./keep-source";
