import { beforeEach, describe, expect, mock, test } from "bun:test";

const USER = "11111111-1111-4111-8111-111111111111";
const WORKSPACE = "22222222-2222-4222-8222-222222222222";
let identity: Record<string, unknown> = {};
let rights: { access: string; areas: Record<string, string> } = { access: "propose", areas: {} };
const events: Array<Record<string, any>> = [];

mock.module("../../../../../lib/auth", () => ({ getApiRequestIdentity: async () => identity }));
mock.module("../../../../../lib/db", () => ({
  consumeRateLimit: async () => null,
  normalizeUuid: (value: string | undefined | null) => value ?? null,
  getWorkspaceForUser: async (_user: string, workspaceId?: string | null) => ({ id: workspaceId ?? WORKSPACE }),
  getAgentTokenRights: async () => rights,
  recordAgentGateEvent: async (input: Record<string, any>) => {
    events.push(input);
    return { id: `note-${events.length}`, createdAt: "2026-12-05T12:00:00.000Z" };
  },
}));

const route = await import("./route");

const post = (body: unknown, headers: Record<string, string> = {}) =>
  route.POST(new Request("https://app.bloommd.test/api/mindmaps/agent-access/gate-start", { method: "POST", headers: { "content-type": "application/json", ...headers }, body: typeof body === "string" ? body : JSON.stringify(body) }));

const maps = [{ path: "Learnings › dev-team – Neu.md", version: "7" }];

describe("POST /api/mindmaps/agent-access/gate-start (#599)", () => {
  beforeEach(() => {
    identity = { authKind: "access-token", userId: USER, tokenId: "tok-1", agentName: "OpenClaw", tokenScope: "write", tokenWorkspaceIds: [WORKSPACE] };
    rights = { access: "read", areas: { "Learnings/dev-team": "propose", Privat: "kein", "Privat/Offen": "read" } };
    events.length = 0;
  });

  test("an allowed start is stored with task, access and the maps read, and answers with the start id", async () => {
    const response = await post({ task: " T1 ", area: "Learnings/dev-team", maps });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ startId: "note-1", agent: "OpenClaw", access: "propose", at: "2026-12-05T12:00:00.000Z" });
    expect(events).toEqual([{ tokenId: "tok-1", workspaceId: WORKSPACE, agentName: "OpenClaw", event: "gate_start", area: "Learnings/dev-team", task: "T1", details: { access: "propose", maps } }]);
  });

  test("the right of the longest matching area counts, also for sub-areas; the default applies elsewhere", async () => {
    expect(await (await post({ task: "T", area: "Learnings/dev-team/unter" })).json()).toMatchObject({ access: "propose" });
    expect(await (await post({ task: "T", area: "Privat/Offen" })).json()).toMatchObject({ access: "read" });
    expect(await (await post({ task: "T", area: "Gibt/es/nicht" })).json()).toMatchObject({ access: "read" });
    rights = { access: "write", areas: {} };
    expect(await (await post({ task: "T", area: "Arbeit" })).json()).toMatchObject({ access: "write" });
  });

  test("kein is refused with 403 and no area, access or map in the answer; the refusal is logged, no start note", async () => {
    const response = await post({ task: "T1", area: "Privat", maps });
    expect(response.status).toBe(403);
    const text = await response.text();
    expect(JSON.parse(text)).toEqual({ error: 'The agent "OpenClaw" has no access to this area.', code: "AGENT_NO_ACCESS" });
    expect(text).not.toContain("Privat");
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ event: "gate_denied", area: "Privat", task: "T1", details: { access: "kein" } });
    expect(events.some((event) => event.event === "gate_start")).toBe(false);
    // The same answer for an area with `kein` as default that holds no map at all.
    rights = { access: "kein", areas: {} };
    const other = await post({ task: "T1", area: "Gibt/es/nicht" });
    expect(other.status).toBe(403);
    expect(await other.json()).toEqual({ error: 'The agent "OpenClaw" has no access to this area.', code: "AGENT_NO_ACCESS" });
  });

  test("a person's own token or a missing login has no log to write to", async () => {
    identity = { authKind: "access-token", userId: USER, tokenId: "tok-2", agentName: null, tokenScope: "write" };
    const person = await post({ task: "T", area: "Arbeit" });
    expect(person.status).toBe(400);
    expect(await person.json()).toMatchObject({ code: "AGENT_TOKEN_REQUIRED" });
    identity = {};
    expect((await post({ task: "T", area: "Arbeit" })).status).toBe(401);
    expect(events).toEqual([]);
  });

  test("another workspace is refused", async () => {
    const response = await post({ task: "T", area: "Arbeit" }, { "X-BloomMD-Workspace-ID": "33333333-3333-4333-8333-333333333333" });
    expect(response.status).toBe(404);
    expect(events).toEqual([]);
  });

  test("bad input is a 400 and writes nothing", async () => {
    const bad: unknown[] = [
      "not json",
      {},
      { task: "T" },
      { area: "Arbeit" },
      { task: "  ", area: "Arbeit" },
      { task: "a\nb", area: "Arbeit" },
      { task: "x".repeat(201), area: "Arbeit" },
      { task: "T", area: "y".repeat(201) },
      { task: "T", area: "/ /" },
      { task: "T", area: "Arbeit", maps: "nein" },
      { task: "T", area: "Arbeit", maps: [{ path: "x" }] },
      { task: "T", area: "Arbeit", maps: Array.from({ length: 51 }, (_, index) => ({ path: `m${index}`, version: "1" })) },
    ];
    for (const body of bad) {
      const response = await post(body);
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ code: "INVALID_GATE_START" });
    }
    expect(events).toEqual([]);
    expect((await post({ task: "x".repeat(200), area: "Arbeit", maps: Array.from({ length: 50 }, (_, index) => ({ path: `m${index}`, version: "1" })) })).status).toBe(200);
  });
});
