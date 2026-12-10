import { evaluateGateFinish, gateFinishSummary, type GateFinishChange } from "@bloommd/core/agent-gate-finish";
import { accessFor, cloudAreaOf } from "@bloommd/core/agent-ledger";
import { serializeToMarkdown } from "@bloommd/core/parser";
import { NextResponse } from "next/server";
import { parseGateFinishBody } from "../../../../../lib/agent-gate-finish";
import { resolveAgentSelf } from "../../../../../lib/agent-self";
import { getApiRequestIdentity } from "../../../../../lib/auth";
import { findAgentGateStart, getAgentTokenRights, listAgentGateChanges, recordAgentGateEvent } from "../../../../../lib/db";
import { releaseCandidates, submitForRelease } from "../../../../../lib/agent-gate-release";
import { getMindmapStorage } from "../../../../../lib/mindmap-storage";

/**
 * POST { task, nothingNew? } → the judgement of `agent gate finish` (#600) for the calling agent token, and its finish note in the log.
 * The server does all of it with what it stores: the newest start note of this token for the task (without one: `kein_startvermerk`),
 * the maps the token wrote or proposed since (a proposal in the proposed state, a write as the map stands now) and the rights of the
 * token as they are now, per area of every changed map (`propose` or `write` is needed). The mandatory fields and the knowledge rule
 * are `evaluateGateFinish`, the same rules the vault uses. Green or red, the answer is 200 with `ok`; the CLI turns it into the exit code.
 * Maps in an area with `kein` are only counted: the findings never name their path. Every call writes a `gate_finish` note.
 * A session or a token without an agent name has no log to write to: 400.
 */
export async function POST(request: Request) {
  const result = await resolveAgentSelf(request, { write: true });
  if (result instanceof Response) return result;
  if (!result.agent) {
    return NextResponse.json({ error: "The gate finish needs an access token with an agent name.", code: "AGENT_TOKEN_REQUIRED" }, { status: 400 });
  }
  const body = (await request.json().catch(() => null)) as unknown;
  const input = parseGateFinishBody(body);
  if ("error" in input) return NextResponse.json({ error: input.error, code: "INVALID_GATE_FINISH" }, { status: 400 });
  const { tokenId, agentName } = result.agent;
  const { workspaceId } = result;
  const start = await findAgentGateStart({ workspaceId, tokenId, task: input.task });
  const changes: GateFinishChange[] = [];
  if (start) {
    const [rights, rows] = await Promise.all([getAgentTokenRights(tokenId, workspaceId), listAgentGateChanges({ workspaceId, tokenId, since: start.createdAt })]);
    let storage: Awaited<ReturnType<typeof getMindmapStorage>> | null = null;
    for (const row of rows) {
      const access = accessFor(rights, cloudAreaOf(row.filename));
      if (access !== "propose" && access !== "write") {
        changes.push({ path: row.filename, via: row.event, access, markdown: null });
        continue;
      }
      let markdown: string | null = row.event === "proposed" ? row.proposedMarkdown : null;
      if (markdown === null) {
        // A write counts as the map stands now; a proposal that is gone falls back to it, too.
        try {
          const identity = await getApiRequestIdentity(request);
          storage ??= await getMindmapStorage(request, identity ?? undefined);
          markdown = serializeToMarkdown(await storage.read(row.filename));
        } catch {
          markdown = null;
        }
      }
      changes.push({ path: row.filename, via: row.event, access, markdown });
    }
  }
  const evaluation = evaluateGateFinish({ started: start !== null, changes, nothingNew: input.nothingNew });
  // New or changed knowledge maps wait for their release (#636).
  let zurFreigabe: string[] = [];
  const candidates = start ? releaseCandidates(changes, evaluation.maps) : [];
  if (candidates.length > 0) {
    try {
      const identity = await getApiRequestIdentity(request);
      zurFreigabe = await submitForRelease(await getMindmapStorage(request, identity ?? undefined), identity?.userId, candidates);
    } catch (error) {
      console.error("[BloomMD] Gate finish: release request failed:", error instanceof Error ? error.name : "unknown");
    }
  }
  const note = await recordAgentGateEvent({
    tokenId,
    workspaceId,
    agentName,
    event: "gate_finish",
    area: start?.area ?? "",
    task: input.task,
    summary: gateFinishSummary(input.task, evaluation),
    details: { startId: start?.id ?? null, ok: evaluation.ok, maps: evaluation.maps, findings: evaluation.findings, nothingNew: evaluation.nothingNew, zur_freigabe: zurFreigabe },
  });
  return NextResponse.json({ finishId: note.id, agent: agentName, startId: start?.id ?? null, at: note.createdAt, ...evaluation, zur_freigabe: zurFreigabe });
}
