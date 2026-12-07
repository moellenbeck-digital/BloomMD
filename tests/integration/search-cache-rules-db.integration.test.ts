/**
 * Cache and memory rules (#682, @t682) against a real Postgres and the real sync server, in ONE running process: the app's route
 * handlers, the database and the cloud store of each actor are built once and used for the whole test, never rebuilt between
 * the steps. A searches and cites an area only A may read; then B asks the same: no hit and no citation from A's sources.
 * A right taken away (area, token) works on the next search and citation of the same service. There is no search, citation or
 * answer cache today (docs/SUCHE-UND-RAG-PILOT.md 8.1); these tests fix the rule. Same set-up as search-read-boundary-db.integration.test.ts (#668).
 * Runs only with BLOOMMD_TEST_DATABASE_URL (a throwaway database; it is migrated here). Tag: @t682.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CloudKnowledgeStore } from "../../packages/wiki-cli/src/knowledge-store";
import { KnowledgeService } from "../../packages/wiki-cli/src/knowledge-service";
import { testDatabaseUrl } from "./db-test-url";

const url = testDatabaseUrl();
const SYNC_SECRET = "cache-rules-sync-secret-with-enough-entropy";
const BASE = "https://app.bloommd.test";

type Handler = (request: Request, context: { params: Promise<never> }) => Promise<Response>;
type RouteModule = Record<"GET" | "POST" | "PUT" | "PATCH" | "DELETE", Handler>;

describe.skipIf(!url)("cache and memory rules @t682 (Postgres, real sync server)", () => {
  let db: typeof import("../../apps/app/src/lib/db");
  let sql: import("../../apps/app/node_modules/postgres").Sql;
  let stopSync: () => Promise<void> = async () => undefined;
  const run = Date.now().toString(36);
  const stateDir = mkdtempSync(join(tmpdir(), "bloom-t682-state-"));

  let routes: { mindmap: RouteModule; mindmaps: RouteModule; rights: RouteModule; selfRights: RouteModule };
  let aliceId: string;
  let teamA: string;
  let ownerToken: string;

  const callRoute = async (handler: Handler, method: string, path: string, token: string, options: { body?: unknown; params?: Record<string, string> } = {}) => {
    const headers: Record<string, string> = { Authorization: `Bearer ${token}`, "X-BloomMD-Workspace-ID": teamA };
    if (options.body !== undefined) headers["Content-Type"] = "application/json";
    return handler(new Request(`${BASE}${path}`, { method, headers, body: options.body === undefined ? undefined : JSON.stringify(options.body) }), { params: Promise.resolve(options.params ?? {}) as Promise<never> });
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

  const agent = async (name: string) => {
    const created = await db.createAccessToken({ userId: aliceId, name: `${name} ${run}`, scope: "write", agentName: name });
    return { id: created.id, token: created.token };
  };
  const setRights = (tokenId: string, access: string, areas: Record<string, string> = {}) =>
    callRoute(routes.rights.PUT, "PUT", `/api/workspaces/${teamA}/agent-rights`, ownerToken, { body: { tokenId, access, areas }, params: { workspaceId: teamA } });
  const createMap = async (filename: string, body: string, frontmatter: Record<string, unknown> = {}) => {
    // The cloud store serves the stored Markdown, so the frontmatter has to be in the Markdown itself.
    const front = Object.keys(frontmatter).length > 0 ? `---\n${Object.entries(frontmatter).map(([key, value]) => `${key}: ${String(value)}`).join("\n")}\n---\n` : "";
    await db.writeCloudDocument({ userId: aliceId, workspaceId: teamA, filename, markdown: `${front}# ${filename}\n\n${body}\n`, frontmatter });
    return filename;
  };
  const paths = (answer: { hits: Array<{ path: string }> }) => [...new Set(answer.hits.map((hit) => hit.path))];
  /** The node ids of a map are generated on each read of the cloud document; compare everything but them. */
  const withoutIds = (answer: { query: string; hits: Array<Record<string, unknown>> }) => ({
    query: answer.query,
    hits: answer.hits.map(({ nodeId: _nodeId, citation, ...hit }) => {
      const cited = citation as { section: { heading: string } } | undefined;
      // The id of the section in the citation is generated on each read as well; the heading and the rest stay in the comparison.
      return cited ? { ...hit, citation: { ...cited, section: { heading: cited.section.heading } } } : hit;
    }),
  });

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    process.env.BLOOMMD_SYNC_SECRET = SYNC_SECRET;
    process.env.BLOOMMD_AUTH_SECRET = "cache-rules-auth-secret-with-enough-entropy";
    db = await import("../../apps/app/src/lib/db");
    const postgres = (await import("../../apps/app/node_modules/postgres")).default;
    sql = postgres(url!, { max: 2 });
    await db.migrateMarketSchema();
    await sql`delete from bloom_rate_limits where action in ('agent-rights-manage')`;

    const { createRoomManager } = await import("../../packages/sync/src/rooms");
    const { createSyncServer } = await import("../../packages/sync/src/server");
    const { createDatabasePersistence } = await import("../../packages/sync/src/persistence");
    const baseDir = mkdtempSync(join(tmpdir(), "bloom-t682-sync-"));
    const config = { baseDir, port: 0, persistDebounceMs: 20, destroyDelayMs: 20, syncSecret: SYNC_SECRET, databaseUrl: url };
    const roomManager = createRoomManager(config, createDatabasePersistence(url!));
    const { app, websocket } = createSyncServer(roomManager, config);
    const server = Bun.serve({ port: 0, fetch: app.fetch, websocket });
    process.env.BLOOMMD_SYNC_INTERNAL_URL = `http://127.0.0.1:${server.port}`;
    process.env.NEXT_PUBLIC_SYNC_URL = `http://127.0.0.1:${server.port}`;
    stopSync = async () => {
      await server.stop(true);
      rmSync(baseDir, { recursive: true, force: true });
      rmSync(stateDir, { recursive: true, force: true });
    };

    const apiRoot = "../../apps/app/src/app/api";
    routes = {
      mindmap: (await import(`${apiRoot}/mindmaps/[filename]/route`)) as unknown as RouteModule,
      mindmaps: (await import(`${apiRoot}/mindmaps/route`)) as unknown as RouteModule,
      rights: (await import(`${apiRoot}/workspaces/[workspaceId]/agent-rights/route`)) as unknown as RouteModule,
      selfRights: (await import(`${apiRoot}/mindmaps/agent-access/rights/route`)) as unknown as RouteModule,
    };

    aliceId = (await db.upsertMarketUser({ provider: "password", email: `alice-t682-${run}@bloommd.test`, name: "Alice Owner" }))!.id;
    teamA = (await db.createTeamWorkspace({ userId: aliceId, name: `Team A t682 ${run}` })).id;
    ownerToken = (await db.createAccessToken({ userId: aliceId, name: `Alice ${run}`, scope: "write" })).token;
  });

  afterAll(async () => {
    await stopSync();
    await sql?.end();
  });

  /** The hits of a search that may also be refused (a revoked token): a refusal counts as "nothing", and must not name the source either. */
  const hitsOrRefusal = async (search: Promise<{ hits: Array<{ path: string }> }>) => {
    try {
      return (await search).hits;
    } catch (error) {
      for (const leak of LEAKS) expect(String(error instanceof Error ? error.message : error)).not.toContain(leak);
      return [];
    }
  };
  const LEAKS = ["Aaa T682", "Gehaltsliste", "Geheim"];

  test("@t682 A searches and cites, then B asks the same in the same process: B gets no hit and no citation from A's sources", async () => {
    const word = `Teilwort${run}`;
    await createMap("Aaa T682 › Intern – Gehaltsliste.md", `Geheim: ${word} Quarkstrudel`);
    await createMap("Offen T682 – Karte.md", `Offen: ${word} Nichts Besonderes`);
    const botA = await agent("Alfa");
    const botB = await agent("Beta");
    expect((await setRights(botA.id, "read", {})).status).toBe(200);
    expect((await setRights(botB.id, "read", { "Aaa T682": "kein" })).status).toBe(200);
    // One service per actor, built once: every cache of this process is warm after A's calls.
    const a = serviceOf(botA.token, "Alfa");
    const b = serviceOf(botB.token, "Beta");
    // The answer B must equal: that of an actor who is only allowed the open area.
    const onlyOpen = await agent("Nur-Offen");
    expect((await setRights(onlyOpen.id, "kein", { "Offen T682": "read" })).status).toBe(200);
    const baseline = serviceOf(onlyOpen.token, "Nur-Offen");

    for (const includeStale of [false, true]) {
      const answerA = await a.search(word, { includeStale });
      expect(paths(answerA).sort()).toEqual(["Aaa T682 › Intern – Gehaltsliste.md", "Offen T682 – Karte.md"]);
      const cited = answerA.hits.find((hit) => hit.path.startsWith("Aaa T682"))!.citation!;
      expect(cited.source).toBe("Aaa T682 › Intern – Gehaltsliste.md");
      // A can follow its citation to the map (version) ...
      expect((await a.getMap(cited.source)).version).toBe(cited.version);

      const answerB = await b.search(word, { includeStale });
      expect(paths(answerB)).toEqual(["Offen T682 – Karte.md"]);
      expect(withoutIds(answerB)).toEqual(withoutIds(await baseline.search(word, { includeStale })));
      const text = JSON.stringify(answerB.hits);
      for (const leak of [...LEAKS, "Quarkstrudel"]) expect(text).not.toContain(leak);
      for (const hit of answerB.hits) expect(hit.citation!.source).toBe("Offen T682 – Karte.md");
      // ... B, holding the same citation, cannot: the server answers as for a map that does not exist.
      await expect(b.getMap(cited.source)).rejects.toThrow();
      // And A afterwards: B's question took nothing away from A.
      expect(paths(await a.search(word, { includeStale })).sort()).toEqual(["Aaa T682 › Intern – Gehaltsliste.md", "Offen T682 – Karte.md"]);
    }
    // A word only in A's area: B asks first, A second, B again.
    const only = `Nurwort${run}`;
    await createMap("Aaa T682 › Intern – Nur.md", `Geheim: ${only}`);
    expect((await b.search(only)).hits).toEqual([]);
    expect(paths(await a.search(only))).toEqual(["Aaa T682 › Intern – Nur.md"]);
    expect(await b.search(only)).toEqual({ query: only, hits: [] });
  });

  test("@t682 area taken away in the same process: the next search and the next citation of the same service give nothing from it", async () => {
    const word = `Entzugswort${run}`;
    const filename = await createMap("Entzug T682 › Intern – Karte.md", `Geheim: ${word}`);
    await createMap("Offen T682 – Entzug.md", `Offen: ${word}`);
    const bot = await agent("Entzogener");
    expect((await setRights(bot.id, "read", {})).status).toBe(200);
    const service = serviceOf(bot.token, "Entzogener");
    const citation = (await service.search(word)).hits.find((hit) => hit.path === filename)!.citation!;
    expect((await service.getMap(filename)).version).toBe(citation.version);

    expect((await setRights(bot.id, "read", { "Entzug T682": "kein" })).status).toBe(200);
    for (const includeStale of [false, true]) {
      const after = await service.search(word, { includeStale });
      expect(paths(after)).toEqual(["Offen T682 – Entzug.md"]);
      expect(JSON.stringify(after.hits)).not.toContain("Entzug T682");
      expect(after.hits.every((hit) => hit.citation!.source === "Offen T682 – Entzug.md")).toBe(true);
    }
    await expect(service.getMap(filename)).rejects.toThrow();
    // The citation the actor still holds opens nothing any more; the person still reads the map.
    expect(paths(await serviceOf(ownerToken, "Alice").search(word)).sort()).toEqual(["Entzug T682 › Intern – Karte.md", "Offen T682 – Entzug.md"]);
  });

  test("@t682 token revoked in the same process: the next search and the next citation give nothing", async () => {
    const word = `Tokenwort${run}`;
    const filename = await createMap("Token T682 – Karte.md", `Hier steht ${word}.`);
    const bot = await agent("Widerrufener");
    expect((await setRights(bot.id, "read", {})).status).toBe(200);
    const service = serviceOf(bot.token, "Widerrufener");
    expect((await service.search(word)).hits[0]!.citation!.source).toBe(filename);

    expect(await db.revokeAccessToken(aliceId, bot.id)).toBe(true);
    expect(await hitsOrRefusal(service.search(word))).toEqual([]);
    expect(await hitsOrRefusal(service.search(word, { includeStale: true }))).toEqual([]);
    await expect(service.getMap(filename)).rejects.toThrow();
    // The person is not affected by the revocation of an agent token.
    expect(paths(await serviceOf(ownerToken, "Alice").search(word))).toEqual([filename]);
  });
});
