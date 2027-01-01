/**
 * `agent gate start` in the cloud (#599) against a real Postgres: the route checks the right of the agent
 * token on the server, writes the start note (event gate_start, details task/access/maps) or logs the refusal
 * (gate_denied), the owner sees both in the change log, the agent's own log hides what lies in an area with
 * `kein`, and `findAgentGateStart` finds the newest note by token and task. The route runs as a handler on real
 * Request objects. Runs only with BLOOMMD_TEST_DATABASE_URL (a throwaway database; it is migrated here),
 * e.g. `docker run -d -e POSTGRES_PASSWORD=qa -p 55433:5432 pgvector/pgvector:pg17`.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { testDatabaseUrl } from "./db-test-url";

const url = testDatabaseUrl();
const BASE = "https://app.bloommd.test";

type Handler = (request: Request) => Promise<Response>;

describe.skipIf(!url)("agent gate start (Postgres)", () => {
  let db: typeof import("../../apps/app/src/lib/db");
  let sql: import("../../apps/app/node_modules/postgres").Sql;
  let gate: { POST: Handler };
  let changes: { GET: Handler };
  let ownerId: string;
  let workspaceId: string;
  const run = Date.now().toString(36);
  const dataDir = mkdtempSync(join(tmpdir(), "bloom-agent-gate-start-"));

  const agent = async (name: string, rights: { access: "kein" | "read" | "propose" | "write"; areas?: Record<string, "kein" | "read" | "propose" | "write"> }) => {
    const created = await db.createAccessToken({ userId: ownerId, name: `${name} ${run}`, scope: "write", agentName: name });
    await db.setAgentTokenRights({ userId: ownerId, workspaceId, tokenId: created.id, rights: { access: rights.access, areas: rights.areas ?? {} } });
    return { id: created.id, token: created.token, name };
  };
  const start = async (token: string, body: unknown) => {
    const response = await gate.POST(new Request(`${BASE}/api/mindmaps/agent-access/gate-start`, { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", "X-BloomMD-Workspace-ID": workspaceId }, body: JSON.stringify(body) }));
    return { status: response.status, body: (await response.json().catch(() => null)) as Record<string, unknown> | null };
  };

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    process.env.BLOOMMD_AUTH_SECRET = "agent-gate-start-auth-secret-with-enough-entropy";
    process.env.BLOOMMD_DIR = dataDir;
    db = await import("../../apps/app/src/lib/db");
    const postgres = (await import("../../apps/app/node_modules/postgres")).default;
    sql = postgres(url!, { max: 2 });
    await db.migrateMarketSchema();
    const apiRoot = "../../apps/app/src/app/api/mindmaps/agent-access";
    gate = (await import(`${apiRoot}/gate-start/route`)) as unknown as { POST: Handler };
    changes = (await import(`${apiRoot}/changes/route`)) as unknown as { GET: Handler };
    ownerId = (await db.upsertMarketUser({ provider: "password", email: `owner-gate-start-${run}@bloommd.test`, name: "Olivia Owner" }))!.id;
    workspaceId = (await db.createTeamWorkspace({ userId: ownerId, name: `Gate start ${run}` })).id;
  });

  afterAll(async () => {
    await sql?.end();
    rmSync(dataDir, { recursive: true, force: true });
  });

  test("the migration is idempotent and leaves the widened event check and the details column in place", async () => {
    await db.migrateMarketSchema();
    await db.migrateMarketSchema();
    const columns = await sql`select column_name from information_schema.columns where table_name = 'bloom_agent_token_changes' and column_name = 'details'`;
    expect(columns).toHaveLength(1);
    const checks = await sql`select pg_get_constraintdef(oid) as definition from pg_constraint where conrelid = 'bloom_agent_token_changes'::regclass and conname = 'bloom_agent_token_changes_event_check'`;
    expect(checks).toHaveLength(1);
    expect(String(checks[0]!.definition)).toContain("gate_start");
    expect(String(checks[0]!.definition)).toContain("gate_denied");
  });

  test("an allowed start is stored with task, access and maps; the lookup finds the newest note by token and task", async () => {
    const coder = await agent("coder", { access: "kein", areas: { "Learnings/dev-team": "read" } });
    const maps = [{ path: "Learnings › dev-team – Neu.md", version: "3" }];
    const first = await start(coder.token, { task: `T-${run}`, area: "Learnings/dev-team", maps });
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({ agent: "coder", access: "read" });
    const second = await start(coder.token, { task: `T-${run}`, area: "Learnings/dev-team/unter", maps: [] });
    expect(second.status).toBe(200);
    await start(coder.token, { task: `Andere-${run}`, area: "Learnings/dev-team" });

    const note = await db.findAgentGateStart({ workspaceId, tokenId: coder.id, task: `T-${run}` });
    expect(note).toMatchObject({ id: second.body!.startId, event: "gate_start", agentName: "coder", area: "Learnings/dev-team/unter", undoable: false });
    expect(note?.details).toEqual({ task: `T-${run}`, access: "read", maps: [] });
    const older = (await db.listAgentTokenChanges({ userId: ownerId, workspaceId, tokenId: coder.id, limit: 50 })).find((entry) => entry.id === first.body!.startId);
    expect(older?.details).toEqual({ task: `T-${run}`, access: "read", maps });
    expect(await db.findAgentGateStart({ workspaceId, tokenId: coder.id, task: `Gibt-es-nicht-${run}` })).toBeNull();
    // Another token has no note for this task.
    const other = await agent("tester", { access: "read" });
    expect(await db.findAgentGateStart({ workspaceId, tokenId: other.id, task: `T-${run}` })).toBeNull();
  });

  test("kein: 403 with no area or access in the answer, no start note, the refusal is logged for the owner and hidden from the agent", async () => {
    const coder = await agent("coder-kein", { access: "read", areas: { Privat: "kein" } });
    const refused = await start(coder.token, { task: `T-kein-${run}`, area: "Privat/Intern" });
    expect(refused.status).toBe(403);
    expect(refused.body).toEqual({ error: 'The agent "coder-kein" has no access to this area.', code: "AGENT_NO_ACCESS" });
    expect(await db.findAgentGateStart({ workspaceId, tokenId: coder.id, task: `T-kein-${run}` })).toBeNull();
    const events = (await db.listAgentTokenChanges({ userId: ownerId, workspaceId, tokenId: coder.id, limit: 20 })).map((entry) => `${entry.event}:${entry.area}`);
    expect(events).toEqual(["gate_denied:Privat/Intern"]);
    // The agent's own log leaves out the refusal (an area it may not see) but shows an allowed start.
    await start(coder.token, { task: `T-ok-${run}`, area: "Learnings" });
    const own = await changes.GET(new Request(`${BASE}/api/mindmaps/agent-access/changes?limit=20`, { headers: { Authorization: `Bearer ${coder.token}`, "X-BloomMD-Workspace-ID": workspaceId } }));
    const list = ((await own.json()) as { changes: Array<{ event: string; area: string }> }).changes;
    expect(list.map((entry) => entry.event)).toEqual(["gate_start"]);
  });

  test("a person's own token and bad input write nothing", async () => {
    const own = (await db.createAccessToken({ userId: ownerId, name: `Person ${run}`, scope: "write" })).token;
    expect((await start(own, { task: "T", area: "Learnings" })).status).toBe(400);
    const coder = await agent("coder-input", { access: "write" });
    expect((await start(coder.token, { task: "a\nb", area: "Learnings" })).status).toBe(400);
    expect((await start(coder.token, { task: "T" })).status).toBe(400);
    expect(await db.listAgentTokenChanges({ userId: ownerId, workspaceId, tokenId: coder.id, limit: 20 })).toEqual([]);
  });
});
