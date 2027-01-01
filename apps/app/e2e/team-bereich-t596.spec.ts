/**
 * Ticket #596 — Team-Bereiche mit Vorlagen (`Team/<team>`). Alle Fälle tragen @t596.
 *
 * Kriterien (Ticket „Umfang“ und „Fertig wenn“, Stand der Umsetzung PR #645):
 *  K1 `bloommd-wiki agent team init <vault> <team>` legt `Team/<team>/` an: Übersicht (`type: team-bereich`) und die vier
 *     Vorlagen Entscheidung, Runbook, Learning, Protokoll unter `Vorlagen/`; `owner` vorbelegt (Standard Teamname, `--owner`
 *     überschreibt), `review_by` gesetzt.
 *  K2 Standardfrist je Vorlage: Entscheidung 365, Runbook 180, Learning 90, Protokoll 365 Tage (statt fest 90); die Übersicht
 *     nennt sie als Tabelle; je Bereich überschreibbar mit `review_by_tage` im Frontmatter der Übersicht.
 *  K3 Ein zweiter Aufruf ändert nichts (alle sechs „übersprungen“, auch `index.md`); eine von Hand geänderte Übersicht wird nie überschrieben.
 *  K4 Ungültiger Teamname (`Ops`, `a/b`, `..`, Leerzeichen): Exit 2, nichts angelegt.
 *  K5 MCP `bloommd_team_init` liefert dasselbe wie die CLI (gleiche Pfade, gleiche Inhalte bis auf Daten, Änderungs-IDs und `autor`;
 *     `autor` trägt seit #636 den jeweiligen Schreiber: MCP-Agent `T596`, CLI `Owner (CLI)`);
 *     mit dem Recht `propose` entstehen nur Vorschläge, nichts wird geschrieben.
 *  K6 Maps, die danach mit `bloommd_create_map` (Vorlage `runbook` usw., Bereich `Team/<team>`) entstehen, erben `owner`,
 *     `review_by` (heute + Frist der Vorlage, mit Override aus der Übersicht) und `template`.
 *  K7 Lint `team-map-without-template`: Ein Ordner mit Übersicht gilt auch ohne `--team-bereich` als Team-Bereich; eine Map ohne
 *     gültiges `template` ist dort ein Fehler (Exit 1), eine Map aus der Vorlage, die frisch angelegte Struktur und Maps
 *     außerhalb des Team-Bereichs nicht.
 *  K9 Die vier Doku-Seiten (`command-line-tools`, `agent-wissen`, DE und EN) nennen den Befehl (nur Quellstand, siehe Fall).
 *  K8 Beispielbereich `test-wiki/Team/dev-team/` liegt im Repo: Übersicht, vier Vorlagen, eine Map aus Vorlage; das Lint des
 *     `test-wiki` meldet dort genau die „Notiz ohne Vorlage“.
 *
 * Nicht prüfbar am Testsystem: `team init` in der Cloud (Kriterium „in Vault und Cloud“). Es braucht einen Cloud-Server mit
 * Token und Datenbank. Der Beleg steht in `team-init-cloud-t743.spec.ts` (CI-Job `full-e2e`, #743) und, mit Fake-Store,
 * in `packages/wiki-cli/src/team-bereich.test.ts`.
 * Die Tests laufen mit der Testsystem-Config und beliebiger `PLAYWRIGHT_BASE_URL`.
 *
 * Keine Klickoberfläche, kein Server: Die Fälle laufen über die Agenten-CLI, den MCP-Server (`agent mcp --vault`) und
 * `workspace lint` gegen einen Temp-Vault (Muster `zeitfilter-t666.spec.ts`); jeder Fall legt seine Daten selbst an und
 * räumt sie weg. Der Agentenschlüssel kommt wie im Betrieb aus `BLOOMMD_AGENT_KEY`.
 */
import { expect, test } from "@playwright/test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { WIKI_CLI } from "./learnings-w0-paths";

const TITLES = ["Entscheidung", "Runbook", "Learning", "Protokoll"] as const;
const DAYS = [365, 180, 90, 365];
const TEST_WIKI = path.resolve(path.dirname(WIKI_CLI), "../../../test-wiki");

interface Run {
  code: number;
  stdout: string;
  stderr: string;
}

const addDays = (days: number): string => {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
};
const today = () => addDays(0);

function cli(args: string[], key?: string): Run {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.BLOOMMD_AGENT_KEY;
  if (key !== undefined) env.BLOOMMD_AGENT_KEY = key;
  const result = spawnSync("bun", [WIKI_CLI, ...args], { encoding: "utf8", env, timeout: 60_000 });
  if (result.error) throw result.error;
  return { code: result.status ?? -1, stdout: result.stdout, stderr: result.stderr };
}

const ok = (run: Run) => {
  expect(run.code, run.stdout + run.stderr).toBe(0);
  return run;
};

interface InitResult {
  ok: boolean;
  team: string;
  area: string;
  owner: string;
  maps: Array<{ title: string; path: string; status: string }>;
  angelegt?: string[];
  vorgeschlagen?: string[];
  uebersprungen?: string[];
}

const initJson = (run: Run) => JSON.parse(run.stdout) as InitResult;
const statusOf = (result: InitResult, status: string) => result.maps.filter((map) => map.status === status).map((map) => map.path);

/** Ein MCP-Aufruf `tools/call` an `agent mcp --vault <v>`; liefert Fehlerflag und Text. */
function mcp(v: string, key: string, name: string, args: Record<string, unknown>): { isError: boolean; text: string } {
  const env: NodeJS.ProcessEnv = { ...process.env, BLOOMMD_AGENT_KEY: key };
  const lines = [
    { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "t596", version: "1" } } },
    { jsonrpc: "2.0", method: "notifications/initialized" },
    { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name, arguments: { ...args, target: "vault" } } },
  ].map((line) => JSON.stringify(line)).join("\n");
  const run = spawnSync("bun", [WIKI_CLI, "agent", "mcp", "--vault", v, "--name", "T596"], { encoding: "utf8", input: `${lines}\n`, timeout: 30_000, env });
  const answer = run.stdout.split("\n").filter(Boolean).map((l) => JSON.parse(l) as { id?: number; result?: { isError?: boolean; content: { text: string }[] } }).find((m) => m.id === 2);
  expect(answer, run.stdout + run.stderr).toBeDefined();
  return { isError: answer!.result!.isError ?? false, text: answer!.result!.content[0]?.text ?? "" };
}

/** Temp-Vault mit Schreibrecht für Aufrufe ohne Schlüssel (CLI) und für den Agenten `T596` (MCP). */
function vault(access: "write" | "propose" | "read" = "write"): { dir: string; v: string; key: string } {
  const dir = mkdtempSync(path.join(tmpdir(), "bloommd-e2e-t596-"));
  const v = path.join(dir, "vault");
  mkdirSync(v, { recursive: true });
  ok(cli(["agent", "setup", v, "--access", "write"]));
  const setup = ok(cli(["agent", "setup", v, "--agent", "T596", "--access", access]));
  return { dir, v, key: (JSON.parse(setup.stdout) as { schluessel: string }).schluessel };
}

function withVault(body: (made: ReturnType<typeof vault>) => void, access: "write" | "propose" | "read" = "write") {
  const made = vault(access);
  try {
    body(made);
  } finally {
    rmSync(made.dir, { recursive: true, force: true });
  }
}

const areaFile = (v: string, team: string, rel: string) => path.join(v, "Team", team, rel);
const read = (file: string) => readFileSync(file, "utf8");

/** Wert einer Frontmatter-Zeile `schluessel: "wert"` (erstes Vorkommen im Kopf). */
function front(markdown: string, key: string): string | undefined {
  const head = markdown.split(/^---\s*$/m)[1] ?? "";
  const match = head.match(new RegExp(`^${key}:\\s*(.*)$`, "m"));
  return match ? match[1]!.trim().replace(/^"(.*)"$/, "$1") : undefined;
}

interface Finding {
  code: string;
  severity: string;
  path: string;
}

function lint(dir: string, extra: string[] = []): { code: number; findings: Finding[] } {
  const run = cli(["workspace", "lint", dir, "--format", "json", ...extra]);
  const parsed = JSON.parse(run.stdout) as { findings: Finding[] };
  return { code: run.code, findings: parsed.findings };
}
const teamFindings = (findings: Finding[]) => findings.filter((finding) => finding.code === "team-map-without-template");

test.describe("Team-Bereiche mit Vorlagen (Team/<team>)", () => {
  test("@t596 K1 team init legt Übersicht und vier Vorlagen an, owner und review_by vorbelegt", () => {
    withVault(({ v }) => {
      const result = initJson(ok(cli(["agent", "team", "init", v, "ops"])));
      expect(result).toMatchObject({ ok: true, team: "ops", area: "Team/ops", owner: "ops" });
      expect(statusOf(result, "angelegt")).toEqual(["Team/ops/Übersicht.md", ...TITLES.map((title) => `Team/ops/Vorlagen/${title}.md`), "Team/ops/index.md"]);
      expect(statusOf(result, "übersprungen")).toEqual([]);

      const overview = read(areaFile(v, "ops", "Übersicht.md"));
      expect(front(overview, "type")).toBe("team-bereich");
      expect(front(overview, "owner")).toBe("ops");
      expect(front(overview, "area")).toBe("Team/ops");
      expect(front(overview, "review_by")).toBe(addDays(365));
      for (const title of TITLES) expect(overview).toContain(`[[Vorlagen/${title}]]`);

      for (const title of TITLES) {
        const markdown = read(areaFile(v, "ops", `Vorlagen/${title}.md`));
        expect(front(markdown, "template"), title).toBe(title.toLowerCase());
        expect(front(markdown, "owner"), title).toBe("ops");
        expect(front(markdown, "review_by"), title).toMatch(/^\d{4}-\d{2}-\d{2}$/);
        expect(front(markdown, "area"), title).toBe("Team/ops/Vorlagen");
      }
      // Gerüst: die Entscheidungs-Vorlage trägt Kontext, Optionen, Begründung, Folgen und Beleg
      const entscheidung = read(areaFile(v, "ops", "Vorlagen/Entscheidung.md"));
      for (const heading of ["Kontext", "Optionen", "Begründung", "Folgen", "Beleg"]) expect(entscheidung).toContain(`## ${heading}`);

      // --owner überschreibt den Standard, in der Übersicht und in allen Vorlagen
      const second = initJson(ok(cli(["agent", "team", "init", v, "dev-team", "--owner", "dev-team-architect"])));
      expect(second.owner).toBe("dev-team-architect");
      for (const rel of ["Übersicht.md", ...TITLES.map((title) => `Vorlagen/${title}.md`)]) {
        expect(front(read(areaFile(v, "dev-team", rel)), "owner"), rel).toBe("dev-team-architect");
      }
    });
  });

  test("@t596 K2 Standardfrist je Vorlage 365/180/90/365 Tage, je Bereich überschreibbar", () => {
    withVault(({ v, key }) => {
      ok(cli(["agent", "team", "init", v, "ops"]));
      const days = TITLES.map((title) => front(read(areaFile(v, "ops", `Vorlagen/${title}.md`)), "review_by"));
      expect(days).toEqual(DAYS.map(addDays));
      const overview = read(areaFile(v, "ops", "Übersicht.md"));
      TITLES.forEach((title, index) => expect(overview).toContain(`| ${title} | ${DAYS[index]} Tage |`));
      expect(overview).toContain("review_by_tage");

      // Override je Bereich: Runbook 120 Tage in der Übersicht des Bereichs
      writeFileSync(areaFile(v, "ops", "Übersicht.md"), overview.replace(/^review_by: .*$/m, (line) => `${line}\nreview_by_tage: {runbook: 120}`), "utf8");
      const runbook = mcp(v, key, "bloommd_create_map", { area: "Team/ops", title: "Deploy-Ablauf", template: "runbook" });
      expect(runbook.isError, runbook.text).toBe(false);
      const created = read(areaFile(v, "ops", "Deploy-Ablauf.md"));
      expect(front(created, "review_by")).toBe(addDays(120));
      // ohne Override für die anderen Vorlagen weiter die Standardfrist (Learning 90 Tage)
      const learning = mcp(v, key, "bloommd_create_map", { area: "Team/ops", title: "Ein Learning", template: "learning" });
      expect(learning.isError, learning.text).toBe(false);
      expect(front(read(areaFile(v, "ops", "Ein Learning.md")), "review_by")).toBe(addDays(90));
    });
  });

  test("@t596 K3 zweiter Aufruf ändert nichts, eine bearbeitete Übersicht bleibt", () => {
    withVault(({ v }) => {
      ok(cli(["agent", "team", "init", v, "ops"]));
      const files = ["Übersicht.md", ...TITLES.map((title) => `Vorlagen/${title}.md`), "index.md"];
      const before = files.map((rel) => read(areaFile(v, "ops", rel)));
      const again = initJson(ok(cli(["agent", "team", "init", v, "ops", "--owner", "anderer"])));
      expect(statusOf(again, "übersprungen")).toEqual(files.map((rel) => `Team/ops/${rel}`));
      expect(statusOf(again, "angelegt")).toEqual([]);
      expect(files.map((rel) => read(areaFile(v, "ops", rel)))).toEqual(before);

      // von Hand geändert + eine Vorlage fehlt: nur die fehlende entsteht, die Übersicht bleibt
      const edited = `${before[0]}\nEigener Satz.\n`;
      writeFileSync(areaFile(v, "ops", "Übersicht.md"), edited, "utf8");
      rmSync(areaFile(v, "ops", "Vorlagen/Runbook.md"));
      const repaired = initJson(ok(cli(["agent", "team", "init", v, "ops"])));
      expect(statusOf(repaired, "angelegt")).toEqual(["Team/ops/Vorlagen/Runbook.md"]);
      expect(statusOf(repaired, "übersprungen")).toHaveLength(5);
      expect(read(areaFile(v, "ops", "Übersicht.md"))).toBe(edited);
    });
  });

  test("@t596 K4 ungültiger Teamname: Exit 2, nichts angelegt", () => {
    withVault(({ v }) => {
      for (const team of ["Ops", "a/b", "..", "a b", "x".repeat(65)]) {
        const run = cli(["agent", "team", "init", v, team]);
        expect(run.code, `${team}: ${run.stdout}${run.stderr}`).toBe(2);
        expect(run.stderr).toContain("nicht erlaubt");
      }
      expect(existsSync(path.join(v, "Team"))).toBe(false);
    });
  });

  test("@t596 @t760 K5 MCP bloommd_team_init gleich der CLI; mit propose nur Vorschläge, mit read abgelehnt", () => {
    withVault(({ v, key }) => {
      const viaMcp = mcp(v, key, "bloommd_team_init", { team: "ops", owner: "Eigner" });
      expect(viaMcp.isError, viaMcp.text).toBe(false);
      const mcpResult = JSON.parse(viaMcp.text) as { angelegt: string[]; vorgeschlagen: string[]; uebersprungen: string[]; owner: string };
      const expected = ["Team/ops/Übersicht.md", ...TITLES.map((title) => `Team/ops/Vorlagen/${title}.md`), "Team/ops/index.md"];
      expect(mcpResult.angelegt).toEqual(expected);
      expect(mcpResult.vorgeschlagen).toEqual([]);
      expect(mcpResult.owner).toBe("Eigner");
      // Knoten-IDs sind je Aufruf zufällig; `autor` nennt den Schreiber (#636) und ist je Weg verschieden; sonst müssen die Dateien gleich sein
      const norm = (markdown: string) => markdown.replace(/bloommd:id=[0-9a-f]+/g, "bloommd:id=X").replace(/^autor: .*$/m, "autor: <Schreiber>");
      const mcpRaw = expected.map((rel) => read(path.join(v, rel)));
      for (const markdown of mcpRaw) expect(front(markdown, "autor"), "MCP schreibt als Agent T596").toBe("T596");
      const mcpFiles = mcpRaw.map(norm);
      // dieselbe Struktur über die CLI in einem zweiten Vault: gleiche Dateien, gleiche Inhalte
      withVault(({ v: other }) => {
        ok(cli(["agent", "team", "init", other, "ops", "--owner", "Eigner"]));
        const cliRaw = expected.map((rel) => read(path.join(other, rel)));
        for (const markdown of cliRaw) expect(front(markdown, "autor"), "CLI schreibt als Eigentümer").toBe("Owner (CLI)");
        expect(cliRaw.map(norm)).toEqual(mcpFiles);
      });
      // zweiter MCP-Aufruf: nichts Neues
      const again = JSON.parse(mcp(v, key, "bloommd_team_init", { team: "ops" }).text) as { angelegt: string[]; uebersprungen: string[] };
      expect(again.angelegt).toEqual([]);
      expect(again.uebersprungen).toEqual(expected);
    });

    withVault(({ v, key }) => {
      const proposed = mcp(v, key, "bloommd_team_init", { team: "ops" });
      expect(proposed.isError, proposed.text).toBe(false);
      const result = JSON.parse(proposed.text) as { angelegt: string[]; vorgeschlagen: string[] };
      expect(result.angelegt).toEqual([]);
      expect(result.vorgeschlagen).toHaveLength(6);
      expect(existsSync(path.join(v, "Team"))).toBe(false);
    }, "propose");

    withVault(({ v, key }) => {
      const refused = mcp(v, key, "bloommd_team_init", { team: "ops" });
      expect(refused.isError).toBe(true);
      expect(existsSync(path.join(v, "Team"))).toBe(false);
    }, "read");
  });

  test("@t596 K6 Maps aus einer Vorlage erben owner, review_by und template", () => {
    withVault(({ v, key }) => {
      ok(cli(["agent", "team", "init", v, "ops", "--owner", "Eigner"]));
      for (const [index, title] of TITLES.entries()) {
        const id = title.toLowerCase();
        const made = mcp(v, key, "bloommd_create_map", { area: "Team/ops", title: `Aus ${title}`, template: id });
        expect(made.isError, made.text).toBe(false);
        const markdown = read(areaFile(v, "ops", `Aus ${title}.md`));
        expect(front(markdown, "template"), id).toBe(id);
        expect(front(markdown, "owner"), id).toBe("Eigner");
        expect(front(markdown, "review_by"), id).toBe(addDays(DAYS[index]!));
      }
      // der Bereich bleibt lint-sauber: alle Maps tragen ein gültiges template
      const after = lint(v);
      expect(after.code, JSON.stringify(after.findings)).toBe(0);
      expect(after.findings).toEqual([]);
    });
  });

  test("@t596 K7 Lint team-map-without-template: nur Maps im Team-Bereich ohne Vorlage sind Fehler", () => {
    withVault(({ v }) => {
      ok(cli(["agent", "team", "init", v, "ops"]));
      const fresh = lint(v);
      expect(fresh.code, JSON.stringify(fresh.findings)).toBe(0);
      expect(teamFindings(fresh.findings)).toEqual([]);

      writeFileSync(areaFile(v, "ops", "Notiz ohne Vorlage.md"), "# Notiz ohne Vorlage\n\nText.\n", "utf8");
      writeFileSync(areaFile(v, "ops", "Falsche Vorlage.md"), "---\ntemplate: meeting\nowner: ops\n---\n\n# Falsche Vorlage\n", "utf8");
      writeFileSync(path.join(v, "Außerhalb.md"), "# Außerhalb\n\nText.\n", "utf8");
      const bad = lint(v);
      expect(bad.code).toBe(1);
      const found = teamFindings(bad.findings);
      expect(found.map((finding) => finding.path).sort()).toEqual(["Team/ops/Falsche Vorlage.md", "Team/ops/Notiz ohne Vorlage.md"]);
      for (const finding of found) expect(finding.severity).toBe("error");
      // weder Übersicht, Vorlagen noch Maps außerhalb des Team-Bereichs
      for (const finding of bad.findings) expect(finding.path).not.toMatch(/Außerhalb|Übersicht|Vorlagen\//);
    });
  });

  test("@t596 K8 Beispielbereich test-wiki/Team/dev-team", () => {
    const area = path.join(TEST_WIKI, "Team", "dev-team");
    expect(existsSync(path.join(area, "Übersicht.md"))).toBe(true);
    const overview = read(path.join(area, "Übersicht.md"));
    expect(front(overview, "type")).toBe("team-bereich");
    expect(front(overview, "owner")).toBeTruthy();
    for (const title of TITLES) {
      const file = path.join(area, "Vorlagen", `${title}.md`);
      expect(existsSync(file), title).toBe(true);
      expect(front(read(file), "template")).toBe(title.toLowerCase());
    }
    expect(readdirSync(area).filter((name) => name.endsWith(".md") && name !== "Übersicht.md").length).toBeGreaterThanOrEqual(2);
    // Lint des test-wiki: im Beispielbereich genau die Notiz ohne Vorlage
    const result = lint(TEST_WIKI);
    expect(teamFindings(result.findings).map((finding) => finding.path)).toEqual(["Team/dev-team/Notiz ohne Vorlage.md"]);
  });

  test("@t596 K9 die vier Doku-Seiten nennen team init und den Team-Bereich (Quellstand)", () => {
    // Das Testsystem liefert die Marketing-Doku nicht aus (/docs leitet auf die Produktion um); belegt wird der Quellstand.
    const docs = path.resolve(path.dirname(WIKI_CLI), "../../../apps/marketing/content/docs");
    for (const name of ["command-line-tools.md", "command-line-tools-en.md"]) {
      const text = read(path.join(docs, name));
      expect(text, name).toContain("agent team init");
      expect(text, name).toContain("bloommd_team_init");
      expect(text, name).toContain("team-map-without-template");
      expect(text, name).toContain("review_by_tage");
    }
    for (const name of ["agent-wissen.md", "agent-wissen-en.md"]) expect(read(path.join(docs, name)), name).toContain("bloommd_team_init");
  });
});
