/**
 * Ticket #667 — every search hit carries a citation, and a citation names only what the caller may read.
 *
 * Same set-up as `search-read-boundary.test.ts` (#668): the service runs over a store that lists and reads EVERYTHING, so it is the
 * boundary of the search and of the citation that is under test, not the filtering of `GuardedVaultStore` in front of it.
 */
import { frontmatterCitation, nodeCitations } from "@bloommd/core/citation";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agentVaultService } from "./agent-cli";
import { knowledgeServerOptions } from "./knowledge-mcp";
import { KnowledgeService, type SearchHit } from "./knowledge-service";
import { VaultKnowledgeStore, type KnowledgeStore } from "./knowledge-store";
import { AGENT_KEY_ENV, resolveVaultIdentity, setAgentRights } from "./vault-agents";

const SECRET = "Quarkstrudel";
const EXPIRED = "---\nstale_after: 2020-01-01\nstatus: veraltet\n---\n";
const map = (title: string, body: string, front = "") => `${front}# ${title} <!-- bloommd:id=root -->\n\n## ${body} <!-- bloommd:id=n1 -->\n\nVorspann.\nHier steht Gemeinwort mitten im Satz von ${body}, damit ein Auszug entsteht.\n`;

async function vault(withB = true) {
  const root = await mkdtemp(join(tmpdir(), "bloommd-t667-"));
  await mkdir(join(root, "Offen"), { recursive: true });
  await writeFile(join(root, "Offen/Eins.md"), map("Eins", "Abschnitt eins"), "utf8");
  await writeFile(join(root, "Offen/Zwei.md"), map("Zwei", "Abschnitt zwei"), "utf8");
  await writeFile(join(root, "Offen/Alt.md"), map("Alt", "Altlast offen", EXPIRED), "utf8");
  if (withB) {
    await mkdir(join(root, "Aaa-Privat"), { recursive: true });
    await writeFile(join(root, "Aaa-Privat/Geheim.md"), map("Geheim", `Gehaltsliste ${SECRET}`), "utf8");
    await writeFile(join(root, "Aaa-Privat/Abgelaufen.md"), map("Abgelaufen", `Altlast ${SECRET}`, EXPIRED), "utf8");
  }
  return root;
}

async function agentKey(root: string) {
  return (await setAgentRights(join(root, ".bloommd"), "B", { access: "read", areas: { "Aaa-Privat": "kein" } })).key!;
}

function agentService(root: string, key: string, store?: KnowledgeStore) {
  const inner = new VaultKnowledgeStore(root);
  return new KnowledgeService(store ?? inner, "B", { identity: () => resolveVaultIdentity(inner.stateDir, key, "B") });
}

const personService = (root: string) => new KnowledgeService(new VaultKnowledgeStore(root), "Owner (CLI)");
const mcp = (service: KnowledgeService) => knowledgeServerOptions({ vault: service }, "test").call;

type Answer = { hits: SearchHit[] };
const savedKey = process.env[AGENT_KEY_ENV];
afterEach(() => {
  if (savedKey === undefined) delete process.env[AGENT_KEY_ENV];
  else process.env[AGENT_KEY_ENV] = savedKey;
});

describe("bloommd_search: citation of a node hit (#667 K1)", () => {
  test("source, section, version and excerpt; version = bloommd_get_map, excerpt = bloommd_get_node", async () => {
    const root = await vault();
    const call = mcp(await agentVaultService(root, "B", await agentKey(root)));
    const { hits } = (await call("bloommd_search", { query: "Gemeinwort" })) as Answer;
    expect(hits.map((hit) => hit.path)).toEqual(["Offen/Eins.md", "Offen/Zwei.md"]);
    for (const hit of hits) {
      expect(hit.kind).toBe("node");
      const citation = hit.citation!;
      expect(citation).toBeDefined();
      expect(citation.source).toBe(hit.path);
      expect(citation.section).toEqual({ heading: hit.title, nodeId: hit.nodeId });
      const got = (await call("bloommd_get_map", { path: hit.path })) as { version: string };
      expect(citation.version).toBe(got.version);
      const node = (await call("bloommd_get_node", { path: hit.path, nodeId: citation.section.nodeId })) as { node: { title: string; content: string } };
      expect(node.node.title).toBe(citation.section.heading);
      expect(node.node.content).toContain(citation.excerpt);
      expect(citation.excerpt).toContain("Gemeinwort");
      expect("line" in citation).toBe(false);
    }
  });

  test("frontmatter hit has a citation (#770), map hit has none", async () => {
    const root = await vault();
    const service = personService(root);
    // A map hit (empty query with a filter) has no passage to quote.
    const byStatus = await service.search("", { status: "veraltet" });
    expect(byStatus.hits.length).toBeGreaterThan(0);
    for (const hit of byStatus.hits) {
      expect(hit.kind).toBe("map");
      expect(hit).not.toHaveProperty("citation");
    }
    // A frontmatter hit is quoted: source, empty section, the version of `getMap`, the matched line word for word.
    const byFront = await service.search("veraltet", { includeStale: true });
    const front = byFront.hits.filter((entry) => entry.kind === "frontmatter");
    expect(front.length).toBeGreaterThan(0);
    for (const hit of front) {
      const citation = hit.citation!;
      expect(citation.source).toBe(hit.path);
      expect(citation.section).toEqual({ heading: "", nodeId: "" });
      expect(citation.version).toBe((await service.getMap(hit.path)).version);
      expect(citation.excerpt).toBe("status: veraltet");
      expect(await readFile(join(root, hit.path), "utf8")).toContain(`\n${citation.excerpt}\n`);
      // The Z2 mark works as on the other citations (an expired, veraltet card).
      expect(citation.stale).toMatchObject({ status: "veraltet", expired: true });
    }
  });

  test("a frontmatter hit in an area the agent may not read gets no citation, and no hit (#770)", async () => {
    const root = await vault();
    await writeFile(join(root, "Aaa-Privat/Front.md"), `---\nscope: ${SECRET}-Bereich\n---\n${map("Front", "Abschnitt")}`, "utf8");
    await writeFile(join(root, "Offen/Front.md"), `---\nscope: ${SECRET}-Bereich\n---\n${map("Front", "Abschnitt")}`, "utf8");
    const key = await agentKey(root);
    const hidden = await (await agentVaultService(root, "B", key)).search(SECRET, { includeStale: true });
    expect(hidden.hits.map((hit) => hit.path)).toEqual(["Offen/Front.md"]);
    expect(hidden.hits[0]!.citation).toMatchObject({ source: "Offen/Front.md", excerpt: `scope: ${SECRET}-Bereich` });
    expect(JSON.stringify(hidden)).not.toContain("Aaa-Privat");
    // Gegenprobe: a person is quoted from B as well.
    const person = await personService(root).search(SECRET, { includeStale: true });
    expect(person.hits.filter((hit) => hit.kind === "frontmatter").map((hit) => hit.citation?.source).sort()).toEqual(["Aaa-Privat/Front.md", "Offen/Front.md"]);
    // The citation is built against the boundary a second time: a hidden map gets none.
    const boundary = await agentService(root, key).readBoundary();
    const store = new VaultKnowledgeStore(root);
    expect(frontmatterCitation(boundary, await store.read("Aaa-Privat/Front.md"), [SECRET.toLowerCase()], "scope")).toBeNull();
    expect(frontmatterCitation(boundary, await store.read("Offen/Front.md"), [SECRET.toLowerCase()], "scope")?.source).toBe("Offen/Front.md");
  });

  test("the version comes from the document read for the search: one read per map, no second one", async () => {
    const root = await vault();
    const inner = new VaultKnowledgeStore(root);
    const reads: string[] = [];
    const store: KnowledgeStore = { kind: "vault", stateDir: inner.stateDir, list: () => inner.list(), read: (path) => (reads.push(path), inner.read(path)), write: (path, markdown, version) => inner.write(path, markdown, version), freePath: (area, title) => inner.freePath(area, title) };
    const { hits } = await agentService(root, await agentKey(root), store).search("Gemeinwort");
    expect(hits.length).toBe(2);
    expect(reads.filter((path) => path === "Offen/Eins.md")).toHaveLength(1);
    expect(reads.filter((path) => path === "Offen/Zwei.md")).toHaveLength(1);
  });
});

describe("a citation names only what the caller may read (#667 K3)", () => {
  test("a word in A and B, also with includeStale: no citation names path, title, section or excerpt from B (MCP)", async () => {
    const root = await vault();
    const call = mcp(await agentVaultService(root, "B", await agentKey(root)));
    for (const args of [{ query: "Gemeinwort" }, { query: "Gemeinwort", includeStale: true }, { query: "Altlast", includeStale: true }, { query: SECRET, includeStale: true }]) {
      // The answer echoes the query; what must not appear is anything of B in the hits.
      const answer = JSON.stringify(((await call("bloommd_search", args)) as Answer).hits);
      for (const secret of ["Aaa-Privat", "Geheim", "Abgelaufen", "Gehaltsliste", SECRET]) expect(answer).not.toContain(secret);
    }
    const stale = (await call("bloommd_search", { query: "Altlast", includeStale: true })) as Answer;
    expect(stale.hits.map((hit) => hit.citation?.source)).toEqual(["Offen/Alt.md"]);
  });

  test("the answer for a word in A and B equals that of a vault without B, citations included", async () => {
    const withB = await vault();
    const withoutB = await vault(false);
    const keyB = await agentKey(withB);
    const keyA = await agentKey(withoutB);
    for (const args of [{ query: "Gemeinwort" }, { query: "Gemeinwort", limit: 1 }, { query: "Altlast", includeStale: true }]) {
      const hidden = JSON.stringify(await mcp(await agentVaultService(withB, "B", keyB))("bloommd_search", args));
      const only = JSON.stringify(await mcp(await agentVaultService(withoutB, "B", keyA))("bloommd_search", args));
      expect(hidden).toBe(only);
    }
  });

  test("the citation is built against the boundary of the request a second time: a hidden map gets none", async () => {
    const root = await vault();
    const boundary = await agentService(root, await agentKey(root)).readBoundary();
    const store = new VaultKnowledgeStore(root);
    expect(nodeCitations(boundary, await store.read("Aaa-Privat/Geheim.md"))("n1", ["gemeinwort"])).toBeNull();
    expect(nodeCitations(boundary, await store.read("Offen/Eins.md"))("n1", ["gemeinwort"])?.source).toBe("Offen/Eins.md");
  });

  test("the right taken away between two searches: the second search has no citation from B", async () => {
    const root = await vault();
    const key = (await setAgentRights(join(root, ".bloommd"), "B", { access: "read", areas: { "Aaa-Privat": "read" } })).key!;
    const service = agentService(root, key);
    expect((await service.search("Gemeinwort")).hits.some((hit) => hit.citation?.source.startsWith("Aaa-Privat"))).toBe(true);
    await setAgentRights(join(root, ".bloommd"), "B", { access: "read", areas: { "Aaa-Privat": "kein" } });
    expect(JSON.stringify(await service.search("Gemeinwort"))).not.toContain("Aaa-Privat");
  });
});

describe("a person gets a citation for every hit (#667 K5)", () => {
  test("hits from B are cited as well, also with includeStale", async () => {
    const root = await vault();
    const { hits } = await personService(root).search("Gemeinwort", { includeStale: true });
    expect(hits.map((hit) => hit.citation?.source).sort()).toEqual(["Aaa-Privat/Abgelaufen.md", "Aaa-Privat/Geheim.md", "Offen/Alt.md", "Offen/Eins.md", "Offen/Zwei.md"]);
    for (const hit of hits) expect(hit.citation!.excerpt).toContain("Gemeinwort");
  });
});

describe("the version follows the map (#667 K4)", () => {
  test("after a change the same search gives another version; the old one is outdated, not wrong", async () => {
    const root = await vault();
    const service = personService(root);
    const call = mcp(service);
    const find = async () => (await service.search("Gemeinwort")).hits.find((hit) => hit.path === "Offen/Eins.md")!.citation!;
    const before = await find();
    expect((await find()).version).toBe(before.version);
    const original = await readFile(join(root, "Offen/Eins.md"), "utf8");
    await writeFile(join(root, "Offen/Eins.md"), `${original}\nNachtrag.\n`, "utf8");
    const after = await find();
    expect(after.version).not.toBe(before.version);
    expect(((await call("bloommd_get_map", { path: "Offen/Eins.md" })) as { version: string }).version).toBe(after.version);
    // The quoted passage was not touched: the old citation is outdated (old version), its excerpt still stands in the node.
    expect(after.excerpt).toBe(before.excerpt);
  });
});

describe("CLI workspace search: citation of every hit (#667 K2)", () => {
  async function search(root: string, text: string, key?: string, extra: string[] = []) {
    const env: Record<string, string | undefined> = { ...process.env };
    delete env[AGENT_KEY_ENV];
    if (key !== undefined) env[AGENT_KEY_ENV] = key;
    const proc = Bun.spawn(["bun", "run", join(import.meta.dir, "cli.ts"), "workspace", "search", text, root, ...extra], { stdout: "pipe", stderr: "pipe", env: env as Record<string, string> });
    const [stdout, stderr] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
    return { code: await proc.exited, stdout, stderr };
  }

  test("each hit: source, section, version, excerpt and line; the excerpt stands in the file, the version is that of bloommd_get_map", async () => {
    const root = await vault();
    // `--include-stale`: the expired maps (Z2, #666) take part, so that every kind of file is cited.
    const run = await search(root, "Gemeinwort", undefined, ["--format", "json", "--include-stale"]);
    expect(run.code).toBe(0);
    const hits = JSON.parse(run.stdout) as Array<{ path: string; citation: { source: string; section: { heading: string; nodeId: string }; version: string; excerpt: string; line: number } }>;
    expect(hits.map((hit) => hit.path).sort()).toEqual(["Aaa-Privat/Abgelaufen.md", "Aaa-Privat/Geheim.md", "Offen/Alt.md", "Offen/Eins.md", "Offen/Zwei.md"]);
    const service = personService(root);
    for (const hit of hits) {
      const text = await readFile(join(root, hit.path), "utf8");
      const { citation } = hit;
      expect(citation.source).toBe(hit.path);
      expect(text.split("\n")[citation.line - 1]).toContain(citation.excerpt);
      expect(citation.excerpt).toContain("Gemeinwort");
      expect(citation.section.heading).not.toBe("");
      expect(citation.section.nodeId).toBe("n1");
      expect(citation.version).toBe((await service.getMap(hit.path)).version);
    }
  });

  test("K3: an agent with kein for B: no citation names B, the answer equals that of a vault without B", async () => {
    const root = await vault();
    const key = await agentKey(root);
    const run = await search(root, "Gemeinwort", key, ["--format", "json"]);
    expect(run.code).toBe(0);
    for (const secret of ["Aaa-Privat", "Geheim", "Abgelaufen", "Gehaltsliste", SECRET]) expect(run.stdout + run.stderr).not.toContain(secret);
    // Alt.md is Z2 (expired): since #666 the file search leaves it out unless `--include-stale` is given.
    expect((JSON.parse(run.stdout) as Array<{ path: string }>).map((hit) => hit.path).sort()).toEqual(["Offen/Eins.md", "Offen/Zwei.md"]);
    const withStale = await search(root, "Gemeinwort", key, ["--format", "json", "--include-stale"]);
    expect((JSON.parse(withStale.stdout) as Array<{ path: string }>).map((hit) => hit.path).sort()).toEqual(["Offen/Alt.md", "Offen/Eins.md", "Offen/Zwei.md"]);
    for (const secret of ["Aaa-Privat", "Geheim", "Abgelaufen", "Gehaltsliste", SECRET]) expect(withStale.stdout + withStale.stderr).not.toContain(secret);
    expect((await search(root, SECRET, key)).stdout).toContain("0 Treffer");
    const without = await vault(false);
    const reference = await search(without, "Gemeinwort", await agentKey(without), ["--format", "json"]);
    expect(run.stdout).toBe(reference.stdout);
  });

  test("the text output shows the citation: source and line, section with node id, version, excerpt", async () => {
    const root = await vault();
    const run = await search(root, "Gemeinwort", undefined, ["--in", "Offen"]);
    expect(run.code).toBe(0);
    const version = (await personService(root).getMap("Offen/Eins.md")).version;
    expect(run.stdout).toMatch(/Zitat: Offen\/Eins\.md:\d+ · Abschnitt eins \(n1\) · Version [0-9a-f]{16} · „.*Gemeinwort.*“/);
    expect(run.stdout).toContain(`Version ${version}`);
    expect((await search(root, "Gemeinwort", undefined, ["--in", "Offen", "--quiet"])).stdout).not.toContain("Zitat:");
  });
});
