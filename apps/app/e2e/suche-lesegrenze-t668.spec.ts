/**
 * Ticket #668 — Rechtegefilterte Suche: die Grenze greift vor der Kandidatenbildung. Alle Fälle tragen @t668.
 *
 * Kriterien des Tickets:
 *  K1 Ein Agent mit `kein` für Bereich B sucht ein Wort, das nur in B vorkommt: die Antwort ist identisch mit der Antwort
 *     in einem Vault ohne B (0 Treffer, gleicher „keine Treffer“-Text).
 *  K2 Ein Wort steht in A (lesbar) und in B (`kein`): Trefferzahl, Reihenfolge und `limit`-Schnitt entsprechen einem Vault
 *     nur mit A; kein Titel, Pfad oder Auszug aus B.
 *  K3 Das gilt für `bloommd_search` (MCP/Agenten-CLI) und für das CLI `search` mit Agentenschlüssel.
 *  K4 Wird das Recht für B zwischen zwei Suchen auf `kein` gesetzt, liefert die zweite Suche B nicht mehr.
 *  K5 `includeStale` bringt keine Karten aus B, auch keine als „abgelaufen“ markierten.
 *  K6 Mensch bzw. Aufruf ohne Einschränkung findet weiterhin alles.
 *  K3b Ein falscher Schlüssel liefert nichts. K7 Das Zugriffsprotokoll (`.bloommd/access-log.jsonl`) enthält keinen Karteninhalt.
 *
 * Keine Klickoberfläche, kein Server: Die Fälle laufen über die Agenten-CLI, den MCP-Server und `bloommd-wiki workspace search`
 * gegen einen Temp-Vault; der Schlüssel kommt wie im Betrieb aus `BLOOMMD_AGENT_KEY`. Jeder Fall legt seine Daten selbst an und
 * räumt sie weg (Muster `vault-rechte-je-agent-t597.spec.ts`). Das Testsystem läuft im Dateimodus.
 *
 * Nicht geprüft: Cloud (steht im Integrationstest `tests/integration/search-read-boundary-db.integration.test.ts`),
 * Zeitkanal und Laufzeitunterschiede, Obsidian-Plugin.
 */
import { expect, test } from "@playwright/test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { WIKI_CLI } from "./learnings-w0-paths";

const SECRET = "Quarkstrudel";
const COMMON = "Gemeinwort";
const EXPIRED = "---\nstale_after: 2020-01-01\nstatus: veraltet\n---\n";
const map = (title: string, text: string, front = "") => `${front}# ${title} <!-- bloommd:id=root01 -->\n\n## ${text} <!-- bloommd:id=n01 -->\n\nText ${text}\n`;

interface Run {
  code: number;
  stdout: string;
  stderr: string;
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

/** Ein MCP-Aufruf `bloommd_search` an `agent mcp --vault <v>` mit dem Schlüssel des Agenten; liefert Fehlerflag und Antworttext. */
function mcpSearch(v: string, key: string, args: Record<string, unknown>): { isError: boolean; text: string } {
  const env: NodeJS.ProcessEnv = { ...process.env, BLOOMMD_AGENT_KEY: key };
  const lines = [
    { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "t668", version: "1" } } },
    { jsonrpc: "2.0", method: "notifications/initialized" },
    { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "bloommd_search", arguments: { ...args, target: "vault" } } },
  ].map((line) => JSON.stringify(line)).join("\n");
  const run = spawnSync("bun", [WIKI_CLI, "agent", "mcp", "--vault", v, "--name", "T668"], { encoding: "utf8", input: `${lines}\n`, timeout: 30_000, env });
  const answer = run.stdout.split("\n").filter(Boolean).map((l) => JSON.parse(l) as { id?: number; result?: { isError?: boolean; content: { text: string }[] } }).find((m) => m.id === 2);
  expect(answer, run.stdout + run.stderr).toBeDefined();
  return { isError: answer!.result!.isError ?? false, text: answer!.result!.content[0]?.text ?? "" };
}

/** Temp-Vault: Bereich A `Learnings/Offen` (lesbar), Bereich B `Learnings/Aaa-Privat` (sortiert vor A; unter `Learnings/`, weil `agent search` nur dort sucht), mit B oder ohne; Agent `T668` hat `kein` für B. */
function vault(withB: boolean): { dir: string; v: string; key: string } {
  const dir = mkdtempSync(path.join(tmpdir(), "bloommd-e2e-t668-"));
  const v = path.join(dir, "vault");
  mkdirSync(path.join(v, "Learnings/Offen"), { recursive: true });
  writeFileSync(path.join(v, "Learnings/Offen/Eins.md"), map("Eins", `${COMMON} eins`));
  writeFileSync(path.join(v, "Learnings/Offen/Zwei.md"), map("Zwei", `${COMMON} zwei`));
  writeFileSync(path.join(v, "Learnings/Offen/Alt.md"), map("Alt", "Altwort offen", EXPIRED));
  if (withB) {
    mkdirSync(path.join(v, "Learnings/Aaa-Privat"), { recursive: true });
    writeFileSync(path.join(v, "Learnings/Aaa-Privat/Geheim.md"), map("Geheim", `${COMMON} ${SECRET}`));
    writeFileSync(path.join(v, "Learnings/Aaa-Privat/Weiter.md"), map("Weiter", `${COMMON} weiter`));
    writeFileSync(path.join(v, "Learnings/Aaa-Privat/Abgelaufen.md"), map("Abgelaufen", `Altwort ${SECRET}`, EXPIRED));
  }
  const setup = ok(cli(["agent", "setup", v, "--agent", "T668", "--access", "read", "--area", "Learnings/Aaa-Privat=kein"]));
  return { dir, v, key: (JSON.parse(setup.stdout) as { schluessel: string }).schluessel };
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

test.describe("Suche hinter der Lesegrenze", () => {
  test("@t668 K1 Wort nur in B: die Antwort ist die eines Vaults ohne B (0 Treffer, gleicher Text)", () => {
    withVaults((withB, withoutB) => {
      const hidden = mcpSearch(withB.v, withB.key, { query: SECRET });
      const only = mcpSearch(withoutB.v, withoutB.key, { query: SECRET });
      expect(hidden.isError).toBe(false);
      expect(JSON.parse(hidden.text).hits).toEqual([]);
      expect(hidden.text).toBe(only.text);
      const files = ok(cli(["agent", "search", SECRET, "--vault", withB.v], withB.key));
      expect(JSON.parse(files.stdout).anzahl).toBe(0);
      expect(files.stdout).toBe(ok(cli(["agent", "search", SECRET, "--vault", withoutB.v], withoutB.key)).stdout);
    });
  });

  test("@t668 K2 Wort in A und B: Trefferzahl, Reihenfolge und limit wie in einem Vault nur mit A; nichts aus B", () => {
    withVaults((withB, withoutB) => {
      // MCP: alle Treffer, Reihenfolge und Text.
      const hidden = mcpSearch(withB.v, withB.key, { query: COMMON });
      expect(hidden.text).toBe(mcpSearch(withoutB.v, withoutB.key, { query: COMMON }).text);
      for (const leak of ["Aaa-Privat", "Geheim", "Weiter", SECRET]) expect(hidden.text).not.toContain(leak);
      // Agenten-CLI: `limit`-Schnitt, Trefferzahl (`anzahl`) und Gesamtzahl (`gesamt`) wie ohne B.
      for (const limit of ["1", "2", "20"]) {
        const run = ok(cli(["agent", "search", COMMON, "--vault", withB.v, "--limit", limit], withB.key));
        expect(run.stdout).toBe(ok(cli(["agent", "search", COMMON, "--vault", withoutB.v, "--limit", limit], withoutB.key)).stdout);
        for (const leak of ["Aaa-Privat", "Geheim", "Weiter", SECRET]) expect(run.stdout).not.toContain(leak);
      }
      // B steht in der Liste vor A: nähme B teil, bekäme es den ersten Platz des Limits und höhere Zahlen.
      const first = JSON.parse(ok(cli(["agent", "search", COMMON, "--vault", withB.v, "--limit", "1"], withB.key)).stdout) as { treffer: Array<{ pfad: string }>; anzahl: number; gesamt: number };
      expect(first.treffer.map((hit) => hit.pfad)).toEqual(["Learnings/Offen/Eins.md"]);
      expect({ anzahl: first.anzahl, gesamt: first.gesamt }).toEqual({ anzahl: 1, gesamt: 2 });
    });
  });

  test("@t668 K3 CLI `search` mit Agentenschlüssel: dieselbe Grenze wie `agent mcp --vault`", () => {
    withVaults((withB, withoutB) => {
      for (const text of [SECRET, COMMON]) {
        const hidden = ok(cli(["workspace", "search", text, withB.v, "--format", "json"], withB.key));
        const only = ok(cli(["workspace", "search", text, withoutB.v, "--format", "json"], withoutB.key));
        expect(hidden.stdout).toBe(only.stdout);
        for (const leak of ["Aaa-Privat", "Geheim", "Weiter", SECRET]) expect(hidden.stdout).not.toContain(leak);
      }
      const none = ok(cli(["workspace", "search", SECRET, withB.v], withB.key));
      expect(none.stdout).toContain("0 Treffer");
      expect(none.stdout).toBe(ok(cli(["workspace", "search", SECRET, withoutB.v], withoutB.key)).stdout);
    });
  });

  test("@t668 K4 Recht zwischen zwei Suchen auf kein gesetzt: die zweite Suche liefert B nicht mehr", () => {
    withVaults((withB) => {
      ok(cli(["agent", "setup", withB.v, "--agent", "T668", "--access", "read", "--area", "Learnings/Aaa-Privat=read"]));
      const before = JSON.parse(mcpSearch(withB.v, withB.key, { query: SECRET }).text) as { hits: unknown[] };
      expect(before.hits.length).toBeGreaterThan(0);
      expect(JSON.parse(ok(cli(["workspace", "search", SECRET, withB.v, "--format", "json"], withB.key)).stdout).length).toBeGreaterThan(0);
      ok(cli(["agent", "setup", withB.v, "--agent", "T668", "--access", "read", "--area", "Learnings/Aaa-Privat=kein"]));
      const after = mcpSearch(withB.v, withB.key, { query: SECRET });
      expect(JSON.parse(after.text).hits).toEqual([]);
      expect(JSON.parse(ok(cli(["workspace", "search", SECRET, withB.v, "--format", "json"], withB.key)).stdout)).toEqual([]);
    });
  });

  test("@t668 K5 includeStale bringt keine Karte aus B, auch keine als abgelaufen markierte", () => {
    withVaults((withB, withoutB) => {
      const hidden = mcpSearch(withB.v, withB.key, { query: "Altwort", includeStale: true });
      expect(hidden.text).toBe(mcpSearch(withoutB.v, withoutB.key, { query: "Altwort", includeStale: true }).text);
      expect(hidden.text).toContain("Learnings/Offen/Alt.md");
      for (const leak of ["Aaa-Privat", "Abgelaufen", SECRET]) expect(hidden.text).not.toContain(leak);
      const cliStale = ok(cli(["agent", "search", "Altwort", "--vault", withB.v, "--include-stale"], withB.key));
      expect(cliStale.stdout).toBe(ok(cli(["agent", "search", "Altwort", "--vault", withoutB.v, "--include-stale"], withoutB.key)).stdout);
      for (const leak of ["Aaa-Privat", "Abgelaufen", SECRET]) expect(cliStale.stdout).not.toContain(leak);
      expect(JSON.parse(mcpSearch(withB.v, withB.key, { query: "", status: "veraltet" }).text).hits.map((hit: { path: string }) => hit.path)).toEqual(["Learnings/Offen/Alt.md"]);
    });
  });

  test("@t668 K3b Falscher Schlüssel liefert nichts (CLI und MCP), auch nicht aus dem lesbaren Bereich A", () => {
    withVaults((withB) => {
      const wrong = `bmk_${"x".repeat(43)}`;
      for (const text of [SECRET, COMMON]) {
        const run = ok(cli(["workspace", "search", text, withB.v, "--format", "json"], wrong));
        expect(JSON.parse(run.stdout)).toEqual([]);
        const files = cli(["agent", "search", text, "--vault", withB.v], wrong);
        expect(files.stdout).not.toContain("Learnings/");
        for (const leak of ["Geheim", "Weiter", SECRET]) expect(run.stdout + files.stdout).not.toContain(leak);
      }
    });
  });

  test("@t668 K7 Zugriffsprotokoll einer Suche enthält Entscheidung und Bereich, keinen Karteninhalt", () => {
    withVaults((withB) => {
      mcpSearch(withB.v, withB.key, { query: SECRET, includeStale: true });
      ok(cli(["workspace", "search", COMMON, withB.v, "--format", "json"], withB.key));
      ok(cli(["agent", "search", COMMON, "--vault", withB.v], withB.key));
      const log = readFileSync(path.join(withB.v, ".bloommd", "access-log.jsonl"), "utf8");
      expect(log).toContain("denied");
      expect(log).toContain("Aaa-Privat");
      for (const content of [SECRET, COMMON, "Geheim", "Weiter", "Abgelaufen.md", "Eins.md", "Zwei.md", "Alt.md", "Text "]) expect(log).not.toContain(content);
    });
  });

  test("@t668 K6 Mensch (CLI ohne Schlüssel) findet weiterhin alles", () => {
    withVaults((withB) => {
      const found = JSON.parse(ok(cli(["workspace", "search", COMMON, withB.v, "--format", "json"])).stdout) as Array<{ path: string }>;
      expect(found.map((hit) => hit.path).sort()).toEqual(["Learnings/Aaa-Privat/Geheim.md", "Learnings/Aaa-Privat/Weiter.md", "Learnings/Offen/Eins.md", "Learnings/Offen/Zwei.md"]);
      expect(ok(cli(["workspace", "search", SECRET, withB.v])).stdout).toContain("Learnings/Aaa-Privat/Geheim.md");
    });
  });
});
