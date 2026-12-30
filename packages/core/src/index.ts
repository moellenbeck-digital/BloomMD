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

export { HeadingDepthError, MAX_HEADING_LEVEL } from "./types";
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
export { withNewDocumentId } from "./frontmatter";
export { NOTE_HISTORY_LIMIT, sortRevisionsNewestFirst, type NoteHistorySource, type NoteRevision } from "./note-history";
export { collapseUnchanged, diffLines, diffStats, type DiffKind, type DiffLine, type DiffStats } from "./diff";
export { addNode, deleteNode, moveNode, renameNode } from "./operations";
export { FileStore, type FileWriteOptions } from "./fileStore";
export { filenameForTitle, filenameForTitleInPath, normalizeMarkdownFilename, normalizeMarkdownPath, normalizeFolderPath, sanitizeMarkdownFilename, resolveMarkdownPath, resolveFolderPath } from "./paths";
export { contentRevision, fileRevisionOf, overwritesForeignChange } from "./file-revision";
export { documentToYDoc, yDocToDocument, yReplaceNodeEntry } from "./yjs-bridge";
export {
  yAddNode,
  yDeleteNode,
  yMoveNode,
  yRenameNode,
  yUpdateNodeMetadata,
  yUpdateContent,
  yUpdateFrontmatter,
} from "./yjs-operations";
export { TREE_REPAIR_ORIGIN, stableJson, touchesTree, yEnsureTree } from "./yjs-tree-repair";
export { yUpdateContentDiff } from "./yjs-content-sync";
export { signSyncTicket, verifySyncTicket } from "./sync-ticket";
export type { SyncTicketClaims } from "./sync-ticket";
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
  SHARED_FOLDER_CONFLICT_SUFFIX,
  SHARED_FOLDER_MAX_FILE_BYTES,
  SHARED_FOLDER_NAME_SEPARATOR,
  cloudFilenameForRelativePath,
  isSharedFolderPathExcluded,
  planSharedFolderPublication,
  type SharedFolderBlockReason,
  type SharedFolderConflictStrategy,
  type SharedFolderLocalFile,
  type SharedFolderPlan,
  type SharedFolderPlanInput,
  type SharedFolderPlanItem,
  type SharedFolderPlanStatus,
  type SharedFolderPlanTotals,
} from "./shared-folder-publication";
export {
  detectSharedFolderActivity,
  type SharedFolderActivityEntry,
  type SharedFolderActivityInput,
  type SharedFolderBoundFile,
  type SharedFolderNewEntry,
  type SharedFolderRemovedEntry,
  type SharedFolderRenamedEntry,
} from "./shared-folder-activity";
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
export { AgentLoopGuard, AgentLoopRefusedError, AGENT_LOOP_DEFAULT_MAX_STEPS, AGENT_LOOP_MESSAGES, type AgentLoopLook, type AgentLoopRefusal, type AgentLoopRefusalReason, type AgentLoopSource } from "./agent-loop";
export { fileCitation, frontmatterCitation, lineCitation, nodeCitations, type Citation, type CitationSection, type CitableDocument } from "./citation";
export {
  CHUNKER_VERSION,
  CHUNK_OVERLAP_CHARS,
  MAX_CHUNK_CHARS,
  chunkContentHash,
  chunkMap,
  type Chunk,
  type ChunkCitation,
  type ChunkableMap,
  type ChunkableNode,
} from "./chunking";
export {
  RRF_K,
  SEARCH_MODES,
  SEMANTIC_NOT_AVAILABLE_HINT,
  reciprocalRankFusion,
  type SearchMode,
  type SemanticBackend,
  type SemanticBackendAnswer,
  type SemanticBackendHit,
  type FoundBy,
  type FusedNode,
  type FusionOptions,
  type RankedNode,
} from "./hybrid-ranking";
export {
  isKeywordSearchHintText,
  isQuestionLike,
  keywordSearchHint,
  retiredSearchHint,
  KEYWORD_SEARCH_HINT,
  KEYWORD_SEARCH_HINTS,
  QUESTION_LIKE_MAX_WORDS,
  type KeywordSearchHintLocale,
} from "./search-hint";
export {
  DEFAULT_EMBEDDING_BATCH_SIZE,
  DEFAULT_EMBEDDING_MODEL_ID,
  DEFAULT_EMBEDDING_REQUEST_MODEL,
  DEFAULT_EMBEDDING_TIMEOUT_MS,
  EMBEDDING_COLUMN_DIMENSION,
  EMBEDDING_NOT_CONFIGURED,
  EmbeddingError,
  createHttpEmbeddingProvider,
  embeddingConfigFromEnv,
  embeddingHostLabel,
  embeddingProviderFromEnv,
  type EmbeddingErrorCode,
  type EmbeddingFetch,
  type EmbeddingFromEnv,
  type EmbeddingProvider,
  type HttpEmbeddingConfig,
} from "./embedding";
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

export { matchTextNodes, derivedNodeIds, encodeTextAnchor, decodeTextAnchor, resolveTextAnchor, textAnchor } from "./node-identity";

export { reconcileDocumentIds } from "./reconcile-document";
