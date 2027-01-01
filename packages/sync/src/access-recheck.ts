import type { ServerWebSocket } from "bun";
import type { SyncTelemetry } from "./observability";
import { SyncPersistenceAuthorizationError } from "./persistence";
import type { SyncWebSocketState } from "./server";
import type { RoomDescriptor, WebSocketData } from "./types";

/**
 * How often open cloud connections are checked against the database. A client that only listens
 * sends nothing the server could check, so this bounds how long it still receives changes after
 * its access was withdrawn.
 */
export const DEFAULT_ACCESS_RECHECK_MS = 5_000;
/**
 * Checks running at once. One check can use two connections of the database pool (5) at the same time,
 * so saving a map never waits behind the checks. A check keeps its place until the database answers.
 */
const CONCURRENT_CHECKS = 2;
/**
 * A connection whose access could not be confirmed for this many intervals is closed, whatever the reason
 * (errors, a database that does not answer, a backlog). The floor keeps very short intervals from closing
 * connections over one slow query.
 */
const STALE_AFTER_INTERVALS = 3;
const MIN_STALE_MS = 3_000;

type Client = ServerWebSocket<WebSocketData>;

export interface AccessRecheckOptions {
  intervalMs: number;
  /** How long a connection may go without a successful check; default: three intervals, at least 3 s. */
  maxStaleMs?: number;
  /** The open connections; read again after every check. */
  clients: ReadonlyMap<Client, SyncWebSocketState>;
  authorize(descriptor: RoomDescriptor): Promise<"read" | "write">;
  /** Takes the connection out of its room at once, then closes it. */
  close(client: Client, code: number, reason: string): void;
  telemetry: SyncTelemetry;
}

/** Who a check is about; null for folder rooms, which have no database identity. */
function identityOf({ documentId, workspaceId, userId, tokenId }: RoomDescriptor): string | null {
  if (!documentId || !workspaceId || !userId) return null;
  return JSON.stringify([documentId, workspaceId, userId, tokenId ?? null]);
}

export function createAccessRecheck(options: AccessRecheckOptions) {
  const maxStaleMs = options.maxStaleMs ?? Math.max(options.intervalMs * STALE_AFTER_INTERVALS, MIN_STALE_MS);
  let timer: ReturnType<typeof setInterval> | null = null;
  /** Identities waiting for or running a check, so a slow database does not pile them up. */
  const pending = new Set<string>();
  const queue: string[] = [];
  let running = 0;

  function clientsOf(identity: string): Array<[Client, SyncWebSocketState]> {
    return [...options.clients].filter(([, state]) => identityOf(state.descriptor) === identity);
  }

  async function check(identity: string): Promise<void> {
    const descriptor = clientsOf(identity)[0]?.[1].descriptor;
    if (!descriptor) return;
    let current: "read" | "write";
    try {
      current = await options.authorize(descriptor);
    } catch (error) {
      options.telemetry.event({ operation: "websocket.access-check", outcome: "error", error });
      // Any other error says nothing about the access: the age of the last success decides (`tick`).
      if (error instanceof SyncPersistenceAuthorizationError) {
        for (const [client] of clientsOf(identity)) options.close(client, 4003, "Access revoked");
      }
      return;
    }
    for (const [, state] of clientsOf(identity)) {
      state.accessConfirmedAt = Date.now();
      state.permission = state.descriptor.permission === "read" || current === "read" ? "read" : "write";
    }
  }

  function work(): void {
    while (running < CONCURRENT_CHECKS && queue.length > 0) {
      const identity = queue.shift()!;
      running += 1;
      void check(identity)
        .catch((error: unknown) => options.telemetry.event({ operation: "websocket.access-check", outcome: "error", error }))
        .finally(() => {
          running -= 1;
          pending.delete(identity);
          work();
        });
    }
  }

  function stop(): void {
    if (timer) clearInterval(timer);
    timer = null;
    for (const identity of queue.splice(0)) pending.delete(identity);
  }

  function tick(): void {
    if (options.clients.size === 0) return stop();
    const now = Date.now();
    for (const [client, state] of [...options.clients]) {
      const identity = identityOf(state.descriptor);
      if (!identity) continue;
      // First seen: it was authorized when it connected, at most one interval ago.
      state.accessConfirmedAt ??= now;
      if (now - state.accessConfirmedAt > maxStaleMs) {
        // 1013, not 4003: the client keeps its unsent edits and connects again.
        options.close(client, 1013, "Access check failed");
        continue;
      }
      if (pending.has(identity)) continue;
      pending.add(identity);
      queue.push(identity);
    }
    work();
  }

  return {
    /** Called when a connection joins; the timer ends by itself once nobody is connected. */
    start(): void {
      timer ??= setInterval(tick, options.intervalMs);
    },
    stop,
  };
}
