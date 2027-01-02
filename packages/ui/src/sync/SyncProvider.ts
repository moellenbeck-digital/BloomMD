import * as Y from "yjs";
import { Awareness, encodeAwarenessUpdate, applyAwarenessUpdate, removeAwarenessStates } from "y-protocols/awareness";
import * as syncProtocol from "y-protocols/sync";
import * as encoding from "lib0/encoding";
import * as decoding from "lib0/decoding";
import {
  SYNC_ORIGIN,
  MSG_SYNC,
  MSG_AWARENESS,
  MSG_DEVICE,
  MSG_LINEAGE,
  MSG_RECONCILE,
  MSG_RECONCILE_DIFF,
  CAPABILITY_RECONCILE_DIFF,
  AWARENESS_COLORS,
  MAX_RECONCILE_LOG_BYTES,
  MAX_RECONCILE_LOG_ENTRIES,
  RECONCILE_FRAME_BUDGET_BYTES,
  type SyncStatus,
  type SyncFailure,
  type AwarenessIdentity,
  type AwarenessUserState,
} from "./types";
import { QUOTA_EXCEEDED_CLOSE_CODE, OFFLINE_IDENTITY_CONFLICT_CLOSE_CODE, yDocToDocument } from "@bloommd/core/browser";
import { getAwarenessColor } from "./presence";
import { hasPendingChanges, isContainedIn, queueLockName, type OfflineStorage } from "./offline-queue";

/** Local queue for offline edits (#261). Without it the provider behaves as before. */
export interface OfflineQueueOptions {
  /** From the restored record, see `OfflineRecord.savedRevision`. */
  savedRevision?: string;
  /** Record key of this document in the storage. */
  key: string;
  storage: OfflineStorage;
  /** Label of this device, shown in conflict copies. */
  device: string;
  /** Base restored from the storage together with queued edits; null for a document without any. */
  base?: Uint8Array | null;
  /**
   * Change log restored with `base` (#1099). Absent for a record from before the log: the provider
   * cannot know what happened since `base`, so it sends no log until `base` moves.
   */
  log?: Uint8Array[];
  /** The restored log was dropped at its cap. */
  logGone?: boolean;
  /** Delay before a change is written locally. */
  saveDebounceMs?: number;
  /** Called whenever the number of queued (not yet delivered) state changes between none and some. */
  onQueueChange?: (pending: boolean) => void;
}

export interface SyncProviderOptions {
  url: string;
  doc: Y.Doc;
  awarenessIdentity?: AwarenessIdentity;
  refreshUrl?: () => Promise<string>;
  onStatusChange?: (status: SyncStatus) => void;
  /**
   * Called when a change too large for one message goes out, and again once the server answered for
   * it (#1274). While true the change exists on this device only.
   */
  onUnsentLargeChange?: (unsent: boolean) => void;
  onFailure?: (failure: SyncFailure) => void;
  /** The queue was put on hold: it holds input of another tab that this session would replace (#1564). */
  onForeignQueued?: () => void;
  /**
   * Called after a reconnect when the note no longer shows input that had been sent but not answered
   * for (#1592), with the titles of the nodes as the device showed them.
   */
  onEditsDropped?: (titles: string[]) => void;
  /** Called when the server revokes the current workspace/document access. */
  onAccessRevoked?: () => void;
  onAwarenessChange?: (states: Map<number, AwarenessUserState>) => void;
  /** How often a SyncStep1 is sent to resync and prove the connection is alive. */
  resyncIntervalMs?: number;
  /** Silence longer than this closes the socket so the reconnect path can run. */
  connectionTimeoutMs?: number;
  /** Base delay for reconnect backoff. Kept configurable for deterministic tests. */
  reconnectBaseDelayMs?: number;
  /** Maximum automatic attempts before requiring an explicit retry. */
  maxReconnectAttempts?: number;
  offline?: OfflineQueueOptions;
  /** Base without a queue, for a document that was edited before this provider existed. */
  base?: Uint8Array;
  /**
   * The room history this document was built from (#861): the id the server gave when the state was
   * taken from the room, or the one stored with a queued record. Sent on every connect, before
   * anything else. Never taken from the server later, so a state of another history is not claimed.
   */
  lineageId?: string;
  /** Set for a `base` carried over from an earlier session: whether that one was still a guess (#1290). */
  baseIsGuess?: boolean;
  /**
   * How long a reconcile that is over the size budget waits for the server's capability answer
   * (#1099) before it goes out as before (default 5000). Small reconciles never wait.
   */
  capabilityWaitMs?: number;
}

/** A reconcile that waits for the capability answer: what it is built from, not yet its frame. */
interface PendingReconcile {
  base: Uint8Array;
  state: Uint8Array;
  logFrom: number;
}

/** Everything about the nodes except what is typed into them. */
function treeShape(doc: Y.Doc): string {
  return JSON.stringify([...yDocToDocument(doc).nodes.values()].map(({ title: _title, content: _content, ...shape }) => shape));
}

/** Standard WebSocket close code "message too big"; the sync server sends it above SYNC_MAX_MESSAGE_BYTES. */
const MESSAGE_TOO_LARGE_CLOSE_CODE = 1009;
const DEFAULT_RESYNC_INTERVAL_MS = 20_000;
const DEFAULT_CONNECTION_TIMEOUT_MS = 60_000;
const DEFAULT_CAPABILITY_WAIT_MS = 5_000;

/** Bytes a length or count takes as a varuint (7 bits per byte). */
const varUintSize = (value: number): number => (value < 0x80 ? 1 : value < 0x4000 ? 2 : value < 0x200000 ? 3 : value < 0x10000000 ? 4 : 5);

/** See `SyncProvider.unsent`. */
export interface UnsentSession {
  base: Uint8Array;
  baseIsGuess: boolean;
  lineageId?: string;
  log?: Uint8Array[];
  logGone?: true;
}

/** The texts of a node as the device shows them (#1592). */
type ShownNode = { title: string; content: string };

export class SyncProvider {
  private ws: WebSocket | null = null;
  private doc: Y.Doc;
  private url: string;
  private refreshUrl: (() => Promise<string>) | null;
  private onStatusChange: ((status: SyncStatus) => void) | null;
  private onUnsentLargeChange: ((unsent: boolean) => void) | null;
  /**
   * A frame over the size budget went out and the server has not answered for it. The server closes
   * on such a frame (unless its limit is set higher), so `base` must not move over it (#1274).
   */
  private unsentLarge = false;
  /** The SyncStep2 with this number proves it arrived; 0 until a SyncStep1 has gone out behind it. */
  private unsentStep = 0;
  private onFailure: ((failure: SyncFailure) => void) | null;
  private onForeignQueued: (() => void) | null;
  private onEditsDropped: ((titles: string[]) => void) | null;
  /**
   * Nodes with own input that went out and is not answered for (#1592), as the device shows them.
   * `step` is the number of SyncStep1s sent before the input; Infinity once the connection ended.
   */
  private readonly unanswered = new Map<string, { step: number; node: ShownNode | null }>();
  private unansweredHandler: ((events: Y.YEvent<Y.AbstractType<unknown>>[], transaction: Y.Transaction) => void) | null = null;
  /** The server refused this session's queue as `document-conflict` at least once. */
  private conflicted = false;
  private onAccessRevoked: (() => void) | null;
  private onAwarenessChange: ((states: Map<number, AwarenessUserState>) => void) | null;
  private awareness: Awareness;
  private status: SyncStatus = "disconnected";
  private reconnectAttempt = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private shouldReconnect = true;
  private reconnecting = false;
  private updateHandler: ((update: Uint8Array, origin: unknown) => void) | null = null;
  private awarenessUpdateHandler: (
    (changes: { added: number[]; updated: number[]; removed: number[] }, origin: unknown) => void
  ) | null = null;
  private awarenessChangeHandler: (() => void) | null = null;
  /**
   * Disconnecting clears the local awareness state so peers stop showing this user. The state has
   * to be remembered here, otherwise a reconnect would rejoin the room invisibly.
   */
  private localAwarenessState: AwarenessUserState;
  private resyncTimer: ReturnType<typeof setInterval> | null = null;
  private lastMessageAt = 0;
  private readonly resyncIntervalMs: number;
  private readonly connectionTimeoutMs: number;
  private readonly reconnectBaseDelayMs: number;
  private readonly maxReconnectAttempts: number;
  private reconcilingColor = false;
  private offline: OfflineQueueOptions | null;
  private savedRevision: string | undefined;
  private lineageId: string | undefined;
  private readonly capabilityWaitMs: number;
  /**
   * What the server named in its MSG_LINEAGE answer on this connection (a bit set); null until it
   * answered. An older server names nothing (0) or never answers.
   */
  private serverCapabilities: number | null = null;
  /** A MSG_LINEAGE message went out on this connection, so an answer is on its way. */
  private lineageAsked = false;
  /**
   * Set while a reconcile over the size budget waits for the capability answer. Everything this
   * connection sends meanwhile waits behind it, in order: the server must see the reconcile before
   * the handshake answer, which would otherwise merge the offline edits unseen (#861).
   */
  private held: {
    queue: Array<Uint8Array<ArrayBuffer> | PendingReconcile>;
    timer: ReturnType<typeof setTimeout>;
    /** The reconcile waits for the room's history id: it goes only if that is the id the device names. */
    verifiesLineage?: true;
  } | null = null;
  /**
   * Where `base` would have moved to when the connection ended, as a position in `log` (`base` plus
   * `log[0, cutAt)` is the state of that moment). Not kept in the offline queue (the format does
   * not change): after a restart it is unknown. Used only when the room turns out to have another
   * history than the device names (see `releaseHold`).
   */
  private cutAt: number | null = null;
  /**
   * Change log (#1099): every update of the document since `base`, own and received, in order. Kept
   * only with a `lineageId`: the server compares a log with the room's history only then. It goes
   * out with the reconcile, never alone. Over a cap (bytes or entries) it is dropped as a whole (`logGone`) and not
   * rebuilt until `base` moves, because a log with holes would give a wrong starting point.
   */
  private log: Uint8Array[] = [];
  private logBytes = 0;
  private logGone = false;
  private logHandler: ((update: Uint8Array) => void) | null = null;
  /** State both sides last agreed on; stays put while offline. */
  private base: Uint8Array | null;
  /** True while connected and something was exchanged since `base` was taken (no shared history, see `refreshBase`). */
  private baseDirty = false;
  /**
   * What the room is known to hold: `base`, everything the server sent, and the local states the
   * server answered for. Sending an edit does not make it part of this (#861). Only used with a
   * shared history (see `refreshBase`).
   */
  private readonly confirmed = new Y.Doc();
  /** `confirmed` has moved since `base` was taken from it. */
  private baseStale = false;
  /** Local state and log length at the time of each unanswered SyncStep1, by its number. */
  private readonly candidates = new Map<number, { state: Uint8Array; logLength: number }>();
  /** The first `logCovered` log entries are in `confirmed`; they leave the log when `base` moves. */
  private logCovered = 0;
  /** A local edit went out after the last SyncStep1 that covered the document. */
  private unprobed = false;
  /**
   * The provider took `base` from its own start state (no queue, so no stored base) and the server
   * has not answered once. Such a base is a guess about the room, not a state both sides agreed on.
   */
  private baseIsStartState = false;
  /** The server has answered the handshake of the current connection. */
  private acked = false;
  /**
   * Set from socket open until the server has handled this client's handshake answer. Until then a
   * plain update can build on structures the room does not have, and the handshake guard of the
   * server then puts it back (#861). Local edits wait here and go out as offline state instead.
   * `base` is the state the edits are compared with, `edited` says that one still waits.
   * `logFrom` is the length of the log when `base` was taken: the log of such a reconcile starts there.
   * `own` is the device's note without anything from the server: the state at open or at the last
   * reconcile, plus the edits made since (#1199, see `ownTreeEdits`).
   */
  private handshake: { base: Uint8Array; edited: boolean; logFrom: number; own: { state: Uint8Array; updates: Uint8Array[] } | null } | null = null;
  /** SyncStep1 sent and SyncStep2 received on the current connection; answers come in order. */
  private step1Sent = 0;
  private step2Seen = 0;
  /** The SyncStep2 with this number ends the handshake. */
  private settleAt = 1;
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  /** Set while a discard is under way: nothing is written to the queue (#1373). */
  private queueHeld = false;
  /** Set by `destroy`: nothing this session writes after that is a change of its own (#1564). */
  private destroyed = false;
  private pending = false;
  private persistHandler: (() => void) | null = null;
  private pageHideHandler: (() => void) | null = null;

  constructor(opts: SyncProviderOptions) {
    this.doc = opts.doc;
    this.url = opts.url;
    this.refreshUrl = opts.refreshUrl ?? null;
    this.onStatusChange = opts.onStatusChange ?? null;
    this.onUnsentLargeChange = opts.onUnsentLargeChange ?? null;
    this.onFailure = opts.onFailure ?? null;
    this.onForeignQueued = opts.onForeignQueued ?? null;
    this.onEditsDropped = opts.onEditsDropped ?? null;
    this.trackUnanswered();
    this.onAccessRevoked = opts.onAccessRevoked ?? null;
    this.onAwarenessChange = opts.onAwarenessChange ?? null;
    this.resyncIntervalMs = opts.resyncIntervalMs ?? DEFAULT_RESYNC_INTERVAL_MS;
    this.connectionTimeoutMs = opts.connectionTimeoutMs ?? DEFAULT_CONNECTION_TIMEOUT_MS;
    this.reconnectBaseDelayMs = opts.reconnectBaseDelayMs ?? 1000;
    this.maxReconnectAttempts = opts.maxReconnectAttempts ?? 6;
    this.offline = opts.offline ?? null;
    this.savedRevision = opts.offline?.savedRevision;
    // Without a stored base the state the provider starts with is the base. An edit made before
    // the first sync is then queued and announced like any offline edit; the server accepts
    // nothing else from a connection that did not announce one (#261). This holds without a local
    // queue as well (#861): room and device build the note independently, so their Yjs histories
    // differ, and an edit that only travels with the handshake would be put back by the server.
    // A note that is still empty gives no base: Obsidian and the store fill the document after the
    // socket opened, and the server cannot read a root from an empty base.
    this.lineageId = opts.lineageId;
    this.capabilityWaitMs = opts.capabilityWaitMs ?? DEFAULT_CAPABILITY_WAIT_MS;
    this.base = opts.offline?.base ?? opts.base ?? this.startBase();
    // Without a local queue (no IndexedDB) nothing stored the base, so it is a guess until the
    // first server answer. The fallback in `onclose` relies on that.
    this.baseIsStartState = opts.baseIsGuess ?? (!opts.offline && this.base !== null);
    if (this.base) Y.applyUpdate(this.confirmed, this.base);

    if (this.lineageId) {
      const restored = opts.offline?.base ? opts.offline : null;
      if (restored?.log) {
        this.log = [...restored.log];
        this.logBytes = restored.log.reduce((sum, entry) => sum + entry.length, 0);
        this.logGone = restored.logGone === true || this.logBytes > MAX_RECONCILE_LOG_BYTES || this.log.length > MAX_RECONCILE_LOG_ENTRIES;
      } else if (restored) {
        // A record without a log: whatever happened since its base is unknown.
        this.logGone = restored.logGone === true || hasPendingChanges(Y.encodeStateAsUpdate(this.doc), restored.base!);
      }
      if (this.logGone) {
        this.log = [];
        this.logBytes = 0;
      }
      this.logHandler = (update) => this.recordUpdate(update);
      this.doc.on("update", this.logHandler);
    }

    if (this.offline) {
      this.takeTabLock(this.offline.key);
      this.persistHandler = () => this.scheduleSave();
      this.doc.on("update", this.persistHandler);
      // A reload right after an edit must not lose it: write what is pending when the page goes away.
      if (typeof window !== "undefined") {
        this.pageHideHandler = () => void this.saveNow(true);
        window.addEventListener("pagehide", this.pageHideHandler);
      }
      this.pending = this.base ? hasPendingChanges(Y.encodeStateAsUpdate(this.doc), this.base) : false;
      this.notifyQueue();
    }

    // Create awareness tied to Y.Doc
    this.awareness = new Awareness(this.doc);

    // Set initial local state with auto-generated identity
    const clientID = this.doc.clientID;
    const name = opts.awarenessIdentity?.name?.trim()
      || opts.awarenessIdentity?.email?.split("@", 1)[0]?.trim()
      || `User ${(clientID % 1000) + 1}`;
    this.localAwarenessState = {
      name,
      ...(opts.awarenessIdentity?.email?.trim() ? { email: opts.awarenessIdentity.email.trim() } : {}),
      color: getAwarenessColor(opts.awarenessIdentity, clientID),
      selectedNodeId: null,
    };
    this.awareness.setLocalState({ ...this.localAwarenessState });
  }

  /**
   * What the next session on the same document needs, so that edits the server never got are not
   * taken as agreed (#1290). Null when there are none. Call after `disconnect`.
   */
  unsent(): UnsentSession | null {
    if (!this.base || !hasPendingChanges(Y.encodeStateAsUpdate(this.doc), this.base)) return null;
    return {
      base: this.base,
      baseIsGuess: this.baseIsStartState,
      ...(this.lineageId ? { lineageId: this.lineageId, log: [...this.log], ...(this.logGone ? { logGone: true as const } : {}) } : {}),
    };
  }

  /** The server's state has arrived on this connection; "connected" alone only says the socket is open. */
  isSynced(): boolean {
    return this.status === "connected" && this.acked;
  }

  getStatus(): SyncStatus {
    return this.status;
  }

  getClientID(): number {
    return this.doc.clientID;
  }

  /**
   * Installs a freshly minted, short-lived ticket URL before connecting. Native integrations use
   * this to keep credential exchange outside the reusable WebSocket protocol implementation.
   */
  setConnectionUrl(url: string, refreshUrl?: () => Promise<string>): void {
    if (this.ws) throw new Error("SYNC_PROVIDER_ALREADY_CONNECTED");
    if (!url.trim()) throw new Error("SYNC_PROVIDER_URL_REQUIRED");
    this.url = url;
    this.refreshUrl = refreshUrl ?? null;
  }

  /** Presence snapshot. Exposed so reconnect behaviour can be asserted without a live server. */
  getAwarenessStatesForTest(): Map<number, AwarenessUserState> {
    return this.awareness.getStates() as Map<number, AwarenessUserState>;
  }

  setLocalAwarenessField(field: string, value: unknown): void {
    // Mirrored so the field survives a reconnect, which resets the awareness state.
    this.localAwarenessState = { ...this.localAwarenessState, [field]: value };
    this.awareness.setLocalStateField(field, value);
  }

  connect(): void {
    if (this.ws) return;
    this.clearReconnectTimer();
    this.shouldReconnect = true;

    this.setStatus("connecting");
    const ws = new WebSocket(this.url);
    ws.binaryType = "arraybuffer";
    this.ws = ws;

    ws.onopen = () => {
      this.serverCapabilities = null;
      this.lineageAsked = false;
      this.dropHold();
      // The device and the queued offline edits go first. The server handles one connection's
      // messages in order, so the ordinary handshake below cannot merge them silently before the
      // server has compared them with the base (conflict rule A).
      this.announceOfflineState(ws);
      // Without a base (the note is still empty) there is nothing to compare an edit with.
      const opened = this.base ? Y.encodeStateAsUpdate(this.doc) : null;
      this.handshake = opened ? { base: opened, edited: false, logFrom: this.log.length, own: { state: opened, updates: [] } } : null;
      this.step1Sent = 0;
      this.step2Seen = 0;
      this.settleAt = 1;
      this.candidates.clear();
      this.unprobed = false;

      // Send SyncStep1 for Y.Doc sync
      this.sendSyncStep1(ws);

      // Forward local Y.Doc updates to server
      this.updateHandler = (update: Uint8Array, origin: unknown) => {
        if (origin === SYNC_ORIGIN) return;
        if (this.ws?.readyState !== WebSocket.OPEN) return;
        if (this.handshake) {
          this.handshake.edited = true;
          this.handshake.own?.updates.push(update);
          return;
        }
        const enc = encoding.createEncoder();
        encoding.writeVarUint(enc, MSG_SYNC);
        syncProtocol.writeUpdate(enc, update);
        this.transmit(this.ws, encoding.toUint8Array(enc));
        if (this.acked) this.baseDirty = true;
        this.unprobed = true;
        // Without a shared history nothing else asks for an answer behind this change.
        if (this.unsentLarge && !this.unsentStep) this.sendSyncStep1(this.ws);
        this.probeEdits(this.ws);
      };
      this.doc.on("update", this.updateHandler);

      // Forward local awareness changes to server (skip remote-origin to prevent echo)
      this.awarenessUpdateHandler = (
        { added, updated, removed },
        origin: unknown,
      ) => {
        if (origin === "remote") return;
        const changedClients = added.concat(updated).concat(removed);
        if (this.ws?.readyState !== WebSocket.OPEN || changedClients.length === 0) return;
        const enc = encoding.createEncoder();
        encoding.writeVarUint(enc, MSG_AWARENESS);
        encoding.writeVarUint8Array(enc, encodeAwarenessUpdate(this.awareness, changedClients));
        this.transmit(this.ws, encoding.toUint8Array(enc));
        // Also notify UI
        this.notifyAwarenessChange();
      };
      this.awareness.on("update", this.awarenessUpdateHandler);

      // Listen for awareness changes from remote to update UI. Tracked so a reconnect does not
      // stack another listener on top of the previous one.
      this.awarenessChangeHandler = () => this.notifyAwarenessChange();
      this.awareness.on("change", this.awarenessChangeHandler);

      // A reconnect starts from a cleared awareness state, so this user has to re-announce itself.
      if (this.awareness.getLocalState() === null) {
        this.awareness.setLocalState({ ...this.localAwarenessState });
      }

      // Send initial awareness state
      const awarenessEnc = encoding.createEncoder();
      encoding.writeVarUint(awarenessEnc, MSG_AWARENESS);
      encoding.writeVarUint8Array(
        awarenessEnc,
        encodeAwarenessUpdate(this.awareness, [this.doc.clientID]),
      );
      this.transmit(ws, encoding.toUint8Array(awarenessEnc));

      this.setStatus("connected");
      this.lastMessageAt = Date.now();
      this.startResyncTimer();
    };

    ws.onmessage = (event: MessageEvent) => {
      this.lastMessageAt = Date.now();
      const message =
        event.data instanceof ArrayBuffer
          ? new Uint8Array(event.data)
          : event.data instanceof Uint8Array
            ? event.data
            : null;
      if (!message) return;

      // An actual server frame proves that the connection made it past the WebSocket handshake.
      // Only then is it safe to reset the retry budget. Resetting on `onopen` alone lets a server
      // that immediately rejects every fresh ticket create an endless reconnect loop.
      this.reconnectAttempt = 0;

      const decoder = decoding.createDecoder(message);
      const messageType = decoding.readVarUint(decoder);

      if (messageType === MSG_SYNC) {
        // Before this message changes the document or is answered: it may put a waiting edit back.
        this.sendWaitingEdits();
        const syncType = decoding.peekVarUint(decoder);
        if (syncType !== syncProtocol.messageYjsSyncStep1) this.applyServerData(message);
        // The server handles one connection's messages in order. The SyncStep2 for a probe
        // therefore says that it handled everything this connection sent before that probe: the
        // state taken then counts as agreed. Anything later stays queued until its own answer.
        // The handshake ends with the probe behind our own SyncStep2.
        let handshakeEnded = false;
        if (syncType === syncProtocol.messageYjsSyncStep2) {
          this.step2Seen += 1;
          for (const [id, entry] of this.unanswered) if (entry.step < this.step2Seen) this.unanswered.delete(id);
          if (this.unsentStep && this.step2Seen >= this.unsentStep) {
            this.setUnsentLarge(false);
            this.baseDirty = true;
            this.baseStale = true;
            this.scheduleSave();
          }
          if (!this.acked && this.step2Seen >= this.settleAt) {
            this.acked = true;
            handshakeEnded = true;
            this.handshake = null;
            this.baseIsStartState = false;
            // Even a handshake that changes nothing establishes the base, which a reload may need.
            this.baseDirty = true;
            this.scheduleSave();
          }
          if (this.acked) this.confirm(this.step2Seen);
        }
        if (this.acked) this.baseDirty = true;
        const enc = encoding.createEncoder();
        encoding.writeVarUint(enc, MSG_SYNC);
        syncProtocol.readSyncMessage(decoder, enc, this.doc, SYNC_ORIGIN);
        // The server puts back what it refused before it answers the probe behind our own state.
        if (handshakeEnded) this.reportDroppedEdits();
        if (encoding.length(enc) > 1) {
          this.transmit(ws, encoding.toUint8Array(enc));
        }
        this.probeEdits(ws);
        if (this.handshake) {
          // A probe behind our answer to the server's SyncStep1.
          if (syncType === syncProtocol.messageYjsSyncStep1) {
            this.sendSyncStep1(ws);
            this.settleAt = this.step1Sent;
          }
          this.handshake.base = Y.encodeStateAsUpdate(this.doc);
          this.handshake.logFrom = this.log.length;
        }
      } else if (messageType === MSG_LINEAGE) {
        this.readLineageAnswer(ws, decoder);
      } else if (messageType === MSG_AWARENESS) {
        const update = decoding.readVarUint8Array(decoder);
        try {
          applyAwarenessUpdate(this.awareness, update, "remote");
        } catch (error) {
          // A malformed presence frame must not kill the message handler for the whole session.
          console.warn("[bloommd] Ignored malformed awareness update:", {
            error: error instanceof Error ? error.name : "unknown",
          });
          return;
        }
        this.reconcileLocalColor();
        this.notifyAwarenessChange();
      }
    };

    ws.onclose = (event) => {
      // Ignore a late event from a socket that has already been replaced or explicitly cleaned up.
      if (this.ws !== ws) return;
      const accessRevoked = event.code === 4003;
      // The server found no common lineage between the base and the room. When the base was only
      // the provider's start state and the server never answered, that is no changed file: room
      // and device built the note on their own (other node ids) and an edit came before the first
      // sync. Connecting again without an announced base is the way it worked before (#861).
      const fallbackToPlainSync = event.code === OFFLINE_IDENTITY_CONFLICT_CLOSE_CODE
        && this.baseIsStartState;
      const terminalFailure = fallbackToPlainSync ? null : this.terminalCloseFailure(event.code, event.reason);
      console.warn("[bloommd] Sync WebSocket closed:", {
        code: event.code,
        reason: this.closeReasonCategory(event.code, event.reason),
        reconnectAttempt: this.reconnectAttempt,
      });
      // Before `cleanup`, which writes the queue: from the refusal on, another tab's input stays (#1564).
      if (terminalFailure?.kind === "document-conflict") this.conflicted = true;
      this.cleanup();
      if (fallbackToPlainSync) {
        // Fixed category, no content and no node ids: the edit is not kept in this case (#861).
        if (this.base && hasPendingChanges(Y.encodeStateAsUpdate(this.doc), this.base)) {
          console.warn("[bloommd] Sync fallback dropped an edit made before the first sync:", {
            category: "first-sync-edit-dropped",
          });
        }
        this.base = null;
        this.lineageId = undefined;
        if (this.logHandler) this.doc.off("update", this.logHandler);
        this.logHandler = null;
        this.resetLog();
        this.baseIsStartState = false;
        this.baseDirty = false;
        this.baseStale = false;
      }
      this.setStatus("disconnected");
      if (accessRevoked) {
        this.onAccessRevoked?.();
        this.fail({
          kind: "access-revoked",
          code: event.code,
          reason: this.closeReasonCategory(event.code, event.reason),
        });
        return;
      }
      if (terminalFailure) {
        this.fail(terminalFailure);
        return;
      }
      this.setStatus("reconnecting");
      this.scheduleReconnect();
    };

    ws.onerror = () => {
      // onclose fires after onerror
    };
  }

  /** Writes now what still waits for the timer, so that a load right after this reads it (#1363). */
  flushQueue(): void {
    if (this.saveTimer) void this.saveNow();
  }

  /**
   * The state to compare later edits with, when the room is left: what counts as agreed with the
   * server. Edits that were not delivered are not part of it (#1248).
   */
  agreedBase(): Uint8Array | null {
    this.refreshBase();
    return this.base;
  }

  disconnect(): void {
    this.shouldReconnect = false;
    this.clearReconnectTimer();
    this.cleanup();
    this.setStatus("disconnected");
  }

  /**
   * Explicitly disconnect and wait until the browser has notified the server about the closed
   * socket. Rename/delete mutations use this handoff so the server can flush the old room first.
   */
  async disconnectAndWait(): Promise<void> {
    const ws = this.ws;
    if (!ws || ws.readyState === WebSocket.CLOSED) {
      this.disconnect();
      return;
    }

    await new Promise<void>((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        resolve();
      };
      ws.addEventListener("close", finish, { once: true });
      setTimeout(finish, 1000);
      this.disconnect();
    });
  }

  /** Destroys the session and drops its queued edits: the user chose another version over them (#1251). */
  async discardAndDestroy(onlyOwn = false): Promise<void> {
    const offline = this.offline;
    // A record that holds anything this session does not know (a second tab wrote it) is left alone.
    const own = onlyOwn ? Y.encodeStateAsUpdate(this.doc) : null;
    // Cleared first, so that leaving does not queue the discarded state again.
    this.offline = null;
    this.stopPersisting();
    this.destroy();
    if (!offline) return;
    if (!own) return offline.storage.clear(offline.key);
    const record = await offline.storage.load(offline.key);
    // Only the record just judged, and only while it is unchanged: another tab may close after the
    // read, and `clear` would drop its input unread (#1564).
    if (record && isContainedIn(record.state, own)) await offline.storage.clearIfUnchanged(offline.key, record);
  }

  /** The queue this session writes; null when it has none. */
  get queue(): { storage: OfflineStorage; key: string } | null {
    return this.offline ? { storage: this.offline.storage, key: this.offline.key } : null;
  }

  /** True when `state` holds nothing this session does not have, so that writing over it loses nothing. */
  covers(state: Uint8Array): boolean {
    return isContainedIn(state, Y.encodeStateAsUpdate(this.doc));
  }

  /**
   * Destroys the session without writing or deleting its queue: the caller dealt with the record
   * itself (#1378). Synchronous, so that nothing can be typed between a check and this.
   */
  retire(): void {
    this.offline = null;
    this.stopPersisting();
    this.destroy();
  }

  private releaseTabLock: (() => void) | null = null;
  private tabLockWanted = false;

  /** Tells other tabs that this one has the queue open (#1378); without Web Locks nobody is told. */
  private takeTabLock(key: string): void {
    const locks = globalThis.navigator?.locks;
    if (!locks) return;
    this.tabLockWanted = true;
    void locks
      .request(queueLockName(key), { mode: "shared" }, () =>
        this.tabLockWanted ? new Promise<void>((resolve) => (this.releaseTabLock = resolve)) : undefined,
      )
      .catch(() => undefined);
  }

  /** The queue was dealt with (#1564): leaving or discarding the session neither writes nor removes it. */
  forgetQueue(): void {
    this.offline = null;
    this.stopPersisting();
  }

  /** `false` if the queue was on hold already: then whoever held it first releases it. */
  holdQueue(): boolean {
    const first = !this.queueHeld;
    this.queueHeld = true;
    return first;
  }

  /** The discard did not happen: what is on screen is queued again. */
  releaseQueue(): void {
    this.queueHeld = false;
    void this.saveNow();
  }

  /**
   * Leaves the queue as the note was at `kept`: the user discarded what came after (#1373). Older
   * queued edits stay. A record that holds anything this session does not know (a second tab wrote
   * it) is left alone.
   */
  async discardQueuedAfter(kept: Uint8Array): Promise<void> {
    const offline = this.offline;
    if (!offline) return;
    const own = Y.encodeStateAsUpdate(this.doc);
    this.offline = null;
    this.stopPersisting();
    const record = await offline.storage.load(offline.key);
    if (!record?.base || !isContainedIn(record.state, own)) return;
    // What the server agreed to stays in: a state without it would read as a deletion.
    const doc = new Y.Doc();
    Y.applyUpdate(doc, record.base);
    Y.applyUpdate(doc, kept);
    // The change log names the discarded edits; without one the provider marks it as unknown.
    const { log: _log, logGone: _logGone, ...rest } = record;
    await offline.storage.save(offline.key, { ...rest, state: Y.encodeStateAsUpdate(doc), savedAt: Date.now() });
    doc.destroy();
  }

  destroy(): void {
    this.destroyed = true;
    this.disconnect();
    if (this.logHandler) this.doc.off("update", this.logHandler);
    this.logHandler = null;
    if (this.unansweredHandler) this.doc.getMap("nodes").unobserveDeep(this.unansweredHandler);
    this.unansweredHandler = null;
    this.unanswered.clear();
    if (this.offline) {
      void this.saveNow();
      this.stopPersisting();
    }
    this.tabLockWanted = false;
    this.releaseTabLock?.();
    this.releaseTabLock = null;
    this.awareness.destroy();
    this.confirmed.destroy();
    this.onStatusChange = null;
    this.onUnsentLargeChange = null;
    this.onFailure = null;
    this.onAwarenessChange = null;
  }

  /** Removes the listeners and the timer that write the local queue. */
  private stopPersisting(): void {
    if (this.persistHandler) this.doc.off("update", this.persistHandler);
    if (this.pageHideHandler && typeof window !== "undefined") window.removeEventListener("pagehide", this.pageHideHandler);
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.persistHandler = this.pageHideHandler = this.saveTimer = null;
  }

  /** Explicitly retry a connection that stopped after a terminal or exhausted failure. */
  retry(): void {
    if (this.ws || this.status !== "failed") return;
    this.clearReconnectTimer();
    // Count the explicit attempt so a repeatedly rejected refreshed ticket cannot loop forever.
    this.reconnectAttempt = 1;
    this.shouldReconnect = true;
    this.setStatus("reconnecting");
    void this.reconnect();
  }

  private cleanup(): void {
    this.stopResyncTimer();
    this.sendWaitingEdits();
    this.dropHold();
    this.handshake = null;
    // `base` does not move here: what was sent but not answered for may never have arrived (#861).
    if (this.ws) {
      const wasAcked = this.acked;
      this.refreshBase();
      if (wasAcked) this.cutAt = this.sharesHistory() ? this.log.length : null;
      for (const entry of this.unanswered.values()) entry.step = Infinity;
      this.acked = false;
      this.candidates.clear();
      // Numbers count per connection; a change still unsent waits for the next one.
      this.unsentStep = 0;
      if (this.offline) void this.saveNow();
    }
    if (this.updateHandler) {
      this.doc.off("update", this.updateHandler);
      this.updateHandler = null;
    }
    if (this.awarenessUpdateHandler) {
      this.awareness.off("update", this.awarenessUpdateHandler);
      this.awarenessUpdateHandler = null;
    }
    if (this.awarenessChangeHandler) {
      this.awareness.off("change", this.awarenessChangeHandler);
      this.awarenessChangeHandler = null;
    }
    // Signal disconnect to peers. The identity is kept in localAwarenessState so a reconnect can
    // restore it instead of rejoining invisibly.
    const current = this.awareness.getLocalState() as AwarenessUserState | null;
    if (current) this.localAwarenessState = { ...current };
    removeAwarenessStates(this.awareness, [this.doc.clientID], "local");

    if (this.ws) {
      this.ws.onopen = null;
      this.ws.onmessage = null;
      this.ws.onclose = null;
      this.ws.onerror = null;
      if (
        this.ws.readyState === WebSocket.OPEN ||
        this.ws.readyState === WebSocket.CONNECTING
      ) {
        this.ws.close();
      }
      this.ws = null;
    }
  }

  /**
   * A dropped connection does not always fire `onclose` — a sleeping laptop or a NAT timeout can
   * leave a socket that looks open but is dead. A periodic SyncStep1 doubles as a liveness probe:
   * the server always answers it, so continued silence means the connection is gone.
   */
  private startResyncTimer(): void {
    this.stopResyncTimer();
    this.resyncTimer = setInterval(() => {
      if (this.ws?.readyState !== WebSocket.OPEN) return;
      if (Date.now() - this.lastMessageAt > this.connectionTimeoutMs) {
        // Closing triggers onclose, which cleans up and schedules the reconnect.
        this.ws.close();
        return;
      }
      this.sendSyncStep1(this.ws);
    }, this.resyncIntervalMs);
  }

  private stopResyncTimer(): void {
    if (this.resyncTimer) {
      clearInterval(this.resyncTimer);
      this.resyncTimer = null;
    }
  }

  private announceOfflineState(ws: WebSocket): void {
    this.refreshBase();
    if (this.lineageId) {
      const claim = encoding.createEncoder();
      encoding.writeVarUint(claim, MSG_LINEAGE);
      encoding.writeVarString(claim, this.lineageId);
      this.transmit(ws, encoding.toUint8Array(claim));
      this.lineageAsked = true;
    }
    if (this.offline) {
      const device = encoding.createEncoder();
      encoding.writeVarUint(device, MSG_DEVICE);
      encoding.writeVarString(device, this.offline.device);
      this.transmit(ws, encoding.toUint8Array(device));
    }

    const state = Y.encodeStateAsUpdate(this.doc);
    if (!this.base || !hasPendingChanges(state, this.base)) return;
    if (this.sharesHistory() && this.cutAt !== null && !this.held) {
      // `base` lags behind the end of the last connection: an edit may be unanswered. That is only
      // worth a reconcile in the history the device names; in another one `main` would have moved
      // `base` and sent no reconcile for it (#861). So the reconcile waits for the room's history id.
      const timer = setTimeout(() => {
        if (this.ws === ws) this.releaseHold(ws, 0);
      }, this.capabilityWaitMs);
      this.held = { queue: [{ base: this.base, state, logFrom: 0 }], timer, verifiesLineage: true };
      return;
    }
    this.sendReconcile(ws, this.base, state, 0);
  }

  /**
   * `logFrom`: the log entries from this index on are the updates since `base`.
   * A frame within the size budget goes out at once, as before. A bigger one needs the server's
   * capability answer (#1099): with the capability the local state goes as a difference to `base`
   * (MSG_RECONCILE_DIFF); without it (older server, no answer) the frame is the one sent before,
   * which the server closes with 1009 above its limit.
   */
  private sendReconcile(ws: WebSocket, base: Uint8Array, state: Uint8Array, logFrom: number): void {
    if (this.held) {
      this.held.queue.push({ base, state, logFrom });
      return;
    }
    const whole = this.reconcileFrame(MSG_RECONCILE, base, state, logFrom);
    if (whole.length <= RECONCILE_FRAME_BUDGET_BYTES) {
      ws.send(whole);
      return;
    }
    if (this.serverCapabilities === null) {
      // Nothing is sent yet, so the change is not confirmed. What goes out later may be small.
      this.noteFrameSize(whole.length);
      this.holdForCapabilities(ws, { base, state, logFrom });
      return;
    }
    const difference = this.serverCapabilities & CAPABILITY_RECONCILE_DIFF ? this.differenceFrame(base, state, logFrom) : null;
    const frame = difference ?? whole;
    // Only what is sent counts: a small difference of a large note reaches the server (#1274).
    this.noteFrameSize(frame.length);
    ws.send(frame);
  }

  private reconcileFrame(type: number, base: Uint8Array, state: Uint8Array, logFrom: number, vector?: Uint8Array): Uint8Array<ArrayBuffer> {
    const reconcile = encoding.createEncoder();
    encoding.writeVarUint(reconcile, type);
    // An empty label becomes the server's "unknown device".
    encoding.writeVarString(reconcile, this.offline?.device ?? "");
    encoding.writeVarUint8Array(reconcile, base);
    encoding.writeVarUint8Array(reconcile, state);
    // The state vector of the local state, so the server can check that the difference gave that state.
    if (vector) encoding.writeVarUint8Array(reconcile, vector);
    // An old server never reads past `local`; a frame without the appendix is the old frame.
    const log = this.logToSend(logFrom, encoding.length(reconcile));
    if (log.length > 0) {
      encoding.writeVarUint(reconcile, log.length);
      for (const entry of log) encoding.writeVarUint8Array(reconcile, entry);
    }
    return encoding.toUint8Array(reconcile);
  }

  /**
   * The difference frame: `base` whole, the local state as what `base` does not have. Null when the
   * local state does not contain `base` (it then is no difference) or the update cannot be read;
   * the caller sends the whole frame.
   */
  private differenceFrame(base: Uint8Array, state: Uint8Array, logFrom: number): Uint8Array<ArrayBuffer> | null {
    try {
      const baseVector = Y.encodeStateVectorFromUpdate(base);
      const vector = Y.encodeStateVectorFromUpdate(state);
      const local = Y.decodeStateVector(vector);
      for (const [client, clock] of Y.decodeStateVector(baseVector)) {
        if ((local.get(client) ?? 0) < clock) return null;
      }
      return this.reconcileFrame(MSG_RECONCILE_DIFF, base, Y.diffUpdate(state, baseVector), logFrom, vector);
    } catch {
      return null;
    }
  }

  /** Asks the server for its capabilities if that has not happened yet, then waits for the answer. */
  private holdForCapabilities(ws: WebSocket, reconcile: PendingReconcile): void {
    if (!this.lineageAsked) {
      // An empty claim names no history; the server answers it all the same.
      const ask = encoding.createEncoder();
      encoding.writeVarUint(ask, MSG_LINEAGE);
      encoding.writeVarString(ask, "");
      ws.send(encoding.toUint8Array(ask));
      this.lineageAsked = true;
    }
    // An older server never answers, or answers without capabilities: the wait ends and the frame goes as before.
    const timer = setTimeout(() => {
      if (this.ws === ws) this.releaseHold(ws, 0);
    }, this.capabilityWaitMs);
    this.held = { queue: [reconcile], timer };
  }

  /** The server's MSG_LINEAGE answer: the history id (not used here) and, after it, the capabilities. */
  private readLineageAnswer(ws: WebSocket, decoder: decoding.Decoder): void {
    let capabilities = 0;
    let lineage: string | undefined;
    try {
      lineage = decoding.readVarString(decoder);
      if (decoding.hasContent(decoder)) capabilities = decoding.readVarUint(decoder);
    } catch {
      // An unreadable answer names no capability.
    }
    this.releaseHold(ws, capabilities, lineage);
  }

  /** Records the capabilities and sends what waited, in the order it was produced. */
  private releaseHold(ws: WebSocket, capabilities: number, lineage?: string): void {
    this.serverCapabilities = capabilities;
    const held = this.held;
    if (!held) return;
    clearTimeout(held.timer);
    this.held = null;
    // Another history (or no answer): the unanswered edits are not resent, the way `main` works.
    const sameHistory = !held.verifiesLineage || (lineage !== undefined && lineage === this.lineageId);
    if (!sameHistory) this.moveBaseToConnectionEnd();
    for (const item of held.queue) {
      if (ws.readyState !== WebSocket.OPEN) return;
      if (item instanceof Uint8Array) {
        ws.send(item);
      } else if (sameHistory) {
        this.sendReconcile(ws, item.base, item.state, item.logFrom);
      } else {
        const state = Y.encodeStateAsUpdate(this.doc);
        if (this.base && hasPendingChanges(state, this.base)) this.sendReconcile(ws, this.base, state, 0);
      }
    }
    // A large frame may have gone out behind the queued probes: ask for an answer behind it.
    if (this.unsentLarge && !this.unsentStep && ws.readyState === WebSocket.OPEN) this.sendSyncStep1(ws);
  }

  /**
   * The room has another history than the device names: from here the device works as without a
   * history id, like `main`. `base` goes to where the last connection ended, edits made since stay
   * the device's own changes.
   */
  private moveBaseToConnectionEnd(): void {
    const cut = this.cutAt;
    if (cut !== null && this.base) {
      const doc = new Y.Doc();
      try {
        Y.applyUpdate(doc, this.base);
        for (const entry of this.log.slice(0, cut)) Y.applyUpdate(doc, entry);
        this.base = Y.encodeStateAsUpdate(doc);
      } finally {
        doc.destroy();
      }
    }
    this.lineageId = undefined;
    this.resetLog();
    this.baseDirty = false;
    this.baseStale = false;
  }

  private dropHold(): void {
    if (this.held) clearTimeout(this.held.timer);
    this.held = null;
  }

  /** Sends a frame, or puts it behind a reconcile that waits for the capability answer. */
  private transmit(ws: WebSocket, frame: Uint8Array<ArrayBuffer>): void {
    this.noteFrameSize(frame.length);
    if (this.held) this.held.queue.push(frame);
    else ws.send(frame);
  }

  private noteFrameSize(bytes: number): void {
    if (bytes <= RECONCILE_FRAME_BUDGET_BYTES) return;
    this.unsentStep = 0;
    this.setUnsentLarge(true);
  }

  private setUnsentLarge(unsent: boolean): void {
    if (!unsent) this.unsentStep = 0;
    if (this.unsentLarge === unsent) return;
    this.unsentLarge = unsent;
    this.onUnsentLargeChange?.(unsent);
  }

  /**
   * The log to append: only for a device that names the room's history, only whole and within the
   * caps (bytes and entries), and only when the frame stays within the size budget. Otherwise nothing: the server then
   * compares with `base` alone, as before the log.
   */
  private logToSend(from: number, frameBytes: number): Uint8Array[] {
    if (!this.lineageId || this.logGone) return [];
    const log = this.log.slice(from);
    const bytes = log.reduce((sum, entry) => sum + entry.length, 0);
    if (log.length > MAX_RECONCILE_LOG_ENTRIES || bytes > MAX_RECONCILE_LOG_BYTES) return [];
    // `frameBytes` is the frame so far, prefixes included; the appendix adds the count and, per entry, its length prefix.
    const appendix = varUintSize(log.length) + log.reduce((sum, entry) => sum + varUintSize(entry.length) + entry.length, 0);
    if (frameBytes + appendix > RECONCILE_FRAME_BUDGET_BYTES) return [];
    return log;
  }

  private recordUpdate(update: Uint8Array): void {
    // Without a history id (the plain-sync fallback) the log is neither sent nor saved: do not collect it.
    if (!this.lineageId) return;
    // Without a base there is nothing to be "since" (the note is still empty).
    if (!this.base || this.logGone) return;
    if (this.logBytes + update.length > MAX_RECONCILE_LOG_BYTES || this.log.length >= MAX_RECONCILE_LOG_ENTRIES) {
      this.log = [];
      this.logBytes = 0;
      this.logGone = true;
      return;
    }
    this.log.push(update);
    this.logBytes += update.length;
  }

  /**
   * Remembers which nodes the user changed while the server had not answered yet. A connection can
   * look open and deliver nothing, and the reconnect may then not send this input again (#1592).
   */
  private trackUnanswered(): void {
    this.unansweredHandler = (events, transaction) => {
      if (transaction.origin === SYNC_ORIGIN) return;
      const sentNow = this.acked && this.ws?.readyState === WebSocket.OPEN;
      for (const event of events) {
        const ids = event.path.length > 0 ? [String(event.path[0])] : [...(event as Y.YMapEvent<unknown>).keysChanged];
        for (const id of ids) {
          const entry = this.unanswered.get(id);
          if (sentNow) this.unanswered.set(id, { step: this.step1Sent, node: this.shownNode(id) });
          else if (entry) entry.node = this.shownNode(id);
        }
      }
    };
    this.doc.getMap("nodes").observeDeep(this.unansweredHandler);
  }

  private shownNode(id: string): ShownNode | null {
    const node = this.doc.getMap<Y.Map<unknown>>("nodes").get(id);
    return node ? { title: String(node.get("title") ?? ""), content: String(node.get("content") ?? "") } : null;
  }

  /**
   * After a reconnect: names the input from the last connection that the note no longer shows. With
   * a shared history the reconcile carried it (and keeps both texts on a conflict), so nothing is
   * reported then. Not kept in the offline queue: after an app restart there is no message.
   */
  private reportDroppedEdits(): void {
    const titles: string[] = [];
    for (const [id, entry] of this.unanswered) {
      if (entry.step !== Infinity) continue;
      this.unanswered.delete(id);
      if (this.sharesHistory()) continue;
      const now = this.shownNode(id);
      if (now?.title === entry.node?.title && now?.content === entry.node?.content) continue;
      titles.push((entry.node ?? now)!.title);
    }
    if (titles.length > 0) this.onEditsDropped?.(titles);
  }

  /** `base` moved: what happened since it is nothing yet. */
  private resetLog(): void {
    this.cutAt = null;
    this.log = [];
    this.logBytes = 0;
    this.logGone = false;
    // Positions of the old log mean nothing in the new one.
    this.logCovered = 0;
    this.candidates.clear();
  }

  /** Sends edits made during the handshake as offline state, so that the server merges them. */
  private sendWaitingEdits(): void {
    const { ws, handshake } = this;
    if (!handshake?.edited || ws?.readyState !== WebSocket.OPEN) return;
    handshake.edited = false;
    const state = Y.encodeStateAsUpdate(this.doc);
    const own = this.ownTreeEdits(handshake.own);
    // The log holds what came from the server since `base`; it does not belong to the own tree.
    if (own && this.hasSecondTree()) this.sendReconcile(ws, own.base, own.state, this.log.length);
    else this.sendReconcile(ws, handshake.base, state, handshake.logFrom);
    handshake.own = own && { state: own.state, updates: [] };
    handshake.base = state;
    handshake.logFrom = this.log.length;
    // The server does not send this connection what it wrote while merging.
    this.sendSyncStep1(ws);
  }

  /**
   * The edits of `own` applied to the device's own note: what it was before and after them. Null
   * once an edit builds on something the server sent, which the own note does not hold, or changes
   * more than titles and contents: a node added here would collide with the copy the server writes
   * under the room's ids.
   */
  private ownTreeEdits(own: { state: Uint8Array; updates: Uint8Array[] } | null): { base: Uint8Array; state: Uint8Array } | null {
    if (!own) return null;
    const doc = new Y.Doc();
    try {
      Y.applyUpdate(doc, own.state);
      const before = treeShape(doc);
      for (const update of own.updates) Y.applyUpdate(doc, update);
      if (doc.store.pendingStructs || doc.store.pendingDs || treeShape(doc) !== before) return null;
      return { base: own.state, state: Y.encodeStateAsUpdate(doc) };
    } finally {
      doc.destroy();
    }
  }

  /**
   * Two root entries: room and device built the note with other node ids (a late seed, #996). The
   * server drops the device's tree, and an edit inside it with it (#1199). A reconcile from the own
   * note alone lets the server carry the edit over to the room's ids.
   */
  private hasSecondTree(): boolean {
    let roots = 0;
    for (const node of this.doc.getMap<Y.Map<unknown>>("nodes").values()) if (node.get("parentId") === null) roots += 1;
    return roots > 1;
  }

  private sendSyncStep1(ws: WebSocket): void {
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, MSG_SYNC);
    syncProtocol.writeSyncStep1(encoder, this.doc);
    this.transmit(ws, encoding.toUint8Array(encoder));
    this.step1Sent += 1;
    if (this.unsentLarge && !this.unsentStep) this.unsentStep = this.step1Sent;
    // While an edit still waits for the end of the handshake, the document holds more than was sent.
    if (this.handshake?.edited) return;
    if (!this.sharesHistory()) return;
    this.candidates.set(this.step1Sent, { state: Y.encodeStateAsUpdate(this.doc), logLength: this.log.length });
    this.unprobed = false;
  }

  /** Asks for an answer behind the latest edit. One probe at a time: the answer starts the next. */
  private probeEdits(ws: WebSocket): void {
    if (this.acked && this.unprobed && this.sharesHistory() && this.step2Seen >= this.step1Sent && ws.readyState === WebSocket.OPEN) {
      this.sendSyncStep1(ws);
    }
  }

  private applyServerData(message: Uint8Array): void {
    const decoder = decoding.createDecoder(message);
    decoding.readVarUint(decoder);
    syncProtocol.readSyncMessage(decoder, encoding.createEncoder(), this.confirmed, SYNC_ORIGIN);
    if (this.acked) this.baseStale = true;
  }

  /** The server answered probe number `answered`. */
  private confirm(answered: number): void {
    const candidate = this.candidates.get(answered);
    for (const number of this.candidates.keys()) if (number <= answered) this.candidates.delete(number);
    if (candidate) {
      Y.applyUpdate(this.confirmed, candidate.state);
      this.logCovered = Math.max(this.logCovered, candidate.logLength);
    }
    this.baseStale = true;
    // Also without an edit: a reload may need the base of a handshake that changed nothing.
    this.scheduleSave();
  }

  /** The state the provider starts with is the base, unless the note has no nodes yet. */
  private startBase(): Uint8Array | null {
    return this.doc.getMap("nodes").size > 0 ? Y.encodeStateAsUpdate(this.doc) : null;
  }

  /**
   * Moves `base` before the connection ends, before a new one starts and before a save.
   *
   * With the room's history id and a whole log, `base` is what the room is known to hold (`confirmed`):
   * an edit that went out but was never answered for stays after `base` and in the log, so the server
   * can tell whether it arrived (#861). Without them the server cannot tell, and an edit that stayed
   * behind `base` could bring back a value that was taken back offline. There the whole local state
   * counts as agreed while connected, as before (#1099).
   */
  private refreshBase(): void {
    // Moving `base` would count a change as agreed that the server may never have taken (#1274).
    if (this.unsentLarge) return;
    if (!this.sharesHistory()) {
      if (!this.baseDirty) return;
      this.baseDirty = false;
      this.baseStale = false;
      // A note that is still empty is no base (see `startBase`).
      if (this.doc.getMap("nodes").size === 0) return;
      this.base = Y.encodeStateAsUpdate(this.doc);
      this.savedRevision = undefined;
      this.resetLog();
      return;
    }
    if (!this.baseStale) return;
    this.baseStale = false;
    this.baseDirty = false;
    // A note that is still empty is no base (see `startBase`).
    if (this.confirmed.getMap("nodes").size === 0) return;
    this.savedRevision = undefined;
    const base = Y.encodeStateAsUpdate(this.confirmed);
    const log = this.log.slice(this.logCovered);
    const logBytes = log.reduce((sum, entry) => sum + entry.length, 0);
    const state = Y.encodeStateAsUpdate(this.doc);
    if (!this.fitsOneFrame(base, state, logBytes)) {
      // A reconcile that cannot be sent would end in a message the server refuses on every connect.
      this.base = state;
      this.resetLog();
      return;
    }
    this.base = base;
    this.log = log;
    this.logBytes = logBytes;
    if (this.cutAt !== null) this.cutAt = Math.max(0, this.cutAt - this.logCovered);
    // A probe still waiting for its answer counts log entries from the old start: count them from the new one.
    for (const candidate of this.candidates.values()) candidate.logLength = Math.max(0, candidate.logLength - this.logCovered);
    this.logCovered = 0;
  }

  /** The device names the room's history and keeps a whole log: the server can read what arrived. */
  private sharesHistory(): boolean {
    return Boolean(this.lineageId) && !this.logGone && this.base !== null;
  }

  /** Would a reconcile of `base` and `state` (and the log) stay within the frame budget the server accepts? */
  private fitsOneFrame(base: Uint8Array, state: Uint8Array, logBytes: number): boolean {
    let local = state.length;
    if (this.serverCapabilities !== null && this.serverCapabilities & CAPABILITY_RECONCILE_DIFF) {
      try {
        local = Y.diffUpdate(state, Y.encodeStateVectorFromUpdate(base)).length;
      } catch {
        local = state.length;
      }
    }
    return base.length + local + logBytes + 1024 <= RECONCILE_FRAME_BUDGET_BYTES;
  }

  /** The file now holds this revision: a queue restored later is compared with it, not with `base` (#1251). */
  noteStored(revision: string): void {
    this.refreshBase();
    this.savedRevision = revision;
    this.scheduleSave();
  }

  private scheduleSave(): void {
    if (!this.offline || this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      void this.saveNow();
    }, this.offline.saveDebounceMs ?? 40);
  }

  /**
   * Writes the local state and the base. Failures are logged, never thrown: sync keeps working.
   * `closing`: the page or the session goes away, also for a tab that did nothing since its last write.
   */
  private async saveNow(closing = this.destroyed): Promise<void> {
    const offline = this.offline;
    if (!offline || this.queueHeld) return;
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    this.refreshBase();
    const state = Y.encodeStateAsUpdate(this.doc);
    const base = this.base;
    const record = {
      state,
      base,
      savedAt: Date.now(),
      ...(this.savedRevision ? { savedRevision: this.savedRevision } : {}),
      ...(this.lineageId ? { lineageId: this.lineageId, ...(this.logGone ? { logGone: true as const } : { log: [...this.log] }) } : {}),
    };
    try {
      // While the server refuses the queue, and when this session goes away, another tab's queued
      // input is not written over (#1564). The storage compares and writes by itself: reading first
      // and writing here would lose the input of a tab that closes right after it.
      if (!this.conflicted && !closing) await offline.storage.save(offline.key, record);
      else if (!(await offline.storage.saveIfContained(offline.key, record))) {
        // Without a conflict nothing is wrong with this tab: it just leaves the other one's input.
        if (!this.conflicted || this.offline !== offline || this.queueHeld) return;
        this.holdQueue();
        this.onForeignQueued?.();
        return;
      }
    } catch (error) {
      console.warn("[bloommd] Offline queue could not be saved:", { error: error instanceof Error ? error.name : "unknown" });
      return;
    }
    this.pending = base ? hasPendingChanges(state, base) : false;
    this.notifyQueue();
  }

  private lastNotifiedPending: boolean | null = null;

  private notifyQueue(): void {
    if (this.lastNotifiedPending === this.pending) return;
    this.lastNotifiedPending = this.pending;
    this.offline?.onQueueChange?.(this.pending);
  }

  private setStatus(status: SyncStatus): void {
    this.status = status;
    this.onStatusChange?.(status);
  }

  private notifyAwarenessChange(): void {
    if (!this.onAwarenessChange) return;
    this.onAwarenessChange(
      this.awareness.getStates() as Map<number, AwarenessUserState>,
    );
  }

  /**
   * Resolve a palette collision deterministically. Each client sees the same awareness states,
   * so the lexicographically first identity keeps the contested colour and later identities move
   * to the first unused palette entry. This keeps two-person rooms visually unambiguous without
   * persisting profile preferences.
   */
  private reconcileLocalColor(): void {
    if (this.reconcilingColor) return;
    const local = this.awareness.getLocalState() as AwarenessUserState | null;
    if (!local) return;

    const peers = [...this.awareness.getStates().entries()]
      .filter(([clientID, state]) => clientID !== this.doc.clientID && Boolean(state))
      .map(([clientID, state]) => ({ clientID, state: state as AwarenessUserState }));
    const conflicts = peers.filter(({ state }) => state.color === local.color);
    if (conflicts.length === 0) return;

    const identityKey = (clientID: number, state: AwarenessUserState) =>
      `${state.email?.trim().toLocaleLowerCase() ?? ""}\u0000${state.name.trim().toLocaleLowerCase()}\u0000${clientID}`;
    const localKey = identityKey(this.doc.clientID, local);
    const winner = [
      { clientID: this.doc.clientID, state: local },
      ...conflicts,
    ].sort((left, right) => identityKey(left.clientID, left.state).localeCompare(identityKey(right.clientID, right.state)))[0];
    if (winner?.clientID === this.doc.clientID) return;

    const occupied = new Set(peers.map(({ state }) => state.color));
    const nextColor = AWARENESS_COLORS.find((color) => !occupied.has(color))
      ?? `hsl(${Math.abs([...localKey].reduce((hash, character) => hash * 31 + character.codePointAt(0)!, 7)) % 360} 65% 45%)`;
    if (nextColor === local.color) return;

    this.reconcilingColor = true;
    try {
      this.localAwarenessState = { ...this.localAwarenessState, color: nextColor };
      this.awareness.setLocalStateField("color", nextColor);
    } finally {
      this.reconcilingColor = false;
    }
  }

  private scheduleReconnect(): void {
    if (!this.shouldReconnect) return;
    this.clearReconnectTimer();
    if (this.reconnectAttempt >= this.maxReconnectAttempts) {
      this.fail({ kind: "reconnect-exhausted", attempts: this.reconnectAttempt });
      return;
    }
    const delay = Math.min(this.reconnectBaseDelayMs * Math.pow(2, this.reconnectAttempt), 30000);
    this.reconnectAttempt++;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.reconnect();
    }, delay);
  }

  private async reconnect(): Promise<void> {
    if (!this.shouldReconnect || this.reconnecting) return;
    this.reconnecting = true;
    try {
      if (this.refreshUrl) this.url = await this.refreshUrl();
      if (this.shouldReconnect) this.connect();
    } catch (error) {
      console.warn("[bloommd] Sync ticket refresh failed:", {
        error: error instanceof Error ? error.name : "unknown",
        reconnectAttempt: this.reconnectAttempt,
      });
      if (this.reconnectAttempt >= this.maxReconnectAttempts) {
        this.fail({ kind: "ticket-refresh-failed", attempts: this.reconnectAttempt });
      } else {
        this.setStatus("reconnecting");
        this.scheduleReconnect();
      }
    } finally {
      this.reconnecting = false;
    }
  }

  private fail(failure: SyncFailure): void {
    this.shouldReconnect = false;
    this.clearReconnectTimer();
    this.setStatus("failed");
    this.onFailure?.(failure);
  }

  private terminalCloseFailure(code: number, reason: string | undefined): SyncFailure | null {
    if (code === 4001 && (!this.refreshUrl || this.reconnectAttempt)) {
      return { kind: "unauthorized", code, reason: this.closeReasonCategory(code, reason) };
    }
    if (code === OFFLINE_IDENTITY_CONFLICT_CLOSE_CODE) return { kind: "document-conflict", code, reason: "document-conflict" };
    if (code === 4004) return { kind: "file-not-found", code, reason: this.closeReasonCategory(code, reason) };
    if (code === 4008) return { kind: "room-capacity", code, reason: this.closeReasonCategory(code, reason) };
    // The server refused to save because the account's storage quota is reached (#380). Reconnecting
    // cannot help until the account shrinks, so this is shown, not retried; "reconnect" tries again.
    if (code === QUOTA_EXCEEDED_CLOSE_CODE) return { kind: "quota-exceeded", code, reason: this.closeReasonCategory(code, reason) };
    // The server closes with 1009 when one message is larger than its limit (SYNC_MAX_MESSAGE_BYTES,
    // 1 MiB by default). The same state would be sent again on every reconnect, so retrying only
    // repeats the failure; this is shown instead (#1077).
    if (code === MESSAGE_TOO_LARGE_CLOSE_CODE) return { kind: "message-too-large", code, reason: "message-too-large" };
    return null;
  }

  /** Keep close diagnostics useful without copying server-provided content into logs or state. */
  private closeReasonCategory(code: number, reason: string | undefined): string | undefined {
    const knownReason = {
      [OFFLINE_IDENTITY_CONFLICT_CLOSE_CODE]: "document-conflict",
      4001: "unauthorized",
      4003: "access-revoked",
      4004: "file-not-found",
      4008: "room-capacity",
      [QUOTA_EXCEEDED_CLOSE_CODE]: "quota-exceeded",
      [MESSAGE_TOO_LARGE_CLOSE_CODE]: "message-too-large",
      1006: "abnormal-closure",
    }[code];
    if (knownReason) return knownReason;
    return reason?.trim() ? "server-provided" : undefined;
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }
}
