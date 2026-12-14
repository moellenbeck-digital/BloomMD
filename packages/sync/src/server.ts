import { Hono, type Context } from "hono";
import { isKnowledgeInputError, KnowledgeNodeNotFoundError, parseKnowledgeNodeInputs, type KnowledgeNodeInput } from "@bloommd/core/knowledge";
import { cors } from "hono/cors";
import { timingSafeEqual } from "node:crypto";
import { createBunWebSocket } from "hono/bun";
import type { ServerWebSocket } from "bun";
import { createSyncTelemetry, type SyncTelemetry } from "./observability";
import { SyncNodeConflictError, SyncReadOnlyError, SyncRoomBusyError, SyncRoomCapacityError, SyncServerDrainingError, type RoomManager, type RoomShutdownResult } from "./rooms";
import { SyncDocumentNotFoundError, SyncDocumentVersionConflictError, SyncWriteForbiddenError } from "./persistence";
import { AccountQuotaExceededError, QUOTA_EXCEEDED_CODE } from "@bloommd/core/account-quota";
import type { RoomDescriptor, SyncRoom, SyncServerConfig, WebSocketData } from "./types";
import { createAccessRecheck, DEFAULT_ACCESS_RECHECK_MS } from "./access-recheck";
import { parseFile, sanitizeMarkdownFilename, verifySyncTicket } from "@bloommd/core";
import { sendSyncStep1, handleSyncMessage, isReadOnlyMessageAllowed, releaseAwarenessClients, sendAwarenessStates } from "./sync-handler";

export function isSyncTokenAuthorized(configuredApiKey: string | undefined, token: string | undefined) {
  if (!configuredApiKey) return true;
  if (!token) return false;
  const expected = Buffer.from(configuredApiKey);
  const actual = Buffer.from(token);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

export function isSyncOriginAllowed(allowedOrigins: string[] | undefined, origin: string | undefined) {
  if (!origin) return true;
  if (!allowedOrigins || allowedOrigins.length === 0) return true;
  return allowedOrigins.includes(origin);
}

function bearerToken(value: string | undefined) {
  const [scheme, token] = value?.split(/\s+/, 2) ?? [];
  return scheme?.toLowerCase() === "bearer" ? token : undefined;
}

interface InternalDocumentBody {
  filename?: string;
  newFilename?: string;
  markdown?: string;
  workspaceId?: string;
  userId?: string;
  expectedVersion?: number;
  nodeId?: string;
  expectedNodeTitle?: string;
  expectedNodeContent?: string;
  nextNodeContent?: string;
  childNodes?: Array<{
    title?: string;
    content?: string;
    kind?: string;
  }>;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function isString(value: unknown): value is string {
  return typeof value === "string";
}

function isValidExpectedVersion(value: unknown): value is number | undefined {
  return value === undefined || (typeof value === "number" && Number.isSafeInteger(value) && value >= 0);
}

/** Agent node operations, checked by the shared strict parser (fields, types, values, content). */
function parseKnowledgeNodes(value: unknown): { nodes: KnowledgeNodeInput[] } | { error: string } {
  try {
    return { nodes: parseKnowledgeNodeInputs(value) };
  } catch (error) {
    return { error: error instanceof Error ? error.message : "Invalid nodes." };
  }
}

function parseAgentChildNodes(value: unknown): Array<{
  title: string;
  content: string;
  metadata: { kind: "task" | "decision" };
}> | null {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 12) return null;
  const children: Array<{
    title: string;
    content: string;
    metadata: { kind: "task" | "decision" };
  }> = [];
  for (const child of value) {
    if (!child || typeof child !== "object") return null;
    const candidate = child as { title?: unknown; content?: unknown; kind?: unknown };
    if (
      !isNonEmptyString(candidate.title) || candidate.title.length > 240 ||
      !isString(candidate.content) || candidate.content.length > 64 * 1024 ||
      (candidate.kind !== "task" && candidate.kind !== "decision")
    ) return null;
    children.push({
      title: candidate.title.trim(),
      content: candidate.content,
      metadata: { kind: candidate.kind },
    });
  }
  return children;
}

function internalDocumentDescriptor(
  body: InternalDocumentBody,
  documentId?: string,
): RoomDescriptor | null {
  if (!isNonEmptyString(body.filename) || !isNonEmptyString(body.workspaceId) || !isNonEmptyString(body.userId)) {
    return null;
  }
  let filename: string;
  try {
    filename = sanitizeMarkdownFilename(body.filename);
  } catch {
    return null;
  }
  const key = documentId ?? `create:${body.workspaceId}:${filename.toLowerCase()}`;
  return {
    key,
    filename,
    workspaceId: body.workspaceId,
    documentId,
    userId: body.userId,
    permission: "write",
  };
}

function mutationErrorResponse(error: unknown) {
  if (error instanceof SyncServerDrainingError) {
    return { status: 503 as const, body: { error: "Sync server is draining for shutdown.", code: "SYNC_DRAINING" } };
  }
  if (error instanceof SyncReadOnlyError) {
    return { status: 403 as const, body: { error: "This document is read-only for your access.", code: "READ_ONLY" } };
  }
  if (error instanceof SyncWriteForbiddenError) {
    return { status: 403 as const, body: { error: "This document is read-only for your access.", code: "READ_ONLY" } };
  }
  if (error instanceof SyncNodeConflictError) {
    return { status: 409 as const, body: { error: "The target node changed or was removed after the agent task was created.", code: "AGENT_NODE_STALE" } };
  }
  if (error instanceof SyncRoomBusyError) {
    const code = error.reason === "degraded"
      ? "SYNC_ROOM_DEGRADED"
      : error.reason === "pending"
        ? "SYNC_ROOM_PENDING"
        : "SYNC_ROOM_ACTIVE";
    const message = error.reason === "degraded"
      ? "Document persistence needs reconciliation."
      : error.reason === "pending"
        ? "Document persistence is still pending."
        : "Document is active in another sync session.";
    return { status: 409 as const, body: { error: message, code } };
  }
  if (error instanceof AccountQuotaExceededError) {
    // 413 rather than 403: the account may write (that is what 403 TRIAL_EXPIRED says it may not),
    // this change is too large for what is left. The web app words the message in the user's language.
    return {
      status: 413 as const,
      body: { error: "The account's storage quota is reached.", code: QUOTA_EXCEEDED_CODE, usedBytes: error.usedBytes, limitBytes: error.limitBytes },
    };
  }
  if (error instanceof SyncDocumentVersionConflictError) {
    return { status: 409 as const, body: { error: "Document version changed on the server.", code: "VERSION_CONFLICT" } };
  }
  if (error instanceof SyncDocumentNotFoundError) {
    return { status: 404 as const, body: { error: "Document not found or access denied.", code: "DOCUMENT_NOT_FOUND" } };
  }
  if (error instanceof Error && error.message === "DOCUMENT_FILENAME_CONFLICT") {
    return { status: 409 as const, body: { error: "A document with this filename already exists.", code: "DOCUMENT_FILENAME_CONFLICT" } };
  }
  return { status: 503 as const, body: { error: "Document mutation service is unavailable.", code: "SYNC_MUTATION_UNAVAILABLE" } };
}

export interface SyncWebSocketState {
  roomKey: string;
  descriptor: RoomDescriptor;
  permission: "read" | "write";
  userId?: string;
  correlationId?: string;
  /**
   * Messages of one connection are processed one after the other. The authorization check before
   * each message is asynchronous; without the queue the ordinary sync step of a reconnecting client
   * could overtake its offline state and merge it silently (#261).
   */
  queue?: Promise<unknown>;
  /** When the database last confirmed the access of this connection. */
  accessConfirmedAt?: number;
}

export interface SyncServerDrainResult {
  state: "drained";
  closedClients: number;
  rooms: RoomShutdownResult;
}

/**
 * Re-checks the current database authorization for an already-open client.
 *
 * A sync ticket is intentionally short-lived, but a WebSocket can outlive a
 * workspace membership. Every client message therefore needs a fresh
 * membership check before it is applied to the room. A client that only listens
 * is covered by the periodic check (`access-recheck.ts`). Filesystem rooms have
 * no database identity and keep their connection-time permission.
 */
export async function refreshSyncClientPermission(
  roomManager: Pick<RoomManager, "authorize">,
  state: SyncWebSocketState,
): Promise<"read" | "write" | null> {
  if (!state.descriptor.workspaceId || !state.descriptor.documentId || !state.descriptor.userId) {
    return state.permission;
  }

  try {
    const currentPermission = await roomManager.authorize(state.descriptor);
    state.permission = state.descriptor.permission === "read" || currentPermission === "read" ? "read" : "write";
    return state.permission;
  } catch {
    return null;
  }
}

export type SyncMessageDisposition = "processed" | "ignored" | "revoked";

/** Bounds of what one connection may send before its room is ready (#857). */
const MAX_EARLY_MESSAGES = 1000;
const MAX_EARLY_BYTES_FACTOR = 4;

export function getSyncRoomOpenFailure(error: unknown): { code: 1012 | 1013 | 4004 | 4008; reason: "Service restarting" | "Room is busy" | "File not found" | "Room capacity reached" } {
  // Both pass: the client keeps its unsent edits and connects again. 4004 would end the connection.
  if (error instanceof SyncServerDrainingError) return { code: 1012, reason: "Service restarting" };
  if (error instanceof SyncRoomBusyError) return { code: 1013, reason: "Room is busy" };
  if (error instanceof SyncRoomCapacityError) {
    return { code: 4008, reason: "Room capacity reached" };
  }
  return { code: 4004, reason: "File not found" };
}

/** Authorizes and applies one message from an existing WebSocket client. */
export async function processSyncClientMessage(
  roomManager: Pick<RoomManager, "authorize">,
  state: SyncWebSocketState,
  room: SyncRoom,
  ws: ServerWebSocket<WebSocketData>,
  message: Uint8Array,
  maxMessageBytes: number,
  isDraining: () => boolean = () => false,
  telemetry?: SyncTelemetry,
  correlationId?: string,
): Promise<SyncMessageDisposition> {
  const startedAt = Date.now();
  function finish(disposition: SyncMessageDisposition): SyncMessageDisposition {
    telemetry?.observe("sync_message_duration_ms", Date.now() - startedAt);
    if (disposition === "processed") {
      telemetry?.increment("sync_messages_total");
      telemetry?.event({ operation: "websocket.message", outcome: "success", durationMs: Date.now() - startedAt, roomKey: room.key, correlationId });
    } else {
      telemetry?.increment("sync_messages_dropped_total");
      telemetry?.event({ operation: "websocket.message", outcome: disposition === "revoked" ? "error" : "dropped", durationMs: Date.now() - startedAt, roomKey: room.key, correlationId });
    }
    return disposition;
  }
  if (isDraining()) {
    ws.close(1012, "Service restarting");
    return finish("ignored");
  }
  const permission = await refreshSyncClientPermission(roomManager, state);
  // Authorization is asynchronous. A SIGTERM can begin draining while that check is in flight,
  // so check again immediately before a message could mutate the Y.Doc.
  if (isDraining()) {
    ws.close(1012, "Service restarting");
    return finish("ignored");
  }
  if (!permission) {
    ws.close(4003, "Access revoked");
    return finish("revoked");
  }

  if (message.length === 0) return finish("ignored");
  if (message.length > maxMessageBytes) {
    ws.close(1009, "Message too large");
    return finish("ignored");
  }
  if (permission === "read" && !isReadOnlyMessageAllowed(message)) return finish("ignored");
  if (permission === "write") room.userId = state.userId;
  handleSyncMessage(room.yDoc, message, ws, room, telemetry, correlationId);
  return finish("processed");
}

export function createSyncServer(roomManager: RoomManager, config: Pick<SyncServerConfig, "apiKey" | "syncSecret" | "internalKey" | "allowedOrigins" | "maxClientsPerRoom" | "maxMessageBytes" | "shutdownTimeoutMs" | "accessRecheckMs"> = {}) {
  const app = new Hono();
  const { upgradeWebSocket, websocket } = createBunWebSocket();
  const telemetry = roomManager.getTelemetry?.() ?? createSyncTelemetry({ write: () => undefined });

  // Map WebSocket instances to their room names (avoids overwriting ws.data)
  const wsRoomMap = new Map<ServerWebSocket<WebSocketData>, SyncWebSocketState>();
  let draining = false;
  let drainPromise: Promise<SyncServerDrainResult> | null = null;

  app.use("/*", cors({
    origin: (origin) => isSyncOriginAllowed(config.allowedOrigins, origin) ? origin : "",
  }));

  function isAuthorized(token: string | undefined) {
    return isSyncTokenAuthorized(config.apiKey, token);
  }

  function drainingResponse() {
    return { error: "Sync server is draining for shutdown.", code: "SYNC_DRAINING" };
  }

  function disconnectClient(raw: ServerWebSocket<WebSocketData>): void {
    const clientState = wsRoomMap.get(raw);
    if (!clientState) return;
    const room = roomManager.getRooms().get(clientState.roomKey);
    if (room) {
      releaseAwarenessClients(room, raw);
      roomManager.removeClient(room, raw);
      telemetry.event({ operation: "websocket.disconnect", outcome: "success", roomKey: clientState.roomKey, correlationId: clientState.correlationId });
    }
    wsRoomMap.delete(raw);
  }

  const accessRecheck = createAccessRecheck({
    intervalMs: config.accessRecheckMs ?? DEFAULT_ACCESS_RECHECK_MS,
    clients: wsRoomMap,
    authorize: (descriptor) => roomManager.authorize(descriptor),
    close: (raw, code, reason) => {
      // Out of the room first: from here on no broadcast reaches it, whenever the close completes.
      disconnectClient(raw);
      raw.close(code, reason);
    },
    telemetry,
  });

  /** Queues one message behind the earlier ones of the same connection. */
  function enqueueClientMessage(
    raw: ServerWebSocket<WebSocketData>,
    clientState: SyncWebSocketState,
    room: SyncRoom,
    message: Uint8Array,
  ): void {
    room.correlationId = clientState.correlationId;
    const previous = clientState.queue ?? Promise.resolve();
    clientState.queue = previous
      .then(() => processSyncClientMessage(
        roomManager,
        clientState,
        room,
        raw,
        message,
        config.maxMessageBytes ?? 1024 * 1024,
        () => draining,
        telemetry,
        clientState.correlationId,
      ))
      .catch((error: unknown) => {
        telemetry.increment("sync_messages_dropped_total");
        telemetry.event({ operation: "websocket.message", outcome: "error", error });
        raw.close(1011, "Sync authorization failed");
      });
  }

  async function drain(): Promise<SyncServerDrainResult> {
    if (drainPromise) return drainPromise;
    draining = true;
    accessRecheck.stop();
    roomManager.beginDrain();
    const activeClients = [...wsRoomMap.keys()];
    for (const raw of activeClients) {
      disconnectClient(raw);
      raw.close(1012, "Service restarting");
    }
    drainPromise = roomManager.shutdown({ timeoutMs: config.shutdownTimeoutMs }).then((rooms) => ({
      state: "drained" as const,
      closedClients: activeClients.length,
      rooms,
    }));
    return drainPromise;
  }

  // Health endpoint
  app.get("/health", (c) => {
    const rooms = roomManager.getRooms();
    let totalClients = 0;
    for (const room of rooms.values()) {
      totalClients += room.clients.size;
    }
    const persistenceFailures = [...rooms.values()].filter((room) => room.lastPersistError).length;
    const inFlightRoomOperations = [...rooms.values()].filter((room) => room.isPersisting).length;
    const pendingPersistenceRooms = [...rooms.values()].filter((room) => room.persistTimer).length;
    telemetry.setGauge("sync_active_rooms", rooms.size);
    telemetry.setGauge("sync_active_clients", totalClients);
    telemetry.setGauge("sync_degraded_rooms", persistenceFailures);
    telemetry.setGauge("sync_room_operations_in_flight", inFlightRoomOperations);
    telemetry.setGauge("sync_pending_persistence_rooms", pendingPersistenceRooms);
    return c.json({
      status: draining ? "draining" : persistenceFailures > 0 ? "degraded" : "ok",
      rooms: rooms.size,
      clients: totalClients,
      persistenceFailures,
      inFlightRoomOperations,
      pendingPersistenceRooms,
    });
  });

  app.get("/metrics", (c) => {
    if (!isSyncTokenAuthorized(config.syncSecret, bearerToken(c.req.header("authorization")))) {
      return c.json({ error: "Unauthorized" }, 401);
    }
    return c.body(telemetry.prometheus(), 200, { "content-type": "text/plain; version=0.0.4; charset=utf-8" });
  });

  // Traffic routers use readiness; liveness remains observable while a process drains so it can
  // finish its bounded flush instead of being killed a second time by an eager restart policy.
  app.get("/ready", (c) => {
    const hasPersistenceFailure = [...roomManager.getRooms().values()].some((room) => room.lastPersistError);
    if (draining || hasPersistenceFailure) {
      return c.json({ status: draining ? "draining" : "degraded" }, 503);
    }
    return c.json({ status: "ready" });
  });

  app.get("/internal/rooms/:roomId", (c) => {
    if (!isSyncTokenAuthorized(config.syncSecret, bearerToken(c.req.header("authorization")))) {
      return c.json({ error: "Unauthorized" }, 401);
    }
    const roomId = decodeURIComponent(c.req.param("roomId") ?? "");
    const room = roomManager.getRooms().get(roomId);
    return c.json({
      active: Boolean(room),
      clients: room?.clients.size ?? 0,
      isPersisting: room?.isPersisting ?? false,
      hasPendingPersist: Boolean(room?.persistTimer),
      degraded: Boolean(room?.lastPersistError),
      version: room?.version ?? null,
    });
  });

  app.put("/internal/documents/:documentId/snapshot", async (c) => {
    if (!isSyncTokenAuthorized(config.syncSecret, bearerToken(c.req.header("authorization")))) {
      return c.json({ error: "Unauthorized" }, 401);
    }
    if (draining) return c.json(drainingResponse(), 503);
    const documentId = decodeURIComponent(c.req.param("documentId") ?? "");
    const correlationId = telemetry.correlationId();
    const startedAt = Date.now();
    const body = await c.req.json<InternalDocumentBody>().catch(() => null);
    const descriptor = body && internalDocumentDescriptor(body, documentId);
    if (!descriptor || !isNonEmptyString(body?.markdown) || !isValidExpectedVersion(body?.expectedVersion)) {
      return c.json({ error: "filename, markdown, workspaceId, and userId are required; expectedVersion must be a non-negative integer when provided." }, 400);
    }
    try {
      const document = parseFile(descriptor.filename, body.markdown);
      const saved = await roomManager.writeDocumentSnapshot(descriptor, document, body.expectedVersion, correlationId);
      telemetry.event({ operation: "document.snapshot", outcome: "success", durationMs: Date.now() - startedAt, roomKey: descriptor.key, correlationId });
      return c.json({
        filePath: saved.filePath,
        frontmatter: saved.frontmatter,
        storage: saved.storage,
        version: saved.storage?.version ?? null,
      });
    } catch (error) {
      const response = mutationErrorResponse(error);
      telemetry.event({ operation: "document.snapshot", outcome: "error", durationMs: Date.now() - startedAt, roomKey: descriptor.key, correlationId, error });
      return c.json(response.body, response.status);
    }
  });

  // A version restored from the history (#505): the open room takes the restored document, connected
  // clients receive it as an update and the room no longer holds the state the restore replaced.
  app.post("/internal/rooms/:roomId/restore", async (c) => {
    // Unlike the other internal calls this one is never open: without a configured credential nobody passes.
    const internalCredential = config.syncSecret ?? config.internalKey;
    if (!internalCredential || !isSyncTokenAuthorized(internalCredential, bearerToken(c.req.header("authorization")))) {
      return c.json({ error: "Unauthorized" }, 401);
    }
    if (draining) return c.json(drainingResponse(), 503);
    const roomId = decodeURIComponent(c.req.param("roomId") ?? "");
    const correlationId = telemetry.correlationId();
    const startedAt = Date.now();
    const body = await c.req.json<{ filename?: unknown; markdown?: unknown }>().catch(() => null);
    if (!roomId || !body || !isNonEmptyString(body.filename) || !isNonEmptyString(body.markdown)) {
      return c.json({ error: "filename and markdown are required." }, 400);
    }
    try {
      const document = parseFile(sanitizeMarkdownFilename(body.filename), body.markdown);
      const result = await roomManager.replaceRoomDocument(roomId, document, correlationId);
      telemetry.event({ operation: "document.restore", outcome: "success", durationMs: Date.now() - startedAt, roomKey: roomId, correlationId });
      return c.json(result);
    } catch (error) {
      const response = mutationErrorResponse(error);
      telemetry.event({ operation: "document.restore", outcome: "error", durationMs: Date.now() - startedAt, roomKey: roomId, correlationId, error });
      return c.json(response.body, response.status);
    }
  });

  // Agents have a route of their own: a sync server that does not know their rules (older, or rolled back) answers 404
  // and changes nothing, instead of applying their nodes like those of a person (#636).
  const applyNodes = async (c: Context, forAgent: boolean) => {
    if (!isSyncTokenAuthorized(config.syncSecret, bearerToken(c.req.header("authorization")))) {
      return c.json({ error: "Unauthorized" }, 401);
    }
    if (draining) return c.json(drainingResponse(), 503);
    const documentId = decodeURIComponent(c.req.param("documentId") ?? "");
    const correlationId = telemetry.correlationId();
    const startedAt = Date.now();
    const body = await c.req.json<InternalDocumentBody & { nodes?: unknown; agent?: unknown }>().catch(() => null);
    const descriptor = body && internalDocumentDescriptor(body, documentId);
    if (!descriptor) return c.json({ error: "filename, workspaceId, userId and 1 to 200 valid nodes are required." }, 400);
    const agent = typeof body?.agent === "string" && body.agent.trim() ? body.agent : undefined;
    if (forAgent ? agent === undefined : body?.agent !== undefined) return c.json({ error: "`agent` belongs to the route for agents, which needs it." }, 400);
    const parsed = parseKnowledgeNodes(body?.nodes);
    if ("error" in parsed) return c.json({ error: parsed.error, code: "INVALID_NODES" }, 400);
    const { nodes } = parsed;
    try {
      const result = await roomManager.applyKnowledgeNodes(descriptor, nodes, correlationId, agent);
      telemetry.event({ operation: "document.nodes", outcome: "success", durationMs: Date.now() - startedAt, roomKey: descriptor.key, correlationId });
      return c.json({
        filePath: result.document.filePath,
        storage: result.document.storage,
        version: result.document.storage?.version ?? null,
        ids: result.ids,
        created: result.created,
        updated: result.updated,
      });
    } catch (error) {
      if (isKnowledgeInputError(error)) {
        telemetry.event({ operation: "document.nodes", outcome: "error", durationMs: Date.now() - startedAt, roomKey: descriptor.key, correlationId, error });
        // The caller decides how an unknown node id is reported: 404 for a node route, 400 for the batch route.
        if (error instanceof KnowledgeNodeNotFoundError) return c.json({ error: error.message, code: "NODE_NOT_FOUND" }, 404);
        return c.json({ error: error.message, code: "INVALID_NODES" }, 400);
      }
      const response = mutationErrorResponse(error);
      telemetry.event({ operation: "document.nodes", outcome: "error", durationMs: Date.now() - startedAt, roomKey: descriptor.key, correlationId, error });
      return c.json(response.body, response.status);
    }
  };
  app.post("/internal/documents/:documentId/nodes", (c) => applyNodes(c, false));
  app.post("/internal/documents/:documentId/agent-nodes", (c) => applyNodes(c, true));

  app.post("/internal/documents/:documentId/node-content", async (c) => {
    if (!isSyncTokenAuthorized(config.syncSecret, bearerToken(c.req.header("authorization")))) {
      return c.json({ error: "Unauthorized" }, 401);
    }
    if (draining) return c.json(drainingResponse(), 503);
    const documentId = decodeURIComponent(c.req.param("documentId") ?? "");
    const correlationId = telemetry.correlationId();
    const startedAt = Date.now();
    const body = await c.req.json<InternalDocumentBody>().catch(() => null);
    const descriptor = body && internalDocumentDescriptor(body, documentId);
    const childNodes = parseAgentChildNodes(body?.childNodes);
    if (!descriptor || !isNonEmptyString(body?.nodeId) || !isString(body?.expectedNodeTitle) || !isString(body?.expectedNodeContent) || !isString(body?.nextNodeContent) || !childNodes) {
      return c.json({ error: "filename, workspaceId, userId, nodeId, expectedNodeTitle, expectedNodeContent, nextNodeContent, and valid task or decision child nodes are required." }, 400);
    }
    try {
      const saved = await roomManager.applyNodeContent(descriptor, {
        nodeId: body.nodeId,
        expectedNodeTitle: body.expectedNodeTitle,
        expectedNodeContent: body.expectedNodeContent,
        nextNodeContent: body.nextNodeContent,
        childNodes,
      }, correlationId);
      telemetry.event({ operation: "document.node-content", outcome: "success", durationMs: Date.now() - startedAt, roomKey: descriptor.key, correlationId });
      return c.json({
        filePath: saved.filePath,
        frontmatter: saved.frontmatter,
        storage: saved.storage,
        version: saved.storage?.version ?? null,
      });
    } catch (error) {
      const response = mutationErrorResponse(error);
      telemetry.event({ operation: "document.node-content", outcome: "error", durationMs: Date.now() - startedAt, roomKey: descriptor.key, correlationId, error });
      return c.json(response.body, response.status);
    }
  });

  app.post("/internal/documents", async (c) => {
    if (!isSyncTokenAuthorized(config.syncSecret, bearerToken(c.req.header("authorization")))) {
      return c.json({ error: "Unauthorized" }, 401);
    }
    if (draining) return c.json(drainingResponse(), 503);
    const correlationId = telemetry.correlationId();
    const startedAt = Date.now();
    const body = await c.req.json<InternalDocumentBody>().catch(() => null);
    const descriptor = body && internalDocumentDescriptor(body);
    if (!descriptor || !isNonEmptyString(body?.markdown)) {
      return c.json({ error: "filename, markdown, workspaceId, and userId are required." }, 400);
    }
    try {
      const document = parseFile(descriptor.filename, body.markdown);
      const saved = await roomManager.createDocument(descriptor, document);
      telemetry.event({ operation: "document.create", outcome: "success", durationMs: Date.now() - startedAt, roomKey: descriptor.key, correlationId });
      return c.json({
        filePath: saved.filePath,
        frontmatter: saved.frontmatter,
        storage: saved.storage,
      }, 201);
    } catch (error) {
      const response = mutationErrorResponse(error);
      telemetry.event({ operation: "document.create", outcome: "error", durationMs: Date.now() - startedAt, roomKey: descriptor.key, correlationId, error });
      return c.json(response.body, response.status);
    }
  });

  app.patch("/internal/documents/:documentId", async (c) => {
    if (!isSyncTokenAuthorized(config.syncSecret, bearerToken(c.req.header("authorization")))) {
      return c.json({ error: "Unauthorized" }, 401);
    }
    if (draining) return c.json(drainingResponse(), 503);
    const documentId = decodeURIComponent(c.req.param("documentId") ?? "");
    const correlationId = telemetry.correlationId();
    const startedAt = Date.now();
    const body = await c.req.json<InternalDocumentBody>().catch(() => null);
    const descriptor = body && internalDocumentDescriptor(body, documentId);
    if (!descriptor || !isNonEmptyString(body?.newFilename) || !isValidExpectedVersion(body?.expectedVersion)) {
      return c.json({ error: "filename, newFilename, workspaceId, and userId are required; expectedVersion must be a non-negative integer when provided." }, 400);
    }
    try {
      const newFilename = sanitizeMarkdownFilename(body.newFilename);
      const renamed = await roomManager.renameDocument(descriptor, newFilename, body.expectedVersion);
      telemetry.event({ operation: "document.rename", outcome: "success", durationMs: Date.now() - startedAt, roomKey: descriptor.key, correlationId });
      return c.json({ success: true, newFilePath: renamed.filename, newFilename: renamed.filename, version: renamed.version });
    } catch (error) {
      const response = mutationErrorResponse(error);
      telemetry.event({ operation: "document.rename", outcome: "error", durationMs: Date.now() - startedAt, roomKey: descriptor.key, correlationId, error });
      return c.json(response.body, response.status);
    }
  });

  app.delete("/internal/documents/:documentId", async (c) => {
    if (!isSyncTokenAuthorized(config.syncSecret, bearerToken(c.req.header("authorization")))) {
      return c.json({ error: "Unauthorized" }, 401);
    }
    if (draining) return c.json(drainingResponse(), 503);
    const documentId = decodeURIComponent(c.req.param("documentId") ?? "");
    const correlationId = telemetry.correlationId();
    const startedAt = Date.now();
    const body = await c.req.json<InternalDocumentBody>().catch(() => null);
    const descriptor = body && internalDocumentDescriptor(body, documentId);
    if (!descriptor || !isValidExpectedVersion(body?.expectedVersion)) {
      return c.json({ error: "filename, workspaceId, and userId are required; expectedVersion must be a non-negative integer when provided." }, 400);
    }
    try {
      await roomManager.deleteDocument(descriptor, body.expectedVersion);
      telemetry.event({ operation: "document.delete", outcome: "success", durationMs: Date.now() - startedAt, roomKey: descriptor.key, correlationId });
      return c.json({ deleted: descriptor.filename });
    } catch (error) {
      const response = mutationErrorResponse(error);
      telemetry.event({ operation: "document.delete", outcome: "error", durationMs: Date.now() - startedAt, roomKey: descriptor.key, correlationId, error });
      return c.json(response.body, response.status);
    }
  });

  // WebSocket sync endpoint: /ws/:filename
  app.get(
    "/ws/:filename",
    upgradeWebSocket((c) => {
      const roomParam = decodeURIComponent(c.req.param("filename") ?? "");
      const token = c.req.query("token") ?? undefined;
      const ticket = c.req.query("ticket") ?? undefined;
      const originAllowed = isSyncOriginAllowed(config.allowedOrigins, c.req.header("origin"));
      const claims = config.syncSecret ? verifySyncTicket(ticket, config.syncSecret) : null;
      const descriptor: RoomDescriptor | null = claims && claims.documentId === roomParam
        ? {
            key: claims.documentId,
            filename: claims.filename,
            workspaceId: claims.workspaceId,
            documentId: claims.documentId,
            userId: claims.userId,
            ...(claims.tokenId ? { tokenId: claims.tokenId } : {}),
            permission: claims.permission,
          }
        : config.syncSecret
          ? null
          : { key: roomParam, filename: roomParam, permission: "write" };
      const authorized = originAllowed && descriptor !== null && (config.syncSecret ? Boolean(claims) : isAuthorized(token));

      // A client sends as soon as its socket is open, while the access check and the room load are
      // still running. Dropping that loses edits for good (#857), so it waits here for the room.
      let opening = true;
      let early: Uint8Array[] | null = [];
      let earlyBytes = 0;
      let leftWhileOpening = false;

      function holdEarlyMessage(raw: ServerWebSocket<WebSocketData>, message: Uint8Array): void {
        if (!early || !authorized) return;
        const maxMessageBytes = config.maxMessageBytes ?? 1024 * 1024;
        earlyBytes += message.length;
        const tooLarge = message.length > maxMessageBytes;
        if (tooLarge || early.length >= MAX_EARLY_MESSAGES || earlyBytes > maxMessageBytes * MAX_EARLY_BYTES_FACTOR) {
          // Closing beats dropping single messages: the client has no answer to its handshake yet,
          // so a client with an offline queue still counts its edits as unsent and brings them again.
          early = null;
          telemetry.increment("sync_messages_dropped_total");
          telemetry.event({ operation: "websocket.message", outcome: "dropped" });
          raw.close(tooLarge ? 1009 : 1013, tooLarge ? "Message too large" : "Room is still loading");
          return;
        }
        // Copied, because the runtime owns the received buffer.
        early.push(message.slice());
      }

      return {
        onOpen: async (_event, ws) => {
          const raw = ws.raw as unknown as ServerWebSocket<WebSocketData>;
          if (draining) {
            ws.close(1012, "Service restarting");
            return;
          }
          if (!authorized) {
            ws.close(4001, "Unauthorized");
            return;
          }

          try {
            if (!descriptor) throw new Error("Invalid sync ticket");
            const currentPermission = await roomManager.authorize(descriptor);
            if (draining) {
              ws.close(1012, "Service restarting");
              return;
            }
            const permission = descriptor.permission === "read" || currentPermission === "read" ? "read" : "write";
            const room = await roomManager.getOrCreateRoom(descriptor);
            if (room.clients.size >= (config.maxClientsPerRoom ?? 100)) {
              ws.close(4008, "Room capacity reached");
              return;
            }

            const correlationId = telemetry.correlationId();
            const clientState: SyncWebSocketState = { roomKey: room.key, descriptor, permission, userId: descriptor.userId, correlationId };
            roomManager.addClient(room, raw);
            wsRoomMap.set(raw, clientState);
            accessRecheck.start();
            sendSyncStep1(room.yDoc, raw);
            // Hand the newcomer the current presence, otherwise it sees an empty room until
            // somebody else happens to move.
            sendAwarenessStates(room, raw);

            telemetry.event({ operation: "websocket.connect", outcome: "success", roomKey: room.key, correlationId });

            // No await from here to the end: later messages must queue behind the early ones.
            opening = false;
            for (const message of early ?? []) enqueueClientMessage(raw, clientState, room, message);
            // A client that left meanwhile still gets its messages applied, then leaves the room.
            if (leftWhileOpening) void Promise.resolve(clientState.queue).then(() => disconnectClient(raw));
          } catch (err) {
            const failure = getSyncRoomOpenFailure(err);
            telemetry.event({ operation: "websocket.connect", outcome: "error", error: err });
            ws.close(failure.code, failure.reason);
          } finally {
            opening = false;
            early = null;
          }
        },

        onMessage: (event, ws) => {
          const raw = ws.raw as unknown as ServerWebSocket<WebSocketData>;
          const data = event.data;
          const message =
            data instanceof ArrayBuffer
              ? new Uint8Array(data)
              : data instanceof Uint8Array
              ? data
              : new Uint8Array(0);
          if (opening) {
            holdEarlyMessage(raw, message);
            return;
          }
          const clientState = wsRoomMap.get(raw);
          if (!clientState) return;
          if (draining) {
            disconnectClient(raw);
            ws.close(1012, "Service restarting");
            return;
          }

          const room = roomManager.getRooms().get(clientState.roomKey);
          if (!room) return;
          enqueueClientMessage(raw, clientState, room, message);
        },

        onClose: (_event, ws) => {
          const raw = ws.raw as unknown as ServerWebSocket<WebSocketData>;
          if (opening) {
            leftWhileOpening = true;
            return;
          }
          // Messages still waiting for their turn are applied before the room may be released.
          const queue = wsRoomMap.get(raw)?.queue;
          if (queue) void queue.then(() => disconnectClient(raw));
          else disconnectClient(raw);
        },
      };
    }),
  );

  return { app, websocket, drain, isDraining: () => draining };
}
