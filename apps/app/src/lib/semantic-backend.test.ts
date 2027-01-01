import { describe, expect, test } from "bun:test";
import type { ApiRequestIdentity } from "./auth";
import { createSemanticBackend, semanticActorFromIdentity } from "./semantic-backend";
import type { SqlClient } from "./sql-client";

/** Ticket #695 (W12-7), test marker @t695: the semantic side behind `bloommd_search`, without a database (the real one is in the integration test). */

const WORKSPACE = "11111111-1111-4111-8111-111111111111";
const USER = "22222222-2222-4222-8222-222222222222";
const DOCUMENT = "33333333-3333-4333-8333-333333333333";
const TOKEN = "44444444-4444-4444-8444-444444444444";
const DOCUMENT_B = "55555555-5555-4555-8555-555555555555";
/** A person (session), a personal access token without an agent name, and an agent token: the three identities the backend is asked with. */
const person: ApiRequestIdentity = { authKind: "session", userId: USER };
const personalToken: ApiRequestIdentity = { authKind: "access-token", userId: USER, tokenId: TOKEN, tokenScope: "read", agentName: null };
const agentToken: ApiRequestIdentity = { authKind: "access-token", userId: USER, tokenId: TOKEN, tokenScope: "read", agentName: "Bot" };
const identity = person;
const vector = Array.from({ length: 1024 }, (_, index) => (index === 0 ? 1 : 0));

/** Two cards in two areas, "A" and "B"; both carry a chunk. */
const TWO_AREAS = [
  { id: DOCUMENT, filename: "A – Karte.md", markdown: "# Karte\n" },
  { id: DOCUMENT_B, filename: "B – Karte.md", markdown: "# Karte\n" },
];

function fakeSql(options: { switchedOn?: boolean; documents?: Array<{ id: string; filename: string; markdown: string }> } = {}) {
  const documents = options.documents ?? [{ id: DOCUMENT, filename: "G – Karte.md", markdown: "# Karte\n" }];
  const asked: string[] = [];
  const client = ((strings: TemplateStringsArray, ...values: unknown[]) => {
    const text = strings.join("?");
    // The unit of the best chunk is its own fragment of the vector statement: per card it is the document alone (#1312).
    if (text === "c.document_id") asked.push("per-card");
    if (text.includes("select 1 as on_")) {
      asked.push("switch");
      return Promise.resolve(options.switchedOn === false ? [] : [{ on_: 1 }]);
    }
    if (text.includes("from bloom_documents d") && text.includes("semantic_search_enabled")) return Promise.resolve(documents);
    if (text.includes("from bloom_embedding_chunks")) {
      asked.push("chunks");
      // Like the statement: only the chunks of the released set (`c.document_id = any(...)`) come back.
      const released = values.find((value): value is string[] => Array.isArray(value) && value.every((entry) => typeof entry === "string")) ?? [];
      return Promise.resolve(documents.filter((document) => released.includes(document.id)).map((document) => ({ document_id: document.id, node_id: "n1", chunk_no: 1, content_hash: "sha256:abc" })));
    }
    return Promise.resolve([]);
  }) as unknown as SqlClient;
  return { client, asked };
}

describe("createSemanticBackend (@t695)", () => {
  test("with embedding, tau and the switch on: the hits name path, node, chunk and hash, nothing else", async () => {
    const { client, asked } = fakeSql();
    const backend = createSemanticBackend({ workspaceId: WORKSPACE, identity, embed: async () => ({ modelId: " m ", vector }), minSimilarity: 0.5 }, { sql: client });
    const answer = await backend.search("Frage", { includeStale: false });
    expect(answer).toEqual({ available: true, modelId: "m", hits: [{ path: "G – Karte.md", nodeId: "n1", chunkNo: 1, contentHash: "sha256:abc" }] });
    expect(asked).toEqual(["switch", "chunks"]);
  });

  test("perCard (#1312) is handed on to the vector statement; without it the search stays per node", async () => {
    const run = async (options: { includeStale: boolean; perCard?: boolean }) => {
      const { client, asked } = fakeSql();
      await createSemanticBackend({ workspaceId: WORKSPACE, identity, embed: async () => ({ modelId: "m", vector }), minSimilarity: 0.5 }, { sql: client }).search("Frage", options);
      return asked;
    };
    expect(await run({ includeStale: false, perCard: true })).toContain("per-card");
    expect(await run({ includeStale: false })).not.toContain("per-card");
    expect(await run({ includeStale: false, perCard: false })).not.toContain("per-card");
  });

  test("no embedding, no tau, an invalid tau, an empty question or the switch off: no semantic side, and the vector query is not run", async () => {
    const question = { modelId: "m", vector };
    const cases: Array<{ name: string; config: Partial<Parameters<typeof createSemanticBackend>[0]>; query?: string; switchedOn?: boolean }> = [
      { name: "no embedding", config: { embed: null, minSimilarity: 0.5 } },
      { name: "no tau", config: { embed: async () => question, minSimilarity: null } },
      { name: "invalid tau", config: { embed: async () => question, minSimilarity: 3 } },
      { name: "empty question", config: { embed: async () => question, minSimilarity: 0.5 }, query: "  " },
      { name: "switch off", config: { embed: async () => question, minSimilarity: 0.5 }, switchedOn: false },
      { name: "embedding fails", config: { embed: async () => { throw new Error("embedding down"); }, minSimilarity: 0.5 } },
      { name: "embedding answers garbage", config: { embed: async () => ({ modelId: "", vector }), minSimilarity: 0.5 } },
    ];
    for (const entry of cases) {
      const { client, asked } = fakeSql({ switchedOn: entry.switchedOn });
      const answer = await createSemanticBackend({ workspaceId: WORKSPACE, identity, ...entry.config }, { sql: client }).search(entry.query ?? "Frage", { includeStale: false });
      expect({ name: entry.name, answer }).toEqual({ name: entry.name, answer: { available: false, modelId: "", hits: [] } });
      expect(asked).not.toContain("chunks");
    }
  });

  test("the error of a failing embedding is not kept: nothing is logged", async () => {
    const logged: unknown[][] = [];
    const original = console.error;
    console.error = (...args: unknown[]) => void logged.push(args);
    try {
      const { client } = fakeSql();
      await createSemanticBackend({ workspaceId: WORKSPACE, identity, embed: async () => { throw new Error("CANARY-FRAGETEXT"); }, minSimilarity: 0.5 }, { sql: client }).search("CANARY-FRAGETEXT", { includeStale: false });
    } finally {
      console.error = original;
    }
    expect(JSON.stringify(logged)).not.toContain("CANARY");
  });
  test("the actor comes from the identity only: no key to hand in an actor, and an agent token is never a member (@t694)", async () => {
    // Type level: the config has an identity and no actor; an actor handed in from outside is a compile error.
    // @ts-expect-error `actor` is not a key of the config any more
    const withActor: Parameters<typeof createSemanticBackend>[0] = { workspaceId: WORKSPACE, identity, actor: { kind: "member", userId: USER } };
    expect(withActor.identity).toBe(identity);
    // At run time an actor smuggled in anyway is ignored: the agent token stays an agent and has no rights entry.
    const { client } = fakeSql({ documents: TWO_AREAS });
    const smuggled = { workspaceId: WORKSPACE, identity: agentToken, actor: { kind: "member", userId: USER }, embed: async () => ({ modelId: "m", vector }), minSimilarity: 0.5 } as unknown as Parameters<typeof createSemanticBackend>[0];
    const answer = await createSemanticBackend(smuggled, { sql: client, rights: async () => ({ access: "kein", areas: {} }) }).search("Frage", { includeStale: false });
    expect(answer).toEqual({ available: true, modelId: "m", hits: [] });
  });

  test("an agent token without a rights entry gets no hit (kein); with a right for area A only it gets the hits of A (@t694)", async () => {
    const embed = async () => ({ modelId: "m", vector });
    const ask = async (rights: { access: "kein" | "read"; areas: Record<string, "kein" | "read"> }) => {
      const { client } = fakeSql({ documents: TWO_AREAS });
      return createSemanticBackend({ workspaceId: WORKSPACE, identity: agentToken, embed, minSimilarity: 0.5 }, { sql: client, rights: async (tokenId, workspaceId) => (tokenId === TOKEN && workspaceId === WORKSPACE ? rights : { access: "kein", areas: {} }) }).search("Frage", { includeStale: false });
    };
    expect(await ask({ access: "kein", areas: {} })).toEqual({ available: true, modelId: "m", hits: [] });
    const onlyA = await ask({ access: "kein", areas: { A: "read" } });
    expect(onlyA.hits.map((hit) => hit.path)).toEqual(["A – Karte.md"]);
  });

  test("a person and a personal access token without an agent name search as members: every readable card, no rights lookup (@t694)", async () => {
    for (const who of [person, personalToken]) {
      const { client } = fakeSql({ documents: TWO_AREAS });
      const lookedUp: string[] = [];
      const answer = await createSemanticBackend({ workspaceId: WORKSPACE, identity: who, embed: async () => ({ modelId: "m", vector }), minSimilarity: 0.5 }, { sql: client, rights: async (tokenId) => { lookedUp.push(tokenId); return { access: "kein", areas: {} }; } }).search("Frage", { includeStale: false });
      expect(answer.hits.map((hit) => hit.path).sort()).toEqual(["A – Karte.md", "B – Karte.md"]);
      expect(lookedUp).toEqual([]);
    }
  });

  test("no actor can be derived: no semantic side, and the database is not asked (@t694)", async () => {
    const cases: Array<{ name: string; who: ApiRequestIdentity | null | undefined }> = [
      { name: "anonymous", who: { authKind: "anonymous" } },
      { name: "session without user", who: { authKind: "session" } },
      { name: "agent token without token id", who: { authKind: "access-token", userId: USER, agentName: "Bot" } },
      { name: "agent token without user", who: { authKind: "access-token", tokenId: TOKEN, agentName: "Bot" } },
      { name: "no identity", who: null },
    ];
    for (const entry of cases) {
      const { client, asked } = fakeSql({ documents: TWO_AREAS });
      const answer = await createSemanticBackend({ workspaceId: WORKSPACE, identity: entry.who as ApiRequestIdentity, embed: async () => ({ modelId: "m", vector }), minSimilarity: 0.5 }, { sql: client }).search("Frage", { includeStale: false });
      expect({ name: entry.name, answer, asked }).toEqual({ name: entry.name, answer: { available: false, modelId: "", hits: [] }, asked: [] });
    }
  });
});

describe("semanticActorFromIdentity (@t694)", () => {
  test("agent token -> agent with user and token; everything else with a user -> member; no user -> null", () => {
    expect(semanticActorFromIdentity(agentToken)).toEqual({ kind: "agent", userId: USER, tokenId: TOKEN });
    expect(semanticActorFromIdentity(person)).toEqual({ kind: "member", userId: USER });
    expect(semanticActorFromIdentity(personalToken)).toEqual({ kind: "member", userId: USER });
    expect(semanticActorFromIdentity({ authKind: "access-token", userId: USER, tokenId: TOKEN })).toEqual({ kind: "member", userId: USER });
    expect(semanticActorFromIdentity({ authKind: "instance-key", userId: USER })).toEqual({ kind: "member", userId: USER });
    expect(semanticActorFromIdentity({ authKind: "session" })).toBeNull();
    expect(semanticActorFromIdentity({ authKind: "anonymous" })).toBeNull();
    expect(semanticActorFromIdentity(null)).toBeNull();
    expect(semanticActorFromIdentity(undefined)).toBeNull();
  });

  test("an agent token that cannot be tied to its token and user is no member (fail closed)", () => {
    expect(semanticActorFromIdentity({ authKind: "access-token", userId: USER, agentName: "Bot" })).toBeNull();
    expect(semanticActorFromIdentity({ authKind: "access-token", tokenId: TOKEN, agentName: "Bot" })).toBeNull();
    expect(semanticActorFromIdentity({ authKind: "access-token", agentName: "Bot" })).toBeNull();
  });
});
