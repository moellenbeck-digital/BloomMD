/**
 * Reads the Yjs state of a room over a short sync connection (#861), so that a device builds its
 * document from the history of the room instead of building its own one from Markdown.
 *
 * The connection uses the same ticket and the same access checks as the live session. It sends one
 * SyncStep1 of an empty document and applies the SyncStep2 that answers it; nothing else is sent or
 * applied, so it cannot change the room.
 */
import * as Y from "yjs";
import * as syncProtocol from "y-protocols/sync";
import * as encoding from "lib0/encoding";
import * as decoding from "lib0/decoding";
import { MSG_LINEAGE, MSG_SYNC } from "./types";

export const ROOM_STATE_TIMEOUT_MS = 2500;
const CLOSE_TIMEOUT_MS = 1000;

export interface RoomStateRequest {
  /** The room state, or null after an error, a close, a timeout, `cancel()` or for an empty note. */
  doc: Promise<Y.Doc | null>;
  /**
   * The name of the room's history, as the server told it on this connection; null when it did not
   * (an older server). Read it after `doc` resolved.
   */
  lineageId: () => string | null;
  /** Resolves when the connection is gone, so that it no longer counts as a client of the room. */
  closed: Promise<void>;
  /** Gives up: `doc` resolves to null and a later answer is ignored. */
  cancel: () => void;
}

export function requestRoomState(url: string, timeoutMs: number = ROOM_STATE_TIMEOUT_MS): RoomStateRequest {
  let resolveDoc!: (doc: Y.Doc | null) => void;
  let resolveClosed!: () => void;
  const doc = new Promise<Y.Doc | null>((resolve) => { resolveDoc = resolve; });
  const closed = new Promise<void>((resolve) => { resolveClosed = resolve; });

  let ws: WebSocket;
  try {
    ws = new WebSocket(url);
  } catch {
    resolveDoc(null);
    resolveClosed();
    return { doc, closed, lineageId: () => null, cancel: () => {} };
  }
  ws.binaryType = "arraybuffer";

  const received = new Y.Doc();
  let lineageId: string | null = null;
  let settled = false;
  const settle = (result: Y.Doc | null) => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    if (!result) received.destroy();
    resolveDoc(result);
    const fallback = setTimeout(resolveClosed, CLOSE_TIMEOUT_MS);
    ws.onclose = () => {
      clearTimeout(fallback);
      resolveClosed();
    };
    ws.onmessage = null;
    ws.onopen = null;
    ws.close();
  };
  const timer = setTimeout(() => settle(null), timeoutMs);

  ws.onopen = () => {
    // Asks for the name of the room's history (no claim); an older server ignores the message.
    const lineage = encoding.createEncoder();
    encoding.writeVarUint(lineage, MSG_LINEAGE);
    ws.send(encoding.toUint8Array(lineage));
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, MSG_SYNC);
    syncProtocol.writeSyncStep1(encoder, received);
    ws.send(encoding.toUint8Array(encoder));
  };
  ws.onmessage = (event: MessageEvent) => {
    try {
      const decoder = decoding.createDecoder(new Uint8Array(event.data as ArrayBuffer));
      const type = decoding.readVarUint(decoder);
      if (type === MSG_LINEAGE) {
        lineageId = decoding.readVarString(decoder) || null;
        return;
      }
      if (type !== MSG_SYNC) return;
      if (decoding.readVarUint(decoder) !== syncProtocol.messageYjsSyncStep2) return;
      Y.applyUpdate(received, decoding.readVarUint8Array(decoder));
      settle(received.getMap("nodes").size > 0 ? received : null);
    } catch {
      settle(null);
    }
  };
  ws.onclose = () => {
    settle(null);
    // Already closed: nothing else will report it.
    resolveClosed();
  };
  ws.onerror = () => settle(null);

  return { doc, closed, lineageId: () => lineageId, cancel: () => settle(null) };
}

const INPUT_EVENTS = ["keydown", "beforeinput", "compositionstart", "pointerdown", "paste", "drop"] as const;

/**
 * Notices the first input of the user or change of the document. From then on the visible document
 * must not be replaced any more: an open editor or the undo history would be lost.
 */
export function watchForInput(doc: Y.Doc) {
  let touched = false;
  let listener: (() => void) | null = null;
  const mark = () => {
    touched = true;
    listener?.();
  };
  const target = typeof window !== "undefined" && typeof window.addEventListener === "function" ? window : null;
  doc.on("update", mark);
  for (const type of INPUT_EVENTS) target?.addEventListener(type, mark, true);
  return {
    touched: () => touched,
    onInput: (callback: () => void) => { listener = callback; },
    stop: () => {
      listener = null;
      doc.off("update", mark);
      for (const type of INPUT_EVENTS) target?.removeEventListener(type, mark, true);
    },
  };
}

/** True while the focus is in a field whose text may not have reached the document yet. */
export function isTypingFocused(): boolean {
  if (typeof document === "undefined") return false;
  const active = document.activeElement as (HTMLElement & { isContentEditable?: boolean }) | null;
  // A field of a dialog that names a file holds no note text (#1363).
  if (active?.closest?.("[data-no-note-text]")) return false;
  return Boolean(active && (active.isContentEditable || active.tagName === "INPUT" || active.tagName === "TEXTAREA"));
}
