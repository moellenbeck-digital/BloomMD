import * as Y from "yjs";
import { shortId } from "./ids";
import { parseFile, serializeForTransport } from "./parser";
import { yDocToDocument, yReplaceNodeEntry } from "./yjs-bridge";
import { yDeleteNode, yMoveNode, yRenameNode, yUpdateNodeMetadata } from "./yjs-operations";
import { yUpdateContentDiff } from "./yjs-content-sync";
import { MAX_HEADING_LEVEL, type MindMapDocument, type MindMapNode, type MindMapNodeMetadata } from "./types";

/**
 * Conflict rule A for documents that were edited on a client while it was offline (#261).
 *
 * - The server room is the leading side, the client is a replica.
 * - A conflict exists when the same node (title or content) changed on both sides since the
 *   common state (`base`) and the two results differ. It is detected when the client reconnects.
 * - Within the node the state that reached the server last wins. The other state stays as a sibling
 *   node "Konflikt: …" that names the device and the time. Nothing is dropped silently.
 * - `updatedAt` travels with the text: whoever's title and content a node takes over, it gets that
 *   version's value or none, so it never looks fresher than it is (#518). It is the day of the last
 *   agent change to the node, not of the last change: an offline edit by a person brings no new
 *   value, so the node keeps the one that belongs to the text it shows.
 * - A client without a base (`base: null`) has nothing to tell which side changed. Every node whose
 *   title or content differs between client and room is a conflict then (#528); it is never mixed.
 * - Metadata (status, due date, assignee …, not `updatedAt`) is merged field by field against the
 *   base (#551, #861): a field only one side changed takes that change; a field both changed takes
 *   the value that reached the server last. No copy is made for metadata.
 * - Changes that do not overlap are merged by the CRDT without any notice.
 * - Where the room has written an entry anew, the CRDT cannot show what the device did in the old
 *   one. If the merge would not write it either, the room's state stays and the device's becomes the
 *   copy (#1567, #1568).
 * - A node someone else deleted stays deleted. What the device changed in it and the room never got
 *   becomes a copy below the closest node that is still shown (#1418). A node the device added below
 *   a deleted one stays visible there.
 * - The user resolves a conflict by adopting one version or by deleting the copy.
 *
 * Browser-safe: no Node imports.
 */

/** Label of the concept-map relation that links a conflict copy to the node it was made from. */
export const CONFLICT_RELATION_LABEL = "Konflikt";
export const CONFLICT_TITLE_PREFIX = "Konflikt: ";
export const UNKNOWN_DEVICE = "unbekanntes Gerät";

/** An old CRDT cannot be blindly merged after a plain Markdown reload changed node identities. */
export class OfflineIdentityConflictError extends Error {
  constructor() {
    super("The file's node identities changed. Preserve the offline copy before reloading.");
    this.name = "OfflineIdentityConflictError";
  }
}
export const OFFLINE_IDENTITY_CONFLICT_CLOSE_CODE = 4014;

export interface ConflictAuthor {
  device: string;
  /** Epoch milliseconds at which the state reached the server. */
  at: number;
}

/** The text of a node together with the `updatedAt` that belongs to it. */
export interface NodeText {
  title: string;
  content: string;
  updatedAt?: string;
}

export interface NodeConflict {
  nodeId: string;
  /**
   * The state that stays in the node: the one the client brought (it arrived last). The room's where
   * the room's entry has replaced the client's and the client has nothing newer under its own (#1324).
   */
  local: NodeText;
  /** The other state, which becomes the copy: the server's before the merge, or the client's (#1324). */
  server: NodeText & { metadata?: MindMapNodeMetadata };
}

function nodeText({ title, content, metadata }: MindMapNode): NodeText {
  return { title, content, ...(metadata?.updatedAt ? { updatedAt: metadata.updatedAt } : {}) };
}

/** Gives a node the `updatedAt` of the text it now shows, or removes it; other metadata stays. */
function ySetUpdatedAt(yDoc: Y.Doc, nodeId: string, updatedAt: string | undefined): void {
  const current = yDoc.getMap<Y.Map<unknown>>("nodes").get(nodeId)?.get("metadata") as MindMapNodeMetadata | null | undefined;
  if (current?.updatedAt === updatedAt) return;
  const { updatedAt: _previous, ...rest } = current ?? ({ kind: "topic" } satisfies MindMapNodeMetadata);
  const next: MindMapNodeMetadata = updatedAt ? { ...rest, updatedAt } : rest;
  // A topic with nothing but its kind needs no metadata at all.
  yUpdateNodeMetadata(yDoc, nodeId, next.kind === "topic" && Object.keys(next).length === 1 ? undefined : next);
}

/** Structural equality for metadata values (key order does not matter). */
function deepEqual(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (typeof left !== "object" || typeof right !== "object" || left === null || right === null) return false;
  if (Array.isArray(left) !== Array.isArray(right)) return false;
  const leftKeys = Object.keys(left).filter((key) => (left as Record<string, unknown>)[key] !== undefined);
  const rightKeys = Object.keys(right).filter((key) => (right as Record<string, unknown>)[key] !== undefined);
  if (leftKeys.length !== rightKeys.length) return false;
  return leftKeys.every((key) => deepEqual((left as Record<string, unknown>)[key], (right as Record<string, unknown>)[key]));
}

/** Metadata without `updatedAt`; no metadata and a bare topic are the same thing (#551). */
function metadataWithoutStamp(metadata: MindMapNodeMetadata | undefined): Record<string, unknown> {
  const { updatedAt: _stamp, ...rest } = metadata ?? ({ kind: "topic" } satisfies MindMapNodeMetadata);
  return rest;
}

function sameMetadata(left: MindMapNodeMetadata | undefined, right: MindMapNodeMetadata | undefined): boolean {
  return deepEqual(metadataWithoutStamp(left), metadataWithoutStamp(right));
}

/** An empty relation list says the same as none; saving a note leaves it out. */
function withoutEmptyRelations(metadata: MindMapNodeMetadata | undefined): MindMapNodeMetadata | undefined {
  if (!metadata?.relations || metadata.relations.length) return metadata;
  const { relations: _empty, ...rest } = metadata;
  return rest;
}

/**
 * Whether `node` shows everything the device changed since `before`; a field the device left alone is
 * not its own, whatever the room made of it. Without `before` all of the device's node counts.
 */
function nodeShows(node: MindMapNode, device: MindMapNode, before: MindMapNode | undefined): boolean {
  const shows = (wanted: unknown, held: unknown, start: unknown) =>
    deepEqual(wanted, held) || (before !== undefined && deepEqual(wanted, start));
  const fields = ({ metadata }: Pick<MindMapNode, "metadata">) => metadataWithoutStamp(withoutEmptyRelations(metadata));
  const own = fields(device);
  const held = fields(node);
  const start = before ? fields(before) : {};
  return shows(device.title, node.title, before?.title)
    && shows(device.content, node.content, before?.content)
    && Object.keys({ ...own, ...held }).every((key) => shows(own[key], held[key], start[key]));
}

/** The room's metadata with every field the client changed against the base; without `updatedAt`. */
function mergeMetadata(
  base: MindMapNodeMetadata | undefined,
  local: MindMapNodeMetadata | undefined,
  room: MindMapNodeMetadata | undefined,
): MindMapNodeMetadata {
  const before = metadataWithoutStamp(base);
  const after = metadataWithoutStamp(local);
  const merged = { ...metadataWithoutStamp(room) };
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (deepEqual(before[key], after[key])) continue;
    if (after[key] === undefined) delete merged[key];
    else merged[key] = after[key];
  }
  return merged as unknown as MindMapNodeMetadata;
}

/** Writes the metadata of a node; a topic with nothing but its kind needs none at all. */
function yWriteMetadata(yDoc: Y.Doc, nodeId: string, metadata: MindMapNodeMetadata | undefined): void {
  const bare = !metadata || (metadata.kind === "topic" && Object.keys(metadata).length === 1);
  yUpdateNodeMetadata(yDoc, nodeId, bare ? undefined : metadata);
}

/**
 * The node's metadata after adopting its conflict copy (#1325): every field the copy has wins, also
 * its relations (without the link to the node itself). A field only the node has stays: the copy
 * cannot say whether the other side removed it or never saw it. `updatedAt` is set separately.
 */
function adoptedMetadata(node: MindMapNodeMetadata | undefined, copy: MindMapNodeMetadata): MindMapNodeMetadata {
  const { kind, relations = [], updatedAt: _stamp, ...values } = copy;
  const link = relations.findIndex((relation) => relation.label === CONFLICT_RELATION_LABEL);
  const own = relations.filter((_relation, index) => index !== link);
  const next: MindMapNodeMetadata = {
    ...node,
    ...values,
    // A copy of a node without metadata says "topic" only because it needs metadata for its link.
    kind: kind === "topic" ? (node?.kind ?? kind) : kind,
    ...(own.length ? { relations: own } : {}),
  };
  if (next.status !== "blocked") delete next.blockedBy;
  return next;
}

/** Moves a node where the tree allows it; else it stays where it is. */
function yTryMove(yDoc: Y.Doc, nodeId: string, parentId: string | null): void {
  if (!parentId || !yDoc.getMap("nodes").has(parentId)) return;
  if (yDoc.getMap<Y.Map<unknown>>("nodes").get(nodeId)?.get("parentId") === parentId) return;
  try {
    yMoveNode(yDoc, nodeId, parentId);
  } catch {
    // A circle or a seventh heading level: the text of both versions is kept either way.
  }
}

export interface ConflictCopyInfo {
  /** The copy node. */
  id: string;
  /** The node the copy was made from. */
  originalId: string;
  /** Title of the copied version without the "Konflikt: … (Gerät, Zeit)" frame. */
  title: string;
  content: string;
  device: string;
  time: string;
}

/** `2026-11-20 17:25`, always in Europe/Berlin local time. */
export function formatConflictTime(epochMs: number): string {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/Berlin",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(epochMs));
  const part = (type: string) => parts.find((entry) => entry.type === type)?.value ?? "00";
  return `${part("year")}-${part("month")}-${part("day")} ${part("hour")}:${part("minute")}`;
}

export function conflictCopyTitle(title: string, device: string, time: string): string {
  return `${CONFLICT_TITLE_PREFIX}${title} (${device}, ${time})`;
}

const COPY_TITLE = /^Konflikt: ([\s\S]*) \(([^()]*), (\d{4}-\d{2}-\d{2} \d{2}:\d{2})\)$/;

export function parseConflictCopyTitle(title: string): { title: string; device: string; time: string } | null {
  const match = COPY_TITLE.exec(title);
  return match ? { title: match[1]!, device: match[2]!, time: match[3]! } : null;
}

/** All conflict copies of a document, in document order of the nodes map. */
export function listConflictCopies(doc: MindMapDocument): ConflictCopyInfo[] {
  const copies: ConflictCopyInfo[] = [];
  for (const node of doc.nodes.values()) {
    const relation = node.metadata?.relations?.find((entry) => entry.label === CONFLICT_RELATION_LABEL);
    if (!relation) continue;
    const parsed = parseConflictCopyTitle(node.title);
    copies.push({
      id: node.id,
      originalId: relation.target,
      title: parsed?.title ?? node.title.replace(CONFLICT_TITLE_PREFIX, ""),
      content: node.content,
      device: parsed?.device ?? UNKNOWN_DEVICE,
      time: parsed?.time ?? "",
    });
  }
  return copies;
}

/**
 * Where a node can go below `parent` within Markdown's six heading levels: `host` is `parent`, or,
 * if that is at level six, the closest ancestor with room; the node then goes behind `after`.
 * The climb ends at a node it has seen: entries can name each other as parent.
 */
function slotBelow(
  parent: string,
  levelOf: (id: string) => number,
  parentOf: (id: string) => string | null | undefined,
): { host: string; after?: string } {
  let host = parent;
  let after: string | undefined;
  const seen = new Set([host]);
  for (let up = parentOf(host); levelOf(host) >= MAX_HEADING_LEVEL && up && !seen.has(up); up = parentOf(host)) {
    seen.add(up);
    after = host;
    host = up;
  }
  return { host, after };
}

/**
 * Adds the copy as the next sibling of the original; below the root for a conflict on the root.
 * It never fails for want of a place (#492): below a node at heading level six it goes further up,
 * and below the root if the original's parent is gone. If the original itself is gone, the copy goes
 * below `below` (else the root).
 */
export function yCreateConflictCopy(
  yDoc: Y.Doc,
  conflict: Pick<NodeConflict, "nodeId" | "server">,
  author: ConflictAuthor,
  origin?: unknown,
  below?: string,
): string {
  const copyId = shortId();
  yDoc.transact(() => {
    const yNodes = yDoc.getMap<Y.Map<unknown>>("nodes");
    const levelOf = (id: string) => yNodes.get(id)!.get("level") as number;
    const parentOf = (id: string) => {
      const parent = yNodes.get(id)?.get("parentId") as string | null | undefined;
      return parent && yNodes.has(parent) ? parent : null;
    };
    const parent = parentOf(conflict.nodeId);
    const isTop = yNodes.has(conflict.nodeId) && !yNodes.get(conflict.nodeId)!.get("parentId");
    const anchor = parent ?? (!yNodes.has(conflict.nodeId) && below && yNodes.has(below) ? below : null);
    const slot = anchor
      ? slotBelow(anchor, levelOf, parentOf)
      : { host: isTop ? conflict.nodeId : (yDoc.getMap("meta").get("rootId") as string), after: undefined };
    const after = slot.after ?? (parent ? conflict.nodeId : undefined);
    // A sibling takes the level of the node before it, so the file reads it as a sibling too.
    const level = Math.min(after ? levelOf(after) : levelOf(slot.host) + 1, MAX_HEADING_LEVEL);
    const { kind = "topic", relations = [], updatedAt: _stamp, ...values } = conflict.server.metadata ?? ({} as Partial<MindMapNodeMetadata>);
    yReplaceNodeEntry(yDoc, copyId, {
      id: copyId,
      parentId: slot.host,
      level,
      title: conflictCopyTitle(conflict.server.title, author.device, formatConflictTime(author.at)),
      content: conflict.server.content,
      children: [],
      // The link to the original comes first: `listConflictCopies` takes the first one with this label.
      metadata: { ...values, kind, relations: [{ target: conflict.nodeId, label: CONFLICT_RELATION_LABEL }, ...relations], ...(conflict.server.updatedAt ? { updatedAt: conflict.server.updatedAt } : {}) },
    });
    const children = yNodes.get(slot.host)!.get("children") as Y.Array<string>;
    const index = after ? children.toArray().indexOf(after) : -1;
    children.insert(index < 0 ? children.length : index + 1, [copyId]);
  }, origin);
  return copyId;
}

/**
 * Resolves a conflict copy. `adopt` moves the copied version into the original node and removes
 * the copy; `discard` keeps the node as it is and removes the copy. Both leave no copy behind and
 * are the same CRDT operations on every client, so A and B end up with the same result.
 * If the original is gone, the copy is the only place the version is in: `adopt` keeps it as an
 * ordinary node without the title frame and the link.
 */
export function yResolveConflict(yDoc: Y.Doc, copyId: string, resolution: "adopt" | "discard"): boolean {
  const document = yDocToDocument(yDoc);
  const copy = listConflictCopies(document).find((entry) => entry.id === copyId);
  if (!copy) return false;
  const copied = document.nodes.get(copyId)!.metadata!;
  yDoc.transact(() => {
    const original = yDoc.getMap<Y.Map<unknown>>("nodes").get(copy.originalId);
    if (resolution === "adopt" && original) {
      const currentContent = yDoc.getMap<Y.Text>("nodeContents").get(copy.originalId)?.toString() ?? "";
      yRenameNode(yDoc, copy.originalId, copy.title);
      yUpdateContentDiff(yDoc, copy.originalId, currentContent, copy.content);
      const metadata = document.nodes.get(copy.originalId)!.metadata;
      const adopted = adoptedMetadata(metadata, copied);
      // Metadata is one value in the CRDT: writing it unchanged would still drop a concurrent change.
      if (!sameMetadata(metadata, adopted)) yWriteMetadata(yDoc, copy.originalId, adopted);
      ySetUpdatedAt(yDoc, copy.originalId, copied.updatedAt);
    }
    if (resolution === "adopt" && !original) {
      const { relations = [], ...values } = copied;
      const link = relations.findIndex((relation) => relation.label === CONFLICT_RELATION_LABEL);
      const own = relations.filter((_relation, index) => index !== link);
      yRenameNode(yDoc, copyId, copy.title);
      yWriteMetadata(yDoc, copyId, { ...values, ...(own.length ? { relations: own } : {}) });
      return;
    }
    yDeleteNode(yDoc, copyId);
  });
  return true;
}

/** Nodes a document shows, in document order, each with the first parent that lists it. */
function shownNodes({ nodes, rootId }: MindMapDocument): Map<string, string | null> {
  const shown = new Map<string, string | null>();
  const visit = (id: string, parent: string | null) => {
    const node = nodes.get(id);
    if (!node || shown.has(id)) return;
    shown.set(id, parent);
    for (const child of node.children) visit(child, id);
  };
  visit(rootId, null);
  return shown;
}

/**
 * The CRDT merge takes one side's node entry as a whole, with its child list. Entries of both sides
 * then do not fit together: a node the other side added is listed nowhere (it vanishes from the map
 * and the file), another one can be listed twice. This makes the child lists a tree again (#492):
 *
 * 1. What the merge shows stays shown, in one place: the parent the node's entry names, if it lists it.
 * 2. A node `sources` (both sides before the merge) showed and the merge does not is listed under
 *    the parent its entry names. One that was deleted since `base` stays gone. If that parent is not
 *    shown (deleted by the other side), the node goes below the closest shown ancestor, with its
 *    subtree (#1582).
 * 3. Every other listing is removed.
 *
 * A node that would be deeper than heading level six goes further up instead (see `slotBelow`).
 * The nodes in `keep` (those in conflict) are listed even if their parent is not shown.
 */
function yRepairTree(
  yDoc: Y.Doc,
  sources: readonly MindMapDocument[],
  base: MindMapDocument | null,
  keep: readonly string[],
  origin?: unknown,
): void {
  // Raw lists: the positions removed below are positions in the Y.Arrays.
  const document = yDocToDocument(yDoc, { rawChildren: true });
  const { nodes, rootId } = document;
  if (!nodes.has(rootId)) return;

  const parents = shownNodes(document);
  // `shownNodes` takes the first listing; the one the entry names goes first, unless that closes a circle.
  const below = (id: string | null | undefined, ancestor: string): boolean =>
    !!id && (id === ancestor || below(parents.get(id), ancestor));
  for (const [id, parent] of parents) {
    const named = nodes.get(id)!.parentId;
    if (named && named !== parent && parents.has(named) && nodes.get(named)!.children.includes(id) && !below(named, id)) {
      parents.set(id, named);
    }
  }

  const missing = new Map<string, { source: MindMapDocument; id: string }[]>();
  for (const source of sources) {
    for (const id of shownNodes(source).keys()) {
      const named = nodes.get(id)?.parentId;
      const deleted = !!base?.nodes.has(id) && sources.some((side) => !side.nodes.has(id));
      if (!named || parents.has(id) || deleted) continue;
      missing.set(named, [...(missing.get(named) ?? []), { source, id }]);
    }
  }
  const added: { source: MindMapDocument; id: string; parent: string; after?: string }[] = [];
  const levels = new Map([...nodes].map(([id, node]) => [id, node.level]));
  const place = (source: MindMapDocument, id: string, below: string) => {
    // Keep a skipped heading level the side had; never go deeper than Markdown allows.
    const there = source.nodes.get(id)!;
    const from = there.parentId === below ? source.nodes.get(below) : undefined;
    const step = from ? Math.max(there.level - from.level, 1) : 1;
    const { host, after } = slotBelow(below, (node) => levels.get(node)!, (node) => parents.get(node));
    const level = Math.min(after ? levels.get(after)! : levels.get(host)! + step, MAX_HEADING_LEVEL);
    parents.set(id, host);
    levels.set(id, level);
    added.push({ source, id, parent: host, after });
  };
  // Nodes pushed while the queue is iterated are visited too, so added nodes get their children.
  const grow = (queue: string[]) => {
    for (const parent of queue) {
      for (const { source, id } of missing.get(parent) ?? []) {
        if (parents.has(id)) continue;
        place(source, id, parent);
        queue.push(id);
      }
    }
  };
  grow([...parents.keys()]);
  // What is still missing hangs below a node that is not shown, such as one the other side deleted (#1582).
  const stranded = [...missing.values()].flat().map(({ id }) => id);
  const pending = new Set([...keep, ...stranded].filter((id) => nodes.has(id)));
  // Whether a branch above the node is still to be listed.
  const waits = (id: string): boolean => {
    const seen = new Set([id]);
    for (let up = nodes.get(id)!.parentId; up && !seen.has(up); up = nodes.get(up)?.parentId ?? null) {
      if (pending.has(up) && !parents.has(up)) return true;
      seen.add(up);
    }
    return false;
  };
  // A node of the circle the entries above `id` run into: what only hangs below it comes along with it.
  const inCircle = (id: string): string => {
    const path = [id];
    for (let up = nodes.get(id)!.parentId; up && nodes.has(up); up = nodes.get(up)!.parentId) {
      const at = path.indexOf(up);
      if (at >= 0) return path.slice(at).find((member) => pending.has(member)) ?? id;
      path.push(up);
    }
    return id;
  };
  while (pending.size > 0) {
    // The upper branch first; if all wait for each other, their entries form a circle.
    const id = [...pending].find((candidate) => !waits(candidate)) ?? inCircle([...pending][0]!);
    pending.delete(id);
    const source = sources.find((side) => side.nodes.has(id));
    if (!source || parents.has(id)) continue;
    // The closest shown ancestor any side knows, else the root.
    let below: string | undefined;
    for (const side of [document, ...sources]) {
      const seen = new Set<string>();
      for (let up = side.nodes.get(id)?.parentId; up && !below && !seen.has(up); up = side.nodes.get(up)?.parentId) {
        seen.add(up);
        if (parents.has(up)) below = up;
      }
    }
    place(source, id, below ?? rootId);
    grow([id]);
  }

  yDoc.transact(() => {
    const yNodes = yDoc.getMap<Y.Map<unknown>>("nodes");
    const childrenOf = (id: string) => yNodes.get(id)!.get("children") as Y.Array<string>;
    // Entries nothing shows must not list a shown node either, nor each other in a circle.
    const hidden = new Map<string, string>();
    const circle = (id: string | undefined, child: string): boolean => !!id && (id === child || circle(hidden.get(id), child));
    for (const [id, node] of nodes) {
      const kept = new Set<string>();
      const drop = node.children.map((child) => {
        if (kept.has(child)) return true;
        if (parents.get(child) !== id) {
          if (parents.has(id) || parents.has(child) || !nodes.has(child) || hidden.has(child) || circle(id, child)) return true;
          hidden.set(child, id);
        }
        kept.add(child);
        return false;
      });
      for (let index = drop.length - 1; index >= 0; index--) if (drop[index]) childrenOf(id).delete(index, 1);
    }
    for (const [id, parent] of parents) {
      if (parent && nodes.get(id)!.parentId !== parent) yNodes.get(id)!.set("parentId", parent);
    }
    // Nodes that moved up go behind the branch they came from, in the order they were found.
    const lastBehind = new Map<string, string>();
    const fresh = new Set(added.map(({ id }) => id));
    for (const { source, id, parent, after } of added) {
      const children = childrenOf(parent);
      const current = children.toArray();
      if (current.includes(id)) continue;
      let index: number;
      if (after) {
        const behind = current.indexOf(lastBehind.get(after) ?? after);
        lastBehind.set(after, id);
        index = behind < 0 ? current.length : behind + 1;
      } else {
        const siblings = source.nodes.get(parent)?.children ?? [];
        const before = siblings.slice(0, Math.max(siblings.indexOf(id), 0)).reverse().find((sibling) => current.includes(sibling));
        index = before ? current.indexOf(before) + 1 : 0;
      }
      // The file only has heading levels: a deeper sibling behind the node would be read as its child.
      while (index < current.length && !fresh.has(current[index]!) && levels.get(current[index]!)! > levels.get(id)!) index++;
      children.insert(index, [id]);
    }
    for (const { id } of added) {
      if (nodes.get(id)!.level !== levels.get(id)) yNodes.get(id)!.set("level", levels.get(id)!);
    }
  }, origin);
}

/** Whether an entry names a parent that is gone, in a doc whose only root is `rootId`. */
function belowDeletedNode(yDoc: Y.Doc, rootId: string): boolean {
  const yNodes = yDoc.getMap<Y.Map<unknown>>("nodes");
  let below = false;
  for (const [id, node] of yNodes) {
    const parent = node.get("parentId") as string | null | undefined;
    if (!parent && id !== rootId) return false;
    below ||= !!parent && !yNodes.has(parent);
  }
  return below;
}

export interface OfflineMergeInput {
  /** Full Yjs state both sides last agreed on; null when the client never synced before. */
  base: Uint8Array | null;
  /** Full Yjs state of the client (base plus the offline changes). */
  local: Uint8Array;
  /**
   * The base the device sent, where `base` has been moved on past it (#861): it tells what the
   * device changed itself, also after those changes have reached the room. Default: `base`.
   */
  deviceBase?: Uint8Array;
  device: string;
  /** Arrival time at the server, epoch milliseconds. */
  at: number;
  /** Who last changed which node on the server; updated by `commit`. */
  authors?: Map<string, ConflictAuthor>;
  /**
   * The device built its state from the history of this room (#861): its lineage id is the room's.
   * Other node ids than the room's are then a deletion and an addition by someone else, not another
   * note, so the identity check does not apply. The merge itself is unchanged: the stored base stays
   * the base.
   */
  sharedHistory?: boolean;
  /**
   * Yjs state of the device's own edits that the room lacks, built on `base` (#1099): the base plus
   * the entries of the device's change log that the room does not have, without the entries the
   * device received. It shows an own value that the device's Y.Doc lost to a value it received (the
   * other value won in Yjs). Only read with `sharedHistory`; the caller has checked that it holds
   * nothing the device does not hold.
   */
  ownEdits?: Uint8Array;
}

export interface OfflineMergePlan {
  /**
   * True when the client's note has other node ids than the room and only its changes were carried
   * over (#861). Its Y.Doc must then not be merged into the room.
   */
  rebased?: true;
  /** False when the server already contains everything the client brought (repeated delivery). */
  changed: boolean;
  conflicts: NodeConflict[];
  /** Server state before the merge — what the pre-merge snapshot stores. */
  serverDocument: MindMapDocument;
  /** Client state as it arrived. */
  localDocument: MindMapDocument;
  /** Applies the merge to the server doc: CRDT merge, rule A in conflicting nodes, authorship. */
  commit(origin?: unknown): { conflictCopyIds: string[] };
}

function sameState(left: Y.Doc, right: Y.Doc): boolean {
  return Y.equalSnapshots(Y.snapshot(left), Y.snapshot(right));
}

function docFromUpdate(update: Uint8Array): Y.Doc {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, update);
  return doc;
}

const renameRelations = (metadata: MindMapNodeMetadata | undefined, rename: (id: string) => string) =>
  metadata?.relations
    ? { ...metadata, relations: metadata.relations.map((relation) => ({ ...relation, target: rename(relation.target) })) }
    : metadata;

/** What a note holds outside its nodes and a user can change (not `updated`, which follows every save). */
const sameNoteMeta = (left: MindMapDocument, right: MindMapDocument) => {
  const meta = ({ preamble, references, frontmatter: { updated: _stamp, ...frontmatter } }: MindMapDocument) =>
    ({ preamble: preamble?.trim() ?? "", references: references ?? [], frontmatter });
  return deepEqual(meta(left), meta(right));
};

/**
 * The same note under other node ids: maps each node id of `doc` to the id `room` uses for it, or
 * returns null if the trees differ in anything a user wrote. File mode saves no ids (#560): a device
 * derives them from the titles when it loads the file, the room keeps those of its session (#861).
 */
function matchNodeIds(doc: MindMapDocument, room: MindMapDocument): Map<string, string> | null {
  if (!sameNoteMeta(doc, room)) return null;
  const ids = new Map<string, string>();
  const pairs: [string, string][] = [[doc.rootId, room.rootId]];
  for (const [from, to] of pairs) {
    const left = doc.nodes.get(from);
    const right = room.nodes.get(to);
    if (!left || !right || ids.has(from) || left.title !== right.title || left.level !== right.level
      || left.content.trim() !== right.content.trim() || left.children.length !== right.children.length) return null;
    ids.set(from, to);
    left.children.forEach((child, index) => pairs.push([child, right.children[index]!]));
  }
  if (ids.size !== doc.nodes.size || ids.size !== room.nodes.size) return null;
  const rename = (id: string) => ids.get(id) ?? id;
  for (const [from, to] of ids) {
    if (!sameMetadata(renameRelations(doc.nodes.get(from)!.metadata, rename), room.nodes.get(to)!.metadata)) return null;
  }
  return ids;
}

/**
 * For a client whose note has other node ids than the room: the room's state plus what the client
 * changed against `base`, written with the room's ids. Null if `base` is not the room's note, or
 * the room's state itself if the room already shows the client's note.
 */
function rebaseOnRoom(server: Y.Doc, room: MindMapDocument, base: MindMapDocument, local: MindMapDocument): Uint8Array | null {
  if (matchNodeIds(local, room)) return Y.encodeStateAsUpdate(server);
  const ids = matchNodeIds(base, room);
  // Only node changes are carried over. Renaming the root also retitles the note, so that title goes
  // along (#1211); `matchNodeIds` above already says that the room still has the title of `base`.
  const { title } = local.frontmatter;
  const rootRenamed = local.nodes.get(local.rootId)?.title === title && base.nodes.get(base.rootId)?.title !== title;
  const retitled: MindMapDocument = rootRenamed ? { ...base, frontmatter: { ...base.frontmatter, title } } : base;
  // A node the client added must not fall onto one of the room.
  if (!ids || !sameNoteMeta(retitled, local) || [...local.nodes.keys()].some((id) => !base.nodes.has(id) && room.nodes.has(id))) return null;
  const rename = (id: string) => ids.get(id) ?? id;
  const renameParent = (id: string | null) => (id === null ? null : rename(id));
  const copy = docFromUpdate(Y.encodeStateAsUpdate(server));
  if (retitled !== base && title !== base.frontmatter.title) copy.getMap("meta").set("frontmatter", { ...room.frontmatter, title });
  for (const id of base.nodes.keys()) if (!local.nodes.has(id)) yReplaceNodeEntry(copy, rename(id), null);
  for (const [id, node] of local.nodes) {
    const before = base.nodes.get(id);
    if (before && deepEqual(before, node)) continue;
    const next: MindMapNode = { ...(before ? room.nodes.get(rename(id))! : node), id: rename(id) };
    if (!before || node.title !== before.title) next.title = node.title;
    if (!before || node.content !== before.content) next.content = node.content;
    if (!before || node.level !== before.level) next.level = node.level;
    if (!before || node.parentId !== before.parentId) next.parentId = renameParent(node.parentId);
    if (!before || !deepEqual(node.children, before.children)) next.children = node.children.map(rename);
    if (!before || !deepEqual(node.metadata, before.metadata)) next.metadata = renameRelations(node.metadata, rename);
    yReplaceNodeEntry(copy, next.id, next);
  }
  const state = Y.encodeStateAsUpdate(copy);
  copy.destroy();
  return state;
}

/**
 * Whether both docs built the node on their own under the same id (#1286): the device added it, and
 * the room got it another way (a save over the API, a room built again from the file). The CRDT then
 * keeps one entry as a whole and drops the other one without a trace.
 */
function builtTwice(left: Y.Doc, right: Y.Doc, nodeId: string): boolean {
  const differs = (name: string) => {
    const a = left.getMap(name)._map.get(nodeId);
    const b = right.getMap(name)._map.get(nodeId);
    return !!a && !!b && !Y.compareIDs(a.id, b.id);
  };
  return differs("nodes") || differs("nodeContents");
}

/**
 * Whether the room wrote its entry for a node built twice after it had the device's one (#1324): each
 * differing entry of the room leads back to the device's through `origin`, the value a map entry
 * replaced. Entries built side by side never do. It says nothing about later writes into the device's
 * entry (see `deviceMayBeAhead`), so the other state has to be kept as a copy either way.
 * Reads Yjs internals (`_map`, `origin`): check this when Yjs is upgraded.
 */
function replacedByRoom(room: Y.Doc, device: Y.Doc, nodeId: string): boolean {
  return ["nodes", "nodeContents"].every((name) => {
    const own = device.getMap(name)._map.get(nodeId);
    const current = room.getMap(name)._map.get(nodeId);
    if (!own || !current || Y.compareIDs(own.id, current.id)) return true;
    for (let at = current.origin; at; ) {
      const item: Y.Item | Y.GC = Y.getItem(room.store, at);
      // Deleted neighbours can be joined into one item: it then covers several values of the chain.
      if (at.client === own.id.client && item.id.clock <= own.id.clock && own.id.clock <= at.clock) return true;
      at = item instanceof Y.Item ? item.origin : null;
    }
    return false;
  });
}

/** An item the room's state vector does not cover. Reads Yjs internals: check this when Yjs is upgraded. */
const unknownTo = (room: Y.Doc, item: Y.Item) => !item.deleted && Y.getState(room.store, item.id.client) < item.id.clock + item.length;

/** Whether `part` is `whole` with characters taken out. White space aside: a save may write it differently. */
function isCutFrom(part: string, whole: string): boolean {
  const rest = [...part.replace(/\s/g, "")];
  const all = whole.replace(/\s/g, "");
  if (rest.join("") === all) return false;
  let found = 0;
  for (const char of all) if (char === rest[found]) found++;
  return found === rest.length;
}

/**
 * Whether the device wrote a title, metadata or text for the node that never reached the room (#1418).
 * A move (`parentId`, `level`, `children`) does not count.
 * Reads Yjs internals (`_map`, `_start`): check this when Yjs is upgraded.
 */
function holdsUnsent(room: Y.Doc, device: Y.Doc, nodeId: string): boolean {
  const fields = device.getMap<Y.Map<unknown>>("nodes").get(nodeId);
  if (fields && [...fields._map].some(([key, item]) => (key === "title" || key === "metadata") && unknownTo(room, item))) return true;
  for (let item = device.getMap<Y.Text>("nodeContents").get(nodeId)?._start; item; item = item.right) {
    if (unknownTo(room, item)) return true;
  }
  return false;
}

/**
 * Whether the device's entry for a node may hold a change the room has not seen (#1324). A full write
 * of the room creates every entry anew, also an unchanged one, so the room's entry being the newer one
 * does not say that its state is. Typed text, a title and metadata are items the room's state vector
 * lacks. A pure text deletion creates none: it is possible when the device's text has deleted
 * characters and could have been cut from the room's text. Children are not compared: a node the
 * device added below stays below the node either way.
 * Reads Yjs internals (`_map`, `_start`): check this when Yjs is upgraded.
 */
function deviceMayBeAhead(room: Y.Doc, device: Y.Doc, nodeId: string, deviceText: string, roomText: string): boolean {
  const unknown = (item: Y.Item) => unknownTo(room, item);
  const fields = device.getMap<Y.Map<unknown>>("nodes").get(nodeId);
  if (fields && [...fields._map].some(([key, item]) => key !== "children" && unknown(item))) return true;
  let deleted = false;
  for (let item = device.getMap<Y.Text>("nodeContents").get(nodeId)?._start; item; item = item.right) {
    if (unknown(item)) return true;
    deleted ||= item.deleted;
  }
  return deleted && isCutFrom(deviceText, roomText);
}

/**
 * The nodes of a doc as saving and reading the note again leaves them (white space, the way Markdown is
 * written …). A text with `\\[` stays as it is: reading removes that backslash in code too. Where a save
 * would not give back the same nodes (a heading inside a text, a line break or a BloomMD comment inside
 * a title), every node stays as it is: then only identical entries count as equal.
 */
function savedNodes(doc: MindMapDocument): MindMapDocument["nodes"] {
  if ([...doc.nodes.values()].some((node) => /[\r\n]|bloommd:/i.test(node.title))) return doc.nodes;
  const { nodes } = parseFile(doc.filePath, serializeForTransport(doc));
  if (nodes.size !== doc.nodes.size || ![...doc.nodes.keys()].every((id) => nodes.has(id))) return doc.nodes;
  for (const [id, node] of doc.nodes) if (node.content.includes("\\[")) nodes.set(id, node);
  return nodes;
}

/**
 * Compares base, client and server per node and decides, without touching the server doc, whether
 * and what the client brings. Call `commit` to merge; take the snapshot in between.
 */
export function planOfflineMerge(server: Y.Doc, input: OfflineMergeInput): OfflineMergePlan {
  const localY = docFromUpdate(input.local);
  const baseY = input.base ? docFromUpdate(input.base) : null;
  const shared = input.sharedHistory === true;

  const merged = docFromUpdate(Y.encodeStateAsUpdate(server));
  Y.applyUpdate(merged, input.local);
  const brings = !sameState(merged, server);

  const serverDocument = yDocToDocument(server);
  const localDocument = yDocToDocument(localY);
  const baseDocument = baseY ? yDocToDocument(baseY) : null;
  /**
   * An offline edit can change nothing in the room's Yjs state: a pure text deletion that hits a
   * text the room has replaced since (full write, guard repair) only marks already deleted
   * characters. The CRDT then sees "nothing new", yet the node still shows the old text. A node the
   * client changed against the base and the room did not change since shows a different text than
   * the client's: that edit is still to be written (#861).
   *
   * Only for a pure deletion: the client wrote no new Yjs entry since the base. An edit with new
   * entries (typed text, a new title) that the room does not show is an edit the room already had
   * and another device took back. Writing it again would undo that. A node the room changed too is
   * not included either: that is a conflict, or an edit the room already has.
   * Known limit: a deletion the room already had, taken back by a write of exactly the base text,
   * cannot be told from a deletion that never arrived. It is written again.
   */
  const deletesOnly = baseY !== null && (() => {
    const known = Y.decodeStateVector(Y.encodeStateVector(baseY));
    for (const [client, clock] of Y.decodeStateVector(Y.encodeStateVector(localY))) {
      if (clock > (known.get(client) ?? 0)) return false;
    }
    return true;
  })();
  const unwritten = deletesOnly && baseDocument !== null && [...baseDocument.nodes].some(([id, base]) => {
    const local = localDocument.nodes.get(id);
    const current = serverDocument.nodes.get(id);
    if (!local || !current) return false;
    const sameAsBase = (node: MindMapNode) => node.title === base.title && node.content === base.content;
    return !sameAsBase(local) && sameAsBase(current);
  });
  let changed = brings || unwritten;

  if (!shared && baseDocument && (
    !serverDocument.nodes.has(baseDocument.rootId)
    || ([...baseDocument.nodes.keys()].some((id) => !serverDocument.nodes.has(id))
      && [...serverDocument.nodes.keys()].some((id) => !baseDocument.nodes.has(id)))
  )) {
    // Missing AND new identities can mean a text-based reload, including a rename. Without a
    // proven lineage, applying the CRDT may orphan a subtree or hide an offline edit. If the room
    // still shows the note the client started from, its changes are carried over to the room's ids.
    // Otherwise keep both documents unchanged and let the caller request explicit recovery.
    const rebased = rebaseOnRoom(server, serverDocument, baseDocument, localDocument);
    localY.destroy();
    baseY?.destroy();
    merged.destroy();
    if (rebased) {
      return { ...planOfflineMerge(server, { ...input, base: Y.encodeStateAsUpdate(server), local: rebased }), rebased: true };
    }
    throw new OfflineIdentityConflictError();
  }

  const localChanged = new Set<string>();
  /** Existing nodes whose text the client changed; after the merge the room must show that text. */
  const localEdits = new Map<string, NodeText>();
  /** Nodes the client holds unchanged against the base; after the merge the room must still show its own text (#529). */
  const localUnchanged = new Set<string>();
  const conflicts: NodeConflict[] = [];
  if (!baseDocument) {
    // Without a base nobody can say which side changed a node, so a differing node is a conflict
    // (the client's text stays, the room's becomes the copy), like any text conflict (#528).
    for (const [id, local] of localDocument.nodes) {
      const current = serverDocument.nodes.get(id);
      if (!current || (current.title === local.title && current.content === local.content)) continue;
      conflicts.push({ nodeId: id, local: nodeText(local), server: nodeText(current) });
    }
  }
  /**
   * Nodes built twice whose two entries differ (#1286): the node shows `kept`, the copy `other`. That
   * is the device's and the room's, the other way round where the room's replaced the device's and the
   * device has nothing newer (#1324).
   */
  const twice = new Map<string, { kept: MindMapNode; other: MindMapNode; replaced: boolean }>();
  let saved: { local: MindMapDocument["nodes"]; room: MindMapDocument["nodes"] } | undefined;
  if (baseDocument) {
    for (const [id, local] of localDocument.nodes) {
      if (baseDocument.nodes.has(id)) continue;
      localChanged.add(id);
      const current = serverDocument.nodes.get(id);
      if (!current || !builtTwice(server, localY, id)) continue;
      // There is no state both entries started from, so nothing says which difference is the newer one.
      // Only texts that a save writes the same way are one; any other difference keeps both versions.
      // Metadata is compared as stored: reading a note drops or cuts values it does not know.
      saved ??= { local: savedNodes(localDocument), room: savedNodes(serverDocument) };
      const mine = saved.local.get(id)!;
      const theirs = saved.room.get(id)!;
      if (theirs.title === mine.title && theirs.content === mine.content
        && current.parentId === local.parentId
        && sameMetadata(withoutEmptyRelations(current.metadata), withoutEmptyRelations(local.metadata))) continue;
      const replaced = replacedByRoom(server, localY, id)
        && !deviceMayBeAhead(server, localY, id, mine.content, theirs.content);
      const [kept, other] = replaced ? [current, local] : [local, current];
      twice.set(id, { kept, other, replaced });
      conflicts.push({ nodeId: id, local: nodeText(kept), server: { ...nodeText(other), metadata: other.metadata } });
    }
    for (const [id, base] of baseDocument.nodes) {
      const local = localDocument.nodes.get(id);
      if (!local) continue;
      if (local.title === base.title && local.content === base.content) {
        localUnchanged.add(id);
        continue;
      }
      localChanged.add(id);
      localEdits.set(id, nodeText(local));
      const current = serverDocument.nodes.get(id);
      if (!current || (current.title === base.title && current.content === base.content)) continue;
      if (current.title === local.title && current.content === local.content) continue;
      conflicts.push({ nodeId: id, local: nodeText(local), server: nodeText(current) });
    }
  }

  if (shared && baseDocument && input.ownEdits) {
    // An own value the device lost to a received one (#1099). The device's Y.Doc shows the other
    // value, so the comparison above saw no change of its own. The own edits show the value: a field
    // that differs from the base, the device's text and the room's text was written by the device and
    // then replaced by a value the room has. It goes into the node (rule A: the device's text stays,
    // the room's text becomes the copy), so both values survive.
    const ownY = docFromUpdate(input.ownEdits);
    const ownDocument = yDocToDocument(ownY);
    // A differing text is not enough: Yjs keeps edits at different places of a text, so the device
    // can show the own change inside a longer text. Only an own entry that the device state no
    // longer holds (replaced, or deleted by someone else) counts as lost.
    const localDeletions = Y.createDeleteSetFromStructStore(localY.store);
    const baseState = Y.decodeStateVector(Y.encodeStateVector(baseY!));
    const heldByDevice = (item: Y.Item): boolean => {
      if (Y.getState(localY.store, item.id.client) < item.id.clock + item.length) return false;
      for (let offset = 0; offset < item.length; offset++) {
        if (Y.isDeleted(localDeletions, Y.createID(item.id.client, item.id.clock + offset))) return false;
      }
      return true;
    };
    /** Entries the device wrote since the base that are still alive in the own edits.
     *  Reads Yjs internals (`_map`, `_start`, `Item.right`): check this block when Yjs is upgraded. */
    const ownNewItems = (id: string, field: "title" | "content"): Y.Item[] => {
      const items: Y.Item[] = [];
      const fresh = (item: Y.Item) => !item.deleted && item.id.clock >= (baseState.get(item.id.client) ?? 0);
      if (field === "title") {
        const item = ownY.getMap<Y.Map<unknown>>("nodes").get(id)?._map.get("title");
        if (item && fresh(item)) items.push(item);
      } else {
        for (let item = ownY.getMap<Y.Text>("nodeContents").get(id)?._start ?? null; item; item = item.right) {
          if (fresh(item)) items.push(item);
        }
      }
      return items;
    };
    for (const [id, base] of baseDocument.nodes) {
      const own = ownDocument.nodes.get(id);
      const local = localDocument.nodes.get(id);
      const current = serverDocument.nodes.get(id);
      if (!own || !local || !current) continue;
      const lost = (field: "title" | "content") =>
        own[field] !== base[field] && own[field] !== local[field] && own[field] !== current[field]
        && ownNewItems(id, field).some((item) => !heldByDevice(item));
      const title = lost("title");
      const content = lost("content");
      if (!title && !content) continue;
      const { updatedAt } = nodeText(own);
      const wanted: NodeText = {
        title: title ? own.title : local.title,
        content: content ? own.content : local.content,
        ...(updatedAt ? { updatedAt } : {}),
      };
      const open = conflicts.find((conflict) => conflict.nodeId === id);
      if (open) open.local = wanted;
      else conflicts.push({ nodeId: id, local: wanted, server: nodeText(current) });
      localUnchanged.delete(id);
      localEdits.delete(id);
      localChanged.add(id);
      changed = true;
    }
    ownY.destroy();
  }

  /**
   * What the device shows for a node whose entry the room has written anew (a save over the API, a
   * restore) and what the merge below would not bring into the room (#1567, #1568): a deletion alone
   * is nothing new to the CRDT, and input that reached the room in the old entry is dead there. The
   * node keeps the room's state, the device's becomes a copy, unless there is one already.
   */
  const unseen: NodeConflict[] = [];
  const values = (metadata: MindMapNodeMetadata | undefined) => {
    const { relations: _links, ...rest } = metadataWithoutStamp(metadata);
    return rest;
  };
  const copies = listConflictCopies(serverDocument);
  /** Whether the room has a copy of exactly this version already. */
  const hasCopy = (id: string, node: MindMapNode) =>
    copies.some((copy) => copy.originalId === id && copy.title === node.title && copy.content === node.content
      && deepEqual(values(serverDocument.nodes.get(copy.id)!.metadata), values(node.metadata)));
  if (baseDocument) {
    const startY = input.deviceBase ? docFromUpdate(input.deviceBase) : null;
    const start = startY ? yDocToDocument(startY) : baseDocument;
    startY?.destroy();
    const same = (a: MindMapNode, b: MindMapNode) =>
      a.title === b.title && a.content === b.content && sameMetadata(withoutEmptyRelations(a.metadata), withoutEmptyRelations(b.metadata));
    for (const [id, local] of localDocument.nodes) {
      const current = serverDocument.nodes.get(id);
      // A merge that runs writes these itself.
      if (!current || (changed && (localEdits.has(id) || conflicts.some((conflict) => conflict.nodeId === id)))) continue;
      if (!builtTwice(server, localY, id) || !replacedByRoom(server, localY, id)) continue;
      const before = start.nodes.get(id);
      if (before && same(before, local)) continue;
      saved ??= { local: savedNodes(localDocument), room: savedNodes(serverDocument) };
      // A running merge writes the metadata the device changed into a node whose text it holds unchanged.
      const base = baseDocument.nodes.get(id);
      const metadata = changed && base && localUnchanged.has(id)
        ? mergeMetadata(base.metadata, local.metadata, current.metadata)
        : current.metadata;
      if (nodeShows({ ...saved.room.get(id)!, metadata }, { ...saved.local.get(id)!, metadata: local.metadata }, before)) continue;
      if (hasCopy(id, local)) continue;
      unseen.push({ nodeId: id, local: nodeText(current), server: { ...nodeText(local), metadata: local.metadata } });
    }
  }
  /**
   * Nodes someone else deleted (#1418). A copy keeps what the device changed and the room never got:
   * new entries tell that, so a delivery the room had already, or a copy the user threw away, does
   * not come back. A pure text deletion creates no entry; there only an existing copy stops a second one.
   * Known limits: such a copy comes back on every new delivery of the same state after it is gone.
   * A text the room only cut, which the device received but does not have in its base, gets a copy too.
   */
  const orphaned: NodeConflict[] = [];
  /** Nodes the device added that the room never got; below a deleted node they would be listed nowhere. */
  const added: string[] = [];
  if (baseDocument) {
    // A node the plain merge shows again (the device wrote its entry anew) carries the change itself.
    const mergedDocument = yDocToDocument(merged);
    for (const [id, local] of localDocument.nodes) {
      if (serverDocument.nodes.has(id)) continue;
      const base = baseDocument.nodes.get(id);
      const entry = localY.getMap("nodes")._map.get(id)!;
      if (!base && unknownTo(server, entry)) {
        added.push(id);
        continue;
      }
      if (mergedDocument.nodes.has(id)) continue;
      if (base) {
        const sameText = local.title === base.title && local.content === base.content;
        if (sameText && sameMetadata(withoutEmptyRelations(base.metadata), withoutEmptyRelations(local.metadata))) continue;
      }
      if (!holdsUnsent(server, localY, id) && !(base && isCutFrom(local.content, base.content))) continue;
      if (hasCopy(id, local)) continue;
      orphaned.push({ nodeId: id, local: nodeText(base ?? local), server: { ...nodeText(local), metadata: local.metadata } });
    }
  }
  const apart = [...unseen, ...orphaned];
  /** False where the CRDT sees nothing to merge: then only the copies of `apart` are made. */
  const merges = changed;

  return {
    changed: merges || apart.length > 0,
    conflicts: merges ? [...conflicts, ...apart] : apart.length > 0 ? apart : conflicts,
    serverDocument,
    localDocument,
    commit(origin) {
      const conflictCopyIds: string[] = [];
      const copyUnseen = () => {
        for (const conflict of unseen) {
          if (!server.getMap("nodes").has(conflict.nodeId)) continue;
          conflictCopyIds.push(yCreateConflictCopy(server, conflict, { device: input.device, at: input.at }, origin));
        }
      };
      const copyOrphaned = () => {
        if (orphaned.length === 0) return;
        const shown = shownNodes(yDocToDocument(server));
        for (const conflict of orphaned) {
          if (server.getMap("nodes").has(conflict.nodeId)) continue;
          // The closest ancestor the device or the base knows that the map still shows.
          let below: string | undefined;
          for (const side of [localDocument, baseDocument!]) {
            const seen = new Set<string>();
            for (let up = side.nodes.get(conflict.nodeId)?.parentId; up && !below && !seen.has(up); up = side.nodes.get(up)?.parentId) {
              seen.add(up);
              if (shown.has(up)) below = up;
            }
          }
          conflictCopyIds.push(yCreateConflictCopy(server, conflict, { device: input.device, at: input.at }, origin, below));
        }
      };
      if (!merges) {
        copyUnseen();
        copyOrphaned();
        return { conflictCopyIds };
      }
      const authorOf = (id: string): ConflictAuthor =>
        input.authors?.get(id) ?? { device: UNKNOWN_DEVICE, at: input.at };
      const previousAuthors = new Map(conflicts.map((conflict) => [conflict.nodeId, authorOf(conflict.nodeId)]));
      const conflictIds = new Set(conflicts.map((conflict) => conflict.nodeId));
      // Both versions of a conflict stay in the map, so its node has to be shown, even if neither side showed it.
      const keep = [...conflictIds, ...added];

      const repair = (doc: Y.Doc) =>
        // Without a base a node only the client has may as well be one the room deleted: not listed.
        yRepairTree(doc, baseDocument ? [serverDocument, localDocument] : [serverDocument], baseDocument, keep, origin);
      // A room checks its tree after each transaction (`yEnsureTree`) and would hang a node below a
      // deleted one under the root before the repair could place it (#1582). So the room gets both as one
      // update, built on a copy: inside a local transaction an applied update leaves Yjs' list positions stale.
      const draft = new Y.Doc();
      Y.applyUpdate(draft, Y.encodeStateAsUpdate(server));
      Y.applyUpdate(draft, input.local);
      let update = input.local;
      if (belowDeletedNode(draft, serverDocument.rootId)) {
        repair(draft);
        update = Y.encodeStateAsUpdate(draft, Y.encodeStateVector(server));
      }
      draft.destroy();
      Y.applyUpdate(server, update, origin);
      // Everything else the room's check sees first: only it drops a tree seeded twice (#996).
      repair(server);
      /**
       * #551, #861: the CRDT merge takes the whole node entry, or the whole metadata set, of one
       * side. The node shows the metadata merged field by field instead. `stamp` is the `updatedAt`
       * the node keeps. Without a base nothing says who changed a field: the CRDT result stays.
       */
      const reconcileMetadata = (id: string, current: MindMapNode, previous: MindMapNode, stamp: string | undefined) => {
        const base = baseDocument?.nodes.get(id);
        const local = localDocument.nodes.get(id);
        if (!base || !local) return;
        const wanted = mergeMetadata(base.metadata, local.metadata, previous.metadata);
        if (sameMetadata(current.metadata, wanted)) return;
        yWriteMetadata(server, id, stamp ? { ...wanted, updatedAt: stamp } : wanted);
      };
      for (const conflict of conflicts) {
        server.transact(() => {
          const current = yDocToDocument(server).nodes.get(conflict.nodeId);
          if (!current) return; // removed on the way: the delete wins, the copy is not needed
          if (current.title !== conflict.local.title) yRenameNode(server, conflict.nodeId, conflict.local.title);
          yUpdateContentDiff(server, conflict.nodeId, current.content, conflict.local.content);
          ySetUpdatedAt(server, conflict.nodeId, conflict.local.updatedAt);
          const previous = serverDocument.nodes.get(conflict.nodeId);
          const merged = previous && yDocToDocument(server).nodes.get(conflict.nodeId);
          if (previous && merged) reconcileMetadata(conflict.nodeId, merged, previous, conflict.local.updatedAt);
          const both = twice.get(conflict.nodeId);
          if (both) yWriteMetadata(server, conflict.nodeId, both.kept.metadata);
          // Both places of a node built twice stay too: the copy is made at the other one, then the
          // node goes back to the kept one.
          const moved = both && both.kept.parentId !== both.other.parentId ? both : undefined;
          if (moved) yTryMove(server, conflict.nodeId, moved.other.parentId);
          conflictCopyIds.push(yCreateConflictCopy(
            server,
            conflict,
            both?.replaced ? { device: input.device, at: input.at } : previousAuthors.get(conflict.nodeId)!,
          ));
          if (moved) yTryMove(server, conflict.nodeId, moved.kept.parentId);
        }, origin);
      }
      // The CRDT merge alone can leave an edit hidden when the room and the client built the node
      // entry independently. A node the client changed and the room did not is not a conflict, so
      // the room has to show the client's text; write it if the merge did not.
      const mergedNodes = localEdits.size > 0 || localUnchanged.size > 0 ? yDocToDocument(server).nodes : null;
      for (const [id, edit] of localEdits) {
        if (conflictIds.has(id)) continue;
        const current = mergedNodes?.get(id);
        if (!current) continue;
        const previous = serverDocument.nodes.get(id);
        server.transact(() => {
          // #551: metadata only the room changed must not fall back to the client's older entry.
          // `updatedAt` stays as merged; the rule for the text follows below.
          if (previous) reconcileMetadata(id, current, previous, current.metadata?.updatedAt);
          if (current.title !== edit.title) yRenameNode(server, id, edit.title);
          yUpdateContentDiff(server, id, current.content, edit.content);
          // The client's text replaced another one: the merged value may describe the replaced text.
          // Not "the last change": `updatedAt` is the last agent change to the node, so a person's
          // offline edit takes over the value of the client's text (or none), never today's date.
          if (previous && (previous.title !== edit.title || previous.content !== edit.content)) ySetUpdatedAt(server, id, edit.updatedAt);
        }, origin);
      }
      // The same hole the other way round (#529): a node the client did not change is not a conflict
      // and not an edit, yet the client's independently built entry for it can win the CRDT merge and
      // put the client's old text over what the room had. The client brought nothing for this node,
      // so the room keeps its own text, with the `updatedAt` that belongs to it.
      for (const id of localUnchanged) {
        const current = mergedNodes?.get(id);
        const previous = serverDocument.nodes.get(id);
        if (!current || !previous) continue; // removed on either side: not this rule's concern
        const textDiffers = current.title !== previous.title || current.content !== previous.content;
        server.transact(() => {
          if (textDiffers) {
            if (current.title !== previous.title) yRenameNode(server, id, previous.title);
            yUpdateContentDiff(server, id, current.content, previous.content);
            ySetUpdatedAt(server, id, previous.metadata?.updatedAt);
          }
          // #551: the same for the metadata, with the `updatedAt` of the room.
          reconcileMetadata(id, current, previous, previous.metadata?.updatedAt);
        }, origin);
      }
      copyUnseen();
      copyOrphaned();
      // A node that keeps the room's replacement keeps its author too.
      for (const id of localChanged) {
        if (!twice.get(id)?.replaced) input.authors?.set(id, { device: input.device, at: input.at });
      }
      return { conflictCopyIds };
    },
  };
}
