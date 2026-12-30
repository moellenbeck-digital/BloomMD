import { handleRemoteMcpRequest, remoteMcpMethodNotAllowed } from "../../lib/remote-mcp";

/**
 * Remote MCP server (#1301): the tools of the local knowledge MCP over stateless Streamable HTTP.
 * `POST /mcp` with `Authorization: Bearer <agent token>`; see `docs/REMOTE-MCP.md`.
 */
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function POST(request: Request) {
  return handleRemoteMcpRequest(request);
}

// No SSE stream (GET) and no sessions (DELETE).
export const GET = remoteMcpMethodNotAllowed;
export const DELETE = remoteMcpMethodNotAllowed;
