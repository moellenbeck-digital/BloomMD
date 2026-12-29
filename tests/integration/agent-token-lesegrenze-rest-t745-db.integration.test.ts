/**
 * Remaining acceptance cases of section 5 of docs/RECHTE-UND-DELEGATION.md for agent tokens (#745, follow-up of #598),
 * against a real Postgres and a real sync server: 5.1 (search by title, content word and area name), 5.5 and 5.7 (move and
 * rename), 5.11 (right lowered to `kein` during an open sync connection), 5.13 and 5.14 (expired or revoked token), 5.20
 * (delegation with expiry, revocation, new delegation with a new scope). Every negative case checks that the answer for a
 * map in a `kein` area equals the answer for an invented name and names neither title nor area.
 * Runs only with BLOOMMD_TEST_DATABASE_URL (a throwaway database; it is migrated here), see
 * agent-token-read-limit-db.integration.test.ts. Tag: @t745.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { documentToYDoc, parseFile, serializeToMarkdown, yDocToDocument, yUpdateContentDiff } from "../../packages/core/src/index";
import { SyncProvider } from "../../packages/ui/src/sync/SyncProvider";
import { KnowledgeService } from "../../packages/wiki-cli/src/knowledge-service";
import { CloudKnowledgeStore } from "../../packages/wiki-cli/src/knowledge-store";
import { testDatabaseUrl } from "./db-test-url";

const url = testDatabaseUrl();
const SYNC_SECRET = "agent-token-rest-t745-sync-secret-with-enough-entropy";
const BASE = "https://app.bloommd.test";

type Handler = (request: Request, context: { params: Promise<never> }) => Promise<Response>;
type RouteModule = Record<"GET" | "POST" | "PUT" | "PATCH" | "DELETE", Handler>;

interface Reply {
  status: number;
  body: Record<string, unknown> | null;
  text: string;
}

describe.skipIf(!url)("remaining read-limit cases of section 5 @t745 (Postgres, real sync server)", () => {
  let db: typeof import("../../apps/app/src/lib/db");
  let sql: import("../../apps/app/node_modules/postgres").Sql;
  let stopSync: () => void = () => undefined;
  let syncRooms: () => Array<{ yDoc: Parameters<typeof yDocToDocument>[0] }> = () => [];
  const providers: Array<{ destroy: () => void }> = [];
  const run = Date.now().toString(36);
  const stateDir = mkdtempSync(join(tmpdir(), "bloom-t745-state-"));

  let routes: { mindmap: RouteModule; mindmaps: RouteModule; nodes: RouteModule; history: RouteModule; syncTicket: RouteModule; rights: RouteModule; selfRights: RouteModule; selfChanges: RouteModule; selfUndo: RouteModule };
  let aliceId: string;
  let teamA: string;
  let ownerToken: string;
  let counter = 0;

  const enc = encodeURIComponent;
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

  const agent = async (name: string, options: { expiresInDays?: number } = {}) => {
    const created = await db.createAccessToken({ userId: aliceId, name: `${name} ${run}`, scope: "write", agentName: name, ...(options.expiresInDays ? { expiresInDays: options.expiresInDays } : {}) });
    return { id: created.id, token: created.token };
  };
  const setRights = (tokenId: string, access: string, areas: Record<string, string> = {}) =>
    call(routes.rights.PUT, "PUT", `/api/workspaces/${teamA}/agent-rights`, ownerToken, { body: { tokenId, access, areas }, params: { workspaceId: teamA } });
  const createMap = async (filename: string, body = "Geheimer Inhalt.") => {
    await db.writeCloudDocument({ userId: aliceId, workspaceId: teamA, filename, markdown: `# ${filename}\n\n${body}\n`, frontmatter: {} });
    return filename;
  };
  const markdownOf = async (filename: string) => (await db.readCloudDocument(aliceId, filename, teamA))?.markdown ?? null;
  const rename = (token: string, from: string, to: string) => call(routes.mindmap.PATCH, "PATCH", `/api/mindmaps/${enc(from)}`, token, { body: { newFilename: to }, params: { filename: from } });
  const get = (token: string, filename: string) => call(routes.mindmap.GET, "GET", `/api/mindmaps/${enc(filename)}`, token, { params: { filename } });
  const names = (listed: Reply) => (listed.body!.files as Array<{ filename: string }>).map((file) => file.filename);
  const leaks = (reply: Reply, words: string[]) => words.filter((word) => reply.text.includes(word));

  /** Every way an agent reaches one map by name, without the ones that change the map. */
  const reach = (token: string, filename: string): Array<[string, () => Promise<Reply>]> => [
    ["GET map", () => get(token, filename)],
    ["GET ?file", () => call(routes.mindmaps.GET, "GET", `/api/mindmaps?file=${enc(filename)}`, token)],
    ["POST nodes", () => call(routes.nodes.POST, "POST", `/api/mindmaps/${enc(filename)}/nodes`, token, { body: { nodes: [{ title: "Neu" }] }, params: { filename } })],
    ["GET history", () => call(routes.history.GET, "GET", `/api/mindmaps/${enc(filename)}/history`, token, { params: { filename } })],
    ["POST sync ticket", () => call(routes.syncTicket.POST, "POST", "/api/sync-ticket", token, { body: { filename, workspaceId: teamA } })],
  ];
  /** The answer for `hidden` equals the answer for `invented` on every way, and names nothing of it. */
  const sameAsInvented = async (token: string, hidden: string, invented: string, words: string[]) => {
    const real = reach(token, hidden);
    const fake = reach(token, invented);
    for (const [index, [label, ask]] of real.entries()) {
      const [answer, reference] = [await ask(), await fake[index]![1]()];
      expect({ label, status: answer.status, body: answer.body }).toEqual({ label, status: reference.status, body: reference.body });
      expect({ label, ok: answer.status === 200 }).toEqual({ label, ok: false });
      expect({ label, leaks: leaks(answer, words) }).toEqual({ label, leaks: [] });
    }
  };

  /** The cloud store of one token; its HTTP calls go straight to the route handlers of the app. */
  const serviceOf = (token: string, label: string) => {
    const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const target = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
      const headers = new Headers(init?.headers);
      const path = `${target.pathname}${target.search}`;
      const send = (handler: Handler, params: Record<string, string> = {}) =>
        handler(new Request(`${BASE}${path}`, { method: init?.method ?? "GET", headers, body: init?.body as BodyInit | undefined }), { params: Promise.resolve(params) as Promise<never> });
      if (target.pathname === "/api/mindmaps/agent-access/rights") return send(routes.selfRights.GET);
      if (target.pathname === "/api/mindmaps") return send(routes.mindmaps.GET);
      const match = /^\/api\/mindmaps\/([^/]+)$/.exec(target.pathname);
      if (match) return send(routes.mindmap.GET, { filename: decodeURIComponent(match[1]!) });
      throw new Error(`unexpected request ${path}`);
    }) as typeof fetch;
    return new KnowledgeService(new CloudKnowledgeStore({ url: BASE, token, workspaceId: teamA, stateDir, fetch: fetcher }), label);
  };

  const waitFor = async (predicate: () => boolean | Promise<boolean>, timeoutMs = 4000) => {
    const deadline = Date.now() + timeoutMs;
    while (!(await predicate())) {
      if (Date.now() > deadline) return false;
      await Bun.sleep(20);
    }
    return true;
  };
  const inRoom = (marker: string) => syncRooms().some((room) => serializeToMarkdown(yDocToDocument(room.yDoc)).includes(marker));

  /** A map, an agent token with the given right and an open live connection of that token (a browser tab). */
  const openSession = async (access: string, areas: Record<string, string> = {}) => {
    const filename = `Live T745 › dev-team – Karte ${++counter} ${run}.md`;
    await createMap(filename, "Start.");
    const created = await agent(`Live-T745-${counter}`);
    expect((await setRights(created.id, access, areas)).status).toBe(200);
    const ticket = await call(routes.syncTicket.POST, "POST", "/api/sync-ticket", created.token, { body: { filename, workspaceId: teamA } });
    expect(ticket.status).toBe(200);
    const template = documentToYDoc(parseFile("leer.md", "# Leer\n"));
    const doc = new (template.constructor as new () => typeof template)();
    const state = { revoked: false };
    const provider = new SyncProvider({ url: ticket.body!.websocketUrl as string, doc, resyncIntervalMs: 150, connectionTimeoutMs: 10_000, maxReconnectAttempts: 0, onAccessRevoked: () => { state.revoked = true; } });
    providers.push({ destroy: () => provider.destroy() });
    provider.connect();
    expect(await waitFor(() => yDocToDocument(doc).nodes.size > 0)).toBe(true);
    const edit = (marker: string) => {
      const current = yDocToDocument(doc);
      yUpdateContentDiff(doc, current.rootId, current.nodes.get(current.rootId)?.content ?? "", `${current.nodes.get(current.rootId)?.content ?? ""} ${marker}`);
    };
    return { filename, tokenId: created.id, token: created.token, state, edit };
  };

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    process.env.BLOOMMD_SYNC_SECRET = SYNC_SECRET;
    process.env.BLOOMMD_AUTH_SECRET = "agent-token-rest-t745-auth-secret-with-enough-entropy";
    db = await import("../../apps/app/src/lib/db");
    const postgres = (await import("../../apps/app/node_modules/postgres")).default;
    sql = postgres(url!, { max: 2 });
    await db.migrateMarketSchema();
    await sql`delete from bloom_rate_limits where action in ('agent-rights-manage', 'sync-ticket')`;

    const { createRoomManager } = await import("../../packages/sync/src/rooms");
    const { createSyncServer } = await import("../../packages/sync/src/server");
    const { createDatabasePersistence } = await import("../../packages/sync/src/persistence");
    const baseDir = mkdtempSync(join(tmpdir(), "bloom-t745-sync-"));
    const config = { baseDir, port: 0, persistDebounceMs: 20, destroyDelayMs: 20, syncSecret: SYNC_SECRET, databaseUrl: url };
    const roomManager = createRoomManager(config, createDatabasePersistence(url!));
    const { app, websocket } = createSyncServer(roomManager, config);
    const server = Bun.serve({ port: 0, fetch: app.fetch, websocket });
    syncRooms = () => [...roomManager.getRooms().values()];
    process.env.BLOOMMD_SYNC_INTERNAL_URL = `http://127.0.0.1:${server.port}`;
    process.env.NEXT_PUBLIC_SYNC_URL = `http://127.0.0.1:${server.port}`;
    stopSync = () => {
      void server.stop(true);
      rmSync(baseDir, { recursive: true, force: true });
      rmSync(stateDir, { recursive: true, force: true });
    };

    const apiRoot = "../../apps/app/src/app/api";
    routes = {
      mindmap: (await import(`${apiRoot}/mindmaps/[filename]/route`)) as unknown as RouteModule,
      mindmaps: (await import(`${apiRoot}/mindmaps/route`)) as unknown as RouteModule,
      nodes: (await import(`${apiRoot}/mindmaps/[filename]/nodes/route`)) as unknown as RouteModule,
      history: (await import(`${apiRoot}/mindmaps/[filename]/history/route`)) as unknown as RouteModule,
      syncTicket: (await import(`${apiRoot}/sync-ticket/route`)) as unknown as RouteModule,
      rights: (await import(`${apiRoot}/workspaces/[workspaceId]/agent-rights/route`)) as unknown as RouteModule,
      selfRights: (await import(`${apiRoot}/mindmaps/agent-access/rights/route`)) as unknown as RouteModule,
      selfChanges: (await import(`${apiRoot}/mindmaps/agent-access/changes/route`)) as unknown as RouteModule,
      selfUndo: (await import(`${apiRoot}/mindmaps/agent-access/undo/route`)) as unknown as RouteModule,
    };

    aliceId = (await db.upsertMarketUser({ provider: "password", email: `alice-t745-${run}@bloommd.test`, name: "Alice Owner" }))!.id;
    teamA = (await db.createTeamWorkspace({ userId: aliceId, name: `Team A t745 ${run}` })).id;
    ownerToken = (await db.createAccessToken({ userId: aliceId, name: `Alice ${run}`, scope: "write" })).token;
  });

  afterAll(async () => {
    for (const provider of providers) provider.destroy();
    stopSync();
    await sql?.end();
  });

  test("5.1: a search by title, by content word and by area name finds nothing in a kein area and answers like a search for a word that exists nowhere", async () => {
    const title = `Gehaltsliste${run}`;
    const word = `Quarkstrudel${run}`;
    const area = `PrivatSuche${run}`;
    await createMap(`${area} › Team – ${title}.md`, `Geheim: ${word}`);
    await createMap(`Offen T745 ${run} – Karte.md`, "Nichts Besonderes");
    const bot = await agent("Sucher-T745");
    expect((await setRights(bot.id, "read", { [area]: "kein" })).status).toBe(200);
    const service = serviceOf(bot.token, "Sucher-T745");

    for (const [kind, query] of [["title", title], ["content word", word], ["area name", area]] as const) {
      const answer = await service.search(query);
      const nowhere = await service.search(`Nirgends${kind.replace(" ", "")}${run}`);
      expect({ kind, hits: answer.hits }).toEqual({ kind, hits: [] });
      expect({ kind, hits: answer.hits }).toEqual({ kind, hits: nowhere.hits });
      // `similar` depends on the words asked for, so it may differ; it may only name maps the agent can read.
      const { similar = [], ...rest } = answer;
      const { similar: _elsewhere, ...nowhereRest } = nowhere;
      expect({ kind, answer: { ...rest, query: "" } }).toEqual({ kind, answer: { ...nowhereRest, query: "" } });
      expect({ kind, leaked: ["Geheim", title, word, area].some((text) => JSON.stringify([answer.hits, similar]).includes(text)) }).toEqual({ kind, leaked: false });
    }
    // A person (token without agent name) finds the content word as before.
    const ownerService = serviceOf(ownerToken, "Alice");
    for (const [kind, query] of [["title", title], ["content word", word], ["area name", area]] as const) {
      expect({ kind, found: (await ownerService.search(query)).hits.length > 0 }).toEqual({ kind, found: true });
    }
  });

  test("5.5: a map moved into a kein area is gone for the agent under the old and the new name, and a later undo of its change restores nothing", async () => {
    const area = `PrivatUmzug${run}`;
    const from = `Gemeinsam T745 ${run} › Team – Budget${run}.md`;
    const to = `${area} › Team – Haushalt${run}.md`;
    await createMap(from, "Zahlen.");
    const bot = await agent("Umzug-T745");
    expect((await setRights(bot.id, "write", { [`Gemeinsam T745 ${run}`]: "write", [area]: "kein" })).status).toBe(200);
    // Before the move the agent reads and writes the map, and its change is logged.
    expect((await get(bot.token, from)).status).toBe(200);
    const written = await call(routes.mindmap.PUT, "PUT", `/api/mindmaps/${enc(from)}`, bot.token, { body: { markdown: "# Budget\n\n## Stand\n", overwrite: true }, params: { filename: from } });
    expect(written.status).toBe(200);
    const changeId = written.body!.changeId as string;

    // A person moves it into the protected area.
    expect((await rename(ownerToken, from, to)).status).toBe(200);
    expect(await markdownOf(from)).toBeNull();
    expect(await markdownOf(to)).toContain("Stand");

    const words = [area, `Haushalt${run}`];
    await sameAsInvented(bot.token, to, `${area} › Team – Gibt es nicht ${run}.md`, words);
    await sameAsInvented(bot.token, from, `Gemeinsam T745 ${run} › Team – Gibt es nicht ${run}.md`, [area, "Zahlen"]);
    const listed = await call(routes.mindmaps.GET, "GET", "/api/mindmaps", bot.token);
    expect(listed.status).toBe(200);
    expect(names(listed)).not.toContain(to);
    expect(names(listed)).not.toContain(from);
    expect(leaks(listed, [area, `Haushalt${run}`])).toEqual([]);
    // The agent's own log keeps its entry under the name it wrote (an area it may see). It names neither the new area nor the new title, and an
    // undo writes nothing: the map is not at that name any more, so the answer is "edited later", not a restore of the old state.
    const changes = await call(routes.selfChanges.GET, "GET", "/api/mindmaps/agent-access/changes?limit=50", bot.token);
    expect(leaks(changes, [area, `Haushalt${run}`])).toEqual([]);
    const undo = await call(routes.selfUndo.POST, "POST", "/api/mindmaps/agent-access/undo", bot.token, { body: { changeId } });
    expect(undo.status).toBe(409);
    expect(undo.body).toMatchObject({ code: "CHANGE_EDITED_LATER" });
    expect(leaks(undo, [area, `Haushalt${run}`])).toEqual([]);
    expect(await markdownOf(from)).toBeNull();
    expect(await markdownOf(to)).toContain("Stand");
    // The person still reads the map under its new name.
    expect((await get(ownerToken, to)).status).toBe(200);
  });

  test("5.7: the protection follows the area in the current name of the map: a title change in a kein area stays hidden, a rename into an open area makes it readable, a rename by the agent stays out of sight of another agent", async () => {
    const hiddenArea = `PrivatName${run}`;
    const openArea = `Offen T745 ${run}`;
    const bot = await agent("Umbenenner-T745");
    expect((await setRights(bot.id, "write", { [hiddenArea]: "kein", [openArea]: "write" })).status).toBe(200);

    // A title change inside the kein area: still no way in, the new title appears nowhere.
    const old = await createMap(`${hiddenArea} › Team – Alt${run}.md`);
    const renamed = `${hiddenArea} › Team – Neu${run}.md`;
    expect((await rename(ownerToken, old, renamed)).status).toBe(200);
    await sameAsInvented(bot.token, renamed, `${hiddenArea} › Team – Erfunden${run}.md`, [hiddenArea, `Neu${run}`, `Alt${run}`]);
    await sameAsInvented(bot.token, old, `${hiddenArea} › Team – Erfunden${run}.md`, [hiddenArea, `Neu${run}`, `Alt${run}`]);
    const listed = await call(routes.mindmaps.GET, "GET", "/api/mindmaps", bot.token);
    expect(leaks(listed, [hiddenArea, `Neu${run}`, `Alt${run}`])).toEqual([]);

    // The area comes from the current name: leaving the kein area makes the map readable (this is the rule, see 4.3).
    const out = `${openArea} – Neu${run}.md`;
    expect((await rename(ownerToken, renamed, out)).status).toBe(200);
    expect((await get(bot.token, out)).status).toBe(200);
    expect((await get(bot.token, renamed)).status).toBe(404);

    // The agent renames a map in its own area; an agent with kein there sees neither the old nor the new name, nor a log entry.
    const stranger = await agent("Fremd-T745");
    expect((await setRights(stranger.id, "read", { [openArea]: "kein" })).status).toBe(200);
    const mine = await createMap(`${openArea} – Eins${run}.md`);
    const mineNew = `${openArea} – Zwei${run}.md`;
    expect((await rename(bot.token, mine, mineNew)).status).toBe(200);
    expect((await get(bot.token, mineNew)).status).toBe(200);
    expect((await get(bot.token, mine)).status).toBe(404);
    await sameAsInvented(stranger.token, mineNew, `${openArea} – Erfunden${run}.md`, [openArea, `Zwei${run}`, `Eins${run}`]);
    await sameAsInvented(stranger.token, mine, `${openArea} – Erfunden${run}.md`, [openArea, `Zwei${run}`, `Eins${run}`]);
    const strangerList = await call(routes.mindmaps.GET, "GET", "/api/mindmaps", stranger.token);
    expect(leaks(strangerList, [openArea, `Zwei${run}`, `Eins${run}`])).toEqual([]);
    const strangerChanges = await call(routes.selfChanges.GET, "GET", "/api/mindmaps/agent-access/changes?limit=50", stranger.token);
    expect(strangerChanges.body!.changes).toEqual([]);
    expect(Number((await sql`select count(*)::int as n from bloom_agent_token_changes where access_token_id = ${stranger.id}`)[0]!.n)).toBe(0);
  });

  test("5.11: the right is lowered to kein while a connection is open: the next edit is not applied, the connection is closed, a new ticket answers like for a map that does not exist", async () => {
    const lowerings: Array<[string, (session: Awaited<ReturnType<typeof openSession>>) => Promise<Reply>]> = [
      ["area kein", (session) => setRights(session.tokenId, "write", { "Live T745": "kein" })],
      ["default kein", (session) => setRights(session.tokenId, "kein", {})],
    ];
    for (const [label, lower] of lowerings) {
      const session = await openSession("write");
      const marker = (text: string) => `${text}${counter}${run}`.replace(/[^A-Za-z0-9]/g, "");
      // An agent token never writes live (#636), so not even before the lowering.
      session.edit(marker("VORHER"));
      await Bun.sleep(300);
      expect({ label, inRoom: inRoom(marker("VORHER")) }).toEqual({ label, inRoom: false });

      expect((await lower(session)).status).toBe(200);
      session.edit(marker("NACHHER"));
      expect({ label, closed: await waitFor(() => session.state.revoked) }).toEqual({ label, closed: true });
      await Bun.sleep(300);
      expect({ label, inRoom: inRoom(marker("NACHHER")) }).toEqual({ label, inRoom: false });
      expect(await markdownOf(session.filename)).not.toContain(marker("NACHHER"));

      // A new ticket for that map: the answer of a name that never existed.
      const ticket = await call(routes.syncTicket.POST, "POST", "/api/sync-ticket", session.token, { body: { filename: session.filename, workspaceId: teamA } });
      const fake = await call(routes.syncTicket.POST, "POST", "/api/sync-ticket", session.token, { body: { filename: `Live T745 › dev-team – Erfunden ${counter} ${run}.md`, workspaceId: teamA }, params: {} });
      expect({ label, status: ticket.status, body: ticket.body }).toEqual({ label, status: 404, body: fake.body });
      expect(leaks(ticket, ["Live T745", "dev-team", "Karte"])).toEqual([]);
    }
  });

  test("5.13 + 5.14: an expired and a revoked token get the same 401 for a map in a kein area as for an invented name, on every way and for the list", async () => {
    const area = `PrivatToken${run}`;
    const hidden = await createMap(`${area} › Team – Gehaltsliste${run}.md`);
    const invented = `${area} › Team – Gibt es nicht${run}.md`;
    const open = await createMap(`Offen T745 ${run} – Token.md`);

    const expired = await agent("Abgelaufen-T745");
    const revoked = await agent("Widerrufen-T745");
    for (const bot of [expired, revoked]) expect((await setRights(bot.id, "write", { [area]: "kein" })).status).toBe(200);
    // Both work first (5.20: access during the term), then they end in two different ways.
    expect((await get(expired.token, open)).status).toBe(200);
    expect((await get(revoked.token, open)).status).toBe(200);
    await sql`update bloom_access_tokens set expires_at = now() - interval '1 minute' where id = ${expired.id}`;
    expect(await db.revokeAccessToken(aliceId, revoked.id)).toBe(true);

    const unknown = `bloom_pat_${"u".repeat(43)}`;
    for (const [kind, token] of [["expired", expired.token], ["revoked", revoked.token], ["unknown", unknown]] as const) {
      for (const [index, [label, ask]] of reach(token, hidden).entries()) {
        const answer = await ask();
        const reference = await reach(token, invented)[index]![1]();
        expect({ kind, label, status: answer.status, body: answer.body }).toEqual({ kind, label, status: 401, body: reference.body });
        expect({ kind, label, leaks: leaks(answer, [area, `Gehaltsliste${run}`, "Geheim"]) }).toEqual({ kind, label, leaks: [] });
      }
      // The visible map and the list are refused as well: the token as a whole ends, not only the protected area.
      expect({ kind, open: (await get(token, open)).status }).toEqual({ kind, open: 401 });
      const listed = await call(routes.mindmaps.GET, "GET", "/api/mindmaps", token);
      expect({ kind, status: listed.status, leaks: leaks(listed, [area, `Gehaltsliste${run}`]) }).toEqual({ kind, status: 401, leaks: [] });
    }
    // Nothing was stored for them, and the person still reads everything.
    expect(await markdownOf(hidden)).toContain("Geheimer Inhalt");
    expect(Number((await sql`select count(*)::int as n from bloom_agent_token_changes where access_token_id in (${expired.id}, ${revoked.id})`)[0]!.n)).toBe(0);
    expect((await get(ownerToken, hidden)).status).toBe(200);
  });

  test("5.20: a delegation with a term reads until it ends; after the revocation a new token with a new scope reads only that scope, the old one stays refused", async () => {
    const area = `PrivatDelegation${run}`;
    const hidden = await createMap(`${area} › Team – Gehaltsliste${run}.md`);
    const open = await createMap(`Offen T745 ${run} – Delegation.md`);
    const other = await createMap(`Weiter T745 ${run} – Delegation.md`);

    const first = await agent("Delegation-T745", { expiresInDays: 1 });
    expect((await setRights(first.id, "kein", { [`Offen T745 ${run}`]: "read", [`Weiter T745 ${run}`]: "read" })).status).toBe(200);
    const expiresAt = new Date(String((await sql`select expires_at from bloom_access_tokens where id = ${first.id}`)[0]!.expires_at));
    expect(expiresAt.getTime()).toBeGreaterThan(Date.now());
    // During the term: both areas read, the protected one is not there.
    expect((await get(first.token, open)).status).toBe(200);
    expect((await get(first.token, other)).status).toBe(200);
    await sameAsInvented(first.token, hidden, `${area} › Team – Gibt es nicht${run}.md`, [area, `Gehaltsliste${run}`]);

    // The person revokes it; the next request fails everywhere.
    expect(await db.revokeAccessToken(aliceId, first.id)).toBe(true);
    for (const file of [open, other, hidden]) expect({ file, status: (await get(first.token, file)).status }).toEqual({ file, status: 401 });

    // A new delegation with a narrower scope: only `Offen`, nothing else, and read only.
    const second = await agent("Delegation-T745-neu");
    expect((await setRights(second.id, "kein", { [`Offen T745 ${run}`]: "read" })).status).toBe(200);
    expect((await get(second.token, open)).status).toBe(200);
    const write = await call(routes.mindmap.PUT, "PUT", `/api/mindmaps/${enc(open)}`, second.token, { body: { markdown: "# X\n", overwrite: true }, params: { filename: open } });
    expect(write.status).toBe(403);
    expect(write.body).toMatchObject({ code: "AGENT_READ_ONLY" });
    // The scope of the first one is not inherited: `Weiter` and the protected area answer like names that never existed.
    await sameAsInvented(second.token, other, `Weiter T745 ${run} – Gibt es nicht.md`, [`Weiter T745 ${run}`]);
    await sameAsInvented(second.token, hidden, `${area} › Team – Gibt es nicht${run}.md`, [area, `Gehaltsliste${run}`]);
    const listed = await call(routes.mindmaps.GET, "GET", "/api/mindmaps", second.token);
    expect(names(listed)).toContain(open);
    expect(names(listed)).not.toContain(other);
    expect(names(listed)).not.toContain(hidden);
    expect((await get(first.token, open)).status).toBe(401);
  });
});
