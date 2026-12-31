"use client";

import { useMemo } from "react";
import { useStore, ViewportPortal, type Node } from "@xyflow/react";
import { useMindMapStore } from "../hooks/useMindMapStore";
import { overviewNodes } from "../hooks/useOverviewZoom";
import { OVERVIEW_ZOOM, overviewLabels } from "../utils/overview-labels";

/**
 * Titles of the top levels in a fixed screen size while the map is zoomed out too far to read it (#1268).
 * They never take a pointer event and are no part of an export or of the accessibility tree (the nodes are).
 */
export function OverviewLabels({ nodes }: { nodes: Node[] }) {
  // One value for every readable zoom, so zooming there renders nothing.
  const zoom = useStore((state) => (state.transform[2] < OVERVIEW_ZOOM ? state.transform[2] : 0));
  const exporting = useMindMapStore((state) => state.exportRenderAll);
  const labels = useMemo(() => (zoom ? overviewLabels(overviewNodes(nodes), zoom) : []), [nodes, zoom]);
  if (!zoom || exporting) return null;
  return (
    <ViewportPortal>
      {/* Above the nodes, below a selected node and its action bar (React Flow raises it to 1000). */}
      <div aria-hidden="true" data-testid="overview-labels" className="pointer-events-none absolute left-0 top-0" style={{ zIndex: 999 }}>
        {labels.map((label) => (
          <div
            key={label.id}
            data-testid="overview-label"
            data-label-node={label.id}
            data-depth={label.depth}
            className={`absolute left-0 top-0 truncate rounded border border-[var(--color-border)] bg-[var(--color-surface-raised)] px-1.5 text-[12px] leading-4 text-[var(--color-ink)] shadow-sm ${label.depth === 0 ? "font-bold" : label.depth === 1 ? "font-semibold" : "font-medium"}`}
            style={{
              width: label.width,
              height: label.height,
              transformOrigin: "0 0",
              transform: `translate(${label.x}px, ${label.y}px) scale(${1 / zoom})`,
            }}
          >
            {label.title}
          </div>
        ))}
      </div>
    </ViewportPortal>
  );
}
