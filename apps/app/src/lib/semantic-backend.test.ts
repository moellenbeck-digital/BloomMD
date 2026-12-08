import { describe, expect, test } from "bun:test";
import { createSemanticBackend } from "./semantic-backend";
import type { SqlClient } from "./sql-client";

/** Ticket #695 (W12-7), test marker @t695: the semantic side behind `bloommd_search`, without a database (the real one is in the integration test). */

const WORKSPACE = "11111111-1111-4111-8111-111111111111";
const USER = "22222222-2222-4222-8222-222222222222";
const DOCUMENT = "33333333-3333-4333-8333-333333333333";
const actor = { kind: "member", userId: USER } as const;
const vector = Array.from({ length: 1024 }, (_, index) => (index === 0 ? 1 : 0));

function fakeSql(options: { switchedOn?: boolean } = {}) {
  const asked: string[] = [];
  const client = ((strings: TemplateStringsArray) => {
    const text = strings.join("?");
    if (text.includes("select 1 as on_")) {
      asked.push("switch");
      return Promise.resolve(options.switchedOn === false ? [] : [{ on_: 1 }]);
    }
    if (text.includes("from bloom_documents d") && text.includes("semantic_search_enabled")) return Promise.resolve([{ id: DOCUMENT, filename: "G – Karte.md", markdown: "# Karte\n" }]);
    if (text.includes("from bloom_embedding_chunks")) {
      asked.push("chunks");
      return Promise.resolve([{ document_id: DOCUMENT, node_id: "n1", chunk_no: 1, content_hash: "sha256:abc" }]);
    }
    return Promise.resolve([]);
  }) as unknown as SqlClient;
  return { client, asked };
}

describe("createSemanticBackend (@t695)", () => {
  test("with embedding, tau and the switch on: the hits name path, node, chunk and hash, nothing else", async () => {
    const { client, asked } = fakeSql();
    const backend = createSemanticBackend({ workspaceId: WORKSPACE, actor, embed: async () => ({ modelId: " m ", vector }), minSimilarity: 0.5 }, { sql: client });
    const answer = await backend.search("Frage", { includeStale: false });
    expect(answer).toEqual({ available: true, modelId: "m", hits: [{ path: "G – Karte.md", nodeId: "n1", chunkNo: 1, contentHash: "sha256:abc" }] });
    expect(asked).toEqual(["switch", "chunks"]);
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
      const answer = await createSemanticBackend({ workspaceId: WORKSPACE, actor, ...entry.config }, { sql: client }).search(entry.query ?? "Frage", { includeStale: false });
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
      await createSemanticBackend({ workspaceId: WORKSPACE, actor, embed: async () => { throw new Error("CANARY-FRAGETEXT"); }, minSimilarity: 0.5 }, { sql: client }).search("CANARY-FRAGETEXT", { includeStale: false });
    } finally {
      console.error = original;
    }
    expect(JSON.stringify(logged)).not.toContain("CANARY");
  });
});
