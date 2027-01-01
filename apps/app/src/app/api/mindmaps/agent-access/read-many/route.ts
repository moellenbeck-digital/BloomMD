import { NextResponse } from "next/server";
import { getApiRequestIdentity } from "../../../../../lib/auth";
import { PROPOSED_NOTICE, withOwnProposals } from "../../../../../lib/agent-own-proposals";
import { getMindmapStorage } from "../../../../../lib/mindmap-storage";
import { assertSameOriginForIdentity, readJsonBody } from "../../../../../lib/request-security";
import { workspaceErrorResponse } from "../../../../../lib/workspace-api";

/** At most this many maps per call; the client splits larger sets (#1364). */
const READ_MANY_MAX_PATHS = 100;
/** Longest path accepted; a longer one cannot be a map. */
const MAX_PATH_LENGTH = 500;
/** Without a bundled store read (folders), reads run in small groups: one call must not take a share of the pool for itself. */
const READ_GROUP = 10;
const MAX_BODY_BYTES = 64 * 1024;

/**
 * POST { paths: string[] } → the maps `GET /api/mindmaps/:filename` would return, in one call (#1364).
 *
 * Answer: `{ documents: Array<Document | null> }`, one entry per path, in the order asked. Every path goes through
 * the same storage and so the same read limit as the single read; a map the token may not read and a map that does
 * not exist (or cannot be read) are both `null` — byte for byte the same entry, so a caller cannot tell them apart.
 * Nothing but the maps leaves: no error text per path.
 *
 * This is a bundled read, not a search: the server does not look into the maps.
 */
export async function POST(request: Request) {
  const identity = await getApiRequestIdentity(request);
  if (!identity) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  let paths: string[];
  try {
    assertSameOriginForIdentity(request, identity);
    const body = await readJsonBody<{ paths?: unknown }>(request, MAX_BODY_BYTES);
    const given = body?.paths;
    if (!Array.isArray(given) || given.length === 0) return NextResponse.json({ error: "paths must be a non-empty array of map paths." }, { status: 400 });
    if (given.length > READ_MANY_MAX_PATHS) {
      return NextResponse.json({ error: `At most ${READ_MANY_MAX_PATHS} paths per call.`, code: "TOO_MANY_PATHS", max: READ_MANY_MAX_PATHS }, { status: 400 });
    }
    if (given.some((path) => typeof path !== "string" || path.length === 0 || path.length > MAX_PATH_LENGTH)) {
      return NextResponse.json({ error: "Every path must be a non-empty string." }, { status: 400 });
    }
    paths = given as string[];
  } catch (err) {
    return workspaceErrorResponse(err, "Maps could not be read.", request);
  }

  let store: Awaited<ReturnType<typeof getMindmapStorage>>;
  try {
    // A read, although it travels as POST: the storage is resolved as for a GET (an agent token reads, it never writes here).
    store = await getMindmapStorage(new Request(request.url, { method: "GET", headers: request.headers }), identity);
    // As in the single read: an agent token also gets its own open proposals, marked as not released (#1298).
    if (store.mode === "database") store = await withOwnProposals(store, identity, store.workspace?.id);
  } catch (err) {
    console.error("[BloomMD] Mindmap workspace resolution failed:", err instanceof Error ? err.name : "unknown");
    return workspaceErrorResponse(err, "Maps could not be read.");
  }

  const shape = (doc: Awaited<ReturnType<typeof store.read>>) => ({
    filePath: doc.filePath,
    frontmatter: doc.frontmatter,
    nodes: Object.fromEntries(doc.nodes),
    rootId: doc.rootId,
    preamble: doc.preamble ?? "",
    storage: doc.storage,
    ...(doc.storage?.proposed ? { proposed: true, proposalId: doc.storage.proposalId, notice: PROPOSED_NOTICE } : {}),
  });
  const documents: Array<Record<string, unknown> | null> = [];
  if (store.readMany) {
    // The cloud database: all names in one query, the read limit applied to each map as for the single read (#1364).
    try {
      for (const doc of await store.readMany(paths)) documents.push(doc ? shape(doc) : null);
    } catch (err) {
      console.error("[BloomMD] Mindmap bundled read failed:", err instanceof Error ? err.name : "unknown");
      return NextResponse.json({ error: "Maps could not be read." }, { status: 500 });
    }
  } else {
    for (let start = 0; start < paths.length; start += READ_GROUP) {
      const group = await Promise.all(paths.slice(start, start + READ_GROUP).map(async (path) => {
        try {
          return shape(await store.read(path));
        } catch {
          // Locked, missing, broken: one and the same answer.
          return null;
        }
      }));
      documents.push(...group);
    }
  }
  return NextResponse.json({ documents }, { headers: { "Cache-Control": "no-store" } });
}
