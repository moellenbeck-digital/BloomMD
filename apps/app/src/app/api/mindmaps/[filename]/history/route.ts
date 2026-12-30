import { NextResponse } from "next/server";
import { getApiRequestIdentity } from "../../../../../lib/auth";
import { isAgentTokenIdentity } from "../../../../../lib/agent-gate";
import { getMindmapStorage } from "../../../../../lib/mindmap-storage";
import { assertSameOriginForIdentity, readJsonBody } from "../../../../../lib/request-security";
import { isQuotaMutationError, quotaExceededResponse } from "../../../../../lib/account-quota";
import { restoreRoomThroughSyncServer, SyncMutationError, writeThroughSyncServer } from "../../../../../lib/sync-room-status";
import { workspaceErrorResponse } from "../../../../../lib/workspace-api";

interface RouteParams {
  params: Promise<{ filename: string }>;
}

/** The history is a feature for people: agent tokens have their own rights and change log. */
const AGENT_REFUSED = { error: "Agent tokens cannot use the version history.", code: "AGENT_TOKEN_FORBIDDEN" };

// GET /api/mindmaps/:filename/history → the versions saves replaced, newest first (local folder or cloud)
// GET /api/mindmaps/:filename/history?revisionId=… → { markdown } of one of them
export async function GET(request: Request, { params }: RouteParams) {
  const identity = await getApiRequestIdentity(request);
  if (!identity) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (isAgentTokenIdentity(identity)) return NextResponse.json(AGENT_REFUSED, { status: 403 });
  const { filename } = await params;

  let store: Awaited<ReturnType<typeof getMindmapStorage>>;
  try {
    store = await getMindmapStorage(request, identity);
  } catch (err) {
    return workspaceErrorResponse(err, "Mindmap not found.");
  }

  try {
    const revisionId = new URL(request.url).searchParams.get("revisionId");
    if (revisionId) {
      const markdown = await store.readRevision(filename, revisionId);
      return markdown === null
        ? NextResponse.json({ error: "Version not found." }, { status: 404 })
        : NextResponse.json({ markdown });
    }
    const current = await store.read(filename);
    const revisions = await store.history(filename);
    return NextResponse.json({
      source: store.mode === "database" ? "cloud" : "local",
      // Readers see the history of what they may read; restoring is a write.
      canRestore: store.mode === "database" ? store.workspace?.role !== "viewer" : true,
      version: current.storage?.version ?? null,
      revisions,
    });
  } catch (err) {
    console.error("[BloomMD] Mindmap history failed:", err instanceof Error ? err.name : "unknown");
    return NextResponse.json({ error: "Mindmap not found." }, { status: 404 });
  }
}

// POST /api/mindmaps/:filename/history { revisionId, expectedVersion? } → restore that version
export async function POST(request: Request, { params }: RouteParams) {
  const identity = await getApiRequestIdentity(request);
  if (!identity) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (isAgentTokenIdentity(identity)) return NextResponse.json(AGENT_REFUSED, { status: 403 });
  try {
    assertSameOriginForIdentity(request, identity);
    const { filename } = await params;
    const store = await getMindmapStorage(request, identity);
    const { revisionId, expectedVersion } = await readJsonBody<{ revisionId?: unknown; expectedVersion?: unknown }>(request, 16 * 1024);
    if (typeof revisionId !== "string" || !revisionId) return NextResponse.json({ error: "revisionId field is required" }, { status: 400 });
    if (expectedVersion !== undefined && !(Number.isInteger(expectedVersion) && (expectedVersion as number) >= 0)) {
      return NextResponse.json({ error: "expectedVersion must be a non-negative integer" }, { status: 400 });
    }
    const current = await store.read(filename);

    if (current.storage?.mode === "database") {
      if (!identity.userId) {
        return NextResponse.json({ error: "Cloud document sync requires an authenticated user.", code: "SYNC_MUTATION_UNAVAILABLE" }, { status: 503 });
      }
      if (store.workspace?.role === "viewer") {
        return NextResponse.json({ error: "This workspace is read-only.", code: "READ_ONLY" }, { status: 403 });
      }
      const markdown = await store.readRevision(filename, revisionId);
      if (markdown === null) return NextResponse.json({ error: "Version not found." }, { status: 404 });
      try {
        // The normal write path: the sync server checks the version, refuses an occupied room and
        // stores the version this replaces as a revision of its own.
        const saved = await writeThroughSyncServer(current.storage.documentId, {
          filename,
          markdown,
          workspaceId: current.storage.workspaceId,
          userId: identity.userId,
          expectedVersion: (expectedVersion as number | undefined) ?? current.storage.version,
        });
        return NextResponse.json({ filePath: saved.filePath, frontmatter: saved.frontmatter, storage: saved.storage });
      } catch (error) {
        if (error instanceof SyncMutationError && error.code === "VERSION_CONFLICT") {
          return NextResponse.json({ error: "Document changed on the server.", code: error.code }, { status: 409 });
        }
        if (isQuotaMutationError(error)) return quotaExceededResponse(request, error.details.usedBytes, error.details.limitBytes);
        console.warn("[BloomMD] Restoring a cloud version failed:", error instanceof Error ? error.name : "unknown");
        const code = error instanceof SyncMutationError ? error.code : "SYNC_MUTATION_UNAVAILABLE";
        return NextResponse.json({ error: "The version could not be restored through the sync server.", code }, { status: error instanceof SyncMutationError && error.status === 409 ? 409 : 503 });
      }
    }

    const markdown = await store.readRevision(filename, revisionId);
    let restore: Awaited<ReturnType<typeof store.restoreRevision>>;
    try {
      restore = await store.restoreRevision(filename, revisionId);
    } catch (error) {
      if (error instanceof Error && error.message === "BACKUP_NOT_FOUND") return NextResponse.json({ error: "Version not found." }, { status: 404 });
      throw error;
    }
    if (markdown !== null) {
      try {
        // A session that is still open holds the replaced state and would write it over the restored
        // file again: the room takes the restored version, and with it every client connected to it.
        // Without an open room there is nothing to tell and the restore stands.
        await restoreRoomThroughSyncServer(filename, { filename, markdown });
      } catch (error) {
        // A sync server that does not answer holds no room that could overwrite the file.
        if (error instanceof SyncMutationError) {
          // Code, HTTP status and the sync server's own message (a fixed text, never note content).
          console.warn("[BloomMD] The open session did not take the restored version:", error.code, `status=${error.status}`, error.message);
          // No half restore: the file and the history go back to what they were. The version the user
          // picked stays in the list and can be restored again; the rollback adds no entry of its own.
          try {
            await restore?.undo();
          } catch (rollbackError) {
            console.error("[BloomMD] The restore could not be rolled back:", rollbackError instanceof Error ? rollbackError.name : "unknown");
          }
          return NextResponse.json({ error: "The open session could not take the restored version.", code: error.code }, { status: 503 });
        }
        console.warn("[BloomMD] Sync server unreachable after a local restore:", error instanceof Error ? error.name : "unknown");
      }
    }
    await restore?.commit();
    const restored = await store.read(filename);
    return NextResponse.json({ filePath: restored.filePath, frontmatter: restored.frontmatter, storage: restored.storage });
  } catch (err) {
    return workspaceErrorResponse(err, "The version could not be restored.");
  }
}
