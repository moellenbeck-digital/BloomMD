import { NextResponse } from "next/server";
import { getApiRequestIdentity, type ApiRequestIdentity } from "../../../../../lib/auth";
import { createNodeComment, listNodeComments, normalizeUuid } from "../../../../../lib/db";
import { assertRateLimit, assertSameOriginForIdentity, readJsonBody } from "../../../../../lib/request-security";
import { workspaceErrorResponse } from "../../../../../lib/workspace-api";

interface RouteParams {
  params: Promise<{ workspaceId: string }>;
}

/**
 * Comments on one node of a cloud map (#469). People only: a session is required, agent tokens are refused (agents get
 * their own way in a later step). Any member of the workspace may read and write; a non-member gets 404.
 */
type Caller = { error: NextResponse; identity?: undefined; userId?: undefined } | { error?: undefined; identity: ApiRequestIdentity; userId: string };

async function sessionUser(request: Request): Promise<Caller> {
  const identity = await getApiRequestIdentity(request);
  const userId = normalizeUuid(identity?.userId);
  if (!identity || !userId) return { error: NextResponse.json({ error: "A cloud session is required." }, { status: 401 }) };
  if (identity.authKind !== "session") return { error: NextResponse.json({ error: "Only workspace members signed in with a session can use comments." }, { status: 403 }) };
  return { identity, userId };
}

/** GET ?file=<map>&node=<bloommd:id> → { comments } oldest first. */
export async function GET(request: Request, { params }: RouteParams) {
  const caller = await sessionUser(request);
  if (caller.error) return caller.error;
  const { workspaceId } = await params;
  try {
    const search = new URL(request.url).searchParams;
    const comments = await listNodeComments({ userId: caller.userId, workspaceId, filename: search.get("file") ?? "", nodeId: search.get("node") ?? "" });
    return NextResponse.json({ comments });
  } catch (error) {
    return workspaceErrorResponse(error, "Comments could not be loaded.", request);
  }
}

/** POST { file, node, body, parent? } → 201 { comment }. `parent` is the id of the comment that is answered (a reply). */
export async function POST(request: Request, { params }: RouteParams) {
  const caller = await sessionUser(request);
  if (caller.error) return caller.error;
  const { workspaceId } = await params;
  try {
    assertSameOriginForIdentity(request, caller.identity);
    await assertRateLimit(request, { action: "node-comment", identifier: caller.identity.email ?? caller.userId, limit: 60, windowMs: 10 * 60 * 1000 });
    const body = await readJsonBody<{ file?: unknown; node?: unknown; body?: unknown; parent?: unknown }>(request, 32 * 1024);
    const comment = await createNodeComment({
      userId: caller.userId,
      workspaceId,
      filename: typeof body.file === "string" ? body.file : "",
      nodeId: typeof body.node === "string" ? body.node : "",
      body: typeof body.body === "string" ? body.body : "",
      ...(body.parent === undefined || body.parent === null ? {} : { parentId: typeof body.parent === "string" ? body.parent : "" }),
    });
    return NextResponse.json({ comment }, { status: 201 });
  } catch (error) {
    return workspaceErrorResponse(error, "Comment could not be saved.", request);
  }
}
