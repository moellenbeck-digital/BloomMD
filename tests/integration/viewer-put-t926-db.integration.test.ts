/**
 * @t926 A viewer who overwrites an existing cloud map with PUT is answered with 403 "read-only" and opens no
 * room: before, the sync server opened a room, the save failed (persistence lets only owner/editor write) and the
 * room stayed degraded, so every later delete was refused with SYNC_ROOM_DEGRADED until the pod restarted.
 * Real Postgres, a real sync server in this process and the real routes (PUT, DELETE). Runs only with
 * BLOOMMD_TEST_DATABASE_URL (a throwaway database; it is migrated here).
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { testDatabaseUrl } from "./db-test-url";

const url = testDatabaseUrl();
const SYNC_SECRET = "viewer-put-t926-sync-secret-with-enough-entropy-1234";
const BASE = "https://app.bloommd.test";

type Handler = (request: Request, context: { params: Promise<never> }) => Promise<Response>;
type RouteModule = Record<"PUT" | "DELETE", Handler>;

describe.skipIf(!url)("@t926 viewer PUT on an existing map (Postgres, real sync server)", () => {
  let db: typeof import("../../apps/app/src/lib/db");
  let stopSync: () => void = () => undefined;
  let syncUrl = "";
  let route: RouteModule;
  const run = Date.now().toString(36);

  let aliceId: string;
  let teamId: string;
  let ownerToken: string;
  let editorToken: string;
  let viewerToken: string;
  let counter = 0;

  const call = async (method: "PUT" | "DELETE", filename: string, token: string, body?: unknown) => {
    const headers: Record<string, string> = { Authorization: `Bearer ${token}`, "X-BloomMD-Workspace-ID": teamId };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const response = await route[method](
      new Request(`${BASE}/api/mindmaps/${encodeURIComponent(filename)}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }),
      { params: Promise.resolve({ filename }) as Promise<never> },
    );
    const text = await response.text();
    let json: Record<string, unknown> | null = null;
    try {
      json = JSON.parse(text) as Record<string, unknown>;
    } catch {
      json = null;
    }
    return { status: response.status, body: json, text };
  };
  const createMap = async () => {
    const filename = `Viewer-PUT ${run} ${++counter}.md`;
    await db.writeCloudDocument({ userId: aliceId, workspaceId: teamId, filename, markdown: "# Original\n\nUnverändert.\n", frontmatter: {} });
    const record = await db.readCloudDocument(aliceId, filename, teamId);
    return { filename, documentId: record!.id };
  };
  const markdownOf = async (filename: string) => (await db.readCloudDocument(aliceId, filename, teamId))?.markdown ?? null;
  const roomStatus = async (documentId: string) => {
    const response = await fetch(`${syncUrl}/internal/rooms/${encodeURIComponent(documentId)}`, { headers: { Authorization: `Bearer ${SYNC_SECRET}` } });
    return (await response.json()) as { active: boolean; degraded: boolean };
  };
  const member = async (name: string, role: "editor" | "viewer") => {
    const userId = (await db.upsertMarketUser({ provider: "password", email: `viewer-put-${name}-${run}@bloommd.test`, name }))!.id;
    const invitation = await db.inviteWorkspaceMember({ userId: aliceId, workspaceId: teamId, email: `viewer-put-${name}-${run}@bloommd.test`, role });
    await db.acceptWorkspaceInvitation({ userId, token: invitation.token });
    return (await db.createAccessToken({ userId, name: `${name} ${run}`, scope: "write" })).token;
  };

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    process.env.BLOOMMD_SYNC_SECRET = SYNC_SECRET;
    process.env.BLOOMMD_AUTH_SECRET = "viewer-put-t926-auth-secret-with-enough-entropy-123";
    db = await import("../../apps/app/src/lib/db");
    await db.migrateMarketSchema();

    const { createRoomManager } = await import("../../packages/sync/src/rooms");
    const { createSyncServer } = await import("../../packages/sync/src/server");
    const { createDatabasePersistence } = await import("../../packages/sync/src/persistence");
    const baseDir = mkdtempSync(join(tmpdir(), "bloom-viewer-put-"));
    const config = { baseDir, port: 0, persistDebounceMs: 20, destroyDelayMs: 20, syncSecret: SYNC_SECRET, databaseUrl: url };
    const roomManager = createRoomManager(config, createDatabasePersistence(url!));
    const { app, websocket } = createSyncServer(roomManager, config);
    const server = Bun.serve({ port: 0, fetch: app.fetch, websocket });
    syncUrl = `http://127.0.0.1:${server.port}`;
    process.env.BLOOMMD_SYNC_INTERNAL_URL = syncUrl;
    process.env.NEXT_PUBLIC_SYNC_URL = syncUrl;
    stopSync = () => {
      void server.stop(true);
      rmSync(baseDir, { recursive: true, force: true });
    };

    route = (await import("../../apps/app/src/app/api/mindmaps/[filename]/route")) as unknown as RouteModule;
    aliceId = (await db.upsertMarketUser({ provider: "password", email: `viewer-put-alice-${run}@bloommd.test`, name: "Alice Owner" }))!.id;
    teamId = (await db.createTeamWorkspace({ userId: aliceId, name: `Viewer PUT Team ${run}` })).id;
    ownerToken = (await db.createAccessToken({ userId: aliceId, name: `Alice ${run}`, scope: "write" })).token;
    editorToken = await member("editor", "editor");
    viewerToken = await member("viewer", "viewer");
  });

  afterAll(() => {
    stopSync();
  });

  test("a viewer PUT is a 403 read-only: the map is unchanged and no room (degraded or not) exists", async () => {
    const { filename, documentId } = await createMap();

    const refused = await call("PUT", filename, viewerToken, { markdown: "# Viewer\n\nÜberschrieben.\n", overwrite: true });
    expect(refused.status, refused.text).toBe(403);
    expect(refused.body).toMatchObject({ code: "READ_ONLY", error: expect.stringContaining("read-only") });
    expect(await markdownOf(filename)).toContain("Unverändert.");

    expect(await roomStatus(documentId)).toMatchObject({ active: false, degraded: false });
  });

  test("afterwards an editor saves (200) and the owner deletes the same map, without SYNC_ROOM_DEGRADED", async () => {
    const { filename, documentId } = await createMap();
    expect((await call("PUT", filename, viewerToken, { markdown: "# Viewer\n", overwrite: true })).status).toBe(403);

    const saved = await call("PUT", filename, editorToken, { markdown: "# Original\n\nVom Editor.\n", overwrite: true });
    expect(saved.status, saved.text).toBe(200);
    expect(await markdownOf(filename)).toContain("Vom Editor.");
    expect((await roomStatus(documentId)).degraded).toBe(false);

    const deleted = await call("DELETE", filename, ownerToken);
    expect(deleted.status, deleted.text).toBe(200);
    expect(deleted.body?.code).not.toBe("SYNC_ROOM_DEGRADED");
    expect(await markdownOf(filename)).toBeNull();
  });

  test("the owner's PUT works unchanged", async () => {
    const { filename } = await createMap();
    const saved = await call("PUT", filename, ownerToken, { markdown: "# Original\n\nVom Owner.\n", overwrite: true });
    expect(saved.status, saved.text).toBe(200);
    expect(await markdownOf(filename)).toContain("Vom Owner.");
  });

  test("the sync server itself refuses a viewer snapshot with 403 READ_ONLY and opens no room (also for callers other than the route)", async () => {
    const { filename, documentId } = await createMap();
    const viewerUserId = (await db.upsertMarketUser({ provider: "password", email: `viewer-put-viewer-${run}@bloommd.test`, name: "viewer" }))!.id;
    const response = await fetch(`${syncUrl}/internal/documents/${encodeURIComponent(documentId)}/snapshot`, {
      method: "PUT",
      headers: { Authorization: `Bearer ${SYNC_SECRET}`, "Content-Type": "application/json" },
      body: JSON.stringify({ filename, markdown: "# Direkt\n", workspaceId: teamId, userId: viewerUserId }),
    });
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ code: "READ_ONLY" });
    expect(await roomStatus(documentId)).toMatchObject({ active: false, degraded: false });
    expect(await markdownOf(filename)).toContain("Unverändert.");
  });
});
