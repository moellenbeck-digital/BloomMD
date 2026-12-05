/**
 * Read limit of agent tokens (#598) against a real Postgres: the state `kein` per area hides maps
 * completely, so direct reads, the list, nodes, history, share links and sync tickets answer exactly
 * like a name that never existed. The acceptance cases 5.3, 5.4, 5.8, 5.9, 5.10, 5.15 (negative) and
 * 5.18, 5.19 (positive) of docs/RECHTE-UND-DELEGATION.md, transferred to agent tokens.
 * Runs only with BLOOMMD_TEST_DATABASE_URL (a throwaway database; it is migrated here), see
 * agent-token-rights-db.integration.test.ts. Tag: @t598.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { testDatabaseUrl } from "./db-test-url";

const url = testDatabaseUrl();
const SYNC_SECRET = "agent-token-read-limit-sync-secret-with-enough-entropy";
const BASE = "https://app.bloommd.test";

type Handler = (request: Request, context: { params: Promise<never> }) => Promise<Response>;
type RouteModule = Record<"GET" | "POST" | "PUT" | "PATCH" | "DELETE", Handler>;

interface Reply {
  status: number;
  body: Record<string, unknown> | null;
  text: string;
}

describe.skipIf(!url)("agent token read limit @t598 (Postgres, real sync server)", () => {
  let db: typeof import("../../apps/app/src/lib/db");
  let sql: import("../../apps/app/node_modules/postgres").Sql;
  let stopSync: () => Promise<void> = async () => undefined;
  const run = Date.now().toString(36);

  let routes: { mindmap: RouteModule; mindmaps: RouteModule; nodes: RouteModule; node: RouteModule; history: RouteModule; shareLinks: RouteModule; syncTicket: RouteModule; rights: RouteModule; selfChanges: RouteModule; selfUndo: RouteModule };
  let aliceId: string;
  let teamA: string;
  let ownerToken: string;

  const call = async (handler: Handler, method: string, path: string, token: string, options: { body?: unknown; params?: Record<string, string> } = {}): Promise<Reply> => {
    const headers: Record<string, string> = { Authorization: `Bearer ${token}`, "X-BloomMD-Workspace-ID": teamA };
    if (options.body !== undefined) headers["Content-Type"] = "application/json";
    const response = await handler(new Request(`${BASE}${path}`, { method, headers, body: options.body === undefined ? undefined : JSON.stringify(options.body) }), { params: Promise.resolve(options.params ?? {}) as Promise<never> });
    const text = await response.text();
    let body: Reply["body"] = null;
    try {
      body = JSON.parse(text) as Reply["body"];
    } catch {
      body = null;
    }
    return { status: response.status, body, text };
  };

  const agent = async (name: string, options: { allowShare?: boolean } = {}) => {
    const created = await db.createAccessToken({ userId: aliceId, name: `${name} ${run}`, scope: "write", agentName: name, allowShare: options.allowShare });
    return { id: created.id, token: created.token };
  };
  const setRights = (tokenId: string, access: string, areas: Record<string, string> = {}) =>
    call(routes.rights.PUT, "PUT", `/api/workspaces/${teamA}/agent-rights`, ownerToken, { body: { tokenId, access, areas }, params: { workspaceId: teamA } });
  const createMap = async (filename: string) => {
    await db.writeCloudDocument({ userId: aliceId, workspaceId: teamA, filename, markdown: `# ${filename}\n\nGeheimer Inhalt.\n`, frontmatter: {} });
    return filename;
  };
  const markdownOf = async (filename: string) => (await db.readCloudDocument(aliceId, filename, teamA))?.markdown ?? null;
  const enc = encodeURIComponent;

  // Every way to reach one map by name, as [label, handler, method, path, body, params].
  const reads = (filename: string): Array<[string, Handler, string, string, unknown, Record<string, string>]> => [
    ["GET map", routes.mindmap.GET, "GET", `/api/mindmaps/${enc(filename)}`, undefined, { filename }],
    ["GET ?file", routes.mindmaps.GET, "GET", `/api/mindmaps?file=${enc(filename)}`, undefined, {}],
    ["PUT map", routes.mindmap.PUT, "PUT", `/api/mindmaps/${enc(filename)}`, { markdown: "# X\n\nüberschrieben\n", overwrite: true }, { filename }],
    ["PATCH rename", routes.mindmap.PATCH, "PATCH", `/api/mindmaps/${enc(filename)}`, { newFilename: "Gemeinsam – umbenannt.md" }, { filename }],
    ["DELETE map", routes.mindmap.DELETE, "DELETE", `/api/mindmaps/${enc(filename)}`, undefined, { filename }],
    ["POST nodes", routes.nodes.POST, "POST", `/api/mindmaps/${enc(filename)}/nodes`, { nodes: [{ title: "Neu" }] }, { filename }],
    ["PATCH node", routes.node.PATCH, "PATCH", `/api/mindmaps/${enc(filename)}/nodes/abc`, { title: "Neu" }, { filename, nodeId: "abc" }],
    ["GET history", routes.history.GET, "GET", `/api/mindmaps/${enc(filename)}/history`, undefined, { filename }],
    ["POST history", routes.history.POST, "POST", `/api/mindmaps/${enc(filename)}/history`, { revisionId: "00000000-0000-4000-8000-000000000000" }, { filename }],
    ["GET share links", routes.shareLinks.GET, "GET", `/api/mindmaps/${enc(filename)}/share-links`, undefined, { filename }],
    ["POST share link", routes.shareLinks.POST, "POST", `/api/mindmaps/${enc(filename)}/share-links`, {}, { filename }],
    ["DELETE share link", routes.shareLinks.DELETE, "DELETE", `/api/mindmaps/${enc(filename)}/share-links`, { id: "00000000-0000-4000-8000-000000000000" }, { filename }],
    ["POST sync ticket", routes.syncTicket.POST, "POST", "/api/sync-ticket", { filename, workspaceId: teamA }, {}],
  ];

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    process.env.BLOOMMD_SYNC_SECRET = SYNC_SECRET;
    process.env.BLOOMMD_AUTH_SECRET = "agent-token-read-limit-auth-secret-with-enough-entropy";
    db = await import("../../apps/app/src/lib/db");
    const postgres = (await import("../../apps/app/node_modules/postgres")).default;
    sql = postgres(url!, { max: 2 });
    await db.migrateMarketSchema();
    await sql`delete from bloom_rate_limits where action in ('agent-rights-manage', 'share-link-create')`;

    const { createRoomManager } = await import("../../packages/sync/src/rooms");
    const { createSyncServer } = await import("../../packages/sync/src/server");
    const { createDatabasePersistence } = await import("../../packages/sync/src/persistence");
    const baseDir = mkdtempSync(join(tmpdir(), "bloom-read-limit-"));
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
      node: (await import(`${apiRoot}/mindmaps/[filename]/nodes/[nodeId]/route`)) as unknown as RouteModule,
      history: (await import(`${apiRoot}/mindmaps/[filename]/history/route`)) as unknown as RouteModule,
      shareLinks: (await import(`${apiRoot}/mindmaps/[filename]/share-links/route`)) as unknown as RouteModule,
      syncTicket: (await import(`${apiRoot}/sync-ticket/route`)) as unknown as RouteModule,
      rights: (await import(`${apiRoot}/workspaces/[workspaceId]/agent-rights/route`)) as unknown as RouteModule,
      selfChanges: (await import(`${apiRoot}/mindmaps/agent-access/changes/route`)) as unknown as RouteModule,
      selfUndo: (await import(`${apiRoot}/mindmaps/agent-access/undo/route`)) as unknown as RouteModule,
    };

    aliceId = (await db.upsertMarketUser({ provider: "password", email: `alice-t598-${run}@bloommd.test`, name: "Alice Owner" }))!.id;
    teamA = (await db.createTeamWorkspace({ userId: aliceId, name: `Team A t598 ${run}` })).id;
    ownerToken = (await db.createAccessToken({ userId: aliceId, name: `Alice ${run}`, scope: "write" })).token;
  });

  afterAll(async () => {
    await stopSync();
    await sql?.end();
  });

  test("5.3 + 5.8 + 5.10: every way to reach a map in a kein area answers exactly like a name that never existed", async () => {
    const hidden = await createMap("Privat › Team A – Gehaltsliste.md");
    const invented = "Privat › Team A – Gibt es nicht.md";
    const bot = await agent("Kein-Leser", { allowShare: true });
    expect((await setRights(bot.id, "write", { Privat: "kein" })).status).toBe(200);
    const before = await markdownOf(hidden);
    const proposals = Number((await sql`select count(*)::int as n from bloom_agent_token_proposals where workspace_id = ${teamA}`)[0]!.n);

    const hiddenReads = reads(hidden);
    const inventedReads = reads(invented);
    for (const [index, [label, handler, method, path, body, params]] of hiddenReads.entries()) {
      const [, inventedHandler, inventedMethod, inventedPath, inventedBody, inventedParams] = inventedReads[index]!;
      const real = await call(handler, method, path, bot.token, { body, params });
      const fake = await call(inventedHandler, inventedMethod, inventedPath, bot.token, { body: inventedBody, params: inventedParams });
      // Same status, same text; no field that names the area, the agent or the right.
      expect({ label, status: real.status, body: real.body }).toEqual({ label, status: fake.status, body: fake.body });
      expect({ label, ok: real.status === 200 }).toEqual({ label, ok: false });
      for (const word of ["Privat", "Gehaltsliste", "Geheim", "kein", "Kein-Leser", "area", "access"]) expect({ label, leaks: real.text.includes(word) }).toEqual({ label, leaks: false });
    }
    // Nothing happened to the map, and no proposal or change was stored.
    expect(await markdownOf(hidden)).toBe(before);
    expect(Number((await sql`select count(*)::int as n from bloom_agent_token_proposals where workspace_id = ${teamA}`)[0]!.n)).toBe(proposals);
    expect(Number((await sql`select count(*)::int as n from bloom_agent_token_changes where access_token_id = ${bot.id}`)[0]!.n)).toBe(0);
  });

  test("5.3: the map and the invented name give the same answer with kein as the default right, too", async () => {
    const hidden = await createMap("Alles – Standard kein.md");
    const bot = await agent("Standard-Kein");
    expect((await setRights(bot.id, "kein", { Offen: "read" })).status).toBe(200);
    const real = await call(routes.mindmap.GET, "GET", `/api/mindmaps/${enc(hidden)}`, bot.token, { params: { filename: hidden } });
    const fake = await call(routes.mindmap.GET, "GET", `/api/mindmaps/${enc("Alles – Erfunden.md")}`, bot.token, { params: { filename: "Alles – Erfunden.md" } });
    expect(real).toEqual(fake);
    expect(real.status).toBe(404);
    expect(real.body).toEqual({ error: "Mindmap not found." });
  });

  test("5.4: the list of the token has no map and no area name from a kein area; the owner sees everything", async () => {
    const secret = await createMap("Privat B › Vertraulich – Liste.md");
    const open = await createMap("Gemeinsam B – Sichtbar.md");
    const bot = await agent("Listen-Leser");
    expect((await setRights(bot.id, "read", { "Privat B": "kein" })).status).toBe(200);

    const listed = await call(routes.mindmaps.GET, "GET", "/api/mindmaps", bot.token);
    expect(listed.status).toBe(200);
    const names = (listed.body!.files as Array<{ filename: string }>).map((file) => file.filename);
    expect(names).toContain(open);
    expect(names).not.toContain(secret);
    expect(listed.text).not.toContain("Privat B");
    expect(listed.text).not.toContain("Vertraulich");
    // Menschen (token without an agent name) see everything as before.
    const human = await call(routes.mindmaps.GET, "GET", "/api/mindmaps", ownerToken);
    const humanNames = (human.body!.files as Array<{ filename: string }>).map((file) => file.filename);
    expect(humanNames).toEqual(expect.arrayContaining([open, secret]));
    const humanRead = await call(routes.mindmap.GET, "GET", `/api/mindmaps/${enc(secret)}`, ownerToken, { params: { filename: secret } });
    expect(humanRead.status).toBe(200);
    // A sub-area has its own right: kein for the parent area, read for one sub-area.
    expect((await setRights(bot.id, "read", { "Privat B": "kein", "Privat B/Offen": "read" })).status).toBe(200);
    const sub = await createMap("Privat B › Offen – Freigegeben.md");
    const afterSub = (await call(routes.mindmaps.GET, "GET", "/api/mindmaps", bot.token)).body!.files as Array<{ filename: string }>;
    expect(afterSub.map((file) => file.filename)).toContain(sub);
    expect(afterSub.map((file) => file.filename)).not.toContain(secret);
  });

  test("5.18 + 5.19 + read: the same token reads with read (write refused 403), proposes with propose (202), writes with write (changeId)", async () => {
    const file = await createMap("Aufgaben – Gleiche Karte.md");
    const bot = await agent("Wechsel-Agent");
    const put = (marker: string) => call(routes.mindmap.PUT, "PUT", `/api/mindmaps/${enc(file)}`, bot.token, { body: { markdown: `# Karte\n\n## ${marker}\n`, overwrite: true }, params: { filename: file } });
    const get = () => call(routes.mindmap.GET, "GET", `/api/mindmaps/${enc(file)}`, bot.token, { params: { filename: file } });
    const before = await markdownOf(file);

    expect((await setRights(bot.id, "kein", {})).status).toBe(200);
    expect((await get()).status).toBe(404);
    expect((await put("mit-kein")).status).not.toBe(200);
    expect(await markdownOf(file)).toBe(before);

    expect((await setRights(bot.id, "read", {})).status).toBe(200);
    expect((await get()).status).toBe(200);
    const readOnly = await put("mit-read");
    expect(readOnly.status).toBe(403);
    expect(readOnly.body).toMatchObject({ code: "AGENT_READ_ONLY" });
    expect(await markdownOf(file)).toBe(before);

    expect((await setRights(bot.id, "propose", {})).status).toBe(200);
    expect((await get()).status).toBe(200);
    const proposed = await put("mit-propose");
    expect(proposed.status).toBe(202);
    expect(proposed.body).toMatchObject({ mode: "proposed" });
    expect(await markdownOf(file)).toBe(before);

    expect((await setRights(bot.id, "write", {})).status).toBe(200);
    const written = await put("mit-write");
    expect(written.status).toBe(200);
    expect(written.body).toMatchObject({ mode: "written" });
    expect(typeof written.body!.changeId).toBe("string");
    expect(await markdownOf(file)).toContain("mit-write");
  });

  test("a new or renamed map in a kein area is refused without naming the area; a taken name is not revealed", async () => {
    const taken = await createMap("Tabu › Intern – Vorhanden.md");
    const bot = await agent("Anleger");
    expect((await setRights(bot.id, "write", { Tabu: "kein" })).status).toBe(200);
    const create = (filename: string) => call(routes.mindmaps.POST, "POST", "/api/mindmaps", bot.token, { body: { filename, markdown: "# Neu\n" } });
    const onTaken = await create("Tabu/Intern/Vorhanden.md");
    const onFree = await create("Tabu/Intern/Frei.md");
    expect(onTaken).toEqual(onFree);
    expect(onTaken.status).toBe(403);
    expect(onTaken.body).toMatchObject({ code: "AGENT_NO_ACCESS" });
    expect(onTaken.text).not.toContain("Tabu");
    expect(await markdownOf("Tabu › Intern – Frei.md")).toBeNull();
    // Moving a visible map into a kein area is refused the same way.
    const visible = await createMap("Offen – Wird verschoben.md");
    const move = await call(routes.mindmap.PATCH, "PATCH", `/api/mindmaps/${enc(visible)}`, bot.token, { body: { newFilename: "Tabu/Intern/Verschoben.md" }, params: { filename: visible } });
    expect(move.status).toBe(403);
    expect(move.body).toMatchObject({ code: "AGENT_NO_ACCESS" });
    expect(await markdownOf(visible)).not.toBeNull();
    expect(await markdownOf(taken)).not.toBeNull();
  });

  test("5.15: share links need the right to write and the release of the token, and never exist for a kein area", async () => {
    const file = await createMap("Weitergabe – Karte.md");
    const sharer = await agent("Teiler", { allowShare: true });
    const noShare = await agent("Ohne-Freigabe");
    const link = (token: string) => call(routes.shareLinks.POST, "POST", `/api/mindmaps/${enc(file)}/share-links`, token, { body: {}, params: { filename: file } });

    await setRights(sharer.id, "propose", {});
    await setRights(noShare.id, "write", {});
    const needsWrite = await link(sharer.token);
    expect(needsWrite.status).toBe(403);
    expect(needsWrite.body).toMatchObject({ code: "AGENT_WRITE_REQUIRED" });
    const needsRelease = await link(noShare.token);
    expect(needsRelease.status).toBe(403);
    expect(String(needsRelease.body!.error)).toContain("may not create share links");

    // With the right and the release it works (5.19 for sharing) ...
    await setRights(sharer.id, "write", {});
    expect((await link(sharer.token)).status).toBe(201);
    // ... and as soon as the area is kein the answer is "not found", as for a name that never existed.
    await setRights(sharer.id, "write", { Weitergabe: "kein" });
    const hidden = await link(sharer.token);
    const invented = await call(routes.shareLinks.POST, "POST", `/api/mindmaps/${enc("Weitergabe – Erfunden.md")}/share-links`, sharer.token, { body: {}, params: { filename: "Weitergabe – Erfunden.md" } });
    expect(hidden).toEqual(invented);
    expect(hidden.status).toBe(404);
    expect(hidden.body).toEqual({ error: "Mindmap not found." });
  });

  test("the sync server refuses a live session in a kein area, also for a token that may only read", async () => {
    const file = await createMap("Sync › Intern – Karte.md");
    const document = (await db.readCloudDocument(aliceId, file, teamA))!;
    const bot = await agent("Sync-Leser");
    const { createDatabasePersistence } = await import("../../packages/sync/src/persistence");
    const persistence = createDatabasePersistence(url!);
    const authorize = (tokenId: string) => persistence.authorize({ documentId: document.id, workspaceId: teamA, userId: aliceId, tokenId } as never);

    await setRights(bot.id, "write", {});
    expect(await authorize(bot.id)).toBe("write");
    await setRights(bot.id, "read", {});
    expect(await authorize(bot.id)).toBe("read");
    await setRights(bot.id, "write", { Sync: "kein" });
    await expect(authorize(bot.id)).rejects.toThrow("Cloud document not found or access denied.");

    const readScope = await db.createAccessToken({ userId: aliceId, name: `Nur-Lesen ${run}`, scope: "read", agentName: "Sync-Nur-Lesen" });
    await setRights(readScope.id, "write", { Sync: "kein" });
    await expect(authorize(readScope.id)).rejects.toThrow("Cloud document not found or access denied.");
    // The ticket route says the same as for a map that does not exist.
    const ticket = await call(routes.syncTicket.POST, "POST", "/api/sync-ticket", bot.token, { body: { filename: file, workspaceId: teamA } });
    const fake = await call(routes.syncTicket.POST, "POST", "/api/sync-ticket", bot.token, { body: { filename: "Sync › Intern – Erfunden.md", workspaceId: teamA } });
    expect(ticket).toEqual(fake);
    expect(ticket.status).toBe(404);
  });

  test("the change log and undo of an agent do not show or touch a map in an area that became kein", async () => {
    const file = await createMap("Verlauf › Intern – Vorher sichtbar.md");
    const bot = await agent("Verlaufs-Agent");
    await setRights(bot.id, "write", {});
    const written = await call(routes.mindmap.PUT, "PUT", `/api/mindmaps/${enc(file)}`, bot.token, { body: { markdown: "# Neu\n\n## Stand\n", overwrite: true }, params: { filename: file } });
    expect(written.status).toBe(200);
    const changeId = written.body!.changeId as string;
    const listedBefore = await call(routes.selfChanges.GET, "GET", "/api/mindmaps/agent-access/changes?limit=50", bot.token);
    expect((listedBefore.body!.changes as Array<{ id: string }>).map((change) => change.id)).toContain(changeId);

    await setRights(bot.id, "write", { Verlauf: "kein" });
    const listed = await call(routes.selfChanges.GET, "GET", "/api/mindmaps/agent-access/changes?limit=50", bot.token);
    expect(listed.status).toBe(200);
    expect(listed.text).not.toContain("Verlauf");
    expect(listed.text).not.toContain("Vorher sichtbar");
    const undo = (id: string) => call(routes.selfUndo.POST, "POST", "/api/mindmaps/agent-access/undo", bot.token, { body: { changeId: id } });
    const real = await undo(changeId);
    const fake = await undo("00000000-0000-4000-8000-000000000000");
    expect(real.status).toBe(404);
    expect(real.body?.code).toBe("CHANGE_NOT_FOUND");
    expect(fake.status).toBe(real.status);
    expect(await markdownOf(file)).toContain("Stand");
  });

  test("kein can be saved per area and as default through the rights API and is read back; invalid values are still refused", async () => {
    const bot = await agent("Rechte-Test");
    const saved = await setRights(bot.id, "kein", { Arbeit: "kein", "Arbeit/Offen": "read" });
    expect(saved.status).toBe(200);
    expect(saved.body).toMatchObject({ rights: { access: "kein", areas: { Arbeit: "kein", "Arbeit/Offen": "read" } } });
    expect(await db.getAgentTokenRights(bot.id, teamA)).toEqual({ access: "kein", areas: { Arbeit: "kein", "Arbeit/Offen": "read" } });
    const listed = await call(routes.rights.GET, "GET", `/api/workspaces/${teamA}/agent-rights`, ownerToken, { params: { workspaceId: teamA } });
    const entry = (listed.body!.tokens as Array<{ tokenId: string; rights: unknown }>).find((token) => token.tokenId === bot.id);
    expect(entry?.rights).toEqual({ access: "kein", areas: { Arbeit: "kein", "Arbeit/Offen": "read" } });
    expect((await setRights(bot.id, "nichts", {})).status).toBe(400);
    expect((await setRights(bot.id, "read", { Arbeit: "nope" })).status).toBe(400);
    // A missing row still falls back to propose, not to kein.
    const fresh = await agent("Ohne-Eintrag");
    expect(await db.getAgentTokenRights(fresh.id, teamA)).toEqual({ access: "propose", areas: {} });
  });

  test("the database accepts kein and refuses other values; an older check is replaced by the migration", async () => {
    const bot = await agent("Constraint-Test");
    // Rows with kein from the other cases would violate the old check; they are test data of this run or earlier ones.
    await sql`delete from bloom_agent_token_rights where default_access = 'kein'`;
    await sql`delete from bloom_agent_token_area_rights where access = 'kein'`;
    await sql`alter table bloom_agent_token_rights drop constraint if exists bloom_agent_token_rights_default_access_check`;
    await sql`alter table bloom_agent_token_rights add constraint bloom_agent_token_rights_default_access_check check (default_access in ('read', 'propose', 'write'))`;
    await sql`alter table bloom_agent_token_area_rights drop constraint if exists bloom_agent_token_area_rights_access_check`;
    await sql`alter table bloom_agent_token_area_rights add constraint bloom_agent_token_area_rights_access_check check (access in ('read', 'propose', 'write'))`;
    await db.migrateMarketSchema();
    expect(await sql`select conname from pg_constraint where conname in ('bloom_agent_token_rights_default_access_check', 'bloom_agent_token_area_rights_access_check') and pg_get_constraintdef(oid) like '%kein%'`).toHaveLength(2);
    expect((await setRights(bot.id, "kein", { Arbeit: "kein" })).status).toBe(200);
    await expect(sql`update bloom_agent_token_rights set default_access = 'alles' where access_token_id = ${bot.id}`).rejects.toThrow();
    await expect(sql`update bloom_agent_token_area_rights set access = 'alles' where access_token_id = ${bot.id}`).rejects.toThrow();
    await db.migrateMarketSchema();
  });
});
