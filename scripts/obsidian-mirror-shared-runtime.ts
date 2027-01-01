/**
 * Browser-safe runtime surface embedded into the standalone public Obsidian release mirror.
 *
 * Keep this deliberately narrow: only the shared-document adapter needs these exports. The
 * generated bundle contains no filesystem access and is never used by the canonical monorepo
 * plugin build.
 */
export {
  createLocalSharedDocumentState,
  hashSharedDocumentMarkdown,
  transitionSharedDocumentState,
} from "../packages/core/src/shared-document-binding";
export { SharedDocumentMirror } from "../packages/core/src/shared-document-mirror";
export { WorkspaceSyncClient } from "../packages/core/src/workspace-sync-client";
export { documentToYDoc, yDocToDocument } from "../packages/core/src/yjs-bridge";
export { SyncProvider } from "../packages/ui/src/sync/SyncProvider";
// The shared fingerprint already depends on the canonical parser. Re-export it rather than
// keeping a second parser/serializer with different metadata and identity behavior in the mirror.
export { parseFile, serializeToMarkdown, serializeForTransport } from "../packages/core/src/parser";
