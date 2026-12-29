/**
 * Stand-in for a BloomMD cloud server for the e2e of #1366: the document routes the MCP server (`agent mcp --cloud`) reads through,
 * serving the cards of `get-map-trust-t1366-files.ts` under their cloud names (`Arbeit › <Karte>.md`) in the transport format of the
 * real server. Started by the spec with `bun`; it prints `PORT=<n>`. The real route over Postgres is not covered here.
 */
import { parseFile } from "../../../../packages/core/src/parser";
import { T1366_FILES } from "./get-map-trust-t1366-files";

const FILES: Record<string, string> = Object.fromEntries(Object.entries(T1366_FILES).map(([file, markdown]) => [`Arbeit › ${file}`, markdown]));

const server = Bun.serve({
  port: 0,
  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === "/api/mindmaps/agent-access/rights") return Response.json({ agent: "T1366", unrestricted: true, workspaceId: "w1" });
    if (url.pathname === "/api/mindmaps") return Response.json({ files: Object.keys(FILES).map((filename) => ({ filename })) });
    const match = /^\/api\/mindmaps\/([^/]+)$/.exec(url.pathname);
    const name = match ? decodeURIComponent(match[1]!) : "";
    if (!FILES[name]) return new Response("missing", { status: 404 });
    const doc = parseFile(name, FILES[name]!);
    return Response.json({ filePath: doc.filePath, frontmatter: doc.frontmatter, nodes: Object.fromEntries(doc.nodes), rootId: doc.rootId, preamble: "", storage: { version: 3 } });
  },
});
console.log(`PORT=${server.port}`);
