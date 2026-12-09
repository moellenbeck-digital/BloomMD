/**
 * Ticket #601 (W9-7) — Abnahme Teil 1, Repo-Teil: Teams umziehen. Alle Fälle tragen @t601.
 *
 * Umfang nach Entscheidung Max (08.12.2026, Alternative A): Teilmenge der E2E-Fälle aus #347 als Vault-E2E mit Temp-Vault,
 * dazu der Leitfaden „Team umziehen“ (DE/EN) und der Changelog. Nicht Teil dieses Tickets und hier nicht geprüft: Rollout der
 * Bereiche im echten Learnings-Vault, Rechte dort, ein echter Ticketlauf mit Gate und das Video mit dem Negativfall (eigenes Ticket).
 *
 * Fälle (Nummern 5.x = Abnahmefälle in `docs/RECHTE-UND-DELEGATION.md`, Abschnitt 5, Quelle #347):
 *  K1 `team init` für `dev-team`, `ops` und `chief-of-staff` in einem Vault: je Team Übersicht und vier Vorlagen; ein zweiter Lauf
 *     ändert nichts.
 *  K2 Umzug eines alten Learnings: `agent stale --ohne-owner` nennt es, `agent set` setzt `owner` und `review_by` (im Bereich
 *     `Learnings`), nach dem Verschieben nach `Team/<team>/` meldet der Lint `team-map-without-template` bis `template: learning`
 *     steht; danach ist der Lint sauber (Exit 0).
 *  K3 Rechte je Agent (5.3, 5.4, 5.10, 5.19): Agent `ops` hat in `Team/ops` `write` und in `Team/chief-of-staff` `kein` (Agent `cos`
 *     umgekehrt). Positivfall mit Änderungs-ID; Negativfälle: Direktabruf wie „nicht vorhanden“, nichts in Suche und Übersicht,
 *     Schreiben und Anlegen abgelehnt, Gate start „kein Zugriff“ (Exit 1).
 *  K4 Gate und Freigabe (#599, #600, #636): `gate finish` stellt das neue Learning auf `zur-freigabe`; der Autor gibt es nicht selbst
 *     frei (`selbstfreigabe`); ein Prüfer aus `reviewers` im `index.md` des Bereichs gibt frei; erst danach liefert `gate start`
 *     es, und nur im eigenen Bereich.
 *  K5 Widerruf und Audit (5.14, 5.21): Rechte werden mit `agent setup` auf `kein` gesetzt; schon der nächste Aufruf desselben Agenten
 *     (derselbe Schlüssel) wird abgelehnt. Das Zugriffsprotokoll nennt erlaubte und abgelehnte Zugriffe mit Agent, Bereich und
 *     Aktion, aber ohne Karteninhalt.
 *  K6 Doku: Der Leitfaden „Team umziehen“ liegt in Deutsch und Englisch vor und nennt die Befehle dieser Fälle (Quellstand).
 *
 * Nicht geprüft (nur Vault, kein Server): Cloud-Rechte, Rollout, Video, Rechteentzug bei offener Verbindung.
 *
 * Keine Klickoberfläche, kein Server: Die Fälle laufen über die Agenten-CLI und den MCP-Server (`agent mcp --vault`) gegen einen
 * Temp-Vault (Muster `team-bereich-t596.spec.ts`, `vault-rechte-je-agent-t597.spec.ts`); jeder Fall legt seine Daten selbst an und
 * räumt sie weg. Die Schlüssel der Agenten kommen wie im Betrieb aus `BLOOMMD_AGENT_KEY`. Lauf: `--grep @t601`, Testsystem-Config
 * mit beliebiger `PLAYWRIGHT_BASE_URL`.
 */
import { expect, test } from "@playwright/test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { WIKI_CLI } from "./learnings-w0-paths";

const REPO_ROOT = path.resolve(path.dirname(WIKI_CLI), "../../..");
const TEAMS = ["dev-team", "ops", "chief-of-staff"] as const;
const TITLES = ["Entscheidung", "Runbook", "Learning", "Protokoll"] as const;
const SECRET = "Quarkstrudel";
const COS_MAP = "Team/chief-of-staff/Strategie.md";

interface Run {
  code: number;
  stdout: string;
  stderr: string;
}

function cli(args: string[], key?: string): Run {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.BLOOMMD_AGENT_KEY;
  delete env.BLOOMMD_TOKEN;
  if (key !== undefined) env.BLOOMMD_AGENT_KEY = key;
  const result = spawnSync("bun", [WIKI_CLI, ...args], { encoding: "utf8", env, timeout: 60_000 });
  if (result.error) throw result.error;
  return { code: result.status ?? -1, stdout: result.stdout, stderr: result.stderr };
}

const ok = (run: Run): Run => {
  expect(run.code, run.stdout + run.stderr).toBe(0);
  return run;
};

/** Ein MCP-Aufruf `tools/call` an `agent mcp --vault <v>` mit dem Schlüssel des Agenten. */
function mcp(v: string, key: string, name: string, args: Record<string, unknown>): { isError: boolean; text: string } {
  const env: NodeJS.ProcessEnv = { ...process.env, BLOOMMD_AGENT_KEY: key };
  delete env.BLOOMMD_TOKEN;
  const lines = [
    { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "t601", version: "1" } } },
    { jsonrpc: "2.0", method: "notifications/initialized" },
    { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name, arguments: { ...args, target: "vault" } } },
  ].map((line) => JSON.stringify(line)).join("\n");
  // `--name` ist nur ein Etikett; die Rechte kommen vom Schlüssel.
  const run = spawnSync("bun", [WIKI_CLI, "agent", "mcp", "--vault", v, "--name", "egal"], { encoding: "utf8", input: `${lines}\n`, timeout: 30_000, env });
  const answer = run.stdout.split("\n").filter(Boolean).map((l) => JSON.parse(l) as { id?: number; result?: { isError?: boolean; content: { text: string }[] } }).find((m) => m.id === 2);
  expect(answer, run.stdout + run.stderr).toBeDefined();
  return { isError: answer!.result!.isError ?? false, text: answer!.result!.content[0]?.text ?? "" };
}

const addDays = (days: number): string => {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
};

const read = (v: string, rel: string) => readFileSync(path.join(v, rel), "utf8");

/** Wert einer Frontmatter-Zeile `schluessel: "wert"` (erstes Vorkommen im Kopf). */
function front(markdown: string, key: string): string | undefined {
  const head = markdown.split(/^---\s*$/m)[1] ?? "";
  const match = head.match(new RegExp(`^${key}:\\s*(.*)$`, "m"));
  return match ? match[1]!.trim().replace(/^"(.*)"$/, "$1") : undefined;
}

function write(v: string, rel: string, content: string): void {
  mkdirSync(path.dirname(path.join(v, rel)), { recursive: true });
  writeFileSync(path.join(v, rel), content, "utf8");
}

interface Finding {
  code: string;
  severity: string;
  path: string;
}

function lint(v: string): { code: number; findings: Finding[] } {
  const run = cli(["workspace", "lint", v, "--format", "json"]);
  return { code: run.code, findings: (JSON.parse(run.stdout) as { findings: Finding[] }).findings };
}
const errors = (findings: Finding[]) => findings.filter((finding) => finding.severity === "error").map((finding) => `${finding.code} ${finding.path}`);

/** Legt einen Agenten an (Grundrecht `kein`, nur die genannten Bereiche) und gibt seinen Schlüssel zurück. */
function agent(v: string, name: string, areas: Record<string, string>): string {
  const args = ["agent", "setup", v, "--agent", name, "--access", "kein"];
  for (const [area, right] of Object.entries(areas)) args.push("--area", `${area}=${right}`);
  return (JSON.parse(ok(cli(args)).stdout) as { schluessel: string }).schluessel;
}

/** Temp-Vault: drei Team-Bereiche, geheime Map im Bereich von `chief-of-staff`, Prüferliste für `ops`, drei Agenten. */
function umzug() {
  const dir = mkdtempSync(path.join(tmpdir(), "bloommd-e2e-t601-"));
  const v = path.join(dir, "vault");
  mkdirSync(v, { recursive: true });
  ok(cli(["agent", "setup", v, "--access", "write"]));
  // Die Prüferliste von `ops` kommt aus `team init --reviewer` (#779), nicht mehr von Hand.
  for (const team of TEAMS) ok(cli(["agent", "team", "init", v, team, ...(team === "ops" ? ["--reviewer", "ops-reviewer"] : [])]));
  write(v, COS_MAP, `---\ntitle: Strategie\nowner: chief-of-staff\n---\n\n# Strategie\n\n## Plan\n\nText ${SECRET}\n`);
  const ops = agent(v, "ops", { "Team/ops": "write" });
  const reviewer = agent(v, "ops-reviewer", { "Team/ops": "write" });
  const cos = agent(v, "cos", { "Team/chief-of-staff": "write" });
  return { dir, v, ops, reviewer, cos };
}

function withUmzug(body: (made: ReturnType<typeof umzug>) => void) {
  const made = umzug();
  try {
    body(made);
  } finally {
    rmSync(made.dir, { recursive: true, force: true });
  }
}

test.describe("Team umziehen: Bereiche, Rechte, Gate, Freigabe", () => {
  test("@t601 K1 team init legt drei Team-Bereiche an, ein zweiter Lauf ändert nichts", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "bloommd-e2e-t601-"));
    try {
      const v = path.join(dir, "vault");
      mkdirSync(v, { recursive: true });
      ok(cli(["agent", "setup", v, "--access", "write"]));
      for (const team of TEAMS) {
        const result = JSON.parse(ok(cli(["agent", "team", "init", v, team])).stdout) as { area: string; maps: Array<{ path: string; status: string }> };
        expect(result.area).toBe(`Team/${team}`);
        expect(result.maps.map((map) => map.status)).toEqual(["angelegt", "angelegt", "angelegt", "angelegt", "angelegt", "angelegt"]);
        expect(read(v, `Team/${team}/index.md`)).toMatch(/^reviewers: \[\]$/m);
        const overview = read(v, `Team/${team}/Übersicht.md`);
        expect(front(overview, "type")).toBe("team-bereich");
        expect(front(overview, "owner")).toBe(team);
        for (const title of TITLES) expect(front(read(v, `Team/${team}/Vorlagen/${title}.md`), "template"), `${team} ${title}`).toBe(title.toLowerCase());
      }
      const before = TEAMS.map((team) => read(v, `Team/${team}/Übersicht.md`));
      for (const team of TEAMS) {
        const again = JSON.parse(ok(cli(["agent", "team", "init", v, team])).stdout) as { maps: Array<{ status: string }> };
        expect(again.maps.map((map) => map.status)).toEqual(["übersprungen", "übersprungen", "übersprungen", "übersprungen", "übersprungen", "übersprungen"]);
      }
      expect(TEAMS.map((team) => read(v, `Team/${team}/Übersicht.md`))).toEqual(before);
      expect(errors(lint(v).findings)).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("@t601 K2 altes Learning ziehen: owner und review_by setzen, verschieben, template ergänzen, Lint sauber", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "bloommd-e2e-t601-"));
    try {
      const v = path.join(dir, "vault");
      mkdirSync(v, { recursive: true });
      ok(cli(["agent", "setup", v, "--access", "write"]));
      ok(cli(["agent", "team", "init", v, "ops"]));
      const old = "Learnings/ops/Alt Learning.md";
      write(v, old, "---\ntitle: Alt Learning\ntype: learning\nstatus: bestätigt\n---\n\n# Alt Learning\n\n## Regel\n\nImmer erst sichern.\n");

      // 1. Finden: `agent stale --ohne-owner` nennt das Learning.
      expect(ok(cli(["agent", "stale", v, "--ohne-owner"])).stdout).toContain("Learnings/ops/Alt Learning.md");

      // 2. Nachziehen im Bereich `Learnings`: owner und review_by.
      const review = addDays(180);
      const set = JSON.parse(ok(cli(["agent", "set", old, "--owner", "ops", "--review-by", review, "--name", "Mensch", "--vault", v])).stdout) as { ok: boolean; owner: string; review_by: string };
      expect(set).toMatchObject({ ok: true, owner: "ops", review_by: review });
      expect(front(read(v, old), "owner")).toBe("ops");
      expect(front(read(v, old), "review_by")).toBe(review);

      // 3. Verschieben nach Team/ops: der Lint verlangt noch `template`.
      renameSync(path.join(v, old), path.join(v, "Team/ops/Alt Learning.md"));
      const moved = lint(v);
      expect(errors(moved.findings)).toEqual(["team-map-without-template Team/ops/Alt Learning.md"]);
      expect(moved.code).toBe(1);

      // 4. `template: learning` ergänzen: der Lint ist sauber.
      const target = "Team/ops/Alt Learning.md";
      write(v, target, read(v, target).replace("type: learning\n", "type: learning\ntemplate: learning\n"));
      const clean = lint(v);
      expect(errors(clean.findings)).toEqual([]);
      expect(clean.code).toBe(0);
      expect(existsSync(path.join(v, old))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("@t601 K3 Rechte je Agent: ops schreibt in Team/ops, sieht Team/chief-of-staff nicht", () => {
    withUmzug(({ v, ops, cos }) => {
      // Positivfall (5.19): Anlegen im eigenen Bereich mit Änderungs-ID; Rechte des Bereichs vererben owner und review_by.
      const created = mcp(v, ops, "bloommd_create_map", { area: "Team/ops", title: "Backup zuerst", template: "learning", source: "Ticket 601", nodes: [{ title: "Regel", content: "Vor jedem Eingriff sichern." }] });
      expect(created.isError, created.text).toBe(false);
      expect(JSON.parse(created.text).changeId ?? JSON.parse(created.text).aenderung ?? JSON.parse(created.text).change).toBeTruthy();
      const own = read(v, "Team/ops/Backup zuerst.md");
      expect(front(own, "owner")).toBe("ops");
      expect(front(own, "template")).toBe("learning");
      expect(front(own, "review_by")).toBe(addDays(90));

      // Direktabruf (5.3): dieselbe Antwort wie für eine Map, die es nicht gibt; kein Inhalt.
      const direct = mcp(v, ops, "bloommd_get_map", { path: COS_MAP });
      expect(direct.isError).toBe(true);
      expect(direct.text).not.toContain(SECRET);
      const missing = mcp(v, ops, "bloommd_get_map", { path: "Team/chief-of-staff/Gibt es nicht.md" });
      expect(missing.text.replace("Gibt es nicht", "Strategie")).toBe(direct.text);

      // Suche und Übersicht (5.4): weder Treffer noch Titel noch Bereichsname.
      expect(JSON.parse(mcp(v, ops, "bloommd_search", { query: SECRET }).text).hits).toEqual([]);
      const overview = mcp(v, ops, "bloommd_overview", {}).text;
      expect(overview).not.toContain("chief-of-staff");
      expect(overview).not.toContain("Strategie");
      expect(overview).toContain("ops");
      const files = ok(cli(["agent", "search", SECRET, "--vault", v], ops));
      expect(JSON.parse(files.stdout).anzahl).toBe(0);
      expect(files.stdout).not.toContain("Strategie");

      // Schreiben und Anlegen im fremden Bereich (5.10): abgelehnt, Datei unverändert, nichts Neues.
      const before = read(v, COS_MAP);
      expect(mcp(v, ops, "bloommd_update_map", { path: COS_MAP, nodes: [{ parent: "root", title: "Eingriff" }] }).isError).toBe(true);
      expect(mcp(v, ops, "bloommd_create_map", { area: "Team/chief-of-staff", title: "Fremd", template: "learning" }).isError).toBe(true);
      expect(read(v, COS_MAP)).toBe(before);
      expect(existsSync(path.join(v, "Team/chief-of-staff/Fremd.md"))).toBe(false);

      // Gate start im fremden Bereich: „kein Zugriff“, Exit 1, kein Wissen.
      const gate = cli(["agent", "gate", "start", v, "--task", "T601", "--area", "Team/chief-of-staff", "--limit", "50"], ops);
      expect(gate.code).toBe(1);
      expect(gate.stdout + gate.stderr).toContain("kein Zugriff");
      expect(gate.stdout + gate.stderr).not.toContain(SECRET);

      // Umgekehrt (cos): eigener Bereich lesbar, Team/ops nicht.
      const own2 = mcp(v, cos, "bloommd_get_map", { path: COS_MAP });
      expect(own2.isError, own2.text).toBe(false);
      expect(own2.text).toContain(SECRET);
      expect(mcp(v, cos, "bloommd_get_map", { path: "Team/ops/Backup zuerst.md" }).isError).toBe(true);
      expect(mcp(v, cos, "bloommd_overview", {}).text).not.toContain("Backup zuerst");
    });
  });

  test("@t601 K4 Gate und Freigabe: zur-freigabe, keine Selbstfreigabe, Prüfer gibt frei, danach liefert gate start es", () => {
    withUmzug(({ v, ops, reviewer, cos }) => {
      const file = "Team/ops/Backup zuerst.md";
      const start = (key: string, area: string) => cli(["agent", "gate", "start", v, "--task", "T601", "--area", area, "--limit", "50"], key);
      const paths = (run: Run) => (JSON.parse(run.stdout) as { maps: Array<{ path: string }> }).maps.map((map) => map.path);

      // Vor der Arbeit: nichts Freigegebenes im Bereich (Vorlagen und Übersicht sind keine Wissens-Maps mit Freigabe).
      expect(paths(ok(start(ops, "Team/ops")))).not.toContain(file);

      // Arbeit: Learning anlegen, Gate finish stellt es auf zur-freigabe.
      const created = mcp(v, ops, "bloommd_create_map", { area: "Team/ops", title: "Backup zuerst", template: "learning", source: "Ticket 601", nodes: [{ title: "Regel", content: "Vor jedem Eingriff sichern." }] });
      expect(created.isError, created.text).toBe(false);
      const finish = JSON.parse(ok(cli(["agent", "gate", "finish", v, "--task", "T601"], ops)).stdout) as { ok: boolean; zur_freigabe: string[] };
      expect(finish.ok).toBe(true);
      expect(finish.zur_freigabe).toContain(file);
      expect(front(read(v, file), "freigabe")).toBe("zur-freigabe");
      expect(paths(ok(start(ops, "Team/ops")))).not.toContain(file);

      // Der Autor gibt nicht selbst frei.
      const own = cli(["agent", "freigabe", "freigeben", v, file], ops);
      expect(JSON.parse(own.stdout)).toMatchObject({ ok: false, code: "selbstfreigabe" });
      expect(front(read(v, file), "freigabe")).toBe("zur-freigabe");

      // Der Prüfer aus `reviewers` gibt frei.
      const granted = JSON.parse(ok(cli(["agent", "freigabe", "freigeben", v, file], reviewer)).stdout) as { ok: boolean };
      expect(granted.ok).toBe(true);
      const head = read(v, file);
      expect(front(head, "freigabe")).toBe("freigegeben");
      expect(front(head, "freigegeben_von")).toBeTruthy();
      expect(front(head, "freigegeben_am")).toMatch(/^\d{4}-\d{2}-\d{2}/);

      // Jetzt liefert gate start das Learning, aber nur im eigenen Bereich.
      expect(paths(ok(start(ops, "Team/ops")))).toContain(file);
      expect(paths(ok(start(cos, "Team/chief-of-staff")))).not.toContain(file);
      const foreign = start(cos, "Team/ops");
      expect(foreign.code).toBe(1);
      expect(foreign.stdout + foreign.stderr).not.toContain("Backup zuerst");
    });
  });

  test("@t601 K5 Widerruf wirkt auf den nächsten Aufruf, das Zugriffsprotokoll nennt Agent, Bereich und Aktion ohne Inhalt", () => {
    withUmzug(({ v, ops }) => {
      const file = "Team/ops/Übersicht.md";
      const allowed = mcp(v, ops, "bloommd_get_map", { path: file });
      expect(allowed.isError, allowed.text).toBe(false);

      // Widerruf: Rechte auf `kein`, derselbe Schlüssel.
      const revoked = JSON.parse(ok(cli(["agent", "setup", v, "--agent", "ops", "--access", "kein", "--area", "Team/ops=kein"])).stdout) as { schluessel?: string; rights: { areas: Record<string, string> } };
      expect(revoked.rights.areas["Team/ops"]).toBe("kein");
      const denied = mcp(v, ops, "bloommd_get_map", { path: file });
      expect(denied.isError).toBe(true);
      expect(denied.text).not.toContain("Team ops");
      expect(mcp(v, ops, "bloommd_update_map", { path: file, nodes: [{ parent: "root", title: "Eingriff" }] }).isError).toBe(true);

      // Audit (5.21): erlaubt und abgelehnt, mit Agent, Bereich und Aktion; nie mit Karteninhalt, Titel oder Dateiname.
      const log = ok(cli(["agent", "log", v, "--agent", "ops"])).stdout;
      const entries = (JSON.parse(log) as { access: Array<{ agent: string; area: string; action: string; decision: string }> }).access;
      expect(entries.filter((entry) => entry.decision === "allowed").length).toBeGreaterThan(0);
      expect(entries.filter((entry) => entry.decision === "denied").length).toBeGreaterThanOrEqual(2);
      for (const entry of entries) expect(entry).toMatchObject({ agent: "ops", area: "Team/ops", action: expect.any(String) });
      for (const hidden of [SECRET, "Übersicht", "Eingriff", "Team ops"]) expect(log, hidden).not.toContain(hidden);
    });
  });

  test("@t601 K6 Leitfaden „Team umziehen“ liegt in Deutsch und Englisch vor und nennt die Befehle", () => {
    const pages = [
      { file: "apps/marketing/content/docs/team-umziehen.md", title: /^title: Team umziehen$/m },
      { file: "apps/marketing/content/docs/team-umziehen-en.md", title: /^title: Moving a team$/m },
    ];
    for (const page of pages) {
      const markdown = readFileSync(path.join(REPO_ROOT, page.file), "utf8");
      expect(markdown, page.file).toMatch(page.title);
      for (const needle of ["agent team init", "agent stale", "agent set", "agent setup", "agent gate start", "agent gate finish", "agent freigabe", "agent log", "reviewers", "--reviewer", "template: learning"]) {
        expect(markdown, `${page.file}: ${needle}`).toContain(needle);
      }
    }
  });
});
