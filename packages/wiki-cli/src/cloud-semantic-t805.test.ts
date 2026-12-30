/**
 * Ticket #805 (W12-15), test marker @t805 — the semantic side of a cloud workspace for the CLI (`agent search`) and MCP
 * (`bloommd_search`): `createCloudSemanticBackend` is a thin client of `POST /api/workspaces/<id>/semantic-search`, and
 * `cloudService` hands it to the `KnowledgeService`.
 *
 * The server is a stand-in (a `fetch` with the document routes and the semantic route, in four states: on, switch off, service
 * down, error). What is under test is this side: the request, the answer that is taken over, "no semantic side" instead of a throw,
 * and the whole path through `agent search` and `bloommd_search` including the citation from the living card. The real route over
 * Postgres (rights, switch, embedding service) is in `tests/integration/semantic-route-t805.integration.test.ts`.
 */
import { chunkContentHash, chunkMap } from "@bloommd/core/chunking";
import type { SemanticBackendAnswer } from "@bloommd/core/hybrid-ranking";
import { parseFile } from "@bloommd/core/parser";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cloudService, runAgentCli } from "./agent-cli";
import { createCloudSemanticBackend } from "./cloud-semantic";
import { knowledgeServerOptions } from "./knowledge-mcp";
import type { SearchHit } from "./knowledge-service";

const URL_BASE = "https://app.bloommd.test";
const MODEL = "test-model:1024";
const WORD = "Schlüsselwort";
const QUESTION = "Wer bezahlt meine Bahnfahrt zum Kunden?";
const HINT = "semantisch nicht verfügbar";
/** #821: eine ausformulierte Frage ohne Treffer bekommt zusätzlich den Stichwort-Hinweis, der alte bleibt davor stehen. */
const HINT_QUESTION = `${HINT} · Mit Stichwörtern suchen (2–3 Wörter, keine ganze Frage)`;
const NOTHING: SemanticBackendAnswer = { available: false, modelId: "", hits: [] };

const learning = (title: string, text: string) =>
  `---\ntype: learning\ntitle: "${title}"\nstatus: neu\ntags: ["coder"]\n---\n\n# ${title} <!-- bloommd:id=root -->\n\n## Regel <!-- bloommd:id=n1 -->\n\n${text}\n`;

/** The cards of the stand-in server: one found by keyword AND meaning, one only by meaning, one only by keyword. */
const FILES: Record<string, string> = {
  "Learnings › coder – Reisekosten.md": learning("Reisekosten", `Die Firma übernimmt Fahrten zum Kunden, siehe ${WORD}.`),
  "Learnings › coder – Bahn.md": learning("Bahn", "Bahnfahrten zahlt die Buchhaltung nach Beleg."),
  "Learnings › coder – Nur Wort.md": learning("Nur Wort", `Hier steht ${WORD} ohne Bezug zur Frage.`),
};

type State = "on" | "off" | "down" | "error" | "garbage";

const original = { fetch: globalThis.fetch, token: process.env.BLOOMMD_TOKEN, home: process.env.HOME, log: console.log, error: console.error, warn: console.warn, stderr: process.stderr.write.bind(process.stderr) };
let state: State;
let semanticCalls: Array<{ path: string; method: string; body: unknown; auth: string | null; workspace: string | null }>;
let hitsOf: () => SemanticBackendAnswer["hits"];
let leaked: string[];
let home: string;

async function indexed(path: string, nodeId = "n1", chunkNo = 0) {
  const store = cloudService(URL_BASE, "w1", "owner-token", "T805").store;
  const document = await store.read(path);
  const chunk = chunkMap({ path, version: document.version, markdown: document.markdown }).find((entry) => entry.nodeId === nodeId && entry.chunkNo === chunkNo)!;
  return { path, nodeId, chunkNo, contentHash: chunkContentHash(chunk, MODEL) };
}

beforeEach(async () => {
  state = "on";
  semanticCalls = [];
  leaked = [];
  home = mkdtempSync(join(tmpdir(), "bloommd-t805-"));
  process.env.HOME = home;
  process.env.BLOOMMD_TOKEN = "agent-token";
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const headers = new Headers(init?.headers);
    const semantic = /^\/api\/workspaces\/([^/]+)\/semantic-search$/.exec(url.pathname);
    if (semantic) {
      semanticCalls.push({ path: url.pathname, method: init?.method ?? "GET", body: JSON.parse(String(init?.body ?? "null")), auth: headers.get("Authorization"), workspace: headers.get("X-BloomMD-Workspace-ID") });
      if (state === "down") throw new TypeError("fetch failed: connect ECONNREFUSED");
      if (state === "error") return Response.json({ error: "The semantic search could not be run." }, { status: 500 });
      if (state === "garbage") return new Response("<html>bad gateway</html>", { status: 200 });
      if (state === "off") return Response.json(NOTHING);
      return Response.json({ available: true, modelId: MODEL, hits: hitsOf() } satisfies SemanticBackendAnswer);
    }
    if (url.pathname === "/api/mindmaps/agent-access/rights") return Response.json({ agent: "T805", unrestricted: true, workspaceId: "w1" });
    if (url.pathname === "/api/mindmaps") return Response.json({ files: Object.keys(FILES).map((filename) => ({ filename })) });
    const match = /^\/api\/mindmaps\/([^/]+)$/.exec(url.pathname);
    const markdown = match ? FILES[decodeURIComponent(match[1]!)] : undefined;
    if (!markdown) return new Response("missing", { status: 404 });
    const doc = parseFile(decodeURIComponent(match![1]!), markdown);
    return Response.json({ filePath: doc.filePath, frontmatter: doc.frontmatter, nodes: Object.fromEntries(doc.nodes), rootId: doc.rootId, preamble: "", storage: { version: 3 } });
  }) as typeof fetch;
  hitsOf = () => [];
  // What the server would answer when the switch is on: the node of "Bahn" first, then the one of "Reisekosten".
  const bahn = await indexed("Learnings › coder – Bahn.md");
  const reise = await indexed("Learnings › coder – Reisekosten.md");
  hitsOf = () => [bahn, reise];
  const sink = (...values: unknown[]) => void leaked.push(values.map(String).join(" "));
  console.error = sink;
  console.warn = sink;
  process.stderr.write = ((chunk: unknown) => (leaked.push(String(chunk)), true)) as typeof process.stderr.write;
});

afterEach(() => {
  globalThis.fetch = original.fetch;
  if (original.token === undefined) delete process.env.BLOOMMD_TOKEN;
  else process.env.BLOOMMD_TOKEN = original.token;
  process.env.HOME = original.home;
  console.log = original.log;
  console.error = original.error;
  console.warn = original.warn;
  process.stderr.write = original.stderr;
  rmSync(home, { recursive: true, force: true });
});

/** `agent search` over the cloud; stdout is the JSON of the command. Logs go to `leaked`. */
async function cli(...args: string[]) {
  const out: string[] = [];
  console.log = (...values: unknown[]) => void out.push(values.join(" "));
  const code = await runAgentCli(["search", ...args, "--cloud", URL_BASE, "--workspace", "w1", "--name", "T805"], "test");
  console.log = original.log;
  return { code, answer: JSON.parse(out.join("\n")) as Record<string, unknown> & { treffer: Array<Record<string, unknown>> } };
}

/** `bloommd_search` of the MCP server over the cloud target, as `agent mcp --cloud` builds it. */
const mcp = (args: Record<string, unknown>) =>
  knowledgeServerOptions({ cloud: cloudService(URL_BASE, "w1", "agent-token", "T805") }, "test").call("bloommd_search", { ...args, target: "cloud" }) as Promise<{ query: string; mode?: string; hint?: string; hits: SearchHit[] }>;

describe("the client of the route (@t805)", () => {
  test("it POSTs the question and includeStale with the token and the workspace, and takes the answer over", async () => {
    const answer = await createCloudSemanticBackend({ url: URL_BASE, token: "agent-token", workspaceId: "w1" }).search(QUESTION, { includeStale: true });
    expect(answer).toEqual({ available: true, modelId: MODEL, hits: hitsOf() });
    expect(semanticCalls).toEqual([{ path: "/api/workspaces/w1/semantic-search", method: "POST", body: { query: QUESTION, includeStale: true, perCard: false }, auth: "Bearer agent-token", workspace: "w1" }]);
  });

  test("without --workspace the route is asked for the workspace the token works in; an id is encoded", async () => {
    await createCloudSemanticBackend({ url: URL_BASE, token: "t" }).search(QUESTION, { includeStale: false });
    await createCloudSemanticBackend({ url: URL_BASE, token: "t", workspaceId: "a/b c" }).search(QUESTION, { includeStale: false });
    expect(semanticCalls.map((call) => call.path)).toEqual(["/api/workspaces/current/semantic-search", "/api/workspaces/a%2Fb%20c/semantic-search"]);
  });

  test("no semantic side, never a throw: switch off, service down, server error, no JSON, wrong shape, no token, timeout", async () => {
    const backend = createCloudSemanticBackend({ url: URL_BASE, token: "agent-token", workspaceId: "w1" });
    for (const next of ["off", "down", "error", "garbage"] as const) {
      state = next;
      expect({ state: next, answer: await backend.search(QUESTION, { includeStale: false }) }).toEqual({ state: next, answer: NOTHING });
    }
    state = "on";
    const shapes: unknown[] = [
      { available: true, modelId: MODEL },
      { available: "yes", modelId: MODEL, hits: [] },
      { available: true, modelId: 7, hits: [] },
      { available: true, modelId: MODEL, hits: [{ path: "x.md", nodeId: "n1", chunkNo: "0", contentHash: "h" }] },
      { available: true, modelId: MODEL, hits: [{ path: "x.md", nodeId: "n1", chunkNo: 0 }] },
      null,
      [],
    ];
    for (const shape of shapes) {
      globalThis.fetch = (async () => Response.json(shape)) as unknown as typeof fetch;
      expect({ shape, answer: await backend.search(QUESTION, { includeStale: false }) }).toEqual({ shape, answer: NOTHING });
    }
    expect(await createCloudSemanticBackend({ url: URL_BASE, token: "" }).search(QUESTION, { includeStale: false })).toEqual(NOTHING);
    globalThis.fetch = ((_: unknown, init?: RequestInit) => new Promise((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(new DOMException("timeout", "TimeoutError"))))) as unknown as typeof fetch;
    expect(await createCloudSemanticBackend({ url: URL_BASE, token: "t", timeoutMs: 20 }).search(QUESTION, { includeStale: false })).toEqual(NOTHING);
  });

  test("only the known fields of a hit are taken over: no similarity, no text, no extra key from the wire", async () => {
    const first = hitsOf()[0]!;
    globalThis.fetch = (async () => Response.json({ available: true, modelId: MODEL, similarity: 0.99, hits: [{ ...first, score: 0.9, text: "Volltext", stale: { status: "veraltet" } }] })) as unknown as typeof fetch;
    const answer = await createCloudSemanticBackend({ url: URL_BASE, token: "t" }).search(QUESTION, { includeStale: true });
    expect(answer).toEqual({ available: true, modelId: MODEL, hits: [{ ...first, stale: { status: "veraltet" } }] });
    expect(JSON.stringify(answer)).not.toMatch(/similarity|score|Volltext/);
  });
});

describe("agent search --cloud (CLI, @t805)", () => {
  test("switch on: hybrid gives the hits with rank and foundBy, the node of both lists first; the question goes to the route once", async () => {
    const { code, answer } = await cli(WORD, "--mode", "hybrid");
    expect(code).toBe(0);
    expect(answer.hinweis).toBeUndefined();
    expect(answer.mode).toBe("hybrid");
    const byPath = Object.fromEntries(answer.treffer.map((hit) => [hit.pfad, hit]));
    expect(byPath["Learnings › coder – Reisekosten.md"]).toMatchObject({ rang: 1, gefunden_durch: "beides" });
    expect(byPath["Learnings › coder – Bahn.md"]).toMatchObject({ gefunden_durch: "semantisch" });
    expect(byPath["Learnings › coder – Nur Wort.md"]).toMatchObject({ gefunden_durch: "lexikalisch" });
    for (const hit of answer.treffer) expect(typeof hit.rang).toBe("number");
    expect(String(byPath["Learnings › coder – Bahn.md"]!.auszug)).toContain("Bahnfahrten zahlt die Buchhaltung");
    expect(semanticCalls).toHaveLength(1);
    expect(semanticCalls[0]!.body).toEqual({ query: WORD, includeStale: false, perCard: false });
  });

  test("switch on: semantic gives only the semantic hits, no hint", async () => {
    const { answer } = await cli(QUESTION, "--mode", "semantic");
    expect(answer.hinweis).toBeUndefined();
    expect(answer.treffer.map((hit) => [hit.pfad, hit.gefunden_durch])).toEqual([
      ["Learnings › coder – Bahn.md", "semantisch"],
      ["Learnings › coder – Reisekosten.md", "semantisch"],
    ]);
  });

  for (const next of ["off", "down", "error", "garbage"] as const) {
    test(`switch off or service gone (${next}): hybrid = the keyword hits plus the hint, semantic = nothing plus the hint; no crash, no question in the log`, async () => {
      state = "off";
      const keyword = (await cli(WORD)).answer;
      state = next;
      const hybrid = (await cli(WORD, "--mode", "hybrid")).answer;
      expect(hybrid.hinweis).toBe(HINT);
      expect(hybrid.treffer.map((hit) => hit.pfad)).toEqual(keyword.treffer.map((hit) => hit.pfad));
      expect(hybrid.treffer.some((hit) => hit.gefunden_durch !== undefined)).toBe(false);
      const semantic = await cli(QUESTION, "--mode", "semantic");
      expect(semantic.code).toBe(0);
      expect(semantic.answer).toMatchObject({ treffer: [], anzahl: 0, mode: "semantic", hinweis: HINT_QUESTION });
      expect(leaked.join("\n")).not.toContain(QUESTION);
      expect(leaked.join("\n")).not.toContain(WORD);
    });
  }

  test("mode keyword (the default) is the answer of before and never asks the route", async () => {
    const plain = await cli(WORD);
    const keyword = await cli(WORD, "--mode", "keyword");
    expect(JSON.stringify(keyword.answer)).toBe(JSON.stringify(plain.answer));
    expect(Object.keys(plain.answer)).toEqual(["treffer", "anzahl", "gesamt", "limit"]);
    expect(semanticCalls).toEqual([]);
  });
});

describe("bloommd_search --cloud (MCP, @t805)", () => {
  test("switch on: semantic gives the hits with the citation from the living card (source, section, version, chunk, excerpt), no hint", async () => {
    const answer = await mcp({ query: QUESTION, mode: "semantic" });
    expect(answer.hint).toBeUndefined();
    expect(answer.mode).toBe("semantic");
    expect(answer.hits.map((hit) => [hit.path, hit.rank, hit.foundBy])).toEqual([
      ["Learnings › coder – Bahn.md", 1, "semantisch"],
      ["Learnings › coder – Reisekosten.md", 2, "semantisch"],
    ]);
    expect(answer.hits[0]!.citation).toEqual({
      source: "Learnings › coder – Bahn.md",
      section: { heading: "Regel", nodeId: "n1" },
      version: "3",
      chunkNo: 0,
      excerpt: "Bahnfahrten zahlt die Buchhaltung nach Beleg.",
    });
    expect(JSON.stringify(answer)).not.toMatch(/similarity|score|contentHash/i);
  });

  test("switch on: hybrid fuses both lists; the node of both has foundBy beides", async () => {
    const answer = await mcp({ query: WORD, mode: "hybrid" });
    expect(answer.hint).toBeUndefined();
    expect(answer.hits[0]).toMatchObject({ path: "Learnings › coder – Reisekosten.md", rank: 1, foundBy: "beides" });
    expect(answer.hits[0]!.citation).toBeDefined();
  });

  test("a hit whose card changed since it was indexed is not quoted from the old text (hash of the living card)", async () => {
    const [first, second] = hitsOf();
    hitsOf = () => [{ ...first!, contentHash: "sha256:" + "0".repeat(64) }, second!];
    const answer = await mcp({ query: QUESTION, mode: "semantic" });
    expect(answer.hits.map((hit) => hit.path)).toEqual(["Learnings › coder – Reisekosten.md"]);
  });

  for (const next of ["off", "down", "error"] as const) {
    test(`switch off or service gone (${next}): hybrid = the keyword hits plus the hint, semantic = an empty list plus the hint`, async () => {
      state = "off";
      const keyword = await mcp({ query: WORD });
      state = next;
      const hybrid = await mcp({ query: WORD, mode: "hybrid" });
      expect(hybrid).toEqual({ ...keyword, mode: "hybrid", hint: HINT });
      expect(await mcp({ query: QUESTION, mode: "semantic" })).toEqual({ query: QUESTION, mode: "semantic", hits: [], hint: HINT_QUESTION });
      expect(leaked.join("\n")).not.toContain(QUESTION);
    });
  }

  test("mode keyword and no mode: the answer of before, key for key, without a call to the route", async () => {
    const plain = await mcp({ query: WORD });
    const keyword = await mcp({ query: WORD, mode: "keyword" });
    expect(JSON.stringify(keyword)).toBe(JSON.stringify(plain));
    expect(Object.keys(plain)).toEqual(["query", "hits"]);
    expect(semanticCalls).toEqual([]);
  });
});
