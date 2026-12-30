/**
 * Reciprocal Rank Fusion of the keyword list L and the semantic list S (ticket #695, W12-7; docs/SEMANTISCHE-SUCHE.md 3.3).
 *
 * Pure and deterministic: no database, no model, no clock. Only RANKS count, never the values behind them (the full-text
 * value 100/40/10 and the cosine are not comparable and need no normalisation):
 *
 *   score(n) = w_lex / (k + rank_L(n)) + w_sem / (k + rank_S(n))      (a term is left out when the node is not in that list)
 *
 * with `k = 60` (E3) and the weights 1 and 1 unless the caller sets others. The unit is the NODE (path + node id); a hit on
 * the map level (frontmatter) has `nodeId = ""`. Equal scores resolve the same way every time: the higher semantic rank
 * first (a node that is not in S comes after one that is), then the path ascending, then the node id ascending.
 *
 * Every fused node says how it was found (`foundBy`). The score itself stays inside this module's result for the tests; the
 * callers that show or hand on a hit leave it out, because nothing but the rank of a hit is shown (3.3, point 5).
 */

import type { KnowledgeStaleMark } from "./knowledge";

/** The constant of the fusion (E3). */
export const RRF_K = 60;

export type FoundBy = "lexikalisch" | "semantisch" | "beides";

/** A node as the two lists name it: the card path and the node id (`""` on the map level). */
export interface RankedNode {
  path: string;
  nodeId: string;
}

export interface FusionOptions {
  /** Weight of the keyword list; default 1. */
  wLex?: number;
  /** Weight of the semantic list; default 1. */
  wSem?: number;
  /** Constant of the fusion; default `RRF_K` (60). Changing it needs a new decision. */
  k?: number;
}

export interface FusedNode extends RankedNode {
  /** 1 = best. */
  rank: number;
  foundBy: FoundBy;
  /** The RRF score. For tests and ordering only; do not show it. */
  score: number;
  /** 1-based rank in the keyword list, absent when the node is not in it. */
  lexRank?: number;
  /** 1-based rank in the semantic list, absent when the node is not in it. */
  semRank?: number;
}

function weight(value: number | undefined, name: string): number {
  const weight = value ?? 1;
  if (typeof weight !== "number" || !Number.isFinite(weight) || weight < 0) throw new RangeError(`${name} must be a finite number, 0 or more.`);
  return weight;
}

const nodeKey = (node: RankedNode) => `${node.path}\u0000${node.nodeId}`;

/** A plain code-unit order, independent of the locale (like `workspace-search.ts`): the same on every machine. */
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Fuses two ranked lists, best first. A node that occurs twice in one list counts with its best (first) place only.
 * Returns every node of either list, best first, with its final `rank`.
 */
export function reciprocalRankFusion(lexical: readonly RankedNode[], semantic: readonly RankedNode[], options: FusionOptions = {}): FusedNode[] {
  const wLex = weight(options.wLex, "wLex");
  const wSem = weight(options.wSem, "wSem");
  const k = options.k ?? RRF_K;
  if (typeof k !== "number" || !Number.isFinite(k) || k < 0) throw new RangeError("k must be a finite number, 0 or more.");

  const nodes = new Map<string, { path: string; nodeId: string; lexRank?: number; semRank?: number }>();
  const place = (list: readonly RankedNode[], field: "lexRank" | "semRank") => {
    let rank = 0;
    for (const node of list) {
      const key = nodeKey(node);
      const entry = nodes.get(key) ?? { path: node.path, nodeId: node.nodeId };
      // A repeated node does not take a second place: its first occurrence stays.
      if (entry[field] === undefined) {
        rank += 1;
        entry[field] = rank;
      }
      nodes.set(key, entry);
    }
  };
  place(lexical, "lexRank");
  place(semantic, "semRank");

  const fused = [...nodes.values()].map((entry) => {
    const score = (entry.lexRank === undefined ? 0 : wLex / (k + entry.lexRank)) + (entry.semRank === undefined ? 0 : wSem / (k + entry.semRank));
    const foundBy: FoundBy = entry.lexRank !== undefined && entry.semRank !== undefined ? "beides" : entry.lexRank !== undefined ? "lexikalisch" : "semantisch";
    return { ...entry, score, foundBy };
  });
  fused.sort(
    (a, b) =>
      b.score - a.score ||
      (a.semRank ?? Number.POSITIVE_INFINITY) - (b.semRank ?? Number.POSITIVE_INFINITY) ||
      compare(a.path, b.path) ||
      compare(a.nodeId, b.nodeId),
  );
  return fused.map((entry, index) => ({ ...entry, rank: index + 1 }));
}

/** The search modes of `bloommd_search` and the CLI (#695). `keyword` is the one that has always been there. */
export const SEARCH_MODES = ["keyword", "semantic", "hybrid"] as const;
export type SearchMode = (typeof SEARCH_MODES)[number];

/** The hint that comes with `hybrid` and `semantic` when there is no semantic side (vault, switch off, no embedding, no tau). */
export const SEMANTIC_NOT_AVAILABLE_HINT = "semantisch nicht verfügbar";

/**
 * One node of the semantic list S as the backend returns it, best first. It names the chunk and the hash the index stored
 * for it, so the citation path can check them against the living card; never a similarity value.
 */
export interface SemanticBackendHit {
  path: string;
  nodeId: string;
  chunkNo: number;
  contentHash: string;
  /** Only with `includeStale`, only on a card that is Z2 (as the index saw it). */
  stale?: KnowledgeStaleMark;
}

export interface SemanticBackendAnswer {
  /** False: there is no semantic side for this caller (no embedding, no tau, the workspace switch is off, a fault). */
  available: boolean;
  /** The model that embedded the question; the hash of a chunk binds it. */
  modelId: string;
  hits: SemanticBackendHit[];
}

/**
 * The semantic side as the knowledge service uses it: the question goes in as text, the embedding and the vector query
 * stay behind it (the embedding comes from outside, #695; the query is `semanticSearch`, #694). It answers for ONE actor
 * and workspace and never throws what it knows about a card; a fault is `available: false`.
 */
export interface SemanticBackend {
  /** `perCard` (#1312): one hit per card (its best chunk) instead of one per node; the cut then counts cards. Not set: per node. */
  search(query: string, options: { includeStale: boolean; perCard?: boolean }): Promise<SemanticBackendAnswer>;
}
