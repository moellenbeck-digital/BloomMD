/**
 * Stand-in for a BloomMD cloud server for the e2e of #1367: the routes the MCP server (`agent mcp --cloud`) searches through, serving the
 * cards of `search-retired-hint-t1367-files.ts` under their cloud names (`<Bereich> – <Karte>.md`). The token may read `Arbeit` only; the
 * stand-in answers 404 for `Privat` as the real server does. The real route over Postgres is not covered here. Prints `PORT=<n>`.
 */
import { parseFile } from "../../../../packages/core/src/parser";
import { cloudName, T1367_FILES } from "./search-retired-hint-t1367-files";

const FILES: Record<string, string> = {};
for (const [area, files] of Object.entries(T1367_FILES)) for (const [file, markdown] of Object.entries(files)) FILES[cloudName(area, file)] = markdown;

const server = Bun.serve({
  port: 0,
  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === "/api/mindmaps/agent-access/rights") return Response.json({ agent: "T1367", unrestricted: false, workspaceId: "w1", rights: { access: "read", areas: { Privat: "kein" } } });
    if (url.pathname === "/api/mindmaps") return Response.json({ files: Object.keys(FILES).map((filename) => ({ filename })) });
    const match = /^\/api\/mindmaps\/([^/]+)$/.exec(url.pathname);
    const name = match ? decodeURIComponent(match[1]!) : "";
    if (!FILES[name] || name.startsWith("Privat")) return new Response("missing", { status: 404 });
    const doc = parseFile(name, FILES[name]!);
    return Response.json({ filePath: doc.filePath, frontmatter: doc.frontmatter, nodes: Object.fromEntries(doc.nodes), rootId: doc.rootId, preamble: "", storage: { version: 3 } });
  },
});
console.log(`PORT=${server.port}`);
