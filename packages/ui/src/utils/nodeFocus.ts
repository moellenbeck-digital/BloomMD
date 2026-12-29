/** Focus the rendered node element without moving the browser's page scroll position. */
export function focusNodeElement(nodeId: string): boolean {
  if (typeof document === "undefined") return false;
  // Workspace IDs contain real filenames, including quotes and other CSS metacharacters.
  const element = Array.from(document.querySelectorAll<HTMLElement>("[data-node-id]")).find((node) => node.dataset.nodeId === nodeId);
  if (!element) return false;
  if (element.getAttribute("tabindex") === "-1") return false;
  // A reveal queued before inline rename must not take focus away from its input.
  const active = document.activeElement;
  if (active instanceof HTMLElement && element.contains(active) && active.matches("input, textarea, [contenteditable='true']")) return false;
  element.focus({ preventScroll: true });
  return document.activeElement === element;
}

export interface NodeFocusRequest {
  nodeId: string;
  requestId: number;
  reveal?: boolean;
  center?: boolean;
  activeAtRequest?: Element | null;
}

let latestRequestId = 0;
let pendingTimer: number | null = null;

/**
 * A node can be unfocusable for a moment after a mutation: React Flow keeps a freshly measured or
 * re-laid-out node hidden, and its tab stop follows the selection. 200 ms were not enough when a
 * rename re-measured the root on a slow machine, so the focus never arrived (#1187). Retries stop
 * at the first success, on any newer request, or as soon as the user moves focus elsewhere.
 */
const FOCUS_RETRY_INTERVAL_MS = 50;
const FOCUS_RETRY_ATTEMPTS = 30;

export function isEditableElement(element: Element | null): boolean {
  return element instanceof HTMLElement && element.matches("input, textarea, select, [contenteditable='true']");
}

/** Someone moved into another field after the request: a late focus leaves them there. */
export function hasMovedToField(activeAtRequest: Element | null): boolean {
  const active = document.activeElement;
  return active !== activeAtRequest && isEditableElement(active);
}

/** Cancel focus retries when the active document or workspace changes. */
export function cancelPendingNodeFocus(): void {
  latestRequestId += 1;
  if (pendingTimer !== null && typeof window !== "undefined") {
    window.clearTimeout(pendingTimer);
  }
  pendingTimer = null;
}

/** Used by the canvas to ignore a center/focus callback from an older mutation. */
export function isCurrentNodeFocusRequest(requestId: number): boolean {
  return requestId === latestRequestId;
}

/**
 * Request focus after a state mutation. Focus an existing selected node immediately, then retry
 * if React Flow still needs to render it. A newer request invalidates the previous request.
 */
export function requestNodeFocus(nodeId: string, reveal = true, center = false): void {
  if (typeof window === "undefined") return;

  cancelPendingNodeFocus();
  const requestId = latestRequestId;
  const activeAtRequest = document.activeElement;

  window.dispatchEvent(new window.CustomEvent<NodeFocusRequest>("bloommd:focus-node", {
    detail: { nodeId, requestId, reveal, center, activeAtRequest },
  }));

  let attempts = 0;
  const tryFocus = () => {
    pendingTimer = null;
    if (!isCurrentNodeFocusRequest(requestId)) return;
    // Someone moved into another field (search box, dialog input) while we waited: leave it there.
    // Checked before the retry focuses, because the node may have become focusable since then.
    if (attempts > 0 && hasMovedToField(activeAtRequest)) return;
    if (focusNodeElement(nodeId) || attempts >= FOCUS_RETRY_ATTEMPTS) return;
    attempts += 1;
    pendingTimer = window.setTimeout(tryFocus, FOCUS_RETRY_INTERVAL_MS);
  };

  // The existing selected node can be focused immediately. Waiting for a frame loses the next
  // Tab/Enter/arrow key when someone types directly after closing the editor.
  tryFocus();
}

/** Keep visible nodes stationary; reveal keyboard targets only when outside the usable canvas. */
export function isNodeVisibleInViewport(
  node: { x: number; y: number; width: number; height: number },
  viewport: { x: number; y: number; zoom: number },
  canvas: { width: number; height: number },
): boolean {
  const left = node.x * viewport.zoom + viewport.x;
  const top = node.y * viewport.zoom + viewport.y;
  return left >= 16 && top >= 16 &&
    left + node.width * viewport.zoom <= canvas.width - 16 &&
    top + node.height * viewport.zoom <= canvas.height - 16;
}
