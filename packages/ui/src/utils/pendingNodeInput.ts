/**
 * Text typed after a node was created by Tab/Enter (or a node button) and before its name field has
 * the focus. Without it the first letters are lost, or run as canvas commands (#1262).
 */
export interface PendingNodeInput {
  readonly nodeId: string;
  /** Document the node was created in; a map switch makes the request stale. */
  readonly owner: unknown;
  /** After this moment keys are no longer taken over, even if the field never opened. */
  readonly deadline: number;
  /** `null` = nothing typed yet: the field opens with the default title selected. */
  text: string | null;
  /** Ended by Enter, Tab, Escape or a click before the field had the focus: it must not stay open. */
  finished: boolean;
}

/** The field opens after at most 1500 ms plus a few frames. */
export const PENDING_NODE_INPUT_TIMEOUT_MS = 3000;

let pending: PendingNodeInput | null = null;

export function beginPendingNodeInput(nodeId: string, owner: unknown): void {
  pending = { nodeId, owner, deadline: Date.now() + PENDING_NODE_INPUT_TIMEOUT_MS, text: null, finished: false };
}

export function getPendingNodeInput(): PendingNodeInput | null {
  return pending;
}

export function dropPendingNodeInput(): void {
  pending = null;
}
