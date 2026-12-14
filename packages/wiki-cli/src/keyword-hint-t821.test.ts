/**
 * Ticket #821, test marker @t821 — hint "Mit Stichwörtern suchen" for 0 hits on an input written as a question (E11: the pilot runs
 * lexically only). `agent search` answers with `hinweis`, `bloommd_search` with `hint`; hits and short inputs stay as they were, and
 * the hint `semantisch nicht verfügbar` is never overwritten.
 */
import { KEYWORD_SEARCH_HINT } from "@bloommd/core/search-hint";
import { describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runAgentCli } from "./agent-cli";
import { knowledgeServerOptions } from "./knowledge-mcp";
import { KnowledgeService } from "./knowledge-service";
import { VaultKnowledgeStore, writeAccessConfig } from "./knowledge-store";

const QUESTION = "Wer bezahlt meine Bahnfahrt zum Kunden?";
const NOT_AVAILABLE = "semantisch nicht verfügbar";

async function vault() {
  const root = await mkdtemp(join(tmpdir(), "bloommd-t821-"));
  await writeAccessConfig(join(root, ".bloommd"), { access: "read", areas: { Learnings: "read" } });
  await mkdir(join(root, "Learnings"), { recursive: true });
  await writeFile(join(root, "Learnings/Lockfile.md"), "# Lockfile <!-- bloommd:id=root -->\n\n## Lockfile pflegen <!-- bloommd:id=n1 -->\n\nDas Lockfile wird mit dem Paketmanager erzeugt.\n", "utf8");
  return root;
}

async function cli(args: string[]): Promise<Record<string, any>> {
  const out: string[] = [];
  const original = console.log;
  console.log = (...values: unknown[]) => void out.push(values.join(" "));
  try {
    expect(await runAgentCli(args, "test")).toBe(0);
  } finally {
    console.log = original;
  }
  return JSON.parse(out.at(-1)!) as Record<string, any>;
}

describe("agent search: hinweis @t821", () => {
  test("a question with 0 hits (mode keyword, the default) has hinweis", async () => {
    const root = await vault();
    for (const query of [QUESTION, "Bahnfahrt?", "wer bezahlt meine Bahnfahrt zum Kunden"]) {
      const json = await cli(["search", query, "--vault", root]);
      expect(json.anzahl).toBe(0);
      expect(json.hinweis).toBe(KEYWORD_SEARCH_HINT);
      expect(json.mode).toBeUndefined();
    }
  });

  test("keywords with 0 hits have no hinweis", async () => {
    const root = await vault();
    for (const query of ["xyzqwv", "xyzqwv abcdef", "xyzqwv abc def"]) {
      const json = await cli(["search", query, "--vault", root]);
      expect(json.anzahl).toBe(0);
      expect("hinweis" in json).toBe(false);
    }
  });

  test("hits: the answer has no hinweis, also for a question", async () => {
    const root = await vault();
    const keywords = await cli(["search", "Lockfile", "--vault", root]);
    expect(keywords.anzahl).toBe(1);
    expect("hinweis" in keywords).toBe(false);
    const question = await cli(["search", "Lockfile pflegen mit dem Paketmanager?", "--vault", root]);
    // The question has words that no card contains: 0 hits and the hint; the same words as keywords found it before.
    expect(question.anzahl).toBe(0);
    expect(question.hinweis).toBe(KEYWORD_SEARCH_HINT);
    const found = await cli(["search", "Lockfile pflegen Paketmanager erzeugt", "--vault", root]);
    expect(found.anzahl).toBe(1);
    expect("hinweis" in found).toBe(false);
  });

  test("without a semantic side both texts come, the old one first and not overwritten", async () => {
    const root = await vault();
    const question = await cli(["search", QUESTION, "--vault", root, "--mode", "hybrid"]);
    expect(question.mode).toBe("hybrid");
    expect(question.hinweis).toBe(`${NOT_AVAILABLE} · ${KEYWORD_SEARCH_HINT}`);
    const keywords = await cli(["search", "xyzqwv", "--vault", root, "--mode", "hybrid"]);
    expect(keywords.hinweis).toBe(NOT_AVAILABLE);
    const hit = await cli(["search", "Lockfile", "--vault", root, "--mode", "hybrid"]);
    expect(hit.hinweis).toBe(NOT_AVAILABLE);
  });
});

describe("bloommd_search: hint @t821", () => {
  const call = async (root: string, args: Record<string, unknown>) => {
    const options = knowledgeServerOptions({ vault: new KnowledgeService(new VaultKnowledgeStore(root), "Owner (CLI)") }, "test");
    return (await options.call("bloommd_search", args)) as { hits: unknown[]; hint?: string };
  };

  test("a question with 0 hits has hint", async () => {
    const root = await vault();
    const answer = await call(root, { query: QUESTION });
    expect(answer.hits).toEqual([]);
    expect(answer.hint).toBe(KEYWORD_SEARCH_HINT);
  });

  test("keywords with 0 hits, or hits: no hint key", async () => {
    const root = await vault();
    expect("hint" in (await call(root, { query: "xyzqwv" }))).toBe(false);
    const hit = await call(root, { query: "Lockfile" });
    expect(hit.hits.length).toBeGreaterThan(0);
    expect("hint" in hit).toBe(false);
  });

  test("hybrid without a semantic side: both texts", async () => {
    const root = await vault();
    expect((await call(root, { query: QUESTION, mode: "hybrid" })).hint).toBe(`${NOT_AVAILABLE} · ${KEYWORD_SEARCH_HINT}`);
    expect((await call(root, { query: QUESTION, mode: "semantic" })).hint).toBe(`${NOT_AVAILABLE} · ${KEYWORD_SEARCH_HINT}`);
  });
});
