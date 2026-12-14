/**
 * Ticket #770 — Folge von #667: jeder Suchtreffer hat ein Zitat, wo es eins geben kann. Alle Fälle tragen @t770.
 *
 * Kriterien des Tickets:
 *  K1 Ein Agent ruft `bloommd_search` (MCP, gilt als API) mit einem Begriff auf, der nur im Frontmatter steht: Der Frontmatter-
 *     Treffer hat `citation` mit Quelle, leerem Abschnitt, Version wie `bloommd_get_map` und einem Auszug, der wörtlich im
 *     Frontmatter steht.
 *  K2 `bloommd-wiki workspace search` (CLI): jeder Treffer hat ein Zitat, auch in einer Datei ohne Überschrift. Kein `citation: null`.
 *  K3 Agent mit `kein` für Bereich B, auch mit `includeStale`: kein Treffer und kein Zitat aus B (Pfad, Titel, Auszug), auch kein
 *     Frontmatter-Zitat. Gegenprobe: ein Agent ohne Einschränkung bekommt die Zitate aus B.
 *  K4 Eine leere Anfrage mit Filter liefert Karten-Treffer ohne Zitat (kein Suchbegriff, keine Textstelle; docs/SUCHE-UND-RAG-PILOT.md §1.4).
 *
 * Keine Klickoberfläche, kein Server: Die Fälle laufen über den MCP-Server und `bloommd-wiki workspace search` gegen einen
 * Temp-Vault, wie bei @t667 (`zitat-lesegrenze-t667.spec.ts`); der Schlüssel kommt wie im Betrieb aus `BLOOMMD_AGENT_KEY`.
 * Jeder Fall legt seine Daten selbst an und räumt sie weg.
 *
 * Nicht geprüft: Cloud, Obsidian-Plugin, semantische Suche.
 */
import { expect, test } from "@playwright/test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { WIKI_CLI } from "./learnings-w0-paths";

const FRONT = "Rosenkohl";
const SECRET = "Quarkstrudel";
const COMMON = "Gemeinwort";
const EXPIRED = "status: veraltet\nstale_after: 2020-01-01\n";
const front = (lines: string) => `---\n${lines}---\n`;
const map = (title: string, text: string, head = "") => `${head}# ${title} <!-- bloommd:id=root01 -->\n\n## ${text} <!-- bloommd:id=n01 -->\n\nVorspann.\nHier steht ${COMMON} mitten im Satz von ${text}, damit ein Auszug entsteht.\n`;
const LEAKS = ["Aaa-Privat", "Geheim", "Abgelaufen", "Gehaltsliste", SECRET];

interface Run {
  code: number;
  stdout: string;
  stderr: string;
}

interface Citation {
  source: string;
  section: { heading: string; nodeId: string };
  version: string;
  excerpt: string;
  line?: number;
}

interface Hit {
  path: string;
  nodeId: string;
  kind: string;
  title: string;
  field?: string;
  citation?: Citation | null;
}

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

/** MCP-Aufrufe an `agent mcp --vault <v>` in einer Sitzung, mit dem Schlüssel eines Agenten. Liefert die Antworten als JSON. */
function mcp(v: string, key: string, calls: Array<{ name: string; args: Record<string, unknown> }>): unknown[] {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.BLOOMMD_AGENT_KEY;
  env.BLOOMMD_AGENT_KEY = key;
  const lines = [
    { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "t770", version: "1" } } },
    { jsonrpc: "2.0", method: "notifications/initialized" },
    ...calls.map((call, index) => ({ jsonrpc: "2.0", id: index + 2, method: "tools/call", params: { name: call.name, arguments: { ...call.args, target: "vault" } } })),
  ].map((line) => JSON.stringify(line)).join("\n");
  const run = spawnSync("bun", [WIKI_CLI, "agent", "mcp", "--vault", v, "--name", "T770"], { encoding: "utf8", input: `${lines}\n`, timeout: 30_000, env });
  const messages = run.stdout.split("\n").filter(Boolean).map((l) => JSON.parse(l) as { id?: number; result?: { isError?: boolean; content: { text: string }[] } });
  return calls.map((call, index) => {
    const answer = messages.find((m) => m.id === index + 2);
    expect(answer, run.stdout + run.stderr).toBeDefined();
    expect(answer!.result!.isError ?? false, answer!.result!.content[0]?.text).toBe(false);
    return JSON.parse(answer!.result!.content[0]!.text) as unknown;
  });
}

const mcpSearch = (v: string, key: string, args: Record<string, unknown>) => mcp(v, key, [{ name: "bloommd_search", args }])[0] as { query: string; hits: Hit[] };

/**
 * Temp-Vault: Bereich A `Offen` (lesbar), Bereich B `Aaa-Privat` (sortiert vor A), mit B oder ohne. Der Agent `T770` hat `kein` für B.
 * Der Begriff `Rosenkohl` steht nur im Frontmatter (A und B), `Gemeinwort` im Text; `OhneKopf.md` hat keine Überschrift.
 */
function vault(withB: boolean): { dir: string; v: string; key: string } {
  const dir = mkdtempSync(path.join(tmpdir(), "bloommd-e2e-t770-"));
  const v = path.join(dir, "vault");
  mkdirSync(path.join(v, "Offen"), { recursive: true });
  writeFileSync(path.join(v, "Offen/Front.md"), map("Front", "Abschnitt front", front(`scope: Team ${FRONT}\n`)));
  writeFileSync(path.join(v, "Offen/AltFront.md"), map("AltFront", "Altlast offen", front(`tags:\n  - Bereich/${FRONT}\n${EXPIRED}`)));
  writeFileSync(path.join(v, "Offen/Eins.md"), map("Eins", "Abschnitt eins"));
  writeFileSync(path.join(v, "Offen/OhneKopf.md"), `Erste Zeile.\nHier steht ${COMMON} ganz ohne Überschrift.\n`);
  writeFileSync(path.join(v, "Offen/Gemeinwort-Datei.md"), "Nichts vom Suchwort im Text.\n");
  if (withB) {
    mkdirSync(path.join(v, "Aaa-Privat"), { recursive: true });
    writeFileSync(path.join(v, "Aaa-Privat/Geheim.md"), map("Geheim", `Gehaltsliste ${SECRET}`, front(`scope: Team ${FRONT} ${SECRET}\n`)));
    writeFileSync(path.join(v, "Aaa-Privat/Abgelaufen.md"), map("Abgelaufen", `Altlast ${SECRET}`, front(`source: ${FRONT}-Quelle ${SECRET}\n${EXPIRED}`)));
    writeFileSync(path.join(v, "Aaa-Privat/OhneKopf.md"), `Geheim: ${COMMON} und ${SECRET} ohne Überschrift.\n`);
  }
  const setup = ok(cli(["agent", "setup", v, "--agent", "T770", "--access", "read", "--area", "Aaa-Privat=kein"]));
  return { dir, v, key: (JSON.parse(setup.stdout) as { schluessel: string }).schluessel };
}

/** Ein Agent mit Leserecht für alles, auch B: der „Aufruf ohne Einschränkung“ über MCP. */
function fullKey(v: string): string {
  const setup = ok(cli(["agent", "setup", v, "--agent", "T770-voll", "--access", "read"]));
  return (JSON.parse(setup.stdout) as { schluessel: string }).schluessel;
}

function withVaults(body: (withB: ReturnType<typeof vault>, withoutB: ReturnType<typeof vault>) => void) {
  const a = vault(true);
  const b = vault(false);
  try {
    body(a, b);
  } finally {
    rmSync(a.dir, { recursive: true, force: true });
    rmSync(b.dir, { recursive: true, force: true });
  }
}

/** Die Zeilen des Frontmatters einer Datei (ohne führenden Einzug, so wie der Auszug sie wörtlich zeigt). */
function frontmatterLines(file: string): string[] {
  const lines = readFileSync(file, "utf8").split("\n");
  return lines.slice(1, lines.indexOf("---", 1)).map((line) => line.trim());
}

test.describe("Zitat für jeden Treffer", () => {
  test("@t770 K1 bloommd_search (MCP = API): ein Begriff nur im Frontmatter — der Treffer hat Quelle, leeren Abschnitt, Version wie bloommd_get_map und einen wörtlichen Auszug", () => {
    withVaults((withB) => {
      const { hits } = mcpSearch(withB.v, withB.key, { query: FRONT });
      expect(hits.map((hit) => `${hit.kind}:${hit.path}`)).toEqual(["frontmatter:Offen/Front.md"]);
      const hit = hits[0]!;
      const citation = hit.citation!;
      expect(citation, JSON.stringify(hit)).toBeTruthy();
      expect(citation.source).toBe(hit.path);
      expect(citation.section).toEqual({ heading: "", nodeId: "" });
      const [got] = mcp(withB.v, withB.key, [{ name: "bloommd_get_map", args: { path: hit.path } }]) as [{ version: string }];
      expect(citation.version).toBe(got.version);
      expect(citation.excerpt).toContain(FRONT);
      expect(frontmatterLines(path.join(withB.v, hit.path))).toContain(citation.excerpt);
      // Die Z2-Kennzeichnung wie bei den anderen Zitaten: eine abgelaufene Karte trägt Status und Prüfdatum im Zitat.
      const stale = mcpSearch(withB.v, withB.key, { query: FRONT, includeStale: true }).hits.find((entry) => entry.path === "Offen/AltFront.md")!;
      expect(stale.kind).toBe("frontmatter");
      expect(stale.citation).toMatchObject({ section: { heading: "", nodeId: "" }, stale: { status: "veraltet", expired: true } });
      expect(frontmatterLines(path.join(withB.v, stale.path))).toContain(stale.citation!.excerpt);
    });
  });

  test("@t770 K2 workspace search (CLI): jeder Treffer hat ein Zitat, auch in einer Datei ohne Überschrift; keiner hat citation null", () => {
    withVaults((withB) => {
      const full = fullKey(withB.v);
      for (const text of [COMMON, "Gemeinwort-Datei", "OhneKopf"]) {
        const json = JSON.parse(ok(cli(["workspace", "search", text, withB.v, "--format", "json", "--include-stale"])).stdout) as Array<{ path: string; citation: Citation | null }>;
        expect(json.length, text).toBeGreaterThan(0);
        for (const hit of json) {
          expect(hit.citation, `${text}: ${hit.path}`).not.toBeNull();
          expect(hit.citation!.source).toBe(hit.path);
          const [got] = mcp(withB.v, full, [{ name: "bloommd_get_map", args: { path: hit.path } }]) as [{ version: string }];
          expect(hit.citation!.version).toBe(got.version);
        }
      }
      const find = (text: string, file: string) => (JSON.parse(ok(cli(["workspace", "search", text, withB.v, "--format", "json"])).stdout) as Array<{ path: string; citation: Citation }>).find((hit) => hit.path === file)!.citation;
      // Treffer im Text einer Datei ohne Überschrift: die Zeile, leerer Abschnitt.
      const body = find(COMMON, "Offen/OhneKopf.md");
      expect(body.section).toEqual({ heading: "", nodeId: "" });
      expect(readFileSync(path.join(withB.v, "Offen/OhneKopf.md"), "utf8").split("\n")[body.line! - 1]).toContain(body.excerpt);
      // Treffer nur im Pfad: der Titel ist der Auszug.
      expect(find("Gemeinwort-Datei", "Offen/Gemeinwort-Datei.md")).toMatchObject({ section: { heading: "", nodeId: "" }, excerpt: "Gemeinwort-Datei" });
      expect(ok(cli(["workspace", "search", "Gemeinwort-Datei", withB.v, "--in", "Offen"])).stdout).toMatch(/Zitat: Offen\/Gemeinwort-Datei\.md · \(vor der ersten Überschrift\) · Version [0-9a-f]{16} · „Gemeinwort-Datei“/);
    });
  });

  test("@t770 K3 Agent mit kein für B: kein Treffer, kein Zitat aus B — auch kein Frontmatter-Zitat, auch mit includeStale; Gegenprobe: ohne Einschränkung gibt es sie", () => {
    withVaults((withB, withoutB) => {
      for (const args of [{ query: FRONT }, { query: FRONT, includeStale: true }, { query: SECRET, includeStale: true }, { query: `${FRONT} ${SECRET}`, includeStale: true }]) {
        const hidden = mcpSearch(withB.v, withB.key, args);
        for (const leak of LEAKS) expect(JSON.stringify(hidden.hits), JSON.stringify(args)).not.toContain(leak);
        expect(JSON.stringify(hidden)).toBe(JSON.stringify(mcpSearch(withoutB.v, withoutB.key, args)));
      }
      const frontHits = mcpSearch(withB.v, withB.key, { query: FRONT, includeStale: true }).hits.filter((hit) => hit.kind === "frontmatter");
      expect(frontHits.map((hit) => hit.citation?.source).sort()).toEqual(["Offen/AltFront.md", "Offen/Front.md"]);
      // CLI: dieselbe Grenze.
      const cliHidden = ok(cli(["workspace", "search", FRONT, withB.v, "--format", "json", "--include-stale"], withB.key));
      for (const leak of LEAKS) expect(cliHidden.stdout + cliHidden.stderr).not.toContain(leak);
      // Gegenprobe: ein Agent ohne Einschränkung bekommt die Frontmatter-Zitate aus B.
      const full = mcpSearch(withB.v, fullKey(withB.v), { query: FRONT, includeStale: true }).hits.filter((hit) => hit.kind === "frontmatter");
      expect(full.map((hit) => hit.citation?.source).sort()).toEqual(["Aaa-Privat/Abgelaufen.md", "Aaa-Privat/Geheim.md", "Offen/AltFront.md", "Offen/Front.md"]);
      for (const hit of full) expect(frontmatterLines(path.join(withB.v, hit.path))).toContain(hit.citation!.excerpt);
    });
  });

  test("@t770 K4 leere Anfrage mit Filter: Karten-Treffer ohne Zitat (kein Suchbegriff, keine Textstelle)", () => {
    withVaults((withB) => {
      const { hits } = mcpSearch(withB.v, withB.key, { query: "", status: "veraltet", includeStale: true });
      expect(hits.map((hit) => hit.path)).toEqual(["Offen/AltFront.md"]);
      for (const hit of hits) {
        expect(hit.kind).toBe("map");
        expect(hit.citation ?? null).toBeNull();
      }
    });
  });
});
