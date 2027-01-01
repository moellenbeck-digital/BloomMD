/**
 * The semantic side of `bloommd_search` (#695, W12-7; docs/SEMANTISCHE-SUCHE.md 3.1, steps 4 and 5): the question goes in as
 * text, the nodes nearest to it among the cards the actor may read come out. It joins three things that live elsewhere:
 *
 * - the embedding of the question, passed in from outside as a function `(text) => { modelId, vector }` (there is no
 *   embedding service yet, W12-4/#692; this file builds no provider),
 * - the minimum similarity tau (`semanticMinSimilarity()`, calibrated in W12-9; without it there is no semantic side),
 * - `semanticSearch` (#694), which does the rights, the vector query and the cut.
 *
 * It answers for ONE actor and workspace. "No semantic side" (`available: false`) is what a caller without an embedding, without
 * tau, outside the workspace, with the workspace switch off or with a fault gets: the keyword search then goes on alone and says
 * so. Nothing of a question, a vector or a card is logged here (F8).
 */
import type { SemanticBackend, SemanticBackendAnswer } from "@bloommd/core/hybrid-ranking";
import { isAgentTokenIdentity } from "./agent-gate";
import type { ApiRequestIdentity } from "./auth";
import { getMarketSql, normalizeUuid } from "./db";
import { semanticMinSimilarity, semanticSearch, type SemanticSearchActor, type SemanticSearchDeps } from "./semantic-search";

/** Embeds a question: the vector and the id of the model that made it. */
export type QuestionEmbedder = (text: string) => Promise<{ modelId: string; vector: readonly number[] }>;

export interface SemanticBackendConfig {
  workspaceId: string;
  /**
   * Who asks, as the request authenticated them. The actor is derived from it here and nowhere else
   * (`semanticActorFromIdentity`): there is no way to hand in an actor from outside, so an agent token can never search as a member.
   */
  identity: ApiRequestIdentity;
  /** The embedding of the question. Not given: there is no semantic side. */
  embed?: QuestionEmbedder | null;
  /** tau; `undefined` reads the setting, `null` is "not set". Not set: there is no semantic side. */
  minSimilarity?: number | null;
}

/**
 * The actor of a request, derived from its identity only: an agent token is an agent (bound to its token, so its rights entry
 * decides, none = `kein`), everyone else with a user is a member. No user, or an agent token that cannot be tied to its
 * token and user (a token with an agent name but without token id or user id), gives null: then there is no semantic side.
 */
export function semanticActorFromIdentity(identity: ApiRequestIdentity | null | undefined): SemanticSearchActor | null {
  if (!identity) return null;
  if (isAgentTokenIdentity(identity)) return { kind: "agent", userId: identity.userId, tokenId: identity.tokenId };
  // Fail closed: a token that says it is an agent but is incomplete must never fall through to the unrestricted member boundary.
  if (identity.authKind === "access-token" && identity.agentName) return null;
  return identity.userId ? { kind: "member", userId: identity.userId } : null;
}

const UNAVAILABLE: SemanticBackendAnswer = { available: false, modelId: "", hits: [] };

/** Is the semantic search switched on for the workspace the actor belongs to? (The switch is no secret from a member.) */
async function switchedOn(config: SemanticBackendConfig, actor: SemanticSearchActor, deps: SemanticSearchDeps): Promise<boolean> {
  const workspaceId = normalizeUuid(config.workspaceId);
  const userId = normalizeUuid(actor.userId);
  if (!workspaceId || !userId) return false;
  const sql = deps.sql ?? (await getMarketSql());
  const rows = (await sql`
    select 1 as on_
    from bloom_workspaces w
    join bloom_workspace_members m on m.workspace_id = w.id and m.user_id = ${userId}
    where w.id = ${workspaceId} and w.semantic_search_enabled
  `) as unknown as unknown[];
  return rows.length > 0;
}

export function createSemanticBackend(config: SemanticBackendConfig, deps: SemanticSearchDeps = {}): SemanticBackend {
  return {
    async search(query, options) {
      try {
        const actor = semanticActorFromIdentity(config.identity);
        if (!actor) return UNAVAILABLE;
        const minSimilarity = config.minSimilarity === undefined ? semanticMinSimilarity() : config.minSimilarity;
        if (!config.embed || typeof minSimilarity !== "number" || !Number.isFinite(minSimilarity) || minSimilarity < -1 || minSimilarity > 1 || !query.trim()) return UNAVAILABLE;
        if (!(await switchedOn(config, actor, deps))) return UNAVAILABLE;
        const question = await config.embed(query);
        if (!question || typeof question.modelId !== "string" || !question.modelId.trim() || !Array.isArray(question.vector)) return UNAVAILABLE;
        const answer = await semanticSearch(
          { workspaceId: config.workspaceId, actor, vector: question.vector, modelId: question.modelId, minSimilarity, includeStale: options.includeStale, perCard: options.perCard === true },
          deps,
        );
        return {
          available: true,
          modelId: question.modelId.trim(),
          hits: answer.hits.map(({ path, nodeId, chunkNo, contentHash, stale }) => ({ path, nodeId, chunkNo, contentHash, ...(stale ? { stale } : {}) })),
        };
      } catch {
        // The embedding failed, the database is gone, ...: no semantic side. The text of an error can carry the question; it is not kept.
        return UNAVAILABLE;
      }
    },
  };
}
