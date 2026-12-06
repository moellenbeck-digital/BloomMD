/**
 * Ticket #666 — Zeitfilter vereinheitlichen: Z2 (Gültigkeit der Karte) auch in der Dateisuche. Alle Fälle tragen @t666.
 *
 * Kriterien des Tickets (Karte G-2 gültig, G-3 `status: veraltet` bzw. `stale_after` in der Vergangenheit, beide mit
 * demselben Wort):
 *  K1 `bloommd-wiki workspace search <wort>` liefert nur G-2, auch die Trefferzahl stimmt.
 *  K2 Gleiches gilt für den Agenten-MCP (`bloommd_search`); der `limit`-Schnitt zählt nur gültige Treffer.
 *     Das Werkzeug `workspace_search` bedient kein MCP-Server dieses Repos; es ist in `workspace-agent.test.ts` belegt.
 *  K3 Mit `--include-stale` erscheint G-3. Text- und JSON-Ausgabe tragen Status und Ablaufdatum an Treffer und Zitat,
 *     G-2 trägt keine Marke.
 *  K4 `bloommd_search` mit `includeStale`: Das Zitat eines Knotentreffers aus G-3 trägt die Kennzeichnung.
 *  K5 Eine Z2-Karte in einem Bereich mit `kein` erscheint auch mit `includeStale` nicht (Lesegrenze vor Z2).
 *  K6 Eine Datei ohne Frontmatter wird wie bisher gefunden.
 *
 * Keine Klickoberfläche, kein Server: Die Fälle laufen über `bloommd-wiki workspace search` und den MCP-Server
 * (`agent mcp --vault`) gegen einen Temp-Vault (Muster `suche-lesegrenze-t668.spec.ts`); jeder Fall legt seine Daten selbst
 * an und räumt sie weg. Der Agentenschlüssel kommt wie im Betrieb aus `BLOOMMD_AGENT_KEY`.
 */
import { expect, test } from "@playwright/test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { WIKI_CLI } from "./learnings-w0-paths";

const WORD = "Zeitwort";
const MARK = "[veraltet · abgelaufen seit 2020-01-01]";
const map = (title: string, front = "") => `${front}# ${title} <!-- bloommd:id=root01 -->\n\n## ${title} <!-- bloommd:id=n01 -->\n\nText ${WORD} ${title}\n`;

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

interface Hit {
  path: string;
  kind: string;
  status?: string;
  stale_after?: string;
  review_by?: string;
  expired?: boolean;
  citation?: { source: string; stale?: { status?: string; expired?: boolean; review_by?: string; replaced_by?: string } };
}

/** Ein MCP-Aufruf `bloommd_search` an `agent mcp --vault <v>`; liefert Fehlerflag und Treffer. */
function mcpSearch(v: string, key: string, args: Record<string, unknown>): { isError: boolean; text: string; hits: Hit[] } {
  const env: NodeJS.ProcessEnv = { ...process.env, BLOOMMD_AGENT_KEY: key };
  const lines = [
    { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "t666", version: "1" } } },
    { jsonrpc: "2.0", method: "notifications/initialized" },
    { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "bloommd_search", arguments: { ...args, target: "vault" } } },
  ].map((line) => JSON.stringify(line)).join("\n");
  const run = spawnSync("bun", [WIKI_CLI, "agent", "mcp", "--vault", v, "--name", "T666"], { encoding: "utf8", input: `${lines}\n`, timeout: 30_000, env });
  const answer = run.stdout.split("\n").filter(Boolean).map((l) => JSON.parse(l) as { id?: number; result?: { isError?: boolean; content: { text: string }[] } }).find((m) => m.id === 2);
  expect(answer, run.stdout + run.stderr).toBeDefined();
  const text = answer!.result!.content[0]?.text ?? "";
  const isError = answer!.result!.isError ?? false;
  return { isError, text, hits: isError ? [] : (JSON.parse(text) as { hits: Hit[] }).hits };
}

/**
 * Temp-Vault: Bereich A `Learnings/Offen` mit G-2 (gültig), G-3 (veraltet, `stale_after` 2020), G-5 (nur abgelaufen, `review_by`),
 * `Ohne.md` (kein Frontmatter); Bereich B `Learnings/Aaa-Privat` mit G-4 (Z2) und G-6 (gültig); Agent `T666` hat für B `kein`.
 */
function vault(): { dir: string; v: string; key: string } {
  const dir = mkdtempSync(path.join(tmpdir(), "bloommd-e2e-t666-"));
  const v = path.join(dir, "vault");
  mkdirSync(path.join(v, "Learnings/Offen"), { recursive: true });
  mkdirSync(path.join(v, "Learnings/Aaa-Privat"), { recursive: true });
  writeFileSync(path.join(v, "Learnings/Offen/G-2.md"), map("G-2", "---\nstatus: bestätigt\nstale_after: 2099-01-01\n---\n"));
  writeFileSync(path.join(v, "Learnings/Offen/G-3.md"), map("G-3", "---\nstatus: veraltet\nstale_after: 2020-01-01\n---\n"));
  writeFileSync(path.join(v, "Learnings/Offen/G-5.md"), map("G-5", "---\nreview_by: 2020-01-01\n---\n"));
  writeFileSync(path.join(v, "Learnings/Offen/Ohne.md"), `# Ohne Frontmatter\n\nText ${WORD} ohne\n`);
  writeFileSync(path.join(v, "Learnings/Aaa-Privat/G-4.md"), map("G-4", "---\nstatus: veraltet\nstale_after: 2020-01-01\n---\n"));
  writeFileSync(path.join(v, "Learnings/Aaa-Privat/G-6.md"), map("G-6"));
  const setup = ok(cli(["agent", "setup", v, "--agent", "T666", "--access", "read", "--area", "Learnings/Aaa-Privat=kein"]));
  return { dir, v, key: (JSON.parse(setup.stdout) as { schluessel: string }).schluessel };
}

function withVault(body: (v: ReturnType<typeof vault>) => void) {
  const made = vault();
  try {
    body(made);
  } finally {
    rmSync(made.dir, { recursive: true, force: true });
  }
}

const names = (hits: Array<{ path: string }>) => [...new Set(hits.map((hit) => path.basename(hit.path)))].sort();

test.describe("Zeitfilter Z2 in der Dateisuche und im Zitat", () => {
  test("@t666 K1 CLI workspace search: nur gültige Karten, die Trefferzahl stimmt", () => {
    withVault(({ v }) => {
      const json = JSON.parse(ok(cli(["workspace", "search", WORD, v, "--format", "json"])).stdout) as Hit[];
      expect(names(json)).toEqual(["G-2.md", "G-6.md", "Ohne.md"]);
      const text = ok(cli(["workspace", "search", WORD, v])).stdout;
      expect(text).toContain("3 Treffer");
      for (const stale of ["G-3.md", "G-4.md", "G-5.md", "[veraltet"]) expect(text).not.toContain(stale);
    });
  });

  test("@t666 K2 MCP bloommd_search: nur gültige Treffer; limit zählt nur gültige", () => {
    withVault(({ v, key }) => {
      const all = mcpSearch(v, key, { query: WORD });
      expect(all.isError).toBe(false);
      expect(names(all.hits)).toEqual(["G-2.md", "Ohne.md"]);
      // G-3 und G-5 stehen in der Liste vor `Ohne.md`: zählten sie mit, bliebe beim limit 2 nur ein gültiger Treffer.
      const cut = mcpSearch(v, key, { query: WORD, limit: 2 });
      expect(names(cut.hits)).toEqual(["G-2.md", "Ohne.md"]);
      expect(cut.hits.every((hit) => hit.expired !== true && hit.status !== "veraltet")).toBe(true);
      const files = ok(cli(["workspace", "search", WORD, v, "--format", "json", "--in", "Learnings/Offen"])).stdout;
      expect(names(JSON.parse(files) as Hit[])).toEqual(["G-2.md", "Ohne.md"]);
    });
  });

  test("@t666 K3 --include-stale: Z2-Karten kommen gekennzeichnet in Text und JSON, G-2 ohne Marke", () => {
    withVault(({ v }) => {
      const text = ok(cli(["workspace", "search", WORD, v, "--include-stale"])).stdout;
      expect(text).toContain("6 Treffer");
      const lines = text.split("\n");
      const g3 = lines.findIndex((line) => line.includes("G-3.md") && !line.includes("Zitat"));
      expect(lines[g3]).toContain(MARK);
      expect(lines.slice(g3, g3 + 4).find((line) => line.includes("Zitat:"))).toContain(MARK);
      const g5 = lines.find((line) => line.includes("G-5.md") && !line.includes("Zitat"))!;
      expect(g5).toContain("[veraltet · abgelaufen seit 2020-01-01]");
      for (const valid of ["G-2.md", "G-6.md", "Ohne.md"]) {
        const index = lines.findIndex((line) => line.includes(valid) && !line.includes("Zitat"));
        expect(lines.slice(index, index + 3).join("\n")).not.toContain("[veraltet");
      }
      const json = JSON.parse(ok(cli(["workspace", "search", WORD, v, "--include-stale", "--format", "json"])).stdout) as Array<Hit & { citation: NonNullable<Hit["citation"]> }>;
      const byName = (name: string) => json.find((hit) => hit.path.endsWith(name))!;
      expect(byName("G-3.md")).toMatchObject({ status: "veraltet", stale_after: "2020-01-01", review_by: "2020-01-01", expired: true });
      expect(byName("G-3.md").citation.stale).toMatchObject({ status: "veraltet", review_by: "2020-01-01", expired: true });
      expect(byName("G-5.md")).toMatchObject({ review_by: "2020-01-01", expired: true });
      for (const valid of ["G-2.md", "G-6.md", "Ohne.md"]) {
        expect(byName(valid).status).toBeUndefined();
        expect(byName(valid).expired).toBeUndefined();
        expect(byName(valid).citation.stale).toBeUndefined();
      }
    });
  });

  test("@t666 K4 bloommd_search mit includeStale: das Zitat eines Knotentreffers aus G-3 trägt die Kennzeichnung", () => {
    withVault(({ v, key }) => {
      const { hits } = mcpSearch(v, key, { query: WORD, includeStale: true });
      expect(names(hits)).toEqual(["G-2.md", "G-3.md", "G-5.md", "Ohne.md"]);
      const g3 = hits.filter((hit) => hit.path.endsWith("G-3.md") && hit.kind === "node");
      expect(g3.length).toBeGreaterThan(0);
      for (const hit of g3) expect(hit.citation?.stale).toMatchObject({ status: "veraltet", review_by: "2020-01-01", expired: true });
      for (const hit of hits.filter((entry) => entry.path.endsWith("G-2.md") && entry.kind === "node")) {
        expect(hit.citation).toBeDefined();
        expect(hit.citation?.stale).toBeUndefined();
      }
    });
  });

  test("@t666 K5 Z2-Karte in einem Bereich mit kein erscheint auch mit includeStale nicht", () => {
    withVault(({ v, key }) => {
      const mcp = mcpSearch(v, key, { query: WORD, includeStale: true });
      const files = ok(cli(["workspace", "search", WORD, v, "--include-stale", "--format", "json"], key)).stdout;
      const text = ok(cli(["workspace", "search", WORD, v, "--include-stale"], key)).stdout;
      for (const answer of [mcp.text, files, text]) for (const leak of ["Aaa-Privat", "G-4", "G-6"]) expect(answer).not.toContain(leak);
      expect(names(JSON.parse(files) as Hit[])).toEqual(["G-2.md", "G-3.md", "G-5.md", "Ohne.md"]);
      expect(text).toContain("4 Treffer");
      // Gegenprobe: der Mensch (ohne Schlüssel) sieht G-4 mit includeStale gekennzeichnet.
      const person = ok(cli(["workspace", "search", WORD, v, "--include-stale", "--format", "json"])).stdout;
      expect(names(JSON.parse(person) as Hit[])).toContain("G-4.md");
    });
  });

  test("@t666 K6 Datei ohne Frontmatter wird wie bisher gefunden, auch ohne Marke", () => {
    withVault(({ v }) => {
      const hits = JSON.parse(ok(cli(["workspace", "search", "Ohne Frontmatter", v, "--format", "json"])).stdout) as Hit[];
      expect(names(hits)).toEqual(["Ohne.md"]);
      expect(hits[0]!.status).toBeUndefined();
      expect(ok(cli(["workspace", "search", "Ohne Frontmatter", v])).stdout).toContain("Learnings/Offen/Ohne.md");
    });
  });
});
