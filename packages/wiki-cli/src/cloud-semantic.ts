/**
 * The semantic side of `agent search --mode semantic|hybrid` and `bloommd_search` for a cloud workspace (#805, W12-15;
 * docs/SEMANTISCHE-SUCHE.md 3.1): a thin client of `POST /api/workspaces/<id>/semantic-search`. The embedding of the question, the
 * workspace switch, tau and the rights (the actor comes from the token, E4 = V2) all stay on the server; this side holds no database
 * access and no rights of its own. `KnowledgeService` quotes the hits from the living card as always (W11-2, #695).
 *
 * It never throws: a server that cannot be reached, answers with an error, answers with something that is not a `SemanticBackendAnswer`,
 * or no token is "no semantic side" (`available: false`), and `KnowledgeService` then says so and goes on with the keyword hits.
 * The question travels in the body of the request and is not kept anywhere here, not in an error either.
 */
import type { SemanticBackend, SemanticBackendAnswer, SemanticBackendHit } from "@bloommd/core/hybrid-ranking";
import { cloudRequest, type CloudOptions } from "./cloud-agent";

const UNAVAILABLE: SemanticBackendAnswer = { available: false, modelId: "", hits: [] };

/** The workspace segment when `--workspace` is not given: the server takes the one the token (or the account) works in. */
const CURRENT_WORKSPACE = "current";

/** Time limit of the call; the server waits up to 30 s for the embedding service by itself. */
export const CLOUD_SEMANTIC_TIMEOUT_MS = 40_000;

function validHit(value: unknown): value is SemanticBackendHit {
  if (!value || typeof value !== "object") return false;
  const hit = value as Record<string, unknown>;
  return typeof hit.path === "string" && typeof hit.nodeId === "string" && Number.isInteger(hit.chunkNo) && typeof hit.contentHash === "string" && (hit.stale === undefined || (typeof hit.stale === "object" && hit.stale !== null));
}

/** The answer of the route, or null when it is not one. Only the known fields are taken over. */
function parseAnswer(body: unknown): SemanticBackendAnswer | null {
  if (!body || typeof body !== "object") return null;
  const { available, modelId, hits } = body as Record<string, unknown>;
  if (typeof available !== "boolean" || typeof modelId !== "string" || !Array.isArray(hits) || !hits.every(validHit)) return null;
  return { available, modelId, hits: hits.map(({ path, nodeId, chunkNo, contentHash, stale }) => ({ path, nodeId, chunkNo, contentHash, ...(stale ? { stale } : {}) })) };
}

export function createCloudSemanticBackend(options: CloudOptions & { timeoutMs?: number }): SemanticBackend {
  return {
    async search(query, { includeStale }) {
      try {
        const workspace = options.workspaceId ? encodeURIComponent(options.workspaceId) : CURRENT_WORKSPACE;
        const response = await cloudRequest(options, `/api/workspaces/${workspace}/semantic-search`, {
          method: "POST",
          // The knowledge service fuses nodes (hybrid, RRF) and cites a node: it asks for one hit per node, not per card (#1312).
          body: JSON.stringify({ query, includeStale, perCard: false }),
          signal: AbortSignal.timeout(options.timeoutMs ?? CLOUD_SEMANTIC_TIMEOUT_MS),
        });
        if (!response.ok) return UNAVAILABLE;
        return parseAnswer(await response.json()) ?? UNAVAILABLE;
      } catch {
        // Not reachable, timeout, no token, no JSON: no semantic side. The text of an error could carry the question; it is dropped.
        return UNAVAILABLE;
      }
    },
  };
}
