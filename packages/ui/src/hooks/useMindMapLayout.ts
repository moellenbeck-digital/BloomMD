import dagre from "dagre";
import { workspaceNodeKind } from "../utils/workspaceSource";
import type { Node, Edge } from "@xyflow/react";
import type { MindMapDocument, MindMapNodeMetadata } from "@bloommd/core/browser";
import { extractLinksFromMarkdown, extractMapLinksFromMarkdown, extractPdfLinksFromMarkdown, resolveMapLinkInDocument } from "../utils/links";

export type EdgeMode = "hierarchy" | "links" | "backlinks" | "all";
export type EdgeRelation = "hierarchy" | "link" | "backlink";

export interface RootRenameEvent {
  nodeId: string;
  previousTitle: string;
  newTitle: string;
}

export interface MindMapNodeData {
  [key: string]: unknown;
  label: string;
  level: number;
  content: string;
  collapsed?: boolean;
  childCount: number;
  linkCount: number;
  metadata?: MindMapNodeMetadata;
  dropPosition?: "before" | "inside" | "after";
  onRootRename?: (event: RootRenameEvent) => void | Promise<void>;
  /** Optional host action for a node-scoped workspace agent. */
  onAskAgent?: () => void;
  agentActivity?: { queuedOrRunning: number; pendingProposals: number };
}

interface LayoutBox {
  id: string;
  parentId: string | null;
  width: number;
  height: number;
}

interface LayoutInput {
  direction: string;
  boxes: LayoutBox[];
}

/** Centre and size of one node. */
interface Placed {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Everything dagre is told about a document; titles and texts only count through the box sizes. */
function layoutInput(doc: MindMapDocument): LayoutInput {
  return {
    direction: doc.frontmatter.layout?.direction ?? "LR",
    boxes: [...doc.nodes].map(([id, node]) => {
      const estimatedWidth = Math.max(140, Math.min(node.title.length * 9 + 40, 280));
      const kind = workspaceNodeKind(doc, id);
      return {
        id,
        parentId: node.parentId,
        width: kind === "file" || kind === "folder" ? Math.max(estimatedWidth, 230) : estimatedWidth,
        height: kind === "file" ? 108 : kind === "folder" ? 76 : 44,
      };
    }),
  };
}

// dagre takes seconds for thousands of nodes and ran on every change (#1287). The last answer is kept.
let lastLayout: { input: LayoutInput; placed: Map<string, Placed> } | null = null;

export function forgetLayout(): void {
  lastLayout = null;
}

/** Widest box of each column of a left-to-right map; a column is the boxes sharing one centre. */
function columnWidths(boxes: LayoutBox[], placed: Map<string, Placed>): string {
  const widest = new Map<number, number>();
  for (const box of boxes) {
    const x = placed.get(box.id)!.x;
    widest.set(x, Math.max(widest.get(x) ?? 0, box.width));
  }
  return [...widest].join(";");
}

/**
 * The kept positions, if dagre would give the same ones again: same nodes, parents, order and heights,
 * and widths that change nothing. Sideways a width only moves columns through the widest box of one.
 */
function reusedPlaces({ direction, boxes }: LayoutInput): Map<string, Placed> | null {
  if (!lastLayout || lastLayout.input.direction !== direction || lastLayout.input.boxes.length !== boxes.length) return null;
  const sideways = direction === "LR" || direction === "RL";
  const previous = lastLayout.input.boxes;
  for (let index = 0; index < boxes.length; index++) {
    const box = boxes[index]!;
    const before = previous[index]!;
    if (box.id !== before.id || box.parentId !== before.parentId || box.height !== before.height) return null;
    if (!sideways && box.width !== before.width) return null;
  }
  const { placed } = lastLayout;
  if (sideways && columnWidths(boxes, placed) !== columnWidths(previous, placed)) return null;
  return new Map(boxes.map((box) => [box.id, { ...placed.get(box.id)!, width: box.width }]));
}

function placeNodes(input: LayoutInput): Map<string, Placed> {
  const reused = reusedPlaces(input);
  if (reused) {
    lastLayout = { input, placed: reused };
    return reused;
  }
  const g = new dagre.graphlib.Graph();
  g.setGraph({ rankdir: input.direction, nodesep: 40, ranksep: 100, marginx: 20, marginy: 20 });
  g.setDefaultEdgeLabel(() => ({}));
  for (const box of input.boxes) {
    g.setNode(box.id, { width: box.width, height: box.height });
    if (box.parentId) g.setEdge(box.parentId, box.id);
  }
  dagre.layout(g);
  const placed = new Map<string, Placed>(input.boxes.map((box) => {
    const { x, y, width, height } = g.node(box.id);
    return [box.id, { x, y, width, height }];
  }));
  lastLayout = { input, placed };
  return placed;
}

/** Whether `layoutMindMap` can answer for this document without running dagre. */
export function canReuseLayout(doc: MindMapDocument): boolean {
  return reusedPlaces(layoutInput(doc)) !== null;
}

/** Keeps the positions a layout worker computed, which this thread has not seen. */
export function rememberLayout(doc: MindMapDocument, nodes: Node<MindMapNodeData>[]): void {
  const input = layoutInput(doc);
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const placed = new Map<string, Placed>();
  for (const box of input.boxes) {
    const node = byId.get(box.id);
    if (!node) return;
    placed.set(box.id, { x: node.position.x + box.width / 2, y: node.position.y + box.height / 2, width: box.width, height: box.height });
  }
  lastLayout = { input, placed };
}

export function layoutMindMap(doc: MindMapDocument, edgeMode: EdgeMode = "hierarchy"): {
  nodes: Node<MindMapNodeData>[];
  edges: Edge[];
} {
  const placed = placeNodes(layoutInput(doc));
  const isWorkspaceDocument = doc.derived?.kind === "workspace";

  const derivedLinkCounts = new Map<string, number>();
  for (const reference of doc.references ?? []) {
    derivedLinkCounts.set(reference.sourceId, (derivedLinkCounts.get(reference.sourceId) ?? 0) + 1);
  }

  const rfNodes: Node<MindMapNodeData>[] = [...doc.nodes.values()].map(
    (node) => {
      const pos = placed.get(node.id)!;
      return {
        id: node.id,
        type: "mindmap",
        position: { x: pos.x - pos.width / 2, y: pos.y - pos.height / 2 },
        // Seed viewport culling before offscreen nodes mount; ResizeObserver refines visible nodes.
        initialWidth: pos.width,
        initialHeight: pos.height,
        data: {
          label: node.title,
          level: node.level,
          content: node.content,
          collapsed: node.collapsed,
          childCount: node.children.length,
          linkCount: extractLinksFromMarkdown(node.content).length
            + (isWorkspaceDocument ? 0 : extractMapLinksFromMarkdown(node.content).length + extractPdfLinksFromMarkdown(node.content).length)
            + (derivedLinkCounts.get(node.id) ?? 0),
          ...(node.metadata ? { metadata: node.metadata } : {}),
        },
      };
    },
  );

  const hierarchyEdges: Edge[] = [...doc.nodes.values()]
    .filter((node) => node.parentId)
    .map((node) => ({
      id: `hierarchy:${node.parentId}-${node.id}`,
      source: node.parentId!,
      target: node.id,
      type: "mindmap",
      data: {
        relation: "hierarchy" satisfies EdgeRelation,
        ...(workspaceNodeKind(doc, node.id) === "heading" ? { workspaceContent: true } : {}),
      },
    }));

  const referenceEdges: Edge[] = [];
  const seenReferences = new Set<string>();
  const currentFilename = doc.filePath.split("/").pop()?.replace(/\.md$/i, "") ?? "";

  const pushReferenceEdge = (sourceId: string, targetId: string) => {
    if (!doc.nodes.has(targetId) || targetId === sourceId) return;
    const key = `${sourceId}:${targetId}`;
    if (seenReferences.has(key)) return;
    seenReferences.add(key);
    const relation: EdgeRelation = edgeMode === "backlinks" ? "backlink" : "link";
    referenceEdges.push({
      id: `${relation}:${key}`,
      source: relation === "backlink" ? targetId : sourceId,
      target: relation === "backlink" ? sourceId : targetId,
      type: "mindmap",
      data: { relation },
    });
  };

  for (const node of doc.nodes.values()) {
    const targets = new Set<string>();
    const metadataFile = node.metadata?.file?.split("/").pop()?.replace(/\.md$/i, "") ?? null;
    if (node.metadata?.targetNodeId && (!metadataFile || metadataFile === currentFilename)) {
      targets.add(node.metadata.targetNodeId);
    }
    for (const link of extractMapLinksFromMarkdown(node.content)) {
      const linkFile = link.targetFile?.replace(/\.md$/i, "") ?? null;
      if (!isWorkspaceDocument && (!linkFile || linkFile === currentFilename)) {
        const resolved = resolveMapLinkInDocument({ ...link, targetFile: null }, doc.filePath, doc.nodes.values());
        if (resolved.status === "resolved") targets.add(resolved.nodeId);
      }
    }

    for (const targetId of targets) {
      pushReferenceEdge(node.id, targetId);
    }
  }

  for (const reference of doc.references ?? []) {
    pushReferenceEdge(reference.sourceId, reference.targetId);
  }

  const rfEdges = edgeMode === "hierarchy"
    ? hierarchyEdges
    : edgeMode === "all"
      ? [...hierarchyEdges, ...referenceEdges]
      : referenceEdges;

  return { nodes: rfNodes, edges: rfEdges };
}
