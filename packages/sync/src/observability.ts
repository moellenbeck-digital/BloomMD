import { createHmac, randomUUID } from "node:crypto";

export type SyncMetricName =
  | "sync_active_rooms"
  | "sync_active_clients"
  | "sync_degraded_rooms"
  | "sync_room_operations_in_flight"
  | "sync_pending_persistence_rooms"
  | "sync_messages_total"
  | "sync_messages_dropped_total"
  | "sync_handshake_guarded_total"
  | "sync_handshake_repaired_total"
  | "sync_persistence_errors_total"
  | "sync_persistence_quota_rejections_total"
  | "sync_persistence_retries_total"
  | "sync_persistence_recoveries_total"
  | "sync_room_flush_errors_total";

export type SyncHistogramName =
  | "sync_broadcast_duration_ms"
  | "sync_message_duration_ms"
  | "sync_persistence_duration_ms"
  | "sync_room_flush_duration_ms";

export interface SyncTelemetryEvent {
  operation: string;
  outcome: "started" | "success" | "error" | "dropped" | "retry" | "recovered";
  durationMs?: number;
  retry?: number;
  roomKey?: string;
  correlationId?: string;
  error?: unknown;
}

export interface SyncTelemetrySnapshot {
  counters: Record<string, number>;
  gauges: Record<string, number>;
  histograms: Record<string, { count: number; sum: number }>;
}

export interface SyncTelemetry {
  correlationId(): string;
  event(event: SyncTelemetryEvent): void;
  increment(name: SyncMetricName, value?: number): void;
  setGauge(name: Extract<SyncMetricName, `sync_active_${string}` | "sync_degraded_rooms" | "sync_room_operations_in_flight" | "sync_pending_persistence_rooms">, value: number): void;
  observe(name: SyncHistogramName, durationMs: number): void;
  snapshot(): SyncTelemetrySnapshot;
  prometheus(): string;
}

export interface SyncTelemetryOptions {
  /** Test hook. Production logs one JSON object per technical event to stdout. */
  write?: (line: string) => void;
  /** Process-local HMAC key. It is never logged or returned by the metrics endpoint. */
  contextKey?: string;
  now?: () => number;
}

const metricHelp: Record<SyncMetricName, string> = {
  sync_active_rooms: "Currently loaded sync rooms.",
  sync_active_clients: "Currently connected sync clients.",
  sync_degraded_rooms: "Currently degraded rooms with an unconfirmed persistence error.",
  sync_room_operations_in_flight: "Currently running room persistence operations.",
  sync_pending_persistence_rooms: "Rooms with one debounced persistence revision waiting to run.",
  sync_messages_total: "Processed WebSocket sync messages.",
  sync_messages_dropped_total: "Dropped or rejected WebSocket sync messages.",
  sync_handshake_guarded_total: "Handshake answers from connections with neither an offline reconcile nor a lineage claim (legacy path).",
  sync_handshake_repaired_total: "Guarded handshake answers that changed a node and were reverted.",
  sync_persistence_errors_total: "Persistence operations that ended in an error.",
  sync_persistence_quota_rejections_total: "Saves refused because the account's storage quota is reached.",
  sync_persistence_retries_total: "Safe persistence retries attempted.",
  sync_persistence_recoveries_total: "Persistence operations recovered after a prior error.",
  sync_room_flush_errors_total: "Final room flushes that failed or timed out.",
};

const histogramHelp: Record<SyncHistogramName, string> = {
  sync_broadcast_duration_ms: "Duration of Yjs update broadcasts in milliseconds.",
  sync_message_duration_ms: "Duration of WebSocket message authorization and processing in milliseconds.",
  sync_persistence_duration_ms: "Duration of persistence attempts in milliseconds.",
  sync_room_flush_duration_ms: "Duration of room flushes during shutdown in milliseconds.",
};

const safeErrorClasses = new Set([
  "Error",
  "TypeError",
  "RangeError",
  "SyntaxError",
  "SyncRetryablePersistenceError",
  "SyncPersistenceCommitUnknownError",
  "SyncPersistenceTimeoutError",
  "SyncPersistenceAuthorizationError",
  "SyncPersistenceValidationError",
  "SyncPersistenceCorruptionError",
  "SyncDocumentVersionConflictError",
  "SyncRoomCapacityError",
  "SyncRoomBusyError",
  "SyncRoomShutdownTimeoutError",
  "SyncServerDrainingError",
  "SyncNodeConflictError",
]);

function safeErrorClass(error: unknown): string | undefined {
  if (!(error instanceof Error)) return error === undefined ? undefined : "UnknownError";
  return safeErrorClasses.has(error.name) ? error.name : "UnknownError";
}

const MAX_ERROR_MESSAGE_LENGTH = 160;

/**
 * The message of an error as it may appear in the log (#562): the first line only (parser and
 * database errors append a snippet of the offending text there), with every value that could carry
 * user data or a credential replaced by a placeholder, and cut to a short length. What stays is the
 * wording of the failure ("column <value> does not exist", "ENOENT: no such file or directory").
 */
export function sanitizeErrorMessage(error: unknown): string | undefined {
  if (!(error instanceof Error)) return undefined;
  const first = String(error.message ?? "").split(/\r?\n/, 1)[0] ?? "";
  const cleaned = first
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, "<url>")
    .replace(/[^\s@]+@[^\s@]+\.[^\s@]+/g, "<redacted>")
    .replace(/\b(bearer|basic)\s+\S+/gi, "$1 <redacted>")
    .replace(/\b([\w.-]*(?:token|secret|password|passwd|pwd|key|auth\w*|credential\w*))\s*[=:]\s*\S+/gi, "$1=<redacted>")
    .replace(/"[^"]*"|'[^']*'|`[^`]*`/g, "<value>")
    .replace(/\)=\([^)]*\)/g, ")=(<value>)")
    .replace(/(?:[A-Za-z]:)?[\\/][^\s:,;]+/g, "<path>")
    .replace(/[A-Za-z0-9_+=-]{24,}/g, "<redacted>")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return undefined;
  return cleaned.length > MAX_ERROR_MESSAGE_LENGTH ? `${cleaned.slice(0, MAX_ERROR_MESSAGE_LENGTH - 1)}…` : cleaned;
}

/** A short machine code of the error (`ENOENT`, an SQLSTATE like `23505`), only when it has that form. */
function safeErrorCode(error: unknown): string | undefined {
  const code = error instanceof Error ? (error as { code?: unknown }).code : undefined;
  return typeof code === "string" && /^[A-Z0-9_]{2,32}$/.test(code) ? code : undefined;
}

function finiteDuration(value: number): number {
  return Number.isFinite(value) && value >= 0 ? Math.round(value * 1000) / 1000 : 0;
}

/**
 * Server-only structured telemetry. It intentionally accepts no user, filename, Markdown, token
 * or request payload fields; an error contributes its class, a short code and a sanitized first
 * line of its message (`sanitizeErrorMessage`). A process-local HMAC makes a room traceable inside operations while
 * keeping the source room identifier out of logs and metrics.
 */
export function createSyncTelemetry(options: SyncTelemetryOptions = {}): SyncTelemetry {
  const write = options.write ?? ((line: string) => console.log(line));
  const contextKey = options.contextKey ?? randomUUID();
  const now = options.now ?? Date.now;
  const counters = new Map<string, number>();
  const gauges = new Map<string, number>();
  const histograms = new Map<string, { count: number; sum: number }>();

  function roomContext(roomKey: string | undefined): string | undefined {
    if (!roomKey) return undefined;
    return createHmac("sha256", contextKey).update(roomKey).digest("hex").slice(0, 16);
  }

  function event(input: SyncTelemetryEvent): void {
    const output = {
      timestamp: new Date(now()).toISOString(),
      component: "sync",
      operation: input.operation,
      outcome: input.outcome,
      ...(input.durationMs === undefined ? {} : { durationMs: finiteDuration(input.durationMs) }),
      ...(input.retry === undefined ? {} : { retry: input.retry }),
      ...(input.roomKey === undefined ? {} : { room: roomContext(input.roomKey) }),
      ...(input.correlationId === undefined ? {} : { correlationId: input.correlationId }),
      ...(safeErrorClass(input.error) === undefined ? {} : { errorClass: safeErrorClass(input.error) }),
      ...(safeErrorCode(input.error) === undefined ? {} : { errorCode: safeErrorCode(input.error) }),
      ...(sanitizeErrorMessage(input.error) === undefined ? {} : { errorMessage: sanitizeErrorMessage(input.error) }),
    };
    write(JSON.stringify(output));
  }

  function increment(name: SyncMetricName, value = 1): void {
    counters.set(name, (counters.get(name) ?? 0) + value);
  }

  function setGauge(name: Extract<SyncMetricName, `sync_active_${string}` | "sync_degraded_rooms" | "sync_room_operations_in_flight" | "sync_pending_persistence_rooms">, value: number): void {
    gauges.set(name, Math.max(0, Math.round(value)));
  }

  function observe(name: SyncHistogramName, durationMs: number): void {
    const current = histograms.get(name) ?? { count: 0, sum: 0 };
    current.count += 1;
    current.sum += finiteDuration(durationMs);
    histograms.set(name, current);
  }

  function snapshot(): SyncTelemetrySnapshot {
    return {
      counters: Object.fromEntries(counters),
      gauges: Object.fromEntries(gauges),
      histograms: Object.fromEntries(histograms),
    };
  }

  function prometheus(): string {
    const lines: string[] = [];
    for (const name of Object.keys(metricHelp) as SyncMetricName[]) {
      lines.push(`# HELP ${name} ${metricHelp[name]}`, `# TYPE ${name} ${name.startsWith("sync_active_") || name === "sync_degraded_rooms" || name === "sync_room_operations_in_flight" || name === "sync_pending_persistence_rooms" ? "gauge" : "counter"}`, `${name} ${name in Object.fromEntries(gauges) ? gauges.get(name) ?? 0 : counters.get(name) ?? 0}`);
    }
    for (const name of Object.keys(histogramHelp) as SyncHistogramName[]) {
      const value = histograms.get(name) ?? { count: 0, sum: 0 };
      lines.push(`# HELP ${name} ${histogramHelp[name]}`, `# TYPE ${name} summary`, `${name}_count ${value.count}`, `${name}_sum ${value.sum}`);
    }
    return `${lines.join("\n")}\n`;
  }

  return { correlationId: randomUUID, event, increment, setGauge, observe, snapshot, prometheus };
}
