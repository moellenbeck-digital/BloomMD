import { beforeEach, describe, expect, mock, test } from "bun:test";
import { parseFile } from "@bloommd/core/parser";

const USER = "11111111-1111-4111-8111-111111111111";
const WORKSPACE = "22222222-2222-4222-8222-222222222222";
let identity: Record<string, unknown> = {};
let rights: { access: string; areas: Record<string, string> } = { access: "propose", areas: {} };
let start: Record<string, unknown> | null = null;
let changes: Array<Record<string, unknown>> = [];
let maps: Record<string, string> = {};
const events: Array<Record<string, any>> = [];
const lookups: Array<Record<string, unknown>> = [];
const stored: string[] = [];
const storedFreigabe: string[] = [];

mock.module("../../../../../lib/auth", () => ({ getApiRequestIdentity: async () => identity }));
mock.module("../../../../../lib/mindmap-storage", () => ({
  getMindmapStorage: async () => ({
    read: async (filename: string) => {
      if (!(filename in maps)) throw new Error("Document not found.");
      return parseFile(filename, maps[filename]!);
    },
    write: async (doc: { filePath: string; frontmatter: Record<string, unknown> }) => {
      stored.push(doc.filePath);
      storedFreigabe.push(String(doc.frontmatter.freigabe));
    },
  }),
}));
mock.module("../../../../../lib/db", () => ({
  consumeRateLimit: async () => null,
  normalizeUuid: (value: string | undefined | null) => value ?? null,
  getWorkspaceForUser: async (_user: string, workspaceId?: string | null) => ({ id: workspaceId ?? WORKSPACE }),
  getAgentTokenRights: async () => rights,
  findAgentGateStart: async (input: Record<string, unknown>) => {
    lookups.push(input);
    return start;
  },
  listAgentGateChanges: async () => changes,
  recordAgentGateEvent: async (input: Record<string, any>) => {
    events.push(input);
    return { id: `note-${events.length}`, createdAt: "2026-12-05T12:00:00.000Z" };
  },
}));

const route = await import("./route");

const post = (body: unknown, headers: Record<string, string> = {}) =>
  route.POST(new Request("https://app.bloommd.test/api/mindmaps/agent-access/gate-finish", { method: "POST", headers: { "content-type": "application/json", ...headers }, body: typeof body === "string" ? body : JSON.stringify(body) }));

function learning(fields: Record<string, string>): string {
  return ["---", "title: Regel", ...Object.entries(fields).map(([key, value]) => `${key}: ${value}`), "---", "# Regel <!-- bloommd:id=root -->", "", "## Text <!-- bloommd:id=n1 -->", "", "Inhalt", ""].join("\n");
}

const COMPLETE = { type: "learning", status: "neu", owner: "coder", review_by: "2027-01-31", source: "Ticket 600" };
const NEU = "Learnings › dev-team – Neu.md";
const written = (filename = NEU) => ({ event: "written", filename, area: "Learnings/dev-team", proposalId: null, proposedMarkdown: null, createdAt: "2026-12-05T11:05:00.000Z" });

describe("POST /api/mindmaps/agent-access/gate-finish (#600)", () => {
  beforeEach(() => {
    identity = { authKind: "access-token", userId: USER, tokenId: "tok-1", agentName: "OpenClaw", tokenScope: "write", tokenWorkspaceIds: [WORKSPACE] };
    rights = { access: "read", areas: { "Learnings/dev-team": "write", Privat: "kein" } };
    start = { id: "start-1", area: "Learnings/dev-team", createdAt: "2026-12-05T11:00:00.000Z" };
    changes = [];
    maps = { [NEU]: learning(COMPLETE) };
    events.length = 0;
    lookups.length = 0;
    stored.length = 0;
    storedFreigabe.length = 0;
  });

  test("K1: a changed knowledge map with owner, review_by and source is green; the checked map is in the answer and the finish note is stored", async () => {
    changes = [written()];
    const response = await post({ task: " T1 " });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ finishId: "note-1", agent: "OpenClaw", startId: "start-1", at: "2026-12-05T12:00:00.000Z", ok: true, maps: [{ path: NEU, via: "written", wissen: true }], findings: [], nothingNew: null, zur_freigabe: [NEU] });
    expect(stored).toEqual([NEU]);
    expect(storedFreigabe).toEqual(["zur-freigabe"]);
    expect(lookups).toEqual([{ workspaceId: WORKSPACE, tokenId: "tok-1", task: "T1" }]);
    expect(events).toHaveLength(1);
    expect(events[0]!).toMatchObject({ tokenId: "tok-1", workspaceId: WORKSPACE, agentName: "OpenClaw", event: "gate_finish", area: "Learnings/dev-team", task: "T1", summary: "T1: grün, 1 Map(s) geprüft" });
    expect(events[0]!.details).toEqual({ startId: "start-1", ok: true, maps: [{ path: NEU, via: "written", wissen: true }], findings: [], nothingNew: null, zur_freigabe: [NEU] });
  });

  test("K2: nothing changed and no reason is red with kein_wissen; K3: with a reason it is green and the reason is in the note", async () => {
    const red = await (await post({ task: "T1" })).json();
    expect(red).toMatchObject({ ok: false, maps: [], findings: [{ code: "kein_wissen" }] });
    expect(events[0]!.details.ok).toBe(false);
    const green = await (await post({ task: "T1", nothingNew: "Nur Konfiguration geändert" })).json();
    expect(green).toMatchObject({ ok: true, findings: [], nothingNew: "Nur Konfiguration geändert" });
    expect(events[1]!).toMatchObject({ summary: "T1: grün, 0 Map(s) geprüft — nichts Neues: Nur Konfiguration geändert" });
    expect(events[1]!.details.nothingNew).toBe("Nur Konfiguration geändert");
    // An empty, multi-line or too long reason is no reason.
    for (const nothingNew of ["", "  ", "a\nb", "x".repeat(501)]) expect(await (await post({ task: "T1", nothingNew })).json()).toMatchObject({ ok: false, findings: [{ code: "kein_wissen" }] });
  });

  test("K4: a missing or invalid owner, review_by or source is one finding each, with path and field", async () => {
    maps = { [NEU]: learning({ type: "learning" }), "Learnings › dev-team – Zwei.md": learning({ ...COMPLETE, owner: "''", review_by: "morgen" }) };
    changes = [written(), written("Learnings › dev-team – Zwei.md")];
    const body = await (await post({ task: "T1" })).json();
    expect(body.ok).toBe(false);
    expect(body.findings.map((finding: Record<string, string>) => [finding.path, finding.field, finding.problem])).toEqual([
      [NEU, "owner", "fehlt"],
      [NEU, "review_by", "fehlt"],
      [NEU, "source", "fehlt"],
      ["Learnings › dev-team – Zwei.md", "owner", "ungueltig"],
      ["Learnings › dev-team – Zwei.md", "review_by", "ungueltig"],
    ]);
    expect(body.findings.every((finding: Record<string, string>) => finding.code === "pflichtfeld")).toBe(true);
    expect(events[0]!.summary).toContain("rot (pflichtfeld)");
  });

  test("a proposal is checked as proposed, not as the map stands", async () => {
    changes = [{ event: "proposed", filename: NEU, area: "Learnings/dev-team", proposalId: "p1", proposedMarkdown: learning({ type: "learning", owner: "coder", review_by: "2027-01-31" }), createdAt: "2026-12-05T11:05:00.000Z" }];
    const body = await (await post({ task: "T1" })).json();
    expect(body.maps).toEqual([{ path: NEU, via: "proposed", wissen: true }]);
    expect(body.findings).toMatchObject([{ code: "pflichtfeld", path: NEU, field: "source", problem: "fehlt" }]);
  });

  test("a map that is no knowledge map does not count as knowledge", async () => {
    maps = { [NEU]: ["# Notiz <!-- bloommd:id=root -->", "", "## Text <!-- bloommd:id=n1 -->", ""].join("\n") };
    changes = [written()];
    expect(await (await post({ task: "T1" })).json()).toMatchObject({ ok: false, maps: [{ path: NEU, via: "written", wissen: false }], findings: [{ code: "kein_wissen" }] });
  });

  test("K5: without a start note of this token and task it is red with kein_startvermerk, and still logged", async () => {
    start = null;
    changes = [written()];
    const body = await (await post({ task: "T2" })).json();
    expect(body).toMatchObject({ ok: false, startId: null, maps: [], findings: [{ code: "kein_startvermerk" }] });
    expect(events).toHaveLength(1);
    expect(events[0]!).toMatchObject({ event: "gate_finish", area: "", task: "T2" });
    expect(events[0]!.details).toMatchObject({ startId: null, ok: false });
  });

  test("K6: a right taken away is red with kein_recht; kein names no path and no area, read names the map; neither is read", async () => {
    maps = { [NEU]: learning(COMPLETE), "Privat – Heimlich.md": learning(COMPLETE), "Arbeit – Nur lesen.md": learning(COMPLETE) };
    rights = { access: "write", areas: { "Learnings/dev-team": "kein", Privat: "kein", Arbeit: "read" } };
    changes = [written(), written("Privat – Heimlich.md"), written("Arbeit – Nur lesen.md")];
    const response = await post({ task: "T1" });
    const text = await response.text();
    const body = JSON.parse(text);
    expect(body.ok).toBe(false);
    expect(body.maps).toEqual([]);
    expect(body.findings).toContainEqual({ code: "kein_recht", count: 2, message: expect.any(String) });
    expect(body.findings).toContainEqual({ code: "kein_recht", path: "Arbeit – Nur lesen.md", message: expect.any(String) });
    expect(text).not.toContain("Heimlich");
    expect(text).not.toContain("dev-team");
    expect(text).not.toContain("Privat");
    expect(JSON.stringify(events[0]!)).not.toContain("Heimlich");
    expect(JSON.stringify(events[0]!)).not.toContain("Privat");
  });

  test("the newest entry of a map counts; a write that is gone from the map store is not checked", async () => {
    maps = {};
    changes = [written()];
    expect(await (await post({ task: "T1" })).json()).toMatchObject({ ok: false, maps: [], findings: [{ code: "kein_wissen" }] });
  });

  test("a person's own token or a missing login has no log to write to; another workspace is refused", async () => {
    identity = { authKind: "access-token", userId: USER, tokenId: "tok-2", agentName: null, tokenScope: "write" };
    const person = await post({ task: "T" });
    expect(person.status).toBe(400);
    expect(await person.json()).toMatchObject({ code: "AGENT_TOKEN_REQUIRED" });
    identity = {};
    expect((await post({ task: "T" })).status).toBe(401);
    identity = { authKind: "access-token", userId: USER, tokenId: "tok-1", agentName: "OpenClaw", tokenScope: "write", tokenWorkspaceIds: [WORKSPACE] };
    expect((await post({ task: "T" }, { "X-BloomMD-Workspace-ID": "33333333-3333-4333-8333-333333333333" })).status).toBe(404);
    expect(events).toEqual([]);
  });

  test("bad input is a 400 and writes nothing", async () => {
    const bad: unknown[] = ["not json", {}, { task: "  " }, { task: "a\nb" }, { task: "x".repeat(201) }, { task: "T", nothingNew: 5 }, { task: "T", nothingNew: "y".repeat(5001) }];
    for (const body of bad) {
      const response = await post(body);
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ code: "INVALID_GATE_FINISH" });
    }
    expect(events).toEqual([]);
  });
});
