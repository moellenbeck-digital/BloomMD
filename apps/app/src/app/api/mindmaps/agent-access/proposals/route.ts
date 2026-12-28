import { AREA_REQUEST_TOOL } from "@bloommd/core/agent-ledger";
import { NextResponse } from "next/server";
import { PROPOSED_NOTICE } from "../../../../../lib/agent-own-proposals";
import { agentAreaReadScope } from "../../../../../lib/agent-gate";
import { resolveAgentSelf } from "../../../../../lib/agent-self";
import { listOwnPendingAgentProposals } from "../../../../../lib/db";

const isAreaRequest = (proposal: { tool: string }) => proposal.tool === AREA_REQUEST_TOOL;

/**
 * GET → the open proposals of the calling agent token, and only of this token (#1298): the query is bound to the
 * token id, so another agent of the same workspace or area gets its own list, never this one. Every entry is marked
 * `proposed: true`. The owner's list (`agent-token-proposals`) stays with the owner. Without an agent name the list is empty.
 */
export async function GET(request: Request) {
  const result = await resolveAgentSelf(request);
  if (result instanceof Response) return result;
  if (!result.agent) return NextResponse.json({ workspaceId: result.workspaceId, proposals: [] });
  const [records, mayReadArea] = await Promise.all([
    listOwnPendingAgentProposals({ tokenId: result.agent.tokenId, workspaceId: result.workspaceId, includeAreaRequests: true }),
    agentAreaReadScope(result.agent.tokenId, result.workspaceId),
  ]);
  const proposals = records
    // An area request is about an area the token has no right for yet; a map proposal in an area that became `kein` is hidden (#598).
    .filter((proposal) => isAreaRequest(proposal) || mayReadArea(proposal.area))
    .map((proposal) => ({
      id: proposal.id,
      kind: isAreaRequest(proposal) ? ("area" as const) : ("map" as const),
      proposed: true as const,
      status: "pending" as const,
      notice: PROPOSED_NOTICE,
      filename: isAreaRequest(proposal) ? null : proposal.filename,
      area: proposal.area,
      tool: proposal.tool,
      summary: proposal.summary,
      reason: proposal.reason,
      ...(isAreaRequest(proposal) ? { requestedAccess: proposal.requestedAccess ?? null } : { updatesExistingMap: proposal.baseVersion !== null }),
      createdAt: proposal.createdAt,
    }));
  return NextResponse.json({ workspaceId: result.workspaceId, proposals });
}
