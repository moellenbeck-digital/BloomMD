import { accessFor } from "@bloommd/core/agent-ledger";
import { NextResponse } from "next/server";
import { parseGateStartBody } from "../../../../../lib/agent-gate-start";
import { resolveAgentSelf } from "../../../../../lib/agent-self";
import { getAgentTokenRights, recordAgentGateEvent } from "../../../../../lib/db";

/**
 * POST { task, area, maps } → the start note of `agent gate start` (#599) in the log of the calling agent token.
 * The right for the area is checked here, on the server, with the rights of the token (longest matching area):
 * `kein` is refused with the same 403 whether the area exists or not, writes no start note and logs the refusal
 * (`gate_denied`, visible to the owner only: the agent's own log hides entries of areas it has no access to).
 * `read`, `propose` and `write` store the note with the maps the agent read and answer with the start id.
 * A session or a token without an agent name has no log to write to: 400.
 */
export async function POST(request: Request) {
  const result = await resolveAgentSelf(request, { write: true });
  if (result instanceof Response) return result;
  if (!result.agent) {
    return NextResponse.json({ error: "The gate start needs an access token with an agent name.", code: "AGENT_TOKEN_REQUIRED" }, { status: 400 });
  }
  const body = (await request.json().catch(() => null)) as unknown;
  const input = parseGateStartBody(body);
  if ("error" in input) return NextResponse.json({ error: input.error, code: "INVALID_GATE_START" }, { status: 400 });
  const { tokenId, agentName } = result.agent;
  const access = accessFor(await getAgentTokenRights(tokenId, result.workspaceId), input.area);
  if (access === "kein") {
    await recordAgentGateEvent({ tokenId, workspaceId: result.workspaceId, agentName, event: "gate_denied", area: input.area, task: input.task, details: { access } });
    return NextResponse.json({ error: `The agent "${agentName}" has no access to this area.`, code: "AGENT_NO_ACCESS" }, { status: 403 });
  }
  const note = await recordAgentGateEvent({ tokenId, workspaceId: result.workspaceId, agentName, event: "gate_start", area: input.area, task: input.task, details: { access, maps: input.maps } });
  return NextResponse.json({ startId: note.id, agent: agentName, access, at: note.createdAt });
}
