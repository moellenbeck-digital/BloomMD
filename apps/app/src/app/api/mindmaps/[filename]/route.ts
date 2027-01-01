import { contentRevision } from "@bloommd/core";
import { parseFile, serializeForTransport, serializeToMarkdown } from "@bloommd/core/parser";
import { cloudFilenameFromPath } from "@bloommd/core/agent-ledger";
import { sanitizeMarkdownFilename } from "@bloommd/core/paths";
import type { MindMapNode } from "@bloommd/core/types";
import { workspaceLoadIssue } from "@bloommd/core/browser";
import { NextResponse } from "next/server";
import { getApiRequestIdentity } from "../../../../lib/auth";
import { auditAgentWrite } from "../../../../lib/agent-audit";
import { agentGuardRefusal, agentReviewersRefusal, carriesReviewerList, guardAgentMarkdown, reviewersDiffer } from "../../../../lib/agent-write-guard";
import { agentProposalResponse, logAgentChange } from "../../../../lib/agent-access";
import { agentGate, agentNoAccessResponse, agentReadOnlyResponse, agentWriteRequiredResponse, readAgentMeta, type AgentChangeMeta } from "../../../../lib/agent-gate";
import { getMindmapStorage } from "../../../../lib/mindmap-storage";
import { PROPOSED_NOTICE, withOwnProposals } from "../../../../lib/agent-own-proposals";
import { assertSameOriginForIdentity, readJsonBody, readTextBody, RequestSecurityError } from "../../../../lib/request-security";
import { isQuotaMutationError, quotaExceededResponse } from "../../../../lib/account-quota";
import {
  deleteThroughSyncServer,
  renameThroughSyncServer,
  SyncMutationError,
  writeThroughSyncServer,
} from "../../../../lib/sync-room-status";
import { workspaceErrorResponse } from "../../../../lib/workspace-api";

function serializeNodes(nodes: Map<string, MindMapNode>) {
  return Object.fromEntries(nodes);
}

/** What an agent says about a delete (the body is optional for DELETE): { agentMeta: { source, reason, … } }. */
async function readOptionalAgentMeta(request: Request): Promise<AgentChangeMeta> {
  const text = (await readTextBody(request, 16 * 1024)).trim();
  if (!text) return {};
  try {
    return readAgentMeta((JSON.parse(text) as { agentMeta?: unknown } | null)?.agentMeta);
  } catch {
    throw new RequestSecurityError("Invalid JSON body.", 400);
  }
}

function readOnlyResponse() {
  return NextResponse.json({ error: "This map is read-only for your access.", code: "READ_ONLY" }, { status: 403 });
}

/** Names the file and the reason, without parser snippets or absolute paths (#1261). */
function invalidYamlResponse(filename: string, error: unknown) {
  if (!(error instanceof Error) || error.name !== "YAMLException") return null;
  return NextResponse.json(
    { error: `${filename}: the YAML header is invalid. The file stays unchanged.`, code: "INVALID_YAML", loadIssue: workspaceLoadIssue(filename, error) },
    { status: 422 },
  );
}

interface RouteParams {
  params: Promise<{ filename: string }>;
}

// GET /api/mindmaps/:filename → read mindmap as JSON tree
// GET /api/mindmaps/:filename?format=markdown → the same map as raw Markdown with front matter (text/markdown)
export async function GET(request: Request, { params }: RouteParams) {
  const identity = await getApiRequestIdentity(request);
  if (!identity) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const { filename } = await params;
  const format = new URL(request.url).searchParams.get("format");
  if (format !== null && format !== "markdown" && format !== "json") {
    return NextResponse.json({ error: `Unknown format "${format.slice(0, 40)}". Use format=markdown or leave it out for JSON.`, code: "UNKNOWN_FORMAT" }, { status: 400 });
  }

  let store: Awaited<ReturnType<typeof getMindmapStorage>>;
  try {
    store = await getMindmapStorage(request, identity);
    // An agent token can also read its own open proposal, marked as not released (#1298); only this read, writes use the plain storage.
    if (store.mode === "database") store = await withOwnProposals(store, identity, store.workspace?.id);
  } catch (err) {
    console.error("[BloomMD] Mindmap workspace resolution failed:", err instanceof Error ? err.name : "unknown");
    return workspaceErrorResponse(err, "Mindmap not found.");
  }

  try {
    const doc = await store.read(filename);
    // Same read, same rights, same 404: only the shape of the answer differs. User-facing Markdown carries no node ids.
    if (format === "markdown") {
      return new Response(serializeToMarkdown(doc), { headers: { "Content-Type": "text/markdown; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", ...(doc.storage?.proposed ? { "X-BloomMD-Proposed": "true" } : {}) } });
    }
    return NextResponse.json({
      filePath: doc.filePath,
      frontmatter: doc.frontmatter,
      nodes: serializeNodes(doc.nodes),
      rootId: doc.rootId,
      preamble: doc.preamble ?? "",
      storage: doc.storage,
      ...(doc.storage?.proposed ? { proposed: true, proposalId: doc.storage.proposalId, notice: PROPOSED_NOTICE } : {}),
      ...(doc.storage ? {} : { fileRevision: contentRevision(serializeToMarkdown(doc)) }),
    });
  } catch (err) {
    console.error("[BloomMD] Mindmap read failed:", err instanceof Error ? err.name : "unknown");
    return invalidYamlResponse(filename, err) ?? NextResponse.json({ error: "Mindmap not found." }, { status: 404 });
  }
}

// PUT /api/mindmaps/:filename → overwrite mindmap with markdown body
export async function PUT(request: Request, { params }: RouteParams) {
  const identity = await getApiRequestIdentity(request);
  if (!identity) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  try {
    assertSameOriginForIdentity(request, identity);
    const { filename } = await params;
    // A workspace the caller cannot resolve is answered like in GET (404, no hint whether it exists), not as a failed save.
    let store: Awaited<ReturnType<typeof getMindmapStorage>>;
    try {
      store = await getMindmapStorage(request, identity);
    } catch (err) {
      console.error("[BloomMD] Mindmap workspace resolution failed:", err instanceof Error ? err.name : "unknown");
      return workspaceErrorResponse(err, "Mindmap not found.");
    }
    const { markdown, expectedVersion, baseRevisions, overwrite, agentMeta } = await readJsonBody<{ markdown?: string; expectedVersion?: number; baseRevisions?: unknown; overwrite?: boolean; agentMeta?: unknown }>(request, 11 * 1024 * 1024);
    if (!markdown) return NextResponse.json({ error: "markdown field is required" }, { status: 400 });
    let current: Awaited<ReturnType<typeof store.read>>;
    try {
      current = await store.read(filename);
    } catch (err) {
      const invalid = invalidYamlResponse(filename, err);
      if (invalid) return invalid;
      throw err;
    }
    if (current.storage?.mode === "database") {
      if (!identity.userId) {
        return NextResponse.json({ error: "Cloud document sync requires an authenticated user.", code: "SYNC_MUTATION_UNAVAILABLE" }, { status: 503 });
      }
      // Agent tokens save only within their rights; the stored file name decides the area.
      const gate = await agentGate(identity, current.storage.workspaceId, current.filePath);
      const meta = readAgentMeta(agentMeta);
      // The read limit hides such a map before this point; if it ever fails, `kein` must not fall through to a write.
      if (gate?.access === "kein") throw new Error("Document not found.");
      if (gate?.access === "read") return agentReadOnlyResponse(gate);
      // An agent token cannot keep or set the release by sending the frontmatter itself (#636).
      let content = markdown;
      if (gate) {
        const guarded = await guardAgentMarkdown(gate, { before: serializeForTransport(current), markdown, mayDecide: true });
        if (!guarded.ok) return agentGuardRefusal(guarded);
        content = guarded.markdown;
      }
      const version = overwrite ? current.storage.version : expectedVersion ?? current.storage.version;
      if (gate?.access === "propose") {
        return agentProposalResponse(gate, { markdown: content, baseVersion: version, defaultSummary: "Map replaced", meta, defaultTool: "api:update" });
      }
      // The guard judged exactly the version read above: an agent write never lands on a newer one.
      if (gate && version !== current.storage.version) throw new Error("VERSION_CONFLICT");
      // A viewer (or a read token) must not reach the sync server: it would open a room whose save fails (#926).
      if (store.workspace?.role === "viewer" || identity.tokenScope === "read") return readOnlyResponse();
      try {
        const saved = await writeThroughSyncServer(current.storage.documentId, {
          filename,
          markdown: content,
          workspaceId: current.storage.workspaceId,
          userId: identity.userId,
          expectedVersion: gate ? current.storage.version : overwrite ? undefined : expectedVersion ?? current.storage.version,
        });
        await auditAgentWrite(identity, saved.storage);
        const changeId = gate ? await logAgentChange(gate, { event: "written", beforeMarkdown: serializeToMarkdown(current), afterVersion: saved.storage?.version, meta, defaultTool: "api:update", defaultSummary: "Map replaced" }).catch((error: unknown) => {
          console.error("[BloomMD] Agent change could not be logged:", error instanceof Error ? error.name : "unknown");
          return undefined;
        }) : undefined;
        return NextResponse.json({
          filePath: saved.filePath,
          frontmatter: saved.frontmatter,
          storage: saved.storage,
          ...(gate ? { mode: "written", changeId } : {}),
        });
      } catch (syncMutationError) {
        if (syncMutationError instanceof SyncMutationError && syncMutationError.code === "VERSION_CONFLICT") {
          throw new Error("VERSION_CONFLICT");
        }
        if (syncMutationError instanceof SyncMutationError && syncMutationError.code === "READ_ONLY") return readOnlyResponse();
        if (isQuotaMutationError(syncMutationError)) return quotaExceededResponse(request, syncMutationError.details.usedBytes, syncMutationError.details.limitBytes);
        if (syncMutationError instanceof SyncMutationError && syncMutationError.code === "DOCUMENT_NOT_FOUND") {
          return NextResponse.json({ error: "Mindmap not found.", code: syncMutationError.code }, { status: 404 });
        }
        console.warn("[BloomMD] Sync-server document save failed:", syncMutationError instanceof Error ? syncMutationError.name : "unknown");
        const code = syncMutationError instanceof SyncMutationError ? syncMutationError.code : "SYNC_MUTATION_UNAVAILABLE";
        return NextResponse.json({ error: "Document could not be saved through the sync server.", code }, { status: 503 });
      }
    }
    const doc = parseFile(filename, markdown);
    doc.storage = current.storage;
    // `overwrite` is the "keep mine" branch of the conflict dialog: the user has seen the diff and
    // decided, so the save proceeds against the current version instead of the stale one.
    if (doc.storage && expectedVersion != null && !overwrite) {
      doc.storage = { ...doc.storage, version: expectedVersion };
    }
    // A file has no version counter: the client names the content it may write over (#1251). A
    // client that names none (mobile, desktop) writes as before. Checked under the file's lock, so
    // nothing can change the file between the check and the write.
    // Parsed like a read, so the revision is the one GET hands out for this content.
    const revisionOf = (text: string) => contentRevision(serializeToMarkdown(parseFile(current.filePath, text)));
    const written = doc.storage ? undefined : revisionOf(serializeToMarkdown(doc));
    const precondition = !doc.storage && !overwrite && Array.isArray(baseRevisions)
      ? (onDisk: string | null) => {
          const stored = onDisk === null ? null : revisionOf(onDisk);
          if (stored === null || (!baseRevisions.includes(stored) && stored !== written)) throw new Error("VERSION_CONFLICT");
        }
      : undefined;
    const saved = await store.write(doc, { precondition });

    return NextResponse.json({
      filePath: saved.filePath,
      frontmatter: saved.frontmatter,
      storage: saved.storage,
      // The revision of what this request wrote: the file may already hold a later change.
      ...(saved.storage ? {} : { fileRevision: written }),
    });
  } catch (err) {
    if (err instanceof RequestSecurityError) return NextResponse.json({ error: err.message }, { status: err.status });
    const conflict = err instanceof Error && err.message === "VERSION_CONFLICT";
    if (!conflict) {
      console.error("[BloomMD] Mindmap save failed:", err instanceof Error ? err.name : "unknown");
      return NextResponse.json({ error: "Mindmap could not be saved." }, { status: 500 });
    }
    // A conflict without the other version is a dead end: the user cannot judge what to keep.
    // Returning the server's Markdown lets the client render a diff and offer a real choice.
    try {
      const { filename } = await params;
      const store = await getMindmapStorage(request, identity);
      const server = await store.read(filename);
      return NextResponse.json({
        error: "Document changed on the server.",
        conflict: {
          markdown: serializeToMarkdown(server),
          version: server.storage?.version ?? null,
        },
      }, { status: 409 });
    } catch {
      return NextResponse.json({ error: "Document changed on the server. Reload before saving again." }, { status: 409 });
    }
  }
}

// PATCH /api/mindmaps/:filename → rename mindmap file
export async function PATCH(request: Request, { params }: RouteParams) {
  const identity = await getApiRequestIdentity(request);
  if (!identity) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  try {
    assertSameOriginForIdentity(request, identity);
    const { filename } = await params;
    const store = await getMindmapStorage(request, identity);
    const { newFilename, agentMeta } = await readJsonBody<{ newFilename?: string; agentMeta?: unknown }>(request, 16 * 1024);
    if (!newFilename) return NextResponse.json({ error: "newFilename field is required" }, { status: 400 });
    const current = await store.read(filename);
    if (current.storage?.mode === "database") {
      if (!identity.userId) {
        return NextResponse.json({ error: "Cloud document sync requires an authenticated user.", code: "SYNC_MUTATION_UNAVAILABLE" }, { status: 503 });
      }
      // A rename can move a map between areas: an agent needs the right to write in both.
      const gate = await agentGate(identity, current.storage.workspaceId, current.filePath);
      // A "/" in the new name is an area ("Team/ops/x.md" becomes "Team › ops – x.md"); the rights check sees the converted name (#446).
      const cloudName = sanitizeMarkdownFilename(cloudFilenameFromPath(newFilename));
      const targetGate = gate ? await agentGate(identity, current.storage.workspaceId, cloudName) : null;
      if (gate?.access === "kein") throw new Error("Document not found.");
      // Moving a map into an area with `kein` is refused without naming the area (#598).
      if (targetGate?.access === "kein") return agentNoAccessResponse(targetGate);
      const blocked = [gate, targetGate].find((entry) => entry && entry.access !== "write");
      if (blocked) return agentWriteRequiredResponse(blocked, "renaming a map");
      // Renaming must not change who reviews (#636): not the list itself, and not the list a map falls under.
      if (gate && targetGate && (carriesReviewerList(serializeForTransport(current)) || (gate.area !== targetGate.area && await reviewersDiffer(gate, gate.area, targetGate.area)))) {
        return agentReviewersRefusal();
      }
      try {
        const renamed = await renameThroughSyncServer(current.storage.documentId, {
          filename,
          newFilename: cloudName,
          workspaceId: current.storage.workspaceId,
          userId: identity.userId,
          expectedVersion: current.storage.version,
        });
        await auditAgentWrite(identity, current.storage, "rename");
        if (gate) {
          await logAgentChange(gate, { event: "renamed", afterVersion: renamed.version, meta: readAgentMeta(agentMeta), defaultTool: "api:rename", defaultSummary: `Renamed to "${renamed.newFilename}"` }).catch((error: unknown) => {
            console.error("[BloomMD] Agent change could not be logged:", error instanceof Error ? error.name : "unknown");
          });
        }
        return NextResponse.json(renamed);
      } catch (error) {
        if (error instanceof SyncMutationError && error.code === "VERSION_CONFLICT") {
          return NextResponse.json({ error: "Document changed on the server.", code: error.code }, { status: 409 });
        }
        if (error instanceof SyncMutationError && error.code === "DOCUMENT_FILENAME_CONFLICT") {
          return NextResponse.json({ error: "A mindmap with this filename already exists.", code: error.code }, { status: 409 });
        }
        if (error instanceof SyncMutationError && error.code === "READ_ONLY") return readOnlyResponse();
        if (error instanceof SyncMutationError && error.code === "DOCUMENT_NOT_FOUND") {
          return NextResponse.json({ error: "Mindmap not found.", code: error.code }, { status: 404 });
        }
        const code = error instanceof SyncMutationError ? error.code : "SYNC_MUTATION_UNAVAILABLE";
        return NextResponse.json({ error: "Mindmap could not be renamed through the sync server.", code }, { status: 503 });
      }
    }
    const renamed = await store.rename(filename, newFilename);
    return NextResponse.json({
      success: true,
      newFilePath: renamed.filename,
      newFilename: renamed.filename,
      ...(renamed.version == null ? {} : { version: renamed.version }),
    });
  } catch (err) {
    if (err instanceof RequestSecurityError) return NextResponse.json({ error: err.message }, { status: err.status });
    if (err instanceof Error && err.message === "DOCUMENT_NAME_CONFLICT") {
      return NextResponse.json({ error: "A mindmap with this filename already exists.", code: "DOCUMENT_NAME_CONFLICT" }, { status: 409 });
    }
    console.error("[BloomMD] Mindmap rename failed:", err instanceof Error ? err.name : "unknown");
    return NextResponse.json({ error: "Mindmap could not be renamed." }, { status: 500 });
  }
}

// DELETE /api/mindmaps/:filename → delete mindmap file
export async function DELETE(request: Request, { params }: RouteParams) {
  const identity = await getApiRequestIdentity(request);
  if (!identity) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  try {
    assertSameOriginForIdentity(request, identity);
    const { filename } = await params;
    const store = await getMindmapStorage(request, identity);
    const current = await store.read(filename);
    if (current.storage?.mode === "database") {
      if (!identity.userId) {
        return NextResponse.json({ error: "Cloud document sync requires an authenticated user.", code: "SYNC_MUTATION_UNAVAILABLE" }, { status: 503 });
      }
      const gate = await agentGate(identity, current.storage.workspaceId, current.filePath);
      if (gate?.access === "kein") throw new Error("Document not found.");
      if (gate && gate.access !== "write") return agentWriteRequiredResponse(gate, "deleting a map");
      if (gate && carriesReviewerList(serializeForTransport(current))) return agentReviewersRefusal();
      const meta = gate ? await readOptionalAgentMeta(request) : {};
      try {
        await deleteThroughSyncServer(current.storage.documentId, {
          filename,
          workspaceId: current.storage.workspaceId,
          userId: identity.userId,
          expectedVersion: current.storage.version,
        });
        await auditAgentWrite(identity, current.storage, "delete");
        if (gate) {
          await logAgentChange(gate, { event: "deleted", meta, defaultTool: "api:delete", defaultSummary: `Deleted "${current.filePath}"` }).catch((error: unknown) => {
            console.error("[BloomMD] Agent change could not be logged:", error instanceof Error ? error.name : "unknown");
          });
        }
        return NextResponse.json({ deleted: filename });
      } catch (error) {
        if (error instanceof SyncMutationError && error.code === "VERSION_CONFLICT") {
          return NextResponse.json({ error: "Document changed on the server.", code: error.code }, { status: 409 });
        }
        if (error instanceof SyncMutationError && error.code === "READ_ONLY") return readOnlyResponse();
        if (error instanceof SyncMutationError && error.code === "DOCUMENT_NOT_FOUND") {
          return NextResponse.json({ error: "Mindmap not found.", code: error.code }, { status: 404 });
        }
        const code = error instanceof SyncMutationError ? error.code : "SYNC_MUTATION_UNAVAILABLE";
        return NextResponse.json({ error: "Mindmap could not be deleted through the sync server.", code }, { status: 503 });
      }
    }
    await store.delete(filename);
    return NextResponse.json({ deleted: filename });
  } catch (err) {
    if (err instanceof RequestSecurityError) return NextResponse.json({ error: err.message }, { status: err.status });
    return NextResponse.json({ error: "Mindmap not found." }, { status: 404 });
  }
}
