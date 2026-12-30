/**
 * `semanticSearch` (#694, W12-6; docs/SEMANTISCHE-SUCHE.md 3.1, 3.2, 4.2 F1/F2/F3/F6/F7/F9, 4.3) against a real Postgres with
 * pgvector. The chunks are inserted with fixed vectors, so the order is known and no embedding is needed: the leak matrix
 * actor x area (including an agent without a rights entry), the twin test S14, the withdrawal S15 without a restart while the
 * chunk stays in the index, the plan (filter below the sort by distance, no approximate index), the answer without any
 * similarity value or count, and fail-closed behaviour (F7) with injected faults.
 * Runs only with BLOOMMD_TEST_DATABASE_URL (a throwaway database on `pgvector/pgvector:pg17`; it is migrated here). Tag: @t694.
 */
import { afterAll, afterEach, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { testDatabaseUrl } from "./db-test-url";

const url = testDatabaseUrl();
const MODEL = "test-model:1024";
/** Since #695 a search needs a minimum similarity; -1 lets every chunk pass, so these cases keep testing the rights and the plan. */
const ALL = -1;

describe.skipIf(!url)("semanticSearch behind the read boundary @t694 (Postgres with pgvector)", () => {
  let db: typeof import("../../apps/app/src/lib/db");
  let search: typeof import("../../apps/app/src/lib/semantic-search");
  let sql: import("../../apps/app/node_modules/postgres").Sql;
  let aliceId: string;
  let bobId: string;
  let carolId: string;
  const run = Date.now().toString(36);
  let counter = 0;

  /** A vector with the given non-zero entries; the question is `vec([0, 1])`, a chunk is the farther the bigger its second entry. */
  const vec = (...entries: Array<[number, number]>) => {
    const values = new Array<number>(1024).fill(0);
    for (const [index, value] of entries) values[index] = value;
    return values;
  };
  const QUESTION = vec([0, 1]);
  const at = (distance: number) => vec([0, 1], [1, distance]);

  const newWorkspace = async (enabled = true) => {
    const id = (await db.createTeamWorkspace({ userId: aliceId, name: `Semantic ${run}-${++counter}` })).id;
    if (enabled) await sql`update bloom_workspaces set semantic_search_enabled = true where id = ${id}`;
    return id;
  };
  const addMember = (workspaceId: string, userId: string, role = "viewer") =>
    sql`insert into bloom_workspace_members (workspace_id, user_id, role) values (${workspaceId}, ${userId}, ${role})`;
  const card = (workspaceId: string, filename: string, markdown = "# Karte\n\nText\n") =>
    db.writeCloudDocument({ userId: aliceId, workspaceId, filename, markdown, frontmatter: {} });
  const chunk = (workspaceId: string, documentId: string, nodeId: string, embedding: number[], options: { chunkNo?: number; modelId?: string } = {}) => sql`
    insert into bloom_embedding_chunks (workspace_id, document_id, document_version, node_id, chunk_no, content_hash, model_id, embedding)
    values (${workspaceId}, ${documentId}, 1, ${nodeId}, ${options.chunkNo ?? 0}, 'hash', ${options.modelId ?? MODEL}, ${`[${embedding.join(",")}]`}::vector)
  `;
  /** A map with one node and one chunk at the given distance; returns its id. */
  const mapWithChunk = async (workspaceId: string, filename: string, distance: number, nodeId = "n1", markdown?: string) => {
    const document = await card(workspaceId, filename, markdown);
    await chunk(workspaceId, document.id, nodeId, at(distance));
    return document.id;
  };
  const chunkCount = async (documentId: string) => Number((await sql`select count(*)::int as n from bloom_embedding_chunks where document_id = ${documentId}`)[0]!.n);

  const agent = async (name: string, userId = aliceId) => {
    const created = await db.createAccessToken({ userId, name: `${name} ${run}-${++counter}`, scope: "write", agentName: name });
    return created.id;
  };
  const setRights = (workspaceId: string, tokenId: string, access: "kein" | "read" | "propose" | "write", areas: Record<string, "kein" | "read" | "propose" | "write"> = {}) =>
    db.setAgentTokenRights({ userId: aliceId, workspaceId, tokenId, rights: { access, areas } });

  const ask = (workspaceId: string, actor: import("../../apps/app/src/lib/semantic-search").SemanticSearchActor, options: { includeStale?: boolean; vector?: number[]; modelId?: string; minSimilarity?: number | null; perCard?: boolean } = {}) =>
    search.semanticSearch({ workspaceId, actor, vector: options.vector ?? QUESTION, modelId: options.modelId ?? MODEL, includeStale: options.includeStale, perCard: options.perCard, minSimilarity: options.minSimilarity === undefined ? ALL : options.minSimilarity });
  const asMember = (userId: string) => ({ kind: "member", userId }) as const;
  const asAgent = (tokenId: string, userId = aliceId) => ({ kind: "agent", userId, tokenId }) as const;
  const paths = (answer: { hits: Array<{ path: string }> }) => answer.hits.map((hit) => hit.path);
  /** What a twin comparison looks at: everything but the generated ids of the cards. */
  const shape = (answer: { hits: Array<{ path: string; nodeId: string; rank: number }> }) => JSON.stringify(answer.hits.map(({ path, nodeId, rank }) => ({ path, nodeId, rank })));

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    db = await import("../../apps/app/src/lib/db");
    search = await import("../../apps/app/src/lib/semantic-search");
    const postgres = (await import("../../apps/app/node_modules/postgres")).default;
    sql = postgres(url!, { max: 2 });
    await db.migrateMarketSchema();
    const user = async (name: string) => (await db.upsertMarketUser({ provider: "password", email: `${name}-t694-${run}@bloommd.test`, name }))!.id;
    aliceId = await user("alice");
    bobId = await user("bob");
    carolId = await user("carol");
  });

  afterEach(() => {
    (console.error as unknown as { mockRestore?: () => void }).mockRestore?.();
  });

  afterAll(async () => {
    await sql?.end();
  });

  test("leak matrix actor x area: each actor gets only the cards of the areas it may read, nearest first (K1, K2, K6)", async () => {
    const ws = await newWorkspace();
    // B is the nearest to the question, then A, then G. The areas are the prefix of the file name.
    await mapWithChunk(ws, "B – Gehalt.md", 0.1);
    await mapWithChunk(ws, "A – Absprachen.md", 0.2);
    await mapWithChunk(ws, "G – Gemeinsam.md", 0.3);
    await addMember(ws, bobId);

    const matrix: Array<{ name: string; rights: { access: "kein" | "read" | "propose" | "write"; areas: Record<string, "kein" | "read" | "propose" | "write"> } | null; expected: string[] }> = [
      { name: "read on A only (B is the nearest and still missing)", rights: { access: "kein", areas: { A: "read" } }, expected: ["A – Absprachen.md"] },
      { name: "read on B only", rights: { access: "kein", areas: { B: "read" } }, expected: ["B – Gehalt.md"] },
      { name: "read on A and G, propose on G", rights: { access: "kein", areas: { A: "read", G: "propose" } }, expected: ["A – Absprachen.md", "G – Gemeinsam.md"] },
      { name: "read by default, kein on B", rights: { access: "read", areas: { B: "kein" } }, expected: ["A – Absprachen.md", "G – Gemeinsam.md"] },
      { name: "write by default", rights: { access: "write", areas: {} }, expected: ["B – Gehalt.md", "A – Absprachen.md", "G – Gemeinsam.md"] },
      { name: "kein by default, no area", rights: { access: "kein", areas: {} }, expected: [] },
      { name: "no entry at all (E4 = V2: kein)", rights: null, expected: [] },
    ];
    for (const row of matrix) {
      const tokenId = await agent("Matrix");
      if (row.rights) await setRights(ws, tokenId, row.rights.access, row.rights.areas);
      expect({ actor: row.name, paths: paths(await ask(ws, asAgent(tokenId))) }).toEqual({ actor: row.name, paths: row.expected });
    }

    // A person (member, also a viewer) reads everything of the workspace; the order is the one of the distance.
    for (const userId of [aliceId, bobId]) expect(paths(await ask(ws, asMember(userId)))).toEqual(["B – Gehalt.md", "A – Absprachen.md", "G – Gemeinsam.md"]);
    // Not a member: nothing, whatever the call says.
    expect((await ask(ws, asMember(carolId))).hits).toEqual([]);
  });

  test("an agent token of someone who is not a member gets nothing, even with rights rows in the database", async () => {
    const ws = await newWorkspace();
    await mapWithChunk(ws, "G – Gemeinsam.md", 0.1);
    const outsider = await agent("Outsider", carolId);
    await sql`insert into bloom_agent_token_rights (access_token_id, workspace_id, default_access) values (${outsider}, ${ws}, 'write')`;
    expect((await ask(ws, asAgent(outsider, carolId))).hits).toEqual([]);
    // The right token with the wrong user in the call is refused as well.
    const own = await agent("Own");
    await setRights(ws, own, "write");
    expect((await ask(ws, asAgent(own, carolId))).hits).toEqual([]);
    expect(paths(await ask(ws, asAgent(own)))).toEqual(["G – Gemeinsam.md"]);
  });

  test("twin test S14: data with and without the private A cards give the same order and count for P-B, and the cut counts only released nodes", async () => {
    const withA = await newWorkspace();
    const withoutA = await newWorkspace();
    for (const ws of [withA, withoutA]) {
      await mapWithChunk(ws, "G – Rabattstaffel.md", 0.5, "definition");
      await mapWithChunk(ws, "G – Reisekosten.md", 0.7, "zug");
      await mapWithChunk(ws, "G – Remote.md", 0.9, "home");
    }
    // D has what D' does not: 60 private A cards, every one nearer to the question than any G card (more than the limit of 50).
    for (let index = 0; index < 60; index += 1) await mapWithChunk(withA, `A – Privat ${index}.md`, 0.001 * (index + 1), "privat");
    const bobsAgent = async (ws: string) => {
      const tokenId = await agent("P-B");
      await setRights(ws, tokenId, "kein", { G: "read" });
      return tokenId;
    };
    const inD = await ask(withA, asAgent(await bobsAgent(withA)));
    const inDPrime = await ask(withoutA, asAgent(await bobsAgent(withoutA)));
    expect(inD.hits).toHaveLength(3);
    expect(paths(inD)).toEqual(["G – Rabattstaffel.md", "G – Reisekosten.md", "G – Remote.md"]);
    expect(shape(inD)).toBe(shape(inDPrime));
    expect(JSON.stringify(Object.keys(inD))).toBe(JSON.stringify(Object.keys(inDPrime)));
    // The same twin for a person without an A restriction would see A: the cut is a property of the actor, not of the data.
    expect((await ask(withA, asMember(aliceId))).hits).toHaveLength(50);
  });

  test("withdrawal S15: lowering the area right to kein answers the same question with 0 hits at once; the chunk is still in the index", async () => {
    const ws = await newWorkspace();
    const document = await mapWithChunk(ws, "A – Absprachen.md", 0.1);
    await mapWithChunk(ws, "G – Gemeinsam.md", 0.4);
    const tokenId = await agent("Entzug");
    await setRights(ws, tokenId, "kein", { A: "read", G: "read" });
    expect(paths(await ask(ws, asAgent(tokenId)))).toEqual(["A – Absprachen.md", "G – Gemeinsam.md"]);
    const before = Date.now();
    await setRights(ws, tokenId, "kein", { A: "kein", G: "read" });
    const after = await ask(ws, asAgent(tokenId));
    // No wait, no restart, no rebuild: the next question is already answered by the new right.
    expect(paths(after)).toEqual(["G – Gemeinsam.md"]);
    expect(Date.now() - before).toBeLessThan(5000);
    expect(await chunkCount(document)).toBe(1);
    // Lowering the default right does the same for every area without an entry of its own.
    await setRights(ws, tokenId, "kein", {});
    expect((await ask(ws, asAgent(tokenId))).hits).toEqual([]);
    expect(await chunkCount(document)).toBe(1);
  });

  test("a revoked token, an expired token, a token bound to another workspace and a removed member get nothing; the chunks stay (R40, R41)", async () => {
    const ws = await newWorkspace();
    const other = await newWorkspace();
    const document = await mapWithChunk(ws, "G – Gemeinsam.md", 0.1);
    const make = async (name: string) => {
      const tokenId = await agent(name);
      await setRights(ws, tokenId, "read");
      expect(paths(await ask(ws, asAgent(tokenId)))).toEqual(["G – Gemeinsam.md"]);
      return tokenId;
    };
    const revoked = await make("Revoked");
    expect(await db.revokeAccessToken(aliceId, revoked)).toBe(true);
    expect((await ask(ws, asAgent(revoked))).hits).toEqual([]);

    const expired = await make("Expired");
    await sql`update bloom_access_tokens set expires_at = now() - interval '1 minute' where id = ${expired}`;
    expect((await ask(ws, asAgent(expired))).hits).toEqual([]);

    const bound = await make("Bound");
    await sql`update bloom_access_tokens set workspace_ids = ${[other]}::uuid[] where id = ${bound}`;
    expect((await ask(ws, asAgent(bound))).hits).toEqual([]);

    // A person whose membership ends: the very next question finds nothing.
    await addMember(ws, bobId);
    expect(paths(await ask(ws, asMember(bobId)))).toEqual(["G – Gemeinsam.md"]);
    await sql`delete from bloom_workspace_members where workspace_id = ${ws} and user_id = ${bobId}`;
    expect((await ask(ws, asMember(bobId))).hits).toEqual([]);
    expect(await chunkCount(document)).toBe(1);
  });

  test("a card deleted softly gives no hit; a card moved to another area follows the right of that area (R42)", async () => {
    const ws = await newWorkspace();
    const gone = await mapWithChunk(ws, "G – Weg.md", 0.1);
    await mapWithChunk(ws, "A – Privat.md", 0.2);
    const moving = await mapWithChunk(ws, "G – Zieht um.md", 0.3);
    const tokenId = await agent("Umzug");
    await setRights(ws, tokenId, "kein", { G: "read" });
    expect(paths(await ask(ws, asAgent(tokenId)))).toEqual(["G – Weg.md", "G – Zieht um.md"]);

    expect(await db.deleteCloudDocument(aliceId, "G – Weg.md", ws)).toBe(true);
    expect(paths(await ask(ws, asAgent(tokenId)))).toEqual(["G – Zieht um.md"]);
    expect(await chunkCount(gone)).toBe(1);

    // The area comes from the living file name: moved into A the card disappears for the agent, moved back it returns.
    await db.renameCloudDocument({ userId: aliceId, workspaceId: ws, filename: "G – Zieht um.md", newFilename: "A – Zieht um.md" });
    expect((await ask(ws, asAgent(tokenId))).hits).toEqual([]);
    await db.renameCloudDocument({ userId: aliceId, workspaceId: ws, filename: "A – Zieht um.md", newFilename: "G – Zieht um.md" });
    expect(paths(await ask(ws, asAgent(tokenId)))).toEqual(["G – Zieht um.md"]);
    expect(await chunkCount(moving)).toBe(1);
  });

  test("Z2: expired and veraltet/ersetzt/verworfen cards are left out; includeStale keeps them, marked; a card without frontmatter is valid", async () => {
    const ws = await newWorkspace();
    await mapWithChunk(ws, "G – Gültig.md", 0.4);
    await mapWithChunk(ws, "G – Veraltet.md", 0.1, "n1", "---\nstatus: veraltet\n---\n# Karte\n\nText\n");
    await mapWithChunk(ws, "G – Ersetzt.md", 0.2, "n1", "---\nstatus: ersetzt\nreplaced_by: G – Gültig.md\n---\n# Karte\n\nText\n");
    await mapWithChunk(ws, "G – Verworfen.md", 0.3, "n1", "---\nstatus: verworfen\n---\n# Karte\n\nText\n");
    await mapWithChunk(ws, "G – Abgelaufen.md", 0.5, "n1", "---\nstale_after: 2020-01-01\n---\n# Karte\n\nText\n");
    await mapWithChunk(ws, "G – Bestätigt.md", 0.6, "n1", "---\nstatus: bestätigt\nstale_after: 2999-01-01\n---\n# Karte\n\nText\n");
    const tokenId = await agent("Z2");
    await setRights(ws, tokenId, "read");
    for (const actor of [asAgent(tokenId), asMember(aliceId)]) {
      expect(paths(await ask(ws, actor))).toEqual(["G – Gültig.md", "G – Bestätigt.md"]);
      const all = await ask(ws, actor, { includeStale: true });
      expect(paths(all)).toEqual(["G – Veraltet.md", "G – Ersetzt.md", "G – Verworfen.md", "G – Gültig.md", "G – Abgelaufen.md", "G – Bestätigt.md"]);
      const byPath = new Map(all.hits.map((hit) => [hit.path, hit]));
      expect(byPath.get("G – Veraltet.md")!.stale).toMatchObject({ status: "veraltet" });
      expect(byPath.get("G – Ersetzt.md")!.stale).toMatchObject({ status: "ersetzt", replaced_by: "G – Gültig.md" });
      expect(byPath.get("G – Abgelaufen.md")!.stale).toMatchObject({ stale_after: "2020-01-01", expired: true });
      expect(byPath.get("G – Gültig.md")!.stale).toBeUndefined();
      expect(byPath.get("G – Bestätigt.md")!.stale).toBeUndefined();
    }
    // includeStale does not widen the boundary: a stale card in an area with kein stays gone.
    await mapWithChunk(ws, "A – Veraltet.md", 0.05, "n1", "---\nstatus: veraltet\n---\n# Karte\n\nText\n");
    await setRights(ws, tokenId, "read", { A: "kein" });
    expect(paths(await ask(ws, asAgent(tokenId), { includeStale: true }))).not.toContain("A – Veraltet.md");
  });

  test("the switch semantic_search_enabled off answers empty, with the chunks still there; only chunks of the asked model count", async () => {
    const ws = await newWorkspace();
    const document = await mapWithChunk(ws, "G – Gemeinsam.md", 0.1);
    await chunk(ws, document, "andere", at(0.0), { modelId: "other-model:1024" });
    expect(paths(await ask(ws, asMember(aliceId)))).toEqual(["G – Gemeinsam.md"]);
    expect(await ask(ws, asMember(aliceId), { modelId: "other-model:1024" })).toMatchObject({ hits: [{ nodeId: "andere", rank: 1 }] });
    await sql`update bloom_workspaces set semantic_search_enabled = false where id = ${ws}`;
    expect(await ask(ws, asMember(aliceId))).toEqual({ hits: [] });
    expect(await chunkCount(document)).toBe(2);
    await sql`update bloom_workspaces set semantic_search_enabled = true where id = ${ws}`;
    expect(paths(await ask(ws, asMember(aliceId)))).toEqual(["G – Gemeinsam.md"]);
  });

  test("one hit per node (the best chunk), exact order, a limit of 50, and only document, path, node, the chunk and its hash for the citation path, and the rank in the answer (F9)", async () => {
    const ws = await newWorkspace();
    const document = await card(ws, "G – Lang.md");
    await chunk(ws, document.id, "weit", at(0.9));
    await chunk(ws, document.id, "weit", at(0.2), { chunkNo: 1 });
    await chunk(ws, document.id, "weit", at(0.8), { chunkNo: 2 });
    await chunk(ws, document.id, "nah", at(0.1));
    await chunk(ws, document.id, "mitte", at(0.5));
    const small = await ask(ws, asMember(aliceId));
    expect(small.hits.map((hit) => [hit.nodeId, hit.rank])).toEqual([["nah", 1], ["weit", 2], ["mitte", 3]]);
    // Since #695 the answer names the best chunk (number and hash) so that the citation path can check it against the living card; still no similarity.
    for (const hit of small.hits) expect(Object.keys(hit).sort()).toEqual(["chunkNo", "contentHash", "documentId", "nodeId", "path", "rank"]);
    expect(small.hits.map((hit) => [hit.nodeId, hit.chunkNo])).toEqual([["nah", 0], ["weit", 1], ["mitte", 0]]);
    expect(Object.keys(small)).toEqual(["hits"]);

    const many = await card(ws, "G – Viele.md");
    for (let index = 0; index < 70; index += 1) await chunk(ws, many.id, `k${index}`, at(1 + index / 100));
    const limited = await ask(ws, asMember(aliceId));
    expect(limited.hits).toHaveLength(50);
    expect(limited.hits.map((hit) => hit.rank)).toEqual(Array.from({ length: 50 }, (_, index) => index + 1));
    // No similarity value, no total, no "more" hint anywhere in what is returned.
    expect(JSON.stringify(limited)).not.toMatch(/distance|similarity|score|total|count|more/i);
  });

  test("perCard @t1312: a card whose sections all match appears once with its best section, the next card follows at rank 2; the default stays one hit per node", async () => {
    const ws = await newWorkspace();
    const first = await card(ws, "G – Mehrere Abschnitte.md");
    // Three sections of one card match; the best chunk is a2 / chunk 1 (not the first chunk, not the first node).
    await chunk(ws, first.id, "a1", at(0.5));
    await chunk(ws, first.id, "a2", at(0.4));
    await chunk(ws, first.id, "a2", at(0.1), { chunkNo: 1 });
    await chunk(ws, first.id, "a3", at(0.3));
    const second = await card(ws, "G – Zweite Karte.md");
    await chunk(ws, second.id, "b1", at(0.2));

    const perCard = await ask(ws, asMember(aliceId), { perCard: true });
    expect(perCard.hits.map((hit) => [hit.path, hit.nodeId, hit.chunkNo, hit.rank])).toEqual([["G – Mehrere Abschnitte.md", "a2", 1, 1], ["G – Zweite Karte.md", "b1", 0, 2]]);
    expect(perCard.hits.map((hit) => hit.documentId)).toEqual([first.id, second.id]);
    for (const hit of perCard.hits) expect(Object.keys(hit).sort()).toEqual(["chunkNo", "contentHash", "documentId", "nodeId", "path", "rank"]);
    expect(JSON.stringify(perCard)).not.toMatch(/distance|similarity|score|total|count|more/i);

    // Not set or false: as before, one hit per node (the hybrid search fuses nodes).
    const expected = [["a2", 1], ["b1", 2], ["a3", 3], ["a1", 4]];
    for (const options of [{}, { perCard: false }]) {
      const perNode = await ask(ws, asMember(aliceId), options);
      expect(perNode.hits.map((hit) => [hit.nodeId, hit.rank])).toEqual(expected);
    }
  });

  test("perCard @t1312: the limit of 50 counts cards, so further cards move up; the minimum similarity and the rights still apply", async () => {
    const ws = await newWorkspace();
    // One card with 10 sections, all nearer than every other card: per node they would fill 10 of the 50 places.
    const wide = await card(ws, "G – Breit.md");
    for (let index = 0; index < 10; index += 1) await chunk(ws, wide.id, `s${index}`, at(0.01 + index / 1000));
    for (let index = 0; index < 55; index += 1) await mapWithChunk(ws, `G – Karte ${String(index).padStart(2, "0")}.md`, 0.5 + index / 100);
    // A card of area B, nearer than everything else, that the agent may not read; and one beyond tau.
    await mapWithChunk(ws, "B – Gehalt.md", 0.001);
    await mapWithChunk(ws, "G – Zu fern.md", 3);

    const agentId = await agent("Leser");
    await setRights(ws, agentId, "kein", { G: "read" });
    for (const actor of [asMember(aliceId), asAgent(agentId)]) {
      const perCard = await ask(ws, actor, { perCard: true, minSimilarity: 0.5 });
      expect(perCard.hits).toHaveLength(50);
      expect(new Set(perCard.hits.map((hit) => hit.documentId)).size).toBe(50);
      expect(new Set(paths(perCard)).size).toBe(50);
      expect(perCard.hits.map((hit) => hit.rank)).toEqual(Array.from({ length: 50 }, (_, index) => index + 1));
      // The card of area B is the nearest of all, but only for the member; the agent never gets it, so one more card moves up.
      const lead = actor.kind === "agent" ? [] : ["B – Gehalt.md"];
      const others = Array.from({ length: 49 - lead.length }, (_, index) => `G – Karte ${String(index).padStart(2, "0")}.md`);
      // The wide card appears once with its best section; the places behind it go to the next cards, not to its other sections.
      expect(paths(perCard)).toEqual([...lead, "G – Breit.md", ...others]);
      expect(perCard.hits.find((hit) => hit.path === "G – Breit.md")).toMatchObject({ nodeId: "s0", chunkNo: 0 });
      expect(paths(perCard)).not.toContain("G – Zu fern.md");
    }
    // Per node the wide card takes 10 places: only 40 other cards fit.
    const perNode = await ask(ws, asAgent(agentId), { minSimilarity: 0.5 });
    expect(perNode.hits.filter((hit) => hit.path === "G – Breit.md")).toHaveLength(10);
  });

  test("explain: the restriction to the released set sits below the sort by distance; there is no approximate index and no filter above the sort (F2)", async () => {
    const ws = await newWorkspace();
    await mapWithChunk(ws, "G – Gemeinsam.md", 0.1);
    await mapWithChunk(ws, "A – Privat.md", 0.2);
    const tokenId = await agent("Plan");
    await setRights(ws, tokenId, "kein", { G: "read" });
    const input = { workspaceId: ws, actor: asAgent(tokenId), vector: QUESTION, modelId: MODEL, minSimilarity: ALL };
    const raw = await search.explainSemanticSearch(input);
    expect(raw).not.toBeNull();
    const root = (raw as Array<{ Plan: PlanNode }>)[0]!.Plan;
    expect(JSON.stringify(raw)).not.toMatch(/hnsw|ivfflat/i);

    // The outer sort is the one by distance; walk the path from the root to it.
    const path: PlanNode[] = [];
    const sortByDistance = (function find(node: PlanNode): PlanNode | null {
      path.push(node);
      if (node["Node Type"] === "Sort" && (node["Sort Key"] ?? []).some((key) => /distance/.test(key))) return node;
      for (const child of node.Plans ?? []) {
        const found = find(child);
        if (found) return found;
      }
      path.pop();
      return null;
    })(root);
    expect(sortByDistance).not.toBeNull();
    // Above the sort only the cut (limit) and the sort itself: no filter, no condition that could drop a row afterwards.
    for (const node of path.slice(0, -1)) {
      expect(["Limit", "Sort"]).toContain(node["Node Type"]);
      expect(node["Filter"]).toBeUndefined();
    }
    // Below it, in the plan of the inner statement, are all the restrictions.
    const conditions: string[] = [];
    (function collect(node: PlanNode) {
      for (const key of ["Filter", "Index Cond", "Join Filter", "Hash Cond", "Merge Cond", "Recheck Cond"]) if (typeof node[key] === "string") conditions.push(node[key] as string);
      for (const child of node.Plans ?? []) collect(child);
    })(sortByDistance!);
    const text = conditions.join("\n");
    expect(text).toMatch(/document_id = ANY/i);
    // `deleted_at is null` is a filter, or it is proven by the partial index on the live cards (then the plan shows no filter for it).
    const livePredicate = /deleted_at IS NULL/i.test(text) || JSON.stringify(sortByDistance).includes("bloom_documents_workspace_filename_idx");
    expect(livePredicate).toBe(true);
    expect(text).toMatch(/workspace_id/i);
    expect(text).toMatch(/revoked_at IS NULL/i);
    expect(text).toMatch(/model_id/i);
  });

  test("fail closed (F7): a fault in the rights, in the database or in the vector answers exactly like a blocked actor, never unfiltered; nothing of it reaches the log (F8)", async () => {
    const ws = await newWorkspace();
    await mapWithChunk(ws, "A – Privat.md", 0.1);
    await mapWithChunk(ws, "G – Gemeinsam.md", 0.2);
    const blockedToken = await agent("Gesperrt");
    await setRights(ws, blockedToken, "kein", { A: "kein" });
    const blocked = JSON.stringify(await ask(ws, asAgent(blockedToken)));
    expect(blocked).toBe(JSON.stringify({ hits: [] }));

    const logged: string[] = [];
    spyOn(console, "error").mockImplementation((...args: unknown[]) => {
      logged.push(args.map(String).join(" "));
    });
    const CANARY = "CANARY-KARTENTEXT [0.123,0.456]";
    const tokenId = await agent("Fehler");
    await setRights(ws, tokenId, "write"); // would see everything if a fault opened the boundary
    expect(paths(await ask(ws, asAgent(tokenId)))).toEqual(["A – Privat.md", "G – Gemeinsam.md"]);

    const failing = (error: Error) => new Proxy((() => undefined) as unknown as import("../../apps/app/src/lib/sql-client").SqlClient, { apply: () => { throw error; }, get: () => { throw error; } });
    const input = { workspaceId: ws, actor: asAgent(tokenId), vector: QUESTION, modelId: MODEL, minSimilarity: ALL };
    const answers = [
      // the rights lookup fails
      await search.semanticSearch(input, { rights: async () => { throw new Error(CANARY); } }),
      // the database fails
      await search.semanticSearch(input, { sql: failing(Object.assign(new Error(CANARY), { code: "57P01" })) }),
      // the vector is not valid: wrong size, not a number, zero, infinite, empty
      await search.semanticSearch({ ...input, vector: QUESTION.slice(0, 1023) }),
      await search.semanticSearch({ ...input, vector: [...QUESTION.slice(0, 1023), Number.NaN] }),
      await search.semanticSearch({ ...input, vector: new Array(1024).fill(0) }),
      await search.semanticSearch({ ...input, vector: [...QUESTION.slice(0, 1023), Number.POSITIVE_INFINITY] }),
      await search.semanticSearch({ ...input, vector: [] }),
      // the call itself is not valid: ids, token, model
      await search.semanticSearch({ ...input, workspaceId: "kein-uuid" }),
      await search.semanticSearch({ ...input, actor: { kind: "agent", userId: aliceId, tokenId: "kein-uuid" } }),
      await search.semanticSearch({ ...input, actor: { kind: "member", userId: "kein-uuid" } }),
      await search.semanticSearch({ ...input, modelId: "" }),
    ];
    for (const answer of answers) expect(JSON.stringify(answer)).toBe(blocked);
    // The log has the kind of the failure and no more: no vector, no card text, no message of the error.
    expect(logged.length).toBeGreaterThanOrEqual(2);
    for (const line of logged) {
      expect(line).toMatch(/^\[BloomMD\] semantic search failed \(\w+( \w+)?\)$/);
      expect(line).not.toContain("CANARY");
      expect(line).not.toContain("0.123");
    }
  });
});

interface PlanNode {
  "Node Type": string;
  "Sort Key"?: string[];
  Plans?: PlanNode[];
  [key: string]: unknown;
}
