/**
 * Ticket #668 — the search asks the read boundary before it forms candidates.
 *
 * The service is built over a store that lists and reads EVERYTHING (an unguarded `VaultKnowledgeStore`), so the
 * boundary of the search itself is under test, not the filtering of `GuardedVaultStore` in front of it.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agentVaultService } from "./agent-cli";
import { knowledgeServerOptions } from "./knowledge-mcp";
import { KnowledgeService } from "./knowledge-service";
import { nodeStateFiles, VaultKnowledgeStore, type KnowledgeStore } from "./knowledge-store";
import { AGENT_KEY_ENV, readAccessLog, resolveVaultIdentity, setAgentRights, vaultReadBoundary } from "./vault-agents";

const SECRET = "Quarkstrudel";
const map = (title: string, body: string, front = "") => `${front}# ${title} <!-- bloommd:id=root -->\n\n## ${body} <!-- bloommd:id=n1 -->\n\nText ${body}\n`;
const EXPIRED = "---\nstale_after: 2020-01-01\nstatus: veraltet\n---\n";

/** `Aaa-Privat` (area B) sorts before `Offen` (area A) in the listing: if B took part, it would use the limit first. */
async function vault(withB: boolean) {
  const root = await mkdtemp(join(tmpdir(), "bloommd-t668-"));
  await mkdir(join(root, "Offen"), { recursive: true });
  await writeFile(join(root, "Offen/Eins.md"), map("Eins", "Gemeinwort eins"), "utf8");
  await writeFile(join(root, "Offen/Zwei.md"), map("Zwei", "Gemeinwort zwei"), "utf8");
  await writeFile(join(root, "Offen/Alt.md"), map("Alt", "Altwort offen", EXPIRED), "utf8");
  if (withB) {
    await mkdir(join(root, "Aaa-Privat"), { recursive: true });
    await writeFile(join(root, "Aaa-Privat/Geheim.md"), map("Geheim", `Gemeinwort ${SECRET}`), "utf8");
    await writeFile(join(root, "Aaa-Privat/Weiter.md"), map("Weiter", "Gemeinwort weiter"), "utf8");
    await writeFile(join(root, "Aaa-Privat/Abgelaufen.md"), map("Abgelaufen", `Altwort ${SECRET}`, EXPIRED), "utf8");
  }
  return root;
}

/** A store that counts what is read, to prove a hidden map is never even opened. */
function spy(inner: VaultKnowledgeStore): { store: KnowledgeStore; reads: string[] } {
  const reads: string[] = [];
  const store: KnowledgeStore = {
    kind: "vault",
    stateDir: inner.stateDir,
    list: () => inner.list(),
    read: (path) => (reads.push(path), inner.read(path)),
    write: (path, markdown, version) => inner.write(path, markdown, version),
    freePath: (area, title) => inner.freePath(area, title),
  };
  return { store, reads };
}

async function agentKey(root: string, access = "kein" as "kein" | "read") {
  const set = await setAgentRights(join(root, ".bloommd"), "B", { access: "read", areas: { "Aaa-Privat": access } });
  return set.key!;
}

/** The service of agent B over the unguarded store: identity (and its rights) is read on every call, as in the real service. */
function serviceOf(root: string, key: string, store?: KnowledgeStore) {
  const inner = new VaultKnowledgeStore(root);
  const identity = () => resolveVaultIdentity(inner.stateDir, key, "B");
  return new KnowledgeService(store ?? inner, "B", { identity });
}

const savedKey = process.env[AGENT_KEY_ENV];
afterEach(() => {
  if (savedKey === undefined) delete process.env[AGENT_KEY_ENV];
  else process.env[AGENT_KEY_ENV] = savedKey;
});

describe("KnowledgeService.search: the boundary comes before the candidates (#668)", () => {
  test("Kandidatenmenge: a hidden map is never read, not even to check validity", async () => {
    const root = await vault(true);
    const { store, reads } = spy(new VaultKnowledgeStore(root));
    const service = serviceOf(root, await agentKey(root), store);
    await service.search(SECRET, { includeStale: true });
    await service.search("", { status: "veraltet", includeStale: true });
    await service.search("Gemeinwort");
    expect(reads.length).toBeGreaterThan(0);
    expect(reads.filter((path) => path.startsWith("Aaa-Privat"))).toEqual([]);
  });

  test("a word only in the hidden area: the same answer as in a vault without it", async () => {
    const withB = await vault(true);
    const withoutB = await vault(false);
    const answer = await serviceOf(withB, await agentKey(withB)).search(SECRET);
    const baseline = await serviceOf(withoutB, await agentKey(withoutB)).search(SECRET);
    expect(answer.hits).toEqual([]);
    expect(answer).toEqual(baseline);
  });

  test("Trefferzahl, Reihenfolge and limit equal those of a vault with only the readable area", async () => {
    const withB = await vault(true);
    const withoutB = await vault(false);
    const keyB = await agentKey(withB);
    const keyA = await agentKey(withoutB);
    for (const limit of [undefined, 1, 2, 3]) {
      const hidden = await serviceOf(withB, keyB).search("Gemeinwort", { limit });
      const only = await serviceOf(withoutB, keyA).search("Gemeinwort", { limit });
      expect(hidden).toEqual(only);
    }
    const first = await serviceOf(withB, keyB).search("Gemeinwort", { limit: 1 });
    expect(first.hits.map((hit) => hit.path)).toEqual(["Offen/Eins.md"]);
    // Without a filter on the words: every map, the hidden area included, would otherwise be listed.
    expect((await serviceOf(withB, keyB).search("", { status: "veraltet", includeStale: true })).hits.map((hit) => hit.path)).toEqual(["Offen/Alt.md"]);
  });

  test("includeStale brings no map from the hidden area, not even as expired", async () => {
    const root = await vault(true);
    const service = serviceOf(root, await agentKey(root));
    const answer = JSON.stringify(await service.search("Altwort", { includeStale: true }));
    expect(answer).toContain("Offen/Alt.md");
    for (const hidden of ["Abgelaufen", "Aaa-Privat", SECRET]) expect(answer).not.toContain(hidden);
    // #1367: the readable expired map is counted ("1"); the hidden one (it has the word too) is not, and nothing else of it leaves.
    expect(JSON.stringify(await service.search("Altwort"))).toBe(JSON.stringify({ query: "Altwort", hits: [], hint: "1 passende Karte ist überfällig oder veraltet (includeStale: true)" }));
  });

  test("an area filter on the hidden area answers like one on an area that does not exist", async () => {
    const root = await vault(true);
    const service = serviceOf(root, await agentKey(root));
    const hidden = await service.search("Gemeinwort", { area: "Aaa-Privat" });
    const invented = await service.search("Gemeinwort", { area: "Erfunden" });
    expect(hidden).toEqual(invented);
  });

  test("the right is asked again on every search: set to kein between two searches, the second one finds nothing", async () => {
    const root = await vault(true);
    const key = await agentKey(root, "read");
    const service = serviceOf(root, key);
    expect((await service.search(SECRET)).hits.length).toBeGreaterThan(0);
    await setAgentRights(join(root, ".bloommd"), "B", { access: "read", areas: { "Aaa-Privat": "kein" } });
    expect((await service.search(SECRET)).hits).toEqual([]);
    expect((await service.search("Gemeinwort")).hits.map((hit) => hit.path)).toEqual(["Offen/Eins.md", "Offen/Zwei.md"]);
  });

  test("a person (no identity) and an unrestricted call find everything", async () => {
    const root = await vault(true);
    const person = new KnowledgeService(new VaultKnowledgeStore(root), "Owner (CLI)");
    expect((await person.search("Gemeinwort")).hits.map((hit) => hit.path)).toEqual(["Aaa-Privat/Geheim.md", "Aaa-Privat/Weiter.md", "Offen/Eins.md", "Offen/Zwei.md"]);
    expect((await person.search(SECRET, { includeStale: true })).hits.map((hit) => hit.path).sort()).toEqual(["Aaa-Privat/Abgelaufen.md", "Aaa-Privat/Geheim.md"]);
  });

  test("the boundary names the actor and the moment of the request", async () => {
    const root = await vault(true);
    const now = new Date("2026-12-06T08:00:00Z");
    const boundary = await serviceOf(root, await agentKey(root)).readBoundary(now);
    expect(boundary).toMatchObject({ actor: "B", now });
    expect(boundary.canRead("Aaa-Privat/Geheim.md")).toBe(false);
    expect(boundary.canRead("Offen/Eins.md")).toBe(true);
  });

  test("Rückgabe an den Agenten (bloommd_search over MCP): the answer text equals that of a vault without the hidden area, in both services", async () => {
    const withB = await vault(true);
    const withoutB = await vault(false);
    const keyB = await agentKey(withB);
    const keyA = await agentKey(withoutB);
    const call = async (root: string, key: string) => knowledgeServerOptions({ vault: await agentVaultService(root, "B", key) }, "test").call;
    for (const args of [{ query: SECRET }, { query: "Gemeinwort", limit: 1 }, { query: "Gemeinwort" }, { query: "Altwort", includeStale: true }, { query: "", status: "veraltet" }]) {
      const hidden = JSON.stringify(await (await call(withB, keyB))("bloommd_search", args));
      const only = JSON.stringify(await (await call(withoutB, keyA))("bloommd_search", args));
      expect(hidden).toBe(only);
    }
  });

  test("the access log of a search holds decisions and areas, no title, no file name, no content", async () => {
    const root = await vault(true);
    const key = await agentKey(root);
    await (await agentVaultService(root, "B", key)).search(SECRET, { includeStale: true });
    const log = JSON.stringify(await readAccessLog(nodeStateFiles(join(root, ".bloommd")), 50));
    expect(log).toContain("denied");
    for (const content of [SECRET, "Geheim", "Gemeinwort", "Abgelaufen.md", "Eins.md"]) expect(log).not.toContain(content);
  });
});

describe("CLI search with an agent key (#668)", () => {
  async function search(root: string, text: string, key?: string, extra: string[] = []) {
    const env: Record<string, string | undefined> = { ...process.env };
    delete env[AGENT_KEY_ENV];
    if (key !== undefined) env[AGENT_KEY_ENV] = key;
    const proc = Bun.spawn(["bun", "run", join(import.meta.dir, "cli.ts"), "workspace", "search", text, root, ...extra], { stdout: "pipe", stderr: "pipe", env: env as Record<string, string> });
    const [stdout, stderr] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
    return { code: await proc.exited, stdout, stderr };
  }

  test("with BLOOMMD_AGENT_KEY the CLI keeps to the agent's rights; the answer equals that in a vault without the area", async () => {
    const withB = await vault(true);
    const withoutB = await vault(false);
    const keyB = await agentKey(withB);
    const keyA = await agentKey(withoutB);
    for (const text of [SECRET, "Gemeinwort"]) {
      const hidden = await search(withB, text, keyB, ["--format", "json"]);
      const only = await search(withoutB, text, keyA, ["--format", "json"]);
      expect(hidden.code).toBe(0);
      expect(hidden.stdout).toBe(only.stdout);
    }
    const none = await search(withB, SECRET, keyB);
    expect(none.stdout).toContain("0 Treffer");
    expect(none.stdout + none.stderr).not.toContain("Geheim");
    // And the person's own CLI call still finds everything.
    const person = await search(withB, SECRET);
    expect(person.stdout).toContain("Aaa-Privat/Geheim.md");
  });

  test("a wrong key gets nothing at all (fail closed), the same answer as for kein", async () => {
    const root = await vault(true);
    const wrong = await search(root, "Gemeinwort", "bmk_" + "x".repeat(43), ["--format", "json"]);
    expect(wrong.code).toBe(0);
    expect(JSON.parse(wrong.stdout)).toEqual([]);
  });

  test("a key that is set but empty gets nothing, as in the Wiki (#963)", async () => {
    const root = await vault(true);
    for (const key of ["", "  "]) {
      expect((await vaultReadBoundary(root, key, ["Offen/Eins.md"])).canRead("Offen/Eins.md")).toBe(false);
      const answer = await search(root, "Gemeinwort", key, ["--format", "json"]);
      expect(answer.code).toBe(0);
      expect(JSON.parse(answer.stdout)).toEqual([]);
    }
  });

  test("wiki mcp says on stderr when the key is missing or empty (#963)", async () => {
    const root = await vault(true);
    const start = async (key?: string) => {
      const env: Record<string, string | undefined> = { ...process.env };
      delete env[AGENT_KEY_ENV];
      if (key !== undefined) env[AGENT_KEY_ENV] = key;
      const proc = Bun.spawn(["bun", "run", join(import.meta.dir, "cli.ts"), "mcp", root], { stdin: new Blob([""]), stdout: "pipe", stderr: "pipe", env: env as Record<string, string> });
      const [stderr] = await Promise.all([new Response(proc.stderr).text(), new Response(proc.stdout).text()]);
      await proc.exited;
      return stderr;
    };
    expect(await start()).toContain(`${AGENT_KEY_ENV} ist nicht gesetzt. Der Server läuft uneingeschränkt`);
    expect(await start("")).toContain(`${AGENT_KEY_ENV} ist leer. Der Server liefert keine Seiten`);
    expect(await start("bmk_" + "x".repeat(43))).not.toContain(AGENT_KEY_ENV);
  });

  test("the vault boundary logs one decision per area, without content", async () => {
    const root = await vault(true);
    const key = await agentKey(root);
    const boundary = await vaultReadBoundary(root, key, ["Offen/Eins.md", "Aaa-Privat/Geheim.md"]);
    expect(boundary.canRead("Aaa-Privat/Geheim.md")).toBe(false);
    const log = await readFile(join(root, ".bloommd", "access-log.jsonl"), "utf8");
    expect(log).toContain('"area":"Aaa-Privat"');
    expect(log).toContain('"decision":"denied"');
    expect(log).not.toContain("Geheim");
    expect(log).not.toContain(SECRET);
    // Without a key: the person, unrestricted, no entry.
    expect((await vaultReadBoundary(root, undefined, ["Aaa-Privat/Geheim.md"])).canRead("Aaa-Privat/Geheim.md")).toBe(true);
  });
});
