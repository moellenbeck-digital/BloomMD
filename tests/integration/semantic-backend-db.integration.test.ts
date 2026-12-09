/**
 * The actor of the semantic side comes from the identity (#694, Nacharbeit "member-Umweg"; docs/SEMANTISCHE-SUCHE.md 3.1) against a
 * real Postgres with pgvector: `createSemanticBackend` is given the identity of the request and nothing else, so an agent token
 * searches with the rights entry of its token (none = `kein`) and can never search as a member, who is not restricted. The chunks
 * carry fixed vectors, the question is a fixed vector too, so no embedding service is needed.
 * Runs only with BLOOMMD_TEST_DATABASE_URL (a throwaway database on `pgvector/pgvector:pg17`; it is migrated here). Tag: @t694.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { testDatabaseUrl } from "./db-test-url";

const url = testDatabaseUrl();
const MODEL = "test-model:1024";
/** -1 lets every chunk pass the minimum similarity: these cases test the rights, not the threshold. */
const ALL = -1;

describe.skipIf(!url)("createSemanticBackend: the actor is derived from the identity @t694 (Postgres with pgvector)", () => {
  let db: typeof import("../../apps/app/src/lib/db");
  let backendModule: typeof import("../../apps/app/src/lib/semantic-backend");
  let sql: import("../../apps/app/node_modules/postgres").Sql;
  let aliceId: string;
  const run = Date.now().toString(36);
  let counter = 0;

  type Identity = import("../../apps/app/src/lib/auth").ApiRequestIdentity;
  const vec = (...entries: Array<[number, number]>) => {
    const values = new Array<number>(1024).fill(0);
    for (const [index, value] of entries) values[index] = value;
    return values;
  };
  const QUESTION = vec([0, 1]);
  const at = (distance: number) => vec([0, 1], [1, distance]);
  const embed = async () => ({ modelId: MODEL, vector: QUESTION });

  const newWorkspace = async () => {
    const id = (await db.createTeamWorkspace({ userId: aliceId, name: `Backend ${run}-${++counter}` })).id;
    await sql`update bloom_workspaces set semantic_search_enabled = true where id = ${id}`;
    return id;
  };
  /** A card with one node and one chunk at the given distance. */
  const mapWithChunk = async (workspaceId: string, filename: string, distance: number) => {
    const document = await db.writeCloudDocument({ userId: aliceId, workspaceId, filename, markdown: "# Karte\n\nText\n", frontmatter: {} });
    await sql`
      insert into bloom_embedding_chunks (workspace_id, document_id, document_version, node_id, chunk_no, content_hash, model_id, embedding)
      values (${workspaceId}, ${document.id}, 1, 'n1', 0, 'hash', ${MODEL}, ${`[${at(distance).join(",")}]`}::vector)
    `;
  };
  const newToken = async (name: string, agentName: string | null) =>
    (await db.createAccessToken({ userId: aliceId, name: `${name} ${run}-${++counter}`, scope: "write", ...(agentName ? { agentName } : {}) })).id;
  const setRights = (workspaceId: string, tokenId: string, access: "kein" | "read" | "propose" | "write", areas: Record<string, "kein" | "read" | "propose" | "write"> = {}) =>
    db.setAgentTokenRights({ userId: aliceId, workspaceId, tokenId, rights: { access, areas } });
  const agentIdentity = (tokenId: string): Identity => ({ authKind: "access-token", userId: aliceId, tokenId, tokenScope: "write", agentName: "Bot" });
  const personalTokenIdentity = (tokenId: string): Identity => ({ authKind: "access-token", userId: aliceId, tokenId, tokenScope: "write", agentName: null });
  const personIdentity = (): Identity => ({ authKind: "session", userId: aliceId });
  const ask = async (workspaceId: string, identity: Identity) =>
    (await backendModule.createSemanticBackend({ workspaceId, identity, embed, minSimilarity: ALL }).search("Frage", { includeStale: false }));
  const paths = (answer: { hits: Array<{ path: string }> }) => answer.hits.map((hit) => hit.path);

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    db = await import("../../apps/app/src/lib/db");
    backendModule = await import("../../apps/app/src/lib/semantic-backend");
    const postgres = (await import("../../apps/app/node_modules/postgres")).default;
    sql = postgres(url!, { max: 2 });
    await db.migrateMarketSchema();
    aliceId = (await db.upsertMarketUser({ provider: "password", email: `alice-t694-backend-${run}@bloommd.test`, name: "alice" }))!.id;
  });

  afterAll(async () => {
    await sql?.end();
  });

  test("an agent token without a rights entry gets no hit through the backend (kein)", async () => {
    const ws = await newWorkspace();
    await mapWithChunk(ws, "G – Gemeinsam.md", 0.1);
    await mapWithChunk(ws, "A – Absprachen.md", 0.2);
    const bot = await newToken("Ohne Eintrag", "Bot");
    const answer = await ask(ws, agentIdentity(bot));
    expect(answer.hits).toEqual([]);
    // The same user as a person sees both: the difference is the identity, nothing else.
    expect(paths(await ask(ws, personIdentity())).sort()).toEqual(["A – Absprachen.md", "G – Gemeinsam.md"]);
  });

  test("an agent token with a right for area A only gets the hits of A, never those of another area", async () => {
    const ws = await newWorkspace();
    await mapWithChunk(ws, "B – Gehalt.md", 0.1);
    await mapWithChunk(ws, "A – Absprachen.md", 0.2);
    await mapWithChunk(ws, "G – Gemeinsam.md", 0.3);
    const bot = await newToken("Nur A", "Bot");
    await setRights(ws, bot, "kein", { A: "read" });
    const answer = await ask(ws, agentIdentity(bot));
    expect(answer.available).toBe(true);
    expect(paths(answer)).toEqual(["A – Absprachen.md"]);
  });

  test("a person gets every readable card as before", async () => {
    const ws = await newWorkspace();
    await mapWithChunk(ws, "B – Gehalt.md", 0.1);
    await mapWithChunk(ws, "A – Absprachen.md", 0.2);
    await mapWithChunk(ws, "G – Gemeinsam.md", 0.3);
    expect(paths(await ask(ws, personIdentity()))).toEqual(["B – Gehalt.md", "A – Absprachen.md", "G – Gemeinsam.md"]);
  });

  test("a personal access token without an agent name is a member: every readable card, with no rights entry needed", async () => {
    const ws = await newWorkspace();
    await mapWithChunk(ws, "B – Gehalt.md", 0.1);
    await mapWithChunk(ws, "G – Gemeinsam.md", 0.3);
    const personal = await newToken("Persönlich", null);
    expect(paths(await ask(ws, personalTokenIdentity(personal)))).toEqual(["B – Gehalt.md", "G – Gemeinsam.md"]);
  });

  test("an identity that names an agent but lacks its token id is no member: no semantic side, no hit", async () => {
    const ws = await newWorkspace();
    await mapWithChunk(ws, "G – Gemeinsam.md", 0.1);
    const answer = await ask(ws, { authKind: "access-token", userId: aliceId, agentName: "Bot" });
    expect(answer).toEqual({ available: false, modelId: "", hits: [] });
  });
});
