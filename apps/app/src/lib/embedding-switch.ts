/**
 * `bun run --cwd apps/app embedding:switch --workspace <id> --on|--off` (#801, Pilot semantische Suche, Teil A;
 * docs/SEMANTISCHE-SUCHE.md, "Stand W12-5" und docs/PILOT-NUTZEN.md): switches the semantic search of ONE workspace on or off
 * (`bloom_workspaces.semantic_search_enabled`), so operations need no hand-written SQL.
 *
 * - `--on`: sets the switch and names the next step (`embedding:rebuild --workspace <id>`). Already on: says so, changes nothing.
 * - `--off`: resets the switch and deletes the queue rows and the chunks of this workspace in the same transaction, so no vector
 *   is left behind. Already off: says so; leftovers of a workspace that is off (chunks, queue rows) are still removed.
 *
 * Exit codes: 0 done (also "was already on/off"); 2 wrong call (no or both of `--on`/`--off`, no `--workspace`, an unknown
 * argument), an id that is no UUID, an unknown workspace, no `DATABASE_URL`. A refused call changes nothing.
 * 1 only for a database error (the transaction is rolled back). Output: ids and counts only, never a text of a map.
 */
import { getMarketSql, isDatabaseConfigured } from "./db";
import { normalizeUuid } from "./db";
import type { SqlClient } from "./sql-client";

export const SWITCH_USAGE = "Aufruf: embedding:switch --workspace <id> (--on | --off)";

export interface SwitchCommandDeps {
  env: Readonly<Record<string, string | undefined>>;
  stdout?: (line: string) => void;
  stderr?: (line: string) => void;
  /** Tests only: the SQL client instead of the one of `DATABASE_URL`. */
  sql?: SqlClient;
}

export class SwitchRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SwitchRefused";
  }
}

export type SwitchTarget = "on" | "off";

export interface SwitchResult {
  workspaceId: string;
  target: SwitchTarget;
  /** The switch had the wanted value already. */
  unchanged: boolean;
  /** Only with `off`: rows removed from `bloom_embedding_chunks` and `bloom_embedding_queue`. */
  deletedChunks: number;
  deletedQueueRows: number;
}

export type ParsedSwitchArgs = { ok: true; workspace: string; target: SwitchTarget } | { ok: false; message: string };

/** The arguments of the command: `--workspace <id>` (or `--workspace=<id>`) and exactly one of `--on`, `--off`. */
export function parseSwitchArgs(argv: readonly string[]): ParsedSwitchArgs {
  let workspace: string | undefined;
  let on = false;
  let off = false;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]!;
    if (arg === "--workspace" && argv[index + 1] !== undefined && !argv[index + 1]!.startsWith("--")) workspace = argv[++index];
    else if (arg.startsWith("--workspace=")) workspace = arg.slice("--workspace=".length);
    else if (arg === "--on") on = true;
    else if (arg === "--off") off = true;
    else return { ok: false, message: SWITCH_USAGE };
  }
  if (!workspace) return { ok: false, message: `Es fehlt --workspace <id>. ${SWITCH_USAGE}` };
  if (on && off) return { ok: false, message: `--on und --off zugleich geht nicht. ${SWITCH_USAGE}` };
  if (!on && !off) return { ok: false, message: `Es fehlt --on oder --off. ${SWITCH_USAGE}` };
  return { ok: true, workspace, target: on ? "on" : "off" };
}

/**
 * Switches one workspace. One transaction; the workspace row is locked (`for update`), so the worker, which reads the switch
 * with the document, cannot write chunks between the reset and the delete of `--off`.
 */
export async function switchWorkspace(sql: SqlClient, workspaceIdInput: string, target: SwitchTarget): Promise<SwitchResult> {
  const workspaceId = normalizeUuid(workspaceIdInput);
  if (!workspaceId) throw new SwitchRefused("Die Workspace-ID ist keine gültige UUID.");
  return (await sql.begin(async (transaction) => {
    const tx = transaction as unknown as SqlClient;
    const rows = (await tx`select semantic_search_enabled as enabled from bloom_workspaces where id = ${workspaceId} for update`) as unknown as Array<{ enabled: boolean }>;
    if (!rows[0]) throw new SwitchRefused("Der Workspace wurde nicht gefunden.");
    const was = rows[0].enabled;
    if (target === "on") {
      if (was) return { workspaceId, target, unchanged: true, deletedChunks: 0, deletedQueueRows: 0 };
      await tx`update bloom_workspaces set semantic_search_enabled = true where id = ${workspaceId}`;
      return { workspaceId, target, unchanged: false, deletedChunks: 0, deletedQueueRows: 0 };
    }
    if (was) await tx`update bloom_workspaces set semantic_search_enabled = false where id = ${workspaceId}`;
    const queue = (await tx`delete from bloom_embedding_queue where workspace_id = ${workspaceId} returning id`) as unknown as unknown[];
    const chunks = (await tx`delete from bloom_embedding_chunks where workspace_id = ${workspaceId} returning id`) as unknown as unknown[];
    return { workspaceId, target, unchanged: !was && queue.length === 0 && chunks.length === 0, deletedChunks: chunks.length, deletedQueueRows: queue.length };
  })) as SwitchResult;
}

function errorLabel(error: unknown): string {
  const name = error instanceof Error ? error.name : "Error";
  const code = error && typeof error === "object" && "code" in error ? String((error as { code: unknown }).code) : "";
  return code ? `${name} ${code}` : name;
}

export async function runSwitchCommand(argv: readonly string[], deps: SwitchCommandDeps): Promise<number> {
  const stdout = deps.stdout ?? ((line: string) => process.stdout.write(`${line}\n`));
  const stderr = deps.stderr ?? ((line: string) => process.stderr.write(`${line}\n`));
  const parsed = parseSwitchArgs(argv);
  if (!parsed.ok) {
    stderr(parsed.message);
    return 2;
  }
  if (!deps.sql && !isDatabaseConfigured()) {
    stderr("Keine Datenbank konfiguriert: DATABASE_URL fehlt.");
    return 2;
  }
  try {
    const sql = deps.sql ?? (await getMarketSql());
    const result = await switchWorkspace(sql, parsed.workspace, parsed.target);
    if (result.target === "on") {
      if (result.unchanged) stdout(`Semantische Suche für Workspace ${result.workspaceId} war schon an; nichts geändert.`);
      else stdout(`Semantische Suche für Workspace ${result.workspaceId} eingeschaltet. Nächster Schritt: embedding:rebuild --workspace ${result.workspaceId}`);
    } else if (result.unchanged) {
      stdout(`Semantische Suche für Workspace ${result.workspaceId} war schon aus; nichts geändert.`);
    } else {
      stdout(`Semantische Suche für Workspace ${result.workspaceId} ausgeschaltet; ${result.deletedChunks} Chunks und ${result.deletedQueueRows} Queue-Zeilen gelöscht.`);
    }
    return 0;
  } catch (error) {
    if (error instanceof SwitchRefused) {
      stderr(error.message);
      return 2;
    }
    stderr(`Umschalten abgebrochen, nichts geändert: Datenbankfehler ${errorLabel(error)}.`);
    return 1;
  }
}
