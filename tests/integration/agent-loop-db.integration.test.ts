/**
 * Agent loop with a rights check per step (#683) against a real Postgres, cloud case: the `loop` parameter of the reading
 * MCP tools (`knowledgeServerOptions` over the cloud store of one agent token). One call function stays up for the whole case;
 * the owner changes the rights, revokes the token or lets it expire from outside, between two steps. Acceptance cases:
 * K1 (revocation in the middle: no hit, no excerpt; the abort stays), K2 (a new loop works within the current rights),
 * K3 (token revoked or expired while the loop is open: Z1), K4 (five steps deliver, the sixth is refused).
 * Runs only with BLOOMMD_TEST_DATABASE_URL (a throwaway database; it is migrated here), see search-read-boundary-db.integration.test.ts. Tag: @t683.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CloudKnowledgeStore } from "../../packages/wiki-cli/src/knowledge-store";
import { KnowledgeService } from "../../packages/wiki-cli/src/knowledge-service";
import { knowledgeServerOptions } from "../../packages/wiki-cli/src/knowledge-mcp";
import { testDatabaseUrl } from "./db-test-url";

const url = testDatabaseUrl();
const SYNC_SECRET = "agent-loop-sync-secret-with-enough-entropy";
const BASE = "https://app.bloommd.test";

type Handler = (request: Request, context: { params: Promise<never> }) => Promise<Response>;
type RouteModule = Record<"GET" | "POST" | "PUT" | "PATCH" | "DELETE", Handler>;

describe.skipIf(!url)("agent loop @t683 (Postgres, real sync server)", () => {
  let db: typeof import("../../apps/app/src/lib/db");
  let sql: import("../../apps/app/node_modules/postgres").Sql;
  let stopSync: () => Promise<void> = async () => undefined;
  const run = Date.now().toString(36);
  const stateDir = mkdtempSync(join(tmpdir(), "bloom-t683-state-"));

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
  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    process.env.BLOOMMD_SYNC_SECRET = SYNC_SECRET;
    process.env.BLOOMMD_AUTH_SECRET = "agent-loop-auth-secret-with-enough-entropy";
    db = await import("../../apps/app/src/lib/db");
    const postgres = (await import("../../apps/app/node_modules/postgres")).default;
    sql = postgres(url!, { max: 2 });
    await db.migrateMarketSchema();
    await sql`delete from bloom_rate_limits where action in ('agent-rights-manage')`;

    const { createRoomManager } = await import("../../packages/sync/src/rooms");
    const { createSyncServer } = await import("../../packages/sync/src/server");
    const { createDatabasePersistence } = await import("../../packages/sync/src/persistence");
    const baseDir = mkdtempSync(join(tmpdir(), "bloom-t683-sync-"));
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

    aliceId = (await db.upsertMarketUser({ provider: "password", email: `alice-t683-${run}@bloommd.test`, name: "Alice Owner" }))!.id;
    teamA = (await db.createTeamWorkspace({ userId: aliceId, name: `Team A t683 ${run}` })).id;
    ownerToken = (await db.createAccessToken({ userId: aliceId, name: `Alice ${run}`, scope: "write" })).token;
  });

  afterAll(async () => {
    await stopSync();
    await sql?.end();
  });

  /** The MCP `call` of one agent token; it stays the same for a whole case, like a running `agent mcp` process. */
  const server = (token: string, label: string, maxSteps?: number) => {
    const call = knowledgeServerOptions({ cloud: serviceOf(token, label) }, "test", undefined, { loopMaxSteps: maxSteps }).call;
    return async (tool: string, args: Record<string, unknown>) => {
      try {
        return { isError: false, text: JSON.stringify(await call(tool, { target: "cloud", ...args })) };
      } catch (error) {
        return { isError: true, text: (error as Error).message };
      }
    };
  };
  const REVOKED = "Schleife abgebrochen: Rechte widerrufen";

  test("K1/K2: revocation in the middle: step 2 is refused without hit or excerpt (not even from the open area); the abort stays; a new loop works within the current rights", async () => {
    const secret = `Quarkstrudel${run}`;
    const word = `Gemeinwort${run}`;
    await createMap("Privat T683 › Team – Gehaltsliste.md", `${word} ${secret}`);
    await createMap("Offen T683 – Karte.md", `${word} offen`);
    const bot = await agent("Schleife");
    expect((await setRights(bot.id, "read", {})).status).toBe(200);
    const call = server(bot.token, "Schleife");

    const step1 = await call("bloommd_search", { query: word, loop: "A" });
    expect(step1.isError).toBe(false);
    expect(step1.text).toContain(secret);

    expect((await setRights(bot.id, "read", { "Privat T683": "kein" })).status).toBe(200);
    const step2 = await call("bloommd_search", { query: word, loop: "A" });
    expect(step2).toEqual({ isError: true, text: REVOKED });
    expect(step2.text).not.toContain("T683");
    expect(await call("bloommd_get_map", { path: "Offen T683 – Karte.md", loop: "A" })).toEqual({ isError: true, text: REVOKED });

    // Rights back: loop A stays refused, a new loop B reads within the rights of now.
    expect((await setRights(bot.id, "read", {})).status).toBe(200);
    expect(await call("bloommd_search", { query: word, loop: "A" })).toEqual({ isError: true, text: REVOKED });
    const loopB = await call("bloommd_search", { query: word, loop: "B" });
    expect(loopB.isError).toBe(false);
    expect(loopB.text).toContain(secret);
    // Without `loop` the call is the one of every request.
    expect((await call("bloommd_search", { query: word })).text).toContain(secret);
  });

  test("K3: the token is revoked while the loop is open: the next step is refused (Z1); a loop that starts with it never starts", async () => {
    const word = `Tokenwort${run}`;
    await createMap("Offen T683 – Token.md", word);
    const bot = await agent("Widerrufen");
    expect((await setRights(bot.id, "read", {})).status).toBe(200);
    const call = server(bot.token, "Widerrufen");
    expect((await call("bloommd_search", { query: word, loop: "A" })).isError).toBe(false);

    expect(await db.revokeAccessToken(aliceId, bot.id)).toBe(true);
    expect(await call("bloommd_search", { query: word, loop: "A" })).toEqual({ isError: true, text: REVOKED });
    expect(await call("bloommd_search", { query: word, loop: "N" })).toEqual({ isError: true, text: REVOKED });
  });

  test("K3: the token expires while the loop is open: the next step is refused (Z1)", async () => {
    const word = `Ablaufwort${run}`;
    await createMap("Offen T683 – Ablauf.md", word);
    const bot = await agent("Ablaufend");
    expect((await setRights(bot.id, "read", {})).status).toBe(200);
    const call = server(bot.token, "Ablaufend");
    expect((await call("bloommd_search", { query: word, loop: "A" })).isError).toBe(false);

    await sql`update bloom_access_tokens set expires_at = now() - interval '1 minute' where id = ${bot.id}`;
    expect(await call("bloommd_search", { query: word, loop: "A" })).toEqual({ isError: true, text: REVOKED });
  });

  test("K4: five steps deliver, the sixth is refused without a hit; the limit is per loop", async () => {
    const word = `Limitwort${run}`;
    await createMap("Offen T683 – Limit.md", word);
    const bot = await agent("Limit");
    expect((await setRights(bot.id, "read", {})).status).toBe(200);
    const call = server(bot.token, "Limit");
    for (let i = 1; i <= 5; i++) {
      const step = await call("bloommd_search", { query: word, loop: "C" });
      expect(step.isError, `step ${i}`).toBe(false);
      expect(step.text).toContain("Offen T683");
    }
    const sixth = await call("bloommd_search", { query: word, loop: "C" });
    expect(sixth).toEqual({ isError: true, text: "Schleife abgebrochen: Höchstzahl erreicht" });
    expect(sixth.text).not.toContain("T683");
    expect((await call("bloommd_search", { query: word, loop: "D" })).isError).toBe(false);
  });
});
