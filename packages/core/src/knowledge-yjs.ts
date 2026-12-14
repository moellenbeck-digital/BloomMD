/**
 * The knowledge node operations of `knowledge.ts`, applied to a live collaborative document (Yjs)
 * instead of a Markdown string. Used by the sync server so an agent can add and update nodes while
 * people are editing the same map; Yjs merges both.
 */
import * as Y from "yjs";
import { guardKnowledgeAgentWrite, readKnowledgeRelease, type KnowledgeRelease } from "./knowledge-release";
import { assertBlockedBy, assertKnowledgeNodeInput, crossMapTarget, KNOWLEDGE_MAX_NODES_PER_CALL, KnowledgeInputError, KnowledgeNodeNotFoundError, knowledgeMetadata, knowledgeNodeFingerprint, localIsoDay, type KnowledgeChange, type KnowledgeNodeInput } from "./knowledge";
import type { MarkdownNodeMetadata } from "./obsidian-markdown";
import { parseFile, serializeForTransport } from "./parser";
import { MAX_HEADING_LEVEL, type MindMapFrontmatter, type MindMapNodeMetadata } from "./types";
import { yDocToDocument } from "./yjs-bridge";
import { yUpdateContentDiff } from "./yjs-content-sync";
import { yAddNode, yRenameNode, yUpdateNodeMetadata } from "./yjs-operations";

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Yjs changes cannot be rolled back, and not every failure shows before the change: `apply` runs on a copy first, so a
 * call that fails leaves the document as it was.
 */
function allOrNothing<T>(yDoc: Y.Doc, apply: (doc: Y.Doc) => T): T {
  const copy = new Y.Doc();
  try {
    Y.applyUpdate(copy, Y.encodeStateAsUpdate(yDoc));
    apply(copy);
  } finally {
    copy.destroy();
  }
  return apply(yDoc);
}

/**
 * Applies all inputs in one transaction, or none of them. Returns the same shape as `applyKnowledgeNodes`,
 * without Markdown, and sets `updatedAt` by the same rule.
 */
export function applyKnowledgeNodesToYDoc(yDoc: Y.Doc, inputs: KnowledgeNodeInput[], today = localIsoDay()): Omit<KnowledgeChange, "markdown"> {
  return allOrNothing(yDoc, (doc) => writeKnowledgeNodes(doc, inputs, today));
}

function writeKnowledgeNodes(yDoc: Y.Doc, inputs: KnowledgeNodeInput[], today: string): Omit<KnowledgeChange, "markdown"> {
  if (inputs.length > KNOWLEDGE_MAX_NODES_PER_CALL) throw new KnowledgeInputError(`At most ${KNOWLEDGE_MAX_NODES_PER_CALL} nodes per call.`);
  inputs.forEach(assertKnowledgeNodeInput);
  const yNodes = yDoc.getMap<Y.Map<unknown>>("nodes");
  const yContents = yDoc.getMap<Y.Text>("nodeContents");
  const rootId = [...yNodes.values()].find((node) => node.get("parentId") === null)?.get("id") as string | undefined;
  if (!rootId) throw new Error("The map has no root heading to add nodes to.");

  // Dry run: levels of existing nodes and of nodes the inputs will create.
  const levels = new Map<string, number>([...yNodes.entries()].map(([id, node]) => [id, node.get("level") as number]));
  const refs = new Set<string>();
  // Statuses set earlier in this call, so `blockedBy` is checked before anything changes.
  const statuses = new Map<string, MarkdownNodeMetadata["status"]>();
  for (const input of inputs) {
    const key = input.id ?? input.ref;
    const stored = input.id ? (yNodes.get(input.id)?.get("metadata") as MarkdownNodeMetadata | null | undefined)?.status : undefined;
    const status = input.status ?? (key ? statuses.get(key) : undefined) ?? stored;
    if (!input.id || yNodes.has(input.id)) assertBlockedBy(input, status);
    if (key) statuses.set(key, status);
    if (input.id && input.ref) throw new Error("A node input has either an id (update) or a ref (create), not both.");
    if (input.due && !DATE_RE.test(input.due)) throw new Error(`Due date must be YYYY-MM-DD, got "${input.due}".`);
    if (input.id) {
      if (!yNodes.has(input.id)) throw new KnowledgeNodeNotFoundError(input.id);
      continue;
    }
    if (!input.title?.trim()) throw new Error("A new node needs a title.");
    const parent = input.parent ?? rootId;
    const parentLevel = levels.get(parent);
    if (parentLevel === undefined) throw new Error(`Unknown node "${parent}": use an existing id or a ref created earlier in this call.`);
    if (parentLevel >= MAX_HEADING_LEVEL) throw new Error("Markdown supports at most six heading levels.");
    if (input.ref) {
      if (refs.has(input.ref)) throw new Error(`The ref "${input.ref}" is used twice.`);
      refs.add(input.ref);
      levels.set(input.ref, parentLevel + 1);
    }
  }
  for (const input of inputs) {
    for (const relation of input.relations ?? []) {
      if (crossMapTarget(relation.target)) continue; // another map: checked by the caller, stored as written
      if (!yNodes.has(relation.target) && !refs.has(relation.target)) throw new Error(`Unknown node "${relation.target}": use an existing id or a ref created earlier in this call.`);
    }
  }

  const ids: Record<string, string> = {};
  const created: string[] = [];
  const updated: string[] = [];
  const inputIds: string[] = [];
  const resolve = (handle: string) => ids[handle] ?? handle;

  const metadataOf = (id: string) => (yNodes.get(id)?.get("metadata") ?? undefined) as MarkdownNodeMetadata | undefined;
  const fingerprint = (id: string) => knowledgeNodeFingerprint(yNodes.get(id)!.get("title") as string, yContents.get(id)?.toString() ?? "", metadataOf(id));
  const before = new Map(inputs.flatMap((input) => (input.id ? [[input.id, fingerprint(input.id)] as const] : [])));

  yDoc.transact(() => {
    for (const input of inputs) {
      let id: string;
      if (input.id) {
        id = input.id;
        const title = input.title?.trim();
        if (title && title !== yNodes.get(id)!.get("title")) yRenameNode(yDoc, id, title);
        updated.push(id);
      } else {
        id = yAddNode(yDoc, resolve(input.parent ?? rootId), input.title!.trim());
        created.push(id);
        if (input.ref) ids[input.ref] = id;
      }
      if (input.id) ids[input.id] = id;
      inputIds.push(id);
      if (input.content !== undefined) {
        const current = (yContents.get(id)?.toString() ?? "").trim();
        const mode = input.contentMode ?? (input.id ? "append" : "replace");
        const next = mode === "append" && current ? `${current}\n\n${input.content.trim()}` : input.content.trim();
        if (next.replace(/\r\n?/g, "\n").trim() !== current.replace(/\r\n?/g, "\n")) yUpdateContentDiff(yDoc, id, yContents.get(id)?.toString() ?? "", next);
      }
    }
    inputs.forEach((input, index) => {
      const id = inputIds[index]!;
      const current = metadataOf(id);
      const next = knowledgeMetadata(input, current, resolve, ids);
      if (knowledgeNodeFingerprint("", "", next) !== knowledgeNodeFingerprint("", "", current)) yUpdateNodeMetadata(yDoc, id, next as MindMapNodeMetadata | undefined);
    });
    for (const id of new Set(inputIds)) {
      if (before.get(id) === fingerprint(id)) continue;
      yUpdateNodeMetadata(yDoc, id, { ...(metadataOf(id) ?? { kind: "topic" }), updatedAt: today });
    }
  });
  return { ids, created, updated };
}

const AGENT_GUARDED_KEYS = ["freigabe", "freigegeben_von", "freigegeben_am", "freigegeben_hash", "autor"] as const;

/**
 * `applyKnowledgeNodesToYDoc` for an agent (#636). The release of the old text is taken back and the agent noted as
 * author in the same transaction, so the new text is never seen or stored with the old release, also while the map is
 * open. Node operations never release anything.
 */
export function applyAgentKnowledgeNodesToYDoc(yDoc: Y.Doc, inputs: KnowledgeNodeInput[], agent: string, today = localIsoDay()): Omit<KnowledgeChange, "markdown"> {
  return allOrNothing(yDoc, (doc) => writeAgentKnowledgeNodes(doc, inputs, agent, today));
}

function writeAgentKnowledgeNodes(yDoc: Y.Doc, inputs: KnowledgeNodeInput[], agent: string, today: string): Omit<KnowledgeChange, "markdown"> {
  const stored = () => serializeForTransport(yDocToDocument(yDoc));
  const filename = yDocToDocument(yDoc).filePath;
  // The form readers get, the same one the release rules for whole maps judge.
  const once = (markdown: string) => serializeForTransport(parseFile(filename, markdown));
  const readBack = (markdown: string) => once(once(markdown));
  const before = once(stored());
  let result!: Omit<KnowledgeChange, "markdown">;
  yDoc.transact(() => {
    result = writeKnowledgeNodes(yDoc, inputs, today);
    const after = stored();
    // Nodes cannot be taken back out of a live document: when the rules give no answer, the map waits for a person.
    let wanted: KnowledgeRelease = { freigabe: "zur-freigabe", autor: agent };
    try {
      const guarded = guardKnowledgeAgentWrite({ before, after, readBack, agent, reviewer: false, today });
      if (guarded !== null) wanted = readKnowledgeRelease(readBack(guarded));
    } catch {
      // Same as no answer.
    }
    const yMeta = yDoc.getMap("meta");
    const frontmatter = { ...(yMeta.get("frontmatter") as MindMapFrontmatter) } as Record<string, unknown>;
    const current = readKnowledgeRelease(readBack(after));
    const differs = AGENT_GUARDED_KEYS.filter((key) => current[key] !== wanted[key]);
    for (const key of differs) {
      if (wanted[key] === undefined) delete frontmatter[key];
      else frontmatter[key] = wanted[key];
    }
    if (differs.length > 0) yMeta.set("frontmatter", frontmatter);
  });
  return result;
}
