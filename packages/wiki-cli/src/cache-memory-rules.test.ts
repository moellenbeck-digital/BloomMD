/**
 * Ticket #682 @t682 — no actor gets a search hit or a citation that another actor asked for, and a revocation works at once in
 * the SAME running process (no restart).
 *
 * "The same process" means: ONE `VaultKnowledgeStore` (with its folder listings) and ONE service / MCP server per actor, built once
 * and used for the whole test. Nothing is rebuilt between the steps, so every cache that could live in that instance is warm.
 * The services run over a store that lists and reads EVERYTHING (like `search-read-boundary.test.ts`, #668), so the boundary of
 * the search and the citation is under test, not the filtering of `GuardedVaultStore` — except where the guarded store is
 * named. There is no search, citation or answer cache today (docs/SUCHE-UND-RAG-PILOT.md 8.1); these tests fix the rule.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { knowledgeServerOptions } from "./knowledge-mcp";
import { KnowledgeService, type SearchHit } from "./knowledge-service";
import { nodeStateFiles, VaultKnowledgeStore } from "./knowledge-store";
import { AccessAudit, AGENT_KEY_ENV, GuardedVaultStore, resolveVaultIdentity, setAgentRights } from "./vault-agents";

const SECRET = "Quarkstrudel";
const map = (title: string, body: string) =>
  `# ${title} <!-- bloommd:id=root -->\n\n## ${body} <!-- bloommd:id=n1 -->\n\nVorspann.\nHier steht Gemeinwort mitten im Satz von ${body}, damit ein Auszug entsteht.\n`;

/** `Aaa-Privat` is the source only actor A may read; `Offen` is readable by both. */
async function vault(withPrivate = true) {
  const root = await mkdtemp(join(tmpdir(), "bloommd-t682-"));
  await mkdir(join(root, "Offen"), { recursive: true });
  await writeFile(join(root, "Offen/Eins.md"), map("Eins", "Abschnitt eins"), "utf8");
  await writeFile(join(root, "Offen/Zwei.md"), map("Zwei", "Abschnitt zwei"), "utf8");
  if (withPrivate) {
    await mkdir(join(root, "Aaa-Privat"), { recursive: true });
    await writeFile(join(root, "Aaa-Privat/Geheim.md"), map("Geheim", `Gehaltsliste ${SECRET}`), "utf8");
    await writeFile(join(root, "Aaa-Privat/Weiter.md"), map("Weiter", "Weitere Gehaltsliste"), "utf8");
  }
  return root;
}

const rightsOf = (root: string, name: string, area: "read" | "kein") => setAgentRights(join(root, ".bloommd"), name, { access: "read", areas: { "Aaa-Privat": area } });

/** The two actors of one running process: they share ONE store instance, each has an identity that is read on every call. */
async function process2(root: string, rightsA: "read" | "kein" = "read") {
  const store = new VaultKnowledgeStore(root);
  const keyA = (await rightsOf(root, "Alfa", rightsA)).key!;
  const keyB = (await rightsOf(root, "Beta", "kein")).key!;
  const serviceOf = (name: string, key: string) =>
    new KnowledgeService(store, name, { identity: () => resolveVaultIdentity(store.stateDir, key, name) });
  const a = serviceOf("Alfa", keyA);
  const b = serviceOf("Beta", keyB);
  const mcp = (service: KnowledgeService) => knowledgeServerOptions({ vault: service }, "test").call;
  return { store, a, b, keyA, keyB, callA: mcp(a), callB: mcp(b) };
}

type Answer = { query?: string; hits: SearchHit[] };
const LEAKS = ["Aaa-Privat", "Geheim", "Weiter", "Gehaltsliste", SECRET];
const savedKey = process.env[AGENT_KEY_ENV];
afterEach(() => {
  if (savedKey === undefined) delete process.env[AGENT_KEY_ENV];
  else process.env[AGENT_KEY_ENV] = savedKey;
});

describe("@t682 A searches and cites, then B asks the same in the same process", () => {
  test("B gets no hit and no citation from A's sources, in any order of the two", async () => {
    const root = await vault(true);
    const baseline = await vault(false);
    const only = await process2(baseline);
    const { a, b, callA, callB, store } = await process2(root);

    for (const args of [{ query: SECRET }, { query: "Gemeinwort" }, { query: "Gehaltsliste", includeStale: true }]) {
      // A first: its answer is cited and holds the private source; this warms everything the instance can keep.
      const answerA = (await callA("bloommd_search", args)) as Answer;
      if (args.query !== "Gemeinwort") expect(answerA.hits.some((hit) => hit.citation?.source === "Aaa-Privat/Geheim.md")).toBe(true);
      // Then B, the same question: the answer of a vault without that area, byte for byte.
      const answerB = (await callB("bloommd_search", args)) as Answer;
      expect(JSON.stringify(answerB)).toBe(JSON.stringify(await only.callB("bloommd_search", args)));
      // The answer echoes the query; what must not appear is anything of A's sources in the hits.
      for (const leak of LEAKS) expect(JSON.stringify(answerB.hits)).not.toContain(leak);
      // And again A afterwards: B's answer did not take anything away from A.
      expect(((await callA("bloommd_search", args)) as Answer).hits).toEqual(answerA.hits);
    }
    // The service API (not only MCP) answers the same way, B first this time and A second.
    expect(await b.search(SECRET)).toEqual({ query: SECRET, hits: [] });
    expect((await a.search(SECRET)).hits.length).toBeGreaterThan(0);
    expect(await b.search(SECRET, { includeStale: true })).toEqual({ query: SECRET, hits: [] });
    // The instance holds listings from A's searches (cache is warm) — and still B finds nothing.
    expect(listingsOf(store).size).toBeGreaterThan(0);
    expect(await b.search(SECRET)).toEqual({ query: SECRET, hits: [] });
  });

  test("a citation A got is not given to B: B cannot open the cited map or node, and its own hits cite only readable maps", async () => {
    const root = await vault(true);
    const store = new VaultKnowledgeStore(root);
    const keyA = (await rightsOf(root, "Alfa", "read")).key!;
    const keyB = (await rightsOf(root, "Beta", "kein")).key!;
    // The guarded store, as the real service builds it, over the ONE store of the process.
    const guarded = (name: string, key: string) => {
      const identity = () => resolveVaultIdentity(store.stateDir, key, name);
      return new KnowledgeService(new GuardedVaultStore(store, identity, new AccessAudit(nodeStateFiles(store.stateDir))), name, { identity });
    };
    const a = guarded("Alfa", keyA);
    const b = guarded("Beta", keyB);

    const cited = (await a.search(SECRET)).hits.find((hit) => hit.citation);
    expect(cited?.citation?.source).toBe("Aaa-Privat/Geheim.md");
    const citation = cited!.citation!;
    // A can follow its citation ...
    expect((await a.getMap(citation.source)).version).toBe(citation.version);
    expect((await a.getNode(citation.source, citation.section.nodeId)).node.title).toBe(citation.section.heading);
    // ... B, holding the very same citation, gets the answer of a map that does not exist.
    const missing = await b.getMap("Aaa-Privat/Gibt-es-nicht.md").then(() => "ok", (error: Error) => error.message.replace("Gibt-es-nicht", "Geheim"));
    await expect(b.getMap(citation.source)).rejects.toThrow();
    await expect(b.getMap(citation.source).then(() => "ok", (error: Error) => error.message)).resolves.toBe(missing);
    await expect(b.getNode(citation.source, citation.section.nodeId)).rejects.toThrow();
    // B's own search: nothing from A's sources, no citation naming them.
    const own = await b.search("Gemeinwort");
    expect(own.hits.length).toBeGreaterThan(0);
    for (const hit of own.hits) expect(hit.citation?.source).toMatch(/^Offen\//);
    for (const leak of LEAKS) expect(JSON.stringify((await b.search(SECRET, { includeStale: true })).hits)).not.toContain(leak);
  });
});

describe("@t682 revocation works at once in the running process", () => {
  test("area taken away: the next search and citation give nothing from it, and the answer is that of a vault without the area", async () => {
    const root = await vault(true);
    const baseline = await vault(false);
    const only = await process2(baseline);
    const { a, callA, store, keyA } = await process2(root);

    const before = (await callA("bloommd_search", { query: SECRET })) as Answer;
    const citation = before.hits[0]?.citation;
    expect(citation?.source).toBe("Aaa-Privat/Geheim.md");
    expect(listingsOf(store).size).toBeGreaterThan(0); // warm: the revocation below comes inside the 2 s of the listings

    // Taken away through the file the real command writes (`bloommd agent rights`), in the same process, no restart.
    await setAgentRights(join(root, ".bloommd"), "Alfa", { access: "read", areas: { "Aaa-Privat": "kein" } });
    for (const args of [{ query: SECRET }, { query: SECRET, includeStale: true }, { query: "Gemeinwort" }, { query: "", status: "neu" }]) {
      const after = (await callA("bloommd_search", args)) as Answer;
      for (const leak of LEAKS) expect(JSON.stringify(after.hits)).not.toContain(leak);
    }
    expect(await a.search(SECRET)).toEqual({ query: SECRET, hits: [] });
    expect(JSON.stringify(await callA("bloommd_search", { query: "Gemeinwort" }))).toBe(JSON.stringify(await only.callA("bloommd_search", { query: "Gemeinwort" })));
    // The key of A still names the same agent; only the right changed.
    expect((await resolveVaultIdentity(store.stateDir, keyA, "Alfa")).kind).toBe("agent");
  });

  test("citation after the revocation: the guarded service refuses the cited map and node at once", async () => {
    const root = await vault(true);
    const store = new VaultKnowledgeStore(root);
    const keyA = (await rightsOf(root, "Alfa", "read")).key!;
    const identity = () => resolveVaultIdentity(store.stateDir, keyA, "Alfa");
    const a = new KnowledgeService(new GuardedVaultStore(store, identity, new AccessAudit(nodeStateFiles(store.stateDir))), "Alfa", { identity });

    const citation = (await a.search(SECRET)).hits[0]!.citation!;
    expect((await a.getMap(citation.source)).version).toBe(citation.version);
    await rightsOf(root, "Alfa", "kein");
    await expect(a.getMap(citation.source)).rejects.toThrow();
    await expect(a.getNode(citation.source, citation.section.nodeId)).rejects.toThrow();
    const after = await a.search(SECRET, { includeStale: true });
    expect(after).toEqual({ query: SECRET, hits: [] });
    expect(after.hits.some((hit) => hit.citation)).toBe(false);
  });

  test("token revoked (key replaced): the old key gets nothing at all from the running process, the new one reads again", async () => {
    const root = await vault(true);
    const { a, callA, store } = await process2(root);
    expect((await a.search(SECRET)).hits.length).toBeGreaterThan(0);
    const fresh = await setAgentRights(join(root, ".bloommd"), "Alfa", { access: "read", areas: { "Aaa-Privat": "read" } }, { newKey: true });
    expect(fresh.key).toBeDefined();

    // The old key is unknown from now on (fail closed): not even the open area.
    expect(await a.search(SECRET)).toEqual({ query: SECRET, hits: [] });
    expect((await a.search("Gemeinwort")).hits).toEqual([]);
    expect((await callA("bloommd_search", { query: "Gemeinwort" })) as Answer).toEqual({ query: "Gemeinwort", hits: [] });
    // A service with the new key, over the SAME store instance, reads again.
    const next = new KnowledgeService(store, "Alfa", { identity: () => resolveVaultIdentity(store.stateDir, fresh.key, "Alfa") });
    expect((await next.search(SECRET)).hits.some((hit) => hit.citation?.source === "Aaa-Privat/Geheim.md")).toBe(true);
  });

  test("the whole access taken away (access kein): nothing is left, neither hit nor citation", async () => {
    const root = await vault(true);
    const { a, store } = await process2(root);
    expect((await a.search("Gemeinwort")).hits.length).toBeGreaterThan(0);
    await setAgentRights(join(root, ".bloommd"), "Alfa", { access: "kein", areas: {} });
    expect(await a.search("Gemeinwort")).toEqual({ query: "Gemeinwort", hits: [] });
    expect(await a.search(SECRET, { includeStale: true })).toEqual({ query: SECRET, hits: [] });
    expect(listingsOf(store).size).toBeGreaterThan(0);
  });
});

describe("@t682 what the only intermediate store of the vault holds", () => {
  test("the folder listings hold names only — no content, no hit, no excerpt, no actor — so a revocation has nothing to empty", async () => {
    const root = await vault(true);
    const { a, store } = await process2(root);
    await a.search(SECRET, { includeStale: true });
    const listings = listingsOf(store);
    expect(listings.size).toBeGreaterThan(0);
    for (const [dir, entry] of listings) {
      expect(Object.keys(entry).sort()).toEqual(["at", "names"]);
      expect(typeof entry.at).toBe("number");
      expect(entry.names === null || entry.names.every((name) => typeof name === "string")).toBe(true);
      expect(dir).not.toContain("Alfa");
    }
    const dump = JSON.stringify([...listings.entries()]);
    for (const content of [SECRET, "Gehaltsliste", "Gemeinwort", "Vorspann", "Alfa", "Beta"]) expect(dump).not.toContain(content);
    // The listing is not a way to read: B, asking for the names a listing holds, still gets nothing of the area.
    const b = new KnowledgeService(store, "Beta", { identity: () => resolveVaultIdentity(store.stateDir, undefined, "Beta") });
    expect((await b.search("Gehaltsliste", { includeStale: true })).hits).toEqual([]);
  });

  test("a person (no identity) is unrestricted in the same process, and an actor's earlier search does not change that", async () => {
    const root = await vault(true);
    const { b, store } = await process2(root);
    await b.search(SECRET);
    const person = new KnowledgeService(store, "Owner (CLI)");
    expect((await person.search(SECRET)).hits.map((hit) => hit.path)).toEqual(["Aaa-Privat/Geheim.md"]);
  });
});

/** The private folder listings of the store (read only here, to prove what they hold). */
function listingsOf(store: VaultKnowledgeStore): Map<string, { names: string[] | null; at: number }> {
  return (store as unknown as { listings: Map<string, { names: string[] | null; at: number }> }).listings;
}
