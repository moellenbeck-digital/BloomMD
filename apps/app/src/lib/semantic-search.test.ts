import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { relative } from "node:path";
import type { SqlClient } from "./sql-client";
import { SEMANTIC_MIN_SIMILARITY_ENV, SEMANTIC_SEARCH_LIMIT, semanticMinSimilarity, semanticSearch } from "./semantic-search";

const repoRoot = new URL("../../../../", import.meta.url).pathname;

describe("semanticSearch (#694, F2 source check)", () => {
  test("no query on bloom_embedding_chunks outside semanticSearch (reads from the table; the schema and tests are not queries)", () => {
    const glob = new Bun.Glob("{apps,packages,plugins,scripts}/**/*.{ts,tsx}");
    const offenders: string[] = [];
    for (const file of glob.scanSync({ cwd: repoRoot, absolute: true })) {
      const path = relative(repoRoot, file);
      if (/(^|\/)(node_modules|\.next|dist|build)\//.test(path) || /\.test\.tsx?$/.test(path)) continue;
      if (path === "apps/app/src/lib/semantic-search.ts") continue;
      // The indexer (#693) keeps the index up to date; it reads ids, hashes and versions of ONE map to compare, never to answer a question.
      if (path === "apps/app/src/lib/embedding-indexer.ts") continue;
      // The operations report (#800) only counts chunks per workspace and measures the table (ids, counts, bytes); it answers no question.
      if (path === "apps/app/src/lib/embedding-report.ts") continue;
      // The switch command (#801) only deletes the chunks of ONE workspace when it is switched off (`delete from … where workspace_id`); it reads no vector and answers no question.
      if (path === "apps/app/src/lib/embedding-switch.ts") continue;
      if (/\b(from|join)\s+(public\.)?bloom_embedding_chunks\b/i.test(readFileSync(file, "utf8"))) offenders.push(path);
    }
    expect(offenders).toEqual([]);
  });

  test("the one query restricts to the released set before it sorts: the statement text keeps the order", () => {
    const source = readFileSync(new URL("./semantic-search.ts", import.meta.url), "utf8");
    const statement = source.slice(source.indexOf("function statement("), source.indexOf("/** A failure is logged"));
    const restriction = statement.indexOf("c.document_id = any(");
    const liveCard = statement.indexOf("d.deleted_at is null");
    const sortByDistance = statement.indexOf("order by ${bestOrder}");
    expect(restriction).toBeGreaterThan(0);
    expect(liveCard).toBeGreaterThan(restriction);
    expect(sortByDistance).toBeGreaterThan(liveCard);
    // Exactly one statement on the table, no approximate-index hint and no distance in the select list that leaves it.
    expect(statement.match(/from bloom_embedding_chunks/g)).toHaveLength(1);
    expect(statement).toContain("select best.document_id, best.node_id, best.chunk_no, best.content_hash");
    // The unit of "best chunk" (#1312): a node by default, a card with `perCard`; both sorts keep the distance before the chunk number.
    expect(statement).toContain("p.perCard ? sql`c.document_id` : sql`c.document_id, c.node_id`");
    expect(statement).toContain("p.perCard ? sql`c.document_id, distance, c.node_id, c.chunk_no` : sql`c.document_id, c.node_id, distance, c.chunk_no`");
    expect(SEMANTIC_SEARCH_LIMIT).toBe(50);
  });

  test("without a database the answer is empty, never an error and never unfiltered", async () => {
    const previous = process.env.DATABASE_URL;
    delete process.env.DATABASE_URL;
    try {
      const vector = new Array<number>(1024).fill(0);
      vector[0] = 1;
      const answer = await semanticSearch({ workspaceId: "11111111-1111-4111-8111-111111111111", actor: { kind: "member", userId: "22222222-2222-4222-8222-222222222222" }, vector, modelId: "m" });
      expect(answer).toEqual({ hits: [] });
    } finally {
      if (previous !== undefined) process.env.DATABASE_URL = previous;
    }
  });
});

describe("semanticSearch: minimum similarity tau (#695, @t695)", () => {
  const WORKSPACE = "11111111-1111-4111-8111-111111111111";
  const USER = "22222222-2222-4222-8222-222222222222";
  const DOCUMENT = "33333333-3333-4333-8333-333333333333";
  const vector = () => {
    const values = new Array<number>(1024).fill(0);
    values[0] = 1;
    return values;
  };

  /** A tagged-template client that answers by what is asked and records the statements; no database. */
  function fakeSql(chunkRows: unknown[] = []) {
    const statements: Array<{ text: string; values: unknown[] }> = [];
    const client = ((strings: TemplateStringsArray, ...values: unknown[]) => {
      // A nested fragment (sql`...` inside sql`...`) is inlined with its own text and values, as the real client does; everything else is a parameter.
      let text = strings[0]!;
      const flat: unknown[] = [];
      strings.slice(1).forEach((part, index) => {
        const value = values[index] as { fragmentText?: string; fragmentValues?: unknown[] } | undefined;
        if (value && typeof value === "object" && typeof value.fragmentText === "string") {
          text += value.fragmentText + part;
          flat.push(...(value.fragmentValues ?? []));
        } else {
          text += `?${part}`;
          flat.push(values[index]);
        }
      });
      values = flat;
      if (text.includes("from bloom_documents d") && text.includes("semantic_search_enabled")) return Promise.resolve([{ id: DOCUMENT, filename: "G – Karte.md", markdown: "# Karte\n" }]);
      if (text.includes("from bloom_embedding_chunks")) {
        statements.push({ text, values });
        return Promise.resolve(chunkRows);
      }
      return Object.assign(Promise.resolve([]), { fragmentText: text, fragmentValues: values });
    }) as unknown as SqlClient;
    return { client, statements };
  }
  const input = { workspaceId: WORKSPACE, actor: { kind: "member", userId: USER } as const, vector: vector(), modelId: "m" };

  test("the setting: a number from -1 to 1 in BLOOMMD_SEMANTIC_MIN_SIMILARITY; anything else is not set", () => {
    expect(SEMANTIC_MIN_SIMILARITY_ENV).toBe("BLOOMMD_SEMANTIC_MIN_SIMILARITY");
    expect(semanticMinSimilarity({ [SEMANTIC_MIN_SIMILARITY_ENV]: "0.62" })).toBe(0.62);
    expect(semanticMinSimilarity({ [SEMANTIC_MIN_SIMILARITY_ENV]: " -0.5 " })).toBe(-0.5);
    expect(semanticMinSimilarity({ [SEMANTIC_MIN_SIMILARITY_ENV]: "1" })).toBe(1);
    for (const value of [undefined, "", "  ", "abc", "NaN", "Infinity", "1.01", "-1.5", "0,5"]) expect(semanticMinSimilarity({ [SEMANTIC_MIN_SIMILARITY_ENV]: value })).toBeNull();
    expect(semanticMinSimilarity({})).toBeNull();
  });

  test("perCard (#1312): the best chunk is chosen per card (distinct on the document) before the sort and the cut; by default per node; the hits are the same shape", async () => {
    const row = { document_id: DOCUMENT, node_id: "n2", chunk_no: 1, content_hash: "sha256:best" };
    const perNode = fakeSql([row]);
    await semanticSearch({ ...input, minSimilarity: 0.5 }, { sql: perNode.client });
    const perCard = fakeSql([row]);
    const answer = await semanticSearch({ ...input, minSimilarity: 0.5, perCard: true }, { sql: perCard.client });
    const [nodeText, cardText] = [perNode.statements[0]!.text, perCard.statements[0]!.text];
    expect(nodeText).toContain("select distinct on (c.document_id, c.node_id)");
    expect(nodeText).toContain("order by c.document_id, c.node_id, distance, c.chunk_no");
    expect(cardText).toContain("select distinct on (c.document_id)");
    expect(cardText).toContain("order by c.document_id, distance, c.node_id, c.chunk_no");
    // Same filters, same tau, same cut after the choice of the best chunk.
    for (const text of [nodeText, cardText]) {
      expect(text).toContain("c.document_id = any(");
      expect(text).toContain("(c.embedding <=> ?::vector) <= ?::float8");
      expect(text).toMatch(/order by best\.distance, best\.filename, best\.node_id\s+limit \?/);
    }
    expect(answer).toEqual({ hits: [{ documentId: DOCUMENT, path: "G – Karte.md", nodeId: "n2", chunkNo: 1, contentHash: "sha256:best", rank: 1 }] });
  });

  test("without a valid tau the answer is empty and the database is not asked (fail closed)", async () => {
    for (const minSimilarity of [undefined, null, Number.NaN, 1.5, -1.5, Number.POSITIVE_INFINITY, "0.5" as unknown as number]) {
      const { client, statements } = fakeSql([{ document_id: DOCUMENT, node_id: "n1", chunk_no: 0, content_hash: "sha256:aa" }]);
      const answer = await semanticSearch({ ...input, minSimilarity }, { sql: client });
      expect(JSON.stringify(answer)).toBe(JSON.stringify({ hits: [] }));
      expect(statements).toEqual([]);
    }
  });

  test("with a tau the statement carries it as a condition on the distance (1 - tau), and the hit names chunk and hash but no similarity", async () => {
    const { client, statements } = fakeSql([{ document_id: DOCUMENT, node_id: "n1", chunk_no: 2, content_hash: "sha256:abc" }]);
    const answer = await semanticSearch({ ...input, minSimilarity: 0.75 }, { sql: client });
    expect(answer).toEqual({ hits: [{ documentId: DOCUMENT, path: "G – Karte.md", nodeId: "n1", chunkNo: 2, contentHash: "sha256:abc", rank: 1 }] });
    expect(statements).toHaveLength(1);
    const { text, values } = statements[0]!;
    expect(text).toContain("(c.embedding <=> ?::vector) <= ?::float8");
    expect(values).toContain(0.25);
    // The condition is part of the inner statement: before its sort, not on the answer.
    expect(text.indexOf("<= ?::float8")).toBeLessThan(text.indexOf("order by c.document_id, c.node_id, distance"));
    expect(JSON.stringify(answer)).not.toMatch(/distance|similarity|score/i);
  });
});
