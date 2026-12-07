import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { relative } from "node:path";
import { SEMANTIC_SEARCH_LIMIT, semanticSearch } from "./semantic-search";

const repoRoot = new URL("../../../../", import.meta.url).pathname;

describe("semanticSearch (#694, F2 source check)", () => {
  test("no query on bloom_embedding_chunks outside semanticSearch (reads from the table; the schema and tests are not queries)", () => {
    const glob = new Bun.Glob("{apps,packages,plugins,scripts}/**/*.{ts,tsx}");
    const offenders: string[] = [];
    for (const file of glob.scanSync({ cwd: repoRoot, absolute: true })) {
      const path = relative(repoRoot, file);
      if (/(^|\/)(node_modules|\.next|dist|build)\//.test(path) || /\.test\.tsx?$/.test(path)) continue;
      if (path === "apps/app/src/lib/semantic-search.ts") continue;
      if (/\b(from|join)\s+(public\.)?bloom_embedding_chunks\b/i.test(readFileSync(file, "utf8"))) offenders.push(path);
    }
    expect(offenders).toEqual([]);
  });

  test("the one query restricts to the released set before it sorts: the statement text keeps the order", () => {
    const source = readFileSync(new URL("./semantic-search.ts", import.meta.url), "utf8");
    const statement = source.slice(source.indexOf("function statement("), source.indexOf("/** A failure is logged"));
    const restriction = statement.indexOf("c.document_id = any(");
    const liveCard = statement.indexOf("d.deleted_at is null");
    const sortByDistance = statement.indexOf("order by c.document_id, c.node_id, distance");
    expect(restriction).toBeGreaterThan(0);
    expect(liveCard).toBeGreaterThan(restriction);
    expect(sortByDistance).toBeGreaterThan(liveCard);
    // Exactly one statement on the table, no approximate-index hint and no distance in the select list that leaves it.
    expect(statement.match(/from bloom_embedding_chunks/g)).toHaveLength(1);
    expect(statement).toContain("select best.document_id, best.node_id");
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
