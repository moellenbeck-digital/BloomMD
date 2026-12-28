import type { ServerWebSocket } from "bun";
import { randomUUID } from "node:crypto";
import * as Y from "yjs";
import { Awareness } from "y-protocols/awareness";
import { TREE_REPAIR_ORIGIN, documentToYDoc, touchesTree, yAddNode, yDocToDocument, yEnsureTree, yUpdateContentDiff, type MindMapDocument, type MindMapNodeMetadata } from "@bloommd/core";
import { applyAgentKnowledgeNodesToYDoc, applyKnowledgeNodesToYDoc } from "@bloommd/core/knowledge-yjs";
import type { KnowledgeNodeInput } from "@bloommd/core/knowledge";
import { broadcastUpdate } from "./sync-handler";
import { trackNodeAuthors } from "./offline-merge";
import { createFileSnapshotStore } from "./snapshots";
import { syncLineageDirectory } from "@bloommd/core/sync-lineage-file";
import { createFileLineageStore, lineageFingerprint, type RoomLineage } from "./lineage";
import { systemClock, type SyncClock } from "./clock";
import { createSyncTelemetry, type SyncTelemetry } from "./observability";
import {
  createFilePersistence,
  SyncPersistenceCommitUnknownError,
  SyncPersistenceTimeoutError,
  SyncRetryablePersistenceError,
  SyncDocumentVersionConflictError,
  SyncPersistenceAuthorizationError,
  SyncPersistenceCorruptionError,
  SyncPersistenceValidationError,
  type DocumentPersistence,
  type DocumentRenameResult,
} from "./persistence";
import { AccountQuotaExceededError, QUOTA_EXCEEDED_CLOSE_CODE, QUOTA_EXCEEDED_CODE } from "@bloommd/core/account-quota";
import type { PersistenceOperation, RoomDescriptor, SyncRoom, SyncServerConfig, WebSocketData } from "./types";

const PERSISTENCE_ORIGIN = "bloommd:persistence";
const MAX_RECOVERY_DELAY_MS = 60_000;
/** How many idle rooms keep their Yjs history for a reconnecting client (#261). */
const MAX_REMEMBERED_LINEAGES = 100;

/**
 * The Yjs history of a room that was closed after its last client left. A client that was offline
 * brings a state built on that history; the CRDT merge only keeps its edits when the reopened room
 * continues the same history. A room rebuilt from Markdown alone starts a new one, and the merge
 * then lets one side's edit of a node silently disappear.
 */
interface RememberedLineage extends RoomLineage {
  /** `documentContent` of the room: in the same process the stored document keeps the room's node ids. */
  exact: string;
}

function documentContent(document: MindMapDocument): string {
  const nodes = [...document.nodes.values()]
    .sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0))
    .map((node) => [node.id, node.parentId, node.level, node.title, node.content, node.children, node.metadata ?? null]);
  return JSON.stringify([document.rootId, nodes]);
}

/** The history of a room as it is now; `lineage.ts` explains why a reopened room needs it. */
function currentLineage(room: SyncRoom): RoomLineage {
  return {
    id: room.lineageId,
    state: Y.encodeStateAsUpdate(room.yDoc),
    content: lineageFingerprint(yDocToDocument(room.yDoc)),
    version: room.version,
    authors: [...(room.offline?.authors ?? [])],
  };
}

/** Errors a later attempt cannot fix: they need a person or a reconciliation, not another save. */
function isTerminalPersistenceError(error: unknown): boolean {
  return error instanceof SyncDocumentVersionConflictError
    || error instanceof SyncPersistenceAuthorizationError
    || error instanceof SyncPersistenceValidationError
    || error instanceof SyncPersistenceCorruptionError
    || error instanceof AccountQuotaExceededError;
}

export class SyncRoomCapacityError extends Error {
  constructor() {
    super("Sync room capacity reached.");
    this.name = "SyncRoomCapacityError";
  }
}

export class SyncRoomBusyError extends Error {
  constructor(readonly reason: "active" | "pending" | "degraded" = "active") {
    super(reason === "degraded"
      ? "The document room has a persistence error and needs reconciliation."
      : "The document is currently active or has pending persistence work.");
    this.name = "SyncRoomBusyError";
  }
}

/** The caller may read the document but not write it (viewer, read-only token): refused before any room exists. */
export class SyncReadOnlyError extends Error {
  constructor() {
    super("The document is read-only for this user.");
    this.name = "SyncReadOnlyError";
  }
}

export class SyncNodeConflictError extends Error {
  constructor() {
    super("The target node changed or was removed after the agent task was created.");
  }
}

/** The server has started draining and no longer accepts new room work. */
export class SyncServerDrainingError extends Error {
  constructor() {
    super("The sync server is draining for shutdown.");
    this.name = "SyncServerDrainingError";
  }
}

export interface NodeContentMutation {
  nodeId: string;
  expectedNodeTitle: string;
  expectedNodeContent: string;
  nextNodeContent: string;
  childNodes?: Array<{
    title: string;
    content: string;
    metadata: MindMapNodeMetadata;
  }>;
}

export interface RoomManager {
  authorize(descriptor: RoomDescriptor): Promise<"read" | "write">;
  getOrCreateRoom(descriptor: string | RoomDescriptor): Promise<SyncRoom>;
  addClient(room: SyncRoom, ws: ServerWebSocket<WebSocketData>): void;
  removeClient(room: SyncRoom, ws: ServerWebSocket<WebSocketData>): void;
  writeDocumentSnapshot(descriptor: RoomDescriptor, document: MindMapDocument, expectedVersion?: number, correlationId?: string): Promise<MindMapDocument>;
  /**
   * Puts a live room on a document that was restored from the version history (#505). Unlike a
   * snapshot it takes an occupied room: the new state reaches every connected client as an
   * ordinary update, and the room persists it, so its old state can no longer overwrite the
   * restored file. A room that is not open needs nothing, it loads the file when it is needed.
   */
  replaceRoomDocument(key: string, document: MindMapDocument, correlationId?: string): Promise<{ replaced: boolean; clients: number }>;
  applyNodeContent(descriptor: RoomDescriptor, mutation: NodeContentMutation, correlationId?: string): Promise<MindMapDocument>;
  /**
   * Agent node operations, merged into the live room even while people are editing it. `agent` names the agent token
   * that sends them: the release of the old text is then taken back in the same change (#636).
   */
  applyKnowledgeNodes(descriptor: RoomDescriptor, nodes: KnowledgeNodeInput[], correlationId?: string, agent?: string): Promise<{ document: MindMapDocument; ids: Record<string, string>; created: string[]; updated: string[] }>;
  createDocument(descriptor: RoomDescriptor, document: MindMapDocument): Promise<MindMapDocument>;
  renameDocument(descriptor: RoomDescriptor, newFilename: string, expectedVersion?: number): Promise<DocumentRenameResult>;
  deleteDocument(descriptor: RoomDescriptor, expectedVersion?: number): Promise<void>;
  persistRoom(room: SyncRoom): Promise<void>;
  getRooms(): Map<string, SyncRoom>;
  beginDrain(): void;
  shutdown(options?: { timeoutMs?: number }): Promise<RoomShutdownResult>;
  getTelemetry(): SyncTelemetry;
}

export interface RoomShutdownResult {
  flushedRooms: number;
  failedRoomKeys: string[];
  timedOutRoomKeys: string[];
}

export function createRoomManager(
  config: SyncServerConfig,
  persistence: DocumentPersistence = createFilePersistence(config),
  clock: SyncClock = systemClock,
): RoomManager {
  const rooms = new Map<string, SyncRoom>();
  const snapshotStore = config.snapshotDir ? createFileSnapshotStore(config.snapshotDir) : null;
  // The executable injects the production logger. A library consumer that does not opt in still
  // gets the metric semantics without unexpectedly writing room lifecycle events to its stdout.
  const telemetry = config.telemetry ?? createSyncTelemetry({ write: () => undefined });
  const persistencePromises = new WeakMap<SyncRoom, Promise<void>>();
  /** A running history write of a room (#492); it settles without an error. */
  const historyWrites = new WeakMap<SyncRoom, Promise<void>>();
  /** The content (`documentContent`) of what storage holds for a cloud room, as of the last load or save. */
  const persistedContents = new WeakMap<SyncRoom, string>();
  const recoveryAttempts = new WeakMap<SyncRoom, number>();
  const keyLocks = new Map<string, Promise<void>>();
  const lineages = new Map<string, RememberedLineage>();
  // Survives a restart of the server (#493). The folder mode keeps a file beside the document; a cloud
  // document keeps its history in the database (#861), never in a file outside it (see `lineage.ts`).
  // Dot directories are not listed as documents.
  const lineageWrites = new Map<string, Promise<void>>();
  // `baseDir` is required in production (`types.ts`); a partial config (library consumer, test)
  // simply keeps no history file instead of failing when the manager is created.
  const lineageStore = persistence.lineage ?? (config.databaseUrl
    ? null
    : (config.lineageStore ?? (config.baseDir ? createFileLineageStore(syncLineageDirectory(config.baseDir), config.baseDir) : null)));
  const mutatingKeys = new Set<string>();
  let draining = false;
  /** Resolves when a shutdown stops waiting for hanging history writes (#1008). */
  let endHistoryWait!: () => void;
  const historyWaitOver = new Promise<void>((resolve) => { endHistoryWait = resolve; });

  function refreshGauges(): void {
    let clients = 0;
    let degraded = 0;
    let inFlight = 0;
    let pendingPersistence = 0;
    for (const room of rooms.values()) {
      clients += room.clients.size;
      if (room.lastPersistError) degraded += 1;
      if (room.isPersisting) inFlight += 1;
      if (room.persistTimer) pendingPersistence += 1;
    }
    telemetry.setGauge("sync_active_rooms", rooms.size);
    telemetry.setGauge("sync_active_clients", clients);
    telemetry.setGauge("sync_degraded_rooms", degraded);
    telemetry.setGauge("sync_room_operations_in_flight", inFlight);
    telemetry.setGauge("sync_pending_persistence_rooms", pendingPersistence);
  }

  function rememberLineage(room: SyncRoom): void {
    lineages.delete(room.key);
    lineages.set(room.key, { ...currentLineage(room), exact: documentContent(yDocToDocument(room.yDoc)) });
    while (lineages.size > MAX_REMEMBERED_LINEAGES) {
      const oldest = lineages.keys().next().value;
      if (oldest === undefined) break;
      lineages.delete(oldest);
    }
  }

  /**
   * The remembered history (in memory, else from the last save before a restart), but only if
   * storage still holds exactly what the room last had. Returns the room's Y.Doc built from it.
   */
  async function restoreLineage(key: string, document: MindMapDocument): Promise<{ yDoc: Y.Doc; lineage: RoomLineage } | null> {
    // A hung write must not keep the note closed: without the history the room opens from Markdown.
    if (!(await settleLineageWrite(key))) {
      lineages.delete(key);
      return null;
    }
    const remembered = lineages.get(key);
    lineages.delete(key);
    if (remembered && remembered.version === document.storage?.version && remembered.exact === documentContent(document)) {
      const yDoc = lineageDoc(key, remembered);
      if (yDoc) return { yDoc, lineage: remembered };
    }
    // The file after a restart (#493): its document was read again, so its node ids are new.
    // A cloud document has a version and is only restored from a store that keeps versions (the database); the folder the other way round.
    const cloudVersion = document.storage?.version;
    if (!lineageStore || (cloudVersion != null) !== (lineageStore.versioned === true)) return null;
    let stored: RoomLineage | null;
    try {
      stored = await lineageStore.load(key);
    } catch (error) {
      // Without the history the room starts a new one, as before #493; make the loss visible.
      telemetry.event({ operation: "lineage.load", outcome: "error", roomKey: key, error });
      return null;
    }
    // A history that belongs to another version of the document (saved elsewhere since) is not used.
    if (!stored) return null;
    if (stored.version !== cloudVersion || stored.content !== lineageFingerprint(document)) {
      await discardStaleLineage(key);
      return null;
    }
    const yDoc = lineageDoc(key, stored);
    if (!yDoc) await discardStaleLineage(key);
    return yDoc ? { yDoc, lineage: stored } : null;
  }

  /**
   * A stored history of the database that no longer shows its document is removed at once: it is no use
   * and would keep an older state of the document until the next save. A failure is only logged (#861).
   * The folder store is left alone; its file is replaced by the next save as before.
   */
  async function discardStaleLineage(key: string): Promise<void> {
    if (!lineageStore || lineageStore.versioned !== true) return;
    try {
      await lineageStore.remove(key);
    } catch (error) {
      telemetry.event({ operation: "lineage.remove", outcome: "error", roomKey: key, error });
    }
  }

  /**
   * The Y.Doc of a history, or null if it does not show the document it names (damaged file, other
   * format): the room is then built from Markdown, as without a history, instead of failing to open.
   */
  function lineageDoc(key: string, lineage: RoomLineage): Y.Doc | null {
    const yDoc = new Y.Doc();
    try {
      Y.applyUpdate(yDoc, lineage.state);
      if (lineageFingerprint(yDocToDocument(yDoc)) === lineage.content) return yDoc;
      throw new Error("Stored room history does not match its document.");
    } catch (error) {
      yDoc.destroy();
      // Only the error class and message are logged, never the content of the history.
      telemetry.event({ operation: "lineage.load", outcome: "error", roomKey: key, error });
      return null;
    }
  }

  /**
   * Waits for the running history write of a room, for at most the shutdown time. Opening a room
   * and renaming or deleting a document run under the key lock, so a hung disk must not hold them
   * for good. Returns false on timeout; the log line carries no path and no content.
   */
  async function settleLineageWrite(key: string): Promise<boolean> {
    const write = lineageWrites.get(key);
    if (!write) return true;
    const startedAt = clock.now();
    try {
      await withRoomShutdownTimeout(clock, write, config.shutdownTimeoutMs ?? DEFAULT_SHUTDOWN_TIMEOUT_MS);
      return true;
    } catch (error) {
      telemetry.event({ operation: "lineage.wait", outcome: "error", durationMs: clock.now() - startedAt, roomKey: key, error });
      return false;
    }
  }

  /**
   * Waits for a running history write of a room, then removes or moves its file (folder mode).
   * Only takes effect when a delete or rename runs through the sync server. In folder mode the app
   * deletes and renames files directly; there `FileStore` takes the history along (#986).
   */
  async function settleLineageFile(key: string, newKey: string | null): Promise<void> {
    lineages.delete(key);
    if (!lineageStore) return;
    // After a hung write the file is left as it is: the rename or delete goes on.
    if (!(await settleLineageWrite(key))) return;
    try {
      if (newKey === null) await lineageStore.remove(key);
      else await lineageStore.move(key, newKey);
    } catch (error) {
      telemetry.event({ operation: newKey === null ? "lineage.remove" : "lineage.move", outcome: "error", roomKey: key, error });
    }
  }

  /**
   * Stores the history of what was just saved. The write runs beside the save, one at a time per
   * room, so a slow disk never delays a save and a failure never fails it.
   */
  function storeLineage(room: SyncRoom): void {
    if (!lineageStore || (room.version != null) !== (lineageStore.versioned === true)) return;
    const store = lineageStore;
    const lineage = currentLineage(room);
    const { key, correlationId } = room;
    const previous = lineageWrites.get(key) ?? Promise.resolve();
    const write = previous.then(async () => {
      try {
        await store.save(key, lineage);
      } catch (error) {
        telemetry.event({ operation: "lineage.save", outcome: "error", roomKey: key, correlationId, error });
      }
    });
    lineageWrites.set(key, write);
    void write.then(() => {
      if (lineageWrites.get(key) === write) lineageWrites.delete(key);
    });
  }

  function assertAcceptingWork(): void {
    if (draining) throw new SyncServerDrainingError();
  }

  async function withKeyLock<T>(key: string, task: () => Promise<T>): Promise<T> {
    const previous = keyLocks.get(key) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => { release = resolve; });
    const chain = previous.then(() => current);
    keyLocks.set(key, chain);
    await previous;
    try {
      return await task();
    } finally {
      release();
      if (keyLocks.get(key) === chain) keyLocks.delete(key);
    }
  }

  /** No device is in the room and storage has everything it holds. */
  function isIdle(room: SyncRoom): boolean {
    return room.clients.size === 0 && !room.isPersisting && !historyWrites.has(room)
      && !room.lastPersistError && room.persistedRevision === room.revision;
  }

  async function getOrCreateRoomUnsafe(input: string | RoomDescriptor): Promise<SyncRoom> {
    const descriptor: RoomDescriptor = typeof input === "string"
      ? { key: input, filename: input }
      : input;
    // A room nobody is in must not outlive its file (#1214): it would save its old state over it.
    const idle = rooms.get(descriptor.key);
    if (idle && isIdle(idle)) {
      // The destroy timer must not take the room away while the file is read.
      if (idle.destroyTimer) {
        clock.clearTimeout(idle.destroyTimer);
        idle.destroyTimer = null;
      }
      if (await persistence.changedOutside?.(idle) && isIdle(idle)) destroyRoom(idle.key);
    }
    const existing = rooms.get(descriptor.key);
    if (existing) {
      // Cancel pending destruction — a new client is joining
      if (existing.destroyTimer) {
        clock.clearTimeout(existing.destroyTimer);
        existing.destroyTimer = null;
      }
      return existing;
    }
    if (rooms.size >= (config.maxRooms ?? 500)) {
      throw new SyncRoomCapacityError();
    }

    // Load .md from disk → MindMapDocument → Y.Doc
    const doc = await persistence.load(descriptor);
    // Built from the note: a device that saved it keeps its ids, so its nodes are not added twice (#1286).
    // Read beside the history, so that opening a room does not wait for one file after the other.
    const withIds = persistence.withSavedNodeIds?.(descriptor, doc).catch(() => doc);
    const restored = await restoreLineage(descriptor.key, doc);
    const seed = restored ? doc : await withIds ?? doc;
    const yDoc = restored?.yDoc ?? documentToYDoc(seed);
    // The server mirrors presence but never participates, so it holds no local state of its own.
    const awareness = new Awareness(yDoc);
    awareness.setLocalState(null);

    const room: SyncRoom = {
      key: descriptor.key,
      filename: descriptor.filename,
      workspaceId: descriptor.workspaceId,
      documentId: descriptor.documentId,
      userId: descriptor.userId,
      version: doc.storage?.version,
      // The history of a restored room goes on under its name; a room seeded from the document starts a new one (#861).
      lineageId: restored?.lineage.id ?? randomUUID(),
      yDoc,
      clients: new Set(),
      awareness,
      awarenessClients: new Map(),
      offline: {
        devices: new Map(),
        authors: new Map(restored?.lineage.authors),
        snapshots: snapshotStore,
        history: persistence.addHistory ? (_filename, versions, at) => writeHistory(room, descriptor, versions, at) : null,
        now: () => clock.now(),
      },
      persistTimer: null,
      persistenceTimeoutTimer: null,
      destroyTimer: null,
      isPersisting: false,
      revision: 0,
      persistedRevision: 0,
      persistenceOperation: null,
      lastPersistError: null,
    };
    if (room.version != null) persistedContents.set(room, documentContent(doc));

    // On every Y.Doc update: broadcast to other clients + schedule persistence
    yDoc.on("update", (update: Uint8Array, origin: unknown) => {
      if (origin === PERSISTENCE_ORIGIN) {
        // Not an edit: no new revision, no save. It is still relayed: every later change the server
        // makes itself (a conflict copy) continues this doc's clock, and a client that missed this
        // update would hold that change back as pending until it reconnects.
        broadcastUpdate(update, room, null);
        return;
      }
      room.revision += 1;
      const sender =
        origin instanceof Object && "readyState" in origin
          ? (origin as ServerWebSocket<WebSocketData>)
          : null;
      const broadcastStartedAt = clock.now();
      broadcastUpdate(update, room, sender);
      telemetry.observe("sync_broadcast_duration_ms", clock.now() - broadcastStartedAt);
      schedulePersist(room);
    });

    // `meta.storage` belongs to the server (#562). A client that seeded its own Y.Doc from a copy
    // without storage competes for that key, and whichever seed has the higher client id wins; a
    // null there made every later save fail. A room with a version cursor takes the key back.
    yDoc.on("afterTransaction", (transaction: Y.Transaction) => {
      if (room.version == null || !room.documentId || !room.workspaceId) return;
      if (transaction.origin === PERSISTENCE_ORIGIN || !(transaction.changed as Map<unknown, Set<string | null>>).get(yDoc.getMap("meta"))?.has("storage")) return;
      const current = yDoc.getMap("meta").get("storage") as { documentId?: unknown } | null | undefined;
      if (current && typeof current === "object" && typeof current.documentId === "string") return;
      yDoc.transact(() => {
        yDoc.getMap("meta").set("storage", { mode: "database", documentId: room.documentId, workspaceId: room.workspaceId, version: room.version });
      }, PERSISTENCE_ORIGIN);
    });

    // Crossed moves of two devices (A under B, B under A) merge into a circle that hides both branches
    // (#860). Every change to the tree is checked once it is applied; the repair goes out like any edit.
    // A client that opens the file derives its own node ids and seeds a second tree into this room (#996).
    // The root the room has been using stays: a late seed never takes it over.
    const rootOf = () => yDoc.getMap("meta").get("rootId") as string | undefined;
    // A restored history can hold two roots, and its root entry may name the wrong one. The root of
    // the loaded file is the anchor if the Y.Doc has it; else the entry decides.
    let treeRootId = yDoc.getMap("nodes").has(seed.rootId) ? seed.rootId : rootOf();
    yDoc.on("afterTransaction", (transaction: Y.Transaction) => {
      if (transaction.origin === TREE_REPAIR_ORIGIN || transaction.origin === PERSISTENCE_ORIGIN) return;
      if (!touchesTree(yDoc, transaction)) return;
      yEnsureTree(yDoc, undefined, treeRootId);
      treeRootId = rootOf();
    });

    // Attribute every presence id to the connection that announced it, so a disconnect can clear
    // exactly that client's entries. The origin is the ServerWebSocket passed to applyAwarenessUpdate.
    awareness.on("update", ({ added, updated, removed }: { added: number[]; updated: number[]; removed: number[] }, origin: unknown) => {
      if (!origin || typeof origin !== "object" || !("readyState" in origin)) return;
      const ws = origin as ServerWebSocket<WebSocketData>;
      const owned = room.awarenessClients.get(ws) ?? new Set<number>();
      for (const id of [...added, ...updated]) owned.add(id);
      for (const id of removed) owned.delete(id);
      room.awarenessClients.set(ws, owned);
    });

    trackNodeAuthors(room, yDoc);

    rooms.set(descriptor.key, room);
    refreshGauges();
    telemetry.event({ operation: "room.open", outcome: "success", roomKey: room.key });
    return room;
  }

  async function getOrCreateRoom(input: string | RoomDescriptor): Promise<SyncRoom> {
    assertAcceptingWork();
    const key = typeof input === "string" ? input : input.key;
    return withKeyLock(key, () => getOrCreateRoomUnsafe(input));
  }

  function addClient(
    room: SyncRoom,
    ws: ServerWebSocket<WebSocketData>,
  ): void {
    assertAcceptingWork();
    if (mutatingKeys.has(room.key) || rooms.get(room.key) !== room) throw new SyncRoomBusyError();
    room.clients.add(ws);
    refreshGauges();
  }

  function removeClient(
    room: SyncRoom,
    ws: ServerWebSocket<WebSocketData>,
  ): void {
    room.clients.delete(ws);
    refreshGauges();

    if (room.clients.size === 0) {
      // The flush covers the debounced save. Left scheduled, it would write once more afterwards,
      // for a renamed file under the old name (#798).
      cancelScheduledPersist(room);
      void flushRoom(room).then(() => scheduleDestroy(room)).catch((error: unknown) => scheduleRecoveryRetry(room, error));
    }
  }

  function assertRoomIsSafeForSnapshot(room: SyncRoom): void {
    if (room.clients.size > 0) throw new SyncRoomBusyError("active");
    if (room.isPersisting || room.persistTimer || historyWrites.has(room)) throw new SyncRoomBusyError("pending");
    if (room.lastPersistError) throw new SyncRoomBusyError("degraded");
  }

  /**
   * A member who may only read is turned away before a room is opened or touched. A refusal that comes
   * later, from the save, would leave a change in the room that nobody can store.
   */
  async function assertMayWrite(descriptor: RoomDescriptor): Promise<void> {
    await persistence.assertCanWrite?.(descriptor);
  }

  async function writeDocumentSnapshot(
    descriptor: RoomDescriptor,
    document: MindMapDocument,
    expectedVersion?: number,
    correlationId?: string,
  ): Promise<MindMapDocument> {
    assertAcceptingWork();
    await assertMayWrite(descriptor);
    if (persistence.snapshots === false) throw new Error("Document snapshots are not supported by this persistence.");
    // Before any room is opened: persistence only lets owner/editor write, so a read-only caller would open a
    // room whose save fails and which then stays degraded until the pod restarts (#926).
    if (await persistence.authorize(descriptor) === "read") throw new SyncReadOnlyError();
    return withKeyLock(descriptor.key, async () => {
      mutatingKeys.add(descriptor.key);
      try {
        const room = rooms.get(descriptor.key) ?? await getOrCreateRoomUnsafe(descriptor);
        room.correlationId = correlationId;
        assertRoomIsSafeForSnapshot(room);
        if (room.destroyTimer) {
          clock.clearTimeout(room.destroyTimer);
          room.destroyTimer = null;
        }

        const current = yDocToDocument(room.yDoc);
        const currentVersion = room.version ?? current.storage?.version;
        if (expectedVersion != null && currentVersion !== expectedVersion) {
          throw new SyncDocumentVersionConflictError();
        }

        const next: MindMapDocument = { ...document, storage: current.storage };
        room.userId = descriptor.userId;
        if (room.persistTimer) {
          clock.clearTimeout(room.persistTimer);
          room.persistTimer = null;
        }
        room.filename = next.filePath;
        documentToYDoc(next, room.yDoc);
        if (room.persistTimer) {
          clock.clearTimeout(room.persistTimer);
          room.persistTimer = null;
        }
        await persistRoom(room);
        if (room.clients.size === 0) scheduleDestroy(room);
        return yDocToDocument(room.yDoc);
      } finally {
        mutatingKeys.delete(descriptor.key);
      }
    });
  }

  async function replaceRoomDocument(key: string, document: MindMapDocument, correlationId?: string): Promise<{ replaced: boolean; clients: number }> {
    assertAcceptingWork();
    return withKeyLock(key, async () => {
      const room = rooms.get(key);
      if (!room) return { replaced: false, clients: 0 };
      room.correlationId = correlationId;
      // A save of the old state that is already running must finish first, or it would land after
      // the restored file.
      const running = persistencePromises.get(room);
      if (running) await running.catch(() => undefined);
      if (room.persistTimer) {
        clock.clearTimeout(room.persistTimer);
        room.persistTimer = null;
      }
      if (room.destroyTimer) {
        clock.clearTimeout(room.destroyTimer);
        room.destroyTimer = null;
      }
      // The restored document comes from the history as parsed text: the room keeps the path and the
      // storage metadata it was opened with, or its save would write to a path outside the folder.
      const previous = yDocToDocument(room.yDoc);
      const next: MindMapDocument = { ...document, filePath: previous.filePath, storage: previous.storage };
      documentToYDoc(next, room.yDoc);
      // The update above scheduled a save by the debounce; the restored state is written now.
      if (room.persistTimer) {
        clock.clearTimeout(room.persistTimer);
        room.persistTimer = null;
      }
      try {
        await persistRoom(room);
      } catch (error) {
        // Nothing half taken over: the room, and with it every client, goes back to the state it had,
        // and the caller learns that the restore did not happen.
        documentToYDoc(previous, room.yDoc);
        if (room.persistTimer) {
          clock.clearTimeout(room.persistTimer);
          room.persistTimer = null;
        }
        if (room.clients.size === 0) scheduleDestroy(room);
        throw error;
      }
      if (room.clients.size === 0) scheduleDestroy(room);
      return { replaced: true, clients: room.clients.size };
    });
  }

  async function applyNodeContent(descriptor: RoomDescriptor, mutation: NodeContentMutation, correlationId?: string): Promise<MindMapDocument> {
    assertAcceptingWork();
    await assertMayWrite(descriptor);
    return withKeyLock(descriptor.key, async () => {
      mutatingKeys.add(descriptor.key);
      try {
        const room = await getOrCreateRoomUnsafe(descriptor);
        room.correlationId = correlationId;
        if (room.destroyTimer) {
          clock.clearTimeout(room.destroyTimer);
          room.destroyTimer = null;
        }
        if (room.lastPersistError) throw new SyncRoomBusyError("degraded");

        const current = yDocToDocument(room.yDoc);
        const node = current.nodes.get(mutation.nodeId);
        if (!node || node.title !== mutation.expectedNodeTitle || node.content !== mutation.expectedNodeContent) {
          throw new SyncNodeConflictError();
        }

        room.userId = descriptor.userId;
        yUpdateContentDiff(room.yDoc, mutation.nodeId, node.content, mutation.nextNodeContent);
        for (const child of mutation.childNodes ?? []) {
          yAddNode(room.yDoc, mutation.nodeId, child.title, child.content, undefined, child.metadata);
        }
        cancelScheduledPersist(room);
        await flushRoom(room);
        if (room.clients.size === 0) scheduleDestroy(room);
        return yDocToDocument(room.yDoc);
      } finally {
        mutatingKeys.delete(descriptor.key);
      }
    });
  }

  async function applyKnowledgeNodes(descriptor: RoomDescriptor, nodes: KnowledgeNodeInput[], correlationId?: string, agent?: string) {
    assertAcceptingWork();
    await assertMayWrite(descriptor);
    return withKeyLock(descriptor.key, async () => {
      mutatingKeys.add(descriptor.key);
      try {
        const room = await getOrCreateRoomUnsafe(descriptor);
        room.correlationId = correlationId;
        if (room.destroyTimer) {
          clock.clearTimeout(room.destroyTimer);
          room.destroyTimer = null;
        }
        if (room.lastPersistError) throw new SyncRoomBusyError("degraded");
        room.userId = descriptor.userId;
        const change = agent ? applyAgentKnowledgeNodesToYDoc(room.yDoc, nodes, agent) : applyKnowledgeNodesToYDoc(room.yDoc, nodes);
        // Saves write to the room without sending that on, so open devices would hold this change back until their next
        // resync, with the old head already gone. The whole state closes the gap at once.
        if (agent && room.clients.size > 0) broadcastUpdate(Y.encodeStateAsUpdate(room.yDoc), room, null);
        cancelScheduledPersist(room);
        await flushRoom(room);
        if (room.clients.size === 0) scheduleDestroy(room);
        return { document: yDocToDocument(room.yDoc), ...change };
      } finally {
        mutatingKeys.delete(descriptor.key);
      }
    });
  }

  async function createDocument(descriptor: RoomDescriptor, document: MindMapDocument): Promise<MindMapDocument> {
    assertAcceptingWork();
    await assertMayWrite(descriptor);
    const create = persistence.create;
    if (!create) throw new Error("Document creation is not supported by this persistence.");
    const key = `create:${descriptor.workspaceId ?? "local"}:${descriptor.filename.toLowerCase()}`;
    return withKeyLock(key, () => create(descriptor, document));
  }

  async function renameDocument(
    descriptor: RoomDescriptor,
    newFilename: string,
    expectedVersion?: number,
  ): Promise<DocumentRenameResult> {
    assertAcceptingWork();
    await assertMayWrite(descriptor);
    const rename = persistence.rename;
    if (!rename) throw new Error("Document rename is not supported by this persistence.");
    return withKeyLock(descriptor.key, async () => {
      mutatingKeys.add(descriptor.key);
      try {
        const room = rooms.get(descriptor.key);
        let persistedVersion = expectedVersion;
        if (room) {
          if (room.clients.size > 0) throw new SyncRoomBusyError("active");
          await historyWrites.get(room);
          if (room.lastPersistError) throw new SyncRoomBusyError("degraded");
          if (room.version != null && expectedVersion != null && room.version !== expectedVersion) {
            throw new SyncDocumentVersionConflictError();
          }
          if (room.destroyTimer) {
            clock.clearTimeout(room.destroyTimer);
            room.destroyTimer = null;
          }
          // The rename follows an explicit client disconnect. Flush any debounce timer or
          // in-flight persistence before moving the document, otherwise the last title edit could
          // remain attached to the old room/file or be lost when the room is destroyed.
          if (room.persistTimer) {
            clock.clearTimeout(room.persistTimer);
            room.persistTimer = null;
          }
          await flushRoom(room);
          persistedVersion = room.version ?? persistedVersion;
          destroyRoom(room.key);
        }
        const renamed = await rename(descriptor, newFilename, persistedVersion);
        // A room named by its file follows the file; a room named by its document id keeps its key.
        await settleLineageFile(descriptor.key, descriptor.key === descriptor.filename ? renamed.filename : descriptor.key);
        return renamed;
      } finally {
        mutatingKeys.delete(descriptor.key);
      }
    });
  }

  async function deleteDocument(descriptor: RoomDescriptor, expectedVersion?: number): Promise<void> {
    assertAcceptingWork();
    await assertMayWrite(descriptor);
    const remove = persistence.delete;
    if (!remove) throw new Error("Document deletion is not supported by this persistence.");
    return withKeyLock(descriptor.key, async () => {
      mutatingKeys.add(descriptor.key);
      try {
        const room = rooms.get(descriptor.key);
        if (room) {
          assertRoomIsSafeForSnapshot(room);
          destroyRoom(room.key);
        }
        await remove(descriptor, expectedVersion);
        await settleLineageFile(descriptor.key, null);
      } finally {
        mutatingKeys.delete(descriptor.key);
      }
    });
  }

  function scheduleDestroy(room: SyncRoom) {
    if (draining) return;
    if (room.destroyTimer) clock.clearTimeout(room.destroyTimer);
    room.destroyTimer = clock.setTimeout(() => {
      if (room.clients.size === 0 && !room.lastPersistError && !historyWrites.has(room)) {
        rememberLineage(room);
        destroyRoom(room.key);
      }
    }, config.destroyDelayMs);
  }

  function schedulePersist(room: SyncRoom, delayMs: number = config.persistDebounceMs): void {
    if (draining) return;
    if (room.persistTimer) {
      clock.clearTimeout(room.persistTimer);
    }
    room.persistTimer = clock.setTimeout(() => {
      room.persistTimer = null;
      refreshGauges();
      void persistRoom(room)
        .then(() => { if (room.clients.size === 0) scheduleDestroy(room); })
        .catch((error: unknown) => scheduleRecoveryRetry(room, error));
    }, delayMs);
    refreshGauges();
  }

  /**
   * A save nobody awaits (the debounce timer, the flush after the last client left) must not end
   * with the change only in memory: the room stays degraded and, unless the error is terminal,
   * tries again with a growing delay. Callers that await persistRoom report the error themselves.
   */
  function scheduleRecoveryRetry(room: SyncRoom, error: unknown): void {
    if (draining || rooms.get(room.key) !== room || isTerminalPersistenceError(error)) return;
    const attempt = (recoveryAttempts.get(room) ?? 0) + 1;
    recoveryAttempts.set(room, attempt);
    const baseDelayMs = config.persistenceRecoveryBaseMs ?? 2_000;
    schedulePersist(room, Math.min(MAX_RECOVERY_DELAY_MS, baseDelayMs * 2 ** (attempt - 1)));
  }

  async function persistRoom(room: SyncRoom): Promise<void> {
    const existing = persistencePromises.get(room);
    if (existing) return existing;
    room.isPersisting = true;
    refreshGauges();

    const task = (async () => {
      // A history write moves the version on; the save must start from the version it left. Only
      // then is there a wait, so a save otherwise takes the room's state at once, as before.
      const pendingHistory = historyWrites.get(room);
      if (pendingHistory) await Promise.race([pendingHistory, historyWaitOver]);
      const startedAt = clock.now();
      const wasDegraded = room.lastPersistError !== null;
      const revision = room.revision;
      const operation = room.persistenceOperation?.revision === revision
        ? room.persistenceOperation
        : {
            id: crypto.randomUUID(),
            revision,
            expectedVersion: room.version,
          };
      room.persistenceOperation = operation;
      try {
        const doc = yDocToDocument(room.yDoc);
        // Storage metadata is mirrored into Y.Doc for clients, but an older client may merge a
        // stale version back into that shared metadata while reconnecting, or, with a document it
        // seeded without storage, replace it by null (#562). The room's version is the
        // server-owned persistence cursor and must be the only version used for the write, so the
        // storage block is built from the room whenever the room has a cursor.
        const documentId = room.documentId ?? doc.storage?.documentId;
        const workspaceId = room.workspaceId ?? doc.storage?.workspaceId;
        const persistenceDocument = room.version != null && documentId && workspaceId
          ? {
              ...doc,
              storage: {
                mode: "database" as const,
                ...doc.storage,
                documentId,
                workspaceId,
                version: room.version,
              },
            }
          : doc;
        const saved = await persistWithRetry(room, persistenceDocument, operation);
        if (room.version != null) persistedContents.set(room, documentContent(persistenceDocument));
        if (saved.storage) {
          room.version = saved.storage.version;
          room.yDoc.transact(() => {
            room.yDoc.getMap("meta").set("storage", structuredClone(saved.storage));
          }, PERSISTENCE_ORIGIN);
        }
        // Only a room that did not change during the save has exactly the history of what was saved.
        if (room.revision === revision) storeLineage(room);
        room.lastPersistError = null;
        room.persistenceOperation = null;
        room.persistedRevision = Math.max(room.persistedRevision, revision);
        recoveryAttempts.delete(room);
        telemetry.observe("sync_persistence_duration_ms", clock.now() - startedAt);
        telemetry.event({
          operation: "persistence",
          outcome: wasDegraded ? "recovered" : "success",
          durationMs: clock.now() - startedAt,
          roomKey: room.key,
          correlationId: room.correlationId,
        });
        if (wasDegraded) telemetry.increment("sync_persistence_recoveries_total");
        if (room.revision !== revision) schedulePersist(room);
      } catch (err) {
        if (err instanceof AccountQuotaExceededError) {
          // The account's quota refused the save (#380): nothing reached storage and nothing will until
          // the account shrinks, so the room must not stay degraded. Every client is told, then the
          // room is dropped; its unsaved state lives on in the clients' own documents, and the next
          // connection starts again from what storage holds.
          rejectRoomForQuota(room);
          telemetry.increment("sync_persistence_quota_rejections_total");
          telemetry.event({ operation: "persistence", outcome: "error", durationMs: clock.now() - startedAt, roomKey: room.key, correlationId: room.correlationId, error: err });
          throw err;
        }
        room.lastPersistError = err instanceof Error ? err.message : "Persistence failed";
        telemetry.increment("sync_persistence_errors_total");
        telemetry.event({ operation: "persistence", outcome: "error", durationMs: clock.now() - startedAt, roomKey: room.key, correlationId: room.correlationId, error: err });
        throw err;
      } finally {
        room.isPersisting = false;
        persistencePromises.delete(room);
        refreshGauges();
      }
    })();
    persistencePromises.set(room, task);
    return task;
  }

  /**
   * Writes the starting versions of an offline merge into the note's version history (#261, #492).
   * In cloud mode the write moves the document's version on, so it runs between saves: it waits for
   * a running save, and a save that starts meanwhile waits for it. A room whose last save did not
   * reach storage writes nothing: the error goes to the merge's telemetry and the merge stays.
   * The write and its confirmation each have the save's timeout, so a hanging call holds the next
   * save up for twice that at most. A write that fails or times out may still have committed: the
   * room then asks storage and takes the new version only when the entries are proved written, else
   * it keeps its version. Not covered: a hanging write that commits only after the confirmation; the
   * next save then meets a version conflict, as a save with the same timing would.
   */
  async function writeHistory(room: SyncRoom, descriptor: RoomDescriptor, versions: readonly MindMapDocument[], at: number): Promise<void> {
    const addHistory = persistence.addHistory;
    if (!addHistory) return;
    for (;;) {
      const running = persistencePromises.get(room) ?? historyWrites.get(room);
      if (!running) break;
      await running.catch(() => undefined);
    }
    if (room.version != null && (room.lastPersistError !== null || room.persistenceOperation !== null)) {
      throw new Error("Version history not written: the room's last save is not confirmed.");
    }
    // Every cloud save keeps the state it replaces as a revision. A version with the content storage
    // holds now is therefore left out: the save of the merge stores it (the frontmatter's `updated`
    // differs on every write, so only the content is compared). Folder saves keep no backups.
    const persisted = room.version != null ? persistedContents.get(room) : undefined;
    const entries = persisted === undefined ? versions : versions.filter((version) => documentContent(version) !== persisted);
    if (entries.length === 0) return;
    const timeoutMs = config.persistenceSaveTimeoutMs ?? 15_000;
    // Storage checks membership of the user it is given. The save uses the room's current writer,
    // so the history does too: the user who opened the room may have lost the role since.
    const writer: RoomDescriptor = { ...descriptor, userId: room.userId ?? descriptor.userId };
    const write = (async () => {
      const expectedVersion = room.version;
      let version: number | null | undefined;
      try {
        version = await withPersistenceTimeout(clock, addHistory(writer, entries, at, expectedVersion), timeoutMs, () => undefined);
      } catch (error) {
        version = await confirmHistoryWrite(writer, error, expectedVersion, entries.length, at, timeoutMs);
        if (version == null) throw error;
        telemetry.event({ operation: "offline.history", outcome: "recovered", roomKey: room.key, correlationId: room.correlationId, error });
      }
      if (version == null || room.version == null || version === room.version) return;
      room.version = version;
      const meta = room.yDoc.getMap("meta");
      const current = meta.get("storage");
      const storage = current && typeof current === "object"
        ? { ...(current as Record<string, unknown>), version }
        : { mode: "database", documentId: room.documentId, workspaceId: room.workspaceId, version };
      room.yDoc.transact(() => {
        meta.set("storage", storage);
      }, PERSISTENCE_ORIGIN);
    })();
    const tracked = write.then(() => undefined, () => undefined);
    historyWrites.set(room, tracked);
    try {
      await write;
    } finally {
      // Only the own entry: a later write may have replaced it meanwhile.
      if (historyWrites.get(room) === tracked) historyWrites.delete(room);
      // A room left alone meanwhile was not closed while the write ran (a pending save closes it itself).
      if (room.clients.size === 0 && rooms.get(room.key) === room && !room.persistTimer && !persistencePromises.has(room)) {
        scheduleDestroy(room);
      }
    }
  }

  /**
   * After a history write with an unknown outcome: the document's new version when storage proves the
   * entries written, else null. A refused version wrote nothing, and without a cursor there is no
   * version to take over; neither asks storage. A failing confirmation counts as not proved.
   */
  async function confirmHistoryWrite(
    descriptor: RoomDescriptor,
    error: unknown,
    expectedVersion: number | undefined,
    count: number,
    at: number,
    timeoutMs: number,
  ): Promise<number | null> {
    const confirmHistory = persistence.confirmHistory;
    if (!confirmHistory || expectedVersion == null || error instanceof SyncDocumentVersionConflictError) return null;
    try {
      return await withPersistenceTimeout(clock, confirmHistory(descriptor, expectedVersion, count, at), timeoutMs, () => undefined);
    } catch {
      return null;
    }
  }

  function rejectRoomForQuota(room: SyncRoom): void {
    const clients = [...room.clients];
    room.clients.clear();
    for (const ws of clients) {
      try {
        ws.close(QUOTA_EXCEEDED_CLOSE_CODE, QUOTA_EXCEEDED_CODE);
      } catch {
        // A socket that is already gone needs no notice.
      }
    }
    room.lastPersistError = null;
    room.persistenceOperation = null;
    destroyRoom(room.key);
  }

  async function persistWithRetry(
    room: SyncRoom,
    document: MindMapDocument,
    operation: PersistenceOperation,
  ): Promise<MindMapDocument> {
    const maxAttempts = config.persistenceRetryMaxAttempts ?? 3;
    const baseDelayMs = config.persistenceRetryBaseMs ?? 100;
    const maxDelayMs = config.persistenceRetryMaxDelayMs ?? 2_000;
    const maxDurationMs = config.persistenceRetryMaxDurationMs ?? 10_000;
    const saveTimeoutMs = config.persistenceSaveTimeoutMs ?? 15_000;
    const startedAt = clock.now();
    let attempt = 1;
    while (true) {
      try {
        return await withPersistenceTimeout(clock, persistence.save({
          key: room.key,
          filename: room.filename,
          workspaceId: room.workspaceId,
          documentId: room.documentId,
          userId: room.userId,
        }, document, operation), saveTimeoutMs, (timer) => {
          room.persistenceTimeoutTimer = timer;
        });
      } catch (error) {
        let confirmed: MindMapDocument | null = null;
        if (persistence.confirmSave) {
          try {
            confirmed = await persistence.confirmSave({
              key: room.key,
              filename: room.filename,
              workspaceId: room.workspaceId,
              documentId: room.documentId,
              userId: room.userId,
            }, operation);
          } catch (confirmationError) {
            // A retry is only sound when the adapter has proved that no write reached storage.
            // For an interrupted/unknown commit, an unavailable confirmation leaves the outcome
            // ambiguous and the room must remain degraded instead of risking a second write.
            if (!(error instanceof SyncRetryablePersistenceError)) {
              throw new SyncPersistenceCommitUnknownError(
                confirmationError instanceof Error ? confirmationError.message : "PERSISTENCE_CONFIRMATION_FAILED",
              );
            }
          }
        }
        if (confirmed) return confirmed;
        if (!(error instanceof SyncRetryablePersistenceError) || attempt >= maxAttempts) throw error;
        const delayMs = retryDelay(operation.id, attempt, baseDelayMs, maxDelayMs);
        if (clock.now() - startedAt + delayMs > maxDurationMs) throw error;
        telemetry.increment("sync_persistence_retries_total");
        telemetry.event({ operation: "persistence", outcome: "retry", retry: attempt, roomKey: room.key, correlationId: room.correlationId, error });
        await waitFor(clock, delayMs);
        attempt += 1;
      }
    }
  }

  /**
   * The edit above also scheduled the debounced save; flushRoom saves now, so a second save of the
   * same content later would only bump the version the caller was just given.
   */
  function cancelScheduledPersist(room: SyncRoom) {
    if (!room.persistTimer) return;
    clock.clearTimeout(room.persistTimer);
    room.persistTimer = null;
  }

  /**
   * Saves what the store has not confirmed yet. A room nobody changed (a member who may only read
   * opened and closed it) saves nothing: the save would run under that member's name, be refused,
   * and leave the room degraded for everyone. A failed save is still retried.
   */
  async function flushRoom(room: SyncRoom) {
    while (room.persistedRevision !== room.revision || room.lastPersistError !== null) {
      const version = room.version;
      try {
        await persistRoom(room);
      } catch (error) {
        // A shutdown saves beside a slow history write (#1008). If that write has moved the version
        // on meanwhile, the save is repeated from the new version.
        if (!draining || !(error instanceof SyncDocumentVersionConflictError)) throw error;
        await historyWrites.get(room);
        if (room.version === version) throw error;
        room.persistenceOperation = null;
      }
    }
  }

  function destroyRoom(filename: string): void {
    const room = rooms.get(filename);
    if (!room) return;

    if (room.persistTimer) {
      clock.clearTimeout(room.persistTimer);
    }
    if (room.persistenceTimeoutTimer) {
      clock.clearTimeout(room.persistenceTimeoutTimer);
      room.persistenceTimeoutTimer = null;
    }
    if (room.destroyTimer) {
      clock.clearTimeout(room.destroyTimer);
    }

    room.awareness.destroy();
    room.yDoc.destroy();
    rooms.delete(filename);
    refreshGauges();
    telemetry.event({ operation: "room.destroy", outcome: "success", roomKey: room.key });
  }

  return {
    authorize: (descriptor) => persistence.authorize(descriptor),
    getOrCreateRoom,
    addClient,
    removeClient,
    writeDocumentSnapshot,
    replaceRoomDocument,
    applyNodeContent,
    applyKnowledgeNodes,
    createDocument,
    renameDocument,
    deleteDocument,
    persistRoom,
    getRooms: () => rooms,
    getTelemetry: () => telemetry,
    beginDrain() {
      draining = true;
    },
    async shutdown(options = {}) {
      draining = true;
      const shutdownStartedAt = clock.now();
      const activeRooms = [...rooms.values()];
      for (const room of activeRooms) {
        if (room.persistTimer) {
          clock.clearTimeout(room.persistTimer);
          room.persistTimer = null;
        }
        if (room.destroyTimer) {
          clock.clearTimeout(room.destroyTimer);
          room.destroyTimer = null;
        }
      }
      refreshGauges();

      const timeoutMs = options.timeoutMs ?? config.shutdownTimeoutMs ?? DEFAULT_SHUTDOWN_TIMEOUT_MS;
      // A hanging history write and its confirmation may outlast the shutdown (2 x 15 s against 20 s).
      // Half of the time is left for the save, so the merged state reaches storage (#1008).
      const historyTimer = clock.setTimeout(endHistoryWait, timeoutMs / 2);
      const results = await Promise.all(activeRooms.map(async (room) => {
        const startedAt = clock.now();
        try {
          await withRoomShutdownTimeout(clock, flushRoom(room), timeoutMs);
          telemetry.observe("sync_room_flush_duration_ms", clock.now() - startedAt);
          telemetry.event({ operation: "shutdown.flush", outcome: "success", durationMs: clock.now() - startedAt, roomKey: room.key });
          return { key: room.key, status: "flushed" as const };
        } catch (error) {
          const timedOut = error instanceof SyncRoomShutdownTimeoutError;
          telemetry.observe("sync_room_flush_duration_ms", clock.now() - startedAt);
          telemetry.increment("sync_room_flush_errors_total");
          telemetry.event({ operation: "shutdown.flush", outcome: "error", durationMs: clock.now() - startedAt, roomKey: room.key, error });
          return { key: room.key, status: timedOut ? "timed-out" as const : "failed" as const };
        }
      }));
      clock.clearTimeout(historyTimer);
      for (const room of activeRooms) destroyRoom(room.key);
      // The history of the last saves is what lets offline clients merge after the restart. A hung
      // disk must not outlast the shutdown time: the process then exits without the newest history.
      try {
        const remainingMs = Math.max(0, timeoutMs - (clock.now() - shutdownStartedAt));
        if (lineageWrites.size > 0) await withRoomShutdownTimeout(clock, Promise.all(lineageWrites.values()), remainingMs);
      } catch (error) {
        telemetry.event({ operation: "shutdown.lineage", outcome: "error", durationMs: clock.now() - shutdownStartedAt, error });
      }
      return {
        flushedRooms: results.filter((result) => result.status === "flushed").length,
        failedRoomKeys: results.filter((result) => result.status === "failed").map((result) => result.key),
        timedOutRoomKeys: results.filter((result) => result.status === "timed-out").map((result) => result.key),
      };
    },
  };
}

const DEFAULT_SHUTDOWN_TIMEOUT_MS = 20_000;

class SyncRoomShutdownTimeoutError extends Error {
  constructor() {
    super("SYNC_SHUTDOWN_FLUSH_TIMEOUT");
    this.name = "SyncRoomShutdownTimeoutError";
  }
}

function retryDelay(operationId: string, attempt: number, baseDelayMs: number, maxDelayMs: number): number {
  const exponential = Math.min(maxDelayMs, baseDelayMs * (2 ** (attempt - 1)));
  let hash = 0;
  for (const char of `${operationId}:${attempt}`) hash = ((hash * 31) + char.charCodeAt(0)) | 0;
  const jitter = 0.8 + ((hash >>> 0) % 401) / 1_000;
  return Math.round(exponential * jitter);
}

function waitFor(clock: SyncClock, delayMs: number): Promise<void> {
  return new Promise((resolve) => {
    clock.setTimeout(resolve, delayMs);
  });
}

/**
 * A storage timeout leaves the commit outcome unknown. The caller will therefore ask the adapter
 * to confirm the named operation and only accepts a confirmed result; it never turns this into a
 * blind retry. The original promise is deliberately observed by Promise.race so a late rejection
 * cannot become unhandled.
 */
function withPersistenceTimeout<T>(
  clock: SyncClock,
  task: Promise<T>,
  timeoutMs: number,
  onTimer: (timer: unknown | null) => void,
): Promise<T> {
  let timer: unknown = null;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = clock.setTimeout(() => reject(new SyncPersistenceTimeoutError()), timeoutMs);
    onTimer(timer);
  });
  return Promise.race([task, timeout]).finally(() => {
    if (timer != null) clock.clearTimeout(timer);
    onTimer(null);
  });
}

function withRoomShutdownTimeout<T>(clock: SyncClock, task: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: unknown = null;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = clock.setTimeout(() => reject(new SyncRoomShutdownTimeoutError()), timeoutMs);
  });
  return Promise.race([task, timeout]).finally(() => {
    if (timer != null) clock.clearTimeout(timer);
  });
}
