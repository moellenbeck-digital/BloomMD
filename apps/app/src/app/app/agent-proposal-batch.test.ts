/** @t1298 Batch review of proposals: selection, stale ones skipped and reported, the rest goes through. */
import { describe, expect, test } from "bun:test";
import { badgeCount, planBatch, pruneSelection, runBatch, toggleAll, toggleOne, type BatchAction, type BatchProposal } from "./agent-proposal-batch";

const list: BatchProposal[] = [
  { id: "a", stale: false },
  { id: "b", stale: true },
  { id: "c", stale: false },
  { id: "d", kind: "area", stale: false },
];

describe("selection", () => {
  test("select all selects every proposal, a second time it clears", () => {
    const all = toggleAll(new Set(), list);
    expect([...all]).toEqual(["a", "b", "c", "d"]);
    expect(toggleAll(all, list).size).toBe(0);
    expect(toggleAll(new Set(["a"]), list).size).toBe(4);
  });
  test("one box toggles one proposal", () => {
    expect([...toggleOne(new Set(["a"]), "c")]).toEqual(["a", "c"]);
    expect([...toggleOne(new Set(["a", "c"]), "a")]).toEqual(["c"]);
  });
  test("an id that is no longer open drops out after a reload", () => {
    expect([...pruneSelection(new Set(["a", "gone"]), list)]).toEqual(["a"]);
  });
  test("select all of an empty list selects nothing", () => {
    expect(toggleAll(new Set(), []).size).toBe(0);
  });
});

describe("plan and run", () => {
  test("stale proposals are split off, in list order", () => {
    const { run, skip } = planBatch(new Set(["c", "b", "a"]), list);
    expect(run.map((entry) => entry.id)).toEqual(["a", "c"]);
    expect(skip.map((entry) => entry.id)).toEqual(["b"]);
  });

  test("approve: stale is skipped and reported, the rest runs through the existing way", async () => {
    const calls: Array<[string, BatchAction]> = [];
    const outcome = await runBatch("approve", new Set(["a", "b", "c"]), list, async (proposal, action) => { calls.push([proposal.id, action]); });
    expect(calls).toEqual([["a", "approve"], ["c", "approve"]]);
    expect(outcome).toEqual({ done: ["a", "c"], skipped: [{ id: "b", reason: "stale" }], failed: [] });
  });

  test("reject goes through the same way with the reject action", async () => {
    const calls: Array<[string, BatchAction]> = [];
    const outcome = await runBatch("reject", new Set(["a", "d"]), list, async (proposal, action) => { calls.push([proposal.id, action]); });
    expect(calls).toEqual([["a", "reject"], ["d", "reject"]]);
    expect(outcome.done).toEqual(["a", "d"]);
  });

  test("a conflict the server finds is skipped, any other error is reported, and the batch goes on", async () => {
    const outcome = await runBatch("approve", new Set(["a", "c", "d"]), list, async (proposal) => {
      if (proposal.id === "a") throw Object.assign(new Error("changed"), { code: "AGENT_PROPOSAL_CONFLICT" });
      if (proposal.id === "c") throw new Error("boom");
    });
    expect(outcome).toEqual({ done: ["d"], skipped: [{ id: "a", reason: "conflict" }], failed: [{ id: "c", message: "boom" }] });
  });

  test("nothing selected runs nothing", async () => {
    let called = 0;
    const outcome = await runBatch("approve", new Set(), list, async () => { called += 1; });
    expect(called).toBe(0);
    expect(outcome).toEqual({ done: [], skipped: [], failed: [] });
  });
});

describe("badge", () => {
  test("shows the number, nothing at 0 or while unknown", () => {
    expect(badgeCount(3)).toBe(3);
    expect(badgeCount(0)).toBeNull();
    expect(badgeCount(null)).toBeNull();
    expect(badgeCount(undefined)).toBeNull();
    expect(badgeCount(-1)).toBeNull();
  });
});
