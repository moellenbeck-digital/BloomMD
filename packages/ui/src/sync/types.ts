export type SyncStatus = "disconnected" | "connecting" | "reconnecting" | "connected" | "failed";

export type SyncFailureKind =
  | "access-revoked"
  | "file-not-found"
  | "room-capacity"
  | "quota-exceeded"
  | "message-too-large"
  | "document-conflict"
  | "unauthorized"
  | "ticket-refresh-failed"
  | "reconnect-exhausted";

export interface SyncFailure {
  kind: SyncFailureKind;
  code?: number;
  reason?: string;
  attempts?: number;
}

/** Transaction origin for remote updates — excluded from UndoManager tracking */
export const SYNC_ORIGIN = "sync-remote" as const;

export const MSG_SYNC = 0;
export const MSG_AWARENESS = 1;
/** Client announces its device label; must match packages/sync `MSG_DEVICE`. */
export const MSG_DEVICE = 2;
/** Client hands over its queued offline edits; must match packages/sync `MSG_RECONCILE`. */
export const MSG_RECONCILE = 3;
/** Client names the room history its state was built from; the server answers with its own id. Must match packages/sync `MSG_LINEAGE`. */
export const MSG_LINEAGE = 4;
/**
 * Like MSG_RECONCILE, but the local state travels as a difference to `base` (#1099). Only sent when
 * the server named CAPABILITY_RECONCILE_DIFF; must match packages/sync `MSG_RECONCILE_DIFF`.
 */
export const MSG_RECONCILE_DIFF = 5;
/** Capability bit after the history id in the server's MSG_LINEAGE answer; must match packages/sync. */
export const CAPABILITY_RECONCILE_DIFF = 1;

/**
 * Most bytes the change log of a device may hold, summed over its entries (#1099); must match
 * packages/sync `MAX_RECONCILE_LOG_BYTES`. A device over it sends no log at all.
 */
export const MAX_RECONCILE_LOG_BYTES = 256 * 1024;

/**
 * Most entries the change log of a device may hold (#1099); must match packages/sync
 * `MAX_RECONCILE_LOG_ENTRIES`. A device over it sends no log at all (the server would drop the whole log).
 */
export const MAX_RECONCILE_LOG_ENTRIES = 10_000;

/**
 * The log never makes a reconcile frame grow past this size: the default of the server's
 * SYNC_MAX_MESSAGE_BYTES (1 MiB). A frame that fits without the log must not be closed with 1009 with it.
 */
export const RECONCILE_FRAME_BUDGET_BYTES = 1024 * 1024;

export interface AwarenessUserState {
  name: string;
  email?: string;
  color: string;
  selectedNodeId: string | null;
}

export interface AwarenessIdentity {
  name?: string | null;
  email?: string | null;
}

export const AWARENESS_COLORS = [
  "#2563EB", // blue
  "#059669", // emerald
  "#B45309", // amber
  "#DC2626", // red
  "#7C3AED", // violet
  "#DB2777", // pink
  "#0F766E", // teal
  "#C2410C", // orange
  "#0E7490", // cyan
  "#4338CA", // indigo
  "#A21CAF", // fuchsia
  "#4D7C0F", // lime
  "#BE123C", // rose
  "#0369A1", // sky
  "#6D28D9", // purple
  "#475569", // slate
] as const;
