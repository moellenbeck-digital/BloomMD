export interface SyncRoomStatus {
  active: boolean;
  clients: number;
  isPersisting: boolean;
  hasPendingPersist: boolean;
  degraded: boolean;
  version: number | null;
}

export interface SyncRoomSaveResult {
  filePath: string;
  frontmatter: Record<string, unknown>;
  storage?: {
    mode: "database";
    documentId: string;
    workspaceId: string;
    version: number;
  };
  version: number | null;
}

export class SyncMutationError extends Error {
  constructor(readonly code: string, readonly status: number, message: string, readonly details: { usedBytes?: number; limitBytes?: number } = {}) {
    super(message);
    this.name = "SyncMutationError";
  }
}


type SyncRoomStatusEnv = Record<string, string | undefined>;

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

function syncHttpUrl(value: string) {
  const url = new URL(value);
  if (url.protocol === "wss:") url.protocol = "https:";
  if (url.protocol === "ws:") url.protocol = "http:";
  return url;
}

function buildSyncMutationUrl(syncUrl: string, path: string) {
  const url = syncHttpUrl(syncUrl);
  url.pathname = `${url.pathname.replace(/\/$/, "")}${path}`;
  url.search = "";
  return url.toString();
}

interface SyncMutationEnv extends SyncRoomStatusEnv {
  BLOOMMD_SYNC_SECRET?: string;
  /** Credential of the restore call for the folder setup, which has no shared secret (#505). */
  SYNC_INTERNAL_KEY?: string;
  /** Server-only override for container/private network access to Sync. */
  BLOOMMD_SYNC_INTERNAL_URL?: string;
}

function internalSyncUrl(env: SyncMutationEnv) {
  return env.BLOOMMD_SYNC_INTERNAL_URL ?? env.NEXT_PUBLIC_SYNC_URL;
}

interface SyncDocumentInput {
  filename: string;
  workspaceId: string;
  userId: string;
  markdown?: string;
  newFilename?: string;
  expectedVersion?: number;
}

interface SyncNodeContentInput extends SyncDocumentInput {
  nodeId: string;
  expectedNodeTitle: string;
  expectedNodeContent: string;
  nextNodeContent: string;
  childNodes?: Array<{
    title: string;
    content: string;
    kind: "task" | "decision";
  }>;
}

async function requestSyncMutation<T>(
  path: string,
  method: "POST" | "PUT" | "PATCH" | "DELETE",
  input: SyncDocumentInput,
  env: SyncMutationEnv,
  fetcher: FetchLike,
): Promise<T> {
  const syncUrl = internalSyncUrl(env);
  const secret = env.BLOOMMD_SYNC_SECRET;
  if (!syncUrl || !secret) {
    throw new SyncMutationError("SYNC_MUTATION_UNAVAILABLE", 503, "Sync mutation service is not configured.");
  }
  const response = await fetcher(buildSyncMutationUrl(syncUrl, path), {
    method,
    cache: "no-store",
    headers: {
      Authorization: `Bearer ${secret}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(input),
    signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) {
    const payload = await response.json().catch(() => null) as { code?: string; error?: string; usedBytes?: number; limitBytes?: number } | null;
    throw new SyncMutationError(
      payload?.code ?? "SYNC_MUTATION_UNAVAILABLE",
      response.status,
      payload?.error ?? `Sync mutation failed with ${response.status}.`,
      typeof payload?.usedBytes === "number" && typeof payload?.limitBytes === "number"
        ? { usedBytes: payload.usedBytes, limitBytes: payload.limitBytes }
        : {},
    );
  }
  return response.json() as Promise<T>;
}

export function buildSyncRoomStatusUrl(syncUrl: string, roomId: string) {
  const url = syncHttpUrl(syncUrl);
  url.pathname = `${url.pathname.replace(/\/$/, "")}/internal/rooms/${encodeURIComponent(roomId)}`;
  url.search = "";
  return url.toString();
}

export async function fetchSyncRoomStatus(
  roomId: string,
  env: SyncRoomStatusEnv = process.env as SyncRoomStatusEnv,
  fetcher: FetchLike = fetch,
): Promise<SyncRoomStatus | null> {
  const syncUrl = internalSyncUrl(env);
  const secret = env.BLOOMMD_SYNC_SECRET;
  if (!syncUrl || !secret) return null;

  const response = await fetcher(buildSyncRoomStatusUrl(syncUrl, roomId), {
    cache: "no-store",
    headers: { Authorization: `Bearer ${secret}` },
    signal: AbortSignal.timeout(1500),
  });
  if (!response.ok) throw new Error(`Sync room status failed with ${response.status}.`);
  return response.json() as Promise<SyncRoomStatus>;
}

export async function isSyncRoomActive(
  roomId: string,
  env: SyncRoomStatusEnv = process.env as SyncRoomStatusEnv,
  fetcher: FetchLike = fetch,
) {
  const status = await fetchSyncRoomStatus(roomId, env, fetcher);
  return status?.active === true;
}

/**
 * Tells the sync server that a note of the local folder was restored from its version history (#505):
 * an open room for it takes the restored document, connected clients receive it, and the room can no
 * longer write its old state over the restored file. The call is always authenticated: with the shared
 * secret, or in the folder setup with `SYNC_INTERNAL_KEY`. Resolves to null when no sync server or no
 * credential is configured (then nothing was told to the sync server).
 */
export async function restoreRoomThroughSyncServer(
  roomId: string,
  input: { filename: string; markdown: string },
  env: SyncMutationEnv = process.env as SyncMutationEnv,
  fetcher: FetchLike = fetch,
): Promise<{ replaced: boolean; clients: number } | null> {
  const syncUrl = internalSyncUrl(env);
  const credential = env.BLOOMMD_SYNC_SECRET || env.SYNC_INTERNAL_KEY;
  if (!syncUrl || !credential) return null;
  // No open room holds a state that could overwrite the restored file: there is nothing to tell the
  // sync server, and what it would answer must not decide whether the restore worked (#562). Any
  // answer but a clear "no room" goes on to the restore call below.
  if (await isRoomClosed(syncUrl, roomId, credential, fetcher)) return { replaced: false, clients: 0 };
  const url = new URL(buildSyncMutationUrl(syncUrl, `/internal/rooms/${encodeURIComponent(roomId)}/restore`));
  const response = await fetcher(url.toString(), {
    method: "POST",
    cache: "no-store",
    headers: {
      Authorization: `Bearer ${credential}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(input),
    signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) {
    const payload = await response.json().catch(() => null) as { code?: string; error?: string } | null;
    throw new SyncMutationError(payload?.code ?? "SYNC_MUTATION_UNAVAILABLE", response.status, payload?.error ?? `Sync restore failed with ${response.status}.`);
  }
  return response.json() as Promise<{ replaced: boolean; clients: number }>;
}

async function isRoomClosed(syncUrl: string, roomId: string, credential: string, fetcher: FetchLike) {
  try {
    const response = await fetcher(buildSyncRoomStatusUrl(syncUrl, roomId), {
      cache: "no-store",
      headers: { Authorization: `Bearer ${credential}` },
      signal: AbortSignal.timeout(1500),
    });
    if (!response.ok) return false;
    const status = await response.json().catch(() => null) as { active?: unknown } | null;
    return status?.active === false;
  } catch {
    return false;
  }
}

export async function writeThroughSyncServer(
  documentId: string,
  input: SyncDocumentInput,
  env: SyncMutationEnv = process.env as SyncMutationEnv,
  fetcher: FetchLike = fetch,
): Promise<SyncRoomSaveResult> {
  return requestSyncMutation<SyncRoomSaveResult>(
    `/internal/documents/${encodeURIComponent(documentId)}/snapshot`,
    "PUT",
    input,
    env,
    fetcher,
  );
}

export async function applyNodeContentThroughSyncServer(
  documentId: string,
  input: SyncNodeContentInput,
  env: SyncMutationEnv = process.env as SyncMutationEnv,
  fetcher: FetchLike = fetch,
): Promise<SyncRoomSaveResult> {
  return requestSyncMutation<SyncRoomSaveResult>(
    `/internal/documents/${encodeURIComponent(documentId)}/node-content`,
    "POST",
    input,
    env,
    fetcher,
  );
}

export interface SyncKnowledgeNodesResult {
  filePath: string;
  storage?: SyncRoomSaveResult["storage"];
  version: number | null;
  ids: Record<string, string>;
  created: string[];
  updated: string[];
}

/** Agent node operations, merged into the live document even while it is being edited. */
export async function applyKnowledgeNodesThroughSyncServer(
  documentId: string,
  input: SyncDocumentInput & { nodes: unknown[]; agent?: string },
  env: SyncMutationEnv = process.env as SyncMutationEnv,
  fetcher: FetchLike = fetch,
): Promise<SyncKnowledgeNodesResult> {
  return requestSyncMutation<SyncKnowledgeNodesResult>(
    `/internal/documents/${encodeURIComponent(documentId)}/${input.agent ? "agent-nodes" : "nodes"}`,
    "POST",
    input,
    env,
    fetcher,
  );
}

export async function createThroughSyncServer(
  input: SyncDocumentInput,
  env: SyncMutationEnv = process.env as SyncMutationEnv,
  fetcher: FetchLike = fetch,
): Promise<SyncRoomSaveResult> {
  return requestSyncMutation<SyncRoomSaveResult>("/internal/documents", "POST", input, env, fetcher);
}

export async function renameThroughSyncServer(
  documentId: string,
  input: SyncDocumentInput,
  env: SyncMutationEnv = process.env as SyncMutationEnv,
  fetcher: FetchLike = fetch,
): Promise<{ success: true; newFilePath: string; newFilename: string; version: number }> {
  return requestSyncMutation("/internal/documents/" + encodeURIComponent(documentId), "PATCH", input, env, fetcher);
}

export async function deleteThroughSyncServer(
  documentId: string,
  input: SyncDocumentInput,
  env: SyncMutationEnv = process.env as SyncMutationEnv,
  fetcher: FetchLike = fetch,
): Promise<{ deleted: string }> {
  return requestSyncMutation("/internal/documents/" + encodeURIComponent(documentId), "DELETE", input, env, fetcher);
}
