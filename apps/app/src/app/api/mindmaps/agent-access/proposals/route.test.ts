/** @t1298 An agent lists its own open proposals, and only those of its token. */
import { beforeEach, describe, expect, mock, test } from "bun:test";

const USER = "11111111-1111-4111-8111-111111111111";
const WORKSPACE = "22222222-2222-4222-8222-222222222222";
let identity: Record<string, unknown> = {};
const asked: Array<Record<string, unknown>> = [];
const all = [
  { id: "p-a1", tokenId: "tok-A", tool: "bloommd_create_map", filename: "Wiki – Quelle.md", area: "Wiki", baseVersion: null, summary: "Quelle", reason: null, createdAt: "2026-12-28T08:00:00Z" },
  { id: "p-a2", tokenId: "tok-A", tool: "bloommd_create_map", filename: "Privat – Plan.md", area: "Privat", baseVersion: null, summary: "Plan", reason: null, createdAt: "2026-12-28T07:00:00Z" },
  { id: "p-a3", tokenId: "tok-A", tool: "bloommd_propose_area", filename: "", area: "Finanzen", baseVersion: null, summary: "Bereich", reason: "weil", requestedAccess: "propose", createdAt: "2026-12-28T06:00:00Z" },
  { id: "p-b1", tokenId: "tok-B", tool: "bloommd_create_map", filename: "Wiki – Fremd.md", area: "Wiki", baseVersion: null, summary: "Fremd", reason: null, createdAt: "2026-12-28T08:30:00Z" },
];

mock.module("../../../../../lib/auth", () => ({ getApiRequestIdentity: async () => identity }));
mock.module("../../../../../lib/db", () => ({
  consumeRateLimit: async () => null,
  normalizeUuid: (value: string | undefined | null) => value ?? null,
  getWorkspaceForUser: async (_user: string, workspaceId?: string | null) => ({ id: workspaceId ?? WORKSPACE }),
  getAgentTokenRights: async () => ({ access: "propose", areas: { Privat: "kein" } }),
  listOwnPendingAgentProposals: async (input: { tokenId: string; includeAreaRequests?: boolean }) => {
    asked.push(input);
    return all.filter((row) => row.tokenId === input.tokenId && (input.includeAreaRequests || row.tool !== "bloommd_propose_area"));
  },
}));

const route = await import("./route");
const call = async () => (await route.GET(new Request("https://app.bloommd.test/api/mindmaps/agent-access/proposals"))).json() as Promise<{ proposals: Array<Record<string, unknown>> }>;

describe("GET /api/mindmaps/agent-access/proposals", () => {
  beforeEach(() => {
    asked.length = 0;
    identity = { authKind: "access-token", userId: USER, tokenId: "tok-A", agentName: "OpenClaw", tokenScope: "write", tokenWorkspaceIds: [WORKSPACE] };
  });

  test("lists the open proposals of the calling token, each marked proposed", async () => {
    const { proposals } = await call();
    expect(proposals.map((entry) => entry.id)).toEqual(["p-a1", "p-a3"]);
    expect(proposals.every((entry) => entry.proposed === true && entry.status === "pending")).toBe(true);
    expect(proposals[0]).toMatchObject({ kind: "map", filename: "Wiki – Quelle.md", area: "Wiki", updatesExistingMap: false });
    expect(proposals[1]).toMatchObject({ kind: "area", filename: null, requestedAccess: "propose" });
    expect(asked[0]).toMatchObject({ tokenId: "tok-A" });
  });

  test("another agent token gets its own list, never the proposals of tok-A", async () => {
    identity = { ...identity, tokenId: "tok-B", agentName: "Other" };
    const { proposals } = await call();
    expect(proposals.map((entry) => entry.id)).toEqual(["p-b1"]);
  });

  test("a proposal in an area that became kein is not listed", async () => {
    expect((await call()).proposals.map((entry) => entry.filename)).not.toContain("Privat – Plan.md");
  });

  test("a person's own token (no agent name) has no agent proposals; no login is 401", async () => {
    identity = { authKind: "access-token", userId: USER, tokenId: "tok-P", agentName: null, tokenScope: "write" };
    expect((await call()).proposals).toEqual([]);
    identity = {};
    expect((await route.GET(new Request("https://app.bloommd.test/api/mindmaps/agent-access/proposals"))).status).toBe(401);
  });
});
