/**
 * Ticket #805 (W12-15) — die semantische Seite im Cloud-Modus: `bloommd-wiki agent search --mode semantic|hybrid --cloud …` (CLI) und
 * `bloommd_search` mit `mode` (MCP, `agent mcp --cloud …`). Alle Fälle tragen @t805.
 *
 * Kriterien des Tickets (hier belegt: CLI und MCP über HTTP gegen einen Stand-in-Server; die echte Route mit Postgres, Rechten,
 * Schalter und Embedding-Dienst belegt `tests/integration/semantic-route-db.integration.test.ts`):
 *  K1 Schalter an: `hybrid` liefert Treffer mit `rang` und `gefunden_durch`; über MCP liefert `semantic` Treffer mit Zitat (Quelle,
 *     Abschnitt, Version, Auszug) und ohne Hinweis „semantisch nicht verfügbar“.
 *  K2 Schalter aus oder Dienst nicht erreichbar bzw. kaputte Antwort: `hybrid` liefert die lexikalischen Treffer, `semantic` eine
 *     leere Liste, beide mit dem Hinweis; kein Absturz (Exit 0) und kein Fragetext in der Fehlerausgabe.
 *  K3 `mode` keyword (Standard) liefert unverändert dasselbe wie vorher und fragt die semantische Route gar nicht.
 *
 * Keine Klickoberfläche (Muster `hybrid-suche-t695.spec.ts`): CLI und MCP-Server als Prozesse, der Server ist ein Bun-Skript
 * (`fixtures/semantic-cloud-t805.ts`), das die Dokumentrouten und die Route `semantic-search` in vier Zuständen bedient. Jeder Lauf
 * startet ihn neu und räumt ihn weg.
 */
import { expect, test } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { WIKI_CLI } from "./learnings-w0-paths";

const here = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE = path.join(here, "fixtures", "semantic-cloud-t805.ts");
const WORD = "Schlüsselwort";
const QUESTION = "Wer bezahlt meine Bahnfahrt zum Kunden?";
const HINT = "semantisch nicht verfügbar";
/** #821: eine ausformulierte Frage ohne Treffer bekommt zusätzlich den Stichwort-Hinweis, der alte bleibt davor stehen. */
const HINT_QUESTION = `${HINT} · Mit Stichwörtern suchen (2–3 Wörter, keine ganze Frage)`;
const BAHN = "Learnings › coder – Bahn.md";
const REISE = "Learnings › coder – Reisekosten.md";
const NUR_WORT = "Learnings › coder – Nur Wort.md";

interface Run {
  code: number;
  stdout: string;
  stderr: string;
}

interface Stand {
  url: string;
  home: string;
  setState: (state: "on" | "off" | "down" | "garbage") => Promise<void>;
  calls: () => Promise<string[]>;
}

/** Startet den Stand-in-Server, gibt `body` seinen Stand und räumt danach alles weg. */
async function withServer(body: (stand: Stand) => Promise<void>) {
  const home = mkdtempSync(path.join(tmpdir(), "bloommd-e2e-t805-"));
  const server: ChildProcess = spawn("bun", [FIXTURE], { stdio: ["ignore", "pipe", "pipe"] });
  try {
    const port = await new Promise<number>((resolve, reject) => {
      let seen = "";
      const timer = setTimeout(() => reject(new Error(`Stand-in-Server startet nicht: ${seen}`)), 30_000);
      server.stdout!.on("data", (chunk: Buffer) => {
        seen += chunk.toString();
        const match = /PORT=(\d+)/.exec(seen);
        if (match) {
          clearTimeout(timer);
          resolve(Number(match[1]));
        }
      });
      server.stderr!.on("data", (chunk: Buffer) => (seen += chunk.toString()));
      server.on("exit", () => reject(new Error(`Stand-in-Server beendet: ${seen}`)));
    });
    const url = `http://127.0.0.1:${port}`;
    await body({
      url,
      home,
      setState: async (state) => void (await fetch(`${url}/__state`, { method: "POST", body: JSON.stringify({ state }) })),
      calls: async () => ((await (await fetch(`${url}/__calls`)).json()) as { calls: string[] }).calls,
    });
  } finally {
    server.kill();
    rmSync(home, { recursive: true, force: true });
  }
}

function env(home: string): NodeJS.ProcessEnv {
  const result: NodeJS.ProcessEnv = { ...process.env, HOME: home, BLOOMMD_TOKEN: "e2e-agent-token" };
  delete result.BLOOMMD_AGENT_KEY;
  return result;
}

/** Ein Prozess, asynchron: der Stand-in-Server läuft im selben Test und muss währenddessen antworten. */
function exec(args: string[], home: string, input?: string): Promise<Run> {
  return new Promise((resolve, reject) => {
    const child = spawn("bun", [WIKI_CLI, ...args], { env: env(home), stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => (child.kill(), reject(new Error(`Zeitüberschreitung: ${args.join(" ")}`))), 60_000);
    child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString()));
    child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
    child.on("close", (code) => (clearTimeout(timer), resolve({ code: code ?? -1, stdout, stderr })));
    child.stdin.end(input ?? "");
  });
}

const cli = (stand: Stand, text: string, ...more: string[]) => exec(["agent", "search", text, "--cloud", stand.url, "--workspace", "w1", "--name", "T805", ...more], stand.home);

interface CliAnswer {
  treffer: Array<{ pfad: string; rang?: number; gefunden_durch?: string; auszug: string }>;
  anzahl: number;
  mode?: string;
  hinweis?: string;
}

interface McpAnswer {
  isError: boolean;
  json: {
    query: string;
    mode?: string;
    hint?: string;
    hits: Array<{ path: string; rank?: number; foundBy?: string; citation?: { source: string; section: { heading: string; nodeId: string }; version: string; chunkNo: number; excerpt: string } }>;
  };
  text: string;
}

/** Mehrere `bloommd_search`-Aufrufe in einer Sitzung des MCP-Servers `agent mcp --cloud`. */
async function mcpSearch(stand: Stand, calls: Array<Record<string, unknown>>): Promise<McpAnswer[]> {
  const lines = [
    { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "t805", version: "1" } } },
    { jsonrpc: "2.0", method: "notifications/initialized" },
    ...calls.map((args, index) => ({ jsonrpc: "2.0", id: index + 2, method: "tools/call", params: { name: "bloommd_search", arguments: { ...args, target: "cloud" } } })),
  ]
    .map((line) => JSON.stringify(line))
    .join("\n");
  const run = await exec(["agent", "mcp", "--cloud", stand.url, "--workspace", "w1", "--name", "T805"], stand.home, `${lines}\n`);
  const messages = run.stdout.split("\n").filter(Boolean).map((line) => JSON.parse(line) as { id?: number; result?: { isError?: boolean; content: Array<{ text: string }> } });
  return calls.map((_, index) => {
    const answer = messages.find((message) => message.id === index + 2);
    expect(answer, run.stdout + run.stderr).toBeDefined();
    const text = answer!.result!.content[0]!.text;
    return { isError: answer!.result!.isError ?? false, text, json: JSON.parse(text) as McpAnswer["json"] };
  });
}

test.describe("semantische Seite im Cloud-Modus (agent search und bloommd_search)", () => {
  test("@t805 K1 CLI: Schalter an — hybrid liefert Treffer mit rang und gefunden_durch, semantic nur die semantischen, beide ohne Hinweis", async () => {
    await withServer(async (stand) => {
      const hybrid = await cli(stand, WORD, "--mode", "hybrid");
      expect(hybrid.code, hybrid.stdout + hybrid.stderr).toBe(0);
      const answer = JSON.parse(hybrid.stdout) as CliAnswer;
      expect(answer.hinweis).toBeUndefined();
      expect(answer.mode).toBe("hybrid");
      expect(answer.treffer.map((hit) => [hit.pfad, hit.rang, hit.gefunden_durch])).toEqual([
        [REISE, 1, "beides"],
        [BAHN, 2, "semantisch"],
        [NUR_WORT, 3, "lexikalisch"],
      ]);
      expect(answer.treffer.find((hit) => hit.pfad === BAHN)!.auszug).toContain("Bahnfahrten zahlt die Buchhaltung");

      const semantic = JSON.parse((await cli(stand, QUESTION, "--mode", "semantic")).stdout) as CliAnswer;
      expect(semantic.hinweis).toBeUndefined();
      expect(semantic.treffer.map((hit) => [hit.pfad, hit.gefunden_durch])).toEqual([
        [BAHN, "semantisch"],
        [REISE, "semantisch"],
      ]);
      expect(await stand.calls()).toEqual([WORD, QUESTION]);
    });
  });

  test("@t805 K1 MCP: Schalter an — mode semantic liefert Treffer mit Zitat und ohne Hinweis, mode hybrid führt beide Listen zusammen", async () => {
    await withServer(async (stand) => {
      const [semantic, hybrid] = await mcpSearch(stand, [{ query: QUESTION, mode: "semantic" }, { query: WORD, mode: "hybrid" }]);
      expect(semantic!.isError, semantic!.text).toBe(false);
      expect(semantic!.json.hint).toBeUndefined();
      expect(semantic!.json.mode).toBe("semantic");
      expect(semantic!.json.hits.map((hit) => [hit.path, hit.rank, hit.foundBy])).toEqual([
        [BAHN, 1, "semantisch"],
        [REISE, 2, "semantisch"],
      ]);
      expect(semantic!.json.hits[0]!.citation).toEqual({ source: BAHN, section: { heading: "Regel", nodeId: "n1" }, version: "3", chunkNo: 0, excerpt: "Bahnfahrten zahlt die Buchhaltung nach Beleg." });
      expect(semantic!.text).not.toMatch(/similarity|score|contentHash/i);

      expect(hybrid!.json.hint).toBeUndefined();
      expect(hybrid!.json.hits[0]).toMatchObject({ path: REISE, rank: 1, foundBy: "beides" });
      expect(hybrid!.json.hits[0]!.citation).toBeDefined();
    });
  });

  for (const state of ["off", "down", "garbage"] as const) {
    test(`@t805 K2 CLI und MCP: Schalter aus bzw. Dienst weg (${state}) — hybrid liefert die lexikalischen Treffer, semantic eine leere Liste, beide mit Hinweis; kein Absturz, keine Frage in der Fehlerausgabe`, async () => {
      await withServer(async (stand) => {
        const keyword = JSON.parse((await cli(stand, WORD)).stdout) as CliAnswer;
        await stand.setState(state);

        const hybrid = await cli(stand, WORD, "--mode", "hybrid");
        expect(hybrid.code, hybrid.stdout + hybrid.stderr).toBe(0);
        const hybridAnswer = JSON.parse(hybrid.stdout) as CliAnswer;
        expect(hybridAnswer.hinweis).toBe(HINT);
        expect(hybridAnswer.treffer.map((hit) => hit.pfad).sort()).toEqual(keyword.treffer.map((hit) => hit.pfad).sort());
        const semantic = await cli(stand, QUESTION, "--mode", "semantic");
        expect(semantic.code, semantic.stdout + semantic.stderr).toBe(0);
        expect(JSON.parse(semantic.stdout)).toMatchObject({ treffer: [], anzahl: 0, mode: "semantic", hinweis: HINT_QUESTION });
        expect(hybrid.stderr + semantic.stderr).not.toContain(QUESTION);
        expect(hybrid.stderr + semantic.stderr).not.toContain(WORD);

        const [mcpKeyword, mcpHybrid, mcpSemantic] = await mcpSearch(stand, [{ query: WORD }, { query: WORD, mode: "hybrid" }, { query: QUESTION, mode: "semantic" }]);
        expect(mcpHybrid!.isError, mcpHybrid!.text).toBe(false);
        expect(mcpHybrid!.json).toEqual({ ...mcpKeyword!.json, mode: "hybrid", hint: HINT });
        expect(mcpSemantic!.json).toEqual({ query: QUESTION, mode: "semantic", hits: [], hint: HINT_QUESTION });
      });
    });
  }

  test("@t805 K3 CLI und MCP: mode keyword (Standard) liefert dasselbe wie vorher, ohne neuen Schlüssel und ohne Aufruf der semantischen Route", async () => {
    await withServer(async (stand) => {
      const plain = await cli(stand, WORD);
      expect(plain.code, plain.stdout + plain.stderr).toBe(0);
      expect(Object.keys(JSON.parse(plain.stdout) as object)).toEqual(["treffer", "anzahl", "gesamt", "limit"]);
      expect((await cli(stand, WORD, "--mode", "keyword")).stdout).toBe(plain.stdout);

      const [absent, keyword] = await mcpSearch(stand, [{ query: WORD }, { query: WORD, mode: "keyword" }]);
      expect(keyword!.text).toBe(absent!.text);
      expect(Object.keys(absent!.json)).toEqual(["query", "hits"]);
      expect(await stand.calls()).toEqual([]);
    });
  });
});
