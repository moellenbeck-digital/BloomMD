/**
 * Ticket #596 — team areas: `agent team init`, MCP `bloommd_team_init`, owner and review_by of maps made
 * from an area template, vault and cloud names, and the lint of the example area.
 */
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { lintWorkspace } from "@bloommd/core";
import { parseFile } from "@bloommd/core/parser";
import { addDays } from "@bloommd/core/knowledge-templates";
import { runAgentCli } from "./agent-cli";
import { knowledgeServerOptions, KNOWLEDGE_TOOLS } from "./knowledge-mcp";
import { KnowledgeService } from "./knowledge-service";
import { CloudKnowledgeStore, VaultKnowledgeStore, writeAccessConfig } from "./knowledge-store";
import { readWorkspace } from "./workspace";

// Several cases start the CLI in a child process or write whole team areas; on a loaded runner that exceeds bun's 5 s default (#1186).
setDefaultTimeout(30_000);

type Access = "read" | "propose" | "write";

const CLI = new URL("./cli.ts", import.meta.url).pathname;
const TEST_WIKI = new URL("../../../test-wiki", import.meta.url).pathname;
const TITLES = ["Entscheidung", "Runbook", "Learning", "Protokoll"];
const today = () => new Date().toISOString().slice(0, 10);

async function vault(access: Access = "write") {
  const root = await mkdtemp(join(tmpdir(), "bloommd-team-"));
  await writeAccessConfig(join(root, ".bloommd"), { access, areas: {} });
  return { root, service: new KnowledgeService(new VaultKnowledgeStore(root), "OpenClaw") };
}

async function agent(args: string[]) {
  const original = { log: console.log, write: process.stderr.write };
  const out: string[] = [];
  console.log = (...values: unknown[]) => void out.push(values.join(" "));
  process.stderr.write = (() => true) as typeof process.stderr.write;
  try {
    const code = await runAgentCli(args, "test");
    return { code, json: JSON.parse(out[0] ?? "{}") as Record<string, any> };
  } finally {
    console.log = original.log;
    process.stderr.write = original.write;
  }
}

const frontmatterOf = (markdown: string) => parseFile("x.md", markdown).frontmatter as unknown as Record<string, unknown>;

describe("team init in a vault", () => {
  test("creates the Übersicht and the four templates, each with owner", async () => {
    const { root, service } = await vault();
    const result = await service.teamInit({ team: "ops" });
    expect(result).toMatchObject({ team: "ops", area: "Team/ops", owner: "ops", vorgeschlagen: [], uebersprungen: [] });
    expect(result.angelegt).toEqual(["Team/ops/Übersicht.md", ...TITLES.map((title) => `Team/ops/Vorlagen/${title}.md`), "Team/ops/index.md"]);
    const overview = await readFile(join(root, "Team/ops/Übersicht.md"), "utf8");
    expect(frontmatterOf(overview)).toMatchObject({ type: "team-bereich", owner: "ops", review_by: addDays(today(), 365), area: "Team/ops" });
    // the review periods and one link per template
    expect(overview).toContain("| Runbook | 180 Tage |");
    for (const title of TITLES) expect(overview).toContain(`[[Vorlagen/${title}]]`);
    for (const [title, id] of TITLES.map((title) => [title, title.toLowerCase()] as const)) {
      const markdown = await readFile(join(root, `Team/ops/Vorlagen/${title}.md`), "utf8");
      expect(frontmatterOf(markdown)).toMatchObject({ owner: "ops", template: id, type: "team-vorlage", area: "Team/ops/Vorlagen" });
      expect(frontmatterOf(markdown).review_by).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
    // the scaffold: skeleton nodes with a prompt, a decision node in Entscheidung
    const entscheidung = parseFile("E.md", await readFile(join(root, "Team/ops/Vorlagen/Entscheidung.md"), "utf8"));
    const titles = [...entscheidung.nodes.values()].map((node) => node.title);
    expect(titles).toEqual(["Entscheidung", "Kontext", "Optionen", "Entscheidung", "Begründung", "Folgen", "Beleg"]);
    expect([...entscheidung.nodes.values()].find((node) => node.metadata?.kind === "decision")?.metadata?.decision).toBe("proposed");
    // no real learning: the Learning template map is not type learning
    expect(await readFile(join(root, "Team/ops/Vorlagen/Learning.md"), "utf8")).not.toContain('type: "learning"');
  });

  test("the periods of the templates: 365, 180, 90, 365 days for review_by", async () => {
    const { root, service } = await vault();
    await service.teamInit({ team: "ops" });
    const days = [];
    for (const title of TITLES) days.push(frontmatterOf(await readFile(join(root, `Team/ops/Vorlagen/${title}.md`), "utf8")).review_by);
    expect(days).toEqual([365, 180, 90, 365].map((count) => addDays(today(), count)));
  });

  test("--owner sets the owner everywhere", async () => {
    const { root, service } = await vault();
    await service.teamInit({ team: "dev-team", owner: "dev-team-architect" });
    for (const path of ["Team/dev-team/Übersicht.md", ...TITLES.map((title) => `Team/dev-team/Vorlagen/${title}.md`), "Team/dev-team/index.md"]) {
      expect(frontmatterOf(await readFile(join(root, path), "utf8")).owner).toBe("dev-team-architect");
    }
    await expect(service.teamInit({ team: "x", owner: "  " })).rejects.toThrow(/owner/);
  });

  test("a second call changes nothing and reports all six as skipped", async () => {
    const { root, service } = await vault();
    await service.teamInit({ team: "ops" });
    const paths = ["Team/ops/Übersicht.md", ...TITLES.map((title) => `Team/ops/Vorlagen/${title}.md`), "Team/ops/index.md"];
    const before = await Promise.all(paths.map((path) => readFile(join(root, path), "utf8")));
    const log = (await service.changes()).changes.length;
    const again = await service.teamInit({ team: "ops", owner: "anderer" });
    expect(again.angelegt).toEqual([]);
    expect(again.uebersprungen).toEqual(paths);
    expect(await Promise.all(paths.map((path) => readFile(join(root, path), "utf8")))).toEqual(before);
    expect((await service.changes()).changes.length).toBe(log);
  });

  test("a hand-edited Übersicht is never overwritten; the missing templates are made", async () => {
    const { root, service } = await vault();
    await service.teamInit({ team: "ops" });
    const edited = (await readFile(join(root, "Team/ops/Übersicht.md"), "utf8")) + "\nEigener Satz.\n";
    await writeFile(join(root, "Team/ops/Übersicht.md"), edited, "utf8");
    await (await import("node:fs/promises")).rm(join(root, "Team/ops/Vorlagen/Runbook.md"));
    const again = await service.teamInit({ team: "ops" });
    expect(again.angelegt).toEqual(["Team/ops/Vorlagen/Runbook.md"]);
    expect(again.uebersprungen).toHaveLength(5);
    expect(await readFile(join(root, "Team/ops/Übersicht.md"), "utf8")).toBe(edited);
  });

  test("an invalid team name writes nothing", async () => {
    const { root, service } = await vault();
    for (const team of ["Ops/x", "..", "a/b", "Ops", "a b", "", "x".repeat(65)]) await expect(service.teamInit({ team })).rejects.toThrow(/not allowed/);
    expect((await readWorkspace(root)).files).toEqual([]);
  });

  test("rights are those of create_map: propose keeps proposals, read refuses", async () => {
    const proposing = await vault("propose");
    const proposed = await proposing.service.teamInit({ team: "ops" });
    expect(proposed.vorgeschlagen).toHaveLength(6);
    expect(proposed.angelegt).toEqual([]);
    expect((await readWorkspace(proposing.root)).files).toEqual([]);
    expect((await proposing.service.proposals()).map((proposal) => proposal.tool)).toEqual(Array(6).fill("bloommd_team_init"));
    const reading = await vault("read");
    await expect(reading.service.teamInit({ team: "ops" })).rejects.toThrow(/may only read/);
    expect((await readWorkspace(reading.root)).files).toEqual([]);
  });

  test("the result is lint-clean", async () => {
    const { root, service } = await vault();
    await service.teamInit({ team: "ops" });
    const files = (await readWorkspace(root)).files;
    expect(files).toHaveLength(6);
    expect(lintWorkspace(files).findings).toEqual([]);
  });
});

describe("agent team init (CLI)", () => {
  test("creates, skips on the second call, exit 0 both times", async () => {
    const { root } = await vault();
    const first = await agent(["team", "init", root, "ops"]);
    expect(first.code).toBe(0);
    expect(first.json).toMatchObject({ ok: true, team: "ops", owner: "ops" });
    expect(first.json.angelegt).toHaveLength(6);
    const second = await agent(["team", "init", root, "ops", "--owner", "x"]);
    expect(second.code).toBe(0);
    expect(second.json.uebersprungen).toHaveLength(6);
    expect(second.json.angelegt).toEqual([]);
  });

  test("--owner is used; an invalid team name is exit 2 with a message and nothing is created", async () => {
    const { root } = await vault();
    expect((await agent(["team", "init", root, "ops", "--owner", "Olivia"])).json.owner).toBe("Olivia");
    const target = (await vault()).root;
    for (const team of ["Ops/x", "..", "ops/../x"]) {
      const proc = Bun.spawn(["bun", "run", CLI, "agent", "team", "init", target, team], { stdout: "pipe", stderr: "pipe" });
      expect(await proc.exited).toBe(2);
      expect(await new Response(proc.stderr).text()).toContain("nicht erlaubt");
    }
    expect((await readWorkspace(target)).files).toEqual([]);
  });

  test("missing team name and unknown subcommand are usage errors", async () => {
    const { root } = await vault();
    await expect(agent(["team", "init", root])).rejects.toThrow(/Teamname fehlt/);
    await expect(agent(["team", "neu", root, "ops"])).rejects.toThrow(/Unbekannter Befehl/);
  });
});

describe("maps from an area template", () => {
  async function team(extra = "") {
    const { root, service } = await vault();
    await service.teamInit({ team: "ops", owner: "ops-lead" });
    if (extra) {
      const path = join(root, "Team/ops/Übersicht.md");
      await writeFile(path, (await readFile(path, "utf8")).replace(/^(---\n[\s\S]*?)\n---/, `$1\n${extra}\n---`), "utf8");
    }
    return { root, service };
  }
  const made = async (root: string, path: string) => frontmatterOf(await readFile(join(root, path), "utf8"));

  test("runbook in Team/ops: owner of the area, review_by = today + 180, template runbook", async () => {
    const { root, service } = await team();
    const result = await service.createMap({ area: "Team/ops", title: "Datenbank sichern", template: "runbook" });
    expect(await made(root, result.path)).toMatchObject({ owner: "ops-lead", review_by: addDays(today(), 180), template: "runbook", type: "runbook" });
    expect(await made(root, result.path)).not.toHaveProperty("stale_after");
  });

  test("the other templates use their own periods; learning keeps its status and has no stale_after", async () => {
    const { root, service } = await team();
    const days: Record<string, number> = { entscheidung: 365, learning: 90, protokoll: 365 };
    for (const [template, count] of Object.entries(days)) {
      const result = await service.createMap({ area: "Team/ops", title: `Neu ${template}`, template });
      const fields = await made(root, result.path);
      expect(fields).toMatchObject({ owner: "ops-lead", review_by: addDays(today(), count), template });
      expect(fields).not.toHaveProperty("stale_after");
      if (template === "learning") expect(fields).toMatchObject({ type: "learning", status: "neu" });
    }
  });

  test("an override in the Übersicht (review_by_tage) wins: runbook 120 days", async () => {
    const { root, service } = await team("review_by_tage: {runbook: 120}");
    const runbook = await service.createMap({ area: "Team/ops", title: "Schneller", template: "runbook" });
    expect((await made(root, runbook.path)).review_by).toBe(addDays(today(), 120));
    // the others keep their default
    const protokoll = await service.createMap({ area: "Team/ops", title: "Sitzung", template: "protokoll" });
    expect((await made(root, protokoll.path)).review_by).toBe(addDays(today(), 365));
  });

  test("an invalid override is ignored", async () => {
    const { root, service } = await team("review_by_tage: {runbook: 0}");
    const runbook = await service.createMap({ area: "Team/ops", title: "Normal", template: "runbook" });
    expect((await made(root, runbook.path)).review_by).toBe(addDays(today(), 180));
  });

  test("a sub-area of the team area is covered; values the caller sets win", async () => {
    const { root, service } = await team();
    const sub = await service.createMap({ area: "Team/ops/Betrieb", title: "Rotation", template: "runbook" });
    expect(await made(root, sub.path)).toMatchObject({ owner: "ops-lead", template: "runbook" });
    const own = await service.createMap({ area: "Team/ops", title: "Eigener Owner", template: "runbook", frontmatter: { owner: "anna", review_by: "2027-01-31" } });
    expect(await made(root, own.path)).toMatchObject({ owner: "anna", review_by: "2027-01-31", template: "runbook" });
    const alias = await service.createMap({ area: "Team/ops", title: "Mit Alias", template: "learning", frontmatter: { stale_after: "2027-02-01" } });
    const fields = await made(root, alias.path);
    expect(fields).toMatchObject({ stale_after: "2027-02-01", owner: "ops-lead" });
    expect(fields).not.toHaveProperty("review_by");
  });

  test("the result carries the skeleton and passes the lint", async () => {
    const { root, service } = await team();
    await service.createMap({ area: "Team/ops", title: "Datenbank sichern", template: "runbook" });
    const files = (await readWorkspace(root)).files;
    expect(lintWorkspace(files).findings.filter((finding) => finding.severity !== "info")).toEqual([]);
    const created = files.find((file) => file.path === "Team/ops/Datenbank sichern.md")!;
    expect([...parseFile("x.md", created.markdown).nodes.values()].map((node) => node.title)).toEqual(["Datenbank sichern", "Zweck", "Voraussetzungen", "Schritte", "Prüfung", "Rückfall", "Zuständig"]);
  });

  test("without an Übersicht, outside Team/ or with another template nothing is added", async () => {
    const { root, service } = await vault();
    const lonely = await service.createMap({ area: "Team/ohne", title: "Allein", template: "runbook" });
    expect(await made(root, lonely.path)).toMatchObject({ type: "runbook", stale_after: addDays(today(), 180) });
    expect(await made(root, lonely.path)).not.toHaveProperty("template");
    expect(await made(root, lonely.path)).not.toHaveProperty("owner");
    await service.teamInit({ team: "ops" });
    const elsewhere = await service.createMap({ area: "Arbeit", title: "Anderswo", template: "runbook" });
    expect(await made(root, elsewhere.path)).not.toHaveProperty("owner");
    const meeting = await service.createMap({ area: "Team/ops", title: "Besprechung", template: "meeting" });
    expect(await made(root, meeting.path)).not.toHaveProperty("template");
  });

  test("through MCP: bloommd_create_map and bloommd_team_init", async () => {
    const { root, service } = await vault();
    const call = knowledgeServerOptions({ vault: service }, "test").call;
    const init = (await call("bloommd_team_init", { team: "ops", owner: "anna" })) as { angelegt: string[] };
    expect(init.angelegt).toHaveLength(6);
    const again = (await call("bloommd_team_init", { team: "ops" })) as { uebersprungen: string[] };
    expect(again.uebersprungen).toHaveLength(6);
    const created = (await call("bloommd_create_map", { area: "Team/ops", title: "Per MCP", template: "entscheidung" })) as { path: string };
    expect(await made(root, created.path)).toMatchObject({ owner: "anna", template: "entscheidung", review_by: addDays(today(), 365) });
    await expect(call("bloommd_team_init", { team: "Ops/x" })).rejects.toThrow(/not allowed/);
    await expect(call("bloommd_team_init", {})).rejects.toThrow(/"team"/);
    const tool = KNOWLEDGE_TOOLS.find((entry) => entry.name === "bloommd_team_init")!;
    expect(tool.inputSchema).toMatchObject({ required: ["team"], additionalProperties: false });
  });

  test("ingest does not take the team templates; ingest into a team area makes no hub", async () => {
    const { root, service } = await team();
    await expect(service.ingest({ template: "runbook", title: "X", text: "t", sourceRef: "s" })).rejects.toThrow(/team template/);
    await service.ingest({ template: "meeting", title: "Sitzung", text: "Text", sourceRef: "s", area: "Team/ops" });
    const paths = (await readWorkspace(root)).files.map((file) => file.path);
    expect(paths).toContain("Team/ops/Sitzung.md");
    expect(paths).not.toContain("Team/ops/ops.md");
  });
});

describe("team init against the cloud: names", () => {
  /** A BloomMD server in memory that keeps the maps it is sent. */
  function fakeCloud(existing: string[] = []) {
    const files = new Map<string, string>(existing.map((name) => [name, `---\ntitle: "x"\n---\n\n# x\n`]));
    const posts: string[] = [];
    const fetcher = (async (input: URL | string, init?: RequestInit) => {
      const url = new URL(String(input));
      const path = decodeURIComponent(url.pathname);
      const method = init?.method ?? "GET";
      if (path === "/api/mindmaps" && method === "GET") return Response.json({ files: [...files.keys()].map((filename) => ({ filename })) });
      if (path === "/api/mindmaps" && method === "POST") {
        const body = JSON.parse(String(init?.body)) as { filename: string; markdown: string };
        files.set(body.filename, body.markdown);
        posts.push(body.filename);
        return Response.json({ filePath: body.filename, mode: "written", changeId: `c${posts.length}` });
      }
      const name = path.replace(/^\/api\/mindmaps\//, "");
      const markdown = files.get(name);
      if (method === "GET" && markdown !== undefined) {
        const doc = parseFile(name, markdown);
        return Response.json({ filePath: doc.filePath, frontmatter: doc.frontmatter, nodes: Object.fromEntries(doc.nodes), rootId: doc.rootId, preamble: "", storage: { version: 1 } });
      }
      return new Response("missing", { status: 404 });
    }) as typeof fetch;
    return { files, posts, fetcher };
  }
  async function cloud(fake: ReturnType<typeof fakeCloud>) {
    const stateDir = await mkdtemp(join(tmpdir(), "bloommd-team-cloud-"));
    return new KnowledgeService(new CloudKnowledgeStore({ url: "https://app.example", token: "t", workspaceId: "ws1", stateDir, fetch: fake.fetcher }), "OpenClaw");
  }

  test("the map list shows `Team › ops – Übersicht` and the four templates in the area Team/ops/Vorlagen", async () => {
    const fake = fakeCloud();
    const service = await cloud(fake);
    const result = await service.teamInit({ team: "ops" });
    expect(result.angelegt).toEqual(["Team › ops – Übersicht.md", ...TITLES.map((title) => `Team › ops › Vorlagen – ${title}.md`), "Team › ops – index.md"]);
    const listed = (await service.store.list()).map((entry) => [entry.path, entry.area]);
    expect(listed).toContainEqual(["Team › ops – Übersicht.md", "Team/ops"]);
    for (const title of TITLES) expect(listed).toContainEqual([`Team › ops › Vorlagen – ${title}.md`, "Team/ops/Vorlagen"]);
    // links name the maps by their file name; owner is on every map
    expect(fake.files.get("Team › ops – Übersicht.md")).toContain("[[Team › ops › Vorlagen – Runbook]]");
    for (const markdown of fake.files.values()) expect(markdown).toContain('owner: "ops"');
  });

  test("a second call skips all six and sends nothing", async () => {
    const fake = fakeCloud();
    const service = await cloud(fake);
    await service.teamInit({ team: "ops" });
    const sent = fake.posts.length;
    const again = await service.teamInit({ team: "ops" });
    expect(again.uebersprungen).toHaveLength(6);
    expect(again.angelegt).toEqual([]);
    expect(fake.posts.length).toBe(sent);
  });

  test("maps from a template in Team/ops take owner and review_by from the Übersicht in the cloud too", async () => {
    const fake = fakeCloud();
    const service = await cloud(fake);
    await service.teamInit({ team: "ops", owner: "ops-lead" });
    const result = await service.createMap({ area: "Team/ops", title: "Datenbank sichern", template: "runbook" });
    expect(result.path).toBe("Team › ops – Datenbank sichern.md");
    const fields = frontmatterOf(fake.files.get(result.path)!);
    expect(fields).toMatchObject({ owner: "ops-lead", template: "runbook", review_by: addDays(today(), 180) });
  });
});

describe("the example area test-wiki/Team/dev-team", () => {
  async function lint() {
    const proc = Bun.spawn(["bun", "run", CLI, "workspace", "lint", TEST_WIKI, "--format", "json"], { stdout: "pipe", stderr: "pipe" });
    const stdout = await new Response(proc.stdout).text();
    await proc.exited;
    return JSON.parse(stdout) as { findings: Array<{ code: string; severity: string; path: string }> };
  }

  test("workspace lint reports team-map-without-template as error exactly for the map without template", async () => {
    const { findings } = await lint();
    expect(findings.filter((finding) => finding.code === "team-map-without-template").map((finding) => `${finding.severity} ${finding.path}`)).toEqual(["error Team/dev-team/Notiz ohne Vorlage.md"]);
    // nothing else in the area: the Übersicht, the four templates and the map with template are clean
    expect(findings.filter((finding) => finding.path.startsWith("Team/") && finding.code !== "team-map-without-template")).toEqual([]);
  });

  test("maps outside Team/ get no new finding", async () => {
    const { findings } = await lint();
    expect(findings.filter((finding) => finding.code === "team-map-without-template" && !finding.path.startsWith("Team/"))).toEqual([]);
    // the findings outside Team/ are the old ones of the example wiki (broken link, hints for the knowledge maps)
    expect(new Set(findings.filter((finding) => !finding.path.startsWith("Team/")).map((finding) => finding.code))).toEqual(new Set(["broken-link", "knowledge-missing-owner", "knowledge-missing-review-by", "knowledge-invalid-review-by"]));
  });

  test("the example Übersicht is the one `team init` makes (type, owner, templates)", async () => {
    const overview = await readFile(join(TEST_WIKI, "Team/dev-team/Übersicht.md"), "utf8");
    expect(frontmatterOf(overview)).toMatchObject({ type: "team-bereich", owner: "dev-team" });
    for (const title of TITLES) expect(await readFile(join(TEST_WIKI, `Team/dev-team/Vorlagen/${title}.md`), "utf8")).toContain('owner: "dev-team"');
    expect(frontmatterOf(await readFile(join(TEST_WIKI, "Team/dev-team/Release-Branch freigeben.md"), "utf8"))).toMatchObject({ template: "runbook", owner: "dev-team" });
  });
});

describe("#595 and #596: a Team/<team> folder with an Übersicht is a team area by itself", () => {
  test("workspace lint without --team-bereich: owner and review_by are errors there, not for Übersicht and Vorlagen, and only in the team folder", async () => {
    const { root, service } = await vault();
    await service.teamInit({ team: "ops" });
    const frontmatter = (extra: string[]) => ["---", "template: \"runbook\"", "status: \"neu\"", ...extra, "---", "", "# Karte", ""].join("\n");
    await writeFile(join(root, "Team", "ops", "Ohne Pflichtfelder.md"), frontmatter([]));
    await writeFile(join(root, "Team", "ops", "Mit Pflichtfeldern.md"), frontmatter(["owner: \"ops\"", "review_by: \"2999-01-01\""]));
    await writeFile(join(root, "Frei.md"), ["---", "type: learning", "---", "", "# Frei", ""].join("\n"));
    const proc = Bun.spawn(["bun", "run", CLI, "workspace", "lint", root, "--format", "json"], { stdout: "pipe", stderr: "pipe" });
    const stdout = await new Response(proc.stdout).text();
    await proc.exited;
    const { findings } = JSON.parse(stdout) as { findings: Array<{ code: string; severity: string; path: string }> };
    const mine = (code: string) => findings.filter((finding) => finding.code === code).map((finding) => `${finding.severity} ${finding.path}`);
    expect(mine("knowledge-missing-owner")).toEqual(expect.arrayContaining(["error Team/ops/Ohne Pflichtfelder.md"]));
    expect(mine("knowledge-missing-review-by")).toEqual(expect.arrayContaining(["error Team/ops/Ohne Pflichtfelder.md"]));
    for (const finding of findings.filter((entry) => entry.severity === "error")) {
      expect(finding.path).toBe("Team/ops/Ohne Pflichtfelder.md");
    }
    const outside = findings.find((finding) => finding.path === "Frei.md" && finding.code === "knowledge-missing-owner");
    expect(outside?.severity ?? "info").toBe("info");
  });
});
