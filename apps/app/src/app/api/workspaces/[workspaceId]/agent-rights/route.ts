import { cloudAreaOf, isUnfinishedArea, strictAccessConfig } from "@bloommd/core/agent-ledger";
import { NextResponse } from "next/server";
import { agentOwnerContext, agentReviewErrorResponse } from "../../../../../lib/agent-review";
import { listAgentTokensForWorkspace, listCloudDocuments, setAgentTokenRights } from "../../../../../lib/db";
import { readJsonBody } from "../../../../../lib/request-security";
import { workspaceErrorResponse } from "../../../../../lib/workspace-api";

interface RouteParams {
  params: Promise<{ workspaceId: string }>;
}

/** GET → the agent tokens of this workspace, their rights and the areas that have maps (workspace owners only). */
export async function GET(request: Request, { params }: RouteParams) {
  try {
    const context = await agentOwnerContext(request, (await params).workspaceId, { write: false });
    // First the tokens: this call refuses everyone but the owner.
    const tokens = await listAgentTokensForWorkspace(context.userId, context.workspace.id);
    const { documents } = await listCloudDocuments(context.userId, context.workspace.id);
    const areas = [...new Set(documents.map((document) => cloudAreaOf(document.filename)).filter(Boolean))].sort();
    return NextResponse.json({ workspaceId: context.workspace.id, tokens, areas });
  } catch (error) {
    return agentReviewErrorResponse(error) ?? workspaceErrorResponse(error, "Agent rights could not be loaded.");
  }
}

/** PUT { tokenId, access, areas } → replaces the rights of one agent token (`kein` without an entry, E4 = V2). */
export async function PUT(request: Request, { params }: RouteParams) {
  try {
    const context = await agentOwnerContext(request, (await params).workspaceId, { write: true });
    const body = await readJsonBody<{ tokenId?: string; access?: unknown; areas?: unknown }>(request, 64 * 1024);
    if (!body.tokenId) return NextResponse.json({ error: "tokenId is required." }, { status: 400 });
    let rights;
    try {
      rights = strictAccessConfig({ access: body.access, areas: body.areas });
      const open = Object.entries(rights.areas ?? {}).find(([area, access]) => access !== "kein" && isUnfinishedArea(area));
      if (open) throw new Error(`The area "${open[0]}" is unfinished: a part is missing next to "›". Nothing was saved; write the full name.`);
    } catch (error) {
      return NextResponse.json({ error: error instanceof Error ? error.message : "Invalid rights.", code: "INVALID_RIGHTS" }, { status: 400 });
    }
    return NextResponse.json({ rights: await setAgentTokenRights({ userId: context.userId, workspaceId: context.workspace.id, tokenId: body.tokenId, rights }) });
  } catch (error) {
    return agentReviewErrorResponse(error) ?? workspaceErrorResponse(error, "Agent rights could not be saved.");
  }
}
