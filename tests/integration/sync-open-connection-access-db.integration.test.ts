/**
 * Withdrawn access takes effect on a live connection that is already open and sends nothing (#636):
 * the sync server checks open connections by itself. Two invented people, real Postgres, a real sync
 * server in this process, plain WebSockets (no resync that could trigger the per-message check).
 * Runs only with BLOOMMD_TEST_DATABASE_URL (a throwaway database; it is migrated here).
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { signSyncTicket } from "../../packages/core/src/index";
import { testDatabaseUrl } from "./db-test-url";

const url = testDatabaseUrl();
const SYNC_SECRET = "open-connection-sync-secret-with-enough-entropy";
const RECHECK_MS = 100;

describe.skipIf(!url)("open sync connections follow withdrawn access (Postgres, real sync server)", () => {
  let db: typeof import("../../apps/app/src/lib/db");
  let sql: import("../../apps/app/node_modules/postgres").Sql;
  let rooms: import("../../packages/sync/src/rooms").RoomManager;
  let base = "";
  let stop: () => void = () => undefined;
  const sockets: WebSocket[] = [];
  const run = Date.now().toString(36);
  let ownerId = "";
  let memberId = "";
  let counter = 0;

  const waitFor = async (predicate: () => boolean | Promise<boolean>, timeoutMs = 3000) => {
    const deadline = Date.now() + timeoutMs;
    while (!(await predicate())) {
      if (Date.now() > deadline) return false;
      await Bun.sleep(10);
    }
    return true;
  };

  /** A team of two with one map. */
  const team = async () => {
    const workspaceId = (await db.createTeamWorkspace({ userId: ownerId, name: `Offen ${++counter} ${run}` })).id;
    await sql`insert into bloom_workspace_members (workspace_id, user_id, role) values (${workspaceId}, ${memberId}, 'editor')`;
    const filename = `Offen › Team – Karte ${counter} ${run}.md`;
    await db.writeCloudDocument({ userId: ownerId, workspaceId, filename, markdown: "# Karte\n\nStart.\n", frontmatter: {} });
    const documentId = (await db.readCloudDocument(ownerId, filename, workspaceId))!.id!;
    return { workspaceId, filename, documentId };
  };

  /** A browser tab that listens and never sends. */
  const listen = async (map: { workspaceId: string; filename: string; documentId: string }, userId: string, tokenId?: string) => {
    const ticket = signSyncTicket({ userId, workspaceId: map.workspaceId, documentId: map.documentId, filename: map.filename, permission: "write", ...(tokenId ? { tokenId } : {}), exp: Math.floor(Date.now() / 1000) + 300 }, SYNC_SECRET);
    const socket = new WebSocket(`${base}/ws/${map.documentId}?ticket=${encodeURIComponent(ticket)}`);
    socket.binaryType = "arraybuffer";
    sockets.push(socket);
    const state = { frames: 0, closeCode: null as number | null };
    socket.addEventListener("message", () => { state.frames += 1; });
    socket.addEventListener("close", (event) => { state.closeCode = event.code; });
    expect(await waitFor(() => state.frames > 0)).toBe(true);
    return state;
  };

  /** A change arrives in the room, as another writer's would. */
  const writeInRoom = (documentId: string, text: string) => {
    const room = rooms.getRooms().get(documentId)!;
    room.yDoc.getMap("test").set(text, text.repeat(10));
  };

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    process.env.BLOOMMD_SYNC_SECRET = SYNC_SECRET;
    db = await import("../../apps/app/src/lib/db");
    const postgres = (await import("../../apps/app/node_modules/postgres")).default;
    sql = postgres(url!, { max: 2 });
    await db.migrateMarketSchema();

    const { createRoomManager } = await import("../../packages/sync/src/rooms");
    const { createSyncServer } = await import("../../packages/sync/src/server");
    const { createDatabasePersistence } = await import("../../packages/sync/src/persistence");
    const baseDir = mkdtempSync(join(tmpdir(), "bloom-open-sync-"));
    const config = { baseDir, port: 0, persistDebounceMs: 60_000, destroyDelayMs: 20, syncSecret: SYNC_SECRET, databaseUrl: url, accessRecheckMs: RECHECK_MS };
    rooms = createRoomManager(config, createDatabasePersistence(url!));
    const { app, websocket } = createSyncServer(rooms, config);
    const server = Bun.serve({ port: 0, fetch: app.fetch, websocket });
    base = `ws://127.0.0.1:${server.port}`;
    stop = () => {
      void server.stop(true);
      rmSync(baseDir, { recursive: true, force: true });
    };

    ownerId = (await db.upsertMarketUser({ provider: "password", email: `open-owner-${run}@bloommd.test`, name: "Olga Beispiel" }))!.id;
    memberId = (await db.upsertMarketUser({ provider: "password", email: `open-member-${run}@bloommd.test`, name: "Mika Beispiel" }))!.id;
  });

  afterAll(async () => {
    for (const socket of sockets) socket.close();
    stop();
    await sql?.end();
  });

  test("control: both members of an unchanged team stay connected and receive changes", async () => {
    const map = await team();
    const owner = await listen(map, ownerId);
    const member = await listen(map, memberId);
    await Bun.sleep(RECHECK_MS * 4);
    const before = { owner: owner.frames, member: member.frames };
    writeInRoom(map.documentId, "KONTROLLE");
    expect(await waitFor(() => owner.frames > before.owner && member.frames > before.member)).toBe(true);
    expect([owner.closeCode, member.closeCode]).toEqual([null, null]);
  });

  test("a removed member is disconnected without sending anything and receives no later change", async () => {
    const map = await team();
    const owner = await listen(map, ownerId);
    const member = await listen(map, memberId);

    await db.removeWorkspaceMember({ userId: ownerId, workspaceId: map.workspaceId, memberUserId: memberId });
    expect(await waitFor(() => member.closeCode !== null)).toBe(true);
    expect(member.closeCode).toBe(4003);

    const before = { owner: owner.frames, member: member.frames };
    writeInRoom(map.documentId, "NACH-ENTZUG");
    expect(await waitFor(() => owner.frames > before.owner)).toBe(true);
    await Bun.sleep(200);
    expect(member.frames).toBe(before.member);
    expect(owner.closeCode).toBeNull();
  });

  test("a deleted map disconnects everybody who still has it open", async () => {
    const map = await team();
    const member = await listen(map, memberId);
    await sql`update bloom_documents set deleted_at = now() where id = ${map.documentId}`;
    expect(await waitFor(() => member.closeCode !== null)).toBe(true);
    expect(member.closeCode).toBe(4003);
  });

  test("a revoked or expired token and an agent's right set to kein end the silent connection", async () => {
    const endings: Array<[string, boolean, (tokenId: string, workspaceId: string) => Promise<unknown>]> = [
      ["revoked", false, (tokenId) => db.revokeAccessToken(memberId, tokenId)],
      ["expired", false, (tokenId) => sql`update bloom_access_tokens set expires_at = now() - interval '1 minute' where id = ${tokenId}`],
      ["agent kein", true, (tokenId, workspaceId) => sql`update bloom_agent_token_rights set default_access = 'kein' where access_token_id = ${tokenId} and workspace_id = ${workspaceId}`],
    ];
    for (const [label, agent, end] of endings) {
      const map = await team();
      const created = await db.createAccessToken({ userId: memberId, name: `${label} ${run}`, scope: "write", ...(agent ? { agentName: "Beispiel-Agent" } : {}) });
      if (agent) await sql`insert into bloom_agent_token_rights (access_token_id, workspace_id, default_access) values (${created.id}, ${map.workspaceId}, 'write')`;
      const client = await listen(map, memberId, created.id);
      await Bun.sleep(RECHECK_MS * 3);
      expect({ label, closeCode: client.closeCode }).toEqual({ label, closeCode: null });
      await end(created.id, map.workspaceId);
      expect({ label, closed: await waitFor(() => client.closeCode !== null) }).toEqual({ label, closed: true });
      expect({ label, closeCode: client.closeCode }).toEqual({ label, closeCode: 4003 });
    }
  });
});
