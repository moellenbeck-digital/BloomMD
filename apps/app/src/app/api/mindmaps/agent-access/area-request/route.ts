import { accessFor, AREA_REQUEST_TOOL, areaKey, type AgentAccess } from "@bloommd/core/agent-ledger";
import { NextResponse } from "next/server";
import { parseAreaRequestBody } from "../../../../../lib/agent-area-request";
import { resolveAgentSelf } from "../../../../../lib/agent-self";
import { createAgentTokenProposal, findPendingAgentAreaRequest, getAgentTokenRights } from "../../../../../lib/db";
import { assertRateLimit, RequestSecurityError } from "../../../../../lib/request-security";

const RANK: Record<string, number> = { kein: -1, read: 0, propose: 1, write: 2 };

/**
 * POST { area, reason, access? } → an agent token asks the workspace owner for an area (`bloommd_propose_area`, #1297).
 * The request is stored with the proposals of the token; no right changes before the owner accepts it. The answer depends on
 * the rights of the token only: it is the same for an area that has maps, one that has none and one set to `kein`, so it
 * tells nothing about hidden areas or maps (#598, #705). Asking again for an area with a pending request returns that
 * request; asking for a right the token already has stores nothing.
 */
export async function POST(request: Request) {
  const result = await resolveAgentSelf(request, { write: true });
  if (result instanceof Response) return result;
  if (!result.agent) {
    return NextResponse.json({ error: "An area request needs an access token with an agent name.", code: "AGENT_TOKEN_REQUIRED" }, { status: 400 });
  }
  const input = parseAreaRequestBody((await request.json().catch(() => null)) as unknown);
  if ("error" in input) return NextResponse.json({ error: input.error, code: "INVALID_AREA_REQUEST" }, { status: 400 });
  const { tokenId, agentName } = result.agent;
  try {
    await assertRateLimit(request, { action: "agent-area-request", identifier: tokenId, limit: 20, sourceLimit: 200, windowMs: 60 * 60 * 1000 });
  } catch (error) {
    if (error instanceof RequestSecurityError) return NextResponse.json({ error: error.message }, { status: error.status });
    throw error;
  }
  const current = accessFor(await getAgentTokenRights(tokenId, result.workspaceId), input.area);
  if (RANK[current]! >= RANK[input.access]!) {
    return NextResponse.json({ status: "already_allowed", area: input.area, access: current as AgentAccess, message: `The agent already has "${current}" in "${input.area}"; nothing was requested.` });
  }
  const pending = await findPendingAgentAreaRequest({ tokenId, workspaceId: result.workspaceId, areaKey: areaKey(input.area), tool: AREA_REQUEST_TOOL });
  if (pending) {
    return NextResponse.json({ status: "already_requested", proposalId: pending, area: input.area, message: "A request for this area is already waiting for the workspace owner." });
  }
  const proposalId = await createAgentTokenProposal({
    tokenId,
    workspaceId: result.workspaceId,
    agentName,
    tool: AREA_REQUEST_TOOL,
    filename: "",
    area: input.area,
    baseVersion: null,
    markdown: "",
    summary: `Area request: "${input.area}" (${input.access})`,
    reason: input.reason,
    requestedAccess: input.access,
  });
  return NextResponse.json(
    { status: "requested", proposalId, area: input.area, access: input.access, message: `The workspace owner was asked for "${input.area}" (${input.access}). No right has changed; ask again with bloommd_create_map once the owner accepted.` },
    { status: 201 },
  );
}
