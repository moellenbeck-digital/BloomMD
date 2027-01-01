import { cloudAreaOf } from "@bloommd/core/agent-ledger";
import { parseFrontmatter } from "@bloommd/core/frontmatter";
import { isKnowledgeMap } from "@bloommd/core/knowledge";
import { decideKnowledgeRelease, guardKnowledgeAgentWrite, readKnowledgeRelease, sameKnowledgeName } from "@bloommd/core/knowledge-release";
import { resolveKnowledgeReviewers } from "@bloommd/core/knowledge-reviewers";
import { parseFile, serializeForTransport } from "@bloommd/core/parser";
import { hashWikiBody } from "@bloommd/core/wiki";
import { NextResponse } from "next/server";
import type { AgentGate } from "./agent-gate";
import { listCloudDocuments, readCloudDocument } from "./db";

/**
 * The release rules for a whole map an agent token sends (#636), enforced where the map is stored: a client that does not
 * use the agent tools gains nothing. Sessions and tokens without an agent name never come here.
 */

export type AgentWriteGuard =
  | { ok: true; markdown: string }
  | { ok: false; status: number; code: "AGENT_REVIEWERS_FORBIDDEN" | "AGENT_RELEASE_REFUSED" | "AGENT_RELEASE_UNCLEAR" | "INVALID_MARKDOWN"; message: string };

/** The `reviewers` head field as the release rule would see it; an empty or missing list is the same. */
function reviewerList(markdown: string | null): string {
  if (markdown === null) return "[]";
  const value = parseFrontmatter(markdown).data.reviewers;
  const items = value === undefined || value === null ? [] : Array.isArray(value) ? value : [value];
  return JSON.stringify(items.map((item) => (typeof item === "string" ? item.trim() : item)).filter((item) => item !== ""));
}

/**
 * The reviewer list that counts for `area`, read from all maps of the workspace and not through the storage of the
 * token: a list in an area the agent may not read counts all the same. Nothing of it reaches the agent.
 */
async function reviewersOf(gate: AgentGate, area: string) {
  const { documents } = await listCloudDocuments(gate.userId, gate.workspaceId);
  const maps = documents.map((entry) => ({ path: entry.filename, area: cloudAreaOf(entry.filename) }));
  return resolveKnowledgeReviewers(area, maps, async (path) => {
    const record = await readCloudDocument(gate.userId, path, gate.workspaceId);
    if (!record) throw new Error("The map with the reviewer list is gone.");
    return serializeForTransport(parseFile(record.filename, record.markdown));
  });
}

async function mayRelease(gate: AgentGate, before: string): Promise<boolean> {
  try {
    const { reviewers } = await reviewersOf(gate, gate.area);
    return decideKnowledgeRelease({ actor: { kind: "agent", names: [gate.agentName] }, reviewers, author: readKnowledgeRelease(before).autor ?? null }).ok;
  } catch {
    // A list that cannot be read or is invalid switches nobody on.
    return false;
  }
}

/**
 * The Markdown to store (or to keep as a proposal) for `markdown` sent by `gate`, or the refusal. `before` is the stored map
 * as the agents read it, null for a new one. Without `mayDecide` the agent counts as no reviewer.
 */
export async function guardAgentMarkdown(gate: AgentGate, input: { before: string | null; markdown: string; mayDecide?: boolean }): Promise<AgentWriteGuard> {
  // The form readers get: the sync server stores the serialized document, and every read parses and serializes it again.
  const once = (markdown: string) => serializeForTransport(parseFile(gate.filename, markdown));
  const readBack = (markdown: string) => once(once(markdown));
  const { before, markdown, mayDecide } = input;
  // Who may release is decided by people: an agent could otherwise name itself.
  const reviewersForbidden: AgentWriteGuard = { ok: false, status: 403, code: "AGENT_REVIEWERS_FORBIDDEN", message: "Only people change the reviewer list (`reviewers`)." };
  let seen: string;
  try {
    seen = readBack(markdown);
    if (reviewerList(seen) !== reviewerList(before)) return reviewersForbidden;
  } catch {
    return { ok: false, status: 400, code: "INVALID_MARKDOWN", message: "The Markdown could not be parsed." };
  }
  const claimed = readKnowledgeRelease(seen);
  const state = claimed.freigabe;
  const asksToDecide = before !== null && (state === "freigegeben" || state === "abgelehnt");
  const reviewer = asksToDecide && gate.access === "write" && mayDecide === true && isKnowledgeMap(before) && await mayRelease(gate, before);
  const unclear: AgentWriteGuard = { ok: false, status: 400, code: "AGENT_RELEASE_UNCLEAR", message: "The release fields in the frontmatter cannot be read reliably. Write `freigabe` and related fields as plain keys." };
  let guarded: string | null;
  try {
    guarded = guardKnowledgeAgentWrite({ before, after: markdown, readBack, agent: gate.agentName, reviewer, today: new Date().toISOString().slice(0, 10) });
  } catch {
    // Setting the fields can leave YAML that no longer parses.
    return unclear;
  }
  if (guarded === null) return unclear;
  let stored: string;
  try {
    stored = readBack(guarded);
    // Checked again on the result: setting the release fields must not have taken the list with it.
    if (reviewerList(stored) !== reviewerList(before)) return reviewersForbidden;
  } catch {
    return unclear;
  }
  // A decision the agent may not take is refused, so no tool reports a release that was never stored.
  if (gate.access === "write" && asksToDecide && hashWikiBody(before) === hashWikiBody(seen)) {
    const prior = readKnowledgeRelease(before);
    const result = readKnowledgeRelease(stored);
    const asked = claimed.freigabe !== prior.freigabe || claimed.freigegeben_von !== prior.freigegeben_von;
    const given = result.freigabe === claimed.freigabe && (claimed.freigabe !== "freigegeben" || sameKnowledgeName(result.freigegeben_von ?? "", claimed.freigegeben_von ?? ""));
    if (asked && !given) return { ok: false, status: 403, code: "AGENT_RELEASE_REFUSED", message: `"${gate.agentName}" may not release or reject this map. Reviewers are matched by the name of the access token.` };
  }
  return { ok: true, markdown: guarded };
}

/** True when the map says who reviews, or its head cannot be read: it could be saying so. */
export function carriesReviewerList(markdown: string): boolean {
  try {
    return reviewerList(markdown) !== "[]";
  } catch {
    return true;
  }
}

/** True when other people or agents would review a map after it moved from `from` to `to`, or that cannot be told. */
export async function reviewersDiffer(gate: AgentGate, from: string, to: string): Promise<boolean> {
  const names = async (area: string) => JSON.stringify((await reviewersOf(gate, area)).reviewers?.map((name) => name.normalize("NFC").trim().toLowerCase()).sort() ?? null);
  try {
    return await names(from) !== await names(to);
  } catch {
    return true;
  }
}

export function agentReviewersRefusal() {
  return agentGuardRefusal({ ok: false, status: 403, code: "AGENT_REVIEWERS_FORBIDDEN", message: "Only people delete, rename or move maps in a way that changes who reviews." });
}

export function agentGuardRefusal(refusal: Extract<AgentWriteGuard, { ok: false }>) {
  return NextResponse.json({ error: refusal.message, code: refusal.code }, { status: refusal.status });
}
