import type * as Y from "yjs";
import type { Awareness } from "y-protocols/awareness";
import type { ServerWebSocket } from "bun";
import type { SyncTelemetry } from "./observability";
import type { ConflictAuthor, MindMapDocument } from "@bloommd/core";
import type { SnapshotStore } from "./snapshots";
import type { LineageStore } from "./lineage";

export interface WebSocketData {
  roomName: string;
}

/** State for merging a client's offline changes (#261); created on first use when a room lacks it. */
export interface OfflineRoomState {
  /** Device label each connection announced. */
  devices: Map<ServerWebSocket<WebSocketData>, string>;
  /** Who last changed which node (memory only: a restarted server names the device "unbekannt"). */
  authors: Map<string, ConflictAuthor>;
  snapshots: SnapshotStore | null;
  /**
   * Puts the two starting versions of a merge with a conflict (server first, then device) into the
   * note's version history: backups of the file in folder mode, revisions in cloud mode (#492).
   */
  history?: ((filename: string, versions: readonly MindMapDocument[], at: number) => Promise<void>) | null;
  /** The history write of the latest merge; it never fails (an error is reported as telemetry). */
  historyPending?: Promise<void>;
  now: () => number;
  /** Connections that sent an offline reconcile (also a failed one); their ordinary sync is not held back. */
  reconciled?: WeakSet<object>;
  /** Connections whose device named the room's lineage id: its state is built on the room's history (#861). */
  sharedHistory?: WeakSet<object>;
  /** Rejected offline identities: ignore queued frames until the socket finishes closing. */
  rejected?: WeakSet<object>;
}

export interface SyncRoom {
  key: string;
  filename: string;
  workspaceId?: string;
  documentId?: string;
  userId?: string;
  /** Opaque server-generated trace id of the operation that last changed this room. */
  correlationId?: string;
  version?: number;
  /**
   * Names the Yjs history of this room. It changes whenever the history starts anew (a room rebuilt
   * from Markdown). A device that built its document from the room's state names it, and only then
   * counts as continuing the room's history (#861).
   */
  lineageId: string;
  yDoc: Y.Doc;
  clients: Set<ServerWebSocket<WebSocketData>>;
  /**
   * Room-wide presence. The server is not a participant, it only mirrors the clients' states so a
   * client joining an existing room immediately learns who is already there.
   */
  awareness: Awareness;
  /** Which awareness client ids each connection owns, so they can be cleared on disconnect. */
  awarenessClients: Map<ServerWebSocket<WebSocketData>, Set<number>>;
  offline?: OfflineRoomState;
  persistTimer: unknown | null;
  /** Timer for an in-flight persistence request; cleared if a bounded shutdown gives up. */
  persistenceTimeoutTimer: unknown | null;
  destroyTimer: unknown | null;
  isPersisting: boolean;
  revision: number;
  /** Revision the store has confirmed; a room whose revision equals it has nothing to save. */
  persistedRevision: number;
  /** Retained across safe retries until this logical revision is confirmed persisted. */
  persistenceOperation: PersistenceOperation | null;
  lastPersistError: string | null;
}

export interface PersistenceOperation {
  id: string;
  revision: number;
  expectedVersion?: number;
}

export interface SyncServerConfig {
  baseDir: string;
  /** Where pre-merge snapshots of offline merges go; none are taken when unset. */
  snapshotDir?: string;
  port: number;
  persistDebounceMs: number;
  destroyDelayMs: number;
  apiKey?: string;
  syncSecret?: string;
  /**
   * Credential of the internal restore call (#505) for the folder setup, which has no `syncSecret`.
   * Without either, that call is refused for everyone.
   */
  internalKey?: string;
  databaseUrl?: string;
  allowedOrigins?: string[];
  maxRooms?: number;
  maxClientsPerRoom?: number;
  maxMessageBytes?: number;
  persistenceRetryMaxAttempts?: number;
  persistenceRetryBaseMs?: number;
  persistenceRetryMaxDelayMs?: number;
  persistenceRetryMaxDurationMs?: number;
  /**
   * First delay before a room whose debounced or final save failed tries again by itself; it
   * doubles per failure up to a minute. Defaults to 2000 ms.
   */
  persistenceRecoveryBaseMs?: number;
  /** Bound one persistence request. A timeout is treated as an unknown commit, never retried blindly. */
  persistenceSaveTimeoutMs?: number;
  /** Bound the complete graceful shutdown drain, including final room flushes. */
  shutdownTimeoutMs?: number;
  /** How often open cloud connections are checked for withdrawn access. Defaults to 5000 ms. */
  accessRecheckMs?: number;
  /** Server-only telemetry implementation. Never pass this to browser code. */
  telemetry?: SyncTelemetry;
  /**
   * Where the history of a room is kept so offline clients can merge after a restart (#493).
   * Defaults to a folder under `baseDir`. Has no effect with `databaseUrl`: a cloud document keeps
   * no copy outside the database. Meant for tests of a slow or failing disk.
   */
  lineageStore?: LineageStore;
}

export interface RoomDescriptor {
  key: string;
  filename: string;
  workspaceId?: string;
  documentId?: string;
  userId?: string;
  /** The access token the ticket was made for; its state decides over the connection, not only the ticket's lifetime. */
  tokenId?: string;
  permission?: "read" | "write";
}
