/**
 * #1367: `bloommd_search` says how many matching maps are missing only because they are expired or retired (veraltet/ersetzt/verworfen).
 * Only maps the caller may read are counted; only the number leaves. Vault and cloud, through the MCP tool. Marker @t1367.
 *
 * Criteria of the ticket: K1 one expired readable match → no hit, hint "1 passende Karte …"; K2 includeStale → hit, no hint;
 * K3 status veraltet counts alike; K4 no read right → no hint, no count, no path; K5 two overdue next to a valid hit → hit and "2 passende Karten …";
 * K6 status filter → no hint; K7 overdue map that does not match the query → no hint.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { retiredSearchHint } from "@bloommd/core/search-hint";
import { parseFile } from "@bloommd/core/parser";
import { knowledgeServerOptions } from "./knowledge-mcp";
import { KnowledgeService } from "./knowledge-service";
import { CloudKnowledgeStore, VaultKnowledgeStore } from "./knowledge-store";
import { mcpResultText } from "./mcp";
import { setAgentRights, resolveVaultIdentity } from "./vault-agents";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const ONE = "1 passende Karte ist überfällig oder veraltet (includeStale: true)";
const TWO = "2 passende Karten sind überfällig oder veraltet (includeStale: true)";
const QUESTION_HINT = "Mit Stichwörtern suchen (2–3 Wörter, keine ganze Frage)";

const card = (title: string, text: string, front: string[] = []) =>
  [...(front.length > 0 ? ["---", ...front, "---"] : []), `# ${title} <!-- bloommd:id=root01 -->`, "", `## Regel <!-- bloommd:id=n1 -->`, "", text, ""].join("\n");

const EXPIRED = ["status: bestätigt", "stale_after: 2020-01-01"];

/** Path (Arbeit = readable, Privat = no right for the agent) → markdown. */
const FILES: Record<string, string> = {
  // K1/K2/K3: one match each, by word.
  "Arbeit/Abgelaufen.md": card("Abgelaufen", "Zuluwort steht hier.", EXPIRED),
  "Arbeit/Veraltet.md": card("Veraltet", "Yankeewort steht hier.", ["status: veraltet"]),
  // K5: valid hit next to two overdue maps.
  "Arbeit/Gueltig.md": card("Gueltig", "Xraywort gilt Karte.", ["status: bestätigt", "review_by: 2999-01-01"]),
  "Arbeit/AltEins.md": card("Alt eins", "Xraywort gilt Karte alt eins.", EXPIRED),
  "Arbeit/AltZwei.md": card("Alt zwei", "Xraywort gilt Karte alt zwei.", ["status: ersetzt"]),
  // K4: the same words in an area without read right.
  "Privat/Geheim.md": card("Geheim", "Zuluwort Quarkstrudel.", EXPIRED),
  "Privat/GeheimVeraltet.md": card("Geheim veraltet", "Whiskeywort Quarkstrudel.", ["status: veraltet"]),
  // K7: overdue, but it does not contain the word.
  "Arbeit/AndereAlt.md": card("Andere alt", "Etwas ganz anderes.", EXPIRED),
  // Question-like query: all four words are in one overdue map.
  "Arbeit/Frage.md": card("Frage", "alpha beta gamma delta.", EXPIRED),
  // Tag filter without a query.
  "Arbeit/Getaggt.md": card("Getaggt", "Text.", ["tags: [t1367]", ...EXPIRED]),
};

type Setup = { call: (name: string, args: Record<string, unknown>) => Promise<Record<string, any>> };

function wrap(service: KnowledgeService): Setup {
  const mcp = knowledgeServerOptions({ vault: service }, "test");
  return { call: async (name, args) => JSON.parse(mcpResultText(await mcp.call(name, args))) };
}

async function vault(): Promise<Setup> {
  const root = await mkdtemp(join(tmpdir(), "bloommd-t1367-"));
  roots.push(root);
  for (const [path, markdown] of Object.entries(FILES)) {
    await mkdir(join(root, path, ".."), { recursive: true });
    await writeFile(join(root, path), markdown, "utf8");
  }
  const inner = new VaultKnowledgeStore(root);
  const key = (await setAgentRights(join(root, ".bloommd"), "B", { access: "read", areas: { Privat: "kein" } })).key!;
  const identity = () => resolveVaultIdentity(inner.stateDir, key, "B");
  return wrap(new KnowledgeService(inner, "B", { identity }));
}

async function cloud(): Promise<Setup> {
  const maps = Object.fromEntries(Object.entries(FILES).map(([path, markdown]) => [path.replace("/", " – "), markdown]));
  const fetcher = (async (input: URL | string) => {
    const path = decodeURIComponent(new URL(String(input)).pathname);
    if (path === "/api/mindmaps/agent-access/rights") return Response.json({ agent: "B", unrestricted: false, rights: { access: "read", areas: { Privat: "kein" } } });
    if (path === "/api/mindmaps") return Response.json({ files: Object.keys(maps).map((filename) => ({ filename })) });
    const name = path.replace("/api/mindmaps/", "");
    if (!maps[name]) return new Response("missing", { status: 404 });
    const doc = parseFile(name, maps[name]!);
    return Response.json({ filePath: doc.filePath, frontmatter: doc.frontmatter, nodes: Object.fromEntries(doc.nodes), rootId: doc.rootId, preamble: "", storage: { version: 3 } });
  }) as typeof fetch;
  const stateDir = await mkdtemp(join(tmpdir(), "bloommd-t1367-cloud-"));
  roots.push(stateDir);
  return wrap(new KnowledgeService(new CloudKnowledgeStore({ url: "https://app.example", token: "bloom_pat_x", workspaceId: "ws1", stateDir, fetch: fetcher }), "B"));
}

for (const mode of ["vault", "cloud"] as const) {
  describe(`bloommd_search: hint for maps left out as overdue (${mode}) @t1367`, () => {
    const search = async (args: Record<string, unknown>) => (await (mode === "vault" ? vault() : cloud())).call("bloommd_search", args);

    test("K1 one readable, matching, expired map without includeStale: no hits, hint with 1", async () => {
      const answer = await search({ query: "Zuluwort" });
      expect(answer.hits).toEqual([]);
      expect(answer.hint).toBe(ONE);
    });

    test("K2 includeStale: the map is a hit, no overdue hint", async () => {
      const answer = await search({ query: "Zuluwort", includeStale: true });
      expect(answer.hits.map((hit: { path: string }) => hit.path.replace(" – ", "/"))).toContain("Arbeit/Abgelaufen.md");
      expect(answer).not.toHaveProperty("hint");
    });

    test("K3 status veraltet counts the same", async () => {
      const answer = await search({ query: "Yankeewort" });
      expect(answer.hits).toEqual([]);
      expect(answer.hint).toBe(ONE);
    });

    test("K4 expired or retired map without read right: no hint, no count, no path, no title", async () => {
      for (const query of ["Zuluwort Quarkstrudel", "Whiskeywort", "Quarkstrudel"]) {
        const answer = await search({ query });
        expect(answer.hits).toEqual([]);
        expect(answer).not.toHaveProperty("hint");
        expect(JSON.stringify(answer)).not.toMatch(/Privat|Geheim/);
      }
      // The hidden map is not counted into the number of a readable one: "Zuluwort" exists readable (1) and hidden (1).
      expect((await search({ query: "Zuluwort" })).hint).toBe(ONE);
    });

    test("K5 two overdue maps next to a valid hit: the hit comes, the hint says 2", async () => {
      const answer = await search({ query: "Xraywort" });
      expect(answer.hits.map((hit: { path: string }) => hit.path.replace(" – ", "/"))).toEqual(["Arbeit/Gueltig.md"]);
      expect(answer.hint).toBe(TWO);
    });

    test("K6 status filter: the filter applies as given, no overdue hint", async () => {
      const veraltet = await search({ query: "Yankeewort", status: "veraltet" });
      expect(veraltet.hits.length).toBeGreaterThan(0);
      expect(veraltet).not.toHaveProperty("hint");
      const other = await search({ query: "Zuluwort", status: "neu" });
      expect(other.hits).toEqual([]);
      expect(other).not.toHaveProperty("hint");
    });

    test("K7 overdue map that does not match the query: no hint (also when only some words match)", async () => {
      expect(await search({ query: "Nichtvorhandenwort" })).not.toHaveProperty("hint");
      expect(await search({ query: "Zuluwort Nichtvorhandenwort" })).not.toHaveProperty("hint");
    });

    test("a search without overdue maps keeps the answer as it was (no hint key)", async () => {
      const answer = await search({ query: "Xraywort", includeStale: true });
      expect(answer).not.toHaveProperty("hint");
      expect(answer.hits.length).toBe(3);
    });

    test("the overdue hint comes first, the keyword hint for a question is appended with ' · '", async () => {
      const answer = await search({ query: "alpha beta gamma delta" });
      expect(answer.hits).toEqual([]);
      expect(answer.hint).toBe(`${ONE} · ${QUESTION_HINT}`);
    });

    test("a question with a hit and an overdue map: only the overdue hint", async () => {
      const answer = await search({ query: "Xraywort gilt Regel Karte" });
      expect(answer.hits.length).toBeGreaterThan(0);
      expect(answer.hint).toBe(TWO);
    });

    test("a search by filter without a word has no overdue hint", async () => {
      const answer = await search({ query: "", tag: "t1367" });
      expect(answer).not.toHaveProperty("hint");
    });

    test("mode hybrid without a semantic side keeps its own hint (semantic and hybrid are not part of #1367)", async () => {
      const answer = await search({ query: "Zuluwort", mode: "hybrid" });
      expect(answer.hint).toBe("semantisch nicht verfügbar");
    });
  });
}

describe("retiredSearchHint @t1367", () => {
  test("singular, plural, none", () => {
    expect(retiredSearchHint(1)).toBe(ONE);
    expect(retiredSearchHint(2)).toBe(TWO);
    expect(retiredSearchHint(12)).toBe("12 passende Karten sind überfällig oder veraltet (includeStale: true)");
    expect(retiredSearchHint(0)).toBeUndefined();
  });
});

describe("bloommd_search description @t1367", () => {
  test("names the overdue hint and includeStale", () => {
    const tool = knowledgeServerOptions({ vault: new KnowledgeService(new VaultKnowledgeStore("/nonexistent"), "Test") }, "test").tools.find((entry) => entry.name === "bloommd_search")!;
    expect(tool.description).toContain("passende Karten sind überfällig oder veraltet (includeStale: true)");
  });
});
