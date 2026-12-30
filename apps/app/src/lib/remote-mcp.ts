import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCloudSemanticBackend } from "@bloommd/wiki-cli/cloud-semantic";
import { knowledgeServerOptions } from "@bloommd/wiki-cli/knowledge-mcp";
import { KnowledgeService } from "@bloommd/wiki-cli/knowledge-service";
import { CloudKnowledgeStore } from "@bloommd/wiki-cli/knowledge-store";
import { handleMcpMessage, MAX_MCP_FRAME_BYTES, type McpServerOptions } from "@bloommd/wiki-cli/mcp";
import { isAgentTokenIdentity } from "./agent-gate";
import { getApiRequestIdentity, type ApiRequestIdentity } from "./auth";
import { getAgentTokenRights, getWorkspaceForUser } from "./db";
import { assertRateLimit, assertRequestSize, RateLimitError, RequestSecurityError } from "./request-security";
import { workspaceForIdentity } from "./token-workspace";

/**
 * The remote MCP server of the cloud (#1301): the tools of the local knowledge MCP (`agent mcp --cloud`) over
 * Streamable HTTP, stateless. One POST carries one JSON-RPC message (or a batch) and is answered as
 * `application/json`; there are no sessions and no SSE stream.
 *
 * Nothing of the tool logic lives here. Every request builds a `KnowledgeService` on a `CloudKnowledgeStore`
 * that calls this app's own REST API with the caller's token and workspace, so rights, proposals and the
 * change log are enforced by the server exactly as for REST.
 */

export const REMOTE_MCP_RATE_LIMIT_ENV = "BLOOMMD_MCP_RATE_LIMIT";
export const REMOTE_MCP_MAX_RESPONSE_ENV = "BLOOMMD_MCP_MAX_RESPONSE_BYTES";
export const REMOTE_MCP_SELF_URL_ENV = "BLOOMMD_MCP_SELF_URL";
export const REMOTE_MCP_STATE_DIR_ENV = "BLOOMMD_MCP_STATE_DIR";
export const REMOTE_MCP_DEFAULT_RATE_LIMIT = 60;
export const REMOTE_MCP_RATE_WINDOW_MS = 60_000;
export const REMOTE_MCP_DEFAULT_MAX_RESPONSE_BYTES = 512 * 1024;

export interface RemoteMcpSettings {
  /** Requests per token and minute. */
  rateLimit: number;
  /** Largest answer (the JSON-RPC reply of a tool call, in bytes). */
  maxResponseBytes: number;
}

function positiveInteger(value: string | undefined, fallback: number): number {
  const parsed = Number(value?.trim());
  return Number.isInteger(parsed) && parsed >= 1 ? parsed : fallback;
}

export function remoteMcpSettings(env: Record<string, string | undefined> = process.env): RemoteMcpSettings {
  return {
    rateLimit: positiveInteger(env[REMOTE_MCP_RATE_LIMIT_ENV], REMOTE_MCP_DEFAULT_RATE_LIMIT),
    maxResponseBytes: positiveInteger(env[REMOTE_MCP_MAX_RESPONSE_ENV], REMOTE_MCP_DEFAULT_MAX_RESPONSE_BYTES),
  };
}

const NO_STORE = { "Cache-Control": "no-store, max-age=0" };

function refusal(status: number, error: string, headers: Record<string, string> = {}): Response {
  return Response.json({ error }, { status, headers: { ...NO_STORE, ...headers } });
}

/** A JSON-RPC error answer with an HTTP status, for what cannot be read as a message at all. */
function rpcRefusal(status: number, code: number, message: string): Response {
  return Response.json({ jsonrpc: "2.0", id: null, error: { code, message } }, { status, headers: NO_STORE });
}

/** GET (SSE stream) and DELETE (end of a session) do not exist on this server: it is stateless. */
export function remoteMcpMethodNotAllowed(): Response {
  return refusal(405, "Dieser MCP-Server ist zustandslos: nur POST mit einer JSON-RPC-Nachricht. · This MCP server is stateless: POST with a JSON-RPC message only.", { Allow: "POST" });
}

export const TOO_LARGE_HINT =
  "Bitte enger suchen oder lesen: bloommd_search mit area, tag, status oder einer genaueren Frage, statt einer ganzen Map einzelne Knoten mit bloommd_get_node. · " +
  "Please narrow the search or the read: bloommd_search with area, tag, status or a more specific query, and single nodes with bloommd_get_node instead of a whole map.";

export function tooLargeMessage(bytes: number, maxBytes: number): string {
  const kib = (value: number) => (value >= 1024 ? `${(value / 1024).toFixed(1)} KiB` : `${value} Bytes`);
  return `Die Antwort ist zu groß (${kib(bytes)}, erlaubt sind ${kib(maxBytes)}); es wurden keine Daten ausgeliefert. · The answer is too large (${kib(bytes)}, ${kib(maxBytes)} allowed); no data was returned. ${TOO_LARGE_HINT}`;
}

type JsonRpcMessage = { jsonrpc: "2.0"; id?: number | string; method: string; params?: Record<string, unknown> };
type JsonRpcReply = Record<string, unknown>;

function isRequestMessage(value: unknown): value is JsonRpcMessage {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value) && (value as { jsonrpc?: unknown }).jsonrpc === "2.0" && typeof (value as { method?: unknown }).method === "string";
}

/** A message of the client that answers something: nothing for this stateless server to do. */
function isClientResponse(value: unknown): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return record.method === undefined && record.id !== undefined && ("result" in record || "error" in record);
}

/**
 * A tool answer above the limit becomes a tool error with a hint instead of the data. Only tool calls are
 * measured: `initialize` and `tools/list` are small and fixed.
 */
export function limitReply(message: JsonRpcMessage, reply: JsonRpcReply, maxBytes: number): JsonRpcReply {
  if (message.method !== "tools/call") return reply;
  const result = reply.result as { isError?: boolean } | undefined;
  if (!result || result.isError) return reply;
  const bytes = Buffer.byteLength(JSON.stringify(reply), "utf8");
  if (bytes <= maxBytes) return reply;
  return { jsonrpc: "2.0", id: reply.id, result: { isError: true, content: [{ type: "text", text: tooLargeMessage(bytes, maxBytes) }] } };
}

async function answer(options: McpServerOptions, message: JsonRpcMessage, maxBytes: number): Promise<JsonRpcReply | null> {
  let reply: JsonRpcReply | null = null;
  await handleMcpMessage(options, message, (value) => {
    reply = value;
  });
  return reply ? limitReply(message, reply, maxBytes) : null;
}

/** One JSON-RPC message or a batch to the HTTP answer: 200 with JSON, 202 without a body for notifications. */
export async function respondToJsonRpc(options: McpServerOptions, payload: unknown, maxBytes: number): Promise<Response> {
  if (Array.isArray(payload)) {
    if (payload.length === 0) return rpcRefusal(400, -32600, "Invalid Request: empty batch.");
    const replies: JsonRpcReply[] = [];
    for (const item of payload) {
      if (isClientResponse(item)) continue;
      if (!isRequestMessage(item)) {
        replies.push({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid Request" } });
        continue;
      }
      const reply = await answer(options, item, maxBytes);
      if (reply) replies.push(reply);
    }
    return replies.length ? Response.json(replies, { headers: NO_STORE }) : new Response(null, { status: 202, headers: NO_STORE });
  }
  if (isClientResponse(payload)) return new Response(null, { status: 202, headers: NO_STORE });
  if (!isRequestMessage(payload)) return rpcRefusal(400, -32600, "Invalid Request");
  const reply = await answer(options, payload, maxBytes);
  return reply ? Response.json(reply, { headers: NO_STORE }) : new Response(null, { status: 202, headers: NO_STORE });
}

/** Rights of a token with `kein` as default and in every area: nothing it could do here. */
export function hasNoRightAnywhere(rights: { access: string; areas?: Record<string, string> }): boolean {
  return rights.access === "kein" && Object.values(rights.areas ?? {}).every((access) => access === "kein");
}

export interface RemoteMcpDeps {
  settings: () => RemoteMcpSettings;
  identity: (request: Request) => Promise<ApiRequestIdentity | null>;
  rateLimit: (request: Request, tokenId: string, settings: RemoteMcpSettings) => Promise<void>;
  /** The workspace the request works in; throws "Workspace not found or access denied." for a foreign one. */
  workspace: (identity: ApiRequestIdentity, requested: string | null) => Promise<{ id: string }>;
  rights: (tokenId: string, workspaceId: string) => Promise<{ access: string; areas?: Record<string, string> }>;
  /** The MCP server of this request, on the caller's token and workspace. */
  server: (input: { request: Request; token: string; workspaceId: string; agentName: string; tokenId: string }) => McpServerOptions;
}

/** Where the own REST API listens, for the calls of the tools: configured, else the port of this process, else the request's origin. */
export function selfUrl(request: Request, env: Record<string, string | undefined> = process.env): string {
  const configured = env[REMOTE_MCP_SELF_URL_ENV]?.trim();
  if (configured) return configured;
  const port = env.PORT?.trim();
  if (port) return `http://127.0.0.1:${port}`;
  return new URL(request.url).origin;
}

/**
 * The state folder of the knowledge service (own one per token and workspace, so tokens never share files).
 * In the cloud mode nothing authoritative lives there: rights, proposals and the log are on the server.
 */
export function remoteMcpStateDir(tokenId: string, workspaceId: string, env: Record<string, string | undefined> = process.env): string {
  const base = env[REMOTE_MCP_STATE_DIR_ENV]?.trim() || join(tmpdir(), "bloommd-remote-mcp");
  const token = createHash("sha256").update(tokenId).digest("hex").slice(0, 32);
  return join(base, token, workspaceId.replace(/[^A-Za-z0-9-]/g, "_"));
}

export const remoteMcpDefaultDeps: RemoteMcpDeps = {
  settings: () => remoteMcpSettings(),
  identity: (request) => getApiRequestIdentity(request),
  rateLimit: (request, tokenId, settings) =>
    assertRateLimit(request, {
      action: "remote-mcp",
      identifier: tokenId,
      limit: settings.rateLimit,
      // A shared address (office, one agent host with several tokens) needs more room than one token.
      sourceLimit: settings.rateLimit * 20,
      windowMs: REMOTE_MCP_RATE_WINDOW_MS,
    }),
  workspace: (identity, requested) => getWorkspaceForUser(identity.userId!, workspaceForIdentity(identity, requested)),
  rights: (tokenId, workspaceId) => getAgentTokenRights(tokenId, workspaceId),
  server: ({ request, token, workspaceId, agentName, tokenId }) => {
    const options = { url: selfUrl(request), token, workspaceId };
    const service = new KnowledgeService(new CloudKnowledgeStore({ ...options, stateDir: remoteMcpStateDir(tokenId, workspaceId) }), agentName, { semantic: createCloudSemanticBackend(options) });
    return knowledgeServerOptions({ cloud: service }, process.env.BLOOMMD_RELEASE_VERSION?.trim() || "remote");
  },
};

const REALM = 'Bearer realm="BloomMD Remote MCP"';
const unauthorized = (detail: string) => refusal(401, detail, { "WWW-Authenticate": REALM });

export async function handleRemoteMcpRequest(request: Request, deps: RemoteMcpDeps = remoteMcpDefaultDeps): Promise<Response> {
  const authorization = request.headers.get("Authorization") ?? "";
  const token = /^Bearer\s+(.+)$/i.exec(authorization)?.[1]?.trim();
  if (!token) return unauthorized("Es fehlt ein Agent-Token: Authorization: Bearer <Agent-Token>. · An agent token is missing: Authorization: Bearer <agent token>.");

  const identity = await deps.identity(request);
  // A bearer value that is no access token never counts as a session or key: only the token is accepted here.
  if (!identity || identity.authKind !== "access-token") return unauthorized("Das Token ist ungültig, widerrufen oder abgelaufen. · The token is invalid, revoked or expired.");
  if (!isAgentTokenIdentity(identity)) return refusal(403, "Dieser Zugang nimmt nur Agent-Tokens an. · This endpoint accepts agent tokens only.");

  const settings = deps.settings();
  try {
    await deps.rateLimit(request, identity.tokenId, settings);
  } catch (error) {
    if (error instanceof RateLimitError) return refusal(429, `Zu viele Anfragen (höchstens ${settings.rateLimit} pro Minute und Token). · Too many requests (at most ${settings.rateLimit} per minute and token).`, { "Retry-After": String(error.retryAfterSeconds) });
    throw error;
  }

  let workspace: { id: string };
  try {
    workspace = await deps.workspace(identity, request.headers.get("X-BloomMD-Workspace-ID")?.trim() || null);
  } catch (error) {
    if (error instanceof Error && error.message === "Workspace not found or access denied.") return refusal(403, "Der Workspace gehört nicht zu diesem Token. · The workspace is not available to this token.");
    throw error;
  }
  if (hasNoRightAnywhere(await deps.rights(identity.tokenId, workspace.id))) {
    return refusal(403, "Dieses Token hat in diesem Workspace nirgends ein Recht (kein). · This token has no right anywhere in this workspace (kein).");
  }

  let payload: unknown;
  try {
    assertRequestSize(request, MAX_MCP_FRAME_BYTES);
    const text = await request.text();
    if (Buffer.byteLength(text, "utf8") > MAX_MCP_FRAME_BYTES) throw new RequestSecurityError("Request body is too large.", 413);
    payload = JSON.parse(text);
  } catch (error) {
    if (error instanceof RequestSecurityError) return rpcRefusal(error.status, -32600, error.message);
    return rpcRefusal(400, -32700, "Parse error");
  }

  const options = deps.server({ request, token, workspaceId: workspace.id, agentName: identity.agentName, tokenId: identity.tokenId });
  return respondToJsonRpc(options, payload, settings.maxResponseBytes);
}
