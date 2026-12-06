/**
 * Ticket #667 — Zitatpfad mit Rechteprüfung: Suchtreffer tragen ein Zitat, und ein Zitat nennt nur Quellen, die der Empfänger
 * lesen darf. Alle Fälle tragen @t667.
 *
 * Kriterien des Tickets:
 *  K1 Über `bloommd_search` (MCP, `agent mcp --vault`) hat jeder Knotentreffer `citation` mit Quelle, Abschnitt (Überschrift +
 *     Knoten-ID), Version und Auszug. Die Version ist die aus `bloommd_get_map` derselben Karte, der Auszug steht wörtlich im
 *     Knoten aus `bloommd_get_node`.
 *  K2 `bloommd-wiki workspace search` liefert je Treffer ein Zitat mit Quelle, Abschnitt, Version, Auszug und Zeile; der Auszug
 *     steht wörtlich in der Datei.
 *  K3 Ein Agent mit `kein` für Bereich B sucht ein Wort aus A und B: kein Zitat nennt Pfad, Titel, Abschnitt oder Auszug aus B,
 *     auch nicht mit `includeStale`. Geprüft für MCP und CLI.
 *  K4 Nach einer Änderung der zitierten Karte liefert dieselbe Suche eine andere Version.
 *  K5 Ein Mensch (CLI ohne Schlüssel) bzw. ein Agent ohne Einschränkung bekommt Zitate für alle Treffer, auch aus B.
 *
 * Keine Klickoberfläche, kein Server: Die Fälle laufen über den MCP-Server und `bloommd-wiki workspace search` gegen einen
 * Temp-Vault; der Schlüssel kommt wie im Betrieb aus `BLOOMMD_AGENT_KEY` (Muster `suche-lesegrenze-t668.spec.ts`). Jeder Fall
 * legt seine Daten selbst an und räumt sie weg. Das Testsystem läuft im Dateimodus.
 *
 * Nicht geprüft: Cloud (steht im Integrationstest `tests/integration/search-read-boundary-db.integration.test.ts`),
 * Obsidian-Plugin.
 */
import { expect, test } from "@playwright/test";
import { spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { WIKI_CLI } from "./learnings-w0-paths";

const SECRET = "Quarkstrudel";
const COMMON = "Gemeinwort";
const EXPIRED = "---\nstale_after: 2020-01-01\nstatus: veraltet\n---\n";
const map = (title: string, text: string, front = "") => `${front}# ${title} <!-- bloommd:id=root01 -->\n\n## ${text} <!-- bloommd:id=n01 -->\n\nVorspann.\nHier steht ${COMMON} mitten im Satz von ${text}, damit ein Auszug entsteht.\n`;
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
  citation?: Citation;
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

/** Mehrere MCP-Aufrufe an `agent mcp --vault <v>` in einer Sitzung; mit dem Schlüssel eines Agenten. Liefert die Antworten als JSON. */
function mcp(v: string, key: string, calls: Array<{ name: string; args: Record<string, unknown> }>): unknown[] {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.BLOOMMD_AGENT_KEY;
  if (key !== undefined) env.BLOOMMD_AGENT_KEY = key;
  const lines = [
    { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "t667", version: "1" } } },
    { jsonrpc: "2.0", method: "notifications/initialized" },
    ...calls.map((call, index) => ({ jsonrpc: "2.0", id: index + 2, method: "tools/call", params: { name: call.name, arguments: { ...call.args, target: "vault" } } })),
  ].map((line) => JSON.stringify(line)).join("\n");
  const run = spawnSync("bun", [WIKI_CLI, "agent", "mcp", "--vault", v, "--name", "T667"], { encoding: "utf8", input: `${lines}\n`, timeout: 30_000, env });
  const messages = run.stdout.split("\n").filter(Boolean).map((l) => JSON.parse(l) as { id?: number; result?: { isError?: boolean; content: { text: string }[] } });
  return calls.map((call, index) => {
    const answer = messages.find((m) => m.id === index + 2);
    expect(answer, run.stdout + run.stderr).toBeDefined();
    expect(answer!.result!.isError ?? false, answer!.result!.content[0]?.text).toBe(false);
    return JSON.parse(answer!.result!.content[0]!.text) as unknown;
  });
}

const mcpSearch = (v: string, key: string, args: Record<string, unknown>) => (mcp(v, key, [{ name: "bloommd_search", args }])[0] as { query: string; hits: Hit[] });

/** Temp-Vault: Bereich A `Offen` (lesbar), Bereich B `Aaa-Privat` (sortiert vor A), mit B oder ohne; Agent `T667` hat `kein` für B. */
function vault(withB: boolean): { dir: string; v: string; key: string } {
  const dir = mkdtempSync(path.join(tmpdir(), "bloommd-e2e-t667-"));
  const v = path.join(dir, "vault");
  mkdirSync(path.join(v, "Offen"), { recursive: true });
  writeFileSync(path.join(v, "Offen/Eins.md"), map("Eins", "Abschnitt eins"));
  writeFileSync(path.join(v, "Offen/Zwei.md"), map("Zwei", "Abschnitt zwei"));
  writeFileSync(path.join(v, "Offen/Alt.md"), map("Alt", "Altlast offen", EXPIRED));
  if (withB) {
    mkdirSync(path.join(v, "Aaa-Privat"), { recursive: true });
    writeFileSync(path.join(v, "Aaa-Privat/Geheim.md"), map("Geheim", `Gehaltsliste ${SECRET}`));
    writeFileSync(path.join(v, "Aaa-Privat/Abgelaufen.md"), map("Abgelaufen", `Altlast ${SECRET}`, EXPIRED));
  }
  const setup = ok(cli(["agent", "setup", v, "--agent", "T667", "--access", "read", "--area", "Aaa-Privat=kein"]));
  return { dir, v, key: (JSON.parse(setup.stdout) as { schluessel: string }).schluessel };
}

/** Ein Agent mit Leserecht für alles, auch B: der „Aufruf ohne Einschränkung“ über MCP (`agent mcp` ohne Schlüssel liest nichts). */
function fullKey(v: string): string {
  const setup = ok(cli(["agent", "setup", v, "--agent", "T667-voll", "--access", "read"]));
  return (JSON.parse(setup.stdout) as { schluessel: string }).schluessel;
}

/** Beide Vaults aufbauen, `body` ausführen, beide wieder wegräumen. */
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

test.describe("Zitatpfad hinter der Lesegrenze", () => {
  test("@t667 K1 bloommd_search: jeder Knotentreffer hat ein Zitat; Version wie bloommd_get_map, Auszug wörtlich im Knoten aus bloommd_get_node", () => {
    withVaults((withB) => {
      const { hits } = mcpSearch(withB.v, withB.key, { query: COMMON });
      expect(hits.map((hit) => hit.path)).toEqual(["Offen/Eins.md", "Offen/Zwei.md"]);
      for (const hit of hits) {
        expect(hit.kind).toBe("node");
        const citation = hit.citation!;
        expect(citation, JSON.stringify(hit)).toBeDefined();
        expect(citation.source).toBe(hit.path);
        expect(citation.section).toEqual({ heading: hit.title, nodeId: hit.nodeId });
        const [got, node] = mcp(withB.v, withB.key, [
          { name: "bloommd_get_map", args: { path: hit.path } },
          { name: "bloommd_get_node", args: { path: hit.path, nodeId: citation.section.nodeId } },
        ]) as [{ version: string }, { node: { title: string; content: string } }];
        expect(citation.version).toBe(got.version);
        expect(node.node.title).toBe(citation.section.heading);
        expect(node.node.content).toContain(citation.excerpt);
        expect(citation.excerpt).toContain(COMMON);
        expect(citation.excerpt).not.toContain("…");
      }
    });
  });

  test("@t667 K2 workspace search: je Treffer Quelle, Abschnitt, Version, Auszug und Zeile; der Auszug steht wörtlich in der Datei", () => {
    withVaults((withB) => {
      const full = fullKey(withB.v);
      // `--include-stale` (#666): die abgelaufenen Karten (Z2) nehmen teil, damit jede Art Datei zitiert wird.
      const json = JSON.parse(ok(cli(["workspace", "search", COMMON, withB.v, "--format", "json", "--include-stale"])).stdout) as Array<{ path: string; citation: Citation }>;
      expect(json.map((hit) => hit.path).sort()).toEqual(["Aaa-Privat/Abgelaufen.md", "Aaa-Privat/Geheim.md", "Offen/Alt.md", "Offen/Eins.md", "Offen/Zwei.md"]);
      for (const hit of json) {
        const { citation } = hit;
        const file = readFileSync(path.join(withB.v, hit.path), "utf8");
        expect(citation.source).toBe(hit.path);
        expect(file.split("\n")[citation.line! - 1]).toContain(citation.excerpt);
        expect(citation.excerpt).toContain(COMMON);
        expect(citation.section.heading).not.toBe("");
        expect(citation.section.nodeId).toBe("n01");
        // Dieselbe Version wie `bloommd_get_map` derselben Karte.
        const [got] = mcp(withB.v, full, [{ name: "bloommd_get_map", args: { path: hit.path } }]) as [{ version: string }];
        expect(citation.version).toBe(got.version);
      }
      const text = ok(cli(["workspace", "search", COMMON, withB.v, "--in", "Offen"])).stdout;
      expect(text).toMatch(/Zitat: Offen\/Eins\.md:\d+ · Abschnitt eins \(n01\) · Version [0-9a-f]{16} · „.*Gemeinwort.*“/);
    });
  });

  test("@t667 K3 Agent mit kein für B: kein Zitat nennt Pfad, Titel, Abschnitt oder Auszug aus B, auch nicht mit includeStale (MCP und CLI)", () => {
    withVaults((withB, withoutB) => {
      for (const args of [{ query: COMMON }, { query: COMMON, includeStale: true }, { query: "Altlast", includeStale: true }, { query: SECRET, includeStale: true }]) {
        const hidden = mcpSearch(withB.v, withB.key, args);
        const only = mcpSearch(withoutB.v, withoutB.key, args);
        // Das Echo der Anfrage ist kein Treffer; geprüft werden die Treffer.
        for (const leak of LEAKS) expect(JSON.stringify(hidden.hits)).not.toContain(leak);
        expect(JSON.stringify(hidden)).toBe(JSON.stringify(only));
      }
      expect(mcpSearch(withB.v, withB.key, { query: "Altlast", includeStale: true }).hits.map((hit) => hit.citation?.source)).toEqual(["Offen/Alt.md"]);
      for (const text of [COMMON, "Altlast", SECRET]) {
        const hidden = ok(cli(["workspace", "search", text, withB.v, "--format", "json"], withB.key));
        for (const leak of LEAKS) expect(hidden.stdout + hidden.stderr).not.toContain(leak);
        expect(hidden.stdout).toBe(ok(cli(["workspace", "search", text, withoutB.v, "--format", "json"], withoutB.key)).stdout);
      }
      expect(ok(cli(["workspace", "search", SECRET, withB.v], withB.key)).stdout).toContain("0 Treffer");
    });
  });

  test("@t667 K4 nach einer Änderung der zitierten Karte liefert dieselbe Suche eine andere Version; die alte ist veraltet, nicht falsch", () => {
    withVaults((withB) => {
      const full = fullKey(withB.v);
      const before = mcpSearch(withB.v, full, { query: COMMON }).hits.find((hit) => hit.path === "Offen/Eins.md")!.citation!;
      const cliBefore = (JSON.parse(ok(cli(["workspace", "search", COMMON, withB.v, "--format", "json"])).stdout) as Array<{ path: string; citation: Citation }>).find((hit) => hit.path === "Offen/Eins.md")!.citation;
      expect(cliBefore.version).toBe(before.version);
      expect(mcpSearch(withB.v, full, { query: COMMON }).hits.find((hit) => hit.path === "Offen/Eins.md")!.citation!.version).toBe(before.version);

      appendFileSync(path.join(withB.v, "Offen/Eins.md"), "\nNachtrag.\n");
      const after = mcpSearch(withB.v, full, { query: COMMON }).hits.find((hit) => hit.path === "Offen/Eins.md")!.citation!;
      expect(after.version).not.toBe(before.version);
      const [got] = mcp(withB.v, full, [{ name: "bloommd_get_map", args: { path: "Offen/Eins.md" } }]) as [{ version: string }];
      expect(after.version).toBe(got.version);
      const cliAfter = (JSON.parse(ok(cli(["workspace", "search", COMMON, withB.v, "--format", "json"])).stdout) as Array<{ path: string; citation: Citation }>).find((hit) => hit.path === "Offen/Eins.md")!.citation;
      expect(cliAfter.version).toBe(after.version);
      // Der zitierte Absatz ist unverändert: das alte Zitat ist veraltet (alte Version), sein Auszug steht weiter im Knoten.
      expect(after.excerpt).toBe(before.excerpt);
    });
  });

  test("@t667 K5 Mensch (CLI ohne Schlüssel) und Aufruf ohne Einschränkung bekommen Zitate für alle Treffer, auch aus B", () => {
    withVaults((withB) => {
      const expected = ["Aaa-Privat/Abgelaufen.md", "Aaa-Privat/Geheim.md", "Offen/Alt.md", "Offen/Eins.md", "Offen/Zwei.md"];
      const viaMcp = mcpSearch(withB.v, fullKey(withB.v), { query: COMMON, includeStale: true });
      expect(viaMcp.hits.map((hit) => hit.citation?.source).sort()).toEqual(expected);
      for (const hit of viaMcp.hits) expect(hit.citation!.excerpt).toContain(COMMON);
      const viaCli = JSON.parse(ok(cli(["workspace", "search", COMMON, withB.v, "--format", "json", "--include-stale"])).stdout) as Array<{ citation: Citation | null }>;
      expect(viaCli.map((hit) => hit.citation?.source).sort()).toEqual(expected);
    });
  });
});
