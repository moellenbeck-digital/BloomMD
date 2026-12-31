/**
 * A large map fitted to the screen draws its titles far below a readable size (zoom 0.11: 1.5 px).
 * Below `OVERVIEW_ZOOM` the canvas writes the titles of the top levels in a fixed screen size above
 * their nodes (#1268). This module decides which titles fit; `components/OverviewLabels.tsx` draws them.
 */

/** Below this zoom node titles (14 px) are drawn under 8 px and the overview labels take over. */
export const OVERVIEW_ZOOM = 0.55;
export const OVERVIEW_LABEL_MAX_WIDTH = 160;
const LABEL_HEIGHT = 18;
/** Space between a label and its node, and between two labels, in screen px. */
const GAP = 2;
/** Levels below the highest visible node that get a label. */
const MAX_DEPTH = 2;

export interface OverviewNode {
  id: string;
  title: string;
  /** Heading level; only the difference between nodes counts. */
  level: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface OverviewLabel {
  id: string;
  title: string;
  depth: number;
  /** Top left corner in flow coordinates. */
  x: number;
  y: number;
  /** Size in screen px. */
  width: number;
  height: number;
}

/** Reserves slightly more than the average glyph needs at 12 px; the label cuts a title that is wider. */
function labelWidth(title: string): number {
  let width = 14;
  for (const char of title) {
    width += char.codePointAt(0)! >= 0x2e80 ? 13 : 7.5;
    if (width >= OVERVIEW_LABEL_MAX_WIDTH) return OVERVIEW_LABEL_MAX_WIDTH;
  }
  return Math.ceil(width);
}

interface Box { left: number; top: number; right: number; bottom: number }

/** Do the boxes overlap, or come closer than `space`? */
const overlaps = (a: Box, b: Box, space = 0) =>
  a.left < b.right + space && b.left < a.right + space && a.top < b.bottom + space && b.top < a.bottom + space;

/**
 * Labels for the given zoom. Higher levels are placed first; a label that would overlap one already
 * placed, or cover the node of a higher level, is left out. Panning does not change the result, because it moves all labels alike.
 */
export function overviewLabels(nodes: readonly OverviewNode[], zoom: number): OverviewLabel[] {
  if (!(zoom > 0) || zoom >= OVERVIEW_ZOOM || nodes.length === 0) return [];
  let top = Infinity;
  let left = Infinity;
  let right = -Infinity;
  for (const node of nodes) {
    top = Math.min(top, node.level);
    left = Math.min(left, node.x);
    right = Math.max(right, node.x + node.width);
  }

  const candidates = nodes
    .filter((node) => node.level - top <= MAX_DEPTH)
    .sort((a, b) => a.level - b.level);
  const nodeBoxes = candidates.map((node) => ({
    level: node.level,
    left: node.x * zoom,
    top: node.y * zoom,
    right: (node.x + node.width) * zoom,
    bottom: (node.y + node.height) * zoom,
  }));
  const placed: Box[] = [];
  const labels: OverviewLabel[] = [];
  for (const node of candidates) {
    const width = labelWidth(node.title);
    // Starts with its node; at the right edge of the map it ends with its node instead, so fit view does not cut it.
    let x = node.x * zoom;
    if (x + width > right * zoom) x = Math.max(left * zoom, (node.x + node.width) * zoom - width);
    const y = node.y * zoom - GAP - LABEL_HEIGHT;
    const box = { left: x, top: y, right: x + width, bottom: y + LABEL_HEIGHT };
    if (placed.some((other) => overlaps(box, other, GAP))) continue;
    if (nodeBoxes.some((other) => other.level < node.level && overlaps(box, other))) continue;
    placed.push(box);
    labels.push({ id: node.id, title: node.title, depth: node.level - top, x: x / zoom, y: y / zoom, width, height: LABEL_HEIGHT });
  }
  return labels;
}

/** The node whose label covers this point (flow coordinates), so a tap on a title works like a tap on its node. */
export function overviewLabelAt(labels: readonly OverviewLabel[], point: { x: number; y: number }, zoom: number): string | null {
  const hit = labels.find((label) => point.x >= label.x && point.x <= label.x + label.width / zoom
    && point.y >= label.y && point.y <= label.y + label.height / zoom);
  return hit?.id ?? null;
}
