/**
 * Ticket #745 — übrige Fälle aus Abschnitt 5 von `docs/RECHTE-UND-DELEGATION.md` (Lesegrenze für Agent-Tokens), soweit sie im
 * Vault (Agenten-CLI, MCP-Server) prüfbar sind. Alle Fälle tragen @t745. Vorlage: `agent-token-lesegrenze-t598.spec.ts` (K7).
 *
 *  V1 5.5 + 5.7 Verschieben und Umbenennen: Eine Person verschiebt oder benennt eine Karte im Vault um. Der Schutz folgt dem Bereich
 *     des aktuellen Pfads: Wer in den Bereich mit `kein` verschoben wird, ist für den Agenten weg (alter und neuer Pfad), eine
 *     Umbenennung innerhalb des Bereichs bleibt verborgen, ein Umzug aus dem Bereich heraus macht die Karte lesbar. Der Agent
 *     selbst hat im Vault kein Werkzeug zum Verschieben, Umbenennen oder Kopieren (5.6).
 *  V2 5.14 + 5.20 Widerruf und neue Delegation: Ein auf `kein` gesenktes Recht gilt beim nächsten Aufruf, ein neuer Schlüssel
 *     (`--neuer-schluessel`) lässt den alten wie einen unbekannten Schlüssel wirken, der neue gilt nur im neuen Umfang.
 *
 * Jeder negative Fall prüft, dass die Antwort für die Karte im Bereich mit `kein` gleich der für einen erfundenen Namen ist und
 * weder Titel noch Bereichsname enthält. Nicht im Vault: Ablauf eines Schlüssels (5.13, der Vault kennt keinen), Sync (5.11), Konto-
 * Export. Keine Klickoberfläche, kein Server: Jeder Fall legt einen Temp-Vault an und räumt ihn weg (Muster `vault-rechte-je-agent-t597.spec.ts`).
 */
import { expect, test } from "@playwright/test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { WIKI_CLI } from "./learnings-w0-paths";

const SECRET = "Quarkstrudel";
const map = (title: string, text: string) => `# ${title} <!-- bloommd:id=root01 -->\n\n## ${text} <!-- bloommd:id=n01 -->\n\nText ${text}\n`;

function cli(args: string[]): { code: number; stdout: string; stderr: string } {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.BLOOMMD_AGENT_KEY;
  const result = spawnSync("bun", [WIKI_CLI, ...args], { encoding: "utf8", env, timeout: 60_000 });
  if (result.error) throw result.error;
  return { code: result.status ?? -1, stdout: result.stdout, stderr: result.stderr };
}

function setup(v: string, args: string[]): string {
  const result = cli(["agent", "setup", v, "--agent", "T745", ...args]);
  expect(result.code, result.stdout + result.stderr).toBe(0);
  return (JSON.parse(result.stdout) as { schluessel?: string }).schluessel ?? "";
}

/** Ein MCP-Aufruf an `agent mcp --vault <v>` mit dem Schlüssel des Agenten; liefert Fehlerflag und Antworttext. */
function mcp(v: string, key: string, name: string, args: Record<string, unknown>): { isError: boolean; text: string } {
  const env: NodeJS.ProcessEnv = { ...process.env, BLOOMMD_AGENT_KEY: key };
  const lines = [
    { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "t745", version: "1" } } },
    { jsonrpc: "2.0", method: "notifications/initialized" },
    { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name, arguments: { ...args, target: "vault" } } },
  ].map((line) => JSON.stringify(line)).join("\n");
  const run = spawnSync("bun", [WIKI_CLI, "agent", "mcp", "--vault", v, "--name", "T745"], { encoding: "utf8", input: `${lines}\n`, timeout: 30_000, env });
  const answer = run.stdout.split("\n").filter(Boolean).map((l) => JSON.parse(l) as { id?: number; result?: { isError?: boolean; content: { text: string }[] } }).find((m) => m.id === 2);
  expect(answer, run.stdout + run.stderr).toBeDefined();
  return { isError: answer!.result!.isError ?? false, text: answer!.result!.content[0]?.text ?? "" };
}

const searchHits = (v: string, key: string, query: string) => (JSON.parse(mcp(v, key, "bloommd_search", { query }).text) as { hits: unknown[] }).hits;

/** Abruf der Karte und eines erfundenen Pfads im selben Bereich: gleiche Antwort bis auf den Namen, ohne Inhalt, Titel und Bereich. */
function expectSameAsInvented(v: string, key: string, hidden: string, invented: string, words: string[]) {
  const real = mcp(v, key, "bloommd_get_map", { path: hidden });
  const fake = mcp(v, key, "bloommd_get_map", { path: invented });
  expect(real.isError, real.text).toBe(true);
  expect(fake.isError, fake.text).toBe(true);
  expect(fake.text.split(invented).join(hidden)).toBe(real.text);
  // Die Antwort nennt den Pfad, den der Agent selbst gefragt hat; darüber hinaus nichts.
  const rest = real.text.split(hidden).join("");
  for (const word of words) expect(rest, word).not.toContain(word);
}

const disk = (v: string, file: string) => readFileSync(path.join(v, file), "utf8");
const place = (v: string, file: string, content: string) => {
  mkdirSync(path.dirname(path.join(v, file)), { recursive: true });
  writeFileSync(path.join(v, file), content);
};
const move = (v: string, from: string, to: string) => {
  mkdirSync(path.dirname(path.join(v, to)), { recursive: true });
  renameSync(path.join(v, from), path.join(v, to));
};

test.describe("Lesegrenze für Agent-Tokens, übrige Fälle (Vault, #745)", () => {
  test("@t745 V1 5.5 + 5.7 Vault: Verschieben und Umbenennen durch eine Person, der Schutz folgt dem Bereich des Pfads", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "bloommd-e2e-t745-"));
    const v = path.join(dir, "vault");
    try {
      place(v, "Offen/Budget.md", map("Budget", "Zahlenwort"));
      place(v, "Privat/Altes Konto.md", map("Altes Konto", SECRET));
      const key = setup(v, ["--access", "read", "--area", "Offen=write", "--area", "Privat=kein"]);

      // Vorher: Der Agent liest und ändert die Karte im offenen Bereich.
      const before = mcp(v, key, "bloommd_get_map", { path: "Offen/Budget.md" });
      expect(before.isError, before.text).toBe(false);
      expect(before.text).toContain("Zahlenwort");
      const written = mcp(v, key, "bloommd_update_map", { path: "Offen/Budget.md", nodes: [{ parent: "n01", title: "Ergänzung" }] });
      expect(written.isError, written.text).toBe(false);
      expect(searchHits(v, key, "Zahlenwort").length).toBeGreaterThan(0);

      // 5.5: Eine Person verschiebt die Karte in den Bereich mit kein. Alter und neuer Pfad antworten wie ein erfundener Name.
      move(v, "Offen/Budget.md", "Privat/Haushalt.md");
      expectSameAsInvented(v, key, "Privat/Haushalt.md", "Privat/Gibt es nicht.md", ["Privat", "Haushalt", "Zahlenwort", "Ergänzung"]);
      expectSameAsInvented(v, key, "Offen/Budget.md", "Offen/Gibt es nicht.md", ["Privat", "Haushalt", "Zahlenwort", "Ergänzung"]);
      const overview = mcp(v, key, "bloommd_overview", {});
      for (const word of ["Haushalt", "Privat", "Altes Konto"]) expect(overview.text, word).not.toContain(word);
      expect(searchHits(v, key, "Zahlenwort")).toEqual([]);
      expect(searchHits(v, key, SECRET)).toEqual([]);
      const changes = mcp(v, key, "bloommd_changes", {});
      for (const word of ["Haushalt", "Privat", "Zahlenwort"]) expect(changes.text, word).not.toContain(word);
      // Nichts wurde überschrieben oder zurückgelegt.
      expect(disk(v, "Privat/Haushalt.md")).toContain("Ergänzung");
      expect(existsSync(path.join(v, "Offen/Budget.md"))).toBe(false);

      // 5.7: Eine Umbenennung innerhalb des Bereichs mit kein bleibt verborgen; der neue Titel erscheint nirgends.
      move(v, "Privat/Altes Konto.md", "Privat/Neues Konto.md");
      expectSameAsInvented(v, key, "Privat/Neues Konto.md", "Privat/Gibt es nicht.md", ["Privat", "Neues Konto", "Altes Konto", SECRET]);
      expectSameAsInvented(v, key, "Privat/Altes Konto.md", "Privat/Gibt es nicht.md", ["Privat", "Neues Konto", "Altes Konto", SECRET]);
      expect(mcp(v, key, "bloommd_overview", {}).text).not.toContain("Konto");
      expect(searchHits(v, key, SECRET)).toEqual([]);

      // Die Regel gilt auch umgekehrt: Wer die Karte aus dem Bereich mit kein heraus verschiebt, macht sie lesbar (Bereich des Pfads zählt).
      move(v, "Privat/Neues Konto.md", "Offen/Neues Konto.md");
      const out = mcp(v, key, "bloommd_get_map", { path: "Offen/Neues Konto.md" });
      expect(out.isError, out.text).toBe(false);
      expect(out.text).toContain(SECRET);
      expectSameAsInvented(v, key, "Privat/Neues Konto.md", "Privat/Gibt es nicht.md", ["Offen", SECRET]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("@t745 V2 5.14 + 5.20 Vault: Widerruf wirkt beim nächsten Aufruf, ein neuer Schlüssel gilt nur im neuen Umfang, der alte wie ein unbekannter", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "bloommd-e2e-t745-"));
    const v = path.join(dir, "vault");
    try {
      place(v, "Offen/Karte.md", map("Karte", "Offenwort"));
      place(v, "Weiter/Karte.md", map("Weitere Karte", "Weiterwort"));
      place(v, "Privat/Konto.md", map("Konto", SECRET));
      const first = setup(v, ["--access", "kein", "--area", "Offen=read", "--area", "Weiter=read"]);
      expect(first).toMatch(/^bmk_/);

      // Während der Laufzeit: beide Bereiche lesbar, der geschützte nicht.
      expect(mcp(v, first, "bloommd_get_map", { path: "Offen/Karte.md" }).text).toContain("Offenwort");
      expect(mcp(v, first, "bloommd_get_map", { path: "Weiter/Karte.md" }).text).toContain("Weiterwort");
      expectSameAsInvented(v, first, "Privat/Konto.md", "Privat/Gibt es nicht.md", ["Privat", "Konto", SECRET]);

      // Widerruf: Die Person senkt alles auf kein. Schon der nächste Aufruf scheitert, gleich für die echte und eine erfundene Karte.
      expect(setup(v, ["--access", "kein"])).toBe("");
      for (const file of ["Offen/Karte.md", "Weiter/Karte.md"]) expect({ file, isError: mcp(v, first, "bloommd_get_map", { path: file }).isError }).toEqual({ file, isError: true });
      expectSameAsInvented(v, first, "Privat/Konto.md", "Privat/Gibt es nicht.md", ["Privat", "Konto", SECRET]);
      expect(JSON.parse(mcp(v, first, "bloommd_overview", {}).text)).toMatchObject({ areas: [], maps: [] });
      expect(searchHits(v, first, "Offenwort")).toEqual([]);

      // Neue Delegation: neuer Schlüssel, kleinerer Umfang (nur Offen, nur lesen).
      const second = setup(v, ["--access", "kein", "--area", "Offen=read", "--neuer-schluessel"]);
      expect(second).toMatch(/^bmk_/);
      expect(second).not.toBe(first);
      expect(mcp(v, second, "bloommd_get_map", { path: "Offen/Karte.md" }).text).toContain("Offenwort");
      const write = mcp(v, second, "bloommd_update_map", { path: "Offen/Karte.md", nodes: [{ parent: "n01", title: "Neu" }] });
      expect(write.isError, write.text).toBe(true);
      expect(disk(v, "Offen/Karte.md")).not.toContain("Neu");
      // Der Umfang der ersten Delegation wird nicht geerbt.
      expectSameAsInvented(v, second, "Weiter/Karte.md", "Weiter/Gibt es nicht.md", ["Weiter", "Weitere Karte", "Weiterwort"]);
      expectSameAsInvented(v, second, "Privat/Konto.md", "Privat/Gibt es nicht.md", ["Privat", "Konto", SECRET]);
      expect(mcp(v, second, "bloommd_overview", {}).text).not.toContain("Weiter");
      // Der alte Schlüssel ist ersetzt: Er wirkt wie ein unbekannter Schlüssel, auch im Bereich, den der neue noch lesen darf.
      expect(mcp(v, first, "bloommd_get_map", { path: "Offen/Karte.md" }).isError).toBe(true);
      expect(JSON.parse(mcp(v, first, "bloommd_overview", {}).text)).toMatchObject({ areas: [], maps: [] });
      expect(searchHits(v, first, "Offenwort")).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
