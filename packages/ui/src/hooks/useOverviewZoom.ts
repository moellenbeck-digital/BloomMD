import { useCallback, useEffect, useRef, type MouseEvent as ReactMouseEvent } from "react";
import { useReactFlow, useStoreApi, type Node } from "@xyflow/react";
import { OVERVIEW_ZOOM, overviewLabelAt, overviewLabels, type OverviewNode } from "../utils/overview-labels";

/** Titles in their natural size (14 px). */
const READABLE_ZOOM = 1;
/** A double click (rename, open a file) must find the node where the first click found it. */
export const DOUBLE_CLICK_MS = 300;

export function overviewNodes(nodes: Node[]): OverviewNode[] {
  return nodes.map((node) => ({
    id: node.id,
    title: String((node.data as { label?: unknown }).label ?? ""),
    level: Number((node.data as { level?: unknown }).level ?? 1),
    x: node.position.x,
    y: node.position.y,
    width: node.measured?.width ?? node.initialWidth ?? 180,
    height: node.measured?.height ?? node.initialHeight ?? 44,
  }));
}

/** In the overview a click or tap on a node, or on its label, zooms to that node at a readable size (#1268). */
export function useOverviewZoom(nodes: Node[], documentKey: string | null) {
  const { getViewport, setCenter, screenToFlowPosition } = useReactFlow();
  const store = useStoreApi();
  const timer = useRef<number | null>(null);

  const cancel = useCallback(() => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = null;
  }, []);
  useEffect(() => cancel, [cancel, documentKey]);

  const zoomTo = useCallback((node: Node) => {
    const [box] = overviewNodes([node]);
    void setCenter(box!.x + box!.width / 2, box!.y + box!.height / 2, {
      zoom: READABLE_ZOOM,
      duration: window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ? 0 : 250,
    });
  }, [setCenter]);

  const zoomLater = useCallback((node: Node) => {
    cancel();
    timer.current = window.setTimeout(() => {
      timer.current = null;
      zoomTo(node);
    }, DOUBLE_CLICK_MS);
  }, [cancel, zoomTo]);

  const onNodeClick = useCallback((event: ReactMouseEvent, node: Node) => {
    cancel();
    // A modifier builds a multi selection, a second click belongs to a double click.
    if (event.detail > 1 || event.shiftKey || event.metaKey || event.ctrlKey) return;
    if (getViewport().zoom >= OVERVIEW_ZOOM || (event.target as HTMLElement).closest("button, input")) return;
    zoomLater(node);
  }, [cancel, getViewport, zoomLater]);

  /**
   * A label covers smaller nodes, and the user aims at what they read: a click on a label is a click on its node,
   * not on whatever lies under it. Runs in the capture phase of click and double click and returns that node.
   * `null` if no label was hit, or the label lies on its own node: then the node handles the click as usual.
   */
  const onLabelClick = useCallback((event: ReactMouseEvent): string | null => {
    const { zoom } = getViewport();
    const target = event.target as HTMLElement;
    if (zoom >= OVERVIEW_ZOOM || event.shiftKey || event.metaKey || event.ctrlKey) return null;
    // Controls and mini map lie outside the pane and keep their click, like a rename field.
    if (!target.closest(".react-flow__pane") || target.closest("input")) return null;
    const point = screenToFlowPosition({ x: event.clientX, y: event.clientY }, { snapToGrid: false });
    const id = overviewLabelAt(overviewLabels(overviewNodes(nodes), zoom), point, zoom);
    const node = nodes.find((entry) => entry.id === id);
    if (!node) return null;
    const under = target.closest(".react-flow__node");
    // A node button (expand, collapse) has a touch area much larger than the node at this zoom and would take the tap
    // on a label. The label is drawn above it, except on the selected node, which React Flow raises above the labels.
    if (target.closest("button")) {
      if (under?.classList.contains("selected")) return null;
    } else if (under?.getAttribute("data-id") === node.id) {
      return null;
    }
    event.stopPropagation();
    // The second click of a double click: the jump of the first one is pending, the node below stays untouched.
    if (event.detail > 1) return node.id;
    // React Flow's own selection follows, as after a click on the node.
    store.getState().addSelectedNodes([node.id]);
    zoomLater(node);
    return node.id;
  }, [getViewport, nodes, screenToFlowPosition, store, zoomLater]);

  return { onNodeClick, onLabelClick, cancel };
}
