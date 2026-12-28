import { beforeEach, describe, expect, mock, test } from "bun:test";

const USER = "11111111-1111-4111-8111-111111111111";
const WORKSPACE = "22222222-2222-4222-8222-222222222222";
let identity: Record<string, unknown> = {};
let rights: { access: string; areas: Record<string, string> } = { access: "kein", areas: {} };
let pending: string | null = null;
const created: Array<Record<string, any>> = [];

mock.module("../../../../../lib/auth", () => ({ getApiRequestIdentity: async () => identity }));
mock.module("../../../../../lib/db", () => ({
  consumeRateLimit: async () => null,
  normalizeUuid: (value: string | undefined | null) => value ?? null,
  getWorkspaceForUser: async (_user: string, workspaceId?: string | null) => ({ id: workspaceId ?? WORKSPACE }),
  getAgentTokenRights: async () => rights,
  findPendingAgentAreaRequest: async () => pending,
  createAgentTokenProposal: async (input: Record<string, any>) => {
    created.push(input);
    return "proposal-1";
  },
}));

const route = await import("./route");

const post = (body: unknown) =>
  route.POST(new Request("https://app.bloommd.test/api/mindmaps/agent-access/area-request", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }));

describe("POST /api/mindmaps/agent-access/area-request (#1297)", () => {
  beforeEach(() => {
    identity = { authKind: "access-token", userId: USER, tokenId: "tok-1", agentName: "OpenClaw", tokenScope: "write", tokenWorkspaceIds: [WORKSPACE] };
    rights = { access: "kein", areas: { Arbeit: "propose", Privat: "kein" } };
    pending = null;
    created.length = 0;
  });

  test("stores a request with agent token, area, reason and the right asked for; no right changes", async () => {
    const response = await post({ area: "Recherche", reason: "Quellen sammeln", access: "write" });
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({ status: "requested", proposalId: "proposal-1", area: "Recherche", access: "write" });
    expect(created).toEqual([expect.objectContaining({ tokenId: "tok-1", workspaceId: WORKSPACE, agentName: "OpenClaw", tool: "bloommd_propose_area", filename: "", area: "Recherche", reason: "Quellen sammeln", requestedAccess: "write", markdown: "" })]);
    expect(rights).toEqual({ access: "kein", areas: { Arbeit: "propose", Privat: "kein" } });
  });

  test("the right defaults to propose", async () => {
    await post({ area: "Recherche", reason: "r" });
    expect(created[0]).toMatchObject({ requestedAccess: "propose" });
  });

  test("an area with an explicit kein is asked for like any other: the answer tells nothing about it", async () => {
    const hidden = await post({ area: "Privat", reason: "r" });
    const free = await post({ area: "Gibt-es-nicht", reason: "r" });
    expect(hidden.status).toBe(free.status);
    const { proposalId: _a, area: _b, message: _m1, ...hiddenRest } = (await hidden.json()) as Record<string, string>;
    const { proposalId: _c, area: _d, message: _m2, ...freeRest } = (await free.json()) as Record<string, string>;
    expect(hiddenRest).toEqual(freeRest);
  });

  test("a right the token already has stores nothing; a higher one is requested", async () => {
    const same = await post({ area: "Arbeit/Notizen", reason: "r", access: "propose" });
    expect(await same.json()).toMatchObject({ status: "already_allowed", access: "propose" });
    expect(created).toHaveLength(0);
    expect((await post({ area: "Arbeit", reason: "r", access: "write" })).status).toBe(201);
  });

  test("a pending request for the area is returned, not stored again", async () => {
    pending = "proposal-0";
    const response = await post({ area: "Recherche", reason: "r" });
    expect(await response.json()).toMatchObject({ status: "already_requested", proposalId: "proposal-0" });
    expect(created).toHaveLength(0);
  });

  test("invalid input is 400; sessions and tokens without an agent name cannot ask", async () => {
    expect((await post({ area: "", reason: "r" })).status).toBe(400);
    expect((await post({ area: "A", reason: "r", access: "kein" })).status).toBe(400);
    identity = { authKind: "access-token", userId: USER, tokenId: "tok-2", tokenScope: "write" };
    const person = await post({ area: "A", reason: "r" });
    expect(person.status).toBe(400);
    expect(await person.json()).toMatchObject({ code: "AGENT_TOKEN_REQUIRED" });
    identity = {};
    expect((await post({ area: "A", reason: "r" })).status).toBe(401);
    expect(created).toHaveLength(0);
  });
});
