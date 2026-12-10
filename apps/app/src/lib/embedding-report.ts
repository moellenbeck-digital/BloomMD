/**
 * `bun run --cwd apps/app embedding:report` (#800, W12-10; docs/SEMANTISCHE-SUCHE.md, "Stand W12-10"): the read-only report of
 * the semantic search for operations, in the form of `db:quota-report`. One JSON line on stdout:
 *
 * - `queue`: depth, age of the oldest row in seconds (the lag), rows with failed attempts and the most frequent error codes,
 * - `service`: one probe call of the embedding service with a fixed short text (`ok`, latency, HTTP status or error code);
 *   without `BLOOMMD_EMBEDDING_URL` it is `{ "configured": false }` and no error,
 * - `index`: number of chunks and the size of the index table in bytes,
 * - `perWorkspace`: workspace id, switch, chunks, open queue rows, limit and `overQuota`,
 * - `warnings`: codes `queue_lag`, `queue_errors`, `service_down`, `quota_reached`.
 *
 * Queue rows that wait only because their workspace reached the chunk limit (`quota_reached`) are not "lag" and not "errors":
 * they are counted apart (`queue.blockedByQuota`) and the warning `quota_reached` covers them.
 *
 * Exit codes: 0 no warnings; 1 with warnings; 2 no database, bad call or bad number in the environment.
 * Only ids, counts, sizes and codes: no text, title, path or address of a map or of the service ever goes into the output.
 */
import { embeddingProviderFromEnv, EmbeddingError, type EmbeddingFetch } from "@bloommd/core/embedding";
import { getMarketSql, isDatabaseConfigured } from "./db";
import { EMBEDDING_QUOTA_CHUNKS_ENV, embeddingQuotaFromEnv } from "./embedding-indexer";
import type { SqlClient } from "./sql-client";

export const LAG_WARN_ENV = "BLOOMMD_EMBEDDING_LAG_WARN_S";
export const DEFAULT_LAG_WARN_S = 900;
/** The text of the probe call: fixed and short, so the call costs next to nothing and says nothing about any map. */
export const PROBE_TEXT = "Gesundheitsprobe";
const TOP_ERROR_CODES = 5;

export type EmbeddingWarning = "queue_lag" | "queue_errors" | "service_down" | "quota_reached";

export type ServiceReport =
  | { configured: false }
  | { configured: true; ok: boolean; latencyMs: number; httpStatus: number | null; errorCode: string | null };

/** What the database says (everything but the service and the limit). */
export interface ReportData {
  queue: {
    depth: number;
    /** Age of the oldest row that is not blocked by the chunk limit, in seconds; `null` without such a row. */
    oldestAgeSeconds: number | null;
    /** Rows with at least one failed attempt (not counting the ones blocked by the chunk limit). */
    failedRows: number;
    blockedByQuota: number;
    errorCodes: Array<{ code: string; count: number }>;
  };
  index: { chunks: number; tableBytes: number };
  workspaces: Array<{ workspaceId: string; semanticSearchEnabled: boolean; chunks: number; queueRows: number }>;
}

export interface EmbeddingReport {
  queue: ReportData["queue"] & { lagWarnSeconds: number };
  service: ServiceReport;
  index: ReportData["index"];
  perWorkspace: Array<ReportData["workspaces"][number] & { quotaLimit: number | null; overQuota: boolean }>;
  warnings: EmbeddingWarning[];
}

/** Puts database, probe and settings together and applies the warning rules (pure; no I/O). */
export function buildEmbeddingReport(input: { data: ReportData; service: ServiceReport; quotaLimit: number | null; lagWarnSeconds: number }): EmbeddingReport {
  const { data, service, quotaLimit, lagWarnSeconds } = input;
  const perWorkspace = data.workspaces.map((workspace) => ({
    ...workspace,
    quotaLimit,
    overQuota: quotaLimit !== null && workspace.chunks >= quotaLimit,
  }));
  const warnings: EmbeddingWarning[] = [];
  if (data.queue.oldestAgeSeconds !== null && data.queue.oldestAgeSeconds > lagWarnSeconds) warnings.push("queue_lag");
  if (data.queue.failedRows > 0) warnings.push("queue_errors");
  if (service.configured && !service.ok) warnings.push("service_down");
  if (perWorkspace.some((workspace) => workspace.overQuota)) warnings.push("quota_reached");
  return { queue: { ...data.queue, lagWarnSeconds }, service, index: data.index, perWorkspace, warnings };
}

export function embeddingReportExitCode(report: Pick<EmbeddingReport, "warnings">): 0 | 1 {
  return report.warnings.length > 0 ? 1 : 0;
}

/**
 * One call to the service with `PROBE_TEXT`. Never throws: a service that does not answer is `ok: false` with a code. The result
 * carries neither the address nor any message of the service (only the HTTP status and the error code).
 */
export async function probeEmbeddingService(
  env: Readonly<Record<string, string | undefined>>,
  options: { fetch?: EmbeddingFetch; now?: () => number } = {},
): Promise<ServiceReport> {
  const now = options.now ?? (() => performance.now());
  const realFetch = options.fetch ?? (fetch as unknown as EmbeddingFetch);
  let httpStatus: number | null = null;
  const recording: EmbeddingFetch = async (url, init) => {
    const response = await realFetch(url, init);
    httpStatus = response.status;
    return response;
  };
  let built: ReturnType<typeof embeddingProviderFromEnv>;
  try {
    built = embeddingProviderFromEnv(env, recording);
  } catch (error) {
    const code = error instanceof EmbeddingError ? error.code : "invalid_config";
    return { configured: true, ok: false, latencyMs: 0, httpStatus: null, errorCode: code };
  }
  if (!built.ok) return { configured: false };
  const started = now();
  try {
    await built.provider.embed([PROBE_TEXT]);
    return { configured: true, ok: true, latencyMs: Math.max(0, Math.round(now() - started)), httpStatus, errorCode: null };
  } catch (error) {
    const code = error instanceof EmbeddingError ? error.code : "unreachable";
    const status = error instanceof EmbeddingError && error.httpStatus !== undefined ? error.httpStatus : httpStatus;
    return { configured: true, ok: false, latencyMs: Math.max(0, Math.round(now() - started)), httpStatus: status, errorCode: code };
  }
}

/** Reads the report data. Read-only: selects only, and only counts, ages, sizes, ids and codes. */
export async function collectReportData(sql: SqlClient): Promise<ReportData> {
  const queueRows = (await sql`
    select count(*)::int as depth,
           count(*) filter (where last_error_code = 'quota_reached')::int as blocked,
           count(*) filter (where failed_attempts > 0 and last_error_code is distinct from 'quota_reached')::int as failed,
           floor(extract(epoch from now() - min(enqueued_at) filter (where last_error_code is distinct from 'quota_reached')))::int as oldest
    from bloom_embedding_queue
  `) as unknown as Array<{ depth: number; blocked: number; failed: number; oldest: number | null }>;
  const codes = (await sql`
    select last_error_code as code, count(*)::int as n
    from bloom_embedding_queue
    where failed_attempts > 0 and last_error_code is not null and last_error_code <> 'quota_reached'
    group by last_error_code
    order by n desc, last_error_code
    limit ${TOP_ERROR_CODES}
  `) as unknown as Array<{ code: string; n: number }>;
  const index = (await sql`
    select (select count(*) from bloom_embedding_chunks)::bigint::text as chunks,
           pg_total_relation_size('bloom_embedding_chunks')::text as bytes
  `) as unknown as Array<{ chunks: string; bytes: string }>;
  const workspaces = (await sql`
    select w.id::text as workspace_id, w.semantic_search_enabled as enabled,
           coalesce(c.n, 0)::int as chunks, coalesce(q.n, 0)::int as queue_rows
    from bloom_workspaces w
    left join (select workspace_id, count(*) as n from bloom_embedding_chunks group by workspace_id) c on c.workspace_id = w.id
    left join (select workspace_id, count(*) as n from bloom_embedding_queue group by workspace_id) q on q.workspace_id = w.id
    where w.semantic_search_enabled or c.n > 0 or q.n > 0
    order by w.id
  `) as unknown as Array<{ workspace_id: string; enabled: boolean; chunks: number; queue_rows: number }>;
  const queue = queueRows[0];
  return {
    queue: {
      depth: Number(queue?.depth ?? 0),
      oldestAgeSeconds: queue?.oldest === null || queue?.oldest === undefined ? null : Math.max(0, Number(queue.oldest)),
      failedRows: Number(queue?.failed ?? 0),
      blockedByQuota: Number(queue?.blocked ?? 0),
      errorCodes: codes.map((row) => ({ code: row.code, count: Number(row.n) })),
    },
    index: { chunks: Number(index[0]?.chunks ?? 0), tableBytes: Number(index[0]?.bytes ?? 0) },
    workspaces: workspaces.map((row) => ({ workspaceId: row.workspace_id, semanticSearchEnabled: Boolean(row.enabled), chunks: Number(row.chunks), queueRows: Number(row.queue_rows) })),
  };
}

export interface ReportCommandDeps {
  env: Readonly<Record<string, string | undefined>>;
  stdout?: (line: string) => void;
  stderr?: (line: string) => void;
  /** Tests only: the SQL client instead of the one of `DATABASE_URL`. */
  sql?: SqlClient;
  /** Tests only: the data instead of a database read. */
  collect?: () => Promise<ReportData>;
  /** Tests only: the HTTP function of the probe. */
  fetch?: EmbeddingFetch;
}

function lagWarnSeconds(env: ReportCommandDeps["env"]): number | null {
  const raw = env[LAG_WARN_ENV]?.trim();
  if (!raw) return DEFAULT_LAG_WARN_S;
  const value = Number(raw);
  return /^\d+$/.test(raw) && Number.isSafeInteger(value) && value >= 1 ? value : null;
}

function errorLabel(error: unknown): string {
  const name = error instanceof Error ? error.name : "Error";
  const code = error && typeof error === "object" && "code" in error ? String((error as { code: unknown }).code) : "";
  return code ? `${name} ${code}` : name;
}

export async function runReportCommand(argv: readonly string[], deps: ReportCommandDeps): Promise<number> {
  const stdout = deps.stdout ?? ((line: string) => process.stdout.write(`${line}\n`));
  const stderr = deps.stderr ?? ((line: string) => process.stderr.write(`${line}\n`));
  if (argv.length > 0) {
    stderr("Aufruf: embedding:report (ohne Argumente; nur lesend)");
    return 2;
  }
  const lag = lagWarnSeconds(deps.env);
  if (lag === null) {
    stderr(`${LAG_WARN_ENV} muss eine positive ganze Zahl sein (Sekunden).`);
    return 2;
  }
  const quota = embeddingQuotaFromEnv(deps.env);
  if (!quota.ok) {
    stderr(`${EMBEDDING_QUOTA_CHUNKS_ENV} muss eine ganze Zahl ab 0 sein (0 oder leer = keine Grenze).`);
    return 2;
  }
  if (!deps.collect && !deps.sql && !isDatabaseConfigured()) {
    stderr("Keine Datenbank konfiguriert: DATABASE_URL fehlt.");
    return 2;
  }
  let data: ReportData;
  try {
    data = deps.collect ? await deps.collect() : await collectReportData(deps.sql ?? (await getMarketSql()));
  } catch (error) {
    stderr(`Datenbankfehler: ${errorLabel(error)}`);
    return 2;
  }
  const service = await probeEmbeddingService(deps.env, { fetch: deps.fetch });
  const report = buildEmbeddingReport({ data, service, quotaLimit: quota.limit, lagWarnSeconds: lag });
  stdout(JSON.stringify(report));
  return embeddingReportExitCode(report);
}
