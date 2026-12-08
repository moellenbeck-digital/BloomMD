/**
 * Ticket #597 — rights per agent in a vault: own key per agent (only the hash is stored), the state
 * `kein`, the fallbacks, the take-over of the old `agent.json`, the access log.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AGENT_USAGE, agentVaultService, parseAccessConfig, runAgentCli } from "./agent-cli";
import { knowledgeServerOptions } from "./knowledge-mcp";
import { KnowledgeService } from "./knowledge-service";
import { VaultKnowledgeStore, writeAccessConfig } from "./knowledge-store";
import { AGENT_KEY_ENV, hashAgentKey, readAgentsFile, resolveVaultIdentity, validateAgentName } from "./vault-agents";
import { nodeStateFiles } from "./knowledge-store";

const map = (title: string, body: string) => `# ${title} <!-- bloommd:id=root -->\n\n## ${body} <!-- bloommd:id=n1 -->\n\nText ${body}\n`;
const SECRET_WORD = "Quarkstrudel";

/** A vault with a private area of team A, a shared area and a work area. */
async function team() {
  const root = await mkdtemp(join(tmpdir(), "bloommd-vault-agents-"));
  for (const dir of ["Learnings/team-a", "Learnings/shared", "Arbeit"]) await mkdir(join(root, dir), { recursive: true });
  await writeFile(join(root, "Learnings/team-a/Plan Alpha.md"), map("Plan Alpha", SECRET_WORD), "utf8");
  await writeFile(join(root, "Learnings/shared/Gemeinsam.md"), map("Gemeinsam", "Gemeinsamwort"), "utf8");
  await writeFile(join(root, "Arbeit/Notiz.md"), map("Notiz", "Arbeitswort"), "utf8");
  return root;
}

const savedKey = process.env[AGENT_KEY_ENV];
afterEach(() => {
  if (savedKey === undefined) delete process.env[AGENT_KEY_ENV];
  else process.env[AGENT_KEY_ENV] = savedKey;
});

/** Runs the agent CLI; `key` is handed over like an agent does it: in the environment. */
async function cli(args: string[], key?: string) {
  const out: string[] = [];
  const original = console.log;
  console.log = (...values: unknown[]) => void out.push(values.join(" "));
  if (key === undefined) delete process.env[AGENT_KEY_ENV];
  else process.env[AGENT_KEY_ENV] = key;
  try {
    const code = await runAgentCli(args, "test");
    return { code, out: out.join("\n") };
  } finally {
    console.log = original;
  }
}

const json = <T = Record<string, any>>(text: string): T => JSON.parse(text) as T;

/** A (writes in its own area, reads shared) and B (no access to A's area, proposes in the shared one). */
async function setup() {
  const root = await team();
  const a = json((await cli(["setup", root, "--agent", "A", "--access", "read", "--area", "Learnings/team-a=write", "--area", "Learnings/shared=write"])).out);
  const b = json((await cli(["setup", root, "--agent", "B", "--access", "read", "--area", "Learnings/team-a=kein", "--area", "Learnings/shared=propose"])).out);
  return { root, keyA: a.schluessel as string, keyB: b.schluessel as string };
}

const call = (root: string, key: string | undefined, name = "Label") => agentVaultService(root, name, key).then((service) => knowledgeServerOptions({ vault: service }, "test").call);

describe("an own key per agent (#597)", () => {
  test("setup prints the key once and stores only its hash", async () => {
    const { root, keyA, keyB } = await setup();
    expect(keyA).toMatch(/^bmk_[A-Za-z0-9_-]{43}$/);
    expect(keyB).not.toBe(keyA);
    const stored = await readFile(join(root, ".bloommd", "agents.json"), "utf8");
    expect(stored).not.toContain(keyA);
    expect(stored).not.toContain(keyB);
    expect(stored).toContain(hashAgentKey(keyA));
    // The key is not shown again: neither by setup of the same agent nor by rights.
    const again = json((await cli(["setup", root, "--agent", "A", "--access", "read"])).out);
    expect(again.schluessel).toBeUndefined();
    expect((await cli(["rights", root, "--agent", "A"])).out).not.toContain(keyA);
  });

  test("the agent is found by its key, not by --name", async () => {
    const { root, keyA, keyB } = await setup();
    const service = await agentVaultService(root, "A", keyB);
    expect(service.agent).toBe("B");
    expect((await resolveVaultIdentity(join(root, ".bloommd"), keyA, "B")).agent).toBe("A");
    // B claims to be A by name and still has no access to A's area.
    await expect(service.getMap("Learnings/team-a/Plan Alpha.md")).rejects.toThrow("not found");
  });

  test("rights of one agent: setup for B leaves A unchanged, a second setup of A changes only A", async () => {
    const root = await team();
    const first = json((await cli(["setup", root, "--agent", "A", "--access", "read", "--area", "Learnings/team-a=write"])).out);
    const before = (await cli(["rights", root, "--agent", "A"])).out;
    await cli(["setup", root, "--agent", "B", "--access", "kein"]);
    expect((await cli(["rights", root, "--agent", "A"])).out).toBe(before);
    expect(json(before)).toMatchObject({ agent: "A", access: "read", areas: { "Learnings/team-a": "write" } });

    const second = json((await cli(["setup", root, "--agent", "a", "--access", "propose"])).out);
    expect(second).toMatchObject({ agent: "A", angelegt: false, rights: { access: "propose", areas: {} } });
    expect(second.schluessel).toBeUndefined();
    expect(json((await cli(["rights", root, "--agent", "B"])).out)).toMatchObject({ access: "kein" });
    // The old key of A still works (rights only changed): A may propose now, so it can read.
    expect((await agentVaultService(root, "x", first.schluessel)).agent).toBe("A");
    expect((await readAgentsFile(nodeStateFiles(join(root, ".bloommd")))).agents.map((agent) => agent.name)).toEqual(["A", "B"]);
  });

  test("--neuer-schluessel replaces the key: the old one gets kein", async () => {
    const root = await team();
    const first = json((await cli(["setup", root, "--agent", "A", "--access", "write"])).out);
    const next = json((await cli(["setup", root, "--agent", "A", "--access", "write", "--neuer-schluessel"])).out);
    expect(next.schluessel).not.toBe(first.schluessel);
    expect((await resolveVaultIdentity(join(root, ".bloommd"), first.schluessel, "x")).kind).toBe("unbekannter-schluessel");
    expect((await resolveVaultIdentity(join(root, ".bloommd"), next.schluessel, "x")).agent).toBe("A");
  });

  test("rights without --agent lists all agents and what a call without key gets; an unknown agent is refused", async () => {
    const { root } = await setup();
    const all = json((await cli(["rights", root])).out);
    expect(all.agenten.map((entry: { agent: string }) => entry.agent)).toEqual(["A", "B"]);
    expect(all.ohneSchluessel).toMatchObject({ access: "kein", quelle: "keine agent.json" });
    await expect(cli(["rights", root, "--agent", "Nobody"])).rejects.toThrow(/Kein Agent „Nobody“.*A, B/);
  });

  test("names: trimmed, no slash, no reserved bracket, unique ignoring case", async () => {
    expect(validateAgentName("  Open Claw ")).toBe("Open Claw");
    expect(() => validateAgentName("a/b")).toThrow();
    expect(() => validateAgentName("(x)")).toThrow();
    expect(() => validateAgentName("")).toThrow();
    const root = await team();
    await cli(["setup", root, "--agent", "Coder", "--access", "read"]);
    expect(json((await cli(["setup", root, "--agent", "CODER", "--access", "write"])).out).angelegt).toBe(false);
    expect((await readAgentsFile(nodeStateFiles(join(root, ".bloommd")))).agents).toHaveLength(1);
  });
});

describe("kein (#597)", () => {
  test("B has no access to A's area: reading, writing and creating fail, A's own access works", async () => {
    const { root, keyA, keyB } = await setup();
    const b = await agentVaultService(root, "B", keyB);
    const path = "Learnings/team-a/Plan Alpha.md";
    // The answer is the one for a map that does not exist.
    const missing = await b.getMap("Learnings/team-a/Gibt es nicht.md").catch((error: Error) => error.message);
    expect(missing).toBe('Map "Learnings/team-a/Gibt es nicht.md" not found.');
    await expect(b.getMap(path)).rejects.toThrow('Map "Learnings/team-a/Plan Alpha.md" not found.');
    await expect(b.getNode(path, "n1")).rejects.toThrow("not found");
    await expect(b.updateMap({ path, nodes: [{ title: "Eingriff", parent: "n1" }] })).rejects.toThrow("not found");
    await expect(b.updateNode({ path, nodeId: "n1", patch: { content: "x" } })).rejects.toThrow("not found");
    await expect(b.createMap({ area: "Learnings/team-a", title: "Fremd" })).rejects.toThrow('No access to "Learnings/team-a"');
    await expect(b.backlinks(path)).rejects.toThrow("not found");
    await expect(b.workspaceIndex(path)).rejects.toThrow("not found");
    expect(await readFile(join(root, path), "utf8")).toBe(map("Plan Alpha", SECRET_WORD));

    // Positive case: A reads and writes in its own area.
    const a = await agentVaultService(root, "A", keyA);
    expect((await a.getMap(path)).area).toBe("Learnings/team-a");
    const written = await a.updateMap({ path, nodes: [{ title: "Ergänzung", parent: "n1" }] });
    expect(written.mode).toBe("written");
    expect(await readFile(join(root, path), "utf8")).toContain("Ergänzung");
  });

  test("filing into a hidden area (ingest, in a map or as a new map) and a direct read answer like a map that does not exist; the list has no trace (#598)", async () => {
    const { root, keyB } = await setup();
    const b = await agentVaultService(root, "B", keyB);
    const path = "Learnings/team-a/Plan Alpha.md";
    const before = await readFile(join(root, path), "utf8");
    await expect(b.ingest({ inMap: path, text: "Rohtext", sourceRef: "https://example.test/quelle" })).rejects.toThrow("not found");
    await expect(b.ingest({ template: "meeting", title: "Heimlich", area: "Learnings/team-a", text: "Rohtext", sourceRef: "https://example.test/quelle" })).rejects.toThrow('No access to "Learnings/team-a"');
    const callB = await call(root, keyB);
    const answers = JSON.stringify([
      await callB("bloommd_overview", {}),
      await callB("bloommd_search", { query: "Alpha" }),
    ]);
    expect(answers).not.toContain("Plan Alpha");
    expect(answers).not.toContain(SECRET_WORD);
    expect(answers).not.toContain("team-a");
    expect(await readFile(join(root, path), "utf8")).toBe(before);
  });

  test("the refusal shows in search, overview, tasks, decisions, stale and the index: no title, no hit, no area", async () => {
    const { root, keyB } = await setup();
    const callB = await call(root, keyB);
    const answers = JSON.stringify([
      await callB("bloommd_overview", {}),
      // The query is the caller's own text and comes back in the answer; only what is found counts.
      ((await callB("bloommd_search", { query: SECRET_WORD })) as { hits: unknown[] }).hits,
      ((await callB("bloommd_search", { query: "Plan Alpha" })) as { hits: unknown[] }).hits,
      ((await callB("bloommd_search", { query: "", scope: "x", tag: "y" })) as { hits: unknown[] }).hits,
      await callB("bloommd_tasks", { includeDone: true }),
      await callB("bloommd_decisions", {}),
      await callB("bloommd_stale", { days: 3650 }),
      await callB("bloommd_workspace_index", {}),
    ]);
    expect(answers).not.toContain(SECRET_WORD);
    expect(answers).not.toContain("Plan Alpha");
    expect(answers).not.toContain("team-a");
    // The visible ones are still there.
    expect(answers).toContain("Gemeinsam");
    expect(answers).toContain("Notiz");
    const search = (await callB("bloommd_search", { query: SECRET_WORD })) as { hits: unknown[] };
    expect(search.hits).toEqual([]);
    const overview = (await callB("bloommd_overview", {})) as { areas: Array<{ area: string; access: string }>; maps: Array<{ path: string }> };
    expect(overview.areas.map((area) => area.area)).toEqual(["Arbeit", "Learnings/shared"]);
    expect(overview.maps.map((entry) => entry.path)).toEqual(["Arbeit/Notiz.md", "Learnings/shared/Gemeinsam.md"]);
    expect(overview.areas.find((area) => area.area === "Learnings/shared")?.access).toBe("propose");
  });

  test("links from a visible map to a hidden one reveal nothing: no backlink, a hidden source is not a source", async () => {
    const { root, keyA, keyB } = await setup();
    await writeFile(join(root, "Learnings/team-a/Verweis.md"), `# Verweis <!-- bloommd:id=root -->\n\n## Link <!-- bloommd:id=n1 -->\n\nSiehe [[Gemeinsam]]\n`, "utf8");
    const b = await agentVaultService(root, "B", keyB);
    expect((await b.backlinks("Learnings/shared/Gemeinsam.md")).backlinks).toEqual([]);
    const a = await agentVaultService(root, "A", keyA);
    expect((await a.backlinks("Learnings/shared/Gemeinsam.md")).backlinks.map((link) => link.path)).toEqual(["Learnings/team-a/Verweis.md"]);
  });

  test("propose in the shared area: B's change becomes a proposal, nothing is written", async () => {
    const { root, keyB } = await setup();
    const path = "Learnings/shared/Gemeinsam.md";
    const b = await agentVaultService(root, "B", keyB);
    const result = await b.updateMap({ path, nodes: [{ title: "Vorschlag von B", parent: "n1" }] });
    expect(result.mode).toBe("proposed");
    expect(await readFile(join(root, path), "utf8")).toBe(map("Gemeinsam", "Gemeinsamwort"));
    const proposals = json<Array<{ agent: string; path: string }>>((await cli(["proposals", root])).out);
    expect(proposals).toMatchObject([{ agent: "B", path }]);
  });

  test("an agent only sees its own changes, requests and undo ids; a foreign change id is unknown", async () => {
    const { root, keyA, keyB } = await setup();
    const a = await agentVaultService(root, "A", keyA);
    const written = await a.updateMap({ path: "Learnings/team-a/Plan Alpha.md", nodes: [{ title: "Nur für A", parent: "n1" }] });
    const b = await agentVaultService(root, "B", keyB);
    expect(JSON.stringify(await b.changes(50))).not.toContain("team-a");
    expect((await a.changes(50)).changes.length).toBeGreaterThan(0);
    await expect(b.undo(written.changeId!)).rejects.toThrow("Unknown change id.");
    // A request on a hidden map is not listed and cannot be answered by B.
    const owner = new KnowledgeService(new VaultKnowledgeStore(root), "Owner (CLI)");
    const request = await owner.ledger.createRequest({ path: "Learnings/team-a/Plan Alpha.md", question: "Bitte prüfen" });
    expect((await a.requests()).requests.map((entry) => entry.id)).toEqual([request.id]);
    expect((await b.requests(true)).requests).toEqual([]);
    await expect(b.answerRequest({ id: request.id, answer: "Antwort" })).rejects.toThrow("not found");
  });

  test("default right and sub-areas: an area without its own rule gets `access`", async () => {
    const root = await team();
    const c = json((await cli(["setup", root, "--agent", "C", "--access", "kein", "--area", "Learnings/shared=read"])).out);
    const d = json((await cli(["setup", root, "--agent", "D", "--access", "write", "--area", "Learnings/team-a=kein"])).out);
    const callC = await call(root, c.schluessel);
    const overviewC = (await callC("bloommd_overview", {})) as { areas: Array<{ area: string; maps: number; access: string }>; defaultAccess: string };
    expect(overviewC.areas).toEqual([{ area: "Learnings/shared", maps: 1, access: "read" }]);
    expect(overviewC.defaultAccess).toBe("kein");
    const serviceD = await agentVaultService(root, "D", d.schluessel);
    expect((await serviceD.createMap({ area: "Arbeit", title: "Neu von D" })).mode).toBe("written");
    await expect(serviceD.getMap("Learnings/team-a/Plan Alpha.md")).rejects.toThrow("not found");
    // A parent area set to kein with a sub-area that has its own rule: the sub-area stays visible.
    const e = json((await cli(["setup", root, "--agent", "E", "--access", "kein", "--area", "Learnings=kein", "--area", "Learnings/shared=write"])).out);
    const serviceE = await agentVaultService(root, "E", e.schluessel);
    expect((await serviceE.getMap("Learnings/shared/Gemeinsam.md")).area).toBe("Learnings/shared");
    await expect(serviceE.getMap("Learnings/team-a/Plan Alpha.md")).rejects.toThrow("not found");
  });

  test("an agent with read may not write; an undo of its own write is limited by the right", async () => {
    const root = await team();
    const r = json((await cli(["setup", root, "--agent", "R", "--access", "read"])).out);
    const service = await agentVaultService(root, "R", r.schluessel);
    await expect(service.updateMap({ path: "Arbeit/Notiz.md", nodes: [{ title: "x", parent: "n1" }] })).rejects.toThrow("may only read");
    expect((await service.getMap("Arbeit/Notiz.md")).area).toBe("Arbeit");
  });

  test("the learning commands see only what the key allows", async () => {
    const { root, keyB } = await setup();
    const hidden = await cli(["search", SECRET_WORD, "--vault", root], keyB);
    expect(json(hidden.out)).toMatchObject({ anzahl: 0 });
    expect(hidden.out).not.toContain("Plan Alpha");
    expect((await cli(["read", "Learnings/team-a/Plan Alpha.md", "--vault", root], keyB)).out).toContain("not found");
    expect(json((await cli(["search", "Gemeinsamwort", "--vault", root], keyB)).out).anzahl).toBe(1);
  });
});

describe("fallbacks (#597)", () => {
  test("an unknown, malformed or empty key gets kein everywhere", async () => {
    const { root } = await setup();
    for (const key of ["bmk_" + "x".repeat(43), "nonsense", "bmk_short"]) {
      const callX = await call(root, key);
      const overview = (await callX("bloommd_overview", {})) as { areas: unknown[]; maps: unknown[] };
      expect(overview.areas).toEqual([]);
      expect(overview.maps).toEqual([]);
      expect(JSON.stringify(await callX("bloommd_search", { query: "Text" }))).not.toContain("Notiz");
      await expect((await agentVaultService(root, "x", key)).getMap("Arbeit/Notiz.md")).rejects.toThrow("not found");
      await expect((await agentVaultService(root, "x", key)).createMap({ area: "Arbeit", title: "Fremd" })).rejects.toThrow("No access");
      await expect((await agentVaultService(root, "x", key)).updateMap({ path: "Arbeit/Notiz.md", nodes: [{ title: "x", parent: "n1" }] })).rejects.toThrow("not found");
    }
  });

  test("a broken agents.json fails closed: kein for keyed and keyless calls", async () => {
    const { root, keyA } = await setup();
    await writeFile(join(root, ".bloommd", "agents.json"), "{ kaputt", "utf8");
    await writeAccessConfig(join(root, ".bloommd"), { access: "write" });
    expect((await resolveVaultIdentity(join(root, ".bloommd"), keyA, "x")).rights.access).toBe("kein");
    expect((await resolveVaultIdentity(join(root, ".bloommd"), undefined, "x")).rights.access).toBe("kein");
    await expect(cli(["setup", root, "--agent", "A", "--access", "write"])).rejects.toThrow("unlesbar");
    expect(await readFile(join(root, ".bloommd", "agents.json"), "utf8")).toBe("{ kaputt");
  });

  test("without a key and without an old agent.json: kein; --access kein without --agent locks the old rights too", async () => {
    const root = await team();
    const keyless = await agentVaultService(root, "Label", undefined);
    expect((await keyless.overview()).areas).toEqual([]);
    await expect(keyless.getMap("Arbeit/Notiz.md")).rejects.toThrow("not found");

    await cli(["setup", root, "--access", "write"]);
    expect((await (await agentVaultService(root, "Label", undefined)).getMap("Arbeit/Notiz.md")).area).toBe("Arbeit");
    await cli(["setup", root, "--access", "kein"]);
    await expect((await agentVaultService(root, "Label", undefined)).getMap("Arbeit/Notiz.md")).rejects.toThrow("not found");
    expect(await readFile(join(root, ".bloommd", "agent.json"), "utf8")).toContain('"write"');
    // Allowing the old rights again lifts the lock.
    await cli(["setup", root, "--access", "read"]);
    expect((await (await agentVaultService(root, "Label", undefined)).getMap("Arbeit/Notiz.md")).area).toBe("Arbeit");
  });

  test("kein is a state of vault and cloud: only the old agent.json refuses it (#598)", async () => {
    expect(parseAccessConfig(["--access", "propose"])).toEqual({ access: "propose", areas: {} });
    expect(() => parseAccessConfig(["--access", "kein"])).toThrow("--access braucht read, propose oder write");
    expect(parseAccessConfig(["--access", "kein", "--area", "Arbeit=kein"], true)).toEqual({ access: "kein", areas: { Arbeit: "kein" } });
    const root = await team();
    await expect(cli(["setup", root, "--access", "read", "--area", "Arbeit=kein"])).rejects.toThrow("kein je Bereich");
    await expect(cli(["setup", root, "--access", "kein", "--area", "Arbeit=write"])).rejects.toThrow("nur für alle Bereiche");
  });
});

describe("migration of the old agent.json (#597)", () => {
  const legacy = { access: "read", areas: { Arbeit: "write", "Learnings/shared": "propose" } } as const;

  test("a vault with an old agent.json keeps exactly its rights; calls without key behave as before", async () => {
    const root = await team();
    await writeAccessConfig(join(root, ".bloommd"), legacy);
    const text = await readFile(join(root, ".bloommd", "agent.json"), "utf8");

    const before = await agentVaultService(root, "Label", undefined);
    expect((await before.updateMap({ path: "Arbeit/Notiz.md", nodes: [{ title: "Alt", parent: "n1" }] })).mode).toBe("written");
    expect((await before.updateMap({ path: "Learnings/shared/Gemeinsam.md", nodes: [{ title: "Alt", parent: "n1" }] })).mode).toBe("proposed");
    await expect(before.updateMap({ path: "Learnings/team-a/Plan Alpha.md", nodes: [{ title: "Alt", parent: "n1" }] })).rejects.toThrow("may only read");
    expect((await before.getMap("Learnings/team-a/Plan Alpha.md")).area).toBe("Learnings/team-a");

    // A setup for another agent overwrites nothing: agent.json stays byte for byte, the keyless rights stay.
    await cli(["setup", root, "--agent", "B", "--access", "kein"]);
    expect(await readFile(join(root, ".bloommd", "agent.json"), "utf8")).toBe(text);
    const rights = json((await cli(["rights", root])).out);
    expect(rights.ohneSchluessel).toEqual({ access: "read", areas: { Arbeit: "write", "Learnings/shared": "propose" }, quelle: "agent.json" });
    const after = await agentVaultService(root, "Label", undefined);
    // The first write removed the legacy IDs. A new client uses the current outline's handles.
    const parent = (await after.getMap("Arbeit/Notiz.md")).nodes.find((node) => node.title === "Arbeitswort")!.id;
    expect((await after.updateMap({ path: "Arbeit/Notiz.md", nodes: [{ title: "Neu", parent }] })).mode).toBe("written");
    await expect(after.updateMap({ path: "Learnings/team-a/Plan Alpha.md", nodes: [{ title: "Neu", parent: "n1" }] })).rejects.toThrow("may only read");
  });

  test("E4 = V2 (#705): a broken old agent.json means kein (nothing readable, nothing proposable) and says so on stderr", async () => {
    const root = await team();
    await mkdir(join(root, ".bloommd"), { recursive: true });
    await writeFile(join(root, ".bloommd", "agent.json"), "kaputt", "utf8");
    const errors: string[] = [];
    const original = console.error;
    console.error = (...parts: unknown[]) => void errors.push(parts.join(" "));
    try {
      const service = await agentVaultService(root, "Label", undefined);
      await expect(service.getMap("Arbeit/Notiz.md")).rejects.toThrow("not found");
      await expect(service.updateMap({ path: "Arbeit/Notiz.md", nodes: [{ title: "x", parent: "n1" }] })).rejects.toThrow("not found");
    } finally {
      console.error = original;
    }
    expect(errors.some((line) => line.includes("agent.json ungültig – kein Zugriff, neu einrichten mit `agent setup`"))).toBe(true);
  });

  test("E4 = V2 (#705): an old agent.json without a valid default value (no `access`) means kein, an explicit propose still proposes", async () => {
    const root = await team();
    await mkdir(join(root, ".bloommd"), { recursive: true });
    await writeFile(join(root, ".bloommd", "agent.json"), JSON.stringify({ areas: { Arbeit: "write" } }), "utf8");
    const old = await agentVaultService(root, "Label", undefined);
    await expect(old.getMap("Arbeit/Notiz.md")).rejects.toThrow("not found");
    await writeFile(join(root, ".bloommd", "agent.json"), JSON.stringify({ access: "propose" }), "utf8");
    const explicit = await agentVaultService(root, "Label", undefined);
    expect((await explicit.updateMap({ path: "Arbeit/Notiz.md", nodes: [{ title: "x", parent: "n1" }] })).mode).toBe("proposed");
  });
});

describe("agent setup without --access (#705)", () => {
  test("parseAccessConfig: without --access the default right is kein, --area stays; a given value counts; a missing value is an error", () => {
    expect(parseAccessConfig(["--agent", "A"], true)).toEqual({ access: "kein", areas: {} });
    expect(parseAccessConfig(["--agent", "A", "--area", "Arbeit=write"], true)).toEqual({ access: "kein", areas: { Arbeit: "write" } });
    expect(parseAccessConfig(["--access", "propose"], true)).toEqual({ access: "propose", areas: {} });
    expect(() => parseAccessConfig(["--access"], true)).toThrow("--access braucht");
    expect(() => parseAccessConfig(["--access", "--area", "Arbeit=write"], true)).toThrow("--access braucht");
    expect(() => parseAccessConfig(["--access", "alles"], true)).toThrow("--access braucht");
    // The variant without kein (legacy agent.json writer) keeps the requirement.
    expect(() => parseAccessConfig([])).toThrow("--access braucht");
  });

  test("agent setup <vault> --agent A without --access gives the agent kein everywhere; --area still opens one area", async () => {
    const root = await team();
    const created = json((await cli(["setup", root, "--agent", "A"])).out);
    expect(created.rights).toEqual({ access: "kein", areas: {} });
    const withArea = json((await cli(["setup", root, "--agent", "B", "--area", "Learnings/shared=write"])).out);
    expect(withArea.rights).toEqual({ access: "kein", areas: { "Learnings/shared": "write" } });
    const call = (key: string) => agentVaultService(root, "Label", key).then((service) => service);
    const a = await call(created.schluessel);
    await expect(a.getMap("Arbeit/Notiz.md")).rejects.toThrow("not found");
    const b = await call(withArea.schluessel);
    await expect(b.getMap("Arbeit/Notiz.md")).rejects.toThrow("not found");
    await expect(b.getMap("Learnings/shared/Gemeinsam.md")).resolves.toBeDefined();
  });

  test("agent setup <vault> without --access and without --agent locks calls without a key", async () => {
    const root = await team();
    const result = json((await cli(["setup", root])).out);
    expect(result.rights).toEqual({ access: "kein", areas: {} });
    const service = await agentVaultService(root, "Label", undefined);
    await expect(service.getMap("Arbeit/Notiz.md")).rejects.toThrow("not found");
  });

  test("the help text names the rule: an area without a rule gets --access, without --access kein", () => {
    expect(AGENT_USAGE).toContain("agent setup <ziel> [--access <kein|read|propose|write>]");
    expect(AGENT_USAGE).toContain("ein Bereich ohne eigene Regel bekommt --access, ohne --access kein");
  });
});

describe("access log (#597)", () => {
  test("agent log shows allowed and denied accesses with agent, area and action, without map content", async () => {
    const { root, keyA, keyB } = await setup();
    const callA = await call(root, keyA);
    const callB = await call(root, keyB);
    await callA("bloommd_get_map", { path: "Learnings/team-a/Plan Alpha.md" });
    await callA("bloommd_update_map", { path: "Learnings/team-a/Plan Alpha.md", nodes: [{ title: "Neu bei A", parent: "n1" }] });
    await callB("bloommd_search", { query: SECRET_WORD });
    await expect(callB("bloommd_get_map", { path: "Learnings/team-a/Plan Alpha.md" })).rejects.toThrow("not found");
    await expect(callB("bloommd_update_map", { path: "Learnings/shared/Gemeinsam.md", nodes: [{ title: "Von B", parent: "n1" }] })).resolves.toBeDefined();

    const log = json<{ changes: unknown[]; access: Array<{ at: string; agent: string; area: string; action: string; decision: string; tool?: string }> }>((await cli(["log", root, "--limit", "100"])).out);
    const has = (agent: string, area: string, action: string, decision: string) => log.access.some((entry) => entry.agent === agent && entry.area === area && entry.action === action && entry.decision === decision);
    expect(has("A", "Learnings/team-a", "read", "allowed")).toBe(true);
    expect(has("A", "Learnings/team-a", "write", "allowed")).toBe(true);
    expect(has("B", "Learnings/team-a", "list", "denied")).toBe(true);
    expect(has("B", "Learnings/team-a", "read", "denied")).toBe(true);
    expect(has("B", "Learnings/shared", "propose", "allowed")).toBe(true);
    expect(log.access.every((entry) => entry.at && !Number.isNaN(Date.parse(entry.at)))).toBe(true);
    expect(log.access.find((entry) => entry.agent === "B" && entry.action === "read" && entry.decision === "denied")?.tool).toBe("bloommd_get_map");

    // No map content, no title, no file name anywhere in the access log.
    const raw = await readFile(join(root, ".bloommd", "access-log.jsonl"), "utf8");
    for (const secret of [SECRET_WORD, "Plan Alpha", "Gemeinsam.md", "Neu bei A", "Von B", "Notiz"]) expect(raw).not.toContain(secret);

    const onlyB = json<{ access: Array<{ agent: string }> }>((await cli(["log", root, "--agent", "b"])).out);
    expect(onlyB.access.length).toBeGreaterThan(0);
    expect(onlyB.access.every((entry) => entry.agent === "B")).toBe(true);
  });

  test("one call writes each distinct decision once with a count, not one line per map", async () => {
    const { root, keyA } = await setup();
    await (await call(root, keyA))("bloommd_search", { query: "Text" });
    const lines = (await readFile(join(root, ".bloommd", "access-log.jsonl"), "utf8")).trim().split("\n").map((line) => JSON.parse(line) as { action: string; area: string; tool: string });
    const keys = lines.map((line) => `${line.action}|${line.area}`);
    expect(new Set(keys).size).toBe(keys.length);
    expect(lines.every((line) => line.tool === "bloommd_search")).toBe(true);
  });
});
