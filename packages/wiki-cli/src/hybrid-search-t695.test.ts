/**
 * Ticket #695 (W12-7), test marker @t695 — `mode` of `bloommd_search` and of `agent search`, the fusion by rank and the citation
 * path of the semantic hits (docs/SEMANTISCHE-SUCHE.md 3.1, 3.3, 3.4).
 *
 * The semantic side is a stub with fixed answers (as the vectors are fixed in @t694): what is under test is the service around it —
 * the mode, the fusion, the quote from the living text with the hash check, the second check of the rights (F5) and the hint when
 * there is no semantic side. The real backend over Postgres is in `tests/integration/hybrid-search-db.integration.test.ts`.
 */
import { chunkContentHash, chunkMap } from "@bloommd/core/chunking";
import type { SemanticBackend, SemanticBackendAnswer, SemanticBackendHit } from "@bloommd/core/hybrid-ranking";
import { describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { knowledgeServerOptions } from "./knowledge-mcp";
import { HYBRID_DEFAULT_LIMIT, KnowledgeService, parseSearchMode, type SearchHit } from "./knowledge-service";
import { VaultKnowledgeStore } from "./knowledge-store";

const MODEL = "test-model:1024";
const COMMON = "Gemeinwort";
const map = (title: string, body: string, front = "") =>
  `${front}# ${title} <!-- bloommd:id=root -->\n\n## ${body} <!-- bloommd:id=n1 -->\n\nHier steht ${COMMON} mitten im Satz von ${body}, damit ein Auszug entsteht.\n\n## Zweiter ${body} <!-- bloommd:id=n2 -->\n\nNur ${body} ohne das gemeinsame Wort.\n`;

async function vault() {
  const root = await mkdtemp(join(tmpdir(), "bloommd-t695-"));
  await mkdir(join(root, "Offen"), { recursive: true });
  await mkdir(join(root, "Privat"), { recursive: true });
  for (const name of ["Eins", "Zwei", "Drei"]) await writeFile(join(root, `Offen/${name}.md`), map(name, `Abschnitt ${name.toLowerCase()}`), "utf8");
  await writeFile(join(root, "Privat/Geheim.md"), map("Geheim", "Gehaltsliste"), "utf8");
  return root;
}

/** The hit the index would have stored for the chunk of `nodeId` of a card as it is on disk now. */
async function indexed(service: KnowledgeService, path: string, nodeId: string, chunkNo = 0): Promise<SemanticBackendHit> {
  const document = await service.store.read(path);
  const chunk = chunkMap({ path, version: document.version, markdown: document.markdown }).find((entry) => entry.nodeId === nodeId && entry.chunkNo === chunkNo)!;
  return { path, nodeId, chunkNo, contentHash: chunkContentHash(chunk, MODEL) };
}

const stub = (hits: SemanticBackendHit[] | (() => SemanticBackendHit[]), available = true): SemanticBackend & { calls: Array<{ query: string; includeStale: boolean }> } => {
  const calls: Array<{ query: string; includeStale: boolean }> = [];
  return {
    calls,
    async search(query, options): Promise<SemanticBackendAnswer> {
      calls.push({ query, includeStale: options.includeStale });
      return { available, modelId: MODEL, hits: typeof hits === "function" ? hits() : hits };
    },
  };
};

const open = (root: string, semantic?: SemanticBackend) => new KnowledgeService(new VaultKnowledgeStore(root), "Owner (CLI)", semantic ? { semantic } : {});
const order = (hits: SearchHit[]) => hits.map((hit) => `${hit.path}#${hit.nodeId}`);

describe("mode (@t695)", () => {
  test("without mode and with mode keyword the answer is the one of before, key for key", async () => {
    const root = await vault();
    const service = open(root);
    const plain = await service.search(COMMON);
    const keyword = await service.search(COMMON, { mode: "keyword" });
    expect(JSON.stringify(keyword)).toBe(JSON.stringify(plain));
    expect(Object.keys(plain)).toEqual(["query", "hits"]);
    expect(plain.hits.length).toBeGreaterThan(0);
    // A backend is not asked for a keyword search.
    const backend = stub([]);
    const withBackend = await open(root, backend).search(COMMON, { mode: "keyword" });
    expect(JSON.stringify(withBackend)).toBe(JSON.stringify(plain));
    expect(backend.calls).toEqual([]);
  });

  test("an invalid mode is refused with a message that names the allowed values, and answers no hit", async () => {
    const root = await vault();
    const service = open(root);
    for (const mode of ["fuzzy", "", "KEYWORD", "semantisch", 7, true, {}]) {
      const failure = await service.search(COMMON, { mode }).then(() => null, (error: Error) => error);
      expect(failure?.message).toContain("Invalid mode");
      expect(failure?.message).toContain("keyword, semantic, hybrid");
    }
    expect(() => parseSearchMode("nearest")).toThrow(/Allowed: keyword, semantic, hybrid/);
    expect(parseSearchMode(undefined)).toBe("keyword");
  });

  test("through MCP: mode is in the schema; an invalid value is an error, not a hit list", async () => {
    const root = await vault();
    const options = knowledgeServerOptions({ vault: open(root) }, "test");
    const search = options.tools!.find((tool) => tool.name === "bloommd_search")!;
    const mode = (search.inputSchema as { properties: Record<string, { enum?: string[] }> }).properties.mode!;
    expect(mode.enum).toEqual(["keyword", "semantic", "hybrid"]);
    await expect(options.call("bloommd_search", { query: COMMON, mode: "fuzzy" })).rejects.toThrow(/Invalid mode "fuzzy"\. Allowed: keyword, semantic, hybrid/);
    const same = (await options.call("bloommd_search", { query: COMMON })) as { hits: SearchHit[] };
    const keyword = (await options.call("bloommd_search", { query: COMMON, mode: "keyword" })) as { hits: SearchHit[] };
    expect(JSON.stringify(keyword)).toBe(JSON.stringify(same));
  });

  test("semantic and hybrid need a query", async () => {
    const root = await vault();
    await expect(open(root, stub([])).search("  ", { mode: "hybrid" })).rejects.toThrow(/query must not be empty for mode hybrid/);
    await expect(open(root, stub([])).search("", { mode: "semantic", status: "bestätigt" })).rejects.toThrow(/query must not be empty for mode semantic/);
  });

  test("no semantic side (no backend, or one that says so): hybrid gives the keyword hits and the hint, semantic none and the hint", async () => {
    const root = await vault();
    const keyword = await open(root).search(COMMON);
    for (const service of [open(root), open(root, stub([], false)), open(root, { search: async () => { throw new Error("embedding down"); } })]) {
      const hybrid = await service.search(COMMON, { mode: "hybrid" });
      expect(hybrid.hint).toBe("semantisch nicht verfügbar");
      expect(hybrid.mode).toBe("hybrid");
      expect(JSON.stringify(hybrid.hits)).toBe(JSON.stringify(keyword.hits));
      const semantic = await service.search(COMMON, { mode: "semantic" });
      expect(semantic).toEqual({ query: COMMON, mode: "semantic", hits: [], hint: "semantisch nicht verfügbar" });
    }
  });
});

describe("hybrid: fusion and citation path (@t695)", () => {
  test("plain Markdown shares derived handles across keyword hits, chunks and citations; renamed headings reject stale hits", async () => {
    const root = await mkdtemp(join(tmpdir(), "bloommd-plain-hybrid-"));
    const path = "Plain.md";
    const markdown = "# Plain\n\n## Quelle\n\nGemeinwort steht hier als belegbarer Inhalt.\n";
    await writeFile(join(root, path), markdown, "utf8");
    const plain = open(root);
    const keyword = (await plain.search(COMMON)).hits.find((hit) => hit.kind === "node")!;
    expect(keyword.title).toBe("Quelle");
    const backend = stub([await indexed(plain, path, keyword.nodeId)]);
    const answer = await open(root, backend).search(COMMON, { mode: "hybrid" });
    expect(answer.hits).toHaveLength(1);
    expect(answer.hits[0]).toMatchObject({
      nodeId: keyword.nodeId,
      foundBy: "beides",
      citation: { section: { heading: "Quelle", nodeId: keyword.nodeId }, excerpt: "Gemeinwort steht hier als belegbarer Inhalt." },
    });
    expect((await plain.store.read(path)).markdown).toBe(markdown);

    // An external heading rename changes the handle: an old index must not quote the wrong section.
    await writeFile(join(root, path), markdown.replace("## Quelle", "## Neue Quelle"), "utf8");
    const reopened = open(root, backend);
    expect((await reopened.search(COMMON, { mode: "semantic" })).hits).toEqual([]);
    const refreshed = (await reopened.search(COMMON, { mode: "hybrid" })).hits;
    expect(refreshed).toHaveLength(1);
    expect(refreshed[0]).toMatchObject({ title: "Neue Quelle", foundBy: "lexikalisch" });
    expect(refreshed[0]!.nodeId).not.toBe(keyword.nodeId);
  });

  test("a node in both lists comes before nodes that are in one list only at the same height; foundBy and rank are set; no score leaves", async () => {
    const root = await vault();
    const plain = open(root);
    // Keyword list L: the n1 nodes of the four cards in the order the keyword search finds them.
    const keyword = (await plain.search(COMMON)).hits.filter((hit) => hit.kind === "node");
    expect(order(keyword)).toEqual(["Offen/Drei.md#n1", "Offen/Eins.md#n1", "Offen/Zwei.md#n1", "Privat/Geheim.md#n1"]);
    // S: Zwei#n1 is the nearest (and also in L), then Eins#n2 (only semantic).
    const backend = stub([await indexed(plain, "Offen/Zwei.md", "n1"), await indexed(plain, "Offen/Eins.md", "n2")]);
    const answer = await open(root, backend).search(COMMON, { mode: "hybrid" });
    expect(backend.calls).toEqual([{ query: COMMON, includeStale: false }]);
    expect(answer.mode).toBe("hybrid");
    expect(answer.hint).toBeUndefined();
    // Zwei#n1 is in both lists. Eins#n2 (semantic rank 2) and Eins#n1 (keyword rank 2) have the same score: the semantic rank wins.
    expect(order(answer.hits)).toEqual(["Offen/Zwei.md#n1", "Offen/Drei.md#n1", "Offen/Eins.md#n2", "Offen/Eins.md#n1", "Privat/Geheim.md#n1"]);
    expect(answer.hits.map((hit) => hit.foundBy)).toEqual(["beides", "lexikalisch", "semantisch", "lexikalisch", "lexikalisch"]);
    expect(answer.hits.map((hit) => hit.rank)).toEqual([1, 2, 3, 4, 5]);
    expect(JSON.stringify(answer)).not.toMatch(/score|similarity|distance|contentHash/i);
  });

  test("a semantic hit is quoted from the living text: chunk text word for word, the version that was read, chunkNo", async () => {
    const root = await vault();
    const plain = open(root);
    const answer = await open(root, stub([await indexed(plain, "Offen/Eins.md", "n2")])).search("Frage ohne Wortüberschneidung", { mode: "semantic" });
    expect(answer.hits).toHaveLength(1);
    const [hit] = answer.hits;
    expect(hit).toMatchObject({ path: "Offen/Eins.md", nodeId: "n2", kind: "node", title: "Zweiter Abschnitt eins", foundBy: "semantisch", rank: 1 });
    const version = (await plain.getMap("Offen/Eins.md")).version;
    expect(hit!.citation).toEqual({
      source: "Offen/Eins.md",
      section: { heading: "Zweiter Abschnitt eins", nodeId: "n2" },
      version,
      chunkNo: 0,
      excerpt: "Nur Abschnitt eins ohne das gemeinsame Wort.",
    });
    // The excerpt stands word for word in the node as bloommd_get_node shows it.
    const node = await plain.getNode("Offen/Eins.md", "n2");
    expect(node.node.content).toContain(hit!.citation!.excerpt);
  });

  test("the version is the one read now: a changed card gives a new version, and a changed chunk text drops the hit (hash differs)", async () => {
    const root = await vault();
    const plain = open(root);
    const hit = await indexed(plain, "Offen/Eins.md", "n2");
    const service = open(root, stub([hit]));
    const before = (await service.search("Frage", { mode: "semantic" })).hits[0]!.citation!.version;
    // Another node changes: the chunk of n2 is as it was, so the hit stays, with the new version of the card.
    await writeFile(join(root, "Offen/Eins.md"), map("Eins", "Abschnitt eins").replace("Hier steht", "Dort steht"), "utf8");
    const after = (await service.search("Frage", { mode: "semantic" })).hits[0]!.citation!;
    expect(after.version).not.toBe(before);
    expect(after.version).toBe((await plain.getMap("Offen/Eins.md")).version);
    // The text of n2 itself changes: the index is behind, the hit is gone and the old text is not quoted.
    await writeFile(join(root, "Offen/Eins.md"), map("Eins", "Abschnitt eins").replace("Nur Abschnitt eins", "Jetzt Abschnitt eins"), "utf8");
    const gone = await service.search("Frage", { mode: "semantic" });
    expect(gone).toEqual({ query: "Frage", mode: "semantic", hits: [] });
    expect(JSON.stringify(gone)).not.toContain("Nur Abschnitt");
  });

  test("a hash mismatch drops a semantic-only hit; a node the keyword list found as well stays as a keyword hit", async () => {
    const root = await vault();
    const plain = open(root);
    const stale = { ...(await indexed(plain, "Offen/Eins.md", "n1")), contentHash: "sha256:00" };
    const staleOnly = { ...(await indexed(plain, "Offen/Zwei.md", "n2")), contentHash: "sha256:11" };
    const answer = await open(root, stub([staleOnly, stale])).search(COMMON, { mode: "hybrid" });
    // Eins#n1 is in both lists and stays first; the semantic-only Zwei#n2 would have been second and is gone.
    expect(order(answer.hits)).toEqual(["Offen/Eins.md#n1", "Offen/Drei.md#n1", "Offen/Zwei.md#n1", "Privat/Geheim.md#n1"]);
    expect(answer.hits.every((hit) => hit.foundBy === "lexikalisch")).toBe(true);
    // The keyword hit has its citation of #667 (the line with the word), not a chunk citation.
    for (const hit of answer.hits) {
      expect(hit.citation!.excerpt).toContain(COMMON);
      expect(hit.citation).not.toHaveProperty("chunkNo");
    }
  });

  test("a chunk that no longer exists, or a map that is gone, drops the hit", async () => {
    const root = await vault();
    const plain = open(root);
    const missingChunk = { ...(await indexed(plain, "Offen/Eins.md", "n2")), chunkNo: 3 };
    const missingNode = { ...(await indexed(plain, "Offen/Eins.md", "n2")), nodeId: "weg" };
    const missingMap = { ...(await indexed(plain, "Offen/Eins.md", "n2")), path: "Offen/Nirgends.md" };
    const answer = await open(root, stub([missingChunk, missingNode, missingMap])).search("Frage", { mode: "semantic" });
    expect(answer).toEqual({ query: "Frage", mode: "semantic", hits: [] });
  });

  test("only the best `limit` nodes (default 5) go through the citation path", async () => {
    expect(HYBRID_DEFAULT_LIMIT).toBe(5);
    const root = await vault();
    const plain = open(root);
    const all = [
      await indexed(plain, "Offen/Eins.md", "n1"),
      await indexed(plain, "Offen/Eins.md", "n2"),
      await indexed(plain, "Offen/Zwei.md", "n1"),
      await indexed(plain, "Offen/Zwei.md", "n2"),
      await indexed(plain, "Offen/Drei.md", "n1"),
      await indexed(plain, "Offen/Drei.md", "n2"),
    ];
    const read: string[] = [];
    class Counting extends VaultKnowledgeStore {
      override async read(path: string) {
        read.push(path);
        return super.read(path);
      }
    }
    const service = new KnowledgeService(new Counting(root), "Owner (CLI)", { semantic: stub(all) });
    const answer = await service.search("Frage", { mode: "semantic" });
    expect(order(answer.hits)).toEqual(["Offen/Eins.md#n1", "Offen/Eins.md#n2", "Offen/Zwei.md#n1", "Offen/Zwei.md#n2", "Offen/Drei.md#n1"]);
    // The sixth node (Drei#n2) was not read, quoted or shown.
    expect(JSON.stringify(answer)).not.toContain("Zweiter Abschnitt drei");
    expect(answer.hits.map((hit) => hit.rank)).toEqual([1, 2, 3, 4, 5]);
    expect((await service.search("Frage", { mode: "semantic", limit: 2 })).hits).toHaveLength(2);
  });

  test("an expired card is left out of the semantic hits unless includeStale; with it the hit is marked (Z2)", async () => {
    const root = await vault();
    await writeFile(join(root, "Offen/Alt.md"), map("Alt", "Altlast", "---\nstale_after: 2020-01-01\nstatus: veraltet\n---\n"), "utf8");
    const plain = open(root);
    const hit = await indexed(plain, "Offen/Alt.md", "n2");
    const backend = stub([hit]);
    const service = open(root, backend);
    expect((await service.search("Frage", { mode: "semantic" })).hits).toEqual([]);
    const marked = (await service.search("Frage", { mode: "semantic", includeStale: true })).hits;
    expect(backend.calls.map((call) => call.includeStale)).toEqual([false, true]);
    expect(marked).toHaveLength(1);
    expect(marked[0]!.citation!.stale).toMatchObject({ status: "veraltet", expired: true });
    expect(marked[0]!.expired).toBe(true);
  });

  test("filters (area, tag, status) apply to semantic hits as to keyword hits", async () => {
    const root = await vault();
    await writeFile(join(root, "Offen/Getaggt.md"), map("Getaggt", "Abschnitt tag", "---\ntags: [coder]\nstatus: bestätigt\n---\n"), "utf8");
    const plain = open(root);
    const hits = [await indexed(plain, "Offen/Eins.md", "n2"), await indexed(plain, "Offen/Getaggt.md", "n2"), await indexed(plain, "Privat/Geheim.md", "n2")];
    const service = open(root, stub(hits));
    expect(order((await service.search("Frage", { mode: "semantic", area: "Privat" })).hits)).toEqual(["Privat/Geheim.md#n2"]);
    expect(order((await service.search("Frage", { mode: "semantic", tag: "coder" })).hits)).toEqual(["Offen/Getaggt.md#n2"]);
    expect(order((await service.search("Frage", { mode: "semantic", status: "bestätigt" })).hits)).toEqual(["Offen/Getaggt.md#n2"]);
  });
});

describe("hybrid: keyword side ordered by fit (@t1365)", () => {
  const WORD = "Kaffeemaschine";
  const FILE_ORDER = ["Aaa-Nebenbei.md", "Zzz Kaffeemaschine.md"];
  /** The weaker card comes first in file order, the better one (the word in the card title, which counts double) last; all hits fit into the limit. */
  async function fitVault() {
    const root = await mkdtemp(join(tmpdir(), "bloommd-t1365-"));
    await writeFile(join(root, "Aaa-Nebenbei.md"), `# Büroalltag <!-- bloommd:id=root -->\n\n## Küche <!-- bloommd:id=n1 -->\n\nAuch die ${WORD} wird erwähnt.\n`, "utf8");
    await writeFile(join(root, "Zzz Kaffeemaschine.md"), `# ${WORD} entkalken <!-- bloommd:id=root -->\n\n## Anleitung <!-- bloommd:id=n1 -->\n\nDie ${WORD} braucht Entkalker.\n`, "utf8");
    return root;
  }
  /** The cards in the order of their first hit. */
  const cards = (hits: SearchHit[]) => [...new Set(hits.map((hit) => hit.path))];

  test("the best fitting card is rank 1 on the keyword side and first in the answer, although a weaker card is first in file order and all hits fit", async () => {
    const root = await fitVault();
    // Mode keyword: all hits fit, so the file order holds (unchanged).
    expect(cards((await open(root).search(WORD)).hits)).toEqual(FILE_ORDER);
    expect(cards((await open(root).search(WORD, { mode: "keyword" })).hits)).toEqual(FILE_ORDER);

    const answer = await open(root, stub([])).search(WORD, { mode: "hybrid", limit: 10 });
    expect(answer.hint).toBeUndefined();
    expect(cards(answer.hits)).toEqual(["Zzz Kaffeemaschine.md", "Aaa-Nebenbei.md"]);
    expect(answer.hits.every((hit) => hit.foundBy === "lexikalisch")).toBe(true);
    expect(answer.hits.map((hit) => hit.rank)).toEqual(answer.hits.map((_, index) => index + 1));
    // Rank 1 is a hit of the best card; of the n1 nodes the better card's is first.
    expect(answer.hits[0]!.path).toBe("Zzz Kaffeemaschine.md");
    const nodes = answer.hits.filter((hit) => hit.nodeId === "n1");
    expect(order(nodes)).toEqual(["Zzz Kaffeemaschine.md#n1", "Aaa-Nebenbei.md#n1"]);
    expect(nodes[0]!.rank!).toBeLessThan(nodes[1]!.rank!);
  });

  test("without a semantic side hybrid answers as before: keyword hits in file order and the hint", async () => {
    const root = await fitVault();
    const answer = await open(root, stub([], false)).search(WORD, { mode: "hybrid" });
    expect(answer.hint).toBeDefined();
    expect(cards(answer.hits)).toEqual(FILE_ORDER);
  });
});

describe("hybrid: rights before the output (F5, @t695)", () => {
  /** A service for an agent with `read` on everything; `revoke()` takes the right away from the next question on. */
  function agent(root: string, semantic: SemanticBackend) {
    let revoked = false;
    class Spy extends VaultKnowledgeStore {
      onRead: (path: string) => void = () => undefined;
      override async read(path: string) {
        const document = await super.read(path);
        this.onRead(path);
        return document;
      }
    }
    const store = new Spy(root);
    const service = new KnowledgeService(store, "B", { semantic, identity: async () => ({ agent: "B", rights: revoked ? { access: "kein", areas: {} } : { access: "read", areas: {} } }) });
    return { service, store, revoke: () => { revoked = true; } };
  }

  test("a right taken away after the card was read and before the answer leaves: the hit is dropped, and when none is left the answer is that of a search that found nothing", async () => {
    const root = await vault();
    const hit = await indexed(open(root), "Offen/Eins.md", "n2");
    const { service, store, revoke } = agent(root, stub([hit]));
    store.onRead = () => revoke();
    const answer = await service.search("Frage", { mode: "semantic" });
    // The same bytes as a question the semantic side finds nothing for.
    const nothing = await open(root, stub([])).search("Frage", { mode: "semantic" });
    expect(JSON.stringify(answer)).toBe(JSON.stringify(nothing));
    expect(JSON.stringify(answer)).toBe(JSON.stringify({ query: "Frage", mode: "semantic", hits: [] }));
    const hybrid = agent(root, stub([hit]));
    hybrid.store.onRead = () => hybrid.revoke();
    expect(JSON.stringify(await hybrid.service.search("Frage", { mode: "hybrid" }))).toBe(JSON.stringify({ query: "Frage", mode: "hybrid", hits: [] }));
  });

  test("a right taken away before the card is read: the hit is dropped, the readable hits stay and are renumbered", async () => {
    const root = await vault();
    const plain = open(root);
    const secret = await indexed(plain, "Privat/Geheim.md", "n2");
    const open1 = await indexed(plain, "Offen/Eins.md", "n2");
    const guarded = new KnowledgeService(new VaultKnowledgeStore(root), "B", { semantic: stub([secret, open1]), identity: async () => ({ agent: "B", rights: { access: "read", areas: { Privat: "kein" } } }) });
    const answer = await guarded.search("Frage", { mode: "semantic" });
    expect(order(answer.hits)).toEqual(["Offen/Eins.md#n2"]);
    expect(answer.hits[0]!.rank).toBe(1);
    expect(JSON.stringify(answer)).not.toMatch(/Geheim|Gehaltsliste/);
  });

  test("an agent without a right entry (kein) gets nothing, also when the semantic side names the node", async () => {
    const root = await vault();
    const hit = await indexed(open(root), "Offen/Eins.md", "n2");
    const nothing = new KnowledgeService(new VaultKnowledgeStore(root), "B", { semantic: stub([hit]), identity: async () => ({ agent: "B", rights: { access: "kein", areas: {} } }) });
    expect(await nothing.search("Frage", { mode: "semantic" })).toEqual({ query: "Frage", mode: "semantic", hits: [] });
    expect(await nothing.search("Frage", { mode: "hybrid" })).toEqual({ query: "Frage", mode: "hybrid", hits: [] });
  });
});
