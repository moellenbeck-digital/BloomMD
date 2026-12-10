/**
 * Stand-in for a BloomMD cloud server for the e2e of #805 (W12-15): the document routes the CLI and MCP read through, and the route
 * `POST /api/workspaces/<id>/semantic-search` in four states (`on`, `off`, `down`, `garbage`). The semantic hits carry the chunk and hash
 * of the cards as the knowledge service reads them, so the citation path of the client runs for real. Started by the spec with `bun`;
 * it prints `PORT=<n>` and is steered through `POST /__state {state}` and read through `GET /__calls` (the questions that reached the
 * semantic route). The real route over Postgres is in `tests/integration/semantic-route-db.integration.test.ts`.
 */
import { chunkContentHash, chunkMap } from "../../../../packages/core/src/chunking";
import { parseFile, serializeForTransport } from "../../../../packages/core/src/parser";

const MODEL = "e2e-model:1024";
const WORD = "Schlüsselwort";
const learning = (title: string, text: string) =>
  `---\ntype: learning\ntitle: "${title}"\nstatus: neu\ntags: ["coder"]\n---\n\n# ${title} <!-- bloommd:id=root -->\n\n## Regel <!-- bloommd:id=n1 -->\n\n${text}\n`;

const FILES: Record<string, string> = {
  "Learnings › coder – Reisekosten.md": learning("Reisekosten", `Die Firma übernimmt Fahrten zum Kunden, siehe ${WORD}.`),
  "Learnings › coder – Bahn.md": learning("Bahn", "Bahnfahrten zahlt die Buchhaltung nach Beleg."),
  "Learnings › coder – Nur Wort.md": learning("Nur Wort", `Hier steht ${WORD} ohne Bezug zur Frage.`),
};
const VERSION = 3;

const transport = (name: string): string => {
  const doc = parseFile(name, FILES[name]!);
  return serializeForTransport({ filePath: doc.filePath, frontmatter: doc.frontmatter, nodes: doc.nodes, rootId: doc.rootId, preamble: "", rawMarkdown: "" } as never);
};
const hit = (name: string) => {
  const chunk = chunkMap({ path: name, version: String(VERSION), markdown: transport(name) }).find((entry) => entry.nodeId === "n1")!;
  return { path: name, nodeId: "n1", chunkNo: chunk.chunkNo, contentHash: chunkContentHash(chunk, MODEL) };
};

let state: "on" | "off" | "down" | "garbage" = "on";
const calls: string[] = [];

const server = Bun.serve({
  port: 0,
  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === "/__state") {
      state = ((await request.json()) as { state: typeof state }).state;
      calls.length = 0;
      return Response.json({ state });
    }
    if (url.pathname === "/__calls") return Response.json({ calls });
    if (/^\/api\/workspaces\/[^/]+\/semantic-search$/.test(url.pathname) && request.method === "POST") {
      calls.push(((await request.json()) as { query: string }).query);
      if (state === "down") return new Response(null, { status: 503 });
      if (state === "garbage") return new Response("<html>bad gateway</html>");
      if (state === "off") return Response.json({ available: false, modelId: "", hits: [] });
      return Response.json({ available: true, modelId: MODEL, hits: [hit("Learnings › coder – Bahn.md"), hit("Learnings › coder – Reisekosten.md")] });
    }
    if (url.pathname === "/api/mindmaps/agent-access/rights") return Response.json({ agent: "T805", unrestricted: true, workspaceId: "w1" });
    if (url.pathname === "/api/mindmaps") return Response.json({ files: Object.keys(FILES).map((filename) => ({ filename })) });
    const match = /^\/api\/mindmaps\/([^/]+)$/.exec(url.pathname);
    const name = match ? decodeURIComponent(match[1]!) : "";
    if (!FILES[name]) return new Response("missing", { status: 404 });
    const doc = parseFile(name, FILES[name]!);
    return Response.json({ filePath: doc.filePath, frontmatter: doc.frontmatter, nodes: Object.fromEntries(doc.nodes), rootId: doc.rootId, preamble: "", storage: { version: VERSION } });
  },
});
console.log(`PORT=${server.port}`);
