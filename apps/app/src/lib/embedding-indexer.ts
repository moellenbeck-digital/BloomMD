/**
 * The indexer of the semantic search (#693, W12-5; docs/SEMANTISCHE-SUCHE.md 2.3, "Ablauf des Arbeiters"): it works off
 * `bloom_embedding_queue` and keeps `bloom_embedding_chunks` up to date. One queue row is one map version. The index holds
 * neither text nor rights (F1: rights apply at query time); this file only reads the living map to cut and embed it.
 *
 * Per row, in ONE transaction: take the row (`for update skip locked`, order `enqueued_at, id`), read the living map, cut it
 * with `chunkMap`, compare the hashes with the rows of the same `model_id`, embed only the chunks that are new or changed
 * (in batches), then write: insert the new chunks, set the new `document_version` on unchanged ones, delete the ones that
 * are gone, delete the queue row. The write only happens while `bloom_documents.version` still is the version that was read;
 * otherwise everything is dropped (a newer queue row exists). A failed embedding rolls the transaction back: the row stays.
 *
 * Nothing of a map (text, title, path) goes into a log line or an error message here; only ids and counts do.
 */
import { chunkContentHash, chunkMap } from "@bloommd/core/chunking";
import { EMBEDDING_COLUMN_DIMENSION, EmbeddingError, type EmbeddingProvider } from "@bloommd/core/embedding";
import { normalizeUuid } from "./db";
import type { SqlClient } from "./sql-client";

/** Seed of the advisory lock that serialises the work on one map (two queue rows of one map never write at once). */
const DOCUMENT_LOCK_SEED = 693;
/** How often `embedding:rebuild` tries a map again that changed while it was read (the newer version is queued as well). */
const REBUILD_ATTEMPTS = 3;

export const EMBEDDING_QUOTA_CHUNKS_ENV = "BLOOMMD_EMBEDDING_QUOTA_CHUNKS";

/**
 * The chunk limit per workspace from the environment (#800, E8 a): unset, empty or `0` is no limit (`limit: null`, the pilot
 * default: embeddings do not count against the account quota and are not capped); a positive integer is the limit;
 * anything else is refused (`release:check` refuses it as well).
 */
export function embeddingQuotaFromEnv(env: Readonly<Record<string, string | undefined>>): { ok: true; limit: number | null } | { ok: false } {
  const raw = env[EMBEDDING_QUOTA_CHUNKS_ENV]?.trim();
  if (!raw) return { ok: true, limit: null };
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(Number(raw))) return { ok: false };
  const value = Number(raw);
  return { ok: true, limit: value > 0 ? value : null };
}

export interface IndexerDeps {
  sql: SqlClient;
  provider: EmbeddingProvider;
  /** Most chunks one workspace may hold (`BLOOMMD_EMBEDDING_QUOTA_CHUNKS`). `null`/unset: no limit. At the limit nothing new is embedded for that workspace. */
  quotaChunks?: number | null;
  /** One line per event; ids and counts only, never text of a map. */
  log?: (line: string) => void;
}

/** What happened to one map. */
export type IndexOutcome =
  | { status: "indexed"; embedded: number; reused: number; unchanged: number; written: number; removed: number }
  /** The map is gone, deleted softly or its workspace has the switch off: nothing was embedded. */
  | { status: "removed" }
  /** The map moved on between reading and writing: nothing was written. */
  | { status: "discarded" };

export type QueueResult =
  | { status: "empty" }
  | ({ queueId: string; documentId: string } & (IndexOutcome | { status: "failed"; code: string }));

interface DocumentRow {
  workspace_id: string;
  filename: string;
  markdown: string;
  version: string;
  deleted: boolean;
  enabled: boolean;
}

interface ExistingChunk {
  id: string;
  node_id: string;
  chunk_no: number;
  content_hash: string;
  document_version: string;
}

/** `instanceof` plus the name: the class may be loaded twice (workspace link and relative path), the error is the same. */
export function isEmbeddingError(error: unknown): error is EmbeddingError {
  return error instanceof EmbeddingError || (error instanceof Error && error.name === "EmbeddingError" && typeof (error as { code?: unknown }).code === "string");
}

const chunkKey = (nodeId: string, chunkNo: number) => `${nodeId}\u0000${chunkNo}`;

/** The pgvector text form of a vector. Values are checked to be finite numbers, so nothing else can get into the literal. */
function vectorLiteral(vector: readonly number[]): string {
  return `[${vector.join(",")}]`;
}

/** Embeds the texts in batches; checks count and length of every answer. Throws `EmbeddingError` (no text in the message). */
async function embedAll(provider: EmbeddingProvider, texts: readonly string[]): Promise<string[]> {
  const literals: string[] = [];
  const size = Math.max(1, Math.floor(provider.batchSize) || 1);
  for (let start = 0; start < texts.length; start += size) {
    const batch = texts.slice(start, start + size);
    const vectors = await provider.embed(batch);
    if (!Array.isArray(vectors) || vectors.length !== batch.length) {
      throw new EmbeddingError("wrong_count", `Der Embedding-Dienst lieferte ${Array.isArray(vectors) ? vectors.length : 0} statt ${batch.length} Vektoren.`);
    }
    for (const vector of vectors) {
      if (!Array.isArray(vector) || vector.length !== EMBEDDING_COLUMN_DIMENSION || provider.dimension !== EMBEDDING_COLUMN_DIMENSION) {
        throw new EmbeddingError("wrong_dimension", `Ein Vektor hat nicht die Länge ${EMBEDDING_COLUMN_DIMENSION} der Indexspalte.`);
      }
      if (!vector.every((value) => typeof value === "number" && Number.isFinite(value))) {
        throw new EmbeddingError("invalid_response", "Ein Vektor enthält keine endliche Zahl.");
      }
      literals.push(vectorLiteral(vector));
    }
  }
  return literals;
}

/**
 * Brings the index of ONE map to its living version, inside the transaction `tx`. The caller deletes the queue row.
 * Takes the advisory lock of the map first, so a second worker (or a rebuild) on the same map waits instead of writing at
 * the same time; the lock ends with the transaction.
 */
async function indexDocument(tx: SqlClient, provider: EmbeddingProvider, documentId: string, quotaChunks: number | null = null): Promise<IndexOutcome> {
  await tx`select pg_advisory_xact_lock(hashtextextended(${documentId}::text, ${DOCUMENT_LOCK_SEED}))`;

  const documents = (await tx`
    select d.workspace_id::text as workspace_id, d.filename, d.markdown, d.version::text as version,
           d.deleted_at is not null as deleted, w.semantic_search_enabled as enabled
    from bloom_documents d
    join bloom_workspaces w on w.id = d.workspace_id
    where d.id = ${documentId}
  `) as unknown as DocumentRow[];
  const document = documents[0];
  if (!document || document.deleted || !document.enabled) return { status: "removed" };

  const modelId = provider.modelId;
  const chunks = chunkMap({ path: document.filename, version: document.version, markdown: document.markdown }).map((chunk) => ({
    nodeId: chunk.nodeId,
    chunkNo: chunk.chunkNo,
    text: chunk.text,
    hash: chunkContentHash(chunk, modelId),
  }));

  const existing = (await tx`
    select id::text as id, node_id, chunk_no, content_hash, document_version::text as document_version
    from bloom_embedding_chunks
    where document_id = ${documentId} and model_id = ${modelId}
  `) as unknown as ExistingChunk[];
  const existingByKey = new Map(existing.map((row) => [chunkKey(row.node_id, row.chunk_no), row]));
  const sourceByHash = new Map<string, string>();
  for (const row of existing) if (!sourceByHash.has(row.content_hash)) sourceByHash.set(row.content_hash, row.id);

  const keptIds: string[] = [];
  const toWrite: typeof chunks = [];
  for (const chunk of chunks) {
    const same = existingByKey.get(chunkKey(chunk.nodeId, chunk.chunkNo));
    if (same && same.content_hash === chunk.hash) keptIds.push(same.id);
    else toWrite.push(chunk);
  }

  // Chunk limit of the workspace (#800): at the limit nothing new is embedded or written for it; the row stays with the code
  // `quota_reached`, the chunks that exist stay usable. A soft limit: two maps of one workspace worked on at once can overshoot it by one map.
  if (quotaChunks !== null && toWrite.length > 0) {
    const held = (await tx`select count(*)::int as n from bloom_embedding_chunks where workspace_id = ${document.workspace_id}`) as unknown as Array<{ n: number }>;
    if (Number(held[0]?.n ?? 0) >= quotaChunks) {
      throw new EmbeddingError("quota_reached", "Der Workspace hat die Grenze für Embedding-Chunks erreicht (BLOOMMD_EMBEDDING_QUOTA_CHUNKS).");
    }
  }

  // A chunk whose hash exists already in this map and model (it moved, e.g. a line was added above it) keeps that vector.
  const reuseIds = [...new Set(toWrite.map((chunk) => sourceByHash.get(chunk.hash)).filter((id): id is string => Boolean(id)))];
  const reusedVectors = new Map<string, string>();
  if (reuseIds.length > 0) {
    const rows = (await tx`
      select content_hash, embedding::text as vector
      from bloom_embedding_chunks
      where id = any(${reuseIds}::uuid[])
    `) as unknown as Array<{ content_hash: string; vector: string }>;
    for (const row of rows) reusedVectors.set(row.content_hash, row.vector);
  }

  const textByHash = new Map<string, string>();
  for (const chunk of toWrite) if (!reusedVectors.has(chunk.hash) && !textByHash.has(chunk.hash)) textByHash.set(chunk.hash, chunk.text);
  const hashesToEmbed = [...textByHash.keys()];
  const embeddedLiterals = await embedAll(provider, hashesToEmbed.map((hash) => textByHash.get(hash)!));
  const vectorByHash = new Map<string, string>(reusedVectors);
  hashesToEmbed.forEach((hash, index) => vectorByHash.set(hash, embeddedLiterals[index]!));

  // Write only while the map still has the version that was read. `for share` keeps a concurrent save from slipping in
  // between this check and the commit (the save then waits and queues its own newer row).
  const live = (await tx`
    select version::text as version, deleted_at is not null as deleted
    from bloom_documents
    where id = ${documentId}
    for share
  `) as unknown as Array<{ version: string; deleted: boolean }>;
  if (!live[0] || live[0].deleted) return { status: "removed" };
  if (live[0].version !== document.version) return { status: "discarded" };

  const removed = (await tx`
    delete from bloom_embedding_chunks
    where document_id = ${documentId} and model_id = ${modelId} and not (id = any(${keptIds}::uuid[]))
    returning id
  `) as unknown as unknown[];
  if (keptIds.length > 0) {
    await tx`
      update bloom_embedding_chunks set document_version = ${document.version}::bigint
      where id = any(${keptIds}::uuid[]) and document_version is distinct from ${document.version}::bigint
    `;
  }
  for (const chunk of toWrite) {
    await tx`
      insert into bloom_embedding_chunks (workspace_id, document_id, document_version, node_id, chunk_no, content_hash, model_id, embedding)
      values (${document.workspace_id}, ${documentId}, ${document.version}::bigint, ${chunk.nodeId}, ${chunk.chunkNo}, ${chunk.hash}, ${modelId}, ${vectorByHash.get(chunk.hash)!}::vector)
    `;
  }
  return {
    status: "indexed",
    embedded: hashesToEmbed.length,
    reused: toWrite.length - hashesToEmbed.length,
    unchanged: keptIds.length,
    written: toWrite.length,
    removed: removed.length,
  };
}

/**
 * Takes the oldest queue row that is not locked by another worker (and not in `skip`) and brings its map to the living
 * version. An `EmbeddingError` rolls the transaction back, so the row stays; the result says `failed` with the error code.
 * Any other error (database) is thrown.
 */
export async function processNextQueueRow(deps: IndexerDeps, skip: ReadonlySet<string> = new Set()): Promise<QueueResult> {
  const state: { claimed: { queueId: string; documentId: string } | null } = { claimed: null };
  try {
    return await deps.sql.begin(async (transaction): Promise<QueueResult> => {
      const tx = transaction as unknown as SqlClient;
      const rows = (await tx`
        select q.id::text as queue_id, q.document_id::text as document_id
        from bloom_embedding_queue q
        where q.id <> all(${[...skip]}::bigint[])
        order by q.enqueued_at, q.id
        limit 1
        for update skip locked
      `) as unknown as Array<{ queue_id: string; document_id: string }>;
      const row = rows[0];
      if (!row) return { status: "empty" };
      const claimed = { queueId: row.queue_id, documentId: row.document_id };
      state.claimed = claimed;
      const outcome = await indexDocument(tx, deps.provider, row.document_id, deps.quotaChunks ?? null);
      await tx`delete from bloom_embedding_queue where id = ${row.queue_id}::bigint`;
      return { ...claimed, ...outcome };
    });
  } catch (error) {
    if (isEmbeddingError(error) && state.claimed) {
      // The transaction is rolled back, the row is there again: count the attempt and keep the code (a code, never the message; #800).
      try {
        await deps.sql`
          update bloom_embedding_queue set failed_attempts = failed_attempts + 1, last_error_code = ${error.code}
          where id = ${state.claimed.queueId}::bigint
        `;
      } catch {
        // The counter is a hint for operations; a database hiccup here must not hide the failure from the loop.
      }
      return { ...state.claimed, status: "failed", code: error.code };
    }
    throw error;
  }
}

export interface DrainSummary {
  processed: number;
  indexed: number;
  removed: number;
  discarded: number;
  failed: number;
  embedded: number;
}

function describe(result: Exclude<QueueResult, { status: "empty" }>): string {
  const base = `queue=${result.queueId} document=${result.documentId} status=${result.status}`;
  if (result.status === "indexed") return `${base} embedded=${result.embedded} reused=${result.reused} unchanged=${result.unchanged} removed=${result.removed}`;
  if (result.status === "failed") return `${base} code=${result.code} (Zeile bleibt liegen)`;
  return base;
}

/**
 * Works off the queue until no row is left that this pass may take. A row that failed is not taken again in this pass
 * (the loop goes on with the next one); the next pass takes it again.
 */
export async function drainQueue(deps: IndexerDeps, options: { isStopped?: () => boolean } = {}): Promise<DrainSummary> {
  const summary: DrainSummary = { processed: 0, indexed: 0, removed: 0, discarded: 0, failed: 0, embedded: 0 };
  const skip = new Set<string>();
  while (!options.isStopped?.()) {
    const result = await processNextQueueRow(deps, skip);
    if (result.status === "empty") break;
    summary.processed += 1;
    if (result.status === "indexed") {
      summary.indexed += 1;
      summary.embedded += result.embedded;
    } else if (result.status === "failed") {
      summary.failed += 1;
      skip.add(result.queueId);
    } else summary[result.status] += 1;
    deps.log?.(describe(result));
  }
  return summary;
}

/** The reason an `embedding:rebuild` stops before it embeds anything. */
export class RebuildRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RebuildRefused";
  }
}

export interface RebuildSummary {
  documents: number;
  indexed: number;
  removed: number;
  /** Maps that kept changing while they were read; their newer queue row catches up. */
  pending: number;
  embedded: number;
  reused: number;
  unchanged: number;
  /** Rows of other `model_id`s of the workspace that were deleted at the end. */
  deletedOtherModels: number;
}

/**
 * Walks all living maps of the workspace with the same logic as the worker, then deletes the chunks of every other
 * `model_id` of the workspace. Refuses when the switch of the workspace is off. When the embedding fails the run stops
 * and nothing is deleted (the old chunks stay usable); starting it again is safe, it only embeds what is missing.
 */
export async function rebuildWorkspace(deps: IndexerDeps, workspaceIdInput: string): Promise<RebuildSummary> {
  const workspaceId = normalizeUuid(workspaceIdInput);
  if (!workspaceId) throw new RebuildRefused("Die Workspace-ID ist keine gültige UUID.");
  const { sql, provider } = deps;
  const workspaces = (await sql`select semantic_search_enabled as enabled from bloom_workspaces where id = ${workspaceId}`) as unknown as Array<{ enabled: boolean }>;
  if (!workspaces[0]) throw new RebuildRefused("Der Workspace wurde nicht gefunden.");
  if (!workspaces[0].enabled) {
    throw new RebuildRefused("Die semantische Suche ist für diesen Workspace ausgeschaltet (semantic_search_enabled); der Neuaufbau bricht ab.");
  }

  const documents = (await sql`
    select id::text as id from bloom_documents where workspace_id = ${workspaceId} and deleted_at is null order by id
  `) as unknown as Array<{ id: string }>;
  const summary: RebuildSummary = { documents: documents.length, indexed: 0, removed: 0, pending: 0, embedded: 0, reused: 0, unchanged: 0, deletedOtherModels: 0 };
  for (const { id } of documents) {
    let outcome: IndexOutcome = { status: "discarded" };
    for (let attempt = 0; attempt < REBUILD_ATTEMPTS && outcome.status === "discarded"; attempt += 1) {
      outcome = await sql.begin((transaction) => indexDocument(transaction as unknown as SqlClient, provider, id, deps.quotaChunks ?? null));
    }
    if (outcome.status === "indexed") {
      summary.indexed += 1;
      summary.embedded += outcome.embedded;
      summary.reused += outcome.reused;
      summary.unchanged += outcome.unchanged;
    } else if (outcome.status === "removed") summary.removed += 1;
    else summary.pending += 1;
    deps.log?.(`document=${id} status=${outcome.status}${outcome.status === "indexed" ? ` embedded=${outcome.embedded} reused=${outcome.reused} unchanged=${outcome.unchanged} removed=${outcome.removed}` : ""}`);
  }

  const gone = (await sql`
    delete from bloom_embedding_chunks where workspace_id = ${workspaceId} and model_id <> ${provider.modelId} returning id
  `) as unknown as unknown[];
  summary.deletedOtherModels = gone.length;
  return summary;
}
