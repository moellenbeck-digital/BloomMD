import { parseCrossMapRelationTarget, resolveCrossMapNode, type CrossMapResolution, type MindMapDocument, type MindMapListEntry, type MindMapNodeRelation } from "@bloommd/core/browser";

/** A relation of the selected node into another map (`<map path>#<node id>`, #522), with where it leads now. */
export interface CrossMapRelationEntry {
  /** The target exactly as stored; the relation line in the Markdown is never rewritten from this. */
  raw: string;
  label?: string;
  resolution: CrossMapResolution;
  /** File of the target map; only for `ok`, where the click opens it. */
  filename?: string;
  mapTitle?: string;
}

/** True for a relation that leads into another map: the marker on the node needs no lookup. */
export function isCrossMapRelation(relation: MindMapNodeRelation): boolean {
  return parseCrossMapRelationTarget(relation.target) !== null;
}

export function crossMapRelationCount(relations: readonly MindMapNodeRelation[] | undefined): number {
  return relations?.filter(isCrossMapRelation).length ?? 0;
}

/**
 * Where each cross-map relation leads, from the maps this surface can list and read: the resolution of the core
 * (`resolveCrossMapNode`), no second one. A map that is not listed is `missing` (renamed, moved or deleted: nothing
 * is followed); one that is listed but cannot be read is `unavailable`, without title.
 */
export function resolveCrossMapRelations(relations: readonly MindMapNodeRelation[] | undefined, files: readonly Pick<MindMapListEntry, "filename">[], docs: ReadonlyMap<string, MindMapDocument>): CrossMapRelationEntry[] {
  const entries: CrossMapRelationEntry[] = [];
  for (const relation of relations ?? []) {
    const target = parseCrossMapRelationTarget(relation.target);
    if (!target) continue;
    const base = { raw: relation.target, ...(relation.label ? { label: relation.label } : {}) };
    const file = files.find((entry) => entry.filename === target.path) ?? files.find((entry) => entry.filename === `${target.path}.md`);
    if (!file) {
      entries.push({ ...base, resolution: { state: "missing" } });
      continue;
    }
    const doc = docs.get(file.filename);
    if (!doc) {
      entries.push({ ...base, resolution: { state: "unavailable" } });
      continue;
    }
    const resolution = resolveCrossMapNode(file.filename, doc.nodes.values(), target.nodeId);
    entries.push({ ...base, resolution, ...(resolution.state === "ok" ? { filename: file.filename, mapTitle: doc.frontmatter.title } : {}) });
  }
  return entries;
}
