/**
 * The two commands of the indexer (#693, W12-5), thin shells around `embedding-indexer.ts`:
 *
 * - `bun run --cwd apps/app embedding:worker [--once]`: works off `bloom_embedding_queue`. Without `--once` it runs until it is
 *   stopped (SIGINT, SIGTERM) and looks again every `BLOOMMD_EMBEDDING_WORKER_POLL_MS` (default 2000) when the queue is empty.
 * - `bun run --cwd apps/app embedding:rebuild --workspace <id>`: all living maps of the workspace with the same logic, then the
 *   chunks of other `model_id`s of that workspace are deleted. With the switch of the workspace off it stops with a message.
 *
 * Exit codes: 0 done; 1 an embedding or database error (the queue rows involved stay, nothing is deleted by a rebuild);
 * 2 not configured (no `DATABASE_URL`, no embedding service, bad configuration) or wrong call.
 * Nothing of a map goes to stdout or stderr: ids and counts only.
 */
import { EMBEDDING_NOT_CONFIGURED, EmbeddingError, embeddingProviderFromEnv, type EmbeddingFetch, type EmbeddingProvider } from "@bloommd/core/embedding";
import { getMarketSql, isDatabaseConfigured } from "./db";
import { drainQueue, EMBEDDING_QUOTA_CHUNKS_ENV, embeddingQuotaFromEnv, isEmbeddingError, rebuildWorkspace, RebuildRefused, type IndexerDeps } from "./embedding-indexer";
import type { SqlClient } from "./sql-client";

export const WORKER_POLL_MS_ENV = "BLOOMMD_EMBEDDING_WORKER_POLL_MS";
export const DEFAULT_WORKER_POLL_MS = 2000;

export interface CommandDeps {
  env: Readonly<Record<string, string | undefined>>;
  stdout?: (line: string) => void;
  stderr?: (line: string) => void;
  /** Tests only: the SQL client instead of the one of `DATABASE_URL`. */
  sql?: SqlClient;
  /** Tests only: the provider instead of the one of the environment. */
  provider?: EmbeddingProvider;
  fetch?: EmbeddingFetch;
  /** Ends the continuous worker (the script passes the signals). */
  signal?: AbortSignal;
  /** Tests only: waiting between two passes of the continuous worker. */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

const NO_DATABASE = "Keine Datenbank konfiguriert: DATABASE_URL fehlt.";

function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => {
      clearTimeout(timer);
      resolve();
    }, { once: true });
  });
}

/** Provider, SQL client and log, or the exit code with its message already printed. */
async function setup(deps: CommandDeps): Promise<{ indexer: IndexerDeps } | { exit: 2 }> {
  const stderr = deps.stderr ?? ((line: string) => process.stderr.write(`${line}\n`));
  const stdout = deps.stdout ?? ((line: string) => process.stdout.write(`${line}\n`));
  const quota = embeddingQuotaFromEnv(deps.env);
  if (!quota.ok) {
    stderr(`${EMBEDDING_QUOTA_CHUNKS_ENV} muss eine ganze Zahl ab 0 sein (0 oder leer = keine Grenze).`);
    return { exit: 2 };
  }
  let provider = deps.provider;
  if (!provider) {
    try {
      const built = embeddingProviderFromEnv(deps.env, deps.fetch);
      if (!built.ok) {
        stderr(`${built.reason}. Der Arbeiter startet nicht: BLOOMMD_EMBEDDING_URL setzen (docs/SEMANTISCHE-SUCHE.md, Stand W12-4).`);
        return { exit: 2 };
      }
      provider = built.provider;
    } catch (error) {
      if (error instanceof EmbeddingError) {
        stderr(`Ungültige Konfiguration des Embedding-Dienstes: ${error.message}`);
        return { exit: 2 };
      }
      throw error;
    }
  }
  let sql = deps.sql;
  if (!sql) {
    if (!isDatabaseConfigured()) {
      stderr(NO_DATABASE);
      return { exit: 2 };
    }
    sql = await getMarketSql();
  }
  return { indexer: { sql, provider, quotaChunks: quota.limit, log: stdout } };
}

function pollMs(env: CommandDeps["env"]): number | null {
  const raw = env[WORKER_POLL_MS_ENV];
  if (raw === undefined || raw.trim() === "") return DEFAULT_WORKER_POLL_MS;
  const value = Number(raw);
  return Number.isSafeInteger(value) && value > 0 ? value : null;
}

/** The error as a log line without any message text (a database error can carry parts of a statement). */
function errorLabel(error: unknown): string {
  const name = error instanceof Error ? error.name : "Error";
  const code = error && typeof error === "object" && "code" in error ? String((error as { code: unknown }).code) : "";
  return code ? `${name} ${code}` : name;
}

export async function runWorkerCommand(argv: readonly string[], deps: CommandDeps): Promise<number> {
  const stderr = deps.stderr ?? ((line: string) => process.stderr.write(`${line}\n`));
  const stdout = deps.stdout ?? ((line: string) => process.stdout.write(`${line}\n`));
  const unknown = argv.filter((arg) => arg !== "--once");
  if (unknown.length > 0) {
    stderr("Aufruf: embedding:worker [--once]");
    return 2;
  }
  const once = argv.includes("--once");
  const interval = pollMs(deps.env);
  if (interval === null) {
    stderr(`${WORKER_POLL_MS_ENV} muss eine positive ganze Zahl sein.`);
    return 2;
  }
  const prepared = await setup(deps);
  if ("exit" in prepared) return prepared.exit;
  const { indexer } = prepared;
  const sleep = deps.sleep ?? sleepAbortable;

  if (once) {
    try {
      const summary = await drainQueue(indexer);
      stdout(`Warteschlange abgearbeitet: ${summary.processed} Zeilen, ${summary.indexed} indexiert, ${summary.removed} entfernt, ${summary.discarded} verworfen, ${summary.failed} mit Dienstfehler (bleiben liegen), ${summary.embedded} Einbettungen.`);
      return summary.failed > 0 ? 1 : 0;
    } catch (error) {
      stderr(`Datenbankfehler: ${errorLabel(error)}`);
      return 1;
    }
  }

  stdout(`Arbeiter gestartet (Modell ${indexer.provider.modelId}, Abfrage alle ${interval} ms).`);
  while (!deps.signal?.aborted) {
    try {
      await drainQueue(indexer, { isStopped: () => Boolean(deps.signal?.aborted) });
    } catch (error) {
      // The row stays; the next pass tries again. The loop must not end on a database hiccup.
      stderr(`Datenbankfehler: ${errorLabel(error)}`);
    }
    if (deps.signal?.aborted) break;
    await sleep(interval, deps.signal);
  }
  stdout("Arbeiter beendet.");
  return 0;
}

export async function runRebuildCommand(argv: readonly string[], deps: CommandDeps): Promise<number> {
  const stderr = deps.stderr ?? ((line: string) => process.stderr.write(`${line}\n`));
  const stdout = deps.stdout ?? ((line: string) => process.stdout.write(`${line}\n`));
  let workspace: string | undefined;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]!;
    if (arg === "--workspace" && argv[index + 1] !== undefined) workspace = argv[++index];
    else if (arg.startsWith("--workspace=")) workspace = arg.slice("--workspace=".length);
    else {
      stderr("Aufruf: embedding:rebuild --workspace <id>");
      return 2;
    }
  }
  if (!workspace) {
    stderr("Aufruf: embedding:rebuild --workspace <id>");
    return 2;
  }
  const prepared = await setup(deps);
  if ("exit" in prepared) return prepared.exit;
  try {
    const summary = await rebuildWorkspace(prepared.indexer, workspace);
    stdout(`Neuaufbau fertig: ${summary.documents} Karten, ${summary.indexed} indexiert (${summary.embedded} Einbettungen, ${summary.reused} Vektoren übernommen, ${summary.unchanged} Chunks unverändert), ${summary.removed} entfallen, ${summary.pending} offen (wartet in der Warteschlange), ${summary.deletedOtherModels} Chunks anderer Modelle gelöscht.`);
    return 0;
  } catch (error) {
    if (error instanceof RebuildRefused) {
      stderr(error.message);
      return 2;
    }
    if (isEmbeddingError(error)) {
      const reason = error.code === "quota_reached" ? `Grenze ${EMBEDDING_QUOTA_CHUNKS_ENV} erreicht (quota_reached)` : `Embedding-Dienst (${error.code})`;
      stderr(`Neuaufbau abgebrochen, nichts gelöscht: ${reason}. Der Lauf kann wiederholt werden.`);
      return 1;
    }
    stderr(`Neuaufbau abgebrochen, nichts gelöscht: Datenbankfehler ${errorLabel(error)}.`);
    return 1;
  }
}

export { EMBEDDING_NOT_CONFIGURED };
