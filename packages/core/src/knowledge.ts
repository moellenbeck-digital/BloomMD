/**
 * Node-level knowledge operations for agents: read a map as an outline and create or update single
 * nodes by id, so an agent can file notes into BloomMD without rewriting whole documents.
 *
 * Works on Markdown strings only; storage (vault folder, BloomMD cloud) lives with the caller.
 */
import {
  addChildHeading,
  ensureHeadingIds,
  removeHeadingIds,
  materializeHeadingIds,
  findHeading,
  flattenHeadings,
  parseHeadingTree,
  renameHeading,
  updateHeadingContent,
  updateHeadingMetadata,
  type MarkdownHeadingNode,
  type MarkdownNodeKind,
  type MarkdownNodeMetadata,
} from "./obsidian-markdown";
import type { AgentAccess } from "./agent-ledger";
import { clipText, isUpdatedAtOnlyMetadata } from "./types";
import { parseFrontmatter } from "./frontmatter";
import { parseCrossMapRelationTarget } from "./obsidian-markdown";
import { hashWikiBody } from "./wiki-verification";
import { knowledgeNodeFingerprint, localIsoDay, stampHeading } from "./knowledge-stamp";

export { approvedProposalMarkdown, knowledgeNodeFingerprint, localIsoDay, restampApprovedProposal } from "./knowledge-stamp";

/** What an agent may do in an area: read only, write proposals for review, or write directly. */
export type KnowledgeAccess = AgentAccess;

export interface KnowledgeNodeInput {
  /** Existing node to update. */
  id?: string;
  /** Agent-chosen handle for a node created in this call, so later inputs can refer to it. */
  ref?: string;
  /** Parent of a new node: an existing id or a `ref` from this call. Defaults to the root. */
  parent?: string;
  title?: string;
  content?: string;
  /** `append` adds below existing content (default for updates), `replace` overwrites it. */
  contentMode?: "append" | "replace";
  kind?: MarkdownNodeKind;
  status?: "open" | "in_progress" | "blocked" | "done";
  /** What a blocked task waits for (text, node id or `ref`); only with status `blocked`, given or stored. */
  blockedBy?: string;
  decision?: "proposed" | "accepted" | "rejected";
  due?: string;
  assignee?: string;
  /** Alias of `assignee` (stored as `assignee`); both with different values is an input error. */
  owner?: string;
  note?: string;
  citation?: string;
  url?: string;
  /**
   * Concept-map connections. `target` is a node of the same map (id or ref) or, with a `#`, a node of
   * another map: `<map-path>#<nodeId>` (path as in the tools: relative to the vault, in the cloud the
   * file name). A cross-map target is stored as written; see `crossMapTarget`.
   */
  relations?: Array<{ target: string; label?: string }>;
}

/** A relation target that points into another map: `<map-path>#<nodeId>`. */
export interface CrossMapTarget {
  /** The map path as written in the target. */
  path: string;
  nodeId: string;
}

/**
 * Splits a relation target at its last `#` (a node id never contains one, a file name may).
 * `null` for a target without `#`: that one names a node of the same map, as before. A `#` with
 * an empty path or node id is an input error.
 */
export function crossMapTarget(target: string): CrossMapTarget | null {
  if (!target.includes("#")) return null;
  const parsed = parseCrossMapRelationTarget(target);
  if (!parsed) throw new KnowledgeInputError(`Relation target "${target}" must be "<map path>#<node id>" (a target without # names a node of the same map).`);
  return parsed;
}

/** The cross-map targets of the relations in `inputs`, in order, without duplicates. */
export function crossMapTargets(inputs: readonly KnowledgeNodeInput[]): CrossMapTarget[] {
  const seen = new Map<string, CrossMapTarget>();
  for (const input of inputs) {
    for (const relation of input.relations ?? []) {
      const target = crossMapTarget(relation.target);
      if (target) seen.set(`${target.path}#${target.nodeId}`, target);
    }
  }
  return [...seen.values()];
}

export interface KnowledgeNodeView {
  id: string;
  parentId: string | null;
  level: number;
  title: string;
  content: string;
  metadata?: MarkdownNodeMetadata;
  /** The node's `updatedAt` metadata, only when it is known (`knownUpdatedAt`); never inside `metadata`. */
  updatedAt?: string;
}

export interface KnowledgeOutline {
  title: string;
  rootId: string | null;
  nodes: KnowledgeNodeView[];
}

export interface KnowledgeChange {
  markdown: string;
  /** Every `ref` and `id` of the input mapped to the node id it ended up as. */
  ids: Record<string, string>;
  created: string[];
  updated: string[];
}

export const KNOWLEDGE_MAX_NODES_PER_CALL = 200;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Agent input that is invalid on its own or against the document (HTTP 400, not a server error). */
export class KnowledgeInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "KnowledgeInputError";
  }
}

/** An input names a node id that is not in the map (404 on the node route, 400 on the batch route). */
export class KnowledgeNodeNotFoundError extends KnowledgeInputError {
  constructor(readonly nodeId: string) {
    super(`Node "${nodeId}" does not exist in this map. Node ids can change when a map is written: read it again with bloommd_get_map.`);
    this.name = "KnowledgeNodeNotFoundError";
  }
}

// Errors the Markdown helpers raise for bad input; they predate `KnowledgeInputError`.
const INPUT_ERROR_MESSAGE = /does not exist|Unknown node|needs a title|YYYY-MM-DD|used twice|six heading levels|either an id|At most|one non-empty line/;

export function isKnowledgeInputError(error: unknown): error is Error {
  return error instanceof KnowledgeInputError || (error instanceof Error && INPUT_ERROR_MESSAGE.test(error.message));
}

const BLOOM_COMMENT_RE = /<!--\s*bloommd:/i;

/** A node or map title: one line, without BloomMD's own id/metadata comments. */
export function assertKnowledgeTitle(title: string): void {
  // U+2028/U+2029 end a line for the heading parser, so such a title would break the heading.
  if (/[\r\n\u2028\u2029]/.test(title)) throw new KnowledgeInputError("A title must be a single line.");
  if (BLOOM_COMMENT_RE.test(title)) throw new KnowledgeInputError("A title must not contain BloomMD comments (<!-- bloommd: … -->).");
}

/**
 * Node content must stay inside its node: no heading lines (they would become nodes of their
 * own), no code fence or HTML block left open (it would swallow the following nodes) and no
 * BloomMD comments. Checked with the real heading parser between two sentinel headings.
 */
export function assertKnowledgeContent(content: string): void {
  if (BLOOM_COMMENT_RE.test(content)) throw new KnowledgeInputError("Content must not contain BloomMD comments (<!-- bloommd: … -->).");
  const headings = parseHeadingTree(`# Before\n\n${content.replace(/\r\n?/g, "\n")}\n\n# After\n`);
  if (headings.length === 2 && headings[0]!.children.length === 0 && headings[1]!.title === "After") return;
  if (headings[headings.length - 1]?.title !== "After") {
    throw new KnowledgeInputError("Content leaves a code fence (``` or ~~~), an HTML comment or an HTML block open; close it.");
  }
  throw new KnowledgeInputError("Content must not contain heading lines (\"# …\" or text underlined with === / ---); create child nodes instead.");
}

/** Checks the parts of an input that do not depend on the document. */
export function assertKnowledgeNodeInput(input: KnowledgeNodeInput): void {
  if (input.title !== undefined) assertKnowledgeTitle(input.title);
  if (input.content !== undefined) assertKnowledgeContent(input.content);
  const assignee = input.assignee?.trim();
  const owner = input.owner?.trim();
  if (assignee && owner && assignee !== owner) throw new KnowledgeInputError(`owner is an alias of assignee; got different values "${owner}" and "${assignee}".`);
  if (input.status) assertBlockedBy(input, input.status);
  for (const relation of input.relations ?? []) crossMapTarget(relation.target);
}

/** `blockedBy` needs the status `blocked`; `status` is the one the node has after this input. */
export function assertBlockedBy(input: KnowledgeNodeInput, status: KnowledgeTaskStatus | undefined): void {
  if (input.blockedBy?.trim() && status !== "blocked") {
    throw new KnowledgeInputError(`blockedBy is only allowed together with status blocked; the task is ${status ?? "not blocked"}. Set status blocked or leave blockedBy out.`);
  }
}

/** The responsible person of an input: `assignee` or its alias `owner`; blank counts as not given. */
function inputAssignee(input: KnowledgeNodeInput): string | undefined {
  return input.assignee?.trim() || input.owner?.trim() || undefined;
}

export const KNOWLEDGE_TASK_STATUSES = ["open", "in_progress", "blocked", "done"] as const;
export type KnowledgeTaskStatus = (typeof KNOWLEDGE_TASK_STATUSES)[number];

const NODE_KINDS = new Set<string>(["topic", "task", "decision", "source", "web", "file", "pdf", "portal"]);
const NODE_ENUMS: Partial<Record<keyof KnowledgeNodeInput, Set<string>>> = {
  kind: NODE_KINDS,
  status: new Set(KNOWLEDGE_TASK_STATUSES),
  decision: new Set(["proposed", "accepted", "rejected"]),
  contentMode: new Set(["append", "replace"]),
};
const NODE_STRING_FIELDS = ["id", "ref", "parent", "title", "content", "contentMode", "kind", "status", "blockedBy", "decision", "due", "assignee", "owner", "note", "citation", "url"] as const;
const NODE_FIELDS = new Set<string>([...NODE_STRING_FIELDS, "relations"]);

/**
 * The one strict parser for node operations from outside (MCP tool calls, REST, sync server):
 * known fields only, strings with length limits, enum values, dates, relations, and the content
 * rules of `assertKnowledgeNodeInput`. Throws `KnowledgeInputError`.
 */
export function parseKnowledgeNodeInputs(value: unknown, options: { minItems?: number } = {}): KnowledgeNodeInput[] {
  const minItems = options.minItems ?? 1;
  if (!Array.isArray(value) || value.length < minItems || value.length > KNOWLEDGE_MAX_NODES_PER_CALL) {
    throw new KnowledgeInputError(`nodes must be an array of ${minItems} to ${KNOWLEDGE_MAX_NODES_PER_CALL} node operations.`);
  }
  return value.map((entry, index) => {
    const where = `nodes[${index}]`;
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) throw new KnowledgeInputError(`${where} must be an object.`);
    const record = entry as Record<string, unknown>;
    const unknown = Object.keys(record).find((key) => !NODE_FIELDS.has(key));
    if (unknown) throw new KnowledgeInputError(`${where} has an unknown field "${unknown}".`);
    const node: Record<string, unknown> = {};
    for (const field of NODE_STRING_FIELDS) {
      const fieldValue = record[field];
      if (fieldValue === undefined) continue;
      if (typeof fieldValue !== "string") throw new KnowledgeInputError(`${where}.${field} must be a string.`);
      if (fieldValue.length > (field === "content" ? 64 * 1024 : 500)) throw new KnowledgeInputError(`${where}.${field} is too long.`);
      const allowed = NODE_ENUMS[field];
      if (allowed && !allowed.has(fieldValue)) throw new KnowledgeInputError(`${where}.${field} must be one of ${[...allowed].join(", ")}.`);
      node[field] = fieldValue;
    }
    if (typeof node.due === "string" && node.due !== "" && !DATE_RE.test(node.due)) throw new KnowledgeInputError(`Due date must be YYYY-MM-DD, got "${node.due}".`);
    if (record.relations !== undefined) {
      if (!Array.isArray(record.relations) || record.relations.length > 50) throw new KnowledgeInputError(`${where}.relations must be an array of at most 50 relations.`);
      node.relations = record.relations.map((relation: unknown) => {
        const { target, label, ...rest } = (relation && typeof relation === "object" && !Array.isArray(relation) ? relation : { target: undefined }) as Record<string, unknown>;
        if (typeof target !== "string" || !target || target.length > 500 || (label !== undefined && typeof label !== "string") || Object.keys(rest).length > 0) {
          throw new KnowledgeInputError(`${where}.relations entries need a string target and an optional string label.`);
        }
        return { target, ...(typeof label === "string" ? { label: label.slice(0, 120) } : {}) };
      });
    }
    const input = node as KnowledgeNodeInput;
    assertKnowledgeNodeInput(input);
    return input;
  });
}

/** Fields a partial node change may set; `id`, `ref` and `parent` belong to the batch operations. */
export const KNOWLEDGE_NODE_PATCH_FIELDS: readonly string[] = [...NODE_STRING_FIELDS.filter((field) => field !== "id" && field !== "ref" && field !== "parent"), "relations", "children"];
const NODE_PATCH_FIELDS = new Set<string>(KNOWLEDGE_NODE_PATCH_FIELDS);

/**
 * A partial change of one existing node as node operations: the node itself (`id` = `nodeId`, only
 * the fields given) followed by new children. `applyKnowledgeNodes` appends them at the end of the
 * node, unless a child names another `parent` (a `ref` of an earlier child). Everything goes through
 * `parseKnowledgeNodeInputs`, so the rules are those of the batch route. Throws `KnowledgeInputError`.
 */
export function parseKnowledgeNodePatch(value: unknown, nodeId: string): KnowledgeNodeInput[] {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new KnowledgeInputError("The node change must be an object.");
  const { children, ...fields } = value as Record<string, unknown>;
  const unknown = Object.keys(fields).find((key) => !NODE_PATCH_FIELDS.has(key));
  if (unknown) throw new KnowledgeInputError(`The node change has an unknown field "${unknown}".`);
  if (children !== undefined && !Array.isArray(children)) throw new KnowledgeInputError("children must be an array of new nodes.");
  const newChildren: unknown[] = children ?? [];
  newChildren.forEach((child, index) => {
    if (child && typeof child === "object" && !Array.isArray(child) && "id" in child) throw new KnowledgeInputError(`children[${index}] must be a new node without an id.`);
  });
  if (Object.keys(fields).length === 0 && newChildren.length === 0) throw new KnowledgeInputError("Give at least one field to change or children to add.");
  const [self, ...created] = parseKnowledgeNodeInputs([{ ...fields, id: nodeId }, ...newChildren]);
  return [self!, ...created.map((child) => ({ ...child, parent: child.parent ?? nodeId }))];
}

/** Stable short fingerprint of a document, used as an optimistic version (shared with the agent ledger). */
export { knowledgeVersion } from "./agent-ledger";

/** A stored `updatedAt` that is a real day not after `today`; anything else counts as unknown. */
function knownUpdatedAt(metadata: MarkdownNodeMetadata | undefined, today: string): string | undefined {
  const value = metadata?.updatedAt;
  return value && isRealDate(value) && value <= today ? value : undefined;
}

export function outlineMarkdown(markdown: string, today = localIsoDay()): KnowledgeOutline {
  const roots = parseHeadingTree(markdown);
  const nodes: KnowledgeNodeView[] = [];
  const walk = (list: MarkdownHeadingNode[], parentId: string | null) => {
    for (const node of list) {
      const { updatedAt: _stored, ...metadata } = node.metadata ?? ({ kind: "topic" } satisfies MarkdownNodeMetadata);
      const updatedAt = knownUpdatedAt(node.metadata, today);
      nodes.push({
        id: node.id,
        parentId,
        level: node.level,
        title: node.title,
        content: node.content.trim(),
        ...(node.metadata && !isUpdatedAtOnlyMetadata(node.metadata) ? { metadata } : {}),
        ...(updatedAt ? { updatedAt } : {}),
      });
      walk(node.children, node.id);
    }
  };
  walk(roots, null);
  return { title: roots[0]?.title ?? "", rootId: roots[0]?.id ?? null, nodes };
}

/** One node of a map with its place in the tree: parent, child ids and relations. */
export interface KnowledgeNodeDetail extends KnowledgeNodeView {
  parentTitle: string | null;
  childIds: string[];
  relations: NonNullable<MarkdownNodeMetadata["relations"]>;
}

/** A single node by id; an unknown id is a `KnowledgeNodeNotFoundError`. */
export function knowledgeNodeDetail(markdown: string, nodeId: string): KnowledgeNodeDetail {
  const { nodes } = outlineMarkdown(markdown);
  const node = nodes.find((entry) => entry.id === nodeId);
  if (!node) throw new KnowledgeNodeNotFoundError(nodeId);
  return {
    ...node,
    parentTitle: nodes.find((entry) => entry.id === node.parentId)?.title ?? null,
    childIds: nodes.filter((entry) => entry.parentId === node.id).map((entry) => entry.id),
    relations: node.metadata?.relations ?? [],
  };
}

/** The node a 1-based line of the file belongs to (the last heading above it); null in the frontmatter or above the first heading. */
export function knowledgeNodeAtLine(markdown: string, line: number): { id: string; title: string } | null {
  let owner: MarkdownHeadingNode | null = null;
  for (const node of flattenHeadings(parseHeadingTree(markdown))) {
    if (node.startLine <= line - 1 && (!owner || node.startLine > owner.startLine)) owner = node;
  }
  return owner ? { id: owner.id, title: owner.title } : null;
}

function yamlString(value: string): string {
  return JSON.stringify(value);
}

/** A flow list `[a, b]`: plain names stay unquoted (as written by hand), anything else is a JSON string. */
function yamlList(values: string[]): string {
  return `[${values.map((value) => (/^[A-Za-z0-9][A-Za-z0-9._@-]*$/.test(value) ? value : yamlString(value))).join(", ")}]`;
}

const RESERVED_FRONTMATTER = new Set(["title", "created", "area", "tags", "source"]);

/**
 * A new, empty map: frontmatter plus the root heading. `frontmatter` adds string fields from a
 * template (e.g. `type`, `status`, `stale_after`); it cannot replace the fields written here. A field may also be a
 * list of strings (`reviewers: [a, b]`).
 */
export function newKnowledgeMap(options: { title: string; area?: string; tags?: string[]; source?: string; date?: string; frontmatter?: Record<string, string | string[]> }): string {
  assertKnowledgeTitle(options.title);
  const title = options.title.trim();
  if (!title) throw new KnowledgeInputError("A map needs a title.");
  const tags = [...new Set([...(options.area ? [`bereich/${slugTag(options.area)}`] : []), ...(options.tags ?? []).map(slugTag)].filter(Boolean))];
  const lines = ["---", `title: ${yamlString(title)}`];
  if (options.date) lines.push(`created: ${options.date}`);
  if (options.area) lines.push(`area: ${yamlString(options.area)}`);
  if (tags.length > 0) lines.push(`tags: [${tags.map(yamlString).join(", ")}]`);
  if (options.source) lines.push(`source: ${yamlString(options.source.replace(/[\r\n]+/g, " ").slice(0, 300))}`);
  for (const [key, value] of Object.entries(options.frontmatter ?? {})) {
    if (!/^[a-z][a-z0-9_]*$/.test(key) || RESERVED_FRONTMATTER.has(key)) throw new KnowledgeInputError(`Frontmatter field "${key}" is not allowed.`);
    lines.push(`${key}: ${typeof value === "string" ? yamlString(value) : yamlList(value)}`);
  }
  lines.push("---", "", `# ${title}`, "");
  const markdown = ensureHeadingIds(lines.join("\n")).markdown;
  return removeHeadingIds(updateHeadingMetadata(markdown, parseHeadingTree(markdown)[0]!.id, { kind: "topic", updatedAt: localIsoDay() }));
}

function slugTag(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, "-").replace(/[^\p{L}\p{N}/_-]/gu, "");
}

/**
 * The node metadata after applying an input's metadata fields to the current metadata. `refs` maps
 * the handles of this call to node ids: a `blockedBy` naming one becomes that id, anything else
 * stays text.
 */
export function knowledgeMetadata(input: KnowledgeNodeInput, current: MarkdownNodeMetadata | undefined, resolve: (handle: string) => string, refs: Record<string, string>): MarkdownNodeMetadata | undefined {
  const touched = input.kind ?? input.status ?? input.blockedBy ?? input.decision ?? input.due ?? input.assignee ?? input.owner ?? input.note ?? input.citation ?? input.url ?? input.relations;
  if (touched === undefined) return current;
  if (input.due !== undefined && input.due !== "" && !DATE_RE.test(input.due)) throw new Error(`Due date must be YYYY-MM-DD, got "${input.due}".`);
  const inferredKind: MarkdownNodeKind = input.kind
    ?? (input.decision ? "decision" : input.status || input.due || inputAssignee(input) ? "task" : current?.kind ?? "topic");
  // A target into another map is stored as written; whether it exists is checked by the caller, who can read that map.
  const resolveTarget = (target: string): string => (crossMapTarget(target) ? target.trim() : resolve(target));
  const relations = input.relations
    ? [
        ...(current?.relations ?? []).filter((existing) => !input.relations!.some((next) => resolveTarget(next.target) === existing.target)),
        ...input.relations.map((relation) => ({ target: resolveTarget(relation.target), ...(relation.label?.trim() ? { label: relation.label.trim() } : {}) })),
      ]
    : current?.relations;
  const status = input.status ?? current?.status;
  assertBlockedBy(input, status);
  const reason = input.blockedBy?.trim();
  const blockedBy = reason && (Object.prototype.hasOwnProperty.call(refs, reason) ? refs[reason]! : clipText(reason));
  const merged: MarkdownNodeMetadata = {
    ...current,
    kind: inferredKind,
    ...(input.status ? { status: input.status } : {}),
    ...(blockedBy ? { blockedBy } : {}),
    ...(input.decision ? { decision: input.decision } : {}),
    ...(input.due ? { due: input.due } : {}),
    ...(inputAssignee(input) ? { assignee: clipText(inputAssignee(input)!) } : {}),
    ...(input.note?.trim() ? { note: input.note.trim() } : {}),
    ...(input.citation?.trim() ? { citation: input.citation.trim() } : {}),
    ...(input.url?.trim() ? { url: input.url.trim() } : {}),
    ...(relations?.length ? { relations } : {}),
  };
  if (!relations?.length) delete merged.relations;
  if (status !== "blocked") delete merged.blockedBy;
  return merged;
}

/**
 * Creates and updates nodes in order. New nodes are appended as the last child of their parent;
 * existing nodes are updated in place. Throws without changing anything when an input is invalid.
 * Every node that is created or really changes gets `updatedAt` = `today`; a parent that only gains
 * a child does not. When nothing changes, the Markdown comes back byte for byte.
 */
/** Public writes return ordinary Markdown and handles that actually exist in that text. */
export function applyKnowledgeNodes(markdown: string, inputs: KnowledgeNodeInput[], today = localIsoDay()): KnowledgeChange {
  const change = applyKnowledgeNodesForTransport(markdown, inputs, today);
  if (change.markdown === markdown) return change;
  const clean = removeHeadingIds(change.markdown);
  const before = flattenHeadings(parseHeadingTree(change.markdown));
  const after = flattenHeadings(parseHeadingTree(clean));
  // Removing comments changes no section or order: this is an exact serialization, not matching an external edit.
  const ids = new Map(before.map((node, index) => [node.id, after[index]!.id]));
  const mapped = (id: string) => ids.get(id) ?? id;
  return { markdown: clean, ids: Object.fromEntries(Object.entries(change.ids).map(([key, id]) => [key, mapped(id)])), created: change.created.map(mapped), updated: change.updated.map(mapped) };
}

/**
 * For a proposal the map stays as it is, but `applyKnowledgeNodes` names nodes as the proposed text will.
 * Maps each of those ids to the id the node has in the map now; new nodes have none and are left out (#1270).
 */
export function knowledgeProposalIds(current: string, proposed: string, inputs: KnowledgeNodeInput[]): Map<string, string> {
  const ids = (source: string) => flattenHeadings(parseHeadingTree(source)).map((node) => node.id);
  const known = new Set(ids(current));
  // Same headings in the same order: the annotated snapshot keeps the current ids, the proposed text has the new ones.
  const annotated = ids(applyKnowledgeNodesForTransport(current, inputs).markdown);
  return new Map(ids(proposed).flatMap((id, index) => (known.has(annotated[index]!) ? [[id, annotated[index]!] as const] : [])));
}

/** Private annotated mutation snapshot, also used to test equivalence with live Yjs operations. */
export function applyKnowledgeNodesForTransport(markdown: string, inputs: KnowledgeNodeInput[], today = localIsoDay()): KnowledgeChange {
  if (inputs.length > KNOWLEDGE_MAX_NODES_PER_CALL) throw new KnowledgeInputError(`At most ${KNOWLEDGE_MAX_NODES_PER_CALL} nodes per call.`);
  // Validate everything first, so bad content never lands half-applied.
  inputs.forEach(assertKnowledgeNodeInput);
  let next = materializeHeadingIds(markdown);
  const fingerprints = (source: string) => new Map(flattenHeadings(parseHeadingTree(source)).map((node) => [node.id, knowledgeNodeFingerprint(node.title, node.content, node.metadata)]));
  const before = fingerprints(next);
  const ids: Record<string, string> = {};
  // Map text-derived outline handles to the temporary annotated mutation snapshot.
  const stored = new Map(flattenHeadings(parseHeadingTree(next)).map((node) => [node.startLine, node.id]));
  for (const node of flattenHeadings(parseHeadingTree(markdown))) {
    const persisted = stored.get(node.startLine);
    if (persisted && persisted !== node.id) ids[node.id] = persisted;
  }
  const created: string[] = [];
  const updated: string[] = [];
  const inputIds: string[] = [];
  const resolve = (handle: string): string => {
    if (ids[handle]) return ids[handle];
    if (findHeading(parseHeadingTree(next), handle)) return handle;
    throw new Error(`Unknown node "${handle}": use an existing id or a ref created earlier in this call.`);
  };

  for (const input of inputs) {
    if (input.id && input.ref) throw new Error("A node input has either an id (update) or a ref (create), not both.");
    let id: string;
    if (input.id) {
      id = ids[input.id] ?? input.id;
      const node = findHeading(parseHeadingTree(next), id);
      if (!node) throw new KnowledgeNodeNotFoundError(input.id);
      const title = input.title?.trim();
      if (title && title !== node.title) next = renameHeading(next, id, title);
      updated.push(id);
    } else {
      const title = input.title?.trim();
      if (!title) throw new KnowledgeInputError("A new node needs a title.");
      const roots = parseHeadingTree(next);
      const parentId = input.parent ? resolve(input.parent) : roots[0]?.id;
      if (!parentId) throw new Error("The map has no root heading to add nodes to.");
      next = addChildHeading(next, parentId, title);
      const parent = findHeading(parseHeadingTree(next), parentId);
      const child = parent?.children[parent.children.length - 1];
      if (!child) throw new Error("The new node could not be created.");
      id = child.id;
      created.push(id);
      if (input.ref) {
        if (ids[input.ref]) throw new Error(`The ref "${input.ref}" is used twice.`);
        ids[input.ref] = id;
      }
    }
    if (input.id) ids[input.id] = id;
    inputIds.push(id);

    if (input.content !== undefined) {
      const current = findHeading(parseHeadingTree(next), id)?.content.trim() ?? "";
      const mode = input.contentMode ?? (input.id ? "append" : "replace");
      const content = mode === "append" && current ? `${current}\n\n${input.content.trim()}` : input.content.trim();
      if (content.replace(/\r\n?/g, "\n") !== current) next = updateHeadingContent(next, id, content);
    }
  }

  // Metadata last, so relations can point at nodes created later in the same call.
  inputs.forEach((input, index) => {
    const id = inputIds[index]!;
    const current = findHeading(parseHeadingTree(next), id)?.metadata;
    const metadata = knowledgeMetadata(input, current, resolve, ids);
    if (knowledgeNodeFingerprint("", "", metadata) !== knowledgeNodeFingerprint("", "", current)) next = updateHeadingMetadata(next, id, metadata);
  });

  const after = fingerprints(next);
  const changed = [...new Set(inputIds)].filter((id) => before.get(id) !== after.get(id));
  if (changed.length === 0) {
    // Nothing to write, not even new heading ids: only updates of existing nodes can end up here.
    const given = inputs.map((input) => input.id!);
    return { markdown, ids: Object.fromEntries(given.map((id) => [id, id])), created, updated: given };
  }
  for (const id of changed) next = stampHeading(next, id, today);

  return { markdown: next, ids, created, updated };
}

export interface KnowledgeTask {
  nodeId: string;
  title: string;
  status: KnowledgeTaskStatus;
  /** What a blocked task waits for, as stored on its node. */
  blockedBy?: string;
  due?: string;
  /** Same person as `assignee` (the stored field), under the name the tools report. */
  owner?: string;
  assignee?: string;
  /** True when `due` lies before today and the task is not done. */
  overdue: boolean;
  /** Where the task comes from, as stored on its node. */
  citation?: string;
  /** The relations stored on its node (a checkbox has none); `KnowledgeService.tasks` adds where each leads. */
  relations?: Array<{ target: string; label?: string }>;
  /** Titles from the root down to the parent, for context. For a checkbox: down to its node. */
  context: string[];
}

const CHECKBOX_RE = /^\s*[-*+]\s+\[ \]\s+(\S.*)$/;
const FENCE_RE = /^ {0,3}(`{3,}|~{3,})/;

/** Texts of the open `- [ ]` lines in a node's content, in order; code blocks are skipped. */
function openCheckboxes(content: string): string[] {
  const texts: string[] = [];
  let fence: { character: string; length: number } | null = null;
  for (const line of content.split(/\r?\n/)) {
    const marker = FENCE_RE.exec(line)?.[1];
    if (marker) {
      if (!fence) fence = { character: marker[0]!, length: marker.length };
      else if (marker[0] === fence.character && marker.length >= fence.length) fence = null;
      continue;
    }
    if (fence) continue;
    const text = CHECKBOX_RE.exec(line)?.[1]?.trim();
    if (text) texts.push(text);
  }
  return texts;
}

/**
 * Open tasks of a map, soonest due first (no due date last, then document order): nodes of kind
 * task that are not done (blocked ones included), plus every open `- [ ]` line in a node's content (titled by the
 * checkbox text, belonging to the enclosing heading; it inherits neither due, owner nor citation).
 * `now` decides what is overdue.
 */
export function knowledgeTasks(markdown: string, includeDone = false, now = new Date()): KnowledgeTask[] {
  const today = localIsoDay(now);
  const roots = parseHeadingTree(markdown);
  const tasks: KnowledgeTask[] = [];
  const walk = (list: MarkdownHeadingNode[], trail: string[]) => {
    for (const node of list) {
      const meta = node.metadata;
      if (meta?.kind === "task" && (includeDone || meta.status !== "done")) {
        const status = meta.status ?? "open";
        tasks.push({
          nodeId: node.id,
          title: node.title,
          status,
          ...(meta.blockedBy ? { blockedBy: meta.blockedBy } : {}),
          ...(meta.due ? { due: meta.due } : {}),
          ...(meta.assignee ? { owner: meta.assignee, assignee: meta.assignee } : {}),
          overdue: status !== "done" && !!meta.due && meta.due < today,
          ...(meta.citation ? { citation: meta.citation } : {}),
          ...(meta.relations?.length ? { relations: meta.relations.map((relation) => ({ ...relation })) } : {}),
          context: trail,
        });
      }
      for (const text of openCheckboxes(node.content)) {
        tasks.push({ nodeId: node.id, title: text, status: "open", overdue: false, context: [...trail, node.title] });
      }
      walk(node.children, [...trail, node.title]);
    }
  };
  walk(roots, []);
  return tasks.sort(compareTaskDue);
}

/**
 * Whether `wanted` names someone in a stored assignee, ignoring case and surrounding blanks: it is
 * the whole value, or one whole name of a shared one split at `+`, `,` or `&` ("Ida + Tom"). The
 * comma also splits "Last, First"; the whole value still matches it.
 */
export function knowledgeAssigneeMatches(assignee: string | undefined, wanted: string): boolean {
  const query = wanted.trim().toLowerCase();
  const value = assignee?.trim().toLowerCase();
  if (!query || !value) return false;
  return value === query || value.split(/[+,&]/).some((name) => name.trim() === query);
}

/** Due date ascending, tasks without one last; equal keys compare as 0 (a stable sort keeps document order). */
export function compareTaskDue(a: { due?: string }, b: { due?: string }): number {
  if (a.due === b.due) return 0;
  if (a.due === undefined) return 1;
  if (b.due === undefined) return -1;
  return a.due < b.due ? -1 : 1;
}

export interface KnowledgeDecision {
  nodeId: string;
  title: string;
  decision: "proposed" | "accepted" | "rejected";
  assignee?: string;
  /** Where the decision comes from, as stored on its node. */
  citation?: string;
  context: string[];
}

export function knowledgeDecisions(markdown: string): KnowledgeDecision[] {
  return flattenWithTrail(parseHeadingTree(markdown)).flatMap(({ node, trail }) => node.metadata?.kind === "decision"
    ? [{ nodeId: node.id, title: node.title, decision: node.metadata.decision ?? "proposed", ...(node.metadata.assignee ? { assignee: node.metadata.assignee } : {}), ...(node.metadata.citation ? { citation: node.metadata.citation } : {}), context: trail }]
    : []);
}

function flattenWithTrail(list: MarkdownHeadingNode[], trail: string[] = []): Array<{ node: MarkdownHeadingNode; trail: string[] }> {
  return list.flatMap((node) => [{ node, trail }, ...flattenWithTrail(node.children, [...trail, node.title])]);
}

/**
 * The words of a search query: split at whitespace, lower-cased, without duplicates.
 * A card matches only if every word occurs somewhere in it (see `knowledgeMatchesQuery`).
 */
export function knowledgeSearchTerms(query: string): string[] {
  return [...new Set(query.toLowerCase().split(/\s+/).filter(Boolean))];
}

/** Frontmatter fields (besides tags) the search looks into, in the order of their hits. */
const FRONTMATTER_SEARCH_FIELDS = ["scope", "source", "status", "title"] as const;

/**
 * Whether a card (map) matches a query: every word of the query occurs somewhere in it, in a node
 * (title or content) or in the frontmatter (tags, scope, source, status, title), in any order and
 * regardless of case. An empty query matches nothing.
 */
export function knowledgeMatchesQuery(markdown: string, query: string): boolean {
  const terms = knowledgeSearchTerms(query);
  if (terms.length === 0) return false;
  const frontmatter = readKnowledgeFrontmatter(markdown);
  const text = [
    ...frontmatter.tags,
    ...FRONTMATTER_SEARCH_FIELDS.flatMap((field) => frontmatter[field] ?? []),
    ...flattenHeadings(parseHeadingTree(markdown)).map((node) => `${node.title}\n${node.content}`),
  ]
    .join("\n")
    .toLowerCase();
  return terms.every((term) => text.includes(term));
}

/**
 * Case-insensitive search over titles and content; returns the nodes that contain at least one
 * word of the query, with a snippet. Only cards in which every word occurs somewhere (nodes or
 * frontmatter) are searched at all. A one-word query behaves like a plain substring search.
 */
export function searchKnowledge(markdown: string, query: string, limit = 20): Array<{ nodeId: string; title: string; snippet: string }> {
  const terms = knowledgeSearchTerms(query);
  if (terms.length === 0 || !knowledgeMatchesQuery(markdown, query)) return [];
  const hits: Array<{ nodeId: string; title: string; snippet: string }> = [];
  for (const node of flattenHeadings(parseHeadingTree(markdown))) {
    const haystack = `${node.title}\n${node.content}`;
    const lower = haystack.toLowerCase();
    let index = -1;
    let length = 0;
    for (const term of terms) {
      const at = lower.indexOf(term);
      if (at >= 0 && (index < 0 || at < index)) {
        index = at;
        length = term.length;
      }
    }
    if (index < 0) continue;
    const start = Math.max(0, index - 60);
    hits.push({ nodeId: node.id, title: node.title, snippet: haystack.slice(start, index + length + 60).replace(/\s+/g, " ").trim() });
    if (hits.length >= limit) break;
  }
  return hits;
}

/** Lifecycle of a learning (`docs/LEARNINGS.md`); the frontmatter field `status`. */
export const KNOWLEDGE_STATUSES = ["neu", "bestätigt", "veraltet", "ersetzt", "unbestätigt", "verworfen"] as const;
export type KnowledgeStatus = (typeof KNOWLEDGE_STATUSES)[number];

/** Maps with one of these statuses are left out of the default search; `unbestätigt` is not retired, it is still found (and named in the hit). */
const RETIRED_STATUSES = new Set<string>(["veraltet", "ersetzt", "verworfen"]);

const MAX_SCOPE_LENGTH = 300;
const MAX_REPLACED_BY_LENGTH = 300;
const MAX_VERIFIED_BY_LENGTH = 120;
const MAX_OWNER_LENGTH = 120;

/** Trust and lifecycle fields an agent may write into a map's frontmatter. */
export interface KnowledgeFrontmatterInput {
  status?: KnowledgeStatus;
  /** Date `YYYY-MM-DD` from which the map is to be checked again. Old name of `review_by`; not together with it. */
  stale_after?: string;
  /** Who is responsible for the map: one non-empty line (role, agent or person). */
  owner?: string;
  /** Date `YYYY-MM-DD` by which the map is to be reviewed; replaces `stale_after` (which is removed from the map when this is set). */
  review_by?: string;
  /** One sign-off; appended to the existing `verified` list, never replacing it. */
  verified?: { by: string; at: string };
  scope?: string;
  /** Path of the successor; only together with `status: ersetzt`. */
  replaced_by?: string;
}

/** A real calendar day: `2026-02-30` has the right shape but does not exist. */
export function isRealDate(value: string): boolean {
  if (!DATE_RE.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

/** Line breaks become spaces, so a value stays on its one frontmatter line. */
function frontmatterText(value: unknown, field: string, max: number): string {
  if (typeof value !== "string") throw new KnowledgeInputError(`${field} must be a string.`);
  const text = value.replace(/[\r\n\u0085\u2028\u2029]+/g, " ").trim();
  if (!text) throw new KnowledgeInputError(`${field} must not be empty.`);
  if (text.length > max) throw new KnowledgeInputError(`${field} is too long (at most ${max} characters).`);
  return text;
}

function frontmatterDate(value: unknown, field: string): string {
  if (typeof value !== "string" || !isRealDate(value)) throw new KnowledgeInputError(`${field} must be a real date YYYY-MM-DD.`);
  return value;
}

/**
 * Validates the optional trust fields of a tool call (`status`, `stale_after`, `owner`, `review_by`,
 * `verified`, `scope`, `replaced_by`). Returns undefined when none is given. Throws `KnowledgeInputError`.
 */
export function parseKnowledgeFrontmatterInput(args: Record<string, unknown>): KnowledgeFrontmatterInput | undefined {
  const input: KnowledgeFrontmatterInput = {};
  if (args.status !== undefined) {
    if (typeof args.status !== "string" || !(KNOWLEDGE_STATUSES as readonly string[]).includes(args.status)) {
      throw new KnowledgeInputError(`status must be one of ${KNOWLEDGE_STATUSES.join(", ")}.`);
    }
    input.status = args.status as KnowledgeStatus;
  }
  if (args.stale_after !== undefined) input.stale_after = frontmatterDate(args.stale_after, "stale_after");
  if (args.owner !== undefined) input.owner = frontmatterText(args.owner, "owner", MAX_OWNER_LENGTH);
  if (args.review_by !== undefined) {
    input.review_by = frontmatterDate(args.review_by, "review_by");
    if (input.stale_after !== undefined) throw new KnowledgeInputError("Give review_by or stale_after, not both; review_by replaces stale_after.");
  }
  if (args.verified !== undefined) {
    const verified = args.verified;
    if (!verified || typeof verified !== "object" || Array.isArray(verified)) throw new KnowledgeInputError("verified must be an object {by, at}.");
    const record = verified as Record<string, unknown>;
    const unknown = Object.keys(record).find((key) => key !== "by" && key !== "at");
    if (unknown) throw new KnowledgeInputError(`verified has an unknown field "${unknown}"; use by and at.`);
    input.verified = { by: frontmatterText(record.by, "verified.by", MAX_VERIFIED_BY_LENGTH), at: frontmatterDate(record.at, "verified.at") };
  }
  if (args.scope !== undefined) input.scope = frontmatterText(args.scope, "scope", MAX_SCOPE_LENGTH);
  if (args.replaced_by !== undefined) {
    if (input.status !== "ersetzt") throw new KnowledgeInputError("replaced_by is only allowed together with status ersetzt.");
    input.replaced_by = frontmatterText(args.replaced_by, "replaced_by", MAX_REPLACED_BY_LENGTH);
  }
  return Object.keys(input).length > 0 ? input : undefined;
}

const FRONTMATTER_BLOCK_RE = /^(﻿?---[ \t]*\r?\n)([\s\S]*?)(\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$))/;
const FRONTMATTER_KEY_RE = /^([A-Za-z_][A-Za-z0-9_-]*)[ \t]*:(?:[ \t]|$)/;

/** The `verified` entries already in the map, as they are; anything that is not a list of objects is refused. */
function existingVerified(markdown: string): Array<Record<string, unknown>> {
  let value: unknown;
  try {
    value = parseFrontmatter(markdown).data.verified;
  } catch {
    throw new KnowledgeInputError("The frontmatter of this map is not valid YAML; fix it before adding a verification.");
  }
  if (value === undefined || value === null) return [];
  return (Array.isArray(value) ? value : [value]).map((entry) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      throw new KnowledgeInputError("The existing verified field is not a list of {by, at} entries; fix it before adding one.");
    }
    return entry as Record<string, unknown>;
  });
}

function verifiedLines(entries: Array<Record<string, unknown>>): string[] {
  const lines = ["verified:"];
  for (const entry of entries) {
    const keys = Object.keys(entry);
    if (keys.length === 0) lines.push("  - {}");
    keys.forEach((key, index) => lines.push(`${index === 0 ? "  - " : "    "}${/^[A-Za-z_][A-Za-z0-9_-]*$/.test(key) ? key : yamlString(key)}: ${JSON.stringify(entry[key])}`));
  }
  return lines;
}

/**
 * Sets trust fields in the frontmatter and leaves every other line as it is: a field that exists
 * is replaced in place (with its continuation lines), a new one is added at the end of the block,
 * and a map without frontmatter gets one. Values are written through `yamlString`, so they cannot
 * add YAML of their own. `verified` keeps the existing entries and appends the new one, with the
 * `content_hash` of the text (without frontmatter) it was given for.
 * Returns the changed field names in the order written.
 */
export function applyKnowledgeFrontmatter(markdown: string, input: KnowledgeFrontmatterInput): { markdown: string; fields: string[] } {
  const edits: FrontmatterEdit[] = [];
  if (input.status !== undefined) edits.push({ key: "status", lines: [`status: ${yamlString(input.status)}`] });
  if (input.stale_after !== undefined) edits.push({ key: "stale_after", lines: [`stale_after: ${yamlString(input.stale_after)}`] });
  if (input.owner !== undefined) edits.push({ key: "owner", lines: [`owner: ${yamlString(input.owner)}`] });
  if (input.review_by !== undefined) {
    edits.push({ key: "review_by", lines: [`review_by: ${yamlString(input.review_by)}`] });
    // review_by replaces stale_after: no map carries both (the lint would name the conflict).
    edits.push({ key: "stale_after", lines: [], removeOnly: true });
  }
  if (input.scope !== undefined) edits.push({ key: "scope", lines: [`scope: ${yamlString(input.scope)}`] });
  if (input.replaced_by !== undefined) edits.push({ key: "replaced_by", lines: [`replaced_by: ${yamlString(input.replaced_by)}`] });
  if (input.verified !== undefined) {
    // The sign-off is bound to the text as it is now (`markdown` already carries any node changes of the same call).
    edits.push({ key: "verified", lines: verifiedLines([...existingVerified(markdown), { by: input.verified.by, at: input.verified.at, content_hash: hashWikiBody(markdown) }]) });
  }
  return applyFrontmatterEdits(markdown, edits);
}

type FrontmatterEdit = { key: string; lines: string[]; removeOnly?: boolean };

/** Applies edits to the frontmatter block line by line (replace in place, append, or remove); see `applyKnowledgeFrontmatter`. */
export function applyFrontmatterEdits(markdown: string, edits: FrontmatterEdit[]): { markdown: string; fields: string[] } {
  if (edits.length === 0) return { markdown, fields: [] };

  const match = FRONTMATTER_BLOCK_RE.exec(markdown);
  const eol = match ? (/\r\n/.test(match[1]!) ? "\r\n" : "\n") : "\n";
  const lines = match ? match[2]!.split(/\r?\n/) : [];
  const skipped = new Set<string>();
  for (const { key, lines: replacement, removeOnly } of edits) {
    const start = lines.findIndex((line) => FRONTMATTER_KEY_RE.exec(line)?.[1] === key);
    if (start < 0 && removeOnly) {
      skipped.add(key);
      continue;
    }
    if (start < 0) {
      let end = lines.length;
      while (end > 0 && lines[end - 1]!.trim() === "") end -= 1;
      lines.splice(end, 0, ...replacement);
      continue;
    }
    // The key's own value continues on indented lines, list items and blank lines.
    let end = start + 1;
    while (end < lines.length && (lines[end]!.trim() === "" || /^[ \t]/.test(lines[end]!) || /^-(?:[ \t]|$)/.test(lines[end]!))) end += 1;
    while (end > start + 1 && lines[end - 1]!.trim() === "") end -= 1;
    lines.splice(start, end - start, ...replacement);
  }
  const fields = edits.filter((edit) => !skipped.has(edit.key)).map((edit) => edit.key);
  if (!match) return { markdown: `---${eol}${lines.join(eol)}${eol}---${eol}${markdown}`, fields };
  return { markdown: `${match[1]}${lines.join(eol)}${match[3]}${markdown.slice(match[0].length)}`, fields };
}

/** What the frontmatter says about a map's trust; everything optional is left out when missing. */
export interface KnowledgeFrontmatter {
  title?: string;
  status?: string;
  scope?: string;
  source?: string;
  /** As written; the effective review date is `knowledgeLifecycle(...).review_by` (`review_by`, else `stale_after`). */
  stale_after?: string;
  owner?: string;
  review_by?: string;
  replaced_by?: string;
  created?: string;
  tags: string[];
  verified: Array<{ by: string; at: string }>;
}

function frontmatterString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

/** Reads the frontmatter leniently: invalid YAML or odd types give a map without these fields, never an error. */
export function readKnowledgeFrontmatter(markdown: string): KnowledgeFrontmatter {
  let data: Record<string, unknown> = {};
  try {
    data = parseFrontmatter(markdown).data;
  } catch {
    // A map with broken frontmatter is still searchable by its nodes.
  }
  const rawTags = Array.isArray(data.tags) ? data.tags : typeof data.tags === "string" ? data.tags.split(/[,\s]+/) : [];
  const tags = rawTags.flatMap((tag) => (typeof tag === "string" && tag.trim().replace(/^#/, "") ? [tag.trim().replace(/^#/, "")] : []));
  const rawVerified = Array.isArray(data.verified) ? data.verified : data.verified ? [data.verified] : [];
  const verified = rawVerified.flatMap((entry) => {
    const record = entry && typeof entry === "object" && !Array.isArray(entry) ? (entry as Record<string, unknown>) : {};
    const by = frontmatterString(record.by);
    const at = frontmatterString(record.at);
    return by && at ? [{ by, at }] : [];
  });
  const field = <K extends keyof KnowledgeFrontmatter>(key: K, value: unknown): Partial<KnowledgeFrontmatter> => {
    const text = frontmatterString(value);
    return text ? ({ [key]: text } as Partial<KnowledgeFrontmatter>) : {};
  };
  return {
    ...field("title", data.title),
    ...field("status", data.status),
    ...field("scope", data.scope),
    ...field("source", data.source),
    ...field("stale_after", data.stale_after),
    ...field("owner", data.owner),
    ...field("review_by", data.review_by),
    ...field("replaced_by", data.replaced_by),
    ...field("created", data.created),
    tags,
    verified,
  };
}

/**
 * Where a query matches in the frontmatter (tags, scope, source, status, title), or null: the
 * first field that contains at least one word of the query. With `markdown` (the whole map) the
 * map must in addition contain every word of the query somewhere (`knowledgeMatchesQuery`).
 */
export function searchKnowledgeFrontmatter(frontmatter: KnowledgeFrontmatter, query: string, markdown?: string): { field: "tags" | "scope" | "source" | "status" | "title"; snippet: string } | null {
  const terms = knowledgeSearchTerms(query);
  if (terms.length === 0) return null;
  if (markdown !== undefined && !knowledgeMatchesQuery(markdown, query)) return null;
  const has = (value: string) => terms.some((term) => value.toLowerCase().includes(term));
  const tag = frontmatter.tags.find(has);
  if (tag) return { field: "tags", snippet: `tags: ${tag}` };
  for (const field of FRONTMATTER_SEARCH_FIELDS) {
    const value = frontmatter[field];
    if (value && has(value)) return { field, snippet: `${field}: ${value}`.slice(0, 160) };
  }
  return null;
}

export interface KnowledgeFilter {
  /** Exact status, case-insensitive. */
  status?: string;
  /** Exact tag, case-insensitive, with or without a leading `#`. */
  tag?: string;
  /** Substring of `scope`, case-insensitive. */
  scope?: string;
}

export function matchesKnowledgeFilter(frontmatter: KnowledgeFrontmatter, filter: KnowledgeFilter): boolean {
  if (filter.status !== undefined && frontmatter.status?.toLowerCase() !== filter.status.trim().toLowerCase()) return false;
  if (filter.tag !== undefined) {
    const tag = filter.tag.trim().replace(/^#/, "").toLowerCase();
    if (!frontmatter.tags.some((entry) => entry.toLowerCase() === tag)) return false;
  }
  if (filter.scope !== undefined && !frontmatter.scope?.toLowerCase().includes(filter.scope.trim().toLowerCase())) return false;
  return true;
}

export interface KnowledgeLifecycle {
  status?: string;
  /** As written in the map (kept in outputs); `review_by` is the effective date. */
  stale_after?: string;
  /** Effective review date: `review_by`, else `stale_after`. */
  review_by?: string;
  owner?: string;
  /** The effective `review_by` lies before today (like the wiki lint's `expired-page`); only with a review date. */
  expired?: boolean;
  /** Days since `created`, else since the latest `verified.at`; only when one of them is a date. */
  ageDays?: number;
}

const DATE_PREFIX_RE = /^\d{4}-\d{2}-\d{2}/;

/** Whole days from `from` to `to` (both `YYYY-MM-DD`); negative when `to` is earlier. */
export function knowledgeDaysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

/** Status, expiry and age of a map as of `today` (`YYYY-MM-DD`). */
export function knowledgeLifecycle(frontmatter: KnowledgeFrontmatter, today: string): KnowledgeLifecycle {
  const staleAfter = frontmatter.stale_after?.match(DATE_PREFIX_RE)?.[0];
  const reviewBy = (frontmatter.review_by ? frontmatter.review_by.match(DATE_PREFIX_RE)?.[0] : undefined) ?? (frontmatter.review_by ? undefined : staleAfter);
  const verifiedAt = frontmatter.verified.flatMap((entry) => entry.at.match(DATE_PREFIX_RE)?.[0] ?? []).sort().pop();
  const since = frontmatter.created?.match(DATE_PREFIX_RE)?.[0] ?? verifiedAt;
  return {
    ...(frontmatter.status ? { status: frontmatter.status } : {}),
    ...(frontmatter.owner ? { owner: frontmatter.owner } : {}),
    ...(staleAfter ? { stale_after: staleAfter } : {}),
    ...(reviewBy ? { review_by: reviewBy, expired: reviewBy < today } : {}),
    ...(since ? { ageDays: Math.max(0, knowledgeDaysBetween(since, today)) } : {}),
  };
}

/** Default search leaves out maps that are expired or marked `veraltet`/`ersetzt`/`verworfen`. */
export function isKnowledgeRetired(lifecycle: KnowledgeLifecycle): boolean {
  return lifecycle.expired === true || (lifecycle.status !== undefined && RETIRED_STATUSES.has(lifecycle.status.toLowerCase()));
}

/**
 * The day Z2 (validity of a card, docs/SUCHE-UND-RAG-PILOT.md 2.3) compares with, as `YYYY-MM-DD`.
 * Every search takes it from the `now` of its read boundary (#666), so rights and validity are
 * judged at one and the same moment and no search reads the clock a second time.
 */
export function knowledgeValidityDay(now: Date): string {
  return now.toISOString().slice(0, 10);
}

/**
 * What marks a card as Z2 (expired or `veraltet`/`ersetzt`/`verworfen`): the fields a search hit and
 * its citation carry. Named as `bloommd_search` names them; only the fields the card has are set.
 */
export interface KnowledgeStaleMark {
  status?: string;
  /** As written in the card. */
  stale_after?: string;
  /** Effective review date: `review_by`, else `stale_after`. */
  review_by?: string;
  expired?: boolean;
  replaced_by?: string;
}

/**
 * The Z2 mark of a card as of `now`, or null when the card is valid. A file without frontmatter is
 * valid. This is the one place that decides it: the same functions as `KnowledgeService.search`
 * (`readKnowledgeFrontmatter`, `knowledgeLifecycle`, `isKnowledgeRetired`), no second rule.
 */
export function knowledgeStaleMark(markdown: string, now: Date): KnowledgeStaleMark | null {
  const frontmatter = readKnowledgeFrontmatter(markdown);
  const lifecycle = knowledgeLifecycle(frontmatter, knowledgeValidityDay(now));
  if (!isKnowledgeRetired(lifecycle)) return null;
  return {
    ...(lifecycle.status ? { status: lifecycle.status } : {}),
    ...(lifecycle.stale_after ? { stale_after: lifecycle.stale_after } : {}),
    ...(lifecycle.review_by ? { review_by: lifecycle.review_by } : {}),
    ...(lifecycle.expired !== undefined ? { expired: lifecycle.expired } : {}),
    ...(frontmatter.replaced_by ? { replaced_by: frontmatter.replaced_by } : {}),
  };
}

/** The review date a map means: `review_by`, else `stale_after` (the old name; `review_by` wins when both are there). Date part only. */
export function effectiveReviewBy(frontmatter: Pick<KnowledgeFrontmatter, "review_by" | "stale_after">): string | undefined {
  const written = frontmatter.review_by ?? frontmatter.stale_after;
  return written?.match(DATE_PREFIX_RE)?.[0];
}

/** Trust fields whose presence makes a map a knowledge map (besides `type: learning`). */
const KNOWLEDGE_TRUST_KEYS = ["status", "stale_after", "review_by", "owner", "verified"] as const;

function frontmatterData(markdown: string): Record<string, unknown> {
  try {
    return parseFrontmatter(markdown).data;
  } catch {
    return {};
  }
}

function isPresent(value: unknown): boolean {
  return value !== undefined && value !== null;
}

/** A knowledge map: `type: learning`, or at least one trust field (`status`, `stale_after`, `review_by`, `owner`, `verified`). */
export function isKnowledgeMap(markdown: string): boolean {
  const data = frontmatterData(markdown);
  if (typeof data.type === "string" && data.type.trim().toLowerCase() === "learning") return true;
  return KNOWLEDGE_TRUST_KEYS.some((key) => isPresent(data[key]));
}

export type KnowledgeFieldState = "ok" | "missing" | "invalid";

export interface KnowledgeOwnershipCheck {
  owner: KnowledgeFieldState;
  reviewBy: KnowledgeFieldState;
  /** The effective review date as written (`review_by`, else `stale_after`), when there is one. */
  reviewByValue?: string;
  /** Both `review_by` and `stale_after` are written and differ. */
  conflict?: { review_by: string; stale_after: string };
}

/**
 * Checks `source` (the evidence of a knowledge map) as written in its frontmatter: one non-empty text is
 * `ok`, no `source` is `missing`, anything else (empty, a list, a number) is `invalid`. Does not decide
 * whether the map is a knowledge map (`isKnowledgeMap`).
 */
export function checkKnowledgeSource(markdown: string): KnowledgeFieldState {
  const source = frontmatterData(markdown).source;
  if (!isPresent(source)) return "missing";
  return typeof source === "string" && source.trim() !== "" ? "ok" : "invalid";
}

/**
 * Checks `owner` and the effective `review_by` of a map as written in its frontmatter (strict:
 * `owner` is one non-empty line, the date a real `YYYY-MM-DD`). Does not decide whether the map is
 * a knowledge map (`isKnowledgeMap`).
 */
export function checkKnowledgeOwnership(markdown: string): KnowledgeOwnershipCheck {
  const data = frontmatterData(markdown);
  const owner: KnowledgeFieldState = !isPresent(data.owner)
    ? "missing"
    : typeof data.owner === "string" && data.owner.trim() !== "" && !/[\r\n\u0085\u2028\u2029]/.test(data.owner.trim())
      ? "ok"
      : "invalid";
  const written = isPresent(data.review_by) ? data.review_by : data.stale_after;
  const reviewBy: KnowledgeFieldState = !isPresent(written) ? "missing" : typeof written === "string" && isRealDate(written.trim()) ? "ok" : "invalid";
  const result: KnowledgeOwnershipCheck = { owner, reviewBy };
  if (isPresent(written)) result.reviewByValue = typeof written === "string" ? written.trim() : JSON.stringify(written);
  if (typeof data.review_by === "string" && typeof data.stale_after === "string" && data.review_by.trim() !== data.stale_after.trim()) {
    result.conflict = { review_by: data.review_by.trim(), stale_after: data.stale_after.trim() };
  }
  return result;
}
