import { afterEach, describe, expect, test } from "bun:test";
import * as Y from "yjs";
import { Awareness } from "y-protocols/awareness";
import type { ServerWebSocket } from "bun";
import { signSyncTicket } from "@bloommd/core";
import { createAccessRecheck } from "./access-recheck";
import { createSyncServer, type SyncWebSocketState } from "./server";
import { SyncPersistenceAuthorizationError } from "./persistence";
import { broadcastUpdate } from "./sync-handler";
import type { RoomDescriptor, SyncRoom, WebSocketData } from "./types";

const SECRET = "access-recheck-secret-with-enough-entropy-123456";
const RECHECK_MS = 25;

const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

/** A sync server whose answer to "may this person still be here?" the test changes at will. */
async function setup(answer: (descriptor: RoomDescriptor) => Promise<"read" | "write">) {
  const yDoc = new Y.Doc();
  const awareness = new Awareness(yDoc);
  awareness.setLocalState(null);
  const room = {
    key: "document-1",
    filename: "shared.md",
    yDoc,
    clients: new Set<ServerWebSocket<WebSocketData>>(),
    awareness,
    awarenessClients: new Map<ServerWebSocket<WebSocketData>, Set<number>>(),
    lineageId: "test-lineage",
    persistTimer: null,
    persistenceTimeoutTimer: null,
    destroyTimer: null,
    isPersisting: false,
    revision: 0,
    persistedRevision: 0,
    persistenceOperation: null,
    lastPersistError: null,
  } satisfies SyncRoom;
  const checks: string[] = [];
  const roomManager = {
    authorize: (descriptor: RoomDescriptor) => {
      checks.push(descriptor.userId!);
      return answer(descriptor);
    },
    getOrCreateRoom: async () => room,
    addClient: (target: SyncRoom, ws: ServerWebSocket<WebSocketData>) => { target.clients.add(ws); },
    removeClient: (target: SyncRoom, ws: ServerWebSocket<WebSocketData>) => { target.clients.delete(ws); },
    getRooms: () => new Map([[room.key, room]]),
    beginDrain: () => undefined,
    shutdown: async () => ({ flushedRooms: 0, failedRoomKeys: [], timedOutRoomKeys: [] }),
  };
  const { app, websocket, drain } = createSyncServer(roomManager as never, { syncSecret: SECRET, accessRecheckMs: RECHECK_MS });
  const server = Bun.serve({ port: 0, fetch: app.fetch, websocket });
  const clients: WebSocket[] = [];
  cleanups.push(() => {
    for (const client of clients) client.close();
    void server.stop(true);
    awareness.destroy();
    yDoc.destroy();
  });

  /** A client that connects and then never sends anything. */
  const connect = async (userId: string) => {
    const ticket = signSyncTicket({ userId, workspaceId: "workspace-1", documentId: "document-1", filename: "shared.md", permission: "write", exp: Math.floor(Date.now() / 1000) + 60 }, SECRET);
    const client = new WebSocket(`ws://127.0.0.1:${server.port}/ws/document-1?ticket=${encodeURIComponent(ticket)}`);
    client.binaryType = "arraybuffer";
    clients.push(client);
    const received: number[] = [];
    let closeCode: number | null = null;
    client.addEventListener("message", (event) => { received.push((event.data as ArrayBuffer).byteLength); });
    client.addEventListener("close", (event) => { closeCode = event.code; });
    const before = room.clients.size;
    expect(await waitFor(() => room.clients.size === before + 1 && received.length > 0)).toBe(true);
    return { received, closeCode: () => closeCode };
  };

  return { room, connect, checks, drain };
}

async function waitFor(predicate: () => boolean, timeoutMs = 1500) {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) return false;
    await Bun.sleep(5);
  }
  return true;
}

/** Another writer's change, as the room sends it to everybody in it. */
const change = (room: SyncRoom) => {
  const other = new Y.Doc();
  other.getText("note").insert(0, "x".repeat(200));
  broadcastUpdate(Y.encodeStateAsUpdate(other), room, null);
};

describe("open connections follow the access without a client message", () => {
  test("a silent client whose access is withdrawn is closed with 4003 and gets no later change", async () => {
    const withdrawn = new Set<string>();
    const { room, connect } = await setup(async ({ userId }) => {
      if (withdrawn.has(userId!)) throw new SyncPersistenceAuthorizationError();
      return "write";
    });
    const staying = await connect("alice");
    const leaving = await connect("bert");

    withdrawn.add("bert");
    expect(await waitFor(() => leaving.closeCode() !== null)).toBe(true);
    expect(leaving.closeCode()).toBe(4003);
    expect(room.clients.size).toBe(1);

    const seen = { leaving: leaving.received.length, staying: staying.received.length };
    change(room);
    expect(await waitFor(() => staying.received.length > seen.staying)).toBe(true);
    expect(leaving.received.length).toBe(seen.leaving);
    expect(staying.closeCode()).toBeNull();
  });

  test("a downgrade to read keeps the connection open", async () => {
    let permission: "read" | "write" = "write";
    const { connect, checks } = await setup(async () => permission);
    const client = await connect("bert");
    permission = "read";
    const before = checks.length;
    expect(await waitFor(() => checks.length >= before + 3)).toBe(true);
    expect(client.closeCode()).toBeNull();
  });

  test("several connections of one person cost one check per round", async () => {
    const { connect, checks } = await setup(async () => "write");
    await connect("bert");
    await connect("bert");
    await connect("bert");
    checks.length = 0;
    await Bun.sleep(RECHECK_MS * 8);
    // 8 intervals: at most about one check each, never one per connection (would be 24).
    expect(checks.length).toBeGreaterThan(0);
    expect(checks.length).toBeLessThanOrEqual(10);
  });

  test("one failed check does not throw anybody out, lasting failures end the connection as retryable", async () => {
    let failures = 0;
    let broken = 0;
    const { connect } = await setup(async () => {
      if (broken > 0) {
        broken -= 1;
        failures += 1;
        throw new Error("connection terminated");
      }
      return "write";
    });
    const client = await connect("bert");

    broken = 1;
    expect(await waitFor(() => failures === 1)).toBe(true);
    await Bun.sleep(RECHECK_MS * 3);
    expect(client.closeCode()).toBeNull();

    broken = Number.POSITIVE_INFINITY;
    expect(await waitFor(() => client.closeCode() !== null, 6000)).toBe(true);
    // Not 4003: that would tell the client its access is gone and end it for good.
    expect(client.closeCode()).toBe(1013);
  }, 10_000);

  test("a check that never answers does not stop the checks of others", async () => {
    let hang = false;
    const withdrawn = new Set<string>();
    const { connect } = await setup(async ({ userId }) => {
      if (hang && userId === "slow") return new Promise<never>(() => undefined);
      if (withdrawn.has(userId!)) throw new SyncPersistenceAuthorizationError();
      return "write";
    });
    await connect("slow");
    const bert = await connect("bert");
    hang = true;
    await Bun.sleep(RECHECK_MS * 2);
    withdrawn.add("bert");
    expect(await waitFor(() => bert.closeCode() === 4003)).toBe(true);
  });

  test("no checks run once the server drains", async () => {
    const { connect, checks, drain } = await setup(async () => "write");
    await connect("bert");
    expect(await waitFor(() => checks.length >= 2)).toBe(true);
    await drain();
    const after = checks.length;
    await Bun.sleep(RECHECK_MS * 4);
    expect(checks.length).toBe(after);
  });
});

describe("the recheck on its own", () => {
  const MAX_STALE_MS = 150;

  function standalone(answer: (userId: string) => Promise<"read" | "write">) {
    const clients = new Map<ServerWebSocket<WebSocketData>, SyncWebSocketState>();
    const closed: Array<[string, number]> = [];
    const checks: string[] = [];
    const add = (userId: string, ticket: "read" | "write" = "write") => {
      const client = { userId } as unknown as ServerWebSocket<WebSocketData>;
      const state = { descriptor: { key: "document-1", filename: "shared.md", documentId: "document-1", workspaceId: "workspace-1", userId, permission: ticket }, permission: ticket } as SyncWebSocketState;
      clients.set(client, state);
      return state;
    };
    const recheck = createAccessRecheck({
      intervalMs: RECHECK_MS,
      maxStaleMs: MAX_STALE_MS,
      clients,
      authorize: ({ userId }) => {
        checks.push(userId!);
        return answer(userId!);
      },
      close: (client, code) => {
        closed.push([(client as unknown as { userId: string }).userId, code]);
        clients.delete(client);
      },
      telemetry: { event: () => undefined } as never,
    });
    cleanups.push(() => recheck.stop());
    return { clients, closed, checks, add, recheck };
  }

  test("a downgrade lowers the permission of the open connection, a read ticket is never raised", async () => {
    let permission: "read" | "write" = "write";
    const { add, recheck } = standalone(async () => permission);
    const writer = add("bert");
    const reader = add("alice", "read");
    recheck.start();
    await Bun.sleep(RECHECK_MS * 3);
    expect([writer.permission, reader.permission]).toEqual(["write", "read"]);
    permission = "read";
    expect(await waitFor(() => writer.permission === "read")).toBe(true);
  });

  test("a database that does not answer closes every connection and piles up no queries", async () => {
    const { closed, checks, add, recheck } = standalone(() => new Promise<never>(() => undefined));
    for (const userId of ["a", "b", "c", "d"]) add(userId);
    recheck.start();
    expect(await waitFor(() => closed.length === 4)).toBe(true);
    expect(closed.map(([, code]) => code)).toEqual([1013, 1013, 1013, 1013]);
    // Two places, both still held by a query that never came back.
    expect(checks.length).toBe(2);
  });

  test("the timer ends with the last connection and starts again with the next one", async () => {
    const { clients, checks, add, recheck } = standalone(async () => "write");
    add("bert");
    recheck.start();
    expect(await waitFor(() => checks.length >= 1)).toBe(true);
    clients.clear();
    await Bun.sleep(RECHECK_MS * 3);
    checks.length = 0;
    add("alice");
    await Bun.sleep(RECHECK_MS * 3);
    expect(checks).toEqual([]);
    recheck.start();
    expect(await waitFor(() => checks.includes("alice"))).toBe(true);
  });
});
