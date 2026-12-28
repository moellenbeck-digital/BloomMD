/** Keyword search in cloud mode (#1411): maps are read a few at once, always fresh from the server (no cache, docs/SUCHE-UND-RAG-PILOT.md 2.4). */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseFile } from "@bloommd/core/parser";
import { KnowledgeService } from "./knowledge-service";
import { CloudKnowledgeStore } from "./knowledge-store";

const dirs: string[] = [];
afterEach(async () => {
  while (dirs.length) await rm(dirs.pop()!, { recursive: true, force: true });
});

const name = (index: number) => `Arbeit – Karte ${String(index).padStart(2, "0")}.md`;

/** A stand-in for the server with `count` maps; the maps of `broken` are listed but cannot be read. */
async function cloud(count: number, broken: string[] = []) {
  const notes = new Map(Array.from({ length: count }, (_, index) => [name(index), `# Karte ${index}\n## Regel\nApfel ${index}\n`]));
  const seen = { reads: 0, atOnce: 0 };
  let open = 0;
  const fetcher = (async (input: URL | string) => {
    const path = decodeURIComponent(new URL(String(input)).pathname);
    if (path === "/api/mindmaps/agent-access/rights") return Response.json({ agent: "coder", unrestricted: false, rights: { access: "write", areas: {} } });
    if (path === "/api/mindmaps") return Response.json({ files: [...notes.keys()].map((filename) => ({ filename, frontmatter: {} })) });
    const filename = path.replace("/api/mindmaps/", "");
    seen.reads += 1;
    seen.atOnce = Math.max(seen.atOnce, (open += 1));
    // The later map of a group answers first, so the order of the hits cannot come from the order of the answers.
    await Bun.sleep(12 - 2 * (seen.reads % 6));
    open -= 1;
    if (broken.includes(filename)) return Response.json({ error: "Mindmap not found." }, { status: 404 });
    const doc = parseFile(filename, notes.get(filename)!);
    return Response.json({ filePath: filename, frontmatter: doc.frontmatter, nodes: Object.fromEntries(doc.nodes), rootId: doc.rootId, preamble: "", storage: { version: 1 } });
  }) as typeof fetch;
  const stateDir = await mkdtemp(join(tmpdir(), "bloommd-search-cloud-"));
  dirs.push(stateDir);
  const service = new KnowledgeService(new CloudKnowledgeStore({ url: "https://app.example", token: "bloom_pat_x", workspaceId: "ws1", stateDir, fetch: fetcher }), "coder");
  return { notes, seen, paths: async (query: string, limit?: number) => (await service.search(query, { limit })).hits.map((hit) => hit.path) };
}

const names = (count: number) => Array.from({ length: count }, (_, index) => name(index));

describe("keyword search in cloud mode", () => {
  test("reads at most six maps at once and keeps the order of the list", async () => {
    const { seen, paths } = await cloud(20);
    expect(await paths("Apfel")).toEqual(names(20));
    expect(seen).toEqual({ reads: 20, atOnce: 6 });
  });

  test("a map that cannot be read is left out, the others of its group stay", async () => {
    const { paths } = await cloud(8, [name(2)]);
    expect(await paths("Apfel")).toEqual(names(8).filter((path) => path !== name(2)));
  });

  test("the next search reads every map again: a change counts at once", async () => {
    const { notes, seen, paths } = await cloud(8);
    await paths("Apfel");
    notes.set(name(3), "# Karte 3\n## Regel\nBirne\n");
    expect(await paths("Birne")).toEqual([name(3)]);
    expect(seen.reads).toBe(16);
  });

  test("stops after the group in which the limit is reached", async () => {
    const { seen, paths } = await cloud(20);
    expect(await paths("Apfel", 2)).toEqual(names(2));
    expect(seen.reads).toBe(6);
  });
});
