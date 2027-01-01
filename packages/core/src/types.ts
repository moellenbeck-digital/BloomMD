export interface MindMapFrontmatter {
  title: string;
  id: string;
  created: string;
  updated: string;
  tags?: string[];
  layout?: {
    direction?: "LR" | "TB";
    collapsed?: string[];
  };
}

export type MindMapNodeKind =
  | "topic"
  | "workspace"
  | "folder"
  | "portal"
  | "web"
  | "file"
  | "pdf"
  | "source"
  | "task"
  | "decision";

/** A concept-map connection to another node, independent of the heading hierarchy. */
export interface MindMapNodeRelation {
  /**
   * Session id of a resolved node of the same map, or a text address/legacy id when unresolved.
   * With a `#`, a node of another map: `<map-path>#<nodeId>`, stored and saved unchanged.
   */
  target: string;
  label?: string;
}

export interface MindMapNodeMetadata {
  kind: MindMapNodeKind;
  url?: string;
  previewTitle?: string;
  previewDescription?: string;
  previewImage?: string;
  file?: string;
  targetNodeId?: string;
  citation?: string;
  status?: "open" | "in_progress" | "blocked" | "done";
  /** What a blocked task waits for: short text or a node id of the same map. Only with status `blocked`. */
  blockedBy?: string;
  decision?: "proposed" | "accepted" | "rejected";
  /**
   * Local day (YYYY-MM-DD) an agent write last changed or created this node. Set only by the agent
   * write path, never by people, so it is a lower bound: the node may be newer, never older.
   */
  updatedAt?: string;
  /** Link text of an Obsidian/vault note this node stands for; details live in that note. */
  note?: string;
  /** Due date of a task, `YYYY-MM-DD`. */
  due?: string;
  /** Who is responsible for a task or decision, as written by people (a name, not an account id). */
  assignee?: string;
  relations?: MindMapNodeRelation[];
}

export interface MindMapNode {
  id: string;
  parentId: string | null;
  level: number;
  title: string;
  content: string;
  children: string[];
  collapsed?: boolean;
  metadata?: MindMapNodeMetadata;
}

export interface MindMapDocument {
  filePath: string;
  frontmatter: MindMapFrontmatter;
  nodes: Map<string, MindMapNode>;
  rootId: string;
  /**
   * Derived cross-node references. These are not Markdown hierarchy and are never serialized into
   * a source file.
   */
  references?: MindMapReference[];
  /**
   * Metadata for documents derived from more than one Markdown file, such as the workspace map.
   * Derived documents are views over source files; writing them as one Markdown file would corrupt
   * the user's workspace model.
   */
  derived?: {
    kind: "workspace";
    writable: false;
    source?: string;
  };
  /** Markdown blocks before the first heading. */
  preamble?: string;
  /**
   * Server-side storage metadata. It is never serialized into Markdown.
   *
   * The mode was called `"neon"` while BloomMD was tied to that provider. It is derived at runtime
   * from the stored row and never read back from the database, so naming it after what it actually
   * means cost nothing and stops the code from advertising a vendor that is no longer used.
   */
  storage?: {
    mode: "database";
    documentId: string;
    workspaceId: string;
    version: number;
    permission?: "read" | "write";
    /** An open proposal of the calling agent token, not released by the owner yet (#1298): read-only, marked "nicht freigegeben". */
    proposed?: true;
    proposalId?: string;
  };
  rawMarkdown: string;
  /** File mode only: content version of the file as the server read it, see `contentRevision`. */
  fileRevision?: string;
}

export interface MindMapReference {
  id: string;
  sourceId: string;
  targetId: string;
  kind: "reference";
  raw?: string;
  sourceFile?: string;
  sourceFileId?: string;
  targetFile?: string;
  targetFileId?: string;
  targetAnchor?: string;
  line?: number;
}

export interface MindMapListEntry {
  filename: string;
  frontmatter: MindMapFrontmatter;
  /** An open proposal of the calling agent token (#1298), not released yet; only the proposing token sees it. */
  proposed?: true;
  proposalId?: string;
}

export interface FileStoreConfig {
  baseDir: string;
  backupsEnabled?: boolean;
}

/**
 * Markdown only defines six heading levels. A deeper node would serialize to `####### Title`,
 * which CommonMark reads back as paragraph text, so the node and its subtree would be lost on the
 * next save/reload cycle. Every structural operation must refuse to exceed this depth.
 */
export const MAX_HEADING_LEVEL = 6;

/** `value` cut to at most `max` UTF-16 units, never ending in half of a surrogate pair. */
export function clipText(value: string, max = 120): string {
  return value.slice(0, /[\uD800-\uDBFF]/.test(value.charAt(max - 1)) ? max - 1 : max);
}

/**
 * Node metadata as the JSON inside its HTML comment. `-->` would end the comment, and U+2028/U+2029
 * (which JSON leaves as they are) count as line breaks for the parsers, so all three are escaped.
 */
export function metadataCommentJson(metadata: object): string {
  return JSON.stringify(metadata).replace(/-->/g, "--\\u003e").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
}

/** Topic metadata that only carries `updatedAt`: wherever metadata changes what is shown, it counts as none. */
export function isUpdatedAtOnlyMetadata(metadata: MindMapNodeMetadata | undefined): boolean {
  return metadata?.kind === "topic" && metadata.updatedAt !== undefined && Object.keys(metadata).every((key) => key === "kind" || key === "updatedAt");
}

export class HeadingDepthError extends Error {
  constructor() {
    super("Markdown supports at most six heading levels.");
    this.name = "HeadingDepthError";
  }
}
