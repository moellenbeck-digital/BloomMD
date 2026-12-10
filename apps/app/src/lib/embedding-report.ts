/** Gerüst für Ticket #800: nur Typen und Signaturen, noch ohne Verhalten (die Tests @t800 sind absichtlich rot). */
import type { EmbeddingFetch } from "@bloommd/core/embedding";
import type { SqlClient } from "./sql-client";

export const DEFAULT_LAG_WARN_S = 900;
export type EmbeddingWarning = "queue_lag" | "queue_errors" | "service_down" | "quota_reached";
export type ServiceReport =
  | { configured: false }
  | { configured: true; ok: boolean; latencyMs: number; httpStatus: number | null; errorCode: string | null };
export interface ReportData {
  queue: { depth: number; oldestAgeSeconds: number | null; failedRows: number; blockedByQuota: number; errorCodes: Array<{ code: string; count: number }> };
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
const NOT_IMPLEMENTED = "nicht umgesetzt (#800)";
export function buildEmbeddingReport(_input: { data: ReportData; service: ServiceReport; quotaLimit: number | null; lagWarnSeconds: number }): EmbeddingReport {
  throw new Error(NOT_IMPLEMENTED);
}
export function embeddingReportExitCode(_report: Pick<EmbeddingReport, "warnings">): 0 | 1 {
  throw new Error(NOT_IMPLEMENTED);
}
export async function probeEmbeddingService(_env: Readonly<Record<string, string | undefined>>, _options: { fetch?: EmbeddingFetch; now?: () => number } = {}): Promise<ServiceReport> {
  throw new Error(NOT_IMPLEMENTED);
}
export async function runReportCommand(
  _argv: readonly string[],
  _deps: { env: Readonly<Record<string, string | undefined>>; stdout?: (line: string) => void; stderr?: (line: string) => void; sql?: SqlClient; collect?: () => Promise<ReportData>; fetch?: EmbeddingFetch },
): Promise<number> {
  throw new Error(NOT_IMPLEMENTED);
}
