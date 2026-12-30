/**
 * Moving a knowledge map to another workspace (#1311): export from workspace A, import into B, over the REST routes the
 * app uses. For a person the sign-off (`verified`) survives and stays valid while the text is the same. An agent token
 * keeps the entry as well, but the map waits for a release (`freigabe: zur-freigabe`) like every map an agent writes.
 * Runs only with BLOOMMD_TEST_DATABASE_URL (a throwaway database; it is migrated here).
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { effectiveKnowledgeRelease } from "../../packages/core/src/knowledge-release";
import { hashWikiBody, parseWikiPage } from "../../packages/core/src/wiki";
import { testDatabaseUrl } from "./db-test-url";

const url = testDatabaseUrl();
const BASE = "https://app.bloommd.test";
const SYNC_SECRET = "owner-import-sync-secret-with-enough-entropy";
type Handler = (request: Request, context: { params: Promise<never> }) => Promise<Response>;

const BODY = "# Preise\n\n## Stand\n\nDer Preis ist 10.\n";
const head = (title: string, extra: string[] = []) => ["---", `title: ${title}`, "type: concept", ...extra, "---", ""].join("\n");
const signOff = ["verified:", "  - by: Ada", '    at: "2026-12-01"', `    content_hash: "${hashWikiBody(parseWikiPage("a.md", `${head("Preise")}${BODY}`).content)}"`];

describe.skipIf(!url)("owner import keeps the sign-off (Postgres, #1311)", () => {
  let db: typeof import("../../apps/app/src/lib/db");
  let maps: Record<"POST", Handler>;
  let map: Record<"GET", Handler>;
  let ownerId: string;
  let ownerToken: string;
  let workspaceA: string;
  let workspaceB: string;
  const run = Date.now().toString(36);
  let stopSync: () => Promise<void> = async () => {};

  const call = (handler: Handler, method: string, path: string, workspace: string, token: string, body?: unknown, filename?: string) =>
    handler(new Request(`${BASE}${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, "X-BloomMD-Workspace-ID": workspace, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    }), { params: Promise.resolve(filename ? { filename } : {}) as Promise<never> });
  const create = async (workspace: string, filename: string, markdown: string, token = ownerToken) => {
    const response = await call(maps.POST, "POST", "/api/mindmaps", workspace, token, { filename, markdown });
    expect([filename, response.status]).toEqual([filename, 201]);
  };
  const exported = async (workspace: string, filename: string) => {
    const response = await call(map.GET, "GET", `/api/mindmaps/${encodeURIComponent(filename)}?format=markdown`, workspace, ownerToken, undefined, filename);
    expect(response.status).toBe(200);
    return response.text();
  };

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    process.env.BLOOMMD_AUTH_SECRET = "owner-import-auth-secret-with-enough-entropy";
    process.env.BLOOMMD_SYNC_SECRET = SYNC_SECRET;
    db = await import("../../apps/app/src/lib/db");
    await db.migrateMarketSchema();
    // A real sync server on the same database: the map writes of the routes go through it.
    const { createRoomManager } = await import("../../packages/sync/src/rooms");
    const { createSyncServer } = await import("../../packages/sync/src/server");
    const { createDatabasePersistence } = await import("../../packages/sync/src/persistence");
    const baseDir = mkdtempSync(join(tmpdir(), "bloom-owner-import-"));
    const config = { baseDir, port: 0, persistDebounceMs: 20, destroyDelayMs: 20, syncSecret: SYNC_SECRET, databaseUrl: url };
    const { app, websocket } = createSyncServer(createRoomManager(config, createDatabasePersistence(url!)), config);
    const server = Bun.serve({ port: 0, fetch: app.fetch, websocket });
    process.env.BLOOMMD_SYNC_INTERNAL_URL = `http://127.0.0.1:${server.port}`;
    process.env.NEXT_PUBLIC_SYNC_URL = `http://127.0.0.1:${server.port}`;
    stopSync = async () => {
      await server.stop(true);
      rmSync(baseDir, { recursive: true, force: true });
    };
    maps = (await import("../../apps/app/src/app/api/mindmaps/route")) as unknown as typeof maps;
    map = (await import("../../apps/app/src/app/api/mindmaps/[filename]/route")) as unknown as typeof map;
    ownerId = (await db.upsertMarketUser({ provider: "password", email: `owner-import-${run}@bloommd.test`, name: "Ada" }))!.id;
    workspaceA = (await db.createTeamWorkspace({ userId: ownerId, name: `A ${run}` })).id;
    workspaceB = (await db.createTeamWorkspace({ userId: ownerId, name: `B ${run}` })).id;
    ownerToken = (await db.createAccessToken({ userId: ownerId, name: `Ada ${run}`, scope: "write" })).token;
  });

  afterAll(() => stopSync());

  test("unchanged text stays verified, changed text shows as outdated, a map without a sign-off stays without", async () => {
    await create(workspaceA, "Preise.md", `${head("Preise", signOff)}${BODY}`);
    await create(workspaceA, "Offen.md", `${head("Offen")}${BODY}`);
    const source = await exported(workspaceA, "Preise.md");
    expect(parseWikiPage("Preise.md", source).trustTier).toBe("verified");

    await create(workspaceB, "Preise.md", source);
    await create(workspaceB, "Geaendert.md", source.replace("ist 10.", "ist 12."));
    await create(workspaceB, "Offen.md", await exported(workspaceA, "Offen.md"));

    const moved = parseWikiPage("Preise.md", await exported(workspaceB, "Preise.md"));
    expect(moved.trustTier).toBe("verified");
    expect(moved.verified).toEqual(parseWikiPage("Preise.md", source).verified);
    expect(parseWikiPage("Geaendert.md", await exported(workspaceB, "Geaendert.md")).trustTier).toBe("outdated");
    expect(parseWikiPage("Offen.md", await exported(workspaceB, "Offen.md"))).toMatchObject({ trustTier: "unattributed", verified: [] });
  });

  test("an agent token does not release the map it brings along: it waits for a person", async () => {
    const agent = await db.createAccessToken({ userId: ownerId, name: `Bote ${run}`, scope: "write", agentName: "bote" });
    const rights = (await import("../../apps/app/src/app/api/workspaces/[workspaceId]/agent-rights/route")) as unknown as Record<"PUT", Handler>;
    const granted = await rights.PUT(new Request(`${BASE}/api/workspaces/${workspaceB}/agent-rights`, {
      method: "PUT", headers: { Authorization: `Bearer ${ownerToken}`, "Content-Type": "application/json" }, body: JSON.stringify({ tokenId: agent.id, access: "write", areas: {} }),
    }), { params: Promise.resolve({ workspaceId: workspaceB }) as Promise<never> });
    expect(granted.status).toBe(200);
    const learning = `${head("Regel", ["status: bestätigt", "owner: team", "review_by: 2099-01-01", "source: Test", ...signOff])}${BODY}`;
    await create(workspaceB, "Learnings › team – Regel.md", learning, agent.token);
    const stored = await exported(workspaceB, "Learnings › team – Regel.md");
    expect(parseWikiPage("Regel.md", stored).verified).toHaveLength(1);
    expect(effectiveKnowledgeRelease(stored)).toBe("zur-freigabe");
    // Without the agent the same text counts as released: the wait comes from the way in, not from the map.
    expect(effectiveKnowledgeRelease(learning)).toBe("freigegeben");
  });
});
