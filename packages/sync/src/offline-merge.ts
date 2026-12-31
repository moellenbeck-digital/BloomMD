import * as Y from "yjs";
import type { ServerWebSocket } from "bun";
import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import { planOfflineMerge, serializeToMarkdown, UNKNOWN_DEVICE, OfflineIdentityConflictError, OFFLINE_IDENTITY_CONFLICT_CLOSE_CODE } from "@bloommd/core";
import type { OfflineRoomState, SyncRoom, WebSocketData } from "./types";
import type { SyncTelemetry } from "./observability";
import { readReconcileLog, statesFromLog } from "./reconcile-log";

/** Client announces the label of its device (varString), once per connection. */
export const MSG_DEVICE = 2;
/**
 * Client brings its offline state before the normal sync: device, base, full local state, and
 * optionally (after `local`) the log of its changes since `base` (see reconcile-log.ts).
 */
export const MSG_RECONCILE = 3;
/**
 * Client names the history it built its state from (optional varString); the server always answers
 * with the id of the room's history. No claim, or another id, means the device is treated as before.
 */
export const MSG_LINEAGE = 4;
/**
 * Like MSG_RECONCILE, but the local state travels as a difference to `base` (#1099): device
 * (varString), base (varUint8Array), difference (varUint8Array), state vector of the local state
 * (varUint8Array), optionally the log as in MSG_RECONCILE. A device sends it only when the server
 * named the capability in its MSG_LINEAGE answer; an older server never gets it.
 */
export const MSG_RECONCILE_DIFF = 5;

/**
 * Capabilities the server names after the history id of its MSG_LINEAGE answer (varUint, a bit set).
 * A client that reads only the id never reads them; an answer without them names none.
 */
export const CAPABILITY_RECONCILE_DIFF = 1;
export const SERVER_CAPABILITIES = CAPABILITY_RECONCILE_DIFF;

const MAX_DEVICE_LENGTH = 40;

/** A device label ends up in a node title, so it may not contain the frame characters. */
export function sanitizeDeviceLabel(value: string): string {
  const cleaned = value.replace(/[()\u0000-\u001f]/g, "").replace(/\s+/g, " ").trim().slice(0, MAX_DEVICE_LENGTH).trim();
  return cleaned || UNKNOWN_DEVICE;
}

export function offlineState(room: SyncRoom): OfflineRoomState {
  room.offline ??= { devices: new Map(), authors: new Map(), snapshots: null, now: () => Date.now() };
  return room.offline;
}

export function handleDeviceMessage(room: SyncRoom, ws: ServerWebSocket<WebSocketData>, decoder: decoding.Decoder): void {
  offlineState(room).devices.set(ws, sanitizeDeviceLabel(decoding.readVarString(decoder)));
}

export function handleLineageMessage(room: SyncRoom, ws: ServerWebSocket<WebSocketData>, decoder: decoding.Decoder): void {
  const state = offlineState(room);
  try {
    const claim = decoding.hasContent(decoder) ? decoding.readVarString(decoder) : "";
    if (claim && claim === room.lineageId) (state.sharedHistory ??= new WeakSet()).add(ws);
  } catch {
    // An unreadable claim counts as no claim.
  }
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, MSG_LINEAGE);
  encoding.writeVarString(encoder, room.lineageId);
  // An older client reads only the id above and never reaches the capabilities.
  encoding.writeVarUint(encoder, SERVER_CAPABILITIES);
  ws.sendBinary(encoding.toUint8Array(encoder));
}

/**
 * The local state of a device that sent `base` plus a difference: `base`, then the difference on top
 * of it. The result is the state the device meant only if the difference applies completely (no open
 * dependency) and the state vector is the one the device claims. Otherwise it throws, and the caller falls back to the ordinary sync: nothing is lost.
 * The work is that of the message itself (at most the message limit); the room is not read.
 */
export function stateFromDifference(base: Uint8Array, difference: Uint8Array, claimedVector: Uint8Array): Uint8Array {
  if (base.length === 0) throw new Error("difference without base");
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, base);
    if (doc.store.pendingStructs || doc.store.pendingDs) throw new Error("base is incomplete");
    Y.applyUpdate(doc, difference);
    if (doc.store.pendingStructs || doc.store.pendingDs) throw new Error("difference does not apply to base");
    const claimed = Y.decodeStateVector(claimedVector);
    const actual = Y.decodeStateVector(Y.encodeStateVector(doc));
    if (claimed.size !== actual.size || [...actual].some(([client, clock]) => claimed.get(client) !== clock)) {
      throw new Error("difference does not give the claimed state");
    }
    // No bound on the size of the state: Yjs splits structures when it takes a difference in (order of
    // 10 to 20 bytes per change) and keeps deleted ranges, so the state can be bigger than base plus
    // difference by more than any fixed slack. The message limit bounds the input size; the compute
    // time depends on the structure of the difference and is that of an ordinary sync update of the same size.
    return Y.encodeStateAsUpdate(doc);
  } finally {
    doc.destroy();
  }
}

export function releaseDevice(room: SyncRoom, ws: ServerWebSocket<WebSocketData>): void {
  room.offline?.devices.delete(ws);
}

/**
 * Records who last changed a node's title or content. Called for transactions that a client sent;
 * the result names the device of a conflict copy.
 *
 * Only a real change counts. A client that connects (or reconnects) delivers its Yjs structures
 * again, which replaces a node's entry without changing its text; if that counted, the next
 * connection would take over the credit for everything and a conflict copy would name the wrong
 * device (#261).
 */
export function trackNodeAuthors(room: SyncRoom, yDoc: Y.Doc): void {
  const yNodes = yDoc.getMap<Y.Map<unknown>>("nodes");
  const yContents = yDoc.getMap<Y.Text>("nodeContents");
  const known = new Map<string, string>();
  const textOf = (id: string): string | null => {
    const node = yNodes.get(id);
    if (!node) return null;
    return JSON.stringify([node.get("title") ?? "", yContents.get(id)?.toString() ?? ""]);
  };
  for (const id of yNodes.keys()) known.set(id, textOf(id)!);

  const record = (events: Array<Y.YEvent<any>>, origin: unknown) => {
    const ids = new Set<string>();
    for (const event of events) {
      if (event.path[1] === "children") continue;
      const touched = event.path.length > 0 ? [event.path[0]] : [...((event as { keysChanged?: Set<string> }).keysChanged ?? [])];
      for (const id of touched) if (typeof id === "string") ids.add(id);
    }
    const changed: string[] = [];
    for (const id of ids) {
      const text = textOf(id);
      if (text === null) {
        known.delete(id);
        continue;
      }
      if (known.get(id) === text) continue;
      known.set(id, text);
      changed.push(id);
    }
    if (!origin || typeof origin !== "object" || !("readyState" in origin)) return;
    const state = offlineState(room);
    const device = state.devices.get(origin as ServerWebSocket<WebSocketData>);
    if (!device) return;
    for (const id of changed) state.authors.set(id, { device, at: state.now() });
  };
  yNodes.observeDeep((events, transaction) => record(events, transaction.origin));
  yContents.observeDeep((events, transaction) => record(events, transaction.origin));
}

/**
 * Merges the offline state of one client into the room (rule A): snapshot of both starting versions
 * first, then the CRDT merge with the conflict copies. Repeated delivery changes nothing.
 * A message that cannot be read or merged falls back to the ordinary sync that follows it.
 * `asDifference`: the message is a MSG_RECONCILE_DIFF; the local state is rebuilt from base and
 * difference first, everything after that is the same.
 */
export function handleReconcileMessage(
  room: SyncRoom,
  ws: ServerWebSocket<WebSocketData>,
  decoder: decoding.Decoder,
  telemetry?: SyncTelemetry,
  correlationId?: string,
  asDifference = false,
): void {
  const state = offlineState(room);
  // Even a reconcile that fails below hands over to the ordinary sync that follows it.
  (state.reconciled ??= new WeakSet()).add(ws);
  try {
    const device = sanitizeDeviceLabel(decoding.readVarString(decoder));
    state.devices.set(ws, device);
    const base = decoding.readVarUint8Array(decoder);
    const local = asDifference
      ? stateFromDifference(base, decoding.readVarUint8Array(decoder), decoding.readVarUint8Array(decoder))
      : decoding.readVarUint8Array(decoder);
    const sharedHistory = state.sharedHistory?.has(ws) === true;
    let compareWith = base;
    let ownEdits: Uint8Array | undefined;
    // The log counts only for a device that built its state on this room's history. An unreadable or
    // oversized one is no log: the merge then runs against `base`, as before.
    if (sharedHistory && base.length > 0) {
      try {
        const states = statesFromLog(room.yDoc, base, local, readReconcileLog(decoder));
        compareWith = states.base;
        // Its own value that the device lost to a received one (#1099); without it the merge is as before.
        if (states.ownEdits) ownEdits = states.ownEdits;
        if (states.ownEditsError !== undefined) {
          telemetry?.event({ operation: "offline.log", outcome: "dropped", roomKey: room.key, correlationId, error: states.ownEditsError });
        }
      } catch (error) {
        telemetry?.event({ operation: "offline.log", outcome: "dropped", roomKey: room.key, correlationId, error });
      }
    }
    const at = state.now();
    const plan = planOfflineMerge(room.yDoc, {
      base: compareWith.length > 0 ? compareWith : null,
      deviceBase: base.length > 0 ? base : undefined,
      local,
      device,
      at,
      authors: state.authors,
      sharedHistory,
      ownEdits,
    });
    // Other node ids than the room (#861): the handshake answer that follows would add the whole note
    // a second time, so it stays guarded.
    if (plan.rebased) state.reconciled?.delete(ws);
    if (!plan.changed) return;
    if (base.length > 0 && (state.snapshots || state.history)) {
      if (state.snapshots) {
        const serverMarkdown = serializeToMarkdown(plan.serverDocument);
        const clientMarkdown = serializeToMarkdown(plan.localDocument);
        try {
          state.snapshots.save({
            roomKey: room.key,
            filename: room.filename,
            at,
            device,
            conflictNodeIds: plan.conflicts.map((conflict) => conflict.nodeId),
            serverMarkdown,
            clientMarkdown,
          });
        } catch (error) {
          // The merge must not be lost because the snapshot could not be written; make it visible.
          telemetry?.event({ operation: "offline.snapshot", outcome: "error", roomKey: room.key, correlationId, error });
        }
      }
      if (state.history && plan.conflicts.length > 0) {
        // Both starting versions also go into the note's version history, where the user restores
        // them. They are passed server first. In folder mode both are written in that order, so the
        // device's version is the newer entry. In cloud mode the version storage already holds is
        // left to the save of the merge (rooms.ts, writeHistory): normally that is the server's
        // version, which then becomes the newer entry. Not awaited (the merge is synchronous) and,
        // like the snapshot, never a reason to lose the merge.
        const history = state.history;
        const versions = [plan.serverDocument, plan.localDocument];
        state.historyPending = (state.historyPending ?? Promise.resolve())
          .then(() => history(room.filename, versions, at))
          .catch((error) => {
            telemetry?.event({ operation: "offline.history", outcome: "error", roomKey: room.key, correlationId, error });
          });
      }
    }
    const { conflictCopyIds } = plan.commit(ws);
    telemetry?.event({
      operation: conflictCopyIds.length > 0 ? "offline.merge.conflict" : "offline.merge",
      outcome: "success",
      roomKey: room.key,
      correlationId,
    });
  } catch (error) {
    if (error instanceof OfflineIdentityConflictError) {
      (state.rejected ??= new WeakSet()).add(ws);
      state.reconciled?.delete(ws);
      ws.close(OFFLINE_IDENTITY_CONFLICT_CLOSE_CODE, "document-conflict");
    }
    telemetry?.increment("sync_messages_dropped_total");
    telemetry?.event({ operation: "offline.merge", outcome: "error", roomKey: room.key, correlationId, error });
  }
}
