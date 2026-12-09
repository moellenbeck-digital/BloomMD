/**
 * Hybrid search and citation path (#695, W12-7; docs/SEMANTISCHE-SUCHE.md 3.1, 3.3, 3.4, 4.2 F5) against a real Postgres with
 * pgvector: `KnowledgeService.search` with `mode` over the cloud store (the real routes of the app, as in
 * search-read-boundary-db.integration.test.ts) and the real semantic side (`createSemanticBackend` over `semanticSearch`, #694).
 * The question is embedded by a function that is passed in and returns a FIXED vector; the chunks carry fixed vectors as in
 * @t694, so no embedding service is needed. Cases: the quote from the living text, hash mismatch, the right taken away between
 * the search and the quote, an agent without a rights entry, the minimum similarity tau (also as a condition of the statement),
 * the fusion with the keyword list, the answer without the semantic side, and `mode` absent / `keyword` = as before.
 * Runs only with BLOOMMD_TEST_DATABASE_URL (a throwaway database on `pgvector/pgvector:pg17`; it is migrated here). Tag: @t695.
 */
import { chunkContentHash, chunkMap } from "../../packages/core/src/chunking";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CloudKnowledgeStore } from "../../packages/wiki-cli/src/knowledge-store";
import { KnowledgeService } from "../../packages/wiki-cli/src/knowledge-service";
import type { SemanticBackend } from "../../packages/core/src/hybrid-ranking";
import { testDatabaseUrl } from "./db-test-url";

const url = testDatabaseUrl();
const SYNC_SECRET = "hybrid-search-sync-secret-with-enough-entropy";
const BASE = "https://app.bloommd.test";
const MODEL = "test-model:1024";
const EMPTY = (query: string, mode: string) => JSON.stringify({ query, mode, hits: [] });

type Handler = (request: Request, context: { params: Promise<never> }) => Promise<Response>;
type RouteModule = Record<"GET" | "POST" | "PUT" | "PATCH" | "DELETE", Handler>;
type Rights = "kein" | "read" | "propose" | "write";

describe.skipIf(!url)("hybrid search and citation path @t695 (Postgres with pgvector, real routes)", () => {
  let db: typeof import("../../apps/app/src/lib/db");
  let backendModule: typeof import("../../apps/app/src/lib/semantic-backend");
  let search: typeof import("../../apps/app/src/lib/semantic-search");
  let sql: import("../../apps/app/node_modules/postgres").Sql;
  let stopSync: () => Promise<void> = async () => undefined;
  const run = Date.now().toString(36);
  let counter = 0;
  const stateDir = mkdtempSync(join(tmpdir(), "bloom-t695-state-"));
  let routes: { mindmap: RouteModule; mindmaps: RouteModule; selfRights: RouteModule };
  let aliceId: string;
  let ownerToken: string;

  /** A vector with the given entries; the question is `vec([0, 1])`. A chunk at(d) has the cosine similarity 1 / sqrt(1 + d^2) to it. */
  const vec = (...entries: Array<[number, number]>) => {
    const values = new Array<number>(1024).fill(0);
    for (const [index, value] of entries) values[index] = value;
    return values;
  };
  const QUESTION = vec([0, 1]);
  const at = (distance: number) => vec([0, 1], [1, distance]);
  const embed = async () => ({ modelId: MODEL, vector: QUESTION });

  const newWorkspace = async (enabled = true) => {
    const id = (await db.createTeamWorkspace({ userId: aliceId, name: `Hybrid ${run}-${++counter}` })).id;
    if (enabled) await sql`update bloom_workspaces set semantic_search_enabled = true where id = ${id}`;
    return id;
  };
  const markdownOf = (title: string, nodes: Array<{ id: string; heading: string; text: string }>) =>
    `# ${title} <!-- bloommd:id=root -->\n\n${nodes.map((node) => `## ${node.heading} <!-- bloommd:id=${node.id} -->\n\n${node.text}\n`).join("\n")}`;
  const card = (workspaceId: string, filename: string, markdown: string) => db.writeCloudDocument({ userId: aliceId, workspaceId, filename, markdown, frontmatter: {} });
  /** Index the chunk of `nodeId` of a card as the indexer would: the hash of the chunk as cut from `markdown`, a fixed vector. */
  const index = async (workspaceId: string, documentId: string, filename: string, markdown: string, nodeId: string, distance: number) => {
    const chunk = chunkMap({ path: filename, version: "1", markdown }).find((entry) => entry.nodeId === nodeId)!;
    await sql`
      insert into bloom_embedding_chunks (workspace_id, document_id, document_version, node_id, chunk_no, content_hash, model_id, embedding)
      values (${workspaceId}, ${documentId}, 1, ${chunk.nodeId}, ${chunk.chunkNo}, ${chunkContentHash(chunk, MODEL)}, ${MODEL}, ${`[${at(distance).join(",")}]`}::vector)
    `;
    return chunk;
  };
  /** One card with one node `n1` (text `text`), indexed at `distance`. */
  const mapWithNode = async (workspaceId: string, filename: string, text: string, distance: number) => {
    const markdown = markdownOf(filename, [{ id: "n1", heading: `Abschnitt ${filename}`, text }]);
    const document = await card(workspaceId, filename, markdown);
    const chunk = await index(workspaceId, document.id, filename, markdown, "n1", distance);
    return { id: document.id, markdown, chunk };
  };

  const agent = async (name: string) => (await db.createAccessToken({ userId: aliceId, name: `${name} ${run}-${++counter}`, scope: "write", agentName: name }));
  const setRights = (workspaceId: string, tokenId: string, access: Rights, areas: Record<string, Rights> = {}) => db.setAgentTokenRights({ userId: aliceId, workspaceId, tokenId, rights: { access, areas } });

  /** The cloud store of one token; its HTTP calls go straight to the route handlers of the app. */
  const serviceOf = (workspaceId: string, token: string, label: string, semantic?: SemanticBackend) => {
    const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const target = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
      const headers = new Headers(init?.headers);
      headers.set("X-BloomMD-Workspace-ID", workspaceId);
      const path = `${target.pathname}${target.search}`;
      const send = (handler: Handler, params: Record<string, string> = {}) =>
        handler(new Request(`${BASE}${path}`, { method: init?.method ?? "GET", headers, body: init?.body as BodyInit | undefined }), { params: Promise.resolve(params) as Promise<never> });
      if (target.pathname === "/api/mindmaps/agent-access/rights") return send(routes.selfRights.GET);
      if (target.pathname === "/api/mindmaps") return send(routes.mindmaps.GET);
      const match = /^\/api\/mindmaps\/([^/]+)$/.exec(target.pathname);
      if (match) return send(routes.mindmap.GET, { filename: decodeURIComponent(match[1]!) });
      throw new Error(`unexpected request ${path}`);
    }) as typeof fetch;
    return new KnowledgeService(new CloudKnowledgeStore({ url: BASE, token, workspaceId, stateDir, fetch: fetcher }), label, semantic ? { semantic } : {});
  };
  const backend = (workspaceId: string, identity: import("../../apps/app/src/lib/auth").ApiRequestIdentity, minSimilarity: number | null = 0.5, options: { embed?: typeof embed | null } = {}) =>
    backendModule.createSemanticBackend({ workspaceId, identity, embed: options.embed === undefined ? embed : options.embed, minSimilarity });
  /** The identities of the requests (#694): the backend derives its actor from them and from nothing else. */
  const memberIdentity = (): import("../../apps/app/src/lib/auth").ApiRequestIdentity => ({ authKind: "session", userId: aliceId });
  const agentIdentity = (tokenId: string): import("../../apps/app/src/lib/auth").ApiRequestIdentity => ({ authKind: "access-token", userId: aliceId, tokenId, agentName: "Bot" });
  const asMember = () => ({ kind: "member", userId: aliceId }) as const;
  const paths = (answer: { hits: Array<{ path: string; nodeId: string }> }) => answer.hits.map((hit) => `${hit.path}#${hit.nodeId}`);

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    process.env.BLOOMMD_SYNC_SECRET = SYNC_SECRET;
    process.env.BLOOMMD_AUTH_SECRET = "hybrid-search-auth-secret-with-enough-entropy";
    db = await import("../../apps/app/src/lib/db");
    backendModule = await import("../../apps/app/src/lib/semantic-backend");
    search = await import("../../apps/app/src/lib/semantic-search");
    const postgres = (await import("../../apps/app/node_modules/postgres")).default;
    sql = postgres(url!, { max: 2 });
    await db.migrateMarketSchema();

    const { createRoomManager } = await import("../../packages/sync/src/rooms");
    const { createSyncServer } = await import("../../packages/sync/src/server");
    const { createDatabasePersistence } = await import("../../packages/sync/src/persistence");
    const baseDir = mkdtempSync(join(tmpdir(), "bloom-t695-sync-"));
    const config = { baseDir, port: 0, persistDebounceMs: 20, destroyDelayMs: 20, syncSecret: SYNC_SECRET, databaseUrl: url };
    const roomManager = createRoomManager(config, createDatabasePersistence(url!));
    const { app, websocket } = createSyncServer(roomManager, config);
    const server = Bun.serve({ port: 0, fetch: app.fetch, websocket });
    process.env.BLOOMMD_SYNC_INTERNAL_URL = `http://127.0.0.1:${server.port}`;
    process.env.NEXT_PUBLIC_SYNC_URL = `http://127.0.0.1:${server.port}`;
    stopSync = async () => {
      await server.stop(true);
      rmSync(baseDir, { recursive: true, force: true });
      rmSync(stateDir, { recursive: true, force: true });
    };

    const apiRoot = "../../apps/app/src/app/api";
    routes = {
      mindmap: (await import(`${apiRoot}/mindmaps/[filename]/route`)) as unknown as RouteModule,
      mindmaps: (await import(`${apiRoot}/mindmaps/route`)) as unknown as RouteModule,
      selfRights: (await import(`${apiRoot}/mindmaps/agent-access/rights/route`)) as unknown as RouteModule,
    };

    aliceId = (await db.upsertMarketUser({ provider: "password", email: `alice-t695-${run}@bloommd.test`, name: "Alice Owner" }))!.id;
    ownerToken = (await db.createAccessToken({ userId: aliceId, name: `Alice ${run}`, scope: "write" })).token;
  });

  afterAll(async () => {
    await stopSync();
    await sql?.end();
  });

  test("the quote comes from the living text: chunk text word for word, the version read now, chunkNo; no similarity value anywhere", async () => {
    const ws = await newWorkspace();
    const text = "Rabatte staffeln sich nach Abnahmemenge, ohne ein Wort der Frage.";
    await mapWithNode(ws, "G – Rabattstaffel.md", text, 0.1);
    const service = serviceOf(ws, ownerToken, "Alice", backend(ws, memberIdentity()));
    const answer = await service.search("Was kostet es bei großen Mengen?", { mode: "semantic" });
    expect(answer.mode).toBe("semantic");
    expect(paths(answer)).toEqual(["G – Rabattstaffel.md#n1"]);
    const [hit] = answer.hits;
    expect(hit!.foundBy).toBe("semantisch");
    expect(hit!.rank).toBe(1);
    const read = await service.getMap("G – Rabattstaffel.md");
    expect(hit!.citation).toEqual({
      source: "G – Rabattstaffel.md",
      section: { heading: "Abschnitt G – Rabattstaffel.md", nodeId: "n1" },
      version: read.version,
      chunkNo: 0,
      excerpt: text,
    });
    expect((await service.getNode("G – Rabattstaffel.md", "n1")).node.content).toContain(hit!.citation!.excerpt);
    expect(JSON.stringify(answer)).not.toMatch(/distance|similarity|score|contentHash/i);
  });

  test("hash mismatch: the card changed after it was indexed, so the semantic hit is gone and the old text is not quoted", async () => {
    const ws = await newWorkspace();
    const { markdown } = await mapWithNode(ws, "G – Reisekosten.md", "Alter Text der Reiseregel.", 0.1);
    const service = serviceOf(ws, ownerToken, "Alice", backend(ws, memberIdentity()));
    expect(paths(await service.search("Reise", { mode: "semantic" }))).toEqual(["G – Reisekosten.md#n1"]);
    // The text of the node changes; the index still holds the old chunk (the indexer is behind).
    await card(ws, "G – Reisekosten.md", markdown.replace("Alter Text", "Neuer Text"));
    const gone = await service.search("Reise", { mode: "semantic" });
    expect(JSON.stringify(gone)).toBe(EMPTY("Reise", "semantic"));
    expect(JSON.stringify(gone)).not.toContain("Alter Text");
  });

  test("the right is taken away between the search and the quote: the hit is dropped, the answer is that of a search that found nothing (F5)", async () => {
    const ws = await newWorkspace();
    await mapWithNode(ws, "G – Offen.md", "Etwas Lesbares.", 0.1);
    await mapWithNode(ws, "B – Gehalt.md", "Die Gehaltsliste steht hier.", 0.05);
    const bot = await agent("Entzug");
    await setRights(ws, bot.id, "read");
    const inner = backend(ws, agentIdentity(bot.id));
    let armed = false;
    // The semantic search ran with the right in place; then the owner sets B to `kein`, before the quote is cut.
    const revoking: SemanticBackend = {
      async search(query, options) {
        const answer = await inner.search(query, options);
        if (armed) await setRights(ws, bot.id, "read", { B: "kein" });
        return answer;
      },
    };
    const service = serviceOf(ws, bot.token, "Entzug", revoking);
    expect(paths(await service.search("Frage", { mode: "semantic" }))).toEqual(["B – Gehalt.md#n1", "G – Offen.md#n1"]);
    armed = true;
    const after = await service.search("Frage", { mode: "semantic" });
    expect(paths(after)).toEqual(["G – Offen.md#n1"]);
    expect(JSON.stringify(after)).not.toMatch(/Gehalt/);
    // All hits unreadable: byte-equal to an empty answer.
    await setRights(ws, bot.id, "read");
    const everything: SemanticBackend = {
      async search(query, options) {
        const answer = await inner.search(query, options);
        await setRights(ws, bot.id, "kein");
        return answer;
      },
    };
    const none = await serviceOf(ws, bot.token, "Entzug", everything).search("Frage", { mode: "semantic" });
    expect(JSON.stringify(none)).toBe(EMPTY("Frage", "semantic"));
  });

  test("an agent without a rights entry gets nothing (E4 = V2: kein), in every mode", async () => {
    const ws = await newWorkspace();
    await mapWithNode(ws, "G – Offen.md", "Gemeinwort im Text.", 0.1);
    const bot = await agent("Ohne Eintrag");
    const service = serviceOf(ws, bot.token, "Ohne Eintrag", backend(ws, agentIdentity(bot.id)));
    expect(JSON.stringify(await service.search("Gemeinwort", { mode: "semantic" }))).toBe(EMPTY("Gemeinwort", "semantic"));
    expect(JSON.stringify(await service.search("Gemeinwort", { mode: "hybrid" }))).toBe(EMPTY("Gemeinwort", "hybrid"));
    expect((await service.search("Gemeinwort")).hits).toEqual([]);
    // The same token with an entry sees the card.
    await setRights(ws, bot.id, "read", { G: "read" });
    expect(paths(await service.search("Gemeinwort", { mode: "hybrid" }))).toEqual(["G – Offen.md#n1"]);
  });

  test("tau: only chunks at least as similar as tau count; tau is a condition of the statement; without tau there is no semantic side", async () => {
    const ws = await newWorkspace();
    // Cosine similarity to the question: 0.1 -> 0.995, 1 -> 0.707, 3 -> 0.316.
    await mapWithNode(ws, "G – Nah.md", "Sehr nah.", 0.1);
    await mapWithNode(ws, "G – Mittel.md", "Mittel weit.", 1);
    await mapWithNode(ws, "G – Fern.md", "Weit weg.", 3);
    const ask = (minSimilarity: number | null) => serviceOf(ws, ownerToken, "Alice", backend(ws, memberIdentity(), minSimilarity)).search("Frage", { mode: "semantic" });
    expect(paths(await ask(0.9))).toEqual(["G – Nah.md#n1"]);
    expect(paths(await ask(0.5))).toEqual(["G – Nah.md#n1", "G – Mittel.md#n1"]);
    expect(paths(await ask(0.1))).toEqual(["G – Nah.md#n1", "G – Mittel.md#n1", "G – Fern.md#n1"]);
    expect(paths(await ask(0.999))).toEqual([]);
    // No tau: no semantic side, and the hint says so; the keyword side of hybrid goes on.
    expect(await ask(null)).toEqual({ query: "Frage", mode: "semantic", hits: [], hint: "semantisch nicht verfügbar" });

    // Below `semanticSearch`: no tau, an invalid tau, a tau of NaN are an empty answer, byte for byte; never "everything".
    const input = { workspaceId: ws, actor: asMember(), vector: QUESTION, modelId: MODEL };
    const empty = JSON.stringify({ hits: [] });
    for (const minSimilarity of [undefined, null, Number.NaN, 2, -2, Number.POSITIVE_INFINITY]) {
      expect(JSON.stringify(await search.semanticSearch({ ...input, minSimilarity }))).toBe(empty);
    }
    expect((await search.semanticSearch({ ...input, minSimilarity: 0.5 })).hits.map((hit) => hit.path)).toEqual(["G – Nah.md", "G – Mittel.md"]);
    // The answer holds the chunk number and the hash for the citation path, and no similarity value.
    const answer = await search.semanticSearch({ ...input, minSimilarity: 0.9 });
    expect(Object.keys(answer.hits[0]!).sort()).toEqual(["chunkNo", "contentHash", "documentId", "nodeId", "path", "rank"]);
    expect(answer.hits[0]!.contentHash).toMatch(/^sha256:[0-9a-f]{64}$/);

    // The plan: the condition on the distance is one of the conditions below the sort (it is no filter of the answer).
    const raw = await search.explainSemanticSearch({ ...input, minSimilarity: 0.9 });
    expect(JSON.stringify(raw)).toMatch(/<=>/);
    const conditions: string[] = [];
    (function collect(node: Record<string, unknown>) {
      for (const key of ["Filter", "Index Cond", "Join Filter"]) if (typeof node[key] === "string") conditions.push(node[key] as string);
      for (const child of (node.Plans as Array<Record<string, unknown>> | undefined) ?? []) collect(child);
    })((raw as Array<{ Plan: Record<string, unknown> }>)[0]!.Plan);
    expect(conditions.join("\n")).toMatch(/<=>/);
  });

  test("hybrid: a node in both lists comes before nodes that are in one list only; foundBy; the keyword hit keeps its citation of #667", async () => {
    const ws = await newWorkspace();
    const word = `Schlüssel${run}`;
    const both = await mapWithNode(ws, "G – Beides.md", `Hier steht das Wort ${word} im Satz.`, 0.3);
    await mapWithNode(ws, "G – Nur Vektor.md", "Ganz andere Wörter, aber nah an der Frage.", 0.1);
    // Only keyword: not indexed.
    await card(ws, "G – Nur Wort.md", markdownOf("Nur Wort", [{ id: "n1", heading: "Abschnitt Nur Wort", text: `Auch ${word} steht hier.` }]));
    const service = serviceOf(ws, ownerToken, "Alice", backend(ws, memberIdentity()));
    const answer = await service.search(word, { mode: "hybrid" });
    expect(answer.hint).toBeUndefined();
    expect(paths(answer)[0]).toBe("G – Beides.md#n1");
    expect(answer.hits[0]!.foundBy).toBe("beides");
    expect(Object.fromEntries(answer.hits.map((hit) => [hit.path, hit.foundBy]))).toMatchObject({ "G – Beides.md": "beides", "G – Nur Vektor.md": "semantisch", "G – Nur Wort.md": "lexikalisch" });
    // The node of both lists has the keyword citation (the line with the word), not the chunk.
    expect(answer.hits[0]!.citation!.excerpt).toContain(word);
    expect(answer.hits[0]!.citation).not.toHaveProperty("chunkNo");
    // A node that is only semantic has the chunk quote.
    const vector = answer.hits.find((hit) => hit.path === "G – Nur Vektor.md")!;
    expect(vector.citation!.chunkNo).toBe(0);
    expect(vector.citation!.excerpt).toBe("Ganz andere Wörter, aber nah an der Frage.");
    expect(both.chunk.text).toContain(word);
  });

  test("without a semantic side: switch off, no embedding, outside the workspace: hybrid = the keyword hits plus the hint, semantic = nothing plus the hint", async () => {
    const off = await newWorkspace(false);
    const word = `Wort${run}`;
    await card(off, "G – Karte.md", markdownOf("Karte", [{ id: "n1", heading: "Abschnitt", text: `Hier ${word}.` }]));
    const keyword = await serviceOf(off, ownerToken, "Alice").search(word);
    expect(keyword.hits.length).toBeGreaterThan(0);
    for (const semantic of [backend(off, memberIdentity()), backend(off, memberIdentity(), 0.5, { embed: null })]) {
      const service = serviceOf(off, ownerToken, "Alice", semantic);
      const hybrid = await service.search(word, { mode: "hybrid" });
      expect(hybrid).toEqual({ ...keyword, mode: "hybrid", hint: "semantisch nicht verfügbar" });
      expect(await service.search(word, { mode: "semantic" })).toEqual({ query: word, mode: "semantic", hits: [], hint: "semantisch nicht verfügbar" });
    }
    // A switched-on workspace but no embedding passed in: the same.
    const on = await newWorkspace();
    await card(on, "G – Karte.md", markdownOf("Karte", [{ id: "n1", heading: "Abschnitt", text: `Hier ${word}.` }]));
    const noEmbed = serviceOf(on, ownerToken, "Alice", backend(on, memberIdentity(), 0.5, { embed: null }));
    expect((await noEmbed.search(word, { mode: "semantic" })).hint).toBe("semantisch nicht verfügbar");
    // An embedding that fails is "no semantic side" as well, and nothing of the question is logged.
    const failing = serviceOf(on, ownerToken, "Alice", backend(on, memberIdentity(), 0.5, { embed: async () => { throw new Error("embedding down"); } }));
    expect((await failing.search(word, { mode: "hybrid" })).hint).toBe("semantisch nicht verfügbar");
  });

  test("K9 Z2: expired cards and cards with status veraltet, ersetzt, verworfen are left out without includeStale; with it the citation carries `stale` (semantic and hybrid)", async () => {
    const ws = await newWorkspace();
    const word = `Altwort${run}`;
    const cases: Array<{ file: string; front: string; stale: Record<string, unknown> }> = [
      { file: "G – Abgelaufen.md", front: "stale_after: 2020-01-01", stale: { stale_after: "2020-01-01", expired: true } },
      { file: "G – Veraltet.md", front: "status: veraltet", stale: { status: "veraltet" } },
      { file: "G – Ersetzt.md", front: "status: ersetzt", stale: { status: "ersetzt" } },
      { file: "G – Verworfen.md", front: "status: verworfen", stale: { status: "verworfen" } },
    ];
    for (const entry of cases) {
      const text = `Hier steht ${word} in ${entry.file}.`;
      const markdown = `---\n${entry.front}\n---\n${markdownOf(entry.file, [{ id: "n1", heading: `Abschnitt ${entry.file}`, text }])}`;
      const document = await card(ws, entry.file, markdown);
      await index(ws, document.id, entry.file, markdown, "n1", 0.1);
    }
    // A valid card as the control: it is found in every case, so an empty answer is not a broken setup.
    await mapWithNode(ws, "G – Gueltig.md", `Hier steht ${word} in einer gültigen Karte.`, 0.2);

    const service = serviceOf(ws, ownerToken, "Alice", backend(ws, memberIdentity()));
    for (const mode of ["semantic", "hybrid"] as const) {
      const without = await service.search(word, { mode });
      expect({ mode, paths: paths(without) }).toEqual({ mode, paths: ["G – Gueltig.md#n1"] });
      expect(without.hits[0]!.citation).not.toHaveProperty("stale");
      for (const entry of cases) expect(JSON.stringify(without)).not.toContain(entry.file);

      const withStale = await service.search(word, { mode, includeStale: true });
      expect(withStale.hits).toHaveLength(5);
      for (const entry of cases) {
        const hit = withStale.hits.find((candidate) => candidate.path === entry.file);
        expect({ mode, file: entry.file, found: Boolean(hit) }).toEqual({ mode, file: entry.file, found: true });
        expect(hit!.citation, `${mode} ${entry.file}`).toBeDefined();
        expect(hit!.citation!.stale, `${mode} ${entry.file}`).toMatchObject(entry.stale);
      }
      // The valid card has no mark, with includeStale as without it.
      expect(withStale.hits.find((candidate) => candidate.path === "G – Gueltig.md")!.citation).not.toHaveProperty("stale");
    }
  });

  test("mode absent and mode keyword give the answer of before; an invalid mode is refused", async () => {
    const ws = await newWorkspace();
    const word = `Gleich${run}`;
    await mapWithNode(ws, "G – Karte.md", `Hier ${word}.`, 0.1);
    const service = serviceOf(ws, ownerToken, "Alice", backend(ws, memberIdentity()));
    const plain = await service.search(word);
    expect(JSON.stringify(await service.search(word, { mode: "keyword" }))).toBe(JSON.stringify(plain));
    expect(Object.keys(plain)).toEqual(["query", "hits"]);
    await expect(service.search(word, { mode: "fuzzy" })).rejects.toThrow(/Invalid mode "fuzzy"\. Allowed: keyword, semantic, hybrid\./);
  });
});
