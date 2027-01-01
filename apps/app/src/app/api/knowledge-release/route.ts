import { parseFile, serializeForTransport } from "@bloommd/core/parser";
import { NextResponse } from "next/server";
import { getApiRequestIdentity, type ApiRequestIdentity } from "../../../lib/auth";
import { decideHumanRelease, releaseHuman, releaseQueue, releaseStatus, type ReleaseAction, type ReleaseFiles } from "../../../lib/knowledge-release";
import { getMindmapStorage, type MindmapStorage } from "../../../lib/mindmap-storage";
import { assertSameOriginForIdentity, readJsonBody, RequestSecurityError } from "../../../lib/request-security";
import { SyncMutationError, writeThroughSyncServer } from "../../../lib/sync-room-status";
import { workspaceErrorResponse } from "../../../lib/workspace-api";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "private, no-store" };
const ACTIONS = new Set<string>(["freigeben", "ablehnen", "beantragen"]);

/** The maps of the workspace as the agents read them (with heading ids): the hash of a release is taken over this text. */
function filesOf(storage: MindmapStorage): ReleaseFiles {
  return {
    list: async () => (await storage.list()).map((entry) => ({ filename: entry.filename })),
    read: async (filename) => {
      try {
        return serializeForTransport(await storage.read(filename));
      } catch {
        return null;
      }
    },
  };
}

function today(): string {
  return new Date().toISOString().slice(0, 10);
}

async function open(request: Request): Promise<{ identity: ApiRequestIdentity; storage: MindmapStorage } | Response> {
  const identity = await getApiRequestIdentity(request);
  if (!identity) return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers: NO_STORE });
  // The release by a person: tokens (agents have the CLI and the MCP tools) and the instance key never get here.
  if (!releaseHuman(identity)) return NextResponse.json({ error: "Only people release knowledge maps here.", code: "nur_menschen" }, { status: 403, headers: NO_STORE });
  try {
    return { identity, storage: await getMindmapStorage(request, identity) };
  } catch (error) {
    console.error("[BloomMD] Release: workspace resolution failed:", error instanceof Error ? error.name : "unknown");
    return workspaceErrorResponse(error, "Knowledge maps could not be loaded.");
  }
}

/**
 * GET ?area=Learnings/dev-team → the maps that wait for their release in the area and below, each with whether the signed-in person may release it.
 * GET ?filename=<map> → the release state of that one map (for the button on the map itself) with the same answer on who may release.
 */
export async function GET(request: Request) {
  const opened = await open(request);
  if (opened instanceof Response) return opened;
  const human = releaseHuman(opened.identity)!;
  try {
    const params = new URL(request.url).searchParams;
    const filename = params.get("filename");
    if (filename) {
      const status = await releaseStatus(filesOf(opened.storage), filename, human);
      if (!status) return NextResponse.json({ error: "Map not found." }, { status: 404, headers: NO_STORE });
      return NextResponse.json(status, { headers: NO_STORE });
    }
    const area = params.get("area") ?? "";
    return NextResponse.json(await releaseQueue(filesOf(opened.storage), area, human), { headers: NO_STORE });
  } catch (error) {
    console.error("[BloomMD] Release queue could not be read:", error instanceof Error ? error.message : "unknown");
    return NextResponse.json({ error: "The list could not be read." }, { status: 500, headers: NO_STORE });
  }
}

/**
 * POST { filename, action: "freigeben" | "ablehnen" | "beantragen" } → the person releases, rejects or requests the release of a map.
 * The refusal of the rule comes back with its code (`selbstfreigabe`, `kein_pruefer`, …) and leaves the map as it is.
 */
export async function POST(request: Request) {
  const opened = await open(request);
  if (opened instanceof Response) return opened;
  const { identity, storage } = opened;
  const human = releaseHuman(identity)!;
  try {
    assertSameOriginForIdentity(request, identity);
    const body = await readJsonBody<{ filename?: unknown; action?: unknown }>(request, 16 * 1024);
    if (typeof body.filename !== "string" || !body.filename || typeof body.action !== "string" || !ACTIONS.has(body.action)) {
      return NextResponse.json({ error: "filename and action (freigeben, ablehnen or beantragen) are required.", code: "INVALID_RELEASE" }, { status: 400, headers: NO_STORE });
    }
    const decision = await decideHumanRelease(filesOf(storage), body.filename, body.action as ReleaseAction, human, today());
    if (!decision.ok) return NextResponse.json({ ok: false, code: decision.code, error: decision.message }, { status: decision.status, headers: NO_STORE });
    if (decision.unchanged) return NextResponse.json({ ok: true, filename: body.filename, freigabe: decision.freigabe, unchanged: true }, { headers: NO_STORE });

    const current = await storage.read(body.filename);
    if (current.storage?.mode === "database") {
      if (!identity.userId) return NextResponse.json({ error: "Cloud document sync requires an authenticated user.", code: "SYNC_MUTATION_UNAVAILABLE" }, { status: 503, headers: NO_STORE });
      try {
        await writeThroughSyncServer(current.storage.documentId, {
          filename: body.filename,
          markdown: decision.markdown,
          workspaceId: current.storage.workspaceId,
          userId: identity.userId,
          expectedVersion: current.storage.version,
        });
      } catch (error) {
        if (error instanceof SyncMutationError && error.code === "VERSION_CONFLICT") {
          return NextResponse.json({ error: "The map changed meanwhile. Reload the list.", code: "VERSION_CONFLICT" }, { status: 409, headers: NO_STORE });
        }
        console.warn("[BloomMD] Release: sync-server save failed:", error instanceof Error ? error.name : "unknown");
        const code = error instanceof SyncMutationError ? error.code : "SYNC_MUTATION_UNAVAILABLE";
        return NextResponse.json({ error: "The map could not be saved through the sync server.", code }, { status: 503, headers: NO_STORE });
      }
    } else {
      const doc = parseFile(body.filename, decision.markdown);
      doc.storage = current.storage;
      await storage.write(doc);
    }
    return NextResponse.json({ ok: true, filename: body.filename, freigabe: decision.freigabe, by: human.display }, { headers: NO_STORE });
  } catch (error) {
    if (error instanceof RequestSecurityError) return NextResponse.json({ error: error.message }, { status: error.status, headers: NO_STORE });
    console.error("[BloomMD] Release failed:", error instanceof Error ? error.message : "unknown");
    return NextResponse.json({ error: "The release could not be saved." }, { status: 500, headers: NO_STORE });
  }
}
