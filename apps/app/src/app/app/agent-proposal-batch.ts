/**
 * Batch review of the open proposals of agent tokens (#1298): which proposals a batch takes, and what happens to the
 * ones it has to leave out. The review itself is the existing path per proposal (`POST agent-token-proposals/<id>`);
 * this module only decides and collects, so the component stays thin and the rules are testable.
 */
export interface BatchProposal {
  id: string;
  kind?: "map" | "area";
  /** The map changed since the proposal was made; the owner must decide about it knowingly, one by one. */
  stale: boolean;
}

export type BatchAction = "approve" | "reject";

export interface BatchOutcome {
  done: string[];
  /** Left out on purpose; `stale` = the map moved on since the proposal. */
  skipped: Array<{ id: string; reason: "stale" | "conflict" }>;
  failed: Array<{ id: string; message: string }>;
}

/** Selection with the proposals that are still open; an id that vanished after a reload drops out. */
export function pruneSelection(selected: ReadonlySet<string>, proposals: ReadonlyArray<Pick<BatchProposal, "id">>): Set<string> {
  const open = new Set(proposals.map((proposal) => proposal.id));
  return new Set([...selected].filter((id) => open.has(id)));
}

/** "Select all" selects every proposal; when all are selected already it clears the selection. */
export function toggleAll(selected: ReadonlySet<string>, proposals: ReadonlyArray<Pick<BatchProposal, "id">>): Set<string> {
  return proposals.length > 0 && proposals.every((proposal) => selected.has(proposal.id)) ? new Set() : new Set(proposals.map((proposal) => proposal.id));
}

export function toggleOne(selected: ReadonlySet<string>, id: string): Set<string> {
  const next = new Set(selected);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  return next;
}

/** The selected proposals in list order, split into those the batch takes and the stale ones it skips. */
export function planBatch<T extends BatchProposal>(selected: ReadonlySet<string>, proposals: readonly T[]): { run: T[]; skip: T[] } {
  const chosen = proposals.filter((proposal) => selected.has(proposal.id));
  return { run: chosen.filter((proposal) => !proposal.stale), skip: chosen.filter((proposal) => proposal.stale) };
}

/**
 * Runs the review one after another (the server takes one decision at a time per proposal). A stale proposal is skipped and
 * reported, a conflict the server finds on the way (`AGENT_PROPOSAL_CONFLICT`) counts the same, any other error is reported
 * and the batch goes on: one bad proposal never stops the rest.
 */
export async function runBatch<T extends BatchProposal>(
  action: BatchAction,
  selected: ReadonlySet<string>,
  proposals: readonly T[],
  review: (proposal: T, action: BatchAction) => Promise<void>,
): Promise<BatchOutcome> {
  const { run, skip } = planBatch(selected, proposals);
  const outcome: BatchOutcome = { done: [], skipped: skip.map((proposal) => ({ id: proposal.id, reason: "stale" as const })), failed: [] };
  for (const proposal of run) {
    try {
      await review(proposal, action);
      outcome.done.push(proposal.id);
    } catch (error) {
      if ((error as { code?: string }).code === "AGENT_PROPOSAL_CONFLICT") outcome.skipped.push({ id: proposal.id, reason: "conflict" });
      else outcome.failed.push({ id: proposal.id, message: error instanceof Error ? error.message : "Request failed." });
    }
  }
  return outcome;
}

/** Whether the badge shows: the number of open proposals, nothing at 0 (or while unknown). */
export function badgeCount(pending: number | null | undefined): number | null {
  return typeof pending === "number" && Number.isFinite(pending) && pending > 0 ? Math.floor(pending) : null;
}
