import { accessFor, AREA_REQUEST_TOOL, areaKey, normalizeAreaPath, outlineDiff, type AgentAccess, type OutlineChange } from "@bloommd/core/agent-ledger";
import { approvedProposalMarkdown } from "@bloommd/core/knowledge";
import { NextResponse } from "next/server";
import { isAgentTokenIdentity } from "./agent-gate";
import { carriesReviewerList, guardAgentMarkdown } from "./agent-write-guard";
import { parseFile, serializeForTransport } from "@bloommd/core/parser";
import { getApiRequestIdentity, type ApiRequestIdentity } from "./auth";
import {
  completeAgentTokenUndo,
  createAgentTokenProposal,
  finishAgentTokenProposal,
  getAgentTokenChangeForUndo,
  getAgentTokenProposal,
  getAgentTokenRights,
  getWorkspaceForUser,
  normalizeUuid,
  readCloudDocument,
  setAgentTokenRights,
  type AgentTokenProposalRecord,
  type WorkspaceRecord,
} from "./db";
import { assertRateLimit, assertSameOriginForIdentity } from "./request-security";
import { isQuotaMutationError, quotaExceededResponse } from "./account-quota";
import { createThroughSyncServer, deleteThroughSyncServer, SyncMutationError, writeThroughSyncServer } from "./sync-room-status";
import { workspaceForIdentity } from "./token-workspace";

/** A refusal with a status and a code the clients show; anything else is an internal error. */
export class AgentReviewError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly extra: Record<string, unknown> = {}) {
    super(message);
    this.name = "AgentReviewError";
  }
}

export function agentReviewErrorResponse(error: unknown, request?: Request): NextResponse | null {
  if (isQuotaMutationError(error)) return quotaExceededResponse(request, error.details.usedBytes, error.details.limitBytes);
  if (error instanceof AgentReviewError) return NextResponse.json({ error: error.message, code: error.code, ...error.extra }, { status: error.status });
  if (error instanceof SyncMutationError) {
    // A whole-map save is refused while someone has the map open (it would overwrite live edits).
    if (error.code === "SYNC_ROOM_ACTIVE" || error.code === "SYNC_ROOM_PENDING") {
      return NextResponse.json({ error: "Die Map ist gerade in BloomMD geöffnet; schließe sie auf allen Geräten und versuche es dann erneut. / The map is open in BloomMD right now; close it on all devices and try again.", code: error.code }, { status: 409 });
    }
    if (error.code === "VERSION_CONFLICT") return NextResponse.json({ error: "The map changed while the change was applied.", code: "AGENT_PROPOSAL_CONFLICT" }, { status: 409 });
    if (error.code === "DOCUMENT_FILENAME_CONFLICT") return NextResponse.json({ error: "A map with this name exists already.", code: "AGENT_PROPOSAL_CONFLICT" }, { status: 409 });
    return NextResponse.json({ error: "The change could not be applied through the sync server.", code: error.code }, { status: 503 });
  }
  return null;
}

export interface OwnerContext {
  identity: ApiRequestIdentity;
  userId: string;
  workspace: WorkspaceRecord;
  /** Who is named in the change log: the signed-in name, else the email. */
  reviewerName: string;
}

/**
 * The person (browser session or personal token) who manages agent rights in a workspace.
 * `workspaceParam` is a workspace id or "personal". Agent tokens never manage anything: they
 * must not widen their own rights.
 */
export async function agentOwnerContext(request: Request, workspaceParam: string, options: { write: boolean }): Promise<OwnerContext> {
  const identity = await getApiRequestIdentity(request);
  const userId = normalizeUuid(identity?.userId);
  if (!identity || !userId) throw new AgentReviewError(401, "UNAUTHORIZED", "A cloud session is required.");
  if (isAgentTokenIdentity(identity)) throw new AgentReviewError(403, "AGENT_FORBIDDEN", "Agent tokens cannot manage agent rights or proposals.");
  if (options.write) {
    assertSameOriginForIdentity(request, identity);
    await assertRateLimit(request, { action: "agent-rights-manage", identifier: identity.email ?? userId, limit: 120, windowMs: 60 * 60 * 1000 });
  }
  const requested = workspaceParam === "personal" ? null : workspaceParam;
  const workspace = await getWorkspaceForUser(userId, workspaceForIdentity(identity, requested));
  // Rights, proposals, the log and the undo of any change belong to the workspace owner, not to every member.
  if (workspace.role !== "owner") throw new AgentReviewError(403, "OWNER_REQUIRED", "Only workspace owners can manage agent rights and proposals.");
  return { identity, userId, workspace, reviewerName: identity.name?.trim() || identity.email || "Owner" };
}

/** An area request of an agent (`bloommd_propose_area`, #1297) lives in the proposals but changes no map. */
export function isAreaRequest(proposal: Pick<AgentTokenProposalRecord, "tool">) {
  return proposal.tool === AREA_REQUEST_TOOL;
}

const GRANTABLE: readonly AgentAccess[] = ["read", "propose", "write"];

/** What a proposal changes, as a short outline, and whether the map moved on since it was made. */
export async function describeProposal(context: OwnerContext, proposal: AgentTokenProposalRecord) {
  if (isAreaRequest(proposal)) {
    // No map is involved: the owner decides about a right for an area (agent, area, reason and requested right are in the record).
    const { proposedMarkdown: _empty, ...rest } = proposal;
    return { ...rest, kind: "area" as const, stale: false, changes: [] as OutlineChange[] };
  }
  const current = await readCloudDocument(context.userId, proposal.filename, context.workspace.id);
  const stale = proposal.baseVersion === null ? current !== null : current === null || current.version !== proposal.baseVersion;
  const { proposedMarkdown: _markdown, ...rest } = proposal;
  return { ...rest, kind: "map" as const, stale, changes: outlineDiff(current?.markdown ?? null, proposal.proposedMarkdown).slice(0, 60) as OutlineChange[] };
}

/**
 * Accepts an area request: the token gets a rule for the area with the requested right or the one the owner chose
 * (`access`), and the request is closed with the reviewer's name. Other rules of the token stay as they are; an older
 * rule for the same area is replaced. A request changes nothing before this call.
 */
async function approveAreaRequest(context: OwnerContext, proposal: AgentTokenProposalRecord, access: AgentAccess | undefined) {
  const granted = access ?? proposal.requestedAccess ?? "propose";
  if (!GRANTABLE.includes(granted)) throw new AgentReviewError(400, "INVALID_ACCESS", "The right must be read, propose or write.");
  const area = normalizeAreaPath(proposal.area);
  if (!area) throw new AgentReviewError(409, "AGENT_PROPOSAL_CONFLICT", "The area request has no valid area.");
  const current = await getAgentTokenRights(proposal.tokenId, context.workspace.id);
  const kept = Object.fromEntries(Object.entries(current.areas ?? {}).filter(([key]) => areaKey(key) !== areaKey(area)));
  await setAgentTokenRights({ userId: context.userId, workspaceId: context.workspace.id, tokenId: proposal.tokenId, rights: { access: current.access, areas: { ...kept, [area]: granted } } });
  const changeId = await finishAgentTokenProposal({ userId: context.userId, workspaceId: context.workspace.id, proposal, action: "approved", reviewerName: context.reviewerName, reason: `Area "${area}" opened for ${proposal.agentName}: ${granted}` });
  return { applied: proposal.id, changeId, area, access: granted, reviewer: context.reviewerName };
}

/**
 * Applies a proposal as the signed-in owner. When the map changed since the proposal, the owner
 * has to decide knowingly (`overwrite`): the log keeps what was replaced.
 */
export async function approveAgentTokenProposal(context: OwnerContext, proposalId: string, options: { overwrite?: boolean; access?: AgentAccess } = {}) {
  const proposal = await getAgentTokenProposal({ userId: context.userId, workspaceId: context.workspace.id, proposalId });
  if (isAreaRequest(proposal)) return approveAreaRequest(context, proposal, options.access);
  const current = await readCloudDocument(context.userId, proposal.filename, context.workspace.id);
  const changed = proposal.baseVersion === null ? current !== null : current === null || current.version !== proposal.baseVersion;
  if (changed && !options.overwrite) {
    throw new AgentReviewError(409, "AGENT_PROPOSAL_CONFLICT", `${proposal.filename} changed since the proposal was made; reject it and let the agent propose again, or apply it anyway.`, {
      changes: outlineDiff(current?.markdown ?? null, proposal.proposedMarkdown).slice(0, 60),
    });
  }
  // A change that comes without an `updatedAt` (made in the app) shows the day of the approval; a
  // proposal an agent stamped keeps its day, and an undo restores its old values as they were.
  let markdown = approvedProposalMarkdown({ tool: proposal.tool, markdown: proposal.proposedMarkdown }, current?.markdown ?? null);
  // Approving a proposal is no release (#636), also not for an undo: the same rules as for a direct write of the agent,
  // against the map as it is now.
  const gate = { tokenId: "", userId: context.userId, agentName: proposal.agentName, workspaceId: context.workspace.id, filename: proposal.filename, area: proposal.area, access: "propose" as const };
  const guarded = await guardAgentMarkdown(gate, { before: current ? serializeForTransport(parseFile(current.filename, current.markdown)) : null, markdown });
  if (!guarded.ok) throw new AgentReviewError(409, guarded.code, guarded.message);
  markdown = guarded.markdown;
  // `overwrite` of a map that was removed meanwhile creates it again.
  const saved = current
    ? await writeThroughSyncServer(current.id, { filename: current.filename, markdown, workspaceId: context.workspace.id, userId: context.userId, expectedVersion: current.version })
    : await createThroughSyncServer({ filename: proposal.filename, markdown, workspaceId: context.workspace.id, userId: context.userId });
  const changeId = await finishAgentTokenProposal({
    userId: context.userId,
    workspaceId: context.workspace.id,
    proposal,
    action: "approved",
    reviewerName: context.reviewerName,
    applied: { beforeMarkdown: current?.markdown ?? null, createdMap: !current, afterVersion: saved.storage?.version ?? saved.version },
  });
  return { applied: proposal.id, changeId, path: proposal.filename, reviewer: context.reviewerName, ...(changed ? { overwrote: current?.version ?? null } : {}) };
}

export async function rejectAgentTokenProposal(context: OwnerContext, proposalId: string, reason?: string) {
  const proposal = await getAgentTokenProposal({ userId: context.userId, workspaceId: context.workspace.id, proposalId });
  const clean = reason?.trim().slice(0, 500) || undefined;
  await finishAgentTokenProposal({ userId: context.userId, workspaceId: context.workspace.id, proposal, action: "rejected", reviewerName: context.reviewerName, reason: clean });
  return { rejected: proposal.id, reviewer: context.reviewerName, ...(clean ? { reason: clean } : {}) };
}

export type UndoActor =
  | { kind: "owner"; userId: string; name: string }
  | { kind: "agent"; userId: string; tokenId: string; agentName: string };

/**
 * Restores the state before a change, unless the map was edited since. The owner may undo any
 * change. An agent only its own direct changes and only within its rights: where it may only
 * propose, the undo becomes a proposal; where it may only read, it is refused. An agent's undo
 * brings the text back, never a release (#636).
 */
export async function undoAgentChange(workspaceId: string, changeId: string, actor: UndoActor) {
  const change = await getAgentTokenChangeForUndo(workspaceId, changeId);
  if (!change) throw new AgentReviewError(404, "CHANGE_NOT_FOUND", `Change ${changeId} was not found.`);
  if (actor.kind === "agent" && (change.tokenId !== actor.tokenId || change.origin !== "agent")) {
    throw new AgentReviewError(403, "AGENT_UNDO_FORBIDDEN", `Change ${changeId} was approved or made by someone else; only the workspace owner can undo it.`);
  }
  // A change in an area with `kein` does not exist for the agent: same answer as for an unknown id (#598).
  if (actor.kind === "agent" && accessFor(await getAgentTokenRights(actor.tokenId, workspaceId), change.area) === "kein") {
    throw new AgentReviewError(404, "CHANGE_NOT_FOUND", `Change ${changeId} was not found.`);
  }
  if (change.undoneAt) throw new AgentReviewError(409, "CHANGE_UNDONE", `Change ${changeId} was undone already.`);
  if (!change.undoable || !change.filename) throw new AgentReviewError(409, "CHANGE_NOT_UNDOABLE", `Change ${changeId} cannot be undone (only the last 300 changes keep their old state).`);
  const current = await readCloudDocument(actor.userId, change.filename, workspaceId);
  if (!current || change.afterVersion === null || current.version !== change.afterVersion) {
    throw new AgentReviewError(409, "CHANGE_EDITED_LATER", `${change.filename} was edited after change ${changeId}; undo it by hand.`);
  }
  let restored = change.beforeMarkdown;
  if (actor.kind === "agent") {
    const area = change.area;
    const access = accessFor(await getAgentTokenRights(actor.tokenId, workspaceId), area);
    if (access === "read") throw new AgentReviewError(403, "AGENT_READ_ONLY", `The agent may only read in "${area || "(top level)"}"; ask the owner to undo change ${changeId}.`, { area });
    if (change.createdMap) {
      if (access !== "propose" && carriesReviewerList(current.markdown)) throw new AgentReviewError(403, "AGENT_REVIEWERS_FORBIDDEN", "Only people delete a map with a reviewer list (`reviewers`).");
    } else {
      // The same rules as for any whole map the agent sends, judged against the map as it is now. Also for a proposal,
      // so the owner sees what an approval would store.
      const gate = { tokenId: actor.tokenId, userId: actor.userId, agentName: actor.agentName, workspaceId, filename: current.filename, area, access: "propose" as const };
      const guarded = await guardAgentMarkdown(gate, { before: serializeForTransport(parseFile(current.filename, current.markdown)), markdown: change.beforeMarkdown ?? "" });
      if (!guarded.ok) throw new AgentReviewError(guarded.status, guarded.code, guarded.message);
      restored = guarded.markdown;
    }
    if (access === "propose") {
      if (change.createdMap || change.beforeMarkdown === null) throw new AgentReviewError(403, "AGENT_WRITE_REQUIRED", `Removing a map needs the owner in "${area || "(top level)"}"; ask them to undo change ${changeId}.`, { area });
      const proposalId = await createAgentTokenProposal({ tokenId: actor.tokenId, workspaceId, agentName: actor.agentName, tool: "bloommd_undo", filename: current.filename, area, baseVersion: current.version, markdown: restored!, summary: `Undo change ${changeId}` });
      return { proposed: proposalId, changeId, path: current.filename };
    }
  }
  const input = { filename: current.filename, workspaceId, userId: actor.userId, expectedVersion: current.version };
  if (change.createdMap) await deleteThroughSyncServer(current.id, input);
  else await writeThroughSyncServer(current.id, { ...input, markdown: restored ?? "" });
  await completeAgentTokenUndo({
    workspaceId,
    changeId,
    tokenId: change.tokenId,
    agentName: change.agentName,
    filename: current.filename,
    area: change.area,
    byName: actor.kind === "owner" ? actor.name : actor.agentName,
    byUserId: actor.kind === "owner" ? actor.userId : null,
    byAgent: actor.kind === "agent",
  });
  return { undone: changeId, path: current.filename };
}
