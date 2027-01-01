/**
 * `semanticSearch`: the vector query of the semantic search behind the read boundary (#694, W12-6;
 * docs/SEMANTISCHE-SUCHE.md 3.1, 3.2, 4.2 F1/F2/F3/F6/F7/F9, 4.3).
 *
 * The released set is formed first and by the boundary that already exists: `readBoundaryFromRights` over
 * `getAgentTokenRights` (an agent; no entry means `kein`, E4 = V2, #705) or the membership of the workspace (a person),
 * then Z2 (`knowledgeStaleMark`, the same function the keyword search asks). One SQL statement then restricts the chunks to
 * that set BEFORE it sorts by distance (`document_id = any(...)`, a join on `bloom_documents` with `deleted_at is null`,
 * the workspace, membership and, for an agent, a token that is not revoked, not expired and bound to the workspace). The
 * search is exact (no approximate index), keeps the best chunk per node (or, with `perCard`, per card) and cuts at
 * `SEMANTIC_SEARCH_LIMIT`; nothing is filtered afterwards. This file is the only place that reads `bloom_embedding_chunks` (a source test checks it).
 *
 * Nothing is cached: rights, token and the cards are read from the database on every call (F6). What leaves is a
 * document id, its path, the node id, the number and the hash of the best chunk (the citation path checks them against the
 * living card, #695) and the rank; never a similarity value and never a count (F9). "Blocked" and "failed" are the same
 * answer, an empty list (F7); nothing about the vector or a card is written to a log or an error (F8).
 * The question is embedded by the caller; this function only compares vectors.
 *
 * The minimum similarity tau (#695, docs/SEMANTISCHE-SUCHE.md 3.3, point 4) acts INSIDE the statement, as a condition on the
 * distance under the same sort, never as a filter on the answer. Without a tau the answer is empty (fail closed): a question
 * without a source would otherwise always get its "nearest neighbour". tau is calibrated in W12-9; until then it is a setting.
 */
import { cloudAreaOf, type CloudAccessConfig } from "@bloommd/core/agent-ledger";
import { knowledgeStaleMark, type KnowledgeStaleMark } from "@bloommd/core/knowledge";
import { readBoundaryFromRights, unrestrictedReadBoundary, type ReadBoundary } from "@bloommd/core/read-boundary";
import { getAgentTokenRights, getMarketSql, isDatabaseConfigured, normalizeUuid } from "./db";
import type { SqlClient } from "./sql-client";

/** Dimension of `bloom_embedding_chunks.embedding` (migration 021). */
export const EMBEDDING_DIMENSIONS = 1024;
/** Nodes in the answer (the list S of docs/SEMANTISCHE-SUCHE.md 3.1, step 4). */
export const SEMANTIC_SEARCH_LIMIT = 50;
/** The environment variable that holds the minimum similarity tau (cosine similarity, -1 to 1). Unset: no semantic hits. */
export const SEMANTIC_MIN_SIMILARITY_ENV = "BLOOMMD_SEMANTIC_MIN_SIMILARITY";

/**
 * The configured minimum similarity tau, or null when it is not set or not a number from -1 to 1. Null means "no semantic
 * side": the caller must not search without it. Calibrated in W12-9, never guessed here.
 */
export function semanticMinSimilarity(env: Record<string, string | undefined> = process.env): number | null {
  const raw = env[SEMANTIC_MIN_SIMILARITY_ENV]?.trim();
  if (!raw) return null;
  const value = Number(raw);
  return validMinSimilarity(value) ? value : null;
}

function validMinSimilarity(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= -1 && value <= 1;
}

/** Who asks: a person (member of the workspace) or an agent token acting for its owner (a member as well). */
export type SemanticSearchActor = { kind: "member"; userId: string } | { kind: "agent"; userId: string; tokenId: string };

export interface SemanticSearchInput {
  workspaceId: string;
  actor: SemanticSearchActor;
  /** The embedded question, `EMBEDDING_DIMENSIONS` finite numbers. */
  vector: readonly number[];
  /** The model that made the question vector; only chunks of the same model are compared. */
  modelId: string;
  /**
   * Minimum cosine similarity tau, -1 to 1 (`semanticMinSimilarity()`). A chunk less similar than this is not a hit; the
   * condition sits in the statement. Not set or not valid: the answer is empty.
   */
  minSimilarity?: number | null;
  /** Keep expired and `veraltet`/`ersetzt`/`verworfen` cards, marked (Z2). */
  includeStale?: boolean;
  /**
   * One hit per card instead of one per node (#1312): the best chunk of each card (`document_id`) is chosen in the statement,
   * BEFORE the sort and the cut at `SEMANTIC_SEARCH_LIMIT`, so the limit counts cards and further cards move up. Default
   * (not set): one hit per node, as the hybrid search (RRF over nodes, docs/SEMANTISCHE-SUCHE.md 3.1) needs it.
   */
  perCard?: boolean;
}

export interface SemanticHit {
  documentId: string;
  /** The file name of the card. */
  path: string;
  nodeId: string;
  /** Number of the best chunk of the node (`chunk_no`); with `contentHash` it lets the citation path check the living card. */
  chunkNo: number;
  /** `content_hash` of that chunk as the index stored it (`sha256:<hex>`). */
  contentHash: string;
  /** 1 = nearest. No similarity value is ever returned. */
  rank: number;
  /** Only with `includeStale`, only on a card that is Z2. */
  stale?: KnowledgeStaleMark;
}

export interface SemanticSearchAnswer {
  hits: SemanticHit[];
}

/** Seams for tests (fault injection, a fixed clock); production passes nothing. */
export interface SemanticSearchDeps {
  sql?: SqlClient;
  rights?: (tokenId: string, workspaceId: string) => Promise<CloudAccessConfig>;
  now?: Date;
}

/** The answer for "blocked", "not there" and "failed": all three look the same (F7). */
const EMPTY = (): SemanticSearchAnswer => ({ hits: [] });

function vectorLiteral(vector: readonly number[]): string | null {
  if (!Array.isArray(vector) || vector.length !== EMBEDDING_DIMENSIONS) return null;
  let norm = 0;
  for (const value of vector) {
    if (typeof value !== "number" || !Number.isFinite(value)) return null;
    norm += value * value;
  }
  // A zero vector has no direction; the distance to it is undefined.
  if (!(norm > 0) || !Number.isFinite(norm)) return null;
  return `[${vector.join(",")}]`;
}

interface Prepared {
  sql: SqlClient;
  workspaceId: string;
  userId: string;
  tokenId: string | null;
  modelId: string;
  vector: string;
  /** The largest cosine distance still allowed: `1 - tau`. */
  maxDistance: number;
  documentIds: string[];
  /** One best chunk per card (`document_id`) instead of per node. */
  perCard: boolean;
  paths: Map<string, { path: string; stale?: KnowledgeStaleMark }>;
}

/** The released set (F1): live cards the boundary lets the actor read, valid unless `includeStale`. Null = nothing to ask. */
async function prepare(input: SemanticSearchInput, deps: SemanticSearchDeps): Promise<Prepared | null> {
  const workspaceId = normalizeUuid(input.workspaceId);
  const userId = normalizeUuid(input.actor?.userId);
  const tokenId = input.actor?.kind === "agent" ? normalizeUuid(input.actor.tokenId) : null;
  const vector = vectorLiteral(input.vector);
  const modelId = typeof input.modelId === "string" ? input.modelId.trim() : "";
  if (!workspaceId || !userId || !vector || !modelId || modelId.length > 200) return null;
  // No tau, no semantic side (fail closed): the nearest neighbour exists for every question, also for one without a source.
  if (!validMinSimilarity(input.minSimilarity)) return null;
  const maxDistance = 1 - input.minSimilarity;
  if (input.actor.kind === "agent" && !tokenId) return null;
  if (input.actor.kind !== "agent" && input.actor.kind !== "member") return null;
  if (!isDatabaseConfigured() && !deps.sql) return null;

  const now = deps.now ?? new Date();
  const sql = deps.sql ?? (await getMarketSql());
  let boundary: ReadBoundary;
  if (input.actor.kind === "agent") {
    // The rights of the token as of this call, from the database (no cache). Without an entry: `kein` (E4 = V2).
    const rights = await (deps.rights ?? getAgentTokenRights)(tokenId!, workspaceId);
    boundary = readBoundaryFromRights(`agent:${tokenId}`, rights, cloudAreaOf, now);
  } else {
    boundary = unrestrictedReadBoundary(`member:${userId}`, now);
  }

  // The switch, the membership and the live cards in one read. The text is needed for Z2 only (the validity of a card is
  // in its own frontmatter); it never leaves this function.
  const rows = (await sql`
    select d.id, d.filename, d.markdown
    from bloom_documents d
    join bloom_workspaces w on w.id = d.workspace_id and w.semantic_search_enabled
    join bloom_workspace_members m on m.workspace_id = d.workspace_id and m.user_id = ${userId}
    where d.workspace_id = ${workspaceId} and d.deleted_at is null
  `) as unknown as Array<{ id: string; filename: string; markdown: string }>;

  const documentIds: string[] = [];
  const paths = new Map<string, { path: string; stale?: KnowledgeStaleMark }>();
  for (const row of rows) {
    if (!boundary.canRead(row.filename)) continue;
    const stale = knowledgeStaleMark(row.markdown ?? "", boundary.now);
    if (stale && !input.includeStale) continue;
    documentIds.push(row.id);
    paths.set(row.id, { path: row.filename, ...(stale ? { stale } : {}) });
  }
  if (documentIds.length === 0) return null;
  return { sql, workspaceId, userId, tokenId, modelId, vector, maxDistance, documentIds, perCard: input.perCard === true, paths };
}

/**
 * THE vector statement (F2). The restriction to the released set (`c.document_id = any(...)`, live card, workspace,
 * membership, token) sits below the sort by distance; the outer query only sorts, cuts and renames. The distance exists
 * inside this statement and is not selected out of it (F9). The minimum similarity (`(c.embedding <=> q) <= 1 - tau`) is a
 * condition of the same statement, so a chunk below it never becomes a node of the answer, and the best chunk of a node is
 * chosen among the chunks that pass it. With `perCard` the best chunk is chosen per card (`document_id`) instead of per node,
 * among the same chunks that pass, and again before the sort and the cut (#1312).
 */
function statement(p: Prepared) {
  const { sql } = p;
  const tokenJoin = p.tokenId
    ? sql`join bloom_access_tokens t on t.id = ${p.tokenId} and t.user_id = m.user_id and t.revoked_at is null
          and (t.expires_at is null or t.expires_at > now())
          and (t.workspace_ids is null or cardinality(t.workspace_ids) = 0 or d.workspace_id = any(t.workspace_ids))`
    : sql``;
  // The unit of "best chunk": a node (default) or a whole card. Both the `distinct on` keys and the sort under it follow it.
  const distinctOn = p.perCard ? sql`c.document_id` : sql`c.document_id, c.node_id`;
  const bestOrder = p.perCard ? sql`c.document_id, distance, c.node_id, c.chunk_no` : sql`c.document_id, c.node_id, distance, c.chunk_no`;
  return sql`
    select best.document_id, best.node_id, best.chunk_no, best.content_hash
    from (
      select distinct on (${distinctOn})
        c.document_id, d.filename, c.node_id, c.chunk_no, c.content_hash, c.embedding <=> ${p.vector}::vector as distance
      from bloom_embedding_chunks c
      join bloom_documents d on d.id = c.document_id and d.workspace_id = c.workspace_id
      join bloom_workspaces w on w.id = d.workspace_id
      join bloom_workspace_members m on m.workspace_id = d.workspace_id and m.user_id = ${p.userId}
      ${tokenJoin}
      where c.workspace_id = ${p.workspaceId}
        and c.model_id = ${p.modelId}
        and c.document_id = any(${p.documentIds}::uuid[])
        and d.deleted_at is null
        and w.semantic_search_enabled
        and (c.embedding <=> ${p.vector}::vector) <= ${p.maxDistance}::float8
      order by ${bestOrder}
    ) best
    order by best.distance, best.filename, best.node_id
    limit ${SEMANTIC_SEARCH_LIMIT}
  `;
}

/** A failure is logged without content: the name and the Postgres code only (an error text can carry the vector, F8). */
function logFailure(error: unknown) {
  const detail = error && typeof error === "object" ? error : {};
  const code = typeof (detail as { code?: unknown }).code === "string" ? (detail as { code: string }).code : "";
  const name = typeof (detail as { name?: unknown }).name === "string" ? (detail as { name: string }).name : "Error";
  console.error(`[BloomMD] semantic search failed (${name}${code ? ` ${code}` : ""})`);
}

/**
 * The nodes nearest to the question vector among the cards the actor may read now: at most `SEMANTIC_SEARCH_LIMIT`, one per
 * node (with `perCard`: one per card, its best node), best first. Blocked, empty, switched off and failed all answer `{ hits: [] }`.
 */
export async function semanticSearch(input: SemanticSearchInput, deps: SemanticSearchDeps = {}): Promise<SemanticSearchAnswer> {
  try {
    const prepared = await prepare(input, deps);
    if (!prepared) return EMPTY();
    const rows = (await statement(prepared)) as unknown as Array<{ document_id: string; node_id: string; chunk_no: number; content_hash: string }>;
    const hits: SemanticHit[] = [];
    for (const row of rows) {
      // Only ids of the released set can come back (the statement has restricted to them); a missing entry is a bug, not a hit.
      const known = prepared.paths.get(row.document_id);
      if (!known) return EMPTY();
      hits.push({ documentId: row.document_id, path: known.path, nodeId: row.node_id, chunkNo: Number(row.chunk_no), contentHash: row.content_hash, rank: hits.length + 1, ...(known.stale ? { stale: known.stale } : {}) });
    }
    return { hits };
  } catch (error) {
    logFailure(error);
    return EMPTY();
  }
}

/**
 * The plan of the vector statement for the same input, as the JSON of `explain (format json)`: for the test of F2 (filter
 * below the sort by distance). Null when `semanticSearch` would not ask the database at all.
 */
export async function explainSemanticSearch(input: SemanticSearchInput, deps: SemanticSearchDeps = {}): Promise<unknown | null> {
  const prepared = await prepare(input, deps);
  if (!prepared) return null;
  const rows = (await prepared.sql`explain (format json) ${statement(prepared)}`) as unknown as Array<Record<string, unknown>>;
  return rows[0]?.["QUERY PLAN"] ?? null;
}
