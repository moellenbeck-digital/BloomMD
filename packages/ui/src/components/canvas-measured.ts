import type { InternalNode, Node } from "@xyflow/react";

/**
 * Takes the nodes of the store over into the canvas and keeps the size React Flow measured for a node
 * that is still there (#1131).
 *
 * The store builds its nodes without `measured`. A node without `measured` counts as not measured: React
 * Flow drops its handle bounds and hides the edges of it until it measures the node again. It does that
 * only when the node element changes size or is observed anew. If the store replaced the nodes in the same
 * tick as the first measurement, the node could stay unmeasured and its edges stayed hidden.
 *
 * A node of the store that brings its own `measured` keeps it. A node that is new keeps none.
 */
export function keepMeasuredSizes<T extends Node>(current: readonly T[], next: readonly T[]): T[] {
  const measuredById = new Map<string, NonNullable<T["measured"]>>();
  for (const node of current) {
    if (node.measured?.width !== undefined && node.measured.height !== undefined) {
      measuredById.set(node.id, node.measured as NonNullable<T["measured"]>);
    }
  }
  if (measuredById.size === 0) return next as T[];
  return next.map((node) => {
    const measured = measuredById.get(node.id);
    return measured && node.measured === undefined ? { ...node, measured } : node;
  });
}

/**
 * Ids of the nodes React Flow holds with a measured size but without handle bounds (#1135).
 *
 * `keepMeasuredSizes` does not cover this case. If the store replaces the nodes between the moment React
 * Flow measures them and the moment that size reaches the node state, React Flow adopts the new nodes
 * without a size and drops the handle bounds. The size arrives afterwards, the handle bounds stay empty,
 * and React Flow hides the edges of the node. It measures a node again only if its size changes, so nothing
 * repairs this. A node in this state needs a forced measurement (`updateNodeInternals`).
 *
 * A hidden node has no handle bounds by design and is left out.
 */
export function nodeIdsWithoutHandleBounds(nodeLookup: ReadonlyMap<string, InternalNode>): string[] {
  const ids: string[] = [];
  for (const node of nodeLookup.values()) {
    if (node.hidden) continue;
    if (!node.measured.width || !node.measured.height) continue;
    if (!node.internals.handleBounds) ids.push(node.id);
  }
  return ids;
}
