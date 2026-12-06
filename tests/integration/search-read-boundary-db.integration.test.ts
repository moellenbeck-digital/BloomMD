/**
 * Search behind the read boundary of an agent token (#668) against a real Postgres: `KnowledgeService.search` over the
 * cloud store finds nothing from an area with `kein` — no hit, no title, no excerpt, no count, no position — and answers
 * as in a workspace without that area. The boundary is the one of #598 (`agent-gate.ts`), asked again on every search.
 * Acceptance cases: K1 (word only in B), K2 (word in A and B, `limit`), K4 (right taken away between two searches),
 * K5 (`includeStale`), K6 (a person finds everything). Runs only with BLOOMMD_TEST_DATABASE_URL (a throwaway database; it is
 * migrated here), see agent-token-read-limit-db.integration.test.ts. Tag: @t668.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CloudKnowledgeStore } from "../../packages/wiki-cli/src/knowledge-store";
import { KnowledgeService } from "../../packages/wiki-cli/src/knowledge-service";
import { testDatabaseUrl } from "./db-test-url";

const url = testDatabaseUrl();
const SYNC_SECRET = "search-read-boundary-sync-secret-with-enough-entropy";
const BASE = "https://app.bloommd.test";

type Handler = (request: Request, context: { params: Promise<never> }) => Promise<Response>;
type RouteModule = Record<"GET" | "POST" | "PUT" | "PATCH" | "DELETE", Handler>;

describe.skipIf(!url)("search read boundary @t668 (Postgres, real sync server)", () => {
  let db: typeof import("../../apps/app/src/lib/db");
  let sql: import("../../apps/app/node_modules/postgres").Sql;
  let stopSync: () => Promise<void> = async () => undefined;
  const run = Date.now().toString(36);
  const stateDir = mkdtempSync(join(tmpdir(), "bloom-t668-state-"));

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
  const withoutIds = (answer: { query: string; hits: Array<Record<string, unknown>> }) => ({ query: answer.query, hits: answer.hits.map(({ nodeId: _nodeId, ...hit }) => hit) });

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    process.env.BLOOMMD_SYNC_SECRET = SYNC_SECRET;
    process.env.BLOOMMD_AUTH_SECRET = "search-read-boundary-auth-secret-with-enough-entropy";
    db = await import("../../apps/app/src/lib/db");
    const postgres = (await import("../../apps/app/node_modules/postgres")).default;
    sql = postgres(url!, { max: 2 });
    await db.migrateMarketSchema();
    await sql`delete from bloom_rate_limits where action in ('agent-rights-manage')`;

    const { createRoomManager } = await import("../../packages/sync/src/rooms");
    const { createSyncServer } = await import("../../packages/sync/src/server");
    const { createDatabasePersistence } = await import("../../packages/sync/src/persistence");
    const baseDir = mkdtempSync(join(tmpdir(), "bloom-t668-sync-"));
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

    aliceId = (await db.upsertMarketUser({ provider: "password", email: `alice-t668-${run}@bloommd.test`, name: "Alice Owner" }))!.id;
    teamA = (await db.createTeamWorkspace({ userId: aliceId, name: `Team A t668 ${run}` })).id;
    ownerToken = (await db.createAccessToken({ userId: aliceId, name: `Alice ${run}`, scope: "write" })).token;
  });

  afterAll(async () => {
    await stopSync();
    await sql?.end();
  });

  test("K1: a word only in the kein area gives 0 hits, the answer of a workspace without that area; the owner finds it", async () => {
    const secret = `Quarkstrudel${run}`;
    await createMap("Privat T668 › Team – Gehaltsliste.md", `Geheim: ${secret}`);
    await createMap("Offen T668 – Karte.md", "Nichts Besonderes");
    const bot = await agent("Suchender");
    expect((await setRights(bot.id, "read", { "Privat T668": "kein" })).status).toBe(200);

    const hidden = await serviceOf(bot.token, "Suchender").search(secret);
    expect(hidden).toEqual({ query: secret, hits: [] });
    // Same answer as for a word that exists nowhere.
    expect(hidden.hits).toEqual((await serviceOf(bot.token, "Suchender").search(`Nirgends${run}`)).hits);
    expect(JSON.stringify(hidden)).not.toContain("Gehaltsliste");
    // A person (token without agent name) finds it as before.
    expect(paths(await serviceOf(ownerToken, "Alice").search(secret))).toEqual(["Privat T668 › Team – Gehaltsliste.md"]);
  });

  test("K2: a word in A and in B: hits, order and limit equal those of a workspace with only A; no title, path or excerpt from B", async () => {
    const word = `Gemeinwort${run}`;
    // B has the same word in more maps than the limit allows: if B took part, it could take the limit.
    await createMap("Aaa T668 › Intern – Erste.md", `${word} in B`);
    await createMap("Aaa T668 › Intern – Zweite.md", `${word} nochmal in B`);
    await createMap("Offen T668 – Eins.md", `${word} in A`);
    await createMap("Offen T668 – Zwei.md", `${word} wieder in A`);
    const bot = await agent("Gemeinwort-Sucher");
    expect((await setRights(bot.id, "read", { "Aaa T668": "kein" })).status).toBe(200);
    const only = await agent("Nur-A");
    expect((await setRights(only.id, "kein", { "Offen T668": "read" })).status).toBe(200);

    for (const limit of [undefined, 1, 2]) {
      const answer = await serviceOf(bot.token, "B").search(word, { limit });
      const reference = await serviceOf(only.token, "A").search(word, { limit });
      expect(withoutIds(answer)).toEqual(withoutIds(reference));
      expect(JSON.stringify(answer)).not.toContain("Aaa T668");
      expect(JSON.stringify(answer)).not.toContain("Erste");
    }
    // The list order of the server is not alphabetical; the limit cut must hold one readable map, whichever comes first.
    const first = paths(await serviceOf(bot.token, "B").search(word, { limit: 1 }));
    expect(first).toHaveLength(1);
    expect(first[0]).toMatch(/^Offen T668 – /);
    expect(paths(await serviceOf(ownerToken, "Alice").search(word))).toHaveLength(4);
  });

  test("K4: the right set to kein between two searches: the second search no longer returns the area (rights asked again, nothing cached)", async () => {
    const word = `Wechselwort${run}`;
    await createMap("Wechsel T668 › Intern – Karte.md", word);
    const bot = await agent("Wechsler");
    expect((await setRights(bot.id, "read", {})).status).toBe(200);
    const service = serviceOf(bot.token, "Wechsler");
    expect(paths(await service.search(word))).toEqual(["Wechsel T668 › Intern – Karte.md"]);
    expect((await setRights(bot.id, "read", { "Wechsel T668": "kein" })).status).toBe(200);
    expect(await service.search(word)).toEqual({ query: word, hits: [] });
  });

  test("K5: includeStale brings no map from the kein area, not even as expired; the readable expired map is marked", async () => {
    const word = `Altwort${run}`;
    const old = { stale_after: "2020-01-01", status: "veraltet" };
    await createMap("Archiv T668 › Intern – Abgelaufen.md", word, old);
    await createMap("Offen T668 – Abgelaufen.md", word, old);
    const bot = await agent("Archiv-Sucher");
    expect((await setRights(bot.id, "read", { "Archiv T668": "kein" })).status).toBe(200);

    const answer = await serviceOf(bot.token, "Archiv-Sucher").search(word, { includeStale: true });
    expect(paths(answer)).toEqual(["Offen T668 – Abgelaufen.md"]);
    expect(JSON.stringify(answer)).not.toContain("Archiv T668");
    expect(await serviceOf(bot.token, "Archiv-Sucher").search(word)).toEqual({ query: word, hits: [] });
    expect(paths(await serviceOf(ownerToken, "Alice").search(word, { includeStale: true })).sort()).toEqual(["Archiv T668 › Intern – Abgelaufen.md", "Offen T668 – Abgelaufen.md"]);
  });

  test("the boundary of the service names actor and moment, hides the kein area and leaves a person unrestricted", async () => {
    await createMap("Grenze T668 › Intern – Karte.md", "Inhalt");
    const bot = await agent("Grenz-Agent");
    expect((await setRights(bot.id, "read", { "Grenze T668": "kein" })).status).toBe(200);
    const now = new Date("2026-12-06T09:00:00Z");
    const boundary = await serviceOf(bot.token, "Grenz-Agent").readBoundary(now);
    expect(boundary).toMatchObject({ actor: "Grenz-Agent", now });
    expect(boundary.canRead("Grenze T668 › Intern – Karte.md")).toBe(false);
    expect(boundary.canRead("Offen T668 – Eins.md")).toBe(true);
    expect((await serviceOf(ownerToken, "Alice").readBoundary(now)).canRead("Grenze T668 › Intern – Karte.md")).toBe(true);
  });
});
