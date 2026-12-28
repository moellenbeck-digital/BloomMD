import { beforeEach, describe, expect, mock, test } from "bun:test";
import { localIsoDay } from "@bloommd/core/knowledge";
import type { AgentTokenProposalRecord } from "./db";

const USER = "11111111-1111-4111-8111-111111111111";
const WORKSPACE = "22222222-2222-4222-8222-222222222222";
const TOKEN = "33333333-3333-4333-8333-333333333333";

type Rights = { access: "kein" | "read" | "propose" | "write"; areas: Record<string, "kein" | "read" | "propose" | "write"> };
let identity: Record<string, unknown> = {};
let proposal: AgentTokenProposalRecord;
let current: { id: string; filename: string; markdown: string; version: number } | null = null;
let change: Record<string, unknown> | null = null;
let rights: Rights = { access: "write", areas: {} };
let role: "owner" | "editor" = "owner";
let syncCalls: Array<{ kind: string; documentId?: string; input: Record<string, unknown> }> = [];
let finished: Array<Record<string, unknown>> = [];
let undone: Array<Record<string, unknown>> = [];
let proposed: Array<Record<string, unknown>> = [];
let rightsSet: Array<Record<string, unknown>> = [];

mock.module("./auth", () => ({ getApiRequestIdentity: async () => identity }));
mock.module("./db", () => ({
  consumeRateLimit: async () => null,
  normalizeUuid: (value: string | undefined | null) => value ?? null,
  getWorkspaceForUser: async () => ({ id: WORKSPACE, name: "Team", slug: "team", kind: "team", role }),
  readCloudDocument: async () => current,
  listCloudDocuments: async () => ({ documents: [] }),
  getAgentTokenProposal: async () => proposal,
  finishAgentTokenProposal: async (input: Record<string, unknown>) => { finished.push(input); return "c-approved"; },
  getAgentTokenChangeForUndo: async () => change,
  getAgentTokenRights: async () => rights,
  setAgentTokenRights: async (input: { rights: Rights }) => { rightsSet.push(input as unknown as Record<string, unknown>); rights = input.rights; return rights; },
  createAgentTokenProposal: async (input: Record<string, unknown>) => { proposed.push(input); return "p-undo"; },
  completeAgentTokenUndo: async (input: Record<string, unknown>) => { undone.push(input); return true; },
}));
mock.module("./sync-room-status", () => ({
  SyncMutationError: class SyncMutationError extends Error {
    constructor(readonly code: string, readonly status: number, message: string) { super(message); }
  },
  createThroughSyncServer: async (input: Record<string, unknown>) => { syncCalls.push({ kind: "create", input }); return { storage: { version: 1 }, version: 1 }; },
  writeThroughSyncServer: async (documentId: string, input: Record<string, unknown>) => { syncCalls.push({ kind: "write", documentId, input }); return { storage: { version: 9 }, version: 9 }; },
  deleteThroughSyncServer: async (documentId: string, input: Record<string, unknown>) => { syncCalls.push({ kind: "delete", documentId, input }); return { deleted: "x" }; },
}));

const review = await import("./agent-review");

const MAP = "# Plan <!-- bloommd:id=root01 -->\n\n## Ziel <!-- bloommd:id=ziel01 -->\n";
const NEXT = `${MAP}\n## Neu <!-- bloommd:id=neu001 -->\n`;
const stampOf = (day: string) => `<!-- bloommd:meta={"kind":"topic","updatedAt":"${day}"} -->`;
const TODAY = localIsoDay();
const context = (): Promise<import("./agent-review").OwnerContext> => review.agentOwnerContext(new Request("https://app.bloommd.test/api/workspaces/x/agent-rights", { method: "POST", headers: { Origin: "https://app.bloommd.test" } }), WORKSPACE, { write: true });

function makeProposal(extra: Partial<AgentTokenProposalRecord> = {}): AgentTokenProposalRecord {
  return { id: "p-1", tokenId: TOKEN, workspaceId: WORKSPACE, agentName: "OpenClaw", tool: "bloommd_update_map", filename: "Arbeit – Plan.md", area: "Arbeit", baseVersion: 4, proposedMarkdown: NEXT, summary: "1 node(s) created", reason: "Meeting", source: null, status: "pending", reviewerName: null, reviewReason: null, reviewedAt: null, createdAt: "2026-10-27T08:00:00Z", ...extra };
}

beforeEach(() => {
  identity = { authKind: "session", userId: USER, email: "owner@example.test", name: "Olivia Owner" };
  proposal = makeProposal();
  current = { id: "doc-1", filename: "Arbeit – Plan.md", markdown: MAP, version: 4 };
  change = null;
  rights = { access: "write", areas: {} };
  role = "owner";
  syncCalls = [];
  finished = [];
  undone = [];
  proposed = [];
  rightsSet = [];
});

describe("who may manage agent rights", () => {
  test("an agent token never may, so it cannot widen its own rights", async () => {
    identity = { authKind: "access-token", userId: USER, tokenId: TOKEN, agentName: "OpenClaw", tokenScope: "write" };
    await expect(context()).rejects.toMatchObject({ status: 403, code: "AGENT_FORBIDDEN" });
  });

  test("a person's token and a session are fine; the signed-in name is the reviewer", async () => {
    expect((await context()).reviewerName).toBe("Olivia Owner");
    identity = { authKind: "access-token", userId: USER, tokenId: "t2", email: "owner@example.test", agentName: null, tokenScope: "write" };
    expect((await context()).reviewerName).toBe("owner@example.test");
  });

  test("anonymous callers are refused", async () => {
    identity = {};
    await expect(context()).rejects.toMatchObject({ status: 401 });
  });

  test("only the workspace owner, not every member: an editor cannot manage, review or undo", async () => {
    role = "editor";
    await expect(context()).rejects.toMatchObject({ status: 403, code: "OWNER_REQUIRED" });
    identity = { authKind: "access-token", userId: USER, tokenId: "t2", agentName: null, tokenScope: "write" };
    await expect(context()).rejects.toMatchObject({ status: 403, code: "OWNER_REQUIRED" });
  });
});

describe("approving and rejecting proposals", () => {
  test("approving writes through the sync server as the owner and logs the reviewer with the old state", async () => {
    const result = await review.approveAgentTokenProposal(await context(), "p-1");
    expect(result).toEqual({ applied: "p-1", changeId: "c-approved", path: "Arbeit – Plan.md", reviewer: "Olivia Owner" });
    expect(syncCalls).toEqual([{ kind: "write", documentId: "doc-1", input: { filename: "Arbeit – Plan.md", markdown: `${MAP}\n## Neu <!-- bloommd:id=neu001 --> ${stampOf(TODAY)}\n`, workspaceId: WORKSPACE, userId: USER, expectedVersion: 4 } }]);
    expect(finished).toMatchObject([{ action: "approved", reviewerName: "Olivia Owner", applied: { beforeMarkdown: MAP, createdMap: false, afterVersion: 9 } }]);
  });

  describe("updatedAt of the nodes a proposal changes (#528)", () => {
    const written = () => (syncCalls[0]!.input as { markdown: string }).markdown;

    test("an app proposal without a stamp shows the day of the approval on the changed node", async () => {
      proposal = makeProposal({ proposedMarkdown: MAP.replace("## Ziel <!-- bloommd:id=ziel01 -->", "## Ziel neu <!-- bloommd:id=ziel01 -->") });
      await review.approveAgentTokenProposal(await context(), "p-1");
      expect(written()).toContain(`## Ziel neu <!-- bloommd:id=ziel01 --> ${stampOf(TODAY)}`);
      expect(written()).toContain("# Plan <!-- bloommd:id=root01 -->\n");
    });

    test("an agent proposal that already carries a stamp keeps the day of the proposal", async () => {
      const stamped = `${MAP.replace("## Ziel <!-- bloommd:id=ziel01 -->", "## Ziel neu <!-- bloommd:id=ziel01 -->").trimEnd()} ${stampOf("2026-10-27")}\n`;
      proposal = makeProposal({ proposedMarkdown: stamped });
      await review.approveAgentTokenProposal(await context(), "p-1");
      expect(written()).toBe(stamped);
    });

    test("an undo proposal restores the old state as it was", async () => {
      const old = `${MAP.trimEnd()} ${stampOf("2026-09-01")}\n`;
      current = { id: "doc-1", filename: "Arbeit – Plan.md", markdown: NEXT, version: 4 };
      proposal = makeProposal({ tool: "bloommd_undo", proposedMarkdown: old.replace("## Ziel <!-- bloommd:id=ziel01 -->", "## Ziel alt <!-- bloommd:id=ziel01 -->") });
      await review.approveAgentTokenProposal(await context(), "p-1");
      expect(written()).toBe(proposal.proposedMarkdown);
    });
  });

  test("approving an undo proposal is no release either (#636)", async () => {
    const forged = (text: string) => `---\ntype: Learning\nfreigabe: "freigegeben"\nfreigegeben_von: "Olivia Owner"\n---\n\n${text}`;
    current = { id: "doc-1", filename: "Arbeit – Plan.md", markdown: forged(MAP), version: 4 };
    proposal = makeProposal({ tool: "bloommd_undo", proposedMarkdown: forged(NEXT) });
    await review.approveAgentTokenProposal(await context(), "p-1");
    const written = (syncCalls[0]!.input as { markdown: string }).markdown;
    expect(written).toContain('freigabe: "zur-freigabe"');
    expect(written).not.toContain("freigegeben_von");
  });

  test("approving is no release: release fields in a stored agent proposal are not taken over (#636)", async () => {
    const forged = (text: string) => `---\ntype: Learning\nfreigabe: "freigegeben"\nfreigegeben_von: "Olivia Owner"\n---\n\n${text}`;
    current = { id: "doc-1", filename: "Arbeit – Plan.md", markdown: forged(MAP), version: 4 };
    proposal = makeProposal({ proposedMarkdown: forged(NEXT) });
    await review.approveAgentTokenProposal(await context(), "p-1");
    const written = (syncCalls[0]!.input as { markdown: string }).markdown;
    expect(written).toContain('freigabe: "zur-freigabe"');
    expect(written).not.toContain("freigegeben_von");
  });

  test("a proposal for a new map creates it", async () => {
    proposal = makeProposal({ baseVersion: null, filename: "Arbeit – Neu.md" });
    current = null;
    await review.approveAgentTokenProposal(await context(), "p-1");
    expect(syncCalls).toMatchObject([{ kind: "create", input: { filename: "Arbeit – Neu.md", markdown: expect.stringContaining(`## Neu <!-- bloommd:id=neu001 --> ${stampOf(TODAY)}`) } }]);
    expect(finished).toMatchObject([{ applied: { beforeMarkdown: null, createdMap: true } }]);
  });

  test("a map that changed since is a conflict with an outline; overwriting is a deliberate choice", async () => {
    current = { id: "doc-1", filename: "Arbeit – Plan.md", markdown: `${MAP}\n## Fremd <!-- bloommd:id=fremd1 -->\n`, version: 5 };
    const failure = await review.approveAgentTokenProposal(await context(), "p-1").catch((error) => error);
    expect(failure).toMatchObject({ status: 409, code: "AGENT_PROPOSAL_CONFLICT" });
    expect((failure as { extra: { changes: unknown[] } }).extra.changes.length).toBeGreaterThan(0);
    expect(syncCalls).toHaveLength(0);
    expect(finished).toHaveLength(0);
    const result = await review.approveAgentTokenProposal(await context(), "p-1", { overwrite: true });
    expect(result).toMatchObject({ applied: "p-1", overwrote: 5 });
    expect(syncCalls).toMatchObject([{ kind: "write", input: { expectedVersion: 5 } }]);
    // What was replaced stays in the log for undo.
    expect(finished[0]).toMatchObject({ applied: { beforeMarkdown: expect.stringContaining("Fremd") } });
  });

  test("a map that exists although the proposal creates it is a conflict, too", async () => {
    proposal = makeProposal({ baseVersion: null });
    await expect(review.approveAgentTokenProposal(await context(), "p-1")).rejects.toMatchObject({ code: "AGENT_PROPOSAL_CONFLICT" });
  });

  test("rejecting logs the reviewer and an optional reason, and writes nothing", async () => {
    const result = await review.rejectAgentTokenProposal(await context(), "p-1", "  Passt nicht  ");
    expect(result).toEqual({ rejected: "p-1", reviewer: "Olivia Owner", reason: "Passt nicht" });
    expect(finished).toMatchObject([{ action: "rejected", reviewerName: "Olivia Owner", reason: "Passt nicht" }]);
    expect(syncCalls).toHaveLength(0);
  });

  test("the outline names what a proposal changes and whether the map moved on", async () => {
    const described = await review.describeProposal(await context(), proposal);
    expect(described.stale).toBe(false);
    expect(described.changes).toEqual([{ mark: "+", id: "neu001", title: "Neu", level: 2 }]);
    expect(described).not.toHaveProperty("proposedMarkdown");
    current = { ...current!, version: 6 };
    expect((await review.describeProposal(await context(), proposal)).stale).toBe(true);
  });
});

describe("area requests (#1297)", () => {
  const request = (extra: Partial<AgentTokenProposalRecord> = {}) =>
    makeProposal({ tool: "bloommd_propose_area", filename: "", area: "Recherche/Quellen", baseVersion: null, proposedMarkdown: "", summary: 'Area request: "Recherche/Quellen" (propose)', reason: "Quellen sammeln", requestedAccess: "propose", ...extra });

  test("the owner sees agent, area, reason and the right asked for; no map is read", async () => {
    proposal = request();
    current = null;
    const described = await review.describeProposal(await context(), proposal);
    expect(described).toMatchObject({ kind: "area", agentName: "OpenClaw", area: "Recherche/Quellen", reason: "Quellen sammeln", requestedAccess: "propose", stale: false, changes: [] });
    expect(described).not.toHaveProperty("proposedMarkdown");
    expect(rightsSet).toEqual([]);
  });

  test("accepting gives the token a rule for the area with the requested right; its other rules and default stay", async () => {
    rights = { access: "kein", areas: { Arbeit: "write" } };
    proposal = request({ requestedAccess: "write" });
    const result = await review.approveAgentTokenProposal(await context(), "p-1");
    expect(result).toEqual({ applied: "p-1", changeId: "c-approved", area: "Recherche/Quellen", access: "write", reviewer: "Olivia Owner" });
    expect(rightsSet).toMatchObject([{ userId: USER, workspaceId: WORKSPACE, tokenId: TOKEN, rights: { access: "kein", areas: { Arbeit: "write", "Recherche/Quellen": "write" } } }]);
    expect(finished).toMatchObject([{ action: "approved", reviewerName: "Olivia Owner" }]);
    expect(finished[0]).not.toHaveProperty("applied");
    expect(syncCalls).toHaveLength(0);
  });

  test("the owner may change the right while accepting; an older rule for the same area is replaced", async () => {
    rights = { access: "read", areas: { "recherche/quellen": "kein", Arbeit: "propose" } };
    proposal = request({ requestedAccess: "write" });
    const result = await review.approveAgentTokenProposal(await context(), "p-1", { access: "read" });
    expect(result).toMatchObject({ access: "read" });
    expect(rightsSet).toMatchObject([{ rights: { access: "read", areas: { Arbeit: "propose", "Recherche/Quellen": "read" } } }]);
  });

  test("a right outside read, propose and write is refused and nothing changes", async () => {
    proposal = request();
    await expect(review.approveAgentTokenProposal(await context(), "p-1", { access: "kein" as never })).rejects.toMatchObject({ status: 400, code: "INVALID_ACCESS" });
    expect(rightsSet).toEqual([]);
    expect(finished).toEqual([]);
  });

  test("rejecting closes the request and leaves the rights as they are", async () => {
    rights = { access: "kein", areas: {} };
    proposal = request();
    const result = await review.rejectAgentTokenProposal(await context(), "p-1", "Nicht nötig");
    expect(result).toEqual({ rejected: "p-1", reviewer: "Olivia Owner", reason: "Nicht nötig" });
    expect(finished).toMatchObject([{ action: "rejected" }]);
    expect(rightsSet).toEqual([]);
    expect(rights).toEqual({ access: "kein", areas: {} });
  });
});

describe("undo", () => {
  const owned = (extra: Record<string, unknown> = {}) => ({ id: "c-1", tokenId: TOKEN, agentName: "OpenClaw", event: "written", origin: "agent", filename: "Arbeit – Plan.md", area: "Arbeit", afterVersion: 4, undoable: true, undoneAt: null, beforeMarkdown: MAP, createdMap: false, ...extra });

  test("the owner restores the old state of any change, also an approved one", async () => {
    change = owned({ origin: "approved" });
    const result = await review.undoAgentChange(WORKSPACE, "c-1", { kind: "owner", userId: USER, name: "Olivia Owner" });
    expect(result).toEqual({ undone: "c-1", path: "Arbeit – Plan.md" });
    expect(syncCalls).toMatchObject([{ kind: "write", documentId: "doc-1", input: { markdown: MAP, expectedVersion: 4, userId: USER } }]);
    expect(undone).toMatchObject([{ changeId: "c-1", byName: "Olivia Owner", byUserId: USER, byAgent: false }]);
  });

  test("a created map is removed again; an edited map is left alone", async () => {
    change = owned({ createdMap: true, beforeMarkdown: null });
    await review.undoAgentChange(WORKSPACE, "c-1", { kind: "owner", userId: USER, name: "O" });
    expect(syncCalls[0]).toMatchObject({ kind: "delete", documentId: "doc-1" });
    syncCalls = [];
    current = { ...current!, version: 5 };
    await expect(review.undoAgentChange(WORKSPACE, "c-1", { kind: "owner", userId: USER, name: "O" })).rejects.toMatchObject({ code: "CHANGE_EDITED_LATER" });
    expect(syncCalls).toHaveLength(0);
  });

  test("unknown, undone and old changes are refused", async () => {
    const actor = { kind: "owner" as const, userId: USER, name: "O" };
    change = null;
    await expect(review.undoAgentChange(WORKSPACE, "c-9", actor)).rejects.toMatchObject({ status: 404 });
    change = owned({ undoneAt: "2026-10-27T09:00:00Z" });
    await expect(review.undoAgentChange(WORKSPACE, "c-1", actor)).rejects.toMatchObject({ code: "CHANGE_UNDONE" });
    change = owned({ undoable: false, beforeMarkdown: null });
    await expect(review.undoAgentChange(WORKSPACE, "c-1", actor)).rejects.toMatchObject({ code: "CHANGE_NOT_UNDOABLE" });
  });

  const agent = { kind: "agent" as const, userId: USER, tokenId: TOKEN, agentName: "OpenClaw" };

  test("an agent undoes only its own direct changes within its rights", async () => {
    change = owned();
    await review.undoAgentChange(WORKSPACE, "c-1", agent);
    expect(syncCalls).toMatchObject([{ kind: "write" }]);
    expect(undone).toMatchObject([{ byAgent: true }]);
    change = owned({ origin: "approved" });
    await expect(review.undoAgentChange(WORKSPACE, "c-1", agent)).rejects.toMatchObject({ code: "AGENT_UNDO_FORBIDDEN" });
    change = owned({ tokenId: "someone-else" });
    await expect(review.undoAgentChange(WORKSPACE, "c-1", agent)).rejects.toMatchObject({ code: "AGENT_UNDO_FORBIDDEN" });
  });

  test("where the agent may only propose, the undo becomes a proposal; where it may only read, it is refused", async () => {
    change = owned();
    rights = { access: "write", areas: { Arbeit: "propose" } };
    expect(await review.undoAgentChange(WORKSPACE, "c-1", agent)).toEqual({ proposed: "p-undo", changeId: "c-1", path: "Arbeit – Plan.md" });
    expect(proposed).toMatchObject([{ tool: "bloommd_undo", baseVersion: 4, markdown: MAP }]);
    expect(syncCalls).toHaveLength(0);
    change = owned({ createdMap: true, beforeMarkdown: null });
    await expect(review.undoAgentChange(WORKSPACE, "c-1", agent)).rejects.toMatchObject({ code: "AGENT_WRITE_REQUIRED" });
    rights = { access: "write", areas: { Arbeit: "read" } };
    change = owned();
    const refused = await review.undoAgentChange(WORKSPACE, "c-1", agent).catch((error) => error);
    expect(refused).toMatchObject({ status: 403, code: "AGENT_READ_ONLY" });
    expect(refused.message).toContain('"Arbeit"');
  });
});

describe("an agent's undo does not bring a release back (#636)", () => {
  const RELEASED = `---\ntype: Learning\nautor: "Human"\nfreigabe: "freigegeben"\nfreigegeben_von: "Max"\nfreigegeben_am: "2026-01-01"\n---\n\n${MAP}`;
  // For example a map the agent deleted and created again under the old name, up to the old version.
  const RECREATED = `---\ntype: Learning\nautor: "OpenClaw"\nfreigabe: "zur-freigabe"\n---\n\n${NEXT}`;
  const agentActor = { kind: "agent" as const, userId: USER, tokenId: TOKEN, agentName: "OpenClaw" };
  beforeEach(() => {
    current = { id: "doc-2", filename: "Arbeit – Plan.md", markdown: RECREATED, version: 4 };
    change = { id: "c-1", tokenId: TOKEN, origin: "agent", agentName: "OpenClaw", filename: "Arbeit – Plan.md", area: "Arbeit", afterVersion: 4, undoneAt: null, undoable: true, beforeMarkdown: RELEASED, createdMap: false };
  });

  test("a direct undo restores the text as waiting for release", async () => {
    await review.undoAgentChange(WORKSPACE, "c-1", agentActor);
    const stored = syncCalls[0]!.input.markdown as string;
    expect(stored).toContain("Ziel");
    expect(stored).toContain("zur-freigabe");
    expect(stored).not.toContain("freigegeben_von");
  });

  test("an undo proposal carries no release either", async () => {
    rights = { access: "propose", areas: {} };
    await review.undoAgentChange(WORKSPACE, "c-1", agentActor);
    expect(proposed[0]!.markdown as string).toContain("zur-freigabe");
    expect(proposed[0]!.markdown as string).not.toContain("freigegeben_von");
  });

  test("the owner's undo restores the state as it was", async () => {
    await review.undoAgentChange(WORKSPACE, "c-1", { kind: "owner", userId: USER, name: "Olivia" });
    expect(syncCalls[0]!.input.markdown).toBe(RELEASED);
  });

  test("an agent's undo does not delete a map that carries a reviewer list", async () => {
    current = { id: "doc-2", filename: "Arbeit – index.md", markdown: "---\nreviewers:\n  - anna\n---\n\n# Index\n", version: 4 };
    change = { ...change, filename: "Arbeit – index.md", beforeMarkdown: null, createdMap: true };
    await expect(review.undoAgentChange(WORKSPACE, "c-1", agentActor)).rejects.toMatchObject({ status: 403, code: "AGENT_REVIEWERS_FORBIDDEN" });
    expect(syncCalls).toEqual([]);
  });
});
