/**
 * Ticket #695 (W12-7) — Parameter `mode` (`keyword` | `semantic` | `hybrid`) in `bloommd_search` (MCP) und in der CLI-Suche
 * (`bloommd-wiki agent search`). Alle Fälle tragen @t695.
 *
 * Kriterien des Tickets:
 *  K1 `bloommd_search` ohne `mode` und mit `mode: keyword` liefert dieselbe Ausgabe wie vorher (Byte für Byte, kein neuer Schlüssel).
 *  K2 Ein ungültiges `mode` ergibt eine verständliche Fehlermeldung (sie nennt die erlaubten Werte) und keine Treffer, über MCP und CLI.
 *  K3 Ohne semantische Seite (ein Vault hat keine) liefert `hybrid` die Stichworttreffer mit dem Hinweis „semantisch nicht
 *     verfügbar“, `semantic` eine leere Liste mit demselben Hinweis. Die Rangfolge (RRF), der Zitatpfad und die Rechte sind in den
 *     Unit-Tests (`hybrid-ranking.test.ts`, `hybrid-search-t695.test.ts`) und im Integrationstest
 *     `tests/integration/hybrid-search-db.integration.test.ts` (Postgres mit pgvector) belegt.
 *
 * Keine Klickoberfläche, kein Server: MCP-Server und CLI gegen einen Temp-Vault (Muster `zitat-lesegrenze-t667.spec.ts`); der
 * Schlüssel kommt wie im Betrieb aus `BLOOMMD_AGENT_KEY`. Jeder Fall legt seine Daten selbst an und räumt sie weg.
 */
import { expect, test } from "@playwright/test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { WIKI_CLI } from "./learnings-w0-paths";

const WORD = "Gemeinwort";
const HINT = "semantisch nicht verfügbar";
const map = (title: string, text: string) => `# ${title} <!-- bloommd:id=root01 -->\n\n## ${text} <!-- bloommd:id=n01 -->\n\nHier steht ${WORD} mitten im Satz von ${text}.\n`;
const learning = (title: string) => `---\ntype: learning\ntitle: "${title}"\nstatus: neu\ntags: ["coder"]\n---\n\n# ${title}\n\n## Symptom\n\nHier steht ${WORD} mitten im Satz.\n\n## Regel\n\nEine Regel.\n`;

interface Run {
  code: number;
  stdout: string;
  stderr: string;
}

function env(key?: string): NodeJS.ProcessEnv {
  const result: NodeJS.ProcessEnv = { ...process.env };
  delete result.BLOOMMD_AGENT_KEY;
  if (key !== undefined) result.BLOOMMD_AGENT_KEY = key;
  return result;
}

function cli(args: string[], key?: string): Run {
  const result = spawnSync("bun", [WIKI_CLI, ...args], { encoding: "utf8", env: env(key), timeout: 60_000 });
  if (result.error) throw result.error;
  return { code: result.status ?? -1, stdout: result.stdout, stderr: result.stderr };
}

interface ToolAnswer {
  isError: boolean;
  text: string;
}

/** Mehrere `bloommd_search`-Aufrufe in einer MCP-Sitzung an `agent mcp --vault <v>`; die rohe Antwort, auch bei einem Fehler. */
function mcpSearch(v: string, key: string, calls: Array<Record<string, unknown>>): ToolAnswer[] {
  const lines = [
    { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "t695", version: "1" } } },
    { jsonrpc: "2.0", method: "notifications/initialized" },
    ...calls.map((args, index) => ({ jsonrpc: "2.0", id: index + 2, method: "tools/call", params: { name: "bloommd_search", arguments: { ...args, target: "vault" } } })),
  ]
    .map((line) => JSON.stringify(line))
    .join("\n");
  const run = spawnSync("bun", [WIKI_CLI, "agent", "mcp", "--vault", v, "--name", "T695"], { encoding: "utf8", input: `${lines}\n`, timeout: 30_000, env: env(key) });
  const messages = run.stdout.split("\n").filter(Boolean).map((line) => JSON.parse(line) as { id?: number; result?: { isError?: boolean; content: Array<{ text: string }> } });
  return calls.map((_, index) => {
    const answer = messages.find((message) => message.id === index + 2);
    expect(answer, run.stdout + run.stderr).toBeDefined();
    return { isError: answer!.result!.isError ?? false, text: answer!.result!.content[0]!.text };
  });
}

/** Temp-Vault mit zwei Karten und einem Learning; der Agent `T695` darf alles lesen. */
function withVault(body: (vault: { v: string; key: string }) => void) {
  const dir = mkdtempSync(path.join(tmpdir(), "bloommd-e2e-t695-"));
  const v = path.join(dir, "vault");
  try {
    mkdirSync(path.join(v, "Offen"), { recursive: true });
    mkdirSync(path.join(v, "Learnings/coder"), { recursive: true });
    writeFileSync(path.join(v, "Offen/Eins.md"), map("Eins", "Abschnitt eins"));
    writeFileSync(path.join(v, "Offen/Zwei.md"), map("Zwei", "Abschnitt zwei"));
    writeFileSync(path.join(v, "Learnings/coder/Gemeinwort Regel.md"), learning("Gemeinwort Regel"));
    const setup = cli(["agent", "setup", v, "--agent", "T695", "--access", "read"]);
    expect(setup.code, setup.stdout + setup.stderr).toBe(0);
    body({ v, key: (JSON.parse(setup.stdout) as { schluessel: string }).schluessel });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test.describe("Suchmodus mode (bloommd_search und agent search)", () => {
  test("@t695 K1 MCP: ohne mode und mit mode keyword ist die Ausgabe dieselbe, ohne neuen Schlüssel", () => {
    withVault(({ v, key }) => {
      const [plain, keyword] = mcpSearch(v, key, [{ query: WORD }, { query: WORD, mode: "keyword" }]);
      expect(plain!.isError, plain!.text).toBe(false);
      expect(keyword!.text).toBe(plain!.text);
      const answer = JSON.parse(plain!.text) as { query: string; hits: Array<{ path: string }> };
      expect(Object.keys(answer)).toEqual(["query", "hits"]);
      expect([...new Set(answer.hits.map((hit) => hit.path))].sort()).toEqual(["Learnings/coder/Gemeinwort Regel.md", "Offen/Eins.md", "Offen/Zwei.md"]);
    });
  });

  test("@t695 K2 MCP: ein ungültiges mode ist ein Fehler mit den erlaubten Werten und keine Trefferliste", () => {
    withVault(({ v, key }) => {
      const [bad] = mcpSearch(v, key, [{ query: WORD, mode: "fuzzy" }]);
      expect(bad!.isError).toBe(true);
      expect(bad!.text).toContain('Invalid mode "fuzzy"');
      expect(bad!.text).toContain("keyword, semantic, hybrid");
      expect(bad!.text).not.toContain("Offen/Eins.md");
      expect(bad!.text).not.toContain('"hits"');
    });
  });

  test("@t695 K3 MCP: im Vault gibt es keine semantische Seite — hybrid liefert die Stichworttreffer und den Hinweis, semantic keine und den Hinweis", () => {
    withVault(({ v, key }) => {
      const [keyword, hybrid, semantic] = mcpSearch(v, key, [{ query: WORD }, { query: WORD, mode: "hybrid" }, { query: WORD, mode: "semantic" }]);
      const base = JSON.parse(keyword!.text) as { query: string; hits: unknown[] };
      expect(hybrid!.isError, hybrid!.text).toBe(false);
      expect(JSON.parse(hybrid!.text)).toEqual({ ...base, mode: "hybrid", hint: HINT });
      expect(semantic!.isError, semantic!.text).toBe(false);
      expect(JSON.parse(semantic!.text)).toEqual({ query: WORD, mode: "semantic", hits: [], hint: HINT });
    });
  });

  test("@t695 CLI: agent search ohne --mode und mit --mode keyword gleich; --mode hybrid mit Hinweis; ungültiger Wert = Fehler ohne Treffer", () => {
    withVault(({ v, key }) => {
      const base = ["agent", "search", WORD, "--vault", v, "--name", "T695"];
      const plain = cli(base, key);
      expect(plain.code, plain.stdout + plain.stderr).toBe(0);
      expect(cli([...base, "--mode", "keyword"], key).stdout).toBe(plain.stdout);
      expect(Object.keys(JSON.parse(plain.stdout) as object)).toEqual(["treffer", "anzahl", "gesamt", "limit"]);

      const hybrid = cli([...base, "--mode", "hybrid"], key);
      expect(hybrid.code, hybrid.stdout + hybrid.stderr).toBe(0);
      expect(JSON.parse(hybrid.stdout)).toMatchObject({ mode: "hybrid", hinweis: HINT });
      const semantic = cli([...base, "--mode", "semantic"], key);
      expect(JSON.parse(semantic.stdout)).toMatchObject({ treffer: [], anzahl: 0, mode: "semantic", hinweis: HINT });

      const bad = cli([...base, "--mode", "fuzzy"], key);
      expect(bad.code).not.toBe(0);
      expect(bad.stderr).toContain('Invalid mode "fuzzy". Allowed: keyword, semantic, hybrid.');
      expect(JSON.parse(bad.stdout)).not.toHaveProperty("treffer");
      expect((JSON.parse(bad.stdout) as { fehler: string }).fehler).toContain("keyword, semantic, hybrid");
    });
  });
});
