/**
 * The semantic side in the server, the CLI and MCP (#805, W12-15; docs/SEMANTISCHE-SUCHE.md 3.1, 4.2, "Stand W12-15") against a real
 * Postgres with pgvector: the route `POST /api/workspaces/[workspaceId]/semantic-search` (real handler, real token resolution, real
 * rights), an embedding service stand-in (`BLOOMMD_EMBEDDING_URL`, a fixed vector for every question, as in @t695) and the two
 * clients over the real route: `agent search --cloud` (`runAgentCli`) and `bloommd_search` (`knowledgeServerOptions` with the target
 * built by `cloudService`). Global `fetch` is replaced by a dispatcher that sends calls to the app to the route handlers and everything
 * else (the embedding stand-in) to the network.
 *
 * Cases per channel (API, CLI, MCP): switch on -> semantic / hybrid hits with citation; switch off or embedding service gone ->
 * keyword hits plus the hint, never a crash and never the question in a log. API: rights as everywhere (a token without the right
 * on an area gets nothing from it, E4 = V2: no entry = `kein`, a read-only token may ask), 404 for a foreign workspace, 400 for
 * a missing question. A mini leak matrix over the three channels: a card of an area the agent may not read, closer to the question
 * than the allowed one, appears in no answer (title, path, canary).
 * Runs only with BLOOMMD_TEST_DATABASE_URL (a throwaway database on `pgvector/pgvector:pg17`; it is migrated here). Tag: @t805.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chunkContentHash, chunkMap } from "../../packages/core/src/chunking";
import { cloudService, runAgentCli } from "../../packages/wiki-cli/src/agent-cli";
import { knowledgeServerOptions } from "../../packages/wiki-cli/src/knowledge-mcp";
import { testDatabaseUrl } from "./db-test-url";

const url = testDatabaseUrl();
const SYNC_SECRET = "semantic-route-sync-secret-with-enough-entropy";
const BASE = "https://app.bloommd.test";
const MODEL = "test-model:1024";
const HINT = "semantisch nicht verfügbar";
/** #821: eine ausformulierte Frage ohne Treffer bekommt zusätzlich den Stichwort-Hinweis, der alte bleibt davor stehen. */
const HINT_QUESTION = `${HINT} · Mit Stichwörtern suchen (2–3 Wörter, keine ganze Frage)`;
const QUESTION = "Wer bezahlt meine Bahnfahrt zum Kunden?";
const CANARY = "Gehaltsgeheimnis-805";

type Handler = (request: Request, context: { params: Promise<never> }) => Promise<Response>;
type RouteModule = Record<"GET" | "POST" | "PUT" | "PATCH" | "DELETE", Handler>;
type Rights = "kein" | "read" | "propose" | "write";

describe.skipIf(!url)("semantic backend in server, CLI and MCP @t805 (Postgres with pgvector, real route)", () => {
  let db: typeof import("../../apps/app/src/lib/db");
  let sql: import("../../apps/app/node_modules/postgres").Sql;
  let stopSync: () => Promise<void> = async () => undefined;
  const run = Date.now().toString(36);
  let counter = 0;
  const home = mkdtempSync(join(tmpdir(), "bloom-t805-home-"));
  const originalEnv = { ...process.env };
  const originalFetch = globalThis.fetch;
  const originalConsole = { error: console.error, warn: console.warn };
  let routes: { mindmap: RouteModule; mindmaps: RouteModule; selfRights: RouteModule; semantic: RouteModule };
  let aliceId: string;
  let bobId: string;
  let ownerToken: string;
  let bobToken: string;
  let embeddingServer: ReturnType<typeof Bun.serve>;
  /** What the embedding stand-in received: the questions, so a test can tell that the question went there and nowhere else. */
  const embedded: string[] = [];
  const logged: string[] = [];

  const vec = (...entries: Array<[number, number]>) => {
    const values = new Array<number>(1024).fill(0);
    for (const [index, value] of entries) values[index] = value;
    return values;
  };
  const QUESTION_VECTOR = vec([0, 1]);
  /** A chunk at(d) has the cosine similarity 1 / sqrt(1 + d^2) to the question (tau 0.5 keeps d <= 1.7). */
  const at = (distance: number) => vec([0, 1], [1, distance]);

  const newWorkspace = async (enabled = true) => {
    const id = (await db.createTeamWorkspace({ userId: aliceId, name: `Route ${run}-${++counter}` })).id;
    if (enabled) await sql`update bloom_workspaces set semantic_search_enabled = true where id = ${id}`;
    return id;
  };
  const markdownOf = (title: string, text: string) =>
    `---\ntype: learning\ntitle: "${title}"\nstatus: neu\ntags: ["coder"]\n---\n# ${title} <!-- bloommd:id=root -->\n\n## Regel <!-- bloommd:id=n1 -->\n\n${text}\n`;
  /** One card with one node `n1`, indexed at `distance` the way the indexer would. */
  const mapWithNode = async (workspaceId: string, filename: string, text: string, distance: number) => {
    const markdown = markdownOf(filename.replace(/\.md$/, ""), text);
    const document = await db.writeCloudDocument({ userId: aliceId, workspaceId, filename, markdown, frontmatter: {} });
    const chunk = chunkMap({ path: filename, version: "1", markdown }).find((entry) => entry.nodeId === "n1")!;
    await sql`
      insert into bloom_embedding_chunks (workspace_id, document_id, document_version, node_id, chunk_no, content_hash, model_id, embedding)
      values (${workspaceId}, ${document.id}, 1, ${chunk.nodeId}, ${chunk.chunkNo}, ${chunkContentHash(chunk, MODEL)}, ${MODEL}, ${`[${at(distance).join(",")}]`}::vector)
    `;
    return document.id;
  };
  /** One card with several sections `n1`, `n2`, ... (`distances[i]` for `n{i+1}`), each indexed the way the indexer would (#1312). Returns the stored hash of each node's chunk. */
  const mapWithNodes = async (workspaceId: string, filename: string, distances: number[]) => {
    const title = filename.replace(/\.md$/, "");
    const sections = distances.map((_, index) => `## Abschnitt ${index + 1} <!-- bloommd:id=n${index + 1} -->\n\nText zu Abschnitt ${index + 1} der Bahnfahrt.\n`).join("\n");
    const markdown = `---\ntype: learning\ntitle: "${title}"\nstatus: neu\ntags: ["coder"]\n---\n# ${title} <!-- bloommd:id=root -->\n\n${sections}`;
    const document = await db.writeCloudDocument({ userId: aliceId, workspaceId, filename, markdown, frontmatter: {} });
    const hashes: Record<string, string> = {};
    for (const [index, distance] of distances.entries()) {
      const nodeId = `n${index + 1}`;
      const chunk = chunkMap({ path: filename, version: "1", markdown }).find((entry) => entry.nodeId === nodeId)!;
      hashes[nodeId] = chunkContentHash(chunk, MODEL);
      await sql`
        insert into bloom_embedding_chunks (workspace_id, document_id, document_version, node_id, chunk_no, content_hash, model_id, embedding)
        values (${workspaceId}, ${document.id}, 1, ${nodeId}, ${chunk.chunkNo}, ${hashes[nodeId]}, ${MODEL}, ${`[${at(distance).join(",")}]`}::vector)
      `;
    }
    return hashes;
  };
  const agent = (name: string, options: { scope?: "read" | "write"; workspaceIds?: string[] } = {}) =>
    db.createAccessToken({ userId: aliceId, name: `${name} ${run}-${++counter}`, scope: options.scope ?? "write", agentName: name, ...(options.workspaceIds ? { workspaceIds: options.workspaceIds } : {}) });
  const setRights = (workspaceId: string, tokenId: string, access: Rights, areas: Record<string, Rights> = {}) => db.setAgentTokenRights({ userId: aliceId, workspaceId, tokenId, rights: { access, areas } });
  const switchTo = (workspaceId: string, enabled: boolean) => sql`update bloom_workspaces set semantic_search_enabled = ${enabled} where id = ${workspaceId}`;

  /** The call of a client to the app: straight to the route handlers. Anything else (the embedding stand-in) goes to the network. */
  const dispatch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const target = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    if (target.origin !== BASE) return originalFetch(input, init);
    const headers = new Headers(init?.headers);
    const path = `${target.pathname}${target.search}`;
    const send = (handler: Handler, params: Record<string, string> = {}) =>
      handler(new Request(`${BASE}${path}`, { method: init?.method ?? "GET", headers, body: init?.body as BodyInit | undefined }), { params: Promise.resolve(params) as Promise<never> });
    if (target.pathname === "/api/mindmaps/agent-access/rights") return send(routes.selfRights.GET);
    if (target.pathname === "/api/mindmaps") return send(routes.mindmaps.GET);
    const semantic = /^\/api\/workspaces\/([^/]+)\/semantic-search$/.exec(target.pathname);
    if (semantic) return send(routes.semantic.POST, { workspaceId: decodeURIComponent(semantic[1]!) });
    const match = /^\/api\/mindmaps\/([^/]+)$/.exec(target.pathname);
    if (match) return send(routes.mindmap.GET, { filename: decodeURIComponent(match[1]!) });
    throw new Error(`unexpected request ${path}`);
  }) as typeof fetch;

  /** The API: the route as a client calls it. */
  const api = async (token: string | null, workspaceId: string, body: unknown) => {
    const response = await dispatch(`${BASE}/api/workspaces/${encodeURIComponent(workspaceId)}/semantic-search`, {
      method: "POST",
      headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), "Content-Type": "application/json" },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
    return { status: response.status, body: (await response.json().catch(() => null)) as Record<string, unknown> | null };
  };
  const hitPaths = (answer: { body: Record<string, unknown> | null }) => ((answer.body?.hits as Array<{ path: string; nodeId: string }>) ?? []).map((hit) => `${hit.path}#${hit.nodeId}`);

  /** The CLI: `agent search … --cloud` with the token in the environment, stdout parsed. */
  const cli = async (token: string, workspaceId: string, text: string, mode: string) => {
    process.env.BLOOMMD_TOKEN = token;
    const out: string[] = [];
    const log = console.log;
    console.log = (...values: unknown[]) => void out.push(values.join(" "));
    try {
      const code = await runAgentCli(["search", text, "--mode", mode, "--cloud", BASE, "--workspace", workspaceId, "--name", "T805"], "test");
      return { code, answer: JSON.parse(out.join("\n")) as { treffer: Array<{ pfad: string; rang?: number; gefunden_durch?: string }>; hinweis?: string; mode?: string } };
    } finally {
      console.log = log;
    }
  };
  /** MCP: `bloommd_search` of the server that `agent mcp --cloud` builds. */
  const mcp = (token: string, workspaceId: string, args: Record<string, unknown>) =>
    knowledgeServerOptions({ cloud: cloudService(BASE, workspaceId, token, "T805") }, "test").call("bloommd_search", { ...args, target: "cloud" }) as Promise<{
      mode?: string;
      hint?: string;
      hits: Array<{ path: string; rank?: number; foundBy?: string; citation?: { source: string; section: { heading: string; nodeId: string }; version: string; excerpt: string; chunkNo: number } }>;
    }>;

  beforeAll(async () => {
    process.env.HOME = home;
    process.env.DATABASE_URL = url;
    process.env.BLOOMMD_SYNC_SECRET = SYNC_SECRET;
    process.env.BLOOMMD_AUTH_SECRET = "semantic-route-auth-secret-with-enough-entropy";
    db = await import("../../apps/app/src/lib/db");
    const postgres = (await import("../../apps/app/node_modules/postgres")).default;
    sql = postgres(url!, { max: 2 });
    await db.migrateMarketSchema();

    const { createRoomManager } = await import("../../packages/sync/src/rooms");
    const { createSyncServer } = await import("../../packages/sync/src/server");
    const { createDatabasePersistence } = await import("../../packages/sync/src/persistence");
    const baseDir = mkdtempSync(join(tmpdir(), "bloom-t805-sync-"));
    const config = { baseDir, port: 0, persistDebounceMs: 20, destroyDelayMs: 20, syncSecret: SYNC_SECRET, databaseUrl: url };
    const roomManager = createRoomManager(config, createDatabasePersistence(url!));
    const { app, websocket } = createSyncServer(roomManager, config);
    const server = Bun.serve({ port: 0, fetch: app.fetch, websocket });
    process.env.BLOOMMD_SYNC_INTERNAL_URL = `http://127.0.0.1:${server.port}`;
    process.env.NEXT_PUBLIC_SYNC_URL = `http://127.0.0.1:${server.port}`;

    // The embedding service stand-in: OpenAI-compatible `POST /v1/embeddings`, the same vector for every text.
    embeddingServer = Bun.serve({
      port: 0,
      async fetch(request) {
        const body = (await request.json()) as { input: string[] };
        embedded.push(...body.input);
        return Response.json({ data: body.input.map((_, index) => ({ index, embedding: QUESTION_VECTOR })) });
      },
    });
    process.env.BLOOMMD_EMBEDDING_URL = `http://127.0.0.1:${embeddingServer.port}`;
    process.env.BLOOMMD_EMBEDDING_MODEL_ID = MODEL;
    process.env.BLOOMMD_EMBEDDING_TIMEOUT_MS = "3000";
    process.env.BLOOMMD_SEMANTIC_MIN_SIMILARITY = "0.5";

    stopSync = async () => {
      await server.stop(true);
      rmSync(baseDir, { recursive: true, force: true });
    };

    const apiRoot = "../../apps/app/src/app/api";
    routes = {
      mindmap: (await import(`${apiRoot}/mindmaps/[filename]/route`)) as unknown as RouteModule,
      mindmaps: (await import(`${apiRoot}/mindmaps/route`)) as unknown as RouteModule,
      selfRights: (await import(`${apiRoot}/mindmaps/agent-access/rights/route`)) as unknown as RouteModule,
      semantic: (await import(`${apiRoot}/workspaces/[workspaceId]/semantic-search/route`)) as unknown as RouteModule,
    };
    aliceId = (await db.upsertMarketUser({ provider: "password", email: `alice-t805-${run}@bloommd.test`, name: "Alice Owner" }))!.id;
    bobId = (await db.upsertMarketUser({ provider: "password", email: `bob-t805-${run}@bloommd.test`, name: "Bob Fremd" }))!.id;
    ownerToken = (await db.createAccessToken({ userId: aliceId, name: `Alice ${run}`, scope: "write" })).token;
    bobToken = (await db.createAccessToken({ userId: bobId, name: `Bob ${run}`, scope: "write" })).token;

    globalThis.fetch = dispatch;
    const sink = (...values: unknown[]) => void logged.push(values.map(String).join(" "));
    console.error = sink;
    console.warn = sink;
  });

  afterAll(async () => {
    globalThis.fetch = originalFetch;
    console.error = originalConsole.error;
    console.warn = originalConsole.warn;
    for (const key of Object.keys(process.env)) if (!(key in originalEnv)) delete process.env[key];
    Object.assign(process.env, originalEnv);
    await embeddingServer?.stop(true);
    await stopSync();
    await sql?.end();
    rmSync(home, { recursive: true, force: true });
  });

  // ---- API ----

  test("API: a token with the right gets the hits of the route as SemanticBackendAnswer (available, modelId, hits), no similarity, no text", async () => {
    const ws = await newWorkspace();
    await mapWithNode(ws, "Learnings › coder – Bahn.md", "Bahnfahrten zahlt die Buchhaltung nach Beleg.", 0.1);
    const answer = await api(ownerToken, ws, { query: QUESTION });
    expect(answer.status).toBe(200);
    expect(Object.keys(answer.body!).sort()).toEqual(["available", "hits", "modelId"]);
    expect(answer.body).toMatchObject({ available: true, modelId: MODEL });
    expect(hitPaths(answer)).toEqual(["Learnings › coder – Bahn.md#n1"]);
    expect(Object.keys((answer.body!.hits as object[])[0]!).sort()).toEqual(["chunkNo", "contentHash", "nodeId", "path"]);
    expect(JSON.stringify(answer.body)).not.toMatch(/similarity|score|distance|Buchhaltung/);
    expect(embedded).toContain(QUESTION);
  });

  test("API: an agent token sees only the areas it may read; a read-only token may ask; no entry = kein (E4 = V2)", async () => {
    const ws = await newWorkspace();
    await mapWithNode(ws, "Learnings › coder – Offen.md", "Etwas Lesbares zur Bahn.", 0.3);
    await mapWithNode(ws, "Gehalt – Liste.md", `${CANARY} steht hier, näher an der Frage.`, 0.05);
    const reader = await agent("Leser", { scope: "read", workspaceIds: [ws] });
    await setRights(ws, reader.id, "kein", { "Learnings/coder": "read" });
    const allowed = await api(reader.token, ws, { query: QUESTION });
    expect(allowed.status).toBe(200);
    expect(hitPaths(allowed)).toEqual(["Learnings › coder – Offen.md#n1"]);
    expect(JSON.stringify(allowed.body)).not.toMatch(/Gehalt/);

    const blind = await agent("Ohne Eintrag", { workspaceIds: [ws] });
    const none = await api(blind.token, ws, { query: QUESTION });
    expect(none.status).toBe(200);
    expect(none.body).toEqual({ available: true, modelId: MODEL, hits: [] });

    // The member (a person's full token) reads the whole workspace.
    expect(hitPaths(await api(ownerToken, ws, { query: QUESTION }))).toEqual(["Gehalt – Liste.md#n1", "Learnings › coder – Offen.md#n1"]);
    // A right taken away applies to the very next question (F6: no rights cache).
    await setRights(ws, reader.id, "kein");
    expect(hitPaths(await api(reader.token, ws, { query: QUESTION }))).toEqual([]);
  });

  test("API @t1312: a card with several matching sections appears once with its best section; the second card follows at rank 2; no path twice", async () => {
    const ws = await newWorkspace();
    // Three sections of one card match the question; section 2 is the nearest. A second card is farther than all three.
    const hashes = await mapWithNodes(ws, "Learnings › coder – Mehrere Abschnitte.md", [0.4, 0.1, 0.3]);
    const second = await mapWithNodes(ws, "Learnings › coder – Zweite Karte.md", [0.6]);
    const answer = await api(ownerToken, ws, { query: QUESTION });
    expect(answer.status).toBe(200);
    expect(answer.body).toMatchObject({ available: true, modelId: MODEL });
    const hits = answer.body!.hits as Array<{ path: string; nodeId: string; chunkNo: number; contentHash: string }>;
    expect(hits).toEqual([
      { path: "Learnings › coder – Mehrere Abschnitte.md", nodeId: "n2", chunkNo: expect.any(Number), contentHash: hashes.n2 },
      { path: "Learnings › coder – Zweite Karte.md", nodeId: "n1", chunkNo: expect.any(Number), contentHash: second.n1 },
    ]);
    expect(new Set(hits.map((hit) => hit.path)).size).toBe(hits.length);
    expect(Object.keys(answer.body!).sort()).toEqual(["available", "hits", "modelId"]);
    expect(JSON.stringify(answer.body)).not.toMatch(/similarity|score|distance|rank/);
  });

  test("API @t1312: the same holds for an agent token, and a card outside its rights stays out even when it is nearer", async () => {
    const ws = await newWorkspace();
    await mapWithNodes(ws, "Gehalt – Liste.md", [0.01, 0.02]);
    const hashes = await mapWithNodes(ws, "Learnings › coder – Offen.md", [0.5, 0.2, 0.3]);
    await mapWithNodes(ws, "Learnings › coder – Weiter hinten.md", [0.7, 0.8]);
    const reader = await agent("Leser T1312", { scope: "read", workspaceIds: [ws] });
    await setRights(ws, reader.id, "kein", { "Learnings/coder": "read" });
    const answer = await api(reader.token, ws, { query: QUESTION });
    expect(answer.status).toBe(200);
    expect(hitPaths(answer)).toEqual(["Learnings › coder – Offen.md#n2", "Learnings › coder – Weiter hinten.md#n1"]);
    expect((answer.body!.hits as Array<{ contentHash: string }>)[0]!.contentHash).toBe(hashes.n2);
    expect(JSON.stringify(answer.body)).not.toMatch(/Gehalt/);
  });

  test("API @t1312: `perCard: false` (the client of the hybrid search) still gets one hit per node, the nearest first", async () => {
    const ws = await newWorkspace();
    await mapWithNodes(ws, "Learnings › coder – Mehrere Abschnitte.md", [0.4, 0.1]);
    await mapWithNodes(ws, "Learnings › coder – Zweite Karte.md", [0.2]);
    expect(hitPaths(await api(ownerToken, ws, { query: QUESTION, perCard: false }))).toEqual([
      "Learnings › coder – Mehrere Abschnitte.md#n2",
      "Learnings › coder – Zweite Karte.md#n1",
      "Learnings › coder – Mehrere Abschnitte.md#n1",
    ]);
    // Not set (a plain REST caller) or true: one hit per card.
    for (const body of [{ query: QUESTION }, { query: QUESTION, perCard: true }]) {
      expect(hitPaths(await api(ownerToken, ws, body))).toEqual(["Learnings › coder – Mehrere Abschnitte.md#n2", "Learnings › coder – Zweite Karte.md#n1"]);
    }
  });

  test("API: 404 for a workspace of someone else or one the token is not bound to, 400 for a missing question; no question in any answer", async () => {
    const ws = await newWorkspace();
    const other = await newWorkspace();
    await mapWithNode(ws, "Learnings › coder – Bahn.md", "Text.", 0.1);
    const foreign = await api(bobToken, ws, { query: QUESTION });
    expect(foreign.status).toBe(404);
    const bound = await agent("Gebunden", { workspaceIds: [ws] });
    await setRights(ws, bound.id, "read");
    const elsewhere = await api(bound.token, other, { query: QUESTION });
    expect(elsewhere.status).toBe(404);
    for (const body of [{}, { query: "   " }, { query: 7 }, "not json"]) {
      const bad = await api(ownerToken, ws, body);
      expect(bad.status).toBe(400);
      expect(JSON.stringify(bad.body)).not.toContain("not json");
    }
    for (const response of [foreign, elsewhere]) expect(JSON.stringify(response.body)).not.toContain(QUESTION);
    // `current` is the workspace the token is bound to.
    expect(hitPaths(await api(bound.token, "current", { query: QUESTION }))).toEqual(["Learnings › coder – Bahn.md#n1"]);
  });

  test("API: switch off, no embedding service, service unreachable, no tau: available false with status 200 and no hit; nothing of the question in a log", async () => {
    const off = await newWorkspace(false);
    await mapWithNode(off, "Learnings › coder – Bahn.md", "Text.", 0.1);
    const unavailable = { available: false, modelId: "", hits: [] };
    logged.length = 0;
    const secret = `Frage-${run}-nicht-loggen`;
    const asked = async (workspaceId: string) => api(ownerToken, workspaceId, { query: secret });
    expect((await asked(off)).body).toEqual(unavailable);
    expect((await asked(off)).status).toBe(200);

    const on = await newWorkspace();
    await mapWithNode(on, "Learnings › coder – Bahn.md", "Text.", 0.1);
    expect(hitPaths(await asked(on))).toEqual(["Learnings › coder – Bahn.md#n1"]);
    const keep = { url: process.env.BLOOMMD_EMBEDDING_URL, tau: process.env.BLOOMMD_SEMANTIC_MIN_SIMILARITY, dimension: process.env.BLOOMMD_EMBEDDING_DIMENSION };
    try {
      delete process.env.BLOOMMD_EMBEDDING_URL;
      expect((await asked(on)).body).toEqual(unavailable);
      process.env.BLOOMMD_EMBEDDING_URL = "http://127.0.0.1:1";
      expect((await asked(on)).body).toEqual(unavailable);
      process.env.BLOOMMD_EMBEDDING_URL = keep.url;
      process.env.BLOOMMD_EMBEDDING_DIMENSION = "512";
      expect((await asked(on)).body).toEqual(unavailable);
      delete process.env.BLOOMMD_EMBEDDING_DIMENSION;
      delete process.env.BLOOMMD_SEMANTIC_MIN_SIMILARITY;
      expect((await asked(on)).body).toEqual(unavailable);
    } finally {
      process.env.BLOOMMD_EMBEDDING_URL = keep.url;
      process.env.BLOOMMD_SEMANTIC_MIN_SIMILARITY = keep.tau;
      if (keep.dimension === undefined) delete process.env.BLOOMMD_EMBEDDING_DIMENSION;
      else process.env.BLOOMMD_EMBEDDING_DIMENSION = keep.dimension;
    }
    expect(logged.join("\n")).not.toContain(secret);
    // Back on: the same question gets its hit again.
    expect(hitPaths(await asked(on))).toEqual(["Learnings › coder – Bahn.md#n1"]);
  });

  // ---- CLI and MCP over the real route ----

  test("CLI: switch on, hybrid and semantic give the hits with rank and foundBy; switch off or service gone gives the keyword hits and the hint", async () => {
    const ws = await newWorkspace();
    const word = `Schlüssel${run}`;
    await mapWithNode(ws, "Learnings › coder – Beides.md", `Hier steht ${word} im Satz.`, 0.3);
    await mapWithNode(ws, "Learnings › coder – Nur Vektor.md", "Ganz andere Wörter, aber nah an der Frage.", 0.1);
    await mapWithNode(ws, "Learnings › coder – Nur Wort.md", `Auch ${word} steht hier, ohne Bezug.`, 5);
    const bot = await agent("Cli", { workspaceIds: [ws] });
    await setRights(ws, bot.id, "read", { "Learnings/coder": "read" });

    const hybrid = await cli(bot.token, ws, word, "hybrid");
    expect(hybrid.code).toBe(0);
    expect(hybrid.answer.hinweis).toBeUndefined();
    expect(hybrid.answer.treffer[0]).toMatchObject({ pfad: "Learnings › coder – Beides.md", rang: 1, gefunden_durch: "beides" });
    expect(Object.fromEntries(hybrid.answer.treffer.map((hit) => [hit.pfad, hit.gefunden_durch]))).toMatchObject({ "Learnings › coder – Nur Vektor.md": "semantisch", "Learnings › coder – Nur Wort.md": "lexikalisch" });
    const semantic = await cli(bot.token, ws, QUESTION, "semantic");
    expect(semantic.answer.hinweis).toBeUndefined();
    expect(semantic.answer.treffer.map((hit) => hit.pfad)).toEqual(["Learnings › coder – Nur Vektor.md", "Learnings › coder – Beides.md"]);

    // Switch off: the keyword hits and the hint.
    await switchTo(ws, false);
    const keyword = await cli(bot.token, ws, word, "keyword");
    const off = await cli(bot.token, ws, word, "hybrid");
    expect(off.answer.hinweis).toBe(HINT);
    expect(off.answer.treffer.map((hit) => hit.pfad).sort()).toEqual(keyword.answer.treffer.map((hit) => hit.pfad).sort());
    expect((await cli(bot.token, ws, QUESTION, "semantic")).answer).toMatchObject({ treffer: [], anzahl: 0, hinweis: HINT_QUESTION });
    // Switch on, service gone: the same.
    await switchTo(ws, true);
    const keep = process.env.BLOOMMD_EMBEDDING_URL;
    logged.length = 0;
    process.env.BLOOMMD_EMBEDDING_URL = "http://127.0.0.1:1";
    try {
      const gone = await cli(bot.token, ws, word, "hybrid");
      expect(gone.code).toBe(0);
      expect(gone.answer.hinweis).toBe(HINT);
      expect(gone.answer.treffer.map((hit) => hit.pfad).sort()).toEqual(keyword.answer.treffer.map((hit) => hit.pfad).sort());
      expect((await cli(bot.token, ws, QUESTION, "semantic")).answer).toMatchObject({ treffer: [], hinweis: HINT_QUESTION });
    } finally {
      process.env.BLOOMMD_EMBEDDING_URL = keep;
    }
    expect(logged.join("\n")).not.toContain(QUESTION);
    expect(logged.join("\n")).not.toContain(word);
    // mode keyword: unchanged, with the key set of before.
    expect(Object.keys(keyword.answer).sort()).toEqual(["anzahl", "gesamt", "limit", "treffer"]);
  });

  test("MCP: switch on, semantic gives the hits with the citation of the living card and no hint; hybrid fuses; off or gone: keyword hits plus hint", async () => {
    const ws = await newWorkspace();
    const word = `Mcpwort${run}`;
    const text = "Bahnfahrten zahlt die Buchhaltung nach Beleg.";
    await mapWithNode(ws, "Learnings › coder – Bahn.md", text, 0.1);
    await mapWithNode(ws, "Learnings › coder – Wort.md", `Hier steht ${word}.`, 5);
    const bot = await agent("Mcp", { workspaceIds: [ws] });
    await setRights(ws, bot.id, "read", { "Learnings/coder": "read" });

    const semantic = await mcp(bot.token, ws, { query: QUESTION, mode: "semantic" });
    expect(semantic.hint).toBeUndefined();
    expect(semantic.mode).toBe("semantic");
    expect(semantic.hits.map((hit) => [hit.path, hit.rank, hit.foundBy])).toEqual([["Learnings › coder – Bahn.md", 1, "semantisch"]]);
    const read = await cloudService(BASE, ws, bot.token, "T805").getMap("Learnings › coder – Bahn.md");
    expect(semantic.hits[0]!.citation).toEqual({ source: "Learnings › coder – Bahn.md", section: { heading: "Regel", nodeId: "n1" }, version: read.version, chunkNo: 0, excerpt: text });
    expect(JSON.stringify(semantic)).not.toMatch(/similarity|score|distance|contentHash/i);

    const hybrid = await mcp(bot.token, ws, { query: word, mode: "hybrid" });
    expect(hybrid.hint).toBeUndefined();
    expect(Object.fromEntries(hybrid.hits.map((hit) => [hit.path, hit.foundBy]))).toMatchObject({ "Learnings › coder – Bahn.md": "semantisch", "Learnings › coder – Wort.md": "lexikalisch" });

    const keyword = await mcp(bot.token, ws, { query: word });
    await switchTo(ws, false);
    expect(await mcp(bot.token, ws, { query: word, mode: "hybrid" })).toEqual({ ...keyword, mode: "hybrid", hint: HINT });
    expect(await mcp(bot.token, ws, { query: QUESTION, mode: "semantic" })).toEqual({ query: QUESTION, mode: "semantic", hits: [], hint: HINT_QUESTION });
    await switchTo(ws, true);
    const keep = process.env.BLOOMMD_EMBEDDING_URL;
    process.env.BLOOMMD_EMBEDDING_URL = "http://127.0.0.1:1";
    try {
      expect(await mcp(bot.token, ws, { query: word, mode: "hybrid" })).toEqual({ ...keyword, mode: "hybrid", hint: HINT });
      expect(await mcp(bot.token, ws, { query: QUESTION, mode: "semantic" })).toEqual({ query: QUESTION, mode: "semantic", hits: [], hint: HINT_QUESTION });
    } finally {
      process.env.BLOOMMD_EMBEDDING_URL = keep;
    }
    // mode absent = mode keyword = as before.
    expect(Object.keys(keyword)).toEqual(["query", "hits"]);
    expect(JSON.stringify(await mcp(bot.token, ws, { query: word, mode: "keyword" }))).toBe(JSON.stringify(keyword));
  });

  test("leak matrix over the three channels: a card of an area the agent may not read, closer to the question than the allowed one, is in no answer", async () => {
    const ws = await newWorkspace();
    await mapWithNode(ws, "Learnings › coder – Offen.md", "Etwas Lesbares zur Bahn.", 0.3);
    await mapWithNode(ws, "Gehalt – Geheim.md", `${CANARY}: die Gehaltsliste, ganz nah an der Frage.`, 0.05);
    const members = [
      { name: "Nur Lernen", rights: { access: "kein" as Rights, areas: { "Learnings/coder": "read" as Rights } }, sees: ["Learnings › coder – Offen.md"] },
      { name: "Alles kein", rights: { access: "kein" as Rights, areas: {} }, sees: [] },
    ];
    for (const member of members) {
      const bot = await agent(member.name, { workspaceIds: [ws] });
      await setRights(ws, bot.id, member.rights.access, member.rights.areas);
      const answers: string[] = [];
      const route = await api(bot.token, ws, { query: QUESTION });
      answers.push(JSON.stringify(route.body));
      expect(hitPaths(route).map((entry) => entry.split("#")[0])).toEqual(member.sees);
      for (const mode of ["semantic", "hybrid"] as const) {
        const viaMcp = await mcp(bot.token, ws, { query: `${QUESTION} Gehalt`, mode, includeStale: true });
        answers.push(JSON.stringify(viaMcp));
        expect(viaMcp.hits.map((hit) => hit.path).filter((path) => !member.sees.includes(path))).toEqual([]);
        const viaCli = await cli(bot.token, ws, `${QUESTION} Gehalt`, mode);
        answers.push(JSON.stringify(viaCli.answer));
        expect(viaCli.answer.treffer.map((hit) => hit.pfad).filter((path) => !member.sees.includes(path))).toEqual([]);
      }
      for (const text of answers) expect(text).not.toMatch(new RegExp(`${CANARY}|Gehalt – Geheim|Gehaltsliste`));
    }
  });
});
