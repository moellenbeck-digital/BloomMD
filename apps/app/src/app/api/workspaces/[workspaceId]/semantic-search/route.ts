import { NextResponse } from "next/server";
import { embeddingProviderFromEnv } from "@bloommd/core/embedding";
import { getApiRequestIdentity } from "../../../../../lib/auth";
import { getWorkspaceForUser, normalizeUuid } from "../../../../../lib/db";
import { assertRateLimit, assertSameOriginForIdentity, readJsonBody } from "../../../../../lib/request-security";
import { createSemanticBackend, type QuestionEmbedder } from "../../../../../lib/semantic-backend";
import { semanticMinSimilarity } from "../../../../../lib/semantic-search";
import { workspaceForIdentity } from "../../../../../lib/token-workspace";
import { workspaceErrorResponse } from "../../../../../lib/workspace-api";

interface RouteParams {
  params: Promise<{ workspaceId: string }>;
}

/** The workspace segment of a caller that does not know the id (the CLI without `--workspace`): the one the token or the account works in. */
const CURRENT_WORKSPACE = "current";

/** The embedder of the question from `BLOOMMD_EMBEDDING_URL`; null when the service is not configured (or configured wrongly): no semantic side. */
function questionEmbedder(): QuestionEmbedder | null {
  try {
    const built = embeddingProviderFromEnv(process.env);
    if (!built.ok) return null;
    const { provider } = built;
    return async (text) => {
      const [vector] = await provider.embed([text]);
      if (!vector) throw new Error("no vector");
      return { modelId: provider.modelId, vector };
    };
  } catch {
    return null;
  }
}

/**
 * POST { query, includeStale?, perCard? } → the semantic side of `bloommd_search` (#805, W12-15; docs/SEMANTISCHE-SUCHE.md 3.1): the cards nearest to
 * the question among the cards the caller may read, one hit per card with its best section (#1312), as `SemanticBackendAnswer` (`available`, `modelId`, `hits`; no text, no similarity).
 * `perCard` (default true) is `false` only for the cloud client of the hybrid search, which fuses nodes (docs/SEMANTISCHE-SUCHE.md 3.1) and so needs one hit per node.
 * The caller is whoever the request authenticates (a person, or an agent token with its rights; `createSemanticBackend` derives the
 * actor from the identity and nothing else). The switch of the workspace (#801), the embedding service and tau decide whether there is a
 * semantic side: if not, the answer is `available: false` with status 200 (the caller then says so and goes on with the keyword hits).
 * The question is never logged and never part of an error.
 */
export async function POST(request: Request, { params }: RouteParams) {
  const identity = await getApiRequestIdentity(request);
  const userId = normalizeUuid(identity?.userId);
  if (!identity || !userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  try {
    assertSameOriginForIdentity(request, identity);
    await assertRateLimit(request, { action: "semantic-search", identifier: identity.email ?? userId, limit: 120, windowMs: 60 * 1000 });
    const body = await readJsonBody<{ query?: unknown; includeStale?: unknown; perCard?: unknown }>(request, 16 * 1024);
    if (typeof body.query !== "string" || !body.query.trim()) return NextResponse.json({ error: "query is required." }, { status: 400 });
    const segment = (await params).workspaceId;
    const workspace = await getWorkspaceForUser(userId, workspaceForIdentity(identity, segment === CURRENT_WORKSPACE ? undefined : segment));
    const answer = await createSemanticBackend({ workspaceId: workspace.id, identity, embed: questionEmbedder(), minSimilarity: semanticMinSimilarity() }).search(body.query, {
      includeStale: body.includeStale === true,
      // One hit per card is the answer of the endpoint; only the semantic side of the hybrid search (RRF over nodes) asks for `perCard: false`.
      perCard: body.perCard !== false,
    });
    return NextResponse.json(answer, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return workspaceErrorResponse(error, "The semantic search could not be run.", request);
  }
}
