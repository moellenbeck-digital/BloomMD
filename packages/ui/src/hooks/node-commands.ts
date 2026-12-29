import type { MindMapDocument } from "@bloommd/core/browser";
import { useMindMapStore, type TaskChange } from "./useMindMapStore";
import { focusNodeElement, isEditableElement, requestNodeFocus } from "../utils/nodeFocus";

/** Moving nodes and setting tasks without dragging or the side panel: one path for keys and palette (#1267). */
export type NodeMove = "up" | "down" | "indent" | "outdent";

/** Where the move would put the node, or null at the root, at an edge and for the focused branch's root. */
export function planNodeMove(
  doc: MindMapDocument,
  nodeId: string,
  move: NodeMove,
  focusNodeId: string | null = null,
): { parentId: string; index: number } | null {
  const parentId = doc.nodes.get(nodeId)?.parentId;
  const parent = parentId ? doc.nodes.get(parentId) : undefined;
  if (!parent) return null;
  const index = parent.children.indexOf(nodeId);
  if (index < 0) return null;
  // yMoveNode corrects the index itself when the parent stays the same, hence +2 for one step down.
  if (move === "up") return index > 0 ? { parentId: parent.id, index: index - 1 } : null;
  if (move === "down") return index < parent.children.length - 1 ? { parentId: parent.id, index: index + 2 } : null;
  if (move === "indent") {
    const sibling = index > 0 ? doc.nodes.get(parent.children[index - 1]!) : undefined;
    return sibling ? { parentId: sibling.id, index: sibling.children.length } : null;
  }
  // Leaving a focused branch would make the node disappear from view.
  const grandparent = parent.id !== focusNodeId && parent.parentId ? doc.nodes.get(parent.parentId) : undefined;
  return grandparent ? { parentId: grandparent.id, index: grandparent.children.indexOf(parent.id) + 1 } : null;
}

/** Focus stays on the node; once the new layout is there, the view follows it. */
function followNode(nodeId: string): void {
  focusNodeElement(nodeId);
  if (typeof window === "undefined") return; // store-only callers (tests) have no view to follow
  const reveal = () => window.requestAnimationFrame(() => {
    // The layout may take a while: whoever typed into a field meanwhile keeps the focus.
    if (useMindMapStore.getState().selectedNodeId !== nodeId || isEditableElement(window.document.activeElement)) return;
    requestNodeFocus(nodeId);
  });
  if (!useMindMapStore.getState().layoutPending) {
    reveal();
    return;
  }
  const unsubscribe = useMindMapStore.subscribe((state) => {
    if (state.layoutPending) return;
    unsubscribe();
    reveal();
  });
}

export function moveNodeByCommand(nodeId: string, move: NodeMove): void {
  const state = useMindMapStore.getState();
  if (!state.document) return;
  const target = planNodeMove(state.document, nodeId, move, state.focusNodeId);
  if (!target) return;
  // Every command is its own undo step, also when keys follow each other quickly.
  state.undoManager?.stopCapturing();
  state.moveNode(nodeId, target.parentId, target.index);
  state.undoManager?.stopCapturing();
  const next = useMindMapStore.getState();
  // A refused move (depth limit, read-only) leaves the branch closed.
  if (move === "indent" && next.document?.nodes.get(nodeId)?.parentId === target.parentId && next.collapsedIds.has(target.parentId)) {
    next.toggleCollapse(target.parentId);
  }
  followNode(nodeId);
}

/** Check off; if every selected task is done already, open them again. */
export function toggleTasksDone(ids: string[]): void {
  const state = useMindMapStore.getState();
  const tasks = ids.map((id) => state.document?.nodes.get(id)?.metadata).filter((metadata) => metadata?.kind === "task");
  if (tasks.length === 0) return;
  state.setTaskStatus(ids, tasks.every((metadata) => metadata!.status === "done") ? "open" : "done");
}

export type { TaskChange };

/** The due and assignee fields stay in the side panel: open it and put the cursor there. */
export function editTaskFields(nodeId: string): void {
  const state = useMindMapStore.getState();
  state.setEditorVisible(true);
  let attempts = 0;
  const tryFocus = () => {
    const current = useMindMapStore.getState();
    if (!current.editorVisible || current.selectedNodeId !== nodeId) return;
    const field = window.document.querySelector<HTMLElement>("[data-testid='node-task-due']");
    if (field) field.focus();
    else if (++attempts < 100) window.setTimeout(tryFocus, 50);
  };
  window.setTimeout(tryFocus, 0);
}
