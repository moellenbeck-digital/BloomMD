import { matchTextNodes, completeNodeIdMapping } from "./node-identity";
import type { MindMapDocument, MindMapNode } from "./types";

/** Retain session identity only where the new text gives a unique match. Never match by position. */
export function reconcileDocumentIds(next: MindMapDocument, previous: MindMapDocument): MindMapDocument {
  return remapDocumentIds(next, completeNodeIdMapping([...next.nodes.values()], matchTextNodes([...previous.nodes.values()], [...next.nodes.values()])));
}

/** Renames node ids everywhere the document refers to them. `ids` must not name an id twice. */
export function remapDocumentIds(next: MindMapDocument, ids: ReadonlyMap<string, string>): MindMapDocument {
  const mapped = (id: string) => ids.get(id) ?? id;
  const nodes = new Map<string, MindMapNode>();
  for (const node of next.nodes.values()) {
    const metadata = node.metadata ? {
      ...node.metadata,
      ...(node.metadata.relations ? { relations: node.metadata.relations.map((relation) => ({ ...relation, target: mapped(relation.target) })) } : {}),
      ...(node.metadata.targetNodeId && !node.metadata.file ? { targetNodeId: mapped(node.metadata.targetNodeId) } : {}),
      ...(node.metadata.blockedBy ? { blockedBy: mapped(node.metadata.blockedBy) } : {}),
    } : undefined;
    const id = mapped(node.id);
    nodes.set(id, { ...node, id, parentId: node.parentId ? mapped(node.parentId) : null, children: node.children.map(mapped), ...(metadata ? { metadata } : {}) });
  }
  return { ...next, rootId: mapped(next.rootId), nodes, frontmatter: {
    ...next.frontmatter,
    ...(next.frontmatter.layout?.collapsed ? { layout: { ...next.frontmatter.layout, collapsed: next.frontmatter.layout.collapsed.map(mapped) } } : {}),
  } };
}
