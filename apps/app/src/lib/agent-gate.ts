import { accessFor, allowedAreasOf, AREA_REQUEST_TOOL, cloudAreaOf, hasAreaRule, type CloudAccess, type CloudAccessConfig } from "@bloommd/core/agent-ledger";
import { normalizeMarkdownFilename } from "@bloommd/core/paths";
import { NextResponse } from "next/server";
import type { ApiRequestIdentity } from "./auth";
import { getAgentTokenRights } from "./db";

/**
 * Server-side rights of agent tokens (access tokens with an agent name). The map routes ask for
 * the right of the calling token before they change anything, so a modified client gains nothing:
 * `read` is refused, `propose` stores a proposal for the workspace owner, `write` changes the map.
 * `kein` (#598) is no access at all: the map does not exist for the token, see `withAgentReadLimit`.
 * Sessions and tokens without an agent name act as their owner and are not limited here.
 */
export interface AgentGate {
  tokenId: string;
  userId: string;
  agentName: string;
  workspaceId: string;
  filename: string;
  /** The area of the map, derived from its file name ("Learnings/dev-team"). */
  area: string;
  access: CloudAccess;
  /** The rights the access was read from; tells an own rule `kein` from the default `kein` (#1297). */
  rights?: CloudAccessConfig;
}

/** What the agent says about a change; only informational, it never decides about rights. */
export interface AgentChangeMeta {
  tool?: string;
  reason?: string;
  source?: string;
  summary?: string;
}

export function isAgentTokenIdentity(identity: ApiRequestIdentity): identity is ApiRequestIdentity & { tokenId: string; userId: string; agentName: string } {
  return identity.authKind === "access-token" && Boolean(identity.agentName && identity.tokenId && identity.userId);
}

/**
 * The right of the calling agent token for a map, read from the database on every call; null for
 * everyone else. Without a workspace no right can be looked up: an agent token then gets `kein` (E4 = V2, #705).
 */
export async function agentGate(identity: ApiRequestIdentity, workspaceId: string | undefined, filename: string): Promise<AgentGate | null> {
  if (!isAgentTokenIdentity(identity)) return null;
  const area = cloudAreaOf(filename);
  if (!workspaceId) return { tokenId: identity.tokenId, userId: identity.userId, agentName: identity.agentName, workspaceId: "", filename, area, access: "kein" };
  const rights = await getAgentTokenRights(identity.tokenId, workspaceId);
  return { tokenId: identity.tokenId, userId: identity.userId, agentName: identity.agentName, workspaceId, filename, area, access: accessFor(rights, area), rights };
}

/**
 * The read limit of an agent token (#598), the one check before every read. A map in an area with `kein`
 * is hidden completely: it is missing from the list and every read, history and share-link lookup
 * answers exactly like a name that never existed (same status, same text, no area or agent field).
 * The rights are read from the database once per request, the file name of the stored map decides the area.
 * Everyone else (sessions, tokens without an agent name) is not limited.
 */
export async function agentReadScope(identity: ApiRequestIdentity, workspaceId: string | undefined): Promise<((filename: string) => boolean) | null> {
  if (!isAgentTokenIdentity(identity) || !workspaceId) return null;
  const mayReadArea = await agentAreaReadScope(identity.tokenId, workspaceId);
  return (filename) => mayReadArea(cloudAreaOf(filename));
}

/** The same limit for things that carry an area but no file name (the change log of an agent token). */
export async function agentAreaReadScope(tokenId: string, workspaceId: string): Promise<(area: string) => boolean> {
  const rights = await getAgentTokenRights(tokenId, workspaceId);
  return (area) => accessFor(rights, area) !== "kein";
}

/** The parts of a cloud storage the read limit wraps. */
export interface ReadLimitedStorage {
  list(): Promise<Array<{ filename: string }>>;
  read(filename: string): Promise<{ filePath: string }>;
  readMany?(filenames: readonly string[]): Promise<Array<{ filePath: string } | null>>;
  history(filename: string): Promise<unknown[]>;
  readRevision(filename: string, revisionId: string): Promise<string | null>;
}

/**
 * The storage of an agent token with the read limit applied: hidden maps are missing from `list`,
 * `read` throws what it throws for a map that does not exist, and the history of a hidden map is
 * as empty as the history of a name that never existed. Every route reads through the storage, so
 * no route has its own rule and none can forget it.
 */
export async function withAgentReadLimit<T extends ReadLimitedStorage>(store: T, identity: ApiRequestIdentity, workspaceId: string | undefined): Promise<T> {
  const mayRead = await agentReadScope(identity, workspaceId);
  if (!mayRead) return store;
  return {
    ...store,
    async list() {
      return (await store.list()).filter((entry) => mayRead(entry.filename));
    },
    async read(filename: string) {
      const doc = await store.read(filename);
      if (!mayRead(doc.filePath)) throw new Error("Document not found.");
      return doc;
    },
    // The same rule per map as `read`: judged by the stored file name after it was read; a hidden map is `null`, like a missing one.
    ...(store.readMany ? { async readMany(filenames: readonly string[]) {
      return (await store.readMany!(filenames)).map((doc) => (doc && mayRead(doc.filePath) ? doc : null));
    } } : {}),
    async history(filename: string) {
      return mayRead(normalizeMarkdownFilename(filename)) ? store.history(filename) : [];
    },
    async readRevision(filename: string, revisionId: string) {
      return mayRead(normalizeMarkdownFilename(filename)) ? store.readRevision(filename, revisionId) : null;
    },
  } as T;
}

const clip = (value: unknown, max: number) => (typeof value === "string" && value.trim() ? value.trim().slice(0, max) : undefined);

export function readAgentMeta(value: unknown): AgentChangeMeta {
  const body = (typeof value === "object" && value !== null ? value : {}) as Record<string, unknown>;
  return { tool: clip(body.tool, 80), reason: clip(body.reason, 500), source: clip(body.source, 500), summary: clip(body.summary, 300) };
}

function areaLabel(area: string) {
  return area || "(top level)";
}

function denied(gate: AgentGate, message: string, code: string) {
  return NextResponse.json({ error: message, code, area: gate.area, access: gate.access, agent: gate.agentName }, { status: 403 });
}

/** The agent may only read in this area: the change is refused. */
export function agentReadOnlyResponse(gate: AgentGate) {
  return denied(gate, `The agent "${gate.agentName}" may only read in "${areaLabel(gate.area)}". Ask the workspace owner to allow proposals or writing there.`, "AGENT_READ_ONLY");
}

/**
 * An agent with `kein` for the area of a new or renamed map. The answer depends on the rights of the token only, never on
 * maps that exist (#598, #705): without an own rule for the area (the default `kein` applies) the area does not exist for
 * the agent (404 AREA_UNKNOWN, with a hint to ask for it); with an explicit `kein` it is refused (403 AGENT_NO_ACCESS).
 * Neither names an existing map or a hidden area; `allowedAreas` lists the own rules other than `kein`.
 */
export function agentNoAccessResponse(gate: AgentGate) {
  const allowedAreas = gate.rights ? allowedAreasOf(gate.rights) : [];
  if (gate.rights && !hasAreaRule(gate.rights, gate.area)) {
    const label = areaLabel(gate.area);
    return NextResponse.json(
      { error: `Bereich „${label}“ existiert für dich nicht / The area "${label}" does not exist for you. Use one of allowedAreas, or ask the workspace owner for this area with ${AREA_REQUEST_TOOL}.`, code: "AREA_UNKNOWN", allowedAreas },
      { status: 404 },
    );
  }
  return NextResponse.json({ error: `The agent "${gate.agentName}" has no access to this area.`, code: "AGENT_NO_ACCESS", allowedAreas }, { status: 403 });
}

/**
 * A new map of an agent token whose name is taken in the area (#1310): instead of a silent copy with a suffix, the agent
 * gets a conflict and extends the existing map (append / PUT). `filePath` is left out when the existing map is hidden from the token.
 */
export function agentMapExistsResponse(filePath?: string) {
  return NextResponse.json(
    {
      error: "A map with this name exists already. Extend the existing map instead (agent append / PUT) / Vorhandene Karte ergänzen (agent append / PUT).",
      code: "MAP_EXISTS",
      ...(filePath ? { filePath } : {}),
      hint: "vorhandene Karte ergänzen (agent append / PUT)",
    },
    { status: 409 },
  );
}

/** Actions that cannot be proposed (rename, delete, share links) need the write right. */
export function agentWriteRequiredResponse(gate: AgentGate, action: string) {
  return denied(gate, `The agent "${gate.agentName}" may ${gate.access === "read" ? "only read" : "only propose changes"} in "${areaLabel(gate.area)}"; ${action} needs the right to write there. Ask the workspace owner.`, "AGENT_WRITE_REQUIRED");
}
