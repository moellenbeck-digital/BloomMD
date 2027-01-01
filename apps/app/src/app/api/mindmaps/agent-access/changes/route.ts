import { NextResponse } from "next/server";
import { agentAreaReadScope } from "../../../../../lib/agent-gate";
import { resolveAgentSelf } from "../../../../../lib/agent-self";
import { listAgentTokenChanges } from "../../../../../lib/db";

/** GET ?limit= → the calling agent token's own change log, newest first, with the ids for undo (without areas it has no access to). */
export async function GET(request: Request) {
  const result = await resolveAgentSelf(request);
  if (result instanceof Response) return result;
  if (!result.agent) return NextResponse.json({ changes: [] });
  const limit = Number(new URL(request.url).searchParams.get("limit") ?? 20);
  const [changes, mayReadArea] = await Promise.all([
    listAgentTokenChanges({ workspaceId: result.workspaceId, tokenId: result.agent.tokenId, limit: Number.isFinite(limit) ? limit : 20 }),
    agentAreaReadScope(result.agent.tokenId, result.workspaceId),
  ]);
  // Earlier changes in an area that has `kein` now are not listed: they would show titles and areas (#598).
  return NextResponse.json({ changes: changes.filter((change) => mayReadArea(change.area)) });
}
