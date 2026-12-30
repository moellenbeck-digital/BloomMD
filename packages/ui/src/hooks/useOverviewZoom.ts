import { useCallback, useEffect, useRef, type MouseEvent as ReactMouseEvent } from "react";
import { useReactFlow, useStoreApi, type Node } from "@xyflow/react";
import { OVERVIEW_ZOOM, overviewLabelAt, overviewLabels, type OverviewNode } from "../utils/overview-labels";

/** Titles in their natural size (14 px). */
const READABLE_ZOOM = 1;
/**
 * A double click (rename, open a file) must find the node where the first click found it, so the jump waits as long as
 * the usual system limit for the second click.
 */
export const DOUBLE_CLICK_MS = 500;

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
  const labelClick = useRef<{ id: string; at: number } | null>(null);

  const cancel = useCallback(() => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = null;
  }, []);
  useEffect(() => cancel, [cancel, documentKey]);
  // A key drops the waiting jump. The shortcuts stop arrows, Tab, Enter and Delete in the capture phase of `window`, and
  // the focus may rest on `body`: only a listener on `window` itself still sees those keys. A modifier alone counts too:
  // it starts a shortcut or a multi selection, and a dropped jump costs one more click, a late one moves the view away.
  useEffect(() => {
    window.addEventListener("keydown", cancel, true);
    return () => window.removeEventListener("keydown", cancel, true);
  }, [cancel]);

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
    // A button pressed with the keyboard clicks without a position (`detail` 0).
    // Controls and mini map lie outside the pane and keep their click, like a rename field.
    if (event.detail === 0 || !target.closest(".react-flow__pane") || target.closest("input")) return null;
    const point = screenToFlowPosition({ x: event.clientX, y: event.clientY }, { snapToGrid: false });
    const id = overviewLabelAt(overviewLabels(overviewNodes(nodes), zoom), point, zoom);
    const node = nodes.find((entry) => entry.id === id);
    if (!node) return null;
    const under = target.closest(".react-flow__node");
    // React Flow raises a selected node above the labels: what the user sees there is the node. Not for the second
    // click or tap of a double click: the first one has just selected the node, the user still aims at the label.
    const again = labelClick.current?.id === node.id && event.timeStamp - labelClick.current.at <= DOUBLE_CLICK_MS;
    if (!again && under?.classList.contains("selected")) return null;
    // A node button (expand, collapse) has a touch area much larger than the node at this zoom and would take the tap
    // on a label, although the label is drawn above it.
    if (!target.closest("button") && under?.getAttribute("data-id") === node.id) return null;
    event.stopPropagation();
    labelClick.current = { id: node.id, at: event.timeStamp };
    // React Flow's own selection follows, as after a click on the node. The second click of a double click comes here
    // too: its pointerdown has dropped the jump of the first click, so it asks again (#1268).
    store.getState().addSelectedNodes([node.id]);
    zoomLater(node);
    return node.id;
  }, [getViewport, nodes, screenToFlowPosition, store, zoomLater]);

  return { onNodeClick, onLabelClick, cancel };
}
