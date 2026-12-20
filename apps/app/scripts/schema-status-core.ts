/**
 * Read-only schema status for the rollout of the migrations 018 to 024 (#1095, #861).
 *
 * The repository keeps no table of applied migrations: `db:migrate` runs every schema statement on each run. What is applied
 * can only be read from the schema itself. The queries here are the ones of `docs/ROLLOUT-v0.8.0.md`, section 8, plus the
 * preconditions of migration 024. They only read; the script runs them in a read-only transaction.
 */

export type MigrationStatus = "nachher" | "vorher" | "unklar";

export type SchemaCheck = {
  /** Migration number, e.g. "024". */
  id: string;
  /** What the rows tell, in one short line (no data from the tables, only schema facts). */
  label: string;
  sql: string;
  /** Decides from the single row of the query whether the migration is applied. */
  applied: (row: Record<string, unknown>) => boolean;
};

const bool = (value: unknown): boolean => value === true || value === "t" || value === "true";
const num = (value: unknown): number => Number(value);

export const SCHEMA_CHECKS: readonly SchemaCheck[] = [
  {
    id: "018",
    label: "CHECK der Agent-Rechte kennt „kein“",
    sql: `select bool_and(pg_get_constraintdef(oid) like '%kein%') as ok, count(*)::int as n from pg_constraint
 where conname in ('bloom_agent_token_rights_default_access_check', 'bloom_agent_token_area_rights_access_check')`,
    applied: (row) => bool(row.ok) && num(row.n) === 2,
  },
  {
    id: "019",
    label: "Spalte details in bloom_agent_token_changes",
    sql: `select exists(select 1 from information_schema.columns
 where table_name = 'bloom_agent_token_changes' and column_name = 'details') as ok`,
    applied: (row) => bool(row.ok),
  },
  {
    id: "020",
    label: "CHECK der Agent-Ereignisse kennt gate_finish",
    sql: `select exists(select 1 from pg_constraint where conname = 'bloom_agent_token_changes_event_check'
 and pg_get_constraintdef(oid) like '%gate_finish%') as ok`,
    applied: (row) => bool(row.ok),
  },
  {
    id: "021",
    label: "Tabellen und Trigger der Einbettungen",
    sql: `select (to_regclass('public.bloom_embedding_chunks') is not null and to_regclass('public.bloom_embedding_queue') is not null) as ok,
 (select count(*)::int from pg_trigger where tgname like 'bloom_documents_embedding_%') as n`,
    applied: (row) => bool(row.ok) && num(row.n) === 2,
  },
  {
    id: "022",
    label: "Standard der Agent-Rechte ist „kein“",
    sql: `select column_default as value from information_schema.columns
 where table_name = 'bloom_agent_token_rights' and column_name = 'default_access'`,
    applied: (row) => typeof row.value === "string" && row.value.startsWith("'kein'"),
  },
  {
    id: "023",
    label: "Spalten failed_attempts und last_error_code",
    sql: `select count(*)::int as n from information_schema.columns
 where table_name = 'bloom_embedding_queue' and column_name in ('failed_attempts', 'last_error_code')`,
    applied: (row) => num(row.n) === 2,
  },
  {
    id: "024",
    label: "Tabelle bloom_document_lineage mit 8 Spalten",
    sql: `select to_regclass('public.bloom_document_lineage') is not null as ok,
 (select count(*)::int from information_schema.columns where table_name = 'bloom_document_lineage') as n`,
    applied: (row) => bool(row.ok) && num(row.n) === 8,
  },
];

export type Precondition = {
  label: string;
  sql: string;
  ok: (row: Record<string, unknown>) => boolean;
  /** What to do when it fails. */
  hint: string;
};

/**
 * What migration 024 needs from the existing schema. The foreign key of `bloom_document_lineage` refers to
 * `(document_id, workspace_id)`, which needs the unique constraint from migration 005. Without it `create table` fails.
 */
export const PRECONDITIONS_024: readonly Precondition[] = [
  {
    label: "bloom_documents hat die Eindeutigkeit (id, workspace_id)",
    sql: `select exists(select 1 from pg_constraint where conname = 'bloom_documents_id_workspace_unique'
 and conrelid = to_regclass('public.bloom_documents')) as ok`,
    ok: (row) => bool(row.ok),
    hint: "Migration 005 fehlt oder wurde verändert. 024 würde am Fremdschlüssel scheitern. Nicht migrieren, Ursache klären.",
  },
  {
    label: "bloom_documents hat die Spalte deleted_at",
    sql: `select exists(select 1 from information_schema.columns where table_name = 'bloom_documents' and column_name = 'deleted_at') as ok`,
    ok: (row) => bool(row.ok),
    hint: "Der Sync-Server schreibt den Verlauf nur für nicht gelöschte Dokumente und liest deleted_at.",
  },
];

export type StatusLine = { id: string; label: string; status: MigrationStatus };
export type PreconditionLine = { label: string; ok: boolean; hint: string };

export function evaluateChecks(rows: ReadonlyMap<string, Record<string, unknown> | undefined>): StatusLine[] {
  return SCHEMA_CHECKS.map((check) => {
    const row = rows.get(check.id);
    return { id: check.id, label: check.label, status: row === undefined ? "unklar" : check.applied(row) ? "nachher" : "vorher" };
  });
}

export function evaluatePreconditions(rows: readonly (Record<string, unknown> | undefined)[]): PreconditionLine[] {
  return PRECONDITIONS_024.map((precondition, index) => {
    const row = rows[index];
    return { label: precondition.label, ok: row !== undefined && precondition.ok(row), hint: precondition.hint };
  });
}

/** Text for the operator. No row data of the application tables, only schema facts. */
export function formatReport(lines: readonly StatusLine[], preconditions: readonly PreconditionLine[]): string {
  const out: string[] = ["Migrationsstand (nur lesend)"];
  for (const line of lines) out.push(`${line.id}  ${line.status.padEnd(7)}  ${line.label}`);
  out.push("", "Voraussetzungen für 024");
  for (const precondition of preconditions) {
    out.push(`${precondition.ok ? "ok    " : "FEHLT "}  ${precondition.label}`);
    if (!precondition.ok) out.push(`        ${precondition.hint}`);
  }
  const open = lines.filter((line) => line.status !== "nachher").map((line) => line.id);
  out.push("", open.length === 0 ? "ERGEBNIS: 018 bis 024 sind angewendet." : `ERGEBNIS: offen oder unklar: ${open.join(", ")}.`);
  return out.join("\n");
}
