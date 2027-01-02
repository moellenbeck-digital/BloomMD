/** @t1298 The owner's list stays with the owner; the badge number comes from `?count=1`. */
import { beforeEach, describe, expect, mock, test } from "bun:test";

const USER = "11111111-1111-4111-8111-111111111111";
const WORKSPACE = "22222222-2222-4222-8222-222222222222";
let identity: Record<string, unknown> = {};
let role: "owner" | "member" = "owner";
let pending = 3;
const listed: Array<Record<string, unknown>> = [];

mock.module("../../../../../lib/auth", () => ({ getApiRequestIdentity: async () => identity }));
mock.module("../../../../../lib/db", () => ({
  listCloudDocuments: async () => ({ documents: [] }),
  consumeRateLimit: async () => null,
  normalizeUuid: (value: string | undefined | null) => value ?? null,
  getWorkspaceForUser: async () => ({ id: WORKSPACE, name: "Team", slug: "team", kind: "team", role }),
  // Bun shares module mocks across test files; every export agent-review imports must exist.
  completeAgentTokenUndo: async () => true,
  createAgentTokenProposal: async () => "p-x",
  getAgentTokenChangeForUndo: async () => null,
  getAgentTokenRights: async () => ({ access: "propose", areas: {} }),
  getAgentTokenProposal: async () => null,
  finishAgentTokenProposal: async () => "c-1",
  setAgentTokenRights: async (input: { rights: unknown }) => input.rights,
  readCloudDocument: async () => null,
  countPendingAgentProposals: async () => pending,
  listAgentTokenProposals: async (input: Record<string, unknown>) => { listed.push(input); return []; },
}));
mock.module("../../../../../lib/sync-room-status", () => ({
  SyncMutationError: class SyncMutationError extends Error {},
  createThroughSyncServer: async () => { throw new Error("not used"); },
  deleteThroughSyncServer: async () => { throw new Error("not used"); },
  writeThroughSyncServer: async () => { throw new Error("not used"); },
}));

const { GET } = await import("./route");
const call = (query = "") => GET(new Request(`https://app.bloommd.test/api/workspaces/${WORKSPACE}/agent-token-proposals${query}`), { params: Promise.resolve({ workspaceId: WORKSPACE }) });

describe("GET agent-token-proposals", () => {
  beforeEach(() => {
    identity = { authKind: "session", userId: USER, email: "owner@example.test" };
    role = "owner";
    pending = 3;
    listed.length = 0;
  });

  test("count=1 answers with the number of open proposals only", async () => {
    const response = await call("?count=1");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ workspaceId: WORKSPACE, pending: 3 });
    expect(listed).toEqual([]);
  });

  test("0 open proposals is a 0, which shows no badge", async () => {
    pending = 0;
    expect(await (await call("?count=1")).json()).toMatchObject({ pending: 0 });
  });

  test("the list is for the owner: a member and an agent token are refused, also for the count", async () => {
    role = "member";
    expect((await call()).status).toBe(403);
    expect((await call("?count=1")).status).toBe(403);
    role = "owner";
    identity = { authKind: "access-token", userId: USER, tokenId: "tok-1", agentName: "OpenClaw", tokenScope: "write" };
    expect((await call()).status).toBe(403);
    expect((await call("?count=1")).status).toBe(403);
  });

  test("without a query the list is still the pending list", async () => {
    expect((await call()).status).toBe(200);
    expect(listed).toMatchObject([{ status: "pending" }]);
  });
});
