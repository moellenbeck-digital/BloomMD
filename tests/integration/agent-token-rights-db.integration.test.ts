/**
 * Server-side rights of agent tokens (#111) against a real Postgres: rights per area (longest
 * prefix wins), proposals, the change log, approval by the owner and revocation. The routes run
 * as handlers on real Request objects, the map writes go through a real sync server (in this
 * process) into the database. Runs only with BLOOMMD_TEST_DATABASE_URL (a throwaway database; it
 * is migrated here), e.g. `docker run -d -e POSTGRES_PASSWORD=qa -p 55433:5432 pgvector/pgvector:pg17`.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { testDatabaseUrl } from "./db-test-url";

const url = testDatabaseUrl();
const SYNC_SECRET = "agent-token-rights-sync-secret-with-enough-entropy";
const BASE = "https://app.bloommd.test";

type Handler = (request: Request, context: { params: Promise<never> }) => Promise<Response>;
type RouteModule = Record<"GET" | "POST" | "PUT" | "PATCH" | "DELETE", Handler>;

interface Body {
  code?: string;
  mode?: string;
  proposalId?: string;
  changeId?: string;
  changes?: Array<{ id: string; agentName: string; event: string; reviewerName: string | null }>;
  proposals?: Array<{ id: string; kind?: string; agentName?: string; area?: string; reason?: string | null; requestedAccess?: string | null }>;
  allowedAreas?: Array<{ area: string; access: string }>;
  error?: string;
  tokens?: Array<{ tokenId: string }>;
}

interface Reply {
  status: number;
  body: Body | null;
}

describe.skipIf(!url)("agent token rights (Postgres, real sync server)", () => {
  let db: typeof import("../../apps/app/src/lib/db");
  let sql: import("../../apps/app/node_modules/postgres").Sql;
  let stopSync: () => Promise<void> = async () => undefined;
  const run = Date.now().toString(36);

  // Route handlers, loaded after DATABASE_URL and the sync environment are set.
  let routes: {
    mindmap: RouteModule;
    mindmaps: RouteModule;
    nodes: RouteModule;
    syncTicket: RouteModule;
    rights: RouteModule;
    proposals: RouteModule;
    proposal: RouteModule;
    log: RouteModule;
    logChange: RouteModule;
    selfChanges: RouteModule;
    selfUndo: RouteModule;
    selfRights: RouteModule;
    areaRequest: RouteModule;
    legacyProposal: RouteModule;
    ownProposals: RouteModule;
  };

  let aliceId: string;
  let bobId: string;
  let carolId: string;
  let teamA: string;
  let teamB: string;
  let ownerToken: string; // Alice's own token (no agent name): the "browser" owner
  let bobToken: string;
  let carolToken: string;

  const call = async (handler: Handler, method: string, path: string, token: string, options: { body?: unknown; workspace?: string; params?: Record<string, string> } = {}): Promise<Reply> => {
    const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
    if (options.body !== undefined) headers["Content-Type"] = "application/json";
    if (options.workspace) headers["X-BloomMD-Workspace-ID"] = options.workspace;
    const response = await handler(new Request(`${BASE}${path}`, { method, headers, body: options.body === undefined ? undefined : JSON.stringify(options.body) }), { params: Promise.resolve(options.params ?? {}) as Promise<never> });
    return { status: response.status, body: (await response.json().catch(() => null)) as Reply["body"] };
  };

  const agent = async (userId: string, name: string, workspaceIds?: string[]) => {
    const created = await db.createAccessToken({ userId, name: `${name} ${run}`, scope: "write", agentName: name, workspaceIds });
    return { id: created.id, token: created.token, name };
  };

  // E4 = V2 (#705): a token without a row has no access, so a token that is meant to propose gets `propose` set explicitly.
  const proposer = async (userId: string, name: string) => {
    const bot = await agent(userId, name);
    expect((await setRights(ownerToken, bot.id, "propose")).status).toBe(200);
    return bot;
  };

  const area = (path: string) => `Learnings › ${path}`;
  const createMap = async (filename: string, workspaceId = teamA, userId = aliceId) => {
    await db.writeCloudDocument({ userId, workspaceId, filename, markdown: `# ${filename}\n\nStart.\n`, frontmatter: {} });
    return filename;
  };
  const markdownOf = async (filename: string, workspaceId = teamA, userId = aliceId) => (await db.readCloudDocument(userId, filename, workspaceId))?.markdown ?? null;
  const edit = (marker: string) => `# Karte\n\n## ${marker}\n\nvom Agenten\n`;

  const putMap = (filename: string, token: string, marker: string, workspace = teamA) =>
    call(routes.mindmap.PUT, "PUT", `/api/mindmaps/${encodeURIComponent(filename)}`, token, { body: { markdown: edit(marker), overwrite: true, agentMeta: { tool: "test", reason: `Grund ${marker}`, source: "integration" } }, workspace, params: { filename } });

  const setRights = (token: string, tokenId: string, access: string, areas: Record<string, string> = {}, workspaceId = teamA) =>
    call(routes.rights.PUT, "PUT", `/api/workspaces/${workspaceId}/agent-rights`, token, { body: { tokenId, access, areas }, params: { workspaceId } });

  const count = async (table: string, where: string, ...values: string[]) => Number((await sql.unsafe(`select count(*)::int as n from ${table} where ${where}`, values))[0]!.n);
  const pendingProposals = (workspaceId = teamA) => count("bloom_agent_token_proposals", "workspace_id = $1 and status = 'pending'", workspaceId);

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    process.env.BLOOMMD_SYNC_SECRET = SYNC_SECRET;
    process.env.BLOOMMD_AUTH_SECRET = "agent-token-rights-auth-secret-with-enough-entropy";
    db = await import("../../apps/app/src/lib/db");
    const postgres = (await import("../../apps/app/node_modules/postgres")).default;
    sql = postgres(url!, { max: 2 });
    await db.migrateMarketSchema();
    // The owner routes allow 120 changes per hour and source address; earlier runs on this database must not count.
    await sql`delete from bloom_rate_limits where action in ('agent-rights-manage', 'agent-area-request')`;

    // A real sync server on the same database: the map writes of the routes go through it.
    const { createRoomManager } = await import("../../packages/sync/src/rooms");
    const { createSyncServer } = await import("../../packages/sync/src/server");
    const { createDatabasePersistence } = await import("../../packages/sync/src/persistence");
    const baseDir = mkdtempSync(join(tmpdir(), "bloom-agent-rights-"));
    const config = { baseDir, port: 0, persistDebounceMs: 20, destroyDelayMs: 20, syncSecret: SYNC_SECRET, databaseUrl: url };
    const roomManager = createRoomManager(config, createDatabasePersistence(url!));
    const { app, websocket } = createSyncServer(roomManager, config);
    const server = Bun.serve({ port: 0, fetch: app.fetch, websocket });
    process.env.BLOOMMD_SYNC_INTERNAL_URL = `http://127.0.0.1:${server.port}`;
    process.env.NEXT_PUBLIC_SYNC_URL = `http://127.0.0.1:${server.port}`;
    stopSync = async () => {
      await server.stop(true);
      rmSync(baseDir, { recursive: true, force: true });
    };

    const apiRoot = "../../apps/app/src/app/api";
    routes = {
      mindmap: (await import(`${apiRoot}/mindmaps/[filename]/route`)) as unknown as RouteModule,
      mindmaps: (await import(`${apiRoot}/mindmaps/route`)) as unknown as RouteModule,
      nodes: (await import(`${apiRoot}/mindmaps/[filename]/nodes/route`)) as unknown as RouteModule,
      syncTicket: (await import(`${apiRoot}/sync-ticket/route`)) as unknown as RouteModule,
      rights: (await import(`${apiRoot}/workspaces/[workspaceId]/agent-rights/route`)) as unknown as RouteModule,
      proposals: (await import(`${apiRoot}/workspaces/[workspaceId]/agent-token-proposals/route`)) as unknown as RouteModule,
      proposal: (await import(`${apiRoot}/workspaces/[workspaceId]/agent-token-proposals/[proposalId]/route`)) as unknown as RouteModule,
      log: (await import(`${apiRoot}/workspaces/[workspaceId]/agent-log/route`)) as unknown as RouteModule,
      logChange: (await import(`${apiRoot}/workspaces/[workspaceId]/agent-log/[changeId]/route`)) as unknown as RouteModule,
      selfChanges: (await import(`${apiRoot}/mindmaps/agent-access/changes/route`)) as unknown as RouteModule,
      selfUndo: (await import(`${apiRoot}/mindmaps/agent-access/undo/route`)) as unknown as RouteModule,
      selfRights: (await import(`${apiRoot}/mindmaps/agent-access/rights/route`)) as unknown as RouteModule,
      areaRequest: (await import(`${apiRoot}/mindmaps/agent-access/area-request/route`)) as unknown as RouteModule,
      legacyProposal: (await import(`${apiRoot}/workspaces/[workspaceId]/agent-proposals/[proposalId]/route`)) as unknown as RouteModule,
      ownProposals: (await import(`${apiRoot}/mindmaps/agent-access/proposals/route`)) as unknown as RouteModule,
    };

    aliceId = (await db.upsertMarketUser({ provider: "password", email: `alice-${run}@bloommd.test`, name: "Alice Owner" }))!.id;
    bobId = (await db.upsertMarketUser({ provider: "password", email: `bob-${run}@bloommd.test`, name: "Bob" }))!.id;
    carolId = (await db.upsertMarketUser({ provider: "password", email: `carol-${run}@bloommd.test`, name: "Carol" }))!.id;
    teamA = (await db.createTeamWorkspace({ userId: aliceId, name: `Team A ${run}` })).id;
    teamB = (await db.createTeamWorkspace({ userId: bobId, name: `Team B ${run}` })).id;
    await sql`insert into bloom_workspace_members (workspace_id, user_id, role) values (${teamA}, ${carolId}, 'editor')`;
    ownerToken = (await db.createAccessToken({ userId: aliceId, name: `Alice ${run}`, scope: "write" })).token;
    bobToken = (await db.createAccessToken({ userId: bobId, name: `Bob ${run}`, scope: "write" })).token;
    carolToken = (await db.createAccessToken({ userId: carolId, name: `Carol ${run}`, scope: "write" })).token;
  });

  afterAll(async () => {
    await stopSync();
    await sql?.end();
  });

  test("the migration created the four tables, and a second run changes nothing", async () => {
    const tables = ["bloom_agent_token_rights", "bloom_agent_token_area_rights", "bloom_agent_token_proposals", "bloom_agent_token_changes"];
    for (const table of tables) expect(await count("information_schema.tables", "table_schema = 'public' and table_name = $1", table)).toBe(1);
    await db.migrateMarketSchema();
    for (const table of tables) expect(await count("information_schema.tables", "table_schema = 'public' and table_name = $1", table)).toBe(1);
  });

  test("E4 = V2 (#705): without a row the token has no access: no map is found, nothing is created or proposed (404 AREA_UNKNOWN, #1297)", async () => {
    const file = await createMap(area("dev-team – ohne Recht.md"));
    const bot = await agent(aliceId, "Ohne-Recht");
    expect(await db.getAgentTokenRights(bot.id, teamA)).toEqual({ access: "kein", areas: {} });
    const before = await markdownOf(file);
    const proposals = await pendingProposals();

    // List, read and write of an existing map answer as for a map that does not exist.
    const listed = await call(routes.mindmaps.GET, "GET", "/api/mindmaps", bot.token, { workspace: teamA });
    expect(listed.status).toBe(200);
    expect(JSON.stringify(listed.body)).not.toContain("ohne Recht");
    expect((await call(routes.mindmap.GET, "GET", `/api/mindmaps/${encodeURIComponent(file)}`, bot.token, { workspace: teamA, params: { filename: file } })).status).toBe(404);
    const put = await putMap(file, bot.token, "ohne-recht");
    expect(put.status).not.toBe(200);
    expect(put.status).not.toBe(202);
    // Creating a map, or proposing one, is refused: the token has no rule for the area, so the area does not exist for it (#1297).
    const create = await call(routes.mindmaps.POST, "POST", "/api/mindmaps", bot.token, { body: { filename: area("dev-team – neu ohne Recht.md"), markdown: edit("neu") }, workspace: teamA });
    expect(create.status).toBe(404);
    expect(create.body).toMatchObject({ code: "AREA_UNKNOWN", allowedAreas: [] });
    expect(await markdownOf(file)).toBe(before);
    expect(await markdownOf(area("dev-team – neu ohne Recht.md"))).toBeNull();
    expect(await pendingProposals()).toBe(proposals);
    expect(await count("bloom_agent_token_changes", "access_token_id = $1", bot.id)).toBe(0);

    // The owner sees the token as not set: `kein`, not configured.
    const tokens = await call(routes.rights.GET, "GET", `/api/workspaces/${teamA}/agent-rights`, ownerToken, { params: { workspaceId: teamA } });
    const entry = (tokens.body as unknown as { tokens: Array<{ tokenId: string; configured: boolean; rights: unknown }> }).tokens.find((token) => token.tokenId === bot.id);
    expect(entry).toMatchObject({ configured: false, rights: { access: "kein", areas: {} } });
    // Invalid ids end in `kein`, too.
    expect(await db.getAgentTokenRights("kein-uuid", teamA)).toEqual({ access: "kein", areas: {} });
    expect(await db.getAgentTokenRights(bot.id, "kein-uuid")).toEqual({ access: "kein", areas: {} });
  });

  test("E4 = V2 (#705): the migration changes only the column default; a stored propose stays, a token without a row stays without", async () => {
    const proposing = await proposer(aliceId, "Bleibt-Propose");
    const bare = await agent(aliceId, "Bleibt-Ohne");
    await sql`alter table bloom_agent_token_rights alter column default_access set default 'propose'`;
    await db.migrateMarketSchema();
    const [column] = await sql`select column_default from information_schema.columns where table_schema = current_schema() and table_name = 'bloom_agent_token_rights' and column_name = 'default_access'`;
    expect(String(column!.column_default)).toContain("'kein'");
    expect(await db.getAgentTokenRights(proposing.id, teamA)).toEqual({ access: "propose", areas: {} });
    expect(await db.getAgentTokenRights(bare.id, teamA)).toEqual({ access: "kein", areas: {} });
    expect(await count("bloom_agent_token_rights", "access_token_id = $1", bare.id)).toBe(0);
    // A row inserted without a value now carries `kein`.
    await sql`insert into bloom_agent_token_rights (access_token_id, workspace_id) values (${bare.id}, ${teamA})`;
    expect((await sql`select default_access from bloom_agent_token_rights where access_token_id = ${bare.id}`)[0]).toMatchObject({ default_access: "kein" });
  });

  test("read is refused with 403 AGENT_READ_ONLY on every way of changing a map; reading still works", async () => {
    const file = await createMap(area("dev-team – lesen.md"));
    const bot = await agent(aliceId, "Nur-Lesen");
    expect((await setRights(ownerToken, bot.id, "read")).status).toBe(200);
    const before = await markdownOf(file);
    const proposals = await pendingProposals();

    const put = await putMap(file, bot.token, "lesen");
    expect(put.status).toBe(403);
    expect(put.body).toMatchObject({ code: "AGENT_READ_ONLY", access: "read", area: "Learnings/dev-team" });
    const create = await call(routes.mindmaps.POST, "POST", "/api/mindmaps", bot.token, { body: { filename: area("dev-team – neu per read.md"), markdown: edit("neu") }, workspace: teamA });
    expect(create.status).toBe(403);
    expect(create.body).toMatchObject({ code: "AGENT_READ_ONLY" });
    const node = await call(routes.nodes.POST, "POST", `/api/mindmaps/${encodeURIComponent(file)}/nodes`, bot.token, { body: { nodes: [{ title: "Neu" }] }, workspace: teamA, params: { filename: file } });
    expect(node.status).toBe(403);
    expect(node.body).toMatchObject({ code: "AGENT_READ_ONLY" });
    for (const [method, handler] of [["PATCH", routes.mindmap.PATCH], ["DELETE", routes.mindmap.DELETE]] as const) {
      const answer = await call(handler, method, `/api/mindmaps/${encodeURIComponent(file)}`, bot.token, { body: { newFilename: area("dev-team – umbenannt.md") }, workspace: teamA, params: { filename: file } });
      expect(answer.status).toBe(403);
      expect(answer.body).toMatchObject({ code: "AGENT_WRITE_REQUIRED" });
    }

    expect(await markdownOf(file)).toBe(before);
    expect(await markdownOf(area("dev-team – neu per read.md"))).toBeNull();
    expect(await pendingProposals()).toBe(proposals);
    expect((await call(routes.mindmap.GET, "GET", `/api/mindmaps/${encodeURIComponent(file)}`, bot.token, { workspace: teamA, params: { filename: file } })).status).toBe(200);
  });

  test("propose stores a proposal and leaves the map alone; write changes the map and logs it with an id for undo", async () => {
    const file = await createMap(area("dev-team – wechsel.md"));
    const bot = await agent(aliceId, "Wechsler");
    const before = await markdownOf(file);

    await setRights(ownerToken, bot.id, "propose");
    const proposed = await putMap(file, bot.token, "vorschlag");
    expect(proposed.status).toBe(202);
    expect(await markdownOf(file)).toBe(before);
    const proposedNode = await call(routes.nodes.POST, "POST", `/api/mindmaps/${encodeURIComponent(file)}/nodes`, bot.token, { body: { nodes: [{ title: "Knotenvorschlag" }] }, workspace: teamA, params: { filename: file } });
    expect(proposedNode.status).toBe(202);
    expect(await markdownOf(file)).toBe(before);

    await setRights(ownerToken, bot.id, "write");
    const written = await putMap(file, bot.token, "direkt");
    expect(written.status).toBe(200);
    expect(written.body).toMatchObject({ mode: "written" });
    expect(await markdownOf(file)).toContain("direkt");
    const entry = await sql`select event, origin, agent_name, area, filename from bloom_agent_token_changes where id = ${written.body!.changeId!}`;
    expect(entry[0]).toMatchObject({ event: "written", origin: "agent", agent_name: "Wechsler", area: "Learnings/dev-team", filename: file });

    const node = await call(routes.nodes.POST, "POST", `/api/mindmaps/${encodeURIComponent(file)}/nodes`, bot.token, { body: { nodes: [{ title: "Knotenschreiben" }] }, workspace: teamA, params: { filename: file } });
    expect(node.status).toBe(200);
    expect(await markdownOf(file)).toContain("Knotenschreiben");

    // Rights are read on every call: lowering them takes effect with the next request.
    await setRights(ownerToken, bot.id, "read");
    const refused = await putMap(file, bot.token, "nach-entzug");
    expect(refused.status).toBe(403);
    expect(await markdownOf(file)).toContain("direkt");
    expect(await markdownOf(file)).not.toContain("nach-entzug");
  });

  test("the longest prefix wins: Learnings=read with Learnings/dev-team=write", async () => {
    const bot = await agent(aliceId, "Unterbereich");
    expect((await setRights(ownerToken, bot.id, "propose", { Learnings: "read", "Learnings/dev-team": "write" })).status).toBe(200);
    expect(await db.getAgentTokenRights(bot.id, teamA)).toEqual({ access: "propose", areas: { Learnings: "read", "Learnings/dev-team": "write" } });
    const inSub = await createMap(area("dev-team – im Unterbereich.md"));
    const inDeep = await createMap("Learnings › dev-team › tief – noch tiefer.md");
    const sibling = await createMap(area("anderes – Nachbar.md"));
    const parent = await createMap("Learnings – Oberbereich.md");
    const elsewhere = await createMap("Projekte – Plan.md");

    expect((await putMap(inSub, bot.token, "sub")).status).toBe(200);
    expect((await putMap(inDeep, bot.token, "tief")).status).toBe(200);
    for (const file of [sibling, parent]) {
      const answer = await putMap(file, bot.token, "nein");
      expect(answer.status).toBe(403);
      expect(answer.body).toMatchObject({ code: "AGENT_READ_ONLY", access: "read" });
      expect(await markdownOf(file)).not.toContain("nein");
    }
    // Outside of both areas the default right (propose) applies.
    expect((await putMap(elsewhere, bot.token, "standard")).status).toBe(202);
    expect(await markdownOf(elsewhere)).not.toContain("standard");
    // An agent token reads live and never edits live (#636), whatever its right.
    const ticket = (file: string) => call(routes.syncTicket.POST, "POST", "/api/sync-ticket", bot.token, { body: { filename: file, workspaceId: teamA } });
    expect((await ticket(inSub)).body).toMatchObject({ permission: "read" });
    expect((await ticket(sibling)).body).toMatchObject({ permission: "read" });
    expect((await ticket(elsewhere)).body).toMatchObject({ permission: "read" });
  });

  test("two tokens in one workspace with different rights: a write outside the right is refused by the server", async () => {
    const learnings = await createMap(area("dev-team – geteilt.md"));
    const projects = await createMap("Projekte – geteilt.md");
    const writer = await agent(aliceId, "Schreiber");
    const reader = await agent(aliceId, "Leser");
    await setRights(ownerToken, writer.id, "read", { "Learnings/dev-team": "write" });
    await setRights(ownerToken, reader.id, "read", { "Projekte": "propose" });
    const before = { learnings: await markdownOf(learnings), projects: await markdownOf(projects) };

    // The writer writes in its area, but not outside of it.
    expect((await putMap(learnings, writer.token, "schreiber-ok")).status).toBe(200);
    const outside = await putMap(projects, writer.token, "schreiber-aussen");
    expect(outside.status).toBe(403);
    expect(outside.body).toMatchObject({ code: "AGENT_READ_ONLY", agent: "Schreiber" });
    // The other token cannot write where the first one can, and only proposes in its own area.
    const foreign = await putMap(learnings, reader.token, "leser-fremd");
    expect(foreign.status).toBe(403);
    expect((await putMap(projects, reader.token, "leser-vorschlag")).status).toBe(202);

    expect(await markdownOf(learnings)).toContain("schreiber-ok");
    expect(await markdownOf(learnings)).not.toContain("leser-fremd");
    expect(await markdownOf(projects)).toBe(before.projects);
    expect(await count("bloom_agent_token_proposals", "access_token_id = $1", writer.id)).toBe(0);
    expect(before.learnings).not.toBe(await markdownOf(learnings));
  });

  test("a revoked token is refused with 401 on the very next request, including a sync ticket", async () => {
    const file = await createMap(area("dev-team – widerruf.md"));
    const bot = await agent(aliceId, "Widerruf");
    await setRights(ownerToken, bot.id, "write");
    expect((await putMap(file, bot.token, "vorher")).status).toBe(200);
    expect((await call(routes.syncTicket.POST, "POST", "/api/sync-ticket", bot.token, { body: { filename: file, workspaceId: teamA } })).status).toBe(200);

    expect(await db.revokeAccessToken(aliceId, bot.id)).toBe(true);

    const after = await putMap(file, bot.token, "nachher");
    expect(after.status).toBe(401);
    expect((await call(routes.mindmap.GET, "GET", `/api/mindmaps/${encodeURIComponent(file)}`, bot.token, { workspace: teamA, params: { filename: file } })).status).toBe(401);
    expect((await call(routes.syncTicket.POST, "POST", "/api/sync-ticket", bot.token, { body: { filename: file, workspaceId: teamA } })).status).toBe(401);
    expect((await call(routes.selfRights.GET, "GET", "/api/mindmaps/agent-access/rights", bot.token, { workspace: teamA })).status).toBe(401);
    expect(await markdownOf(file)).toContain("vorher");
    expect(await markdownOf(file)).not.toContain("nachher");
  });

  test("the owner's approval applies the proposal and the log names who approved it; rejecting keeps the map", async () => {
    const file = await createMap(area("dev-team – freigabe.md"));
    const other = await createMap(area("dev-team – abgelehnt.md"));
    const bot = await proposer(aliceId, "Vorschlaeger");
    const before = await markdownOf(other);
    const approved = (await putMap(file, bot.token, "freizugeben")).body!.proposalId as string;
    const rejected = (await putMap(other, bot.token, "abzulehnen")).body!.proposalId as string;
    expect(await markdownOf(file)).not.toContain("freizugeben");

    const listed = await call(routes.proposals.GET, "GET", `/api/workspaces/${teamA}/agent-token-proposals?status=pending`, ownerToken, { params: { workspaceId: teamA } });
    expect(listed.status).toBe(200);
    expect(listed.body!.proposals!.map((entry: { id: string }) => entry.id)).toEqual(expect.arrayContaining([approved, rejected]));

    const approval = await call(routes.proposal.POST, "POST", `/api/workspaces/${teamA}/agent-token-proposals/${approved}`, ownerToken, { body: { action: "approve" }, params: { workspaceId: teamA, proposalId: approved } });
    expect(approval.status).toBe(200);
    expect(approval.body).toMatchObject({ applied: approved, reviewer: "Alice Owner" });
    expect(await markdownOf(file)).toContain("freizugeben");
    const entry = await sql`select event, origin, reviewer_name, reviewer_user_id, agent_name, proposal_id from bloom_agent_token_changes where id = ${approval.body!.changeId!}`;
    expect(entry[0]).toMatchObject({ event: "approved", origin: "approved", reviewer_name: "Alice Owner", reviewer_user_id: aliceId, agent_name: "Vorschlaeger", proposal_id: approved });
    expect((await sql`select status, reviewer_name, reviewed_by from bloom_agent_token_proposals where id = ${approved}`)[0]).toMatchObject({ status: "approved", reviewer_name: "Alice Owner", reviewed_by: aliceId });
    const log = await call(routes.log.GET, "GET", `/api/workspaces/${teamA}/agent-log?tokenId=${bot.id}`, ownerToken, { params: { workspaceId: teamA } });
    expect(log.body!.changes!.find((change: { event: string }) => change.event === "approved")).toMatchObject({ reviewerName: "Alice Owner", agentName: "Vorschlaeger" });
    // A proposal is decided once.
    expect((await call(routes.proposal.POST, "POST", `/api/workspaces/${teamA}/agent-token-proposals/${approved}`, ownerToken, { body: { action: "approve" }, params: { workspaceId: teamA, proposalId: approved } })).status).toBe(404);

    const rejection = await call(routes.proposal.POST, "POST", `/api/workspaces/${teamA}/agent-token-proposals/${rejected}`, ownerToken, { body: { action: "reject", reason: "passt nicht" }, params: { workspaceId: teamA, proposalId: rejected } });
    expect(rejection.body).toMatchObject({ rejected, reviewer: "Alice Owner", reason: "passt nicht" });
    expect(await markdownOf(other)).toBe(before);
    expect((await sql`select reviewer_name from bloom_agent_token_changes where proposal_id = ${rejected} and event = 'rejected'`)[0]).toMatchObject({ reviewer_name: "Alice Owner" });
  });

  test("an agent token manages no rights, proposals or log in any workspace (also not its own proposal)", async () => {
    const file = await createMap(area("dev-team – eigener Vorschlag.md"));
    const bot = await proposer(aliceId, "Selbstfreigeber");
    const proposalId = (await putMap(file, bot.token, "selbst")).body!.proposalId as string;
    const other = (await putMap(file, (await proposer(aliceId, "Anderer")).token, "anders")).body!.proposalId as string;
    const changeId = (await sql`select id from bloom_agent_token_changes where proposal_id = ${proposalId}`)[0]!.id as string;
    const before = await markdownOf(file);
    const rightsBefore = await count("bloom_agent_token_rights", "workspace_id = $1", teamA);
    const attempts: Array<[string, Handler, string, string, Record<string, unknown> | undefined, Record<string, string>]> = [];
    for (const workspaceId of [teamA, teamB, "personal"]) {
      attempts.push(
        ["GET rights", routes.rights.GET, "GET", `/api/workspaces/${workspaceId}/agent-rights`, undefined, { workspaceId }],
        ["PUT rights", routes.rights.PUT, "PUT", `/api/workspaces/${workspaceId}/agent-rights`, { tokenId: bot.id, access: "write", areas: {} }, { workspaceId }],
        ["GET proposals", routes.proposals.GET, "GET", `/api/workspaces/${workspaceId}/agent-token-proposals?status=all`, undefined, { workspaceId }],
        ["approve own", routes.proposal.POST, "POST", `/api/workspaces/${workspaceId}/agent-token-proposals/${proposalId}`, { action: "approve" }, { workspaceId, proposalId }],
        ["approve other", routes.proposal.POST, "POST", `/api/workspaces/${workspaceId}/agent-token-proposals/${other}`, { action: "approve", overwrite: true }, { workspaceId, proposalId: other }],
        ["reject other", routes.proposal.POST, "POST", `/api/workspaces/${workspaceId}/agent-token-proposals/${other}`, { action: "reject" }, { workspaceId, proposalId: other }],
        ["GET log", routes.log.GET, "GET", `/api/workspaces/${workspaceId}/agent-log`, undefined, { workspaceId }],
        ["undo as owner", routes.logChange.POST, "POST", `/api/workspaces/${workspaceId}/agent-log/${changeId}`, { action: "undo" }, { workspaceId, changeId }],
        ["legacy approve", routes.legacyProposal.POST, "POST", `/api/workspaces/${workspaceId}/agent-proposals/${proposalId}`, { action: "apply" }, { workspaceId, proposalId }],
      );
    }
    for (const [label, handler, method, path, body, params] of attempts) {
      const answer = await call(handler, method, path, bot.token, { body, params });
      expect({ label, status: answer.status }).toEqual({ label, status: 401 });
    }
    expect(await markdownOf(file)).toBe(before);
    expect(await count("bloom_agent_token_rights", "workspace_id = $1", teamA)).toBe(rightsBefore);
    expect(await count("bloom_agent_token_proposals", "id = any($1::uuid[]) and status = 'pending'", `{${proposalId},${other}}`)).toBe(2);
    expect(await db.getAgentTokenRights(bot.id, teamA)).toEqual({ access: "propose", areas: {} });
  });

  test("an agent token sees and undoes only its own entries, in the workspace it belongs to", async () => {
    const mine = await createMap(area("dev-team – meine.md"));
    const theirs = await createMap(area("dev-team – deren.md"));
    const first = await agent(aliceId, "Eins");
    const second = await agent(aliceId, "Zwei");
    await setRights(ownerToken, first.id, "write");
    await setRights(ownerToken, second.id, "write");
    const ownChange = (await putMap(mine, first.token, "eins")).body!.changeId as string;
    const lateMap = await createMap(area("dev-team – spaeter.md"));
    const lateChange = (await putMap(lateMap, first.token, "spaeter")).body!.changeId as string;
    const foreignChange = (await putMap(theirs, second.token, "zwei")).body!.changeId as string;

    const listed = await call(routes.selfChanges.GET, "GET", "/api/mindmaps/agent-access/changes?limit=50", first.token, { workspace: teamA });
    expect(listed.status).toBe(200);
    expect(listed.body!.changes!.map((change: { id: string }) => change.id)).toContain(ownChange);
    expect(listed.body!.changes!.every((change: { agentName: string }) => change.agentName === "Eins")).toBe(true);
    expect(listed.body!.changes!.map((change: { id: string }) => change.id)).not.toContain(foreignChange);
    expect(await call(routes.selfRights.GET, "GET", "/api/mindmaps/agent-access/rights", first.token, { workspace: teamA })).toMatchObject({ body: { agent: "Eins", unrestricted: false, rights: { access: "write" } } });

    // Someone else's change, and one in a workspace the token has no part in, cannot be undone.
    const undo = (changeId: string, workspace: string, token = first.token) => call(routes.selfUndo.POST, "POST", "/api/mindmaps/agent-access/undo", token, { body: { changeId }, workspace });
    const stranger = await undo(foreignChange, teamA);
    expect(stranger.status).toBe(403);
    expect(stranger.body).toMatchObject({ code: "AGENT_UNDO_FORBIDDEN" });
    expect(await markdownOf(theirs)).toContain("zwei");
    expect((await undo(foreignChange, teamB)).status).toBe(404);
    expect((await call(routes.selfChanges.GET, "GET", "/api/mindmaps/agent-access/changes", first.token, { workspace: teamB })).status).toBe(404);
    // A token bound to team A reaches nothing in team B.
    const bound = await agent(aliceId, "Gebunden", [teamA]);
    expect((await call(routes.mindmaps.GET, "GET", "/api/mindmaps", bound.token, { workspace: teamB })).status).not.toBe(200);
    expect((await call(routes.selfRights.GET, "GET", "/api/mindmaps/agent-access/rights", bound.token, { workspace: teamB })).status).toBe(404);

    // A change the owner approved is no direct change of the agent: only the owner undoes it.
    const proposed = await proposer(aliceId, "Eins-b");
    const proposalId = (await putMap(mine, proposed.token, "bestaetigt")).body!.proposalId as string;
    const approved = await call(routes.proposal.POST, "POST", `/api/workspaces/${teamA}/agent-token-proposals/${proposalId}`, ownerToken, { body: { action: "approve", overwrite: true }, params: { workspaceId: teamA, proposalId } });
    expect(approved.status).toBe(200);
    await setRights(ownerToken, proposed.id, "write");
    const refused = await undo(approved.body!.changeId!, teamA, proposed.token);
    expect(refused.status).toBe(403);
    expect(refused.body).toMatchObject({ code: "AGENT_UNDO_FORBIDDEN" });

    // Its own change it undoes while the right is still there; the owner's rights decide.
    const undone = await undo(foreignChange, teamA, second.token);
    expect(undone.status).toBe(200);
    expect(await markdownOf(theirs)).not.toContain("zwei");
    await setRights(ownerToken, first.id, "read");
    const blocked = await undo(lateChange, teamA);
    expect(blocked.status).toBe(403);
    expect(blocked.body).toMatchObject({ code: "AGENT_READ_ONLY" });
    expect(await markdownOf(lateMap)).toContain("spaeter");
    expect(ownChange).not.toBe(lateChange);
  });

  test("the owner tools reject other workspaces, other owners and non-owner members (IDOR over workspaceId, proposalId, changeId, tokenId)", async () => {
    const file = await createMap(area("dev-team – idor.md"));
    const bot = await proposer(aliceId, "Idor");
    const proposalId = (await putMap(file, bot.token, "idor")).body!.proposalId as string;
    const changeId = (await sql`select id from bloom_agent_token_changes where proposal_id = ${proposalId}`)[0]!.id as string;
    const before = await markdownOf(file);
    const rightsRows = await count("bloom_agent_token_rights", "access_token_id = $1", bot.id);

    // Bob owns team B only: team A, its proposals, its log and its tokens are closed to him.
    const asBob = (handler: Handler, method: string, path: string, params: Record<string, string>, body?: Record<string, unknown>) => call(handler, method, path, bobToken, { body, params });
    expect((await asBob(routes.rights.GET, "GET", `/api/workspaces/${teamA}/agent-rights`, { workspaceId: teamA })).status).toBe(404);
    expect((await asBob(routes.rights.PUT, "PUT", `/api/workspaces/${teamA}/agent-rights`, { workspaceId: teamA }, { tokenId: bot.id, access: "write", areas: {} })).status).toBe(404);
    expect((await asBob(routes.proposals.GET, "GET", `/api/workspaces/${teamA}/agent-token-proposals`, { workspaceId: teamA })).status).toBe(404);
    expect((await asBob(routes.log.GET, "GET", `/api/workspaces/${teamA}/agent-log`, { workspaceId: teamA })).status).toBe(404);
    // His own workspace with ids from team A: proposal, change and token are not found there.
    expect((await asBob(routes.proposal.POST, "POST", `/api/workspaces/${teamB}/agent-token-proposals/${proposalId}`, { workspaceId: teamB, proposalId }, { action: "approve", overwrite: true })).status).toBe(404);
    expect((await asBob(routes.proposal.POST, "POST", `/api/workspaces/${teamB}/agent-token-proposals/${proposalId}`, { workspaceId: teamB, proposalId }, { action: "reject" })).status).toBe(404);
    expect((await asBob(routes.logChange.POST, "POST", `/api/workspaces/${teamB}/agent-log/${changeId}`, { workspaceId: teamB, changeId }, { action: "undo" })).status).toBe(404);
    expect((await asBob(routes.rights.PUT, "PUT", `/api/workspaces/${teamB}/agent-rights`, { workspaceId: teamB }, { tokenId: bot.id, access: "write", areas: {} })).status).toBe(404);
    const listedInB = await asBob(routes.log.GET, "GET", `/api/workspaces/${teamB}/agent-log`, { workspaceId: teamB });
    expect(listedInB.body!.changes).toEqual([]);
    expect((await asBob(routes.rights.GET, "GET", `/api/workspaces/${teamB}/agent-rights`, { workspaceId: teamB })).body!.tokens).toEqual([]);

    // Carol is an editor in team A, not an owner: no access to the owner tools.
    for (const [handler, method, path, params, body] of [
      [routes.rights.GET, "GET", `/api/workspaces/${teamA}/agent-rights`, { workspaceId: teamA }, undefined],
      [routes.rights.PUT, "PUT", `/api/workspaces/${teamA}/agent-rights`, { workspaceId: teamA }, { tokenId: bot.id, access: "write", areas: {} }],
      [routes.proposals.GET, "GET", `/api/workspaces/${teamA}/agent-token-proposals`, { workspaceId: teamA }, undefined],
      [routes.proposal.POST, "POST", `/api/workspaces/${teamA}/agent-token-proposals/${proposalId}`, { workspaceId: teamA, proposalId }, { action: "approve", overwrite: true }],
      [routes.log.GET, "GET", `/api/workspaces/${teamA}/agent-log`, { workspaceId: teamA }, undefined],
      [routes.logChange.POST, "POST", `/api/workspaces/${teamA}/agent-log/${changeId}`, { workspaceId: teamA, changeId }, { action: "undo" }],
    ] as const) {
      const answer = await call(handler, method, path, carolToken, { body, params });
      expect({ path, status: answer.status, code: answer.body?.code }).toEqual({ path, status: 403, code: "OWNER_REQUIRED" });
    }

    // Rights cannot be written for a token that does not belong to the workspace's members, or does not exist.
    const strangerBot = await agent(bobId, "Fremd");
    expect((await setRights(ownerToken, strangerBot.id, "write")).status).toBe(404);
    expect((await setRights(ownerToken, "00000000-0000-4000-8000-000000000000", "write")).status).toBe(404);
    expect((await setRights(ownerToken, "kein-uuid", "write")).status).toBe(404);
    expect(await count("bloom_agent_token_rights", "access_token_id = $1", strangerBot.id)).toBe(0);
    // The list of an owner shows the agent tokens of its workspace members only.
    const visible = (await call(routes.rights.GET, "GET", `/api/workspaces/${teamA}/agent-rights`, ownerToken, { params: { workspaceId: teamA } })).body!.tokens!.map((token: { tokenId: string }) => token.tokenId);
    expect(visible).toContain(bot.id);
    expect(visible).not.toContain(strangerBot.id);

    expect(await markdownOf(file)).toBe(before);
    expect(await count("bloom_agent_token_rights", "access_token_id = $1", bot.id)).toBe(rightsRows);
    expect(await pendingProposals()).toBeGreaterThan(0);
    expect((await sql`select status from bloom_agent_token_proposals where id = ${proposalId}`)[0]).toMatchObject({ status: "pending" });
  });

  test("#1297: an area without an own rule is 404 AREA_UNKNOWN with the own areas; an explicit kein is 403; maps in the area change nothing", async () => {
    const bot = await agent(aliceId, "Bereichs-Test");
    expect((await setRights(ownerToken, bot.id, "kein", { Arbeit: "write", "Arbeit/Notizen": "propose", Privat: "kein" })).status).toBe(200);
    await createMap("Fremd – Karte Vorhanden.md");
    await createMap("Privat – Karte Vorhanden.md");
    const create = (filename: string) => call(routes.mindmaps.POST, "POST", "/api/mindmaps", bot.token, { body: { filename, markdown: edit("neu") }, workspace: teamA });

    // No rule: the same 404 for an area that has maps of others and one that has none; only the name of the area differs.
    const withMaps = await create("Fremd – Neu A.md");
    const empty = await create("Leer – Neu A.md");
    expect(withMaps.status).toBe(404);
    expect(withMaps.body).toMatchObject({ code: "AREA_UNKNOWN", allowedAreas: [{ area: "Arbeit", access: "write" }, { area: "Arbeit/Notizen", access: "propose" }] });
    expect(withMaps.body!.error).toContain("Fremd");
    expect(withMaps.body!.error).toContain("bloommd_propose_area");
    expect(JSON.stringify(withMaps.body).replaceAll("Fremd", "X")).toBe(JSON.stringify(empty.body).replaceAll("Leer", "X"));
    // Also for a name that is taken: the answer does not tell.
    expect(JSON.stringify((await create("Fremd – Karte Vorhanden.md")).body)).toBe(JSON.stringify(withMaps.body));

    // An explicit kein: 403, the same with and without maps, and no area, hidden or not, named.
    const hiddenWithMaps = await create("Privat – Karte Vorhanden.md");
    const hiddenEmpty = await create("Privat – Karte Frei.md");
    expect(hiddenWithMaps.status).toBe(403);
    expect(hiddenWithMaps.body).toMatchObject({ code: "AGENT_NO_ACCESS", allowedAreas: [{ area: "Arbeit", access: "write" }, { area: "Arbeit/Notizen", access: "propose" }] });
    expect(hiddenWithMaps).toEqual(hiddenEmpty);
    expect(JSON.stringify(hiddenWithMaps.body)).not.toContain("Privat");
    expect(await markdownOf("Fremd – Neu A.md")).toBeNull();
  });

  test("#1297: bloommd_propose_area stores a request for the owner and changes no right; accepting opens the area, rejecting keeps the 404", async () => {
    const bot = await agent(aliceId, "Anfrage-Bot");
    expect((await setRights(ownerToken, bot.id, "kein", { Arbeit: "propose" })).status).toBe(200);
    const create = (filename: string) => call(routes.mindmaps.POST, "POST", "/api/mindmaps", bot.token, { body: { filename, markdown: edit("neu") }, workspace: teamA });
    const ask = (area: string, access?: string) => call(routes.areaRequest.POST, "POST", "/api/mindmaps/agent-access/area-request", bot.token, { body: { area, reason: `Ich brauche ${area}`, ...(access ? { access } : {}) }, workspace: teamA });
    const rights = () => db.getAgentTokenRights(bot.id, teamA);
    const pending = async () => ((await call(routes.proposals.GET, "GET", `/api/workspaces/${teamA}/agent-token-proposals?status=pending`, ownerToken, { params: { workspaceId: teamA } })).body!.proposals ?? []).filter((entry) => entry.kind === "area");
    const before = await rights();
    const proposals = await pendingProposals();

    const accepted = await ask("Projekt-X/Notizen");
    expect(accepted.status).toBe(201);
    const rejected = await ask("Archiv", "write");
    expect(rejected.status).toBe(201);
    // Asking again for the same area (other spelling) returns the waiting request instead of a second one.
    expect(await ask("Projekt-X › Notizen")).toMatchObject({ status: 200, body: { status: "already_requested", proposalId: accepted.body!.proposalId } });
    expect(await rights()).toEqual(before);
    expect(await pendingProposals()).toBe(proposals + 2);
    expect((await create("Projekt-X › Notizen – Idee.md")).status).toBe(404);

    // The owner sees agent, area, reason and the right asked for.
    const listed = await pending();
    expect(listed).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: accepted.body!.proposalId, agentName: "Anfrage-Bot", area: "Projekt-X/Notizen", reason: "Ich brauche Projekt-X/Notizen", requestedAccess: "propose" }),
      expect.objectContaining({ id: rejected.body!.proposalId, area: "Archiv", requestedAccess: "write" }),
    ]));
    expect(await markdownOf("Projekt-X › Notizen – Idee.md")).toBeNull();

    // Accepting with another right: the token gets a rule for exactly this area, the rest stays.
    const approve = await call(routes.proposal.POST, "POST", `/api/workspaces/${teamA}/agent-token-proposals/${accepted.body!.proposalId}`, ownerToken, { body: { action: "approve", access: "write" }, params: { workspaceId: teamA, proposalId: accepted.body!.proposalId! } });
    expect(approve.status).toBe(200);
    expect(await rights()).toEqual({ access: "kein", areas: { Arbeit: "propose", "Projekt-X/Notizen": "write" } });
    const created = await create("Projekt-X › Notizen – Idee.md");
    expect(created.status).toBe(201);
    expect(await markdownOf("Projekt-X › Notizen – Idee.md")).not.toBeNull();
    // A sub-area of the opened area works as well; an area next to it stays unknown.
    expect((await create("Projekt-X › Notizen › 2027 – Plan.md")).status).toBe(201);
    expect((await create("Projekt-X › Anderes – Idee.md")).status).toBe(404);

    // Rejecting: nothing changes, the area stays unknown.
    const reject = await call(routes.proposal.POST, "POST", `/api/workspaces/${teamA}/agent-token-proposals/${rejected.body!.proposalId}`, ownerToken, { body: { action: "reject", reason: "nicht nötig" }, params: { workspaceId: teamA, proposalId: rejected.body!.proposalId! } });
    expect(reject.status).toBe(200);
    expect((await rights()).areas).not.toHaveProperty("Archiv");
    expect((await create("Archiv – Idee.md")).status).toBe(404);
    expect(await pending()).toEqual([]);
  });

  test("#1297: an area request needs an agent token; an agent token cannot accept its own request", async () => {
    const bot = await agent(aliceId, "Selbst-Bot");
    const ask = await call(routes.areaRequest.POST, "POST", "/api/mindmaps/agent-access/area-request", bot.token, { body: { area: "Selbst", reason: "r", access: "write" }, workspace: teamA });
    expect(ask.status).toBe(201);
    const own = await call(routes.proposal.POST, "POST", `/api/workspaces/${teamA}/agent-token-proposals/${ask.body!.proposalId}`, bot.token, { body: { action: "approve" }, params: { workspaceId: teamA, proposalId: ask.body!.proposalId! } });
    expect(own.status).toBe(401);
    expect(await db.getAgentTokenRights(bot.id, teamA)).toEqual({ access: "kein", areas: {} });
    const person = await call(routes.areaRequest.POST, "POST", "/api/mindmaps/agent-access/area-request", ownerToken, { body: { area: "Selbst", reason: "r" }, workspace: teamA });
    expect(person.status).toBe(400);
    expect(person.body).toMatchObject({ code: "AGENT_TOKEN_REQUIRED" });
  });

  test("deleting a token or a workspace removes its rights, proposals and log (on delete cascade)", async () => {
    const workspaceId = (await db.createTeamWorkspace({ userId: aliceId, name: `Kaskade ${run}` })).id;
    const file = await createMap(area("dev-team – kaskade.md"), workspaceId);
    const doomed = await agent(aliceId, "Kaskade-Token");
    const survivor = await agent(aliceId, "Kaskade-Bleibt");
    for (const bot of [doomed, survivor]) {
      expect((await setRights(ownerToken, bot.id, "propose", { Learnings: "write" }, workspaceId)).status).toBe(200);
      expect((await putMap(file, bot.token, `kaskade-${bot.name}`, workspaceId)).status).toBe(
        200,
      );
      await setRights(ownerToken, bot.id, "propose", { Learnings: "propose" }, workspaceId);
      expect((await putMap(file, bot.token, `vorschlag-${bot.name}`, workspaceId)).status).toBe(202);
    }
    const tables = ["bloom_agent_token_rights", "bloom_agent_token_area_rights", "bloom_agent_token_proposals", "bloom_agent_token_changes"];
    for (const table of tables) expect(await count(table, "access_token_id = $1", doomed.id)).toBeGreaterThan(0);

    await sql`delete from bloom_access_tokens where id = ${doomed.id}`;
    for (const table of tables) {
      expect(await count(table, "access_token_id = $1", doomed.id)).toBe(0);
      expect(await count(table, "access_token_id = $1", survivor.id)).toBeGreaterThan(0);
    }

    await sql`delete from bloom_workspaces where id = ${workspaceId}`;
    for (const table of tables) expect(await count(table, "workspace_id = $1", workspaceId)).toBe(0);
  });

  test("@t1298 an agent token finds, reads and lists its OWN open proposal, marked; no other token and no owner list sees it; a decision ends it", async () => {
    const proposing = await proposer(aliceId, "Eigen-A");
    const other = await agent(aliceId, "Fremd-B");
    expect((await setRights(ownerToken, other.id, "read")).status).toBe(200);
    const filename = area("dev-team – T1298 offener Vorschlag.md");
    const proposed = await call(routes.mindmaps.POST, "POST", "/api/mindmaps", proposing.token, { body: { filename, markdown: edit("Eigenwort") }, workspace: teamA });
    expect(proposed.status).toBe(202);
    const name = (proposed.body as unknown as { filename: string; proposalId: string }).filename;
    const proposalId = (proposed.body as unknown as { proposalId: string }).proposalId;
    expect(await markdownOf(name)).toBeNull();

    const files = async (token: string) => ((await call(routes.mindmaps.GET, "GET", "/api/mindmaps", token, { workspace: teamA })).body as unknown as { files: Array<{ filename: string; proposed?: boolean }> }).files;
    const read = (token: string) => call(routes.mindmap.GET, "GET", `/api/mindmaps/${encodeURIComponent(name)}`, token, { workspace: teamA, params: { filename: name } });
    const mine = async (token: string) => ((await call(routes.ownProposals.GET, "GET", "/api/mindmaps/agent-access/proposals", token, { workspace: teamA })).body as unknown as { proposals: Array<{ id: string; proposed: boolean }> }).proposals;

    // The proposing token: in the list and readable, marked, and its own list names it.
    expect((await files(proposing.token)).find((file) => file.filename === name)).toMatchObject({ proposed: true });
    const own = await read(proposing.token);
    expect(own.status).toBe(200);
    expect(own.body).toMatchObject({ proposed: true, proposalId });
    expect((await mine(proposing.token)).map((entry) => entry.id)).toContain(proposalId);
    expect((await mine(proposing.token)).every((entry) => entry.proposed === true)).toBe(true);

    // Another token with the read right in the same area, and the owner's own token: nothing of it.
    expect((await files(other.token)).map((file) => file.filename)).not.toContain(name);
    expect((await read(other.token)).status).toBe(404);
    expect(await mine(other.token)).toEqual([]);
    expect((await files(ownerToken)).map((file) => file.filename)).not.toContain(name);
    expect((await read(ownerToken)).status).toBe(404);
    expect((await call(routes.ownProposals.GET, "GET", "/api/mindmaps/agent-access/proposals", ownerToken, { workspace: teamA })).body).toMatchObject({ proposals: [] });
    // The list of the owner stays the owner's: an agent token is refused as for every owner route (401, see "owner tools").
    expect((await call(routes.proposals.GET, "GET", `/api/workspaces/${teamA}/agent-token-proposals`, proposing.token, { params: { workspaceId: teamA } })).status).toBe(401);
    expect((await call(routes.proposals.GET, "GET", `/api/workspaces/${teamA}/agent-token-proposals?count=1`, proposing.token, { params: { workspaceId: teamA } })).status).toBe(401);

    // The badge number is the number of open proposals.
    const counted = await call(routes.proposals.GET, "GET", `/api/workspaces/${teamA}/agent-token-proposals?count=1`, ownerToken, { params: { workspaceId: teamA } });
    expect(counted.status).toBe(200);
    expect((counted.body as unknown as { pending: number }).pending).toBe(await pendingProposals());

    // A rejection ends it for the agent, too: not open any more, not found, not readable; the count falls by one.
    const before = (counted.body as unknown as { pending: number }).pending;
    const rejection = await call(routes.proposal.POST, "POST", `/api/workspaces/${teamA}/agent-token-proposals/${proposalId}`, ownerToken, { body: { action: "reject" }, params: { workspaceId: teamA, proposalId } });
    expect(rejection.status).toBe(200);
    expect((await mine(proposing.token)).map((entry) => entry.id)).not.toContain(proposalId);
    expect((await files(proposing.token)).map((file) => file.filename)).not.toContain(name);
    expect((await read(proposing.token)).status).toBe(404);
    const after = await call(routes.proposals.GET, "GET", `/api/workspaces/${teamA}/agent-token-proposals?count=1`, ownerToken, { params: { workspaceId: teamA } });
    expect((after.body as unknown as { pending: number }).pending).toBe(before - 1);
  });
});
