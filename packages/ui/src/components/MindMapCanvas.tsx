"use client";

import { ReplacedTitleNotice } from "./ReplacedTitleNotice";
import { randomUuid } from "@bloommd/core/ids";
import {
  ReactFlow,
  Background,
  Controls,
  ControlButton,
  MiniMap,
  Panel,
  useNodesState,
  useEdgesState,
  useReactFlow,
  useStoreApi,
  useUpdateNodeInternals,
  ReactFlowProvider,
  PanOnScrollMode,
  type NodeTypes,
  type EdgeTypes,
  type Node,
  type OnNodeDrag,
  type Viewport,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { keepMeasuredSizes, nodeIdsWithoutHandleBounds } from "./canvas-measured";
import {
  BookmarkPlus,
  BookOpen,
  ChevronLeft,
  ChevronRight,
  ClipboardCopy,
  ClipboardPaste,
  Focus,
  ListTree,
  Maximize,
  LocateFixed,
  Search,
  Network,
  Pencil,
  Presentation,
  Trash2,
  Redo2,
  Undo2,
} from "lucide-react";
import { lazy, Suspense, useEffect, useCallback, useMemo, useRef, useState } from "react";
import { usePlatform } from "../platform/PlatformContext";
import { useWorkspaceSource } from "../hooks/useWorkspaceSource";
import { MindMapNode } from "./MindMapNode";
import { WebsitePreviewCard } from "./WebsitePreviewCard";
import { MindMapEdge } from "./MindMapEdge";
import { ReadingBackBar } from "./ReadingBackBar";
import { OverviewLabels } from "./OverviewLabels";
import { useOverviewZoom } from "../hooks/useOverviewZoom";
import { useMindMapStore, type LocalViewState } from "../hooks/useMindMapStore";
import type { RootRenameEvent } from "../hooks/useMindMapLayout";
import { dropTargetToMoveIntent, findCanvasDropTarget, type CanvasDropTarget } from "../utils/canvas-drag";
import { isNodeVisibleInViewport, focusNodeElement, hasMovedToField, isCurrentNodeFocusRequest, type NodeFocusRequest } from "../utils/nodeFocus";
import { useLocale } from "../i18n/LocaleContext";
import { CANVAS_ZOOM_VAR } from "../utils/canvas-zoom";
import { useInitialCanvasViewport } from "../hooks/useInitialCanvasViewport";

// The reading view brings the Markdown parser (unified, remark); only a document that is read pays for it.
const ReadingView = lazy(() => import("./ReadingView").then((module) => ({ default: module.ReadingView })));

const nodeTypes: NodeTypes = { mindmap: MindMapNode };
const edgeTypes: EdgeTypes = { mindmap: MindMapEdge };

interface SavedLocalView extends LocalViewState {
  id: string;
  name: string;
  viewport: Viewport;
}

function iconButton(active = false): string {
  return `flex h-8 w-8 pointer-coarse:h-11 pointer-coarse:w-11 shrink-0 items-center justify-center rounded-md border transition-colors ${active
    ? "border-[#FF6B35] bg-[#FFF4EE] text-[#C94D20]"
    : "border-[var(--color-border)] bg-[var(--color-surface-raised)] text-[var(--color-ink-muted)] hover:bg-[var(--color-surface-sunken)] hover:text-[var(--color-ink)]"}`;
}

function OutlineView() {
  const doc = useMindMapStore((state) => state.document);
  const selectedNodeId = useMindMapStore((state) => state.selectedNodeId);
  const setSelectedNodeId = useMindMapStore((state) => state.setSelectedNodeId);
  const setEditorVisible = useMindMapStore((state) => state.setEditorVisible);
  const focusNodeId = useMindMapStore((state) => state.focusNodeId);

  const rows = useMemo(() => {
    if (!doc) return [];
    const result: Array<{ id: string; depth: number }> = [];
    const walk = (id: string, depth: number) => {
      const node = doc.nodes.get(id);
      if (!node) return;
      result.push({ id, depth });
      node.children.forEach((childId) => walk(childId, depth + 1));
    };
    if (focusNodeId && doc.nodes.has(focusNodeId)) walk(focusNodeId, 0);
    else for (const node of doc.nodes.values()) if (node.parentId === null) walk(node.id, 0);
    return result;
  }, [doc, focusNodeId]);

  if (!doc) return null;
  return (
    <div className="h-full overflow-auto bg-[var(--color-surface)] px-4 pb-5 pt-28 sm:px-8 sm:py-5" data-testid="outline-view">
      <div className="mx-auto max-w-4xl border-y border-[var(--color-border)]">
        {rows.map(({ id, depth }) => {
          const node = doc.nodes.get(id)!;
          return (
            <button
              key={id}
              type="button"
              onClick={() => {
                setSelectedNodeId(id);
                setEditorVisible(true);
              }}
              className={`flex min-h-11 w-full items-center gap-3 border-b border-[var(--color-border)] px-3 text-left last:border-b-0 ${selectedNodeId === id ? "bg-[#FFF4EE]" : "hover:bg-[var(--color-surface-sunken)]"}`}
              style={{ paddingLeft: `${12 + depth * 24}px` }}
            >
              <span className="w-7 shrink-0 font-mono text-[10px] font-semibold text-[#C94D20]">H{node.level}</span>
              <span className="min-w-0 flex-1 truncate text-sm font-semibold text-[var(--color-ink)]">{node.title}</span>
              {node.metadata?.kind && node.metadata.kind !== "topic" && (
                <span className="text-xs text-[var(--color-ink-faint)]">{node.metadata.kind}</span>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
}

function PresentationView() {
  const { t } = useLocale();
  const doc = useMindMapStore((state) => state.document);
  const selectedNodeId = useMindMapStore((state) => state.selectedNodeId);
  const setSelectedNodeId = useMindMapStore((state) => state.setSelectedNodeId);
  const focusNodeId = useMindMapStore((state) => state.focusNodeId);
  const ordered = useMemo(() => {
    if (!doc) return [];
    const ids: string[] = [];
    const walk = (id: string) => {
      const node = doc.nodes.get(id);
      if (!node) return;
      ids.push(id);
      node.children.forEach(walk);
    };
    if (focusNodeId && doc.nodes.has(focusNodeId)) walk(focusNodeId);
    else for (const node of doc.nodes.values()) if (node.parentId === null) walk(node.id);
    return ids;
  }, [doc, focusNodeId]);
  const currentIndex = Math.max(0, ordered.indexOf(selectedNodeId ?? ""));
  const current = doc?.nodes.get(ordered[currentIndex] ?? "");
  if (!current) return null;
  return (
    <section className="flex h-full flex-col bg-[var(--color-surface)] px-5 pb-5 pt-32 sm:p-10" data-testid="presentation-view">
      <div className="mx-auto flex w-full max-w-5xl flex-1 flex-col justify-center">
        <div className="font-mono text-xs font-semibold uppercase text-[#C94D20]">H{current.level} · {currentIndex + 1}/{ordered.length}</div>
        <h1 className="mt-4 max-w-4xl text-4xl font-semibold leading-tight text-[var(--color-ink)] sm:text-6xl">{current.title}</h1>
        <WebsitePreviewCard node={current} />
        {current.content && <div className="mt-7 max-w-3xl whitespace-pre-wrap text-lg leading-8 text-[var(--color-ink-muted)]">{current.content}</div>}
      </div>
      <div className="mx-auto flex w-full max-w-5xl items-center justify-between border-t border-[var(--color-border)] pt-4">
        <button type="button" className={iconButton()} disabled={currentIndex === 0} onClick={() => setSelectedNodeId(ordered[currentIndex - 1] ?? null)} aria-label={t.previousNode}><ChevronLeft size={18} /></button>
        <div className="h-1 flex-1 mx-4 bg-[var(--color-border)]"><div className="h-full bg-[#FF6B35]" style={{ width: `${((currentIndex + 1) / ordered.length) * 100}%` }} /></div>
        <button type="button" className={iconButton()} disabled={currentIndex === ordered.length - 1} onClick={() => setSelectedNodeId(ordered[currentIndex + 1] ?? null)} aria-label={t.nextNode}><ChevronRight size={18} /></button>
      </div>
    </section>
  );
}

export interface MindMapCanvasProps {
  onSearchNodes?: () => void;
  /** Mount only nodes intersecting the viewport (enabled by the desktop host). */
  onlyRenderVisibleElements?: boolean;
  onRootRename?: (event: RootRenameEvent) => void;
  /** Opens a host-provided, node-scoped assistant workflow for the selected node. */
  onAskAgent?: () => void;
  /** Activity belonging to the selected node's agent action. */
  agentActivity?: { queuedOrRunning: number; pendingProposals: number };
}

function MindMapCanvasInner({ onRootRename, onAskAgent, onSearchNodes, agentActivity, onlyRenderVisibleElements = false }: MindMapCanvasProps) {
  const { t } = useLocale();
  const platform = usePlatform();
  const workspaceSource = useWorkspaceSource();
  const storeNodes = useMindMapStore((state) => state.nodes);
  const storeEdges = useMindMapStore((state) => state.edges);
  const document = useMindMapStore((state) => state.document);
  const isOverview = document?.derived?.kind === "workspace";
  const readOnly = useMindMapStore((state) => state.readOnly);
  const selectedNodeId = useMindMapStore((state) => state.selectedNodeId);
  const selectedNodeIds = useMindMapStore((state) => state.selectedNodeIds);
  const setSelectedNodeId = useMindMapStore((state) => state.setSelectedNodeId);
  const setSelectedNodeIds = useMindMapStore((state) => state.setSelectedNodeIds);
  const moveNode = useMindMapStore((state) => state.moveNode);
  const relayout = useMindMapStore((state) => state.relayout);
  const edgeMode = useMindMapStore((state) => state.edgeMode);
  const setEdgeMode = useMindMapStore((state) => state.setEdgeMode);
  const canvasMode = useMindMapStore((state) => state.canvasMode);
  const exportRenderAll = useMindMapStore((state) => state.exportRenderAll);
  const setCanvasMode = useMindMapStore((state) => state.setCanvasMode);
  const setMapViewport = useMindMapStore((state) => state.setMapViewport);
  const restoreViewport = useMindMapStore((state) => state.restoreViewport);
  const focusNodeId = useMindMapStore((state) => state.focusNodeId);
  const setFocusNodeId = useMindMapStore((state) => state.setFocusNodeId);
  const collapsedIds = useMindMapStore((state) => state.collapsedIds);
  const copyBranches = useMindMapStore((state) => state.copyBranches);
  const pasteBranches = useMindMapStore((state) => state.pasteBranches);
  const layoutPending = useMindMapStore((state) => state.layoutPending);
  const layoutFailed = useMindMapStore((state) => state.layoutFailed);
  const statusMessage = useMindMapStore((state) => state.statusMessage);
  const setStatusMessage = useMindMapStore((state) => state.setStatusMessage);
  const applyViewState = useMindMapStore((state) => state.applyViewState);
  const undo = useMindMapStore((state) => state.undo);
  const redo = useMindMapStore((state) => state.redo);
  const canUndo = useMindMapStore((state) => state.canUndo());
  const canRedo = useMindMapStore((state) => state.canRedo());

  const [nodes, setNodes, onNodesChange] = useNodesState(storeNodes);
  const [edges, setEdges, onEdgesChange] = useEdgesState(storeEdges);
  const [dropTarget, setDropTarget] = useState<CanvasDropTarget | null>(null);
  const [savedViews, setSavedViews] = useState<SavedLocalView[]>([]);
  const [selectedViewId, setSelectedViewId] = useState("");
  const draggedNodeRef = useRef<string | null>(null);
  const pendingFocusRef = useRef<NodeFocusRequest | null>(null);
  const rfStore = useStoreApi();
  const updateNodeInternals = useUpdateNodeInternals();
  const { getNode, getViewport, getNodesBounds, fitBounds, setCenter, setViewport } = useReactFlow();
  // Node controls cancel the zoom on touch screens (see `CANVAS_ZOOM_VAR`), so the variable follows every viewport change.
  const publishZoom = useCallback((_event: unknown, viewport: Viewport) => {
    window.document.getElementById("mindmap-canvas")?.style.setProperty(CANVAS_ZOOM_VAR, String(viewport.zoom));
  }, []);
  const viewStorageKey = `bloommd:views:${document?.frontmatter.id || document?.filePath || "none"}`;
  const documentViewKey = document ? `${document.frontmatter.id}:${document.filePath}` : null;
  const initialViewportReady = useInitialCanvasViewport(documentViewKey, canvasMode, isOverview, storeNodes, layoutPending, onlyRenderVisibleElements);
  const overviewZoom = useOverviewZoom(nodes, documentViewKey);

  useEffect(() => {
    // The store builds its nodes without a measured size. Taking them over as they are drops the sizes React Flow
    // has just measured. If that happens in the same tick as the measurement, the node counts as unmeasured, its size
    // does not change, nothing measures it again, and its edges stay hidden (#1131). So keep the measured size.
    setNodes((current) => keepMeasuredSizes(current, storeNodes));
    setEdges(storeEdges);
  }, [storeNodes, storeEdges, setNodes, setEdges]);
  useEffect(() => {
    // Replacing the nodes in the same tick as the first measurement can leave a node with a size but without handle
    // bounds. React Flow hides its edges and measures it again only on a size change, so measure it by hand (#1135).
    // This effect runs after the effects of React Flow, which have taken the nodes over by then.
    const unmeasured = nodeIdsWithoutHandleBounds(rfStore.getState().nodeLookup);
    if (unmeasured.length > 0) updateNodeInternals(unmeasured);
  }, [nodes, rfStore, updateNodeInternals]);
  useEffect(() => {
    if (canvasMode !== "map") return;
    const nodesContainer = window.document.querySelector<HTMLElement>("#mindmap-canvas .react-flow__nodes");
    if (!nodesContainer) return;

    nodesContainer.setAttribute("role", "tree");
    nodesContainer.setAttribute("aria-label", t.mindMap);
    return () => {
      nodesContainer.removeAttribute("role");
      nodesContainer.removeAttribute("aria-label");
    };
  }, [canvasMode, t.mindMap]);
  useEffect(() => {
    const focusNode = (event: Event) => {
      const { nodeId, requestId, reveal, center, activeAtRequest = null } = (event as CustomEvent<Partial<NodeFocusRequest>>).detail ?? {};
      if (!nodeId || typeof requestId !== "number" || !isCurrentNodeFocusRequest(requestId)) return;
      pendingFocusRef.current = { nodeId, requestId, reveal, center, activeAtRequest };
      if (!initialViewportReady || layoutPending) return;
      // The pan takes a moment: whoever clicked into a field meanwhile keeps the focus.
      const focusTarget = () => { if (!hasMovedToField(activeAtRequest)) focusNodeElement(nodeId); };
      const revealTarget = () => {
        if (!isCurrentNodeFocusRequest(requestId)) return;
        focusTarget();
        if (reveal === false) { pendingFocusRef.current = null; return; }
        const node = getNode(nodeId);
        if (!node) return;
        const width = node.measured?.width ?? node.width ?? node.initialWidth ?? 180;
        const height = node.measured?.height ?? node.height ?? node.initialHeight ?? 54;
        const viewport = getViewport();
        const canvas = window.document.querySelector<HTMLElement>("#mindmap-canvas .react-flow");
        if (!center && canvas && isNodeVisibleInViewport(
          { ...node.position, width, height }, viewport,
          { width: canvas.clientWidth, height: canvas.clientHeight },
        )) {
          pendingFocusRef.current = null;
          return;
        }
        void setCenter(node.position.x + width / 2, node.position.y + height / 2, {
          duration: center ? 0 : 250,
          zoom: center ? Math.max(0.8, viewport.zoom) : viewport.zoom,
        }).then(() => {
          // A culled node mounts after the viewport reaches it. Focus only the current request.
          window.setTimeout(() => {
            if (isCurrentNodeFocusRequest(requestId)) {
              focusTarget();
              pendingFocusRef.current = null;
            }
          }, 0);
        });
      };
      if (center) revealTarget();
      else requestAnimationFrame(revealTarget);
    };
    if (pendingFocusRef.current) {
      const pending = pendingFocusRef.current;
      if (isCurrentNodeFocusRequest(pending.requestId)) {
        focusNode(new window.CustomEvent("bloommd:focus-node", { detail: pending }));
      } else pendingFocusRef.current = null;
    }
    window.addEventListener("bloommd:focus-node", focusNode);
    return () => window.removeEventListener("bloommd:focus-node", focusNode);
  }, [getNode, getViewport, initialViewportReady, layoutPending, nodes, setCenter, storeNodes]);
  useEffect(() => {
    try { setSavedViews(JSON.parse(localStorage.getItem(viewStorageKey) ?? "[]") as SavedLocalView[]); }
    catch { setSavedViews([]); }
  }, [viewStorageKey]);

  const onNodeDragStart: OnNodeDrag<Node> = useCallback((_, node) => { draggedNodeRef.current = node.id; }, []);
  const onNodeDrag: OnNodeDrag<Node> = useCallback((_, node) => {
    setDropTarget(findCanvasDropTarget(nodes, node.id, {
      x: node.position.x + (node.measured?.width ?? 180) / 2,
      y: node.position.y + (node.measured?.height ?? 54) / 2,
    }));
  }, [nodes]);
  const onNodeDragStop: OnNodeDrag<Node> = useCallback(() => {
    const draggedId = draggedNodeRef.current;
    draggedNodeRef.current = null;
    const target = dropTarget;
    setDropTarget(null);
    if (!draggedId || !target || !document) { relayout(); return; }
    const moveIntent = dropTargetToMoveIntent(document, target);
    if (!moveIntent) { relayout(); return; }
    moveNode(draggedId, moveIntent.newParentId, moveIntent.index);
  }, [document, dropTarget, moveNode, relayout]);

  const saveLocalView = useCallback(() => {
    const next: SavedLocalView = {
      id: randomUuid(),
      name: `View ${savedViews.length + 1}`,
      viewport: getViewport(),
      focusNodeId,
      collapsedIds: [...collapsedIds],
      edgeMode,
    };
    const updated = [...savedViews, next];
    setSavedViews(updated);
    setSelectedViewId(next.id);
    localStorage.setItem(viewStorageKey, JSON.stringify(updated));
  }, [collapsedIds, edgeMode, focusNodeId, getViewport, savedViews, viewStorageKey]);

  const loadView = useCallback((id: string) => {
    const view = savedViews.find((entry) => entry.id === id);
    if (!view) return;
    applyViewState(view);
    void setViewport(view.viewport, { duration: 250 });
  }, [applyViewState, savedViews, setViewport]);

  const renameView = useCallback((id: string) => {
    const view = savedViews.find((entry) => entry.id === id);
    if (!view) return;
    const name = window.prompt(t.viewNamePrompt, view.name)?.trim();
    if (!name || name === view.name) return;
    const updated = savedViews.map((entry) => entry.id === id ? { ...entry, name } : entry);
    setSavedViews(updated);
    localStorage.setItem(viewStorageKey, JSON.stringify(updated));
  }, [savedViews, t.viewNamePrompt, viewStorageKey]);

  const deleteView = useCallback((id: string) => {
    const view = savedViews.find((entry) => entry.id === id);
    if (!view || !window.confirm(t.deleteSavedViewConfirm.replace("%name%", view.name))) return;
    const updated = savedViews.filter((entry) => entry.id !== id);
    setSavedViews(updated);
    localStorage.setItem(viewStorageKey, JSON.stringify(updated));
  }, [savedViews, t.deleteSavedViewConfirm, viewStorageKey]);

  const dropPositionLabel = dropTarget?.position === "before"
    ? t.dropBefore
    : dropTarget?.position === "after"
      ? t.dropAfter
      : t.dropInside;

  const styledNodes = useMemo(() => nodes.map((node) => ({
    ...node,
    data: {
      ...node.data,
      dropPosition: dropTarget?.nodeId === node.id ? dropTarget.position : undefined,
      ...(node.id === document?.rootId && onRootRename ? { onRootRename } : {}),
      ...(node.id === selectedNodeId && onAskAgent ? { onAskAgent, agentActivity } : {}),
    },
  })), [agentActivity, document?.rootId, dropTarget, nodes, onAskAgent, onRootRename, selectedNodeId]);

  // Back from the reading mode is always visible and is the only control there: no map, editor or node actions.
  const modeToolbar = canvasMode === "reading" ? (
    <ReadingBackBar />
  ) : (
    <div className="relative z-20 mx-3 my-2 flex w-fit max-w-[calc(100%-1.5rem)] shrink-0 group-has-[[data-replaced-title]]/canvas:min-h-[calc(2.5rem+2px)] pointer-coarse:group-has-[[data-replaced-title]]/canvas:min-h-[calc(3.25rem+2px)] group-has-[[data-replaced-title]]/canvas:shrink group-has-[[data-replaced-title]]/canvas:overflow-y-auto flex-wrap items-center gap-1 rounded-md border border-[var(--color-border)] bg-[var(--color-surface-raised)] p-1 shadow-sm" aria-label={t.canvasModes} data-testid="view-mode-toggle">
      <button type="button" className={iconButton(canvasMode === "map")} onClick={() => setCanvasMode("map")} title={t.mindMap} aria-label={t.mindMap} data-testid="view-mode-map"><Network size={16} /></button>
      <button type="button" className={iconButton(canvasMode === "outline")} onClick={() => setCanvasMode("outline")} title={t.outline} aria-label={t.outline} data-testid="view-mode-outline"><ListTree size={16} /></button>
      <button type="button" className={iconButton(canvasMode === "presentation")} onClick={() => setCanvasMode("presentation")} title={t.presentation} aria-label={t.presentation} data-testid="view-mode-presentation"><Presentation size={16} /></button>
      <button type="button" className={`${iconButton(false)} max-sm:h-11 max-sm:w-11`} onClick={() => setCanvasMode("reading")} title={`${t.readingMode} (Alt+L)`} aria-label={t.readingMode} data-testid="view-mode-reading"><BookOpen size={16} /></button>
      <span className="mx-1 h-5 w-px bg-[var(--color-border)]" />
      {onSearchNodes && <button type="button" style={{ width: "auto" }} className={`${iconButton(false)} gap-2 px-2 pointer-coarse:min-w-11`} onClick={onSearchNodes} title={t.searchNodes} aria-label={t.searchNodes}><Search size={16} /><span className="hidden sm:inline text-xs">{t.searchNodes}</span></button>}
      <button type="button" className={iconButton(false)} disabled={!selectedNodeId} onClick={() => { if (selectedNodeId) useMindMapStore.getState().revealNode(selectedNodeId); }} title={t.showSelectedNode} aria-label={t.showSelectedNode}><LocateFixed size={16} /></button>
      <label className="sr-only" htmlFor="edge-mode">{t.edgeMode}</label>
      <select id="edge-mode" className="h-8 pointer-coarse:h-11 rounded-md border border-[var(--color-border)] bg-[var(--color-surface-raised)] px-2 text-xs text-[var(--color-ink)]" value={edgeMode} onChange={(event) => setEdgeMode(event.target.value as typeof edgeMode)} aria-label={t.edgeMode} data-testid="edge-mode">
        <option value="hierarchy">{t.structure}</option>
        <option value="links">{t.links}</option>
        <option value="backlinks">{t.backlinks}</option>
        <option value="all">{t.allRelations}</option>
      </select>
      <span className="mx-1 h-5 w-px bg-[var(--color-border)]" />
      {!readOnly && <><button type="button" className={iconButton()} disabled={!canUndo} onClick={undo} title={`${t.undo} (Cmd/Ctrl+Z)`} aria-label={t.undo} data-testid="canvas-undo"><Undo2 size={16} /></button>
      <button type="button" className={iconButton()} disabled={!canRedo} onClick={redo} title={`${t.redo} (Cmd/Ctrl+Shift+Z)`} aria-label={t.redo} data-testid="canvas-redo"><Redo2 size={16} /></button></>}
      <span className="mx-1 h-5 w-px bg-[var(--color-border)]" />
      <button type="button" className={iconButton(Boolean(focusNodeId))} disabled={!selectedNodeId} onClick={() => setFocusNodeId(focusNodeId ? null : selectedNodeId)} title={focusNodeId ? t.exitFocus : t.focusBranch} aria-label={focusNodeId ? t.exitFocus : t.focusBranch} data-testid="canvas-focus"><Focus size={16} /></button>
      {!isOverview && <button type="button" className={iconButton()} disabled={selectedNodeIds.length === 0} onClick={() => copyBranches()} title={t.copyBranches} aria-label={t.copyBranches} data-testid="canvas-copy"><ClipboardCopy size={16} /></button>}
      {!readOnly && <button type="button" className={iconButton()} onClick={() => pasteBranches()} title={t.pasteBranches} aria-label={t.pasteBranches} data-testid="canvas-paste"><ClipboardPaste size={16} /></button>}
      <button type="button" className={iconButton()} onClick={saveLocalView} title={t.saveLocalView} aria-label={t.saveLocalView}><BookmarkPlus size={16} /></button>
      {savedViews.length > 0 && <>
        <select className="h-8 pointer-coarse:h-11 max-w-32 rounded-md border border-[var(--color-border)] bg-[var(--color-surface-raised)] px-2 text-xs text-[var(--color-ink)]" value={selectedViewId} onChange={(event) => { setSelectedViewId(event.target.value); loadView(event.target.value); }} aria-label={t.loadSavedView}><option value="" disabled>{t.views}</option>{savedViews.map((view) => <option key={view.id} value={view.id}>{view.name}</option>)}</select>
        <button type="button" className={iconButton()} disabled={!selectedViewId} onClick={() => renameView(selectedViewId)} title={t.renameSavedView} aria-label={t.renameSavedView}><Pencil size={15} /></button>
        <button type="button" className={iconButton()} disabled={!selectedViewId} onClick={() => { deleteView(selectedViewId); setSelectedViewId(""); }} title={t.deleteSavedView} aria-label={t.deleteSavedView}><Trash2 size={15} /></button>
      </>}
    </div>
  );

  return (
    <div
      // A size container: the replaced-title notice (#1306) turns compact by the height of this column, not of the window.
      className="group/canvas relative flex h-full w-full flex-col [container:canvas/size]"
      id="mindmap-canvas"
      tabIndex={-1}
      data-testid="mindmap-canvas"
      // "true" once the initial view of this document is applied (fit or restored); lets E2E wait for it instead of guessing.
      data-viewport-fitted={initialViewportReady ? "true" : "false"}
      // Whatever the user does next (drag, zoom, fit, expand, a key) drops a jump from the overview that still waits.
      // A click that asks for a jump again comes after its pointerdown.
      onPointerDownCapture={overviewZoom.cancel}
      onKeyDownCapture={overviewZoom.cancel}
      onKeyDown={(event) => {
        if (isOverview && event.key === "Enter" && event.target === event.currentTarget && selectedNodeId && !event.repeat && !event.nativeEvent.isComposing && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey) {
          event.preventDefault();
          void workspaceSource.open(selectedNodeId);
        }
      }}
      onClickCapture={(event) => {
        const target = event.target as HTMLElement | null;
        if (target?.closest('[data-testid="node-action-ask-agent"]')) {
          onAskAgent?.();
          return;
        }
        // On touch screens Chrome moves a tap near a node onto the node's action bar (touch adjustment). The bar
        // is no empty canvas: such a click must keep the node selected.
        if (target?.closest('[data-testid="node-action-toolbar"]')) return;
        const labelled = canvasMode === "map" ? overviewZoom.onLabelClick(event) : null;
        if (labelled) {
          setSelectedNodeId(labelled);
          return;
        }
        if (target?.closest(".react-flow__pane")) setSelectedNodeId(null);
      }}
      // A double click on an overview label must not rename or open the node under it (#1268).
      onDoubleClickCapture={(event) => { if (canvasMode === "map") overviewZoom.onLabelClick(event); }}
    >
      {isOverview && <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-[var(--color-border)] bg-[var(--color-surface-raised)] px-4 py-3" data-testid="workspace-overview-banner">
        <div>
          <div className="text-sm font-semibold text-[var(--color-ink)]">{t.folderOverview}</div>
          <p className="mt-0.5 text-xs text-[var(--color-ink-muted)]">{platform.workspace?.canEdit === false ? t.folderOverviewReadHint : t.folderOverviewHint}</p>
        </div>
      </div>}
      {modeToolbar}
      {(layoutPending || layoutFailed) && <div role="status" className="absolute left-1/2 top-16 z-10 -translate-x-1/2 rounded-md bg-[var(--color-surface-raised)] px-3 py-2 text-sm text-[var(--color-ink)] shadow-md">
        {layoutPending ? t.layoutInProgress : t.layoutFailed}
        {layoutFailed && <button type="button" onClick={relayout} className="ml-3 underline pointer-coarse:min-h-11 pointer-coarse:min-w-11">{t.retryLayout}</button>}
      </div>}
      {/* With the notice (#1306) the map keeps at least one row of zoom buttons. */}
      <div className="relative min-h-0 flex-1 group-has-[[data-replaced-title]]/canvas:min-h-[52px] [container:flow/size]">
      {canvasMode === "reading" ? <Suspense fallback={null}><ReadingView /></Suspense> : canvasMode === "outline" ? <OutlineView /> : canvasMode === "presentation" ? <PresentationView /> : (
        <ReactFlow
            onlyRenderVisibleElements={onlyRenderVisibleElements && !exportRenderAll}
            nodes={styledNodes}
            edges={edges}
            onNodesChange={onNodesChange}
            onEdgesChange={onEdgesChange}
            onNodeClick={(event, node) => { setSelectedNodeId(node.id); overviewZoom.onNodeClick(event, node); }}
            onNodeDoubleClick={overviewZoom.cancel}
            onPaneClick={() => setSelectedNodeId(null)}
            onSelectionChange={({ nodes: selected }) => {
            // React Flow can briefly emit an empty selection while nodes are being replaced after a Yjs edit.
            // Keep the active editor open; an explicit pane click still clears selection below.
            if (selected.length === 0) return;

            const storeState = useMindMapStore.getState();
            const availableNodeIds = new Set(storeState.nodes.map((node) => node.id));
            const selectedIds = selected
              .map((node) => node.id)
              .filter((nodeId) => availableNodeIds.has(nodeId));
            if (selectedIds.length === 0) return;

            const activeNodeId = storeState.selectedNodeId;
            // During a node rename React Flow may emit the previous selection after its node
            // elements were reconciled. Never let that transient snapshot steal the store's
            // active node; a real click/keyboard mutation updates the store first.
            if (activeNodeId && !selectedIds.includes(activeNodeId)) return;

            const orderedIds = activeNodeId && selectedIds.includes(activeNodeId)
              ? [...selectedIds.filter((nodeId) => nodeId !== activeNodeId), activeNodeId]
              : selectedIds;

            setSelectedNodeIds(orderedIds);
            }}
            onInit={(instance) => publishZoom(null, instance.getViewport())}
            onMove={publishZoom}
            // The user pans or zooms on their own: a pending jump from the overview is dropped.
            onMoveStart={(event) => { if (event) overviewZoom.cancel(); }}
            onNodeDragStart={onNodeDragStart}
            onNodeDrag={onNodeDrag}
            onNodeDragStop={onNodeDragStop}
            nodeTypes={nodeTypes}
            edgeTypes={edgeTypes}
            edgesFocusable={!isOverview}
            edgesReconnectable={!readOnly}
            nodesDraggable={!readOnly}
            nodesConnectable={!readOnly}
            // "Back to map" from the reading mode returns to the exact pan/zoom instead of fitting the whole map.
            fitView={!restoreViewport}
            defaultViewport={restoreViewport ?? undefined}
            onMoveEnd={(_, viewport) => setMapViewport(viewport)}
            fitViewOptions={{ padding: 0.3 }}
            minZoom={0.1}
            maxZoom={2}
            deleteKeyCode={null}
            selectionKeyCode="Shift"
            multiSelectionKeyCode="Shift"
            // Touch (docs/MOBILE-MATRIX.md): with `panOnDrag === true` one finger pans on empty space and drags a node on a node,
            // so `selectionOnDrag` draws no selection box there. Pinch zooms; `zoomOnDoubleClick` stays off for double-tap rename.
            selectionOnDrag
            panOnDrag
            panOnScroll
            panOnScrollSpeed={0.8}
            panOnScrollMode={PanOnScrollMode.Free}
            zoomOnDoubleClick={false}
            zoomOnPinch
            zoomOnScroll={false}
            proOptions={{ hideAttribution: true }}
          >
            <Background color="#D8D4CE" gap={24} size={1} />
            <OverviewLabels nodes={nodes} />
            <Controls showFitView={!onlyRenderVisibleElements} fitViewOptions={isOverview && typeof window !== "undefined" && window.matchMedia?.("(pointer: coarse)").matches ? { padding: 0.6 } : undefined} showInteractive={!isOverview} position="bottom-right" data-testid="react-flow-controls" className="[@container_flow_(max-height:210px)]:m-1! [@container_flow_(max-height:210px)]:flex-row!">
              {onlyRenderVisibleElements && <ControlButton className="react-flow__controls-fitview" title={t.canvasFitView} aria-label={t.canvasFitView} onClick={() => {
                if (storeNodes.length === 0) return;
                void fitBounds(getNodesBounds(storeNodes), { padding: isOverview && window.matchMedia?.("(pointer: coarse)").matches ? 0.6 : 0.3 })
                  .catch((error: unknown) => console.error("[BloomMD] Canvas fit failed:", error));
              }}><Maximize /></ControlButton>}
            </Controls>
            <MiniMap data-testid="react-flow-minimap" className="hidden sm:block [@container_flow_(max-height:210px)_and_(max-width:420px)]:hidden!" position="bottom-left" nodeColor={(node) => (node.data as { metadata?: { kind?: string } }).metadata?.kind === "portal" ? "#2684FF" : "var(--color-bloom-strong)"} />
            {dropTarget && <Panel position="bottom-center"><div className="rounded-md border border-[#FF6B35] bg-[var(--color-surface-raised)] px-3 py-1.5 text-xs font-semibold text-[var(--color-ink)] shadow-md">{dropPositionLabel}</div></Panel>}
            {statusMessage && (
              <Panel position="top-center" className="mt-14">
                <div role="status" className="flex items-center gap-3 rounded-md border border-[#FF6B35] bg-[var(--color-surface-raised)] px-3 py-1.5 text-xs text-[var(--color-ink)] shadow-md">
                  <span>{statusMessage}</span>
                  <button type="button" onClick={() => setStatusMessage(null)} aria-label={t.dismissMessage} className="text-[var(--color-ink-muted)] hover:text-[var(--color-ink)] pointer-coarse:min-h-11 pointer-coarse:min-w-11">×</button>
                </div>
              </Panel>
            )}
        </ReactFlow>
      )}
      </div>
      <ReplacedTitleNotice />
    </div>
  );
}

export function MindMapCanvas(props: MindMapCanvasProps = {}) {
  return <ReactFlowProvider><MindMapCanvasInner {...props} /></ReactFlowProvider>;
}
