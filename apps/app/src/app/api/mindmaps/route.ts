import { parseFile } from "@bloommd/core/parser";
import { cloudFilenameFromPath } from "@bloommd/core/agent-ledger";
import { sanitizeMarkdownFilename } from "@bloommd/core/paths";
import { workspaceLoadIssue, type WorkspaceLoadIssue } from "@bloommd/core/browser";
import type { MindMapDocument, MindMapNode } from "@bloommd/core/types";
import { NextResponse } from "next/server";
import { getApiRequestIdentity } from "../../../lib/auth";
import { auditAgentWrite } from "../../../lib/agent-audit";
import { agentGuardRefusal, guardAgentMarkdown } from "../../../lib/agent-write-guard";
import { agentProposalResponse, logAgentChange } from "../../../lib/agent-access";
import { agentGate, agentMapExistsResponse, agentNoAccessResponse, agentReadOnlyResponse, readAgentMeta } from "../../../lib/agent-gate";
import { listCloudDocuments } from "../../../lib/db";
import { getMindmapStorage } from "../../../lib/mindmap-storage";
import { PROPOSED_NOTICE, withOwnProposals } from "../../../lib/agent-own-proposals";
import { assertSameOriginForIdentity, readJsonBody, RequestSecurityError } from "../../../lib/request-security";
import { isQuotaMutationError, quotaExceededResponse } from "../../../lib/account-quota";
import { createThroughSyncServer, SyncMutationError, type SyncRoomSaveResult } from "../../../lib/sync-room-status";
import { workspaceErrorResponse } from "../../../lib/workspace-api";

function serializeNodes(nodes: Map<string, MindMapNode>) {
  return Object.fromEntries(nodes);
}

// GET /api/mindmaps          → list all mindmaps
// GET /api/mindmaps?file=x   → read one mindmap as JSON tree
export async function GET(request: Request) {
  const identity = await getApiRequestIdentity(request);
  if (!identity) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const { searchParams } = new URL(request.url);
  const filename = searchParams.get("file");

  let store: Awaited<ReturnType<typeof getMindmapStorage>>;
  try {
    // Workspace resolution performs the membership check and may reject a stale
    // workspace id before a storage object can be created. Keep that failure in
    // the API boundary so the browser receives a recoverable JSON response
    // instead of a framework-level 500 page.
    store = await getMindmapStorage(request, identity);
    // An agent token also sees its own open proposals, marked as not released (#1298). Only these two reads; writes use the plain storage.
    if (store.mode === "database") store = await withOwnProposals(store, identity, store.workspace?.id);
  } catch (err) {
    console.error("[BloomMD] Mindmap workspace resolution failed:", err instanceof Error ? err.name : "unknown");
    return workspaceErrorResponse(err, "Mindmaps could not be loaded.");
  }

  try {
    if (filename) {
      const doc = await store.read(filename);
      return NextResponse.json({
        filePath: doc.filePath,
        frontmatter: doc.frontmatter,
        nodes: serializeNodes(doc.nodes),
        rootId: doc.rootId,
        preamble: doc.preamble ?? "",
        storage: doc.storage,
        ...(doc.storage?.proposed ? { proposed: true, proposalId: doc.storage.proposalId, notice: PROPOSED_NOTICE } : {}),
      });
    }

    const loadIssues: WorkspaceLoadIssue[] = [];
    const files = await store.list((path, error) => {
      console.warn("[BloomMD] A note could not be read:", error instanceof Error ? error.name : "unknown");
      loadIssues.push(workspaceLoadIssue(path, error));
    });

    return NextResponse.json({
      files,
      loadIssues,
      storageMode: store.mode,
      workspace: store.workspace ?? null,
    });
  } catch (err) {
    console.error("[BloomMD] Mindmap listing failed:", err instanceof Error ? err.name : "unknown");
    return NextResponse.json(
      { error: "Mindmaps could not be loaded." },
      { status: 404 },
    );
  }
}

// POST /api/mindmaps  → create new mindmap from markdown body
export async function POST(request: Request) {
  const identity = await getApiRequestIdentity(request);
  if (!identity) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  try {
    assertSameOriginForIdentity(request, identity);
    const store = await getMindmapStorage(request, identity);
    const { filename, markdown, agentMeta } = await readJsonBody<{ filename?: string; markdown?: string; agentMeta?: unknown }>(request, 11 * 1024 * 1024);
    if (!filename || !markdown) {
      return NextResponse.json({ error: "filename and markdown are required" }, { status: 400 });
    }
    // In the cloud a "/" in the name is an area ("Team/ops/x.md" becomes "Team › ops – x.md"), not a character to drop (#446).
    let safeName = sanitizeMarkdownFilename(store.mode === "database" ? cloudFilenameFromPath(filename) : filename);
    // Agent tokens create maps only within their rights; the area comes from the file name. `kein` is checked
    // before the name is compared with the existing maps, so a refused area never tells whether a name is taken (#598).
    const gate = store.mode === "database" ? await agentGate(identity, store.workspace?.id, safeName) : null;
    if (gate?.access === "kein") return agentNoAccessResponse(gate);
    if (gate) gate.filename = safeName;
    // Read-only stays the refusal, before the name is compared: a taken name is only reported to tokens that may create (#1310).
    if (gate?.access === "read") return agentReadOnlyResponse(gate);
    // Unreadable files are not listed, but their names are taken.
    const unreadable: string[] = [];
    const existing = await store.list((path) => unreadable.push(path));
    const sameName = (name: string) => name.toLowerCase() === safeName.toLowerCase();
    const visible = existing.find((entry) => sameName(entry.filename));
    if (gate) {
      // An agent token gets a conflict instead of a copy (#1310), before the guard and before a proposal is stored. The list is
      // limited to what the token may read, so a same-named map it cannot see is looked up unlimited; it is reported without filePath.
      let taken = Boolean(visible) || unreadable.some(sameName);
      if (!taken && store.workspace && identity.userId) taken = (await listCloudDocuments(identity.userId, store.workspace.id)).documents.some((document) => sameName(document.filename));
      if (taken) return agentMapExistsResponse(visible?.filename);
    } else if (visible || unreadable.some(sameName)) {
      const extension = safeName.toLowerCase().endsWith(".markdown") ? ".markdown" : ".md";
      const stem = safeName.slice(0, -extension.length);
      safeName = `${stem}-${crypto.randomUUID().slice(0, 8)}${extension}`;
    }
    const doc = parseFile(safeName, markdown);
    const meta = readAgentMeta(agentMeta);
    // A new map of an agent token never starts as released or rejected (#636).
    let content = markdown;
    if (gate) {
      const guarded = await guardAgentMarkdown(gate, { before: null, markdown });
      if (!guarded.ok) return agentGuardRefusal(guarded);
      content = guarded.markdown;
    }
    if (gate?.access === "propose") return agentProposalResponse(gate, { markdown: content, baseVersion: null, defaultSummary: `New map "${safeName}"`, meta, defaultTool: "api:create" });
    let saved: MindMapDocument | SyncRoomSaveResult;
    if (store.mode === "database") {
      if (!identity.userId || !store.workspace) {
        return NextResponse.json({ error: "Cloud document sync requires an authenticated user.", code: "SYNC_MUTATION_UNAVAILABLE" }, { status: 503 });
      }
      try {
        saved = await createThroughSyncServer({
          filename: safeName,
          markdown: content,
          workspaceId: store.workspace.id,
          userId: identity.userId,
        });
      } catch (error) {
        if (isQuotaMutationError(error)) return quotaExceededResponse(request, error.details.usedBytes, error.details.limitBytes);
        const code = error instanceof SyncMutationError ? error.code : "SYNC_MUTATION_UNAVAILABLE";
        // A name taken in the meantime is the same conflict for an agent token (#1310).
        if (gate && error instanceof SyncMutationError && error.code === "DOCUMENT_FILENAME_CONFLICT") return agentMapExistsResponse();
        const status = error instanceof SyncMutationError && error.code === "DOCUMENT_FILENAME_CONFLICT" ? 409 : 503;
        return NextResponse.json({ error: "Mindmap could not be created through the sync server.", code }, { status });
      }
    } else {
      saved = await store.write(doc);
    }
    await auditAgentWrite(identity, saved.storage);
    const changeId = gate ? await logAgentChange(gate, { event: "written", createdMap: true, afterVersion: saved.storage?.version, meta, defaultTool: "api:create", defaultSummary: `New map "${safeName}"`, filename: saved.filePath }).catch((error: unknown) => {
      console.error("[BloomMD] Agent change could not be logged:", error instanceof Error ? error.name : "unknown");
      return undefined;
    }) : undefined;

    return NextResponse.json(
      { filePath: saved.filePath, frontmatter: saved.frontmatter, storage: saved.storage, ...(gate ? { mode: "written", changeId } : {}) },
      { status: 201 },
    );
  } catch (err) {
    if (err instanceof RequestSecurityError) return NextResponse.json({ error: err.message }, { status: err.status });
    console.error("[BloomMD] Mindmap creation failed:", err instanceof Error ? err.name : "unknown");
    return NextResponse.json(
      { error: "Mindmap could not be created." },
      { status: 500 },
    );
  }
}
