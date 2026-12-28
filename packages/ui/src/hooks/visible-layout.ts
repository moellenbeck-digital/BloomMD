import type { MindMapDocument, MindMapNode } from "@bloommd/core/browser";
import type { Node, Edge } from "@xyflow/react";
import { canReuseLayout, layoutMindMap, rememberLayout, type EdgeMode, type MindMapNodeData } from "./useMindMapLayout";
import { visibleWorkspaceReferences } from "./workspace-view";

function getVisibleNodes(
  doc: MindMapDocument,
  collapsedIds: Set<string>,
  focusNodeId: string | null,
): Map<string, MindMapNode> {
  const visible = new Map<string, MindMapNode>();

  function walk(nodeId: string) {
    // A node is entered once. Merged or damaged collaboration data can list an ancestor (or the node
    // itself) as child; without this guard the descent never ends (#989).
    if (visible.has(nodeId)) return;
    const node = doc.nodes.get(nodeId);
    if (!node) return;
    visible.set(nodeId, node);
    if (!collapsedIds.has(nodeId)) {
      for (const childId of node.children) {
        walk(childId);
      }
    }
  }

  if (focusNodeId && doc.nodes.has(focusNodeId)) {
    walk(focusNodeId);
  } else {
    for (const node of doc.nodes.values()) {
      if (node.parentId === null) walk(node.id);
    }
    // Merged data can leave no node without a parent (a ring). The root id still names where to start (#996).
    if (visible.size === 0) walk(doc.rootId);
  }
  return visible;
}

/** The part of the document the layout is computed for. */
function visibleDocument(doc: MindMapDocument, collapsedIds: Set<string>, focusNodeId: string | null): MindMapDocument {
  const nodes = getVisibleNodes(doc, collapsedIds, focusNodeId);
  return { ...doc, nodes, references: visibleWorkspaceReferences(doc, new Set(nodes.keys())) };
}

export function canReuseVisibleLayout(doc: MindMapDocument, collapsedIds: Set<string>, focusNodeId: string | null): boolean {
  return canReuseLayout(visibleDocument(doc, collapsedIds, focusNodeId));
}

export function rememberVisibleLayout(
  doc: MindMapDocument, collapsedIds: Set<string>, focusNodeId: string | null, nodes: Node<MindMapNodeData>[],
): void {
  rememberLayout(visibleDocument(doc, collapsedIds, focusNodeId), nodes);
}

export function computeVisibleLayout(
  doc: MindMapDocument,
  collapsedIds: Set<string>,
  focusNodeId: string | null,
  edgeMode: EdgeMode,
): { nodes: Node<MindMapNodeData>[]; edges: Edge[] } {
  const result = layoutMindMap(visibleDocument(doc, collapsedIds, focusNodeId), edgeMode);

  // Mark collapsed nodes with their hidden child count
  return {
    nodes: result.nodes.map((n) => {
      const srcNode = doc.nodes.get(n.id);
      if (srcNode && collapsedIds.has(n.id) && srcNode.children.length > 0) {
        return {
          ...n,
          data: { ...n.data, collapsed: true, childCount: srcNode.children.length },
        };
      }
      return n;
    }),
    edges: result.edges,
  };
}

