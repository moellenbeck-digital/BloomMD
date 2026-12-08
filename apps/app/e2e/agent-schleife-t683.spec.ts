/**
 * Ticket #683 — Agent-Schleife mit Rechteprüfung je Schritt. Alle Fälle tragen @t683.
 *
 * Kriterien des Tickets:
 *  K1 Im selben MCP-Prozess eine Schleife `loop=A` beginnen: Schritt 1 liefert Treffer aus Bereich P. Dann P per `agent setup`
 *     entziehen: Schritt 2 mit `loop=A` wird mit „Rechte widerrufen“ abgewiesen, ohne Treffer und Auszug (auch nicht aus anderen Bereichen).
 *  K2 Rechte wiederherstellen: ein weiterer Schritt mit `loop=A` bleibt abgewiesen; eine neue Schleife `loop=B` liefert wieder Treffer
 *     im Rahmen der aktuellen Rechte.
 *  K3 Der Schlüssel des Agenten wird ersetzt, während die Schleife offen ist: der nächste Schritt wird abgewiesen (Z1).
 *  K4 Mit `loop=C` liefern 5 Schritte Ergebnisse, der 6. wird mit „Höchstzahl erreicht“ abgewiesen und liefert keine Treffer.
 *
 * „Derselbe Prozess“: Es läuft EIN `agent mcp --vault`-Server (stdio) je Fall und wird zwischen den Schritten nicht neu gestartet.
 * Die Rechte ändert `agent setup` von außen, während er läuft — wie im Betrieb. Keine Klickoberfläche; das Testsystem läuft im Dateimodus.
 *
 * Nicht geprüft: Cloud und Ablauf einer Delegation (Integrationstest `tests/integration/agent-loop-db.integration.test.ts`; der
 * Dateimodus kennt keinen Ablaufzeitpunkt am Agentenschlüssel, docs/SUCHE-UND-RAG-PILOT.md S13).
 */
import { expect, test } from "@playwright/test";
import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { WIKI_CLI } from "./learnings-w0-paths";

const SECRET = "Quarkstrudel";
const COMMON = "Gemeinwort";
const LEAKS = ["Aaa-Privat", "Geheim", "Weiter", "Gehaltsliste", SECRET];
const map = (title: string, text: string) => `# ${title} <!-- bloommd:id=root01 -->\n\n## ${text} <!-- bloommd:id=n01 -->\n\nVorspann.\nHier steht ${COMMON} mitten im Satz von ${text}, damit ein Auszug entsteht.\n`;

function cli(args: string[]): { code: number; stdout: string; stderr: string } {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.BLOOMMD_AGENT_KEY;
  const result = spawnSync("bun", [WIKI_CLI, ...args], { encoding: "utf8", env, timeout: 60_000 });
  if (result.error) throw result.error;
  expect(result.status, result.stdout + result.stderr).toBe(0);
  return { code: 0, stdout: result.stdout, stderr: result.stderr };
}

/** Ein laufender MCP-Server eines Akteurs; `call` schickt eine Anfrage und wartet auf die Antwort mit derselben id. */
class Server {
  private child: ChildProcessWithoutNullStreams;
  private nextId = 2;
  private waiting = new Map<number, (message: { result?: { isError?: boolean; content: { text: string }[] } }) => void>();
  private ready: Promise<void>;

  constructor(vaultDir: string, name: string, key: string) {
    this.child = spawn("bun", [WIKI_CLI, "agent", "mcp", "--vault", vaultDir, "--name", name], { env: { ...process.env, BLOOMMD_AGENT_KEY: key } });
    createInterface({ input: this.child.stdout }).on("line", (line) => {
      try {
        const message = JSON.parse(line) as { id?: number; result?: { isError?: boolean; content: { text: string }[] } };
        if (message.id !== undefined) this.waiting.get(message.id)?.(message);
      } catch {
        /* not a JSON-RPC line */
      }
    });
    this.ready = new Promise((resolve) => {
      this.waiting.set(1, () => resolve());
      this.send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "t683", version: "1" } } });
      this.send({ jsonrpc: "2.0", method: "notifications/initialized" });
    });
  }

  private send(message: unknown) {
    this.child.stdin.write(`${JSON.stringify(message)}\n`);
  }

  async call(tool: string, args: Record<string, unknown>): Promise<{ isError: boolean; text: string }> {
    await this.ready;
    const id = this.nextId++;
    const answer = new Promise<{ result?: { isError?: boolean; content: { text: string }[] } }>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`${tool}: keine Antwort in 30 s`)), 30_000);
      this.waiting.set(id, (message) => {
        clearTimeout(timer);
        resolve(message);
      });
    });
    this.send({ jsonrpc: "2.0", id, method: "tools/call", params: { name: tool, arguments: { ...args, target: "vault" } } });
    const message = await answer;
    return { isError: message.result?.isError ?? false, text: message.result?.content[0]?.text ?? "" };
  }

  close() {
    this.child.stdin.end();
    this.child.kill();
  }
}

type Hit = { path: string; citation?: { source: string; version: string; section: { heading: string; nodeId: string }; excerpt: string } };
const hitsOf = (text: string) => (JSON.parse(text) as { hits: Hit[] }).hits;

interface Setup {
  dir: string;
  v: string;
  keys: { Alfa: string; Beta: string };
  /** Die gestarteten Server; `withVaults` beendet sie in `finally`. */
  servers: Server[];
  /** Startet den laufenden Server eines Akteurs (läuft bis zum Ende des Falls). */
  start: (name: "Alfa" | "Beta") => Server;
}

/** Temp-Vault: Bereich `Learnings/Offen` (alle lesen), `Learnings/Aaa-Privat` (nur Alfa; mit `withPrivate`). Alfa liest beides, Beta hat `kein` für Aaa-Privat. */
function vault(withPrivate: boolean): Setup {
  const dir = mkdtempSync(path.join(tmpdir(), "bloommd-e2e-t683-"));
  const v = path.join(dir, "vault");
  mkdirSync(path.join(v, "Learnings/Offen"), { recursive: true });
  writeFileSync(path.join(v, "Learnings/Offen/Eins.md"), map("Eins", "Abschnitt eins"));
  writeFileSync(path.join(v, "Learnings/Offen/Zwei.md"), map("Zwei", "Abschnitt zwei"));
  if (withPrivate) {
    mkdirSync(path.join(v, "Learnings/Aaa-Privat"), { recursive: true });
    writeFileSync(path.join(v, "Learnings/Aaa-Privat/Geheim.md"), map("Geheim", `Gehaltsliste ${SECRET}`));
    writeFileSync(path.join(v, "Learnings/Aaa-Privat/Weiter.md"), map("Weiter", "Weitere Gehaltsliste"));
  }
  const key = (name: string, area: string) =>
    (JSON.parse(cli(["agent", "setup", v, "--agent", name, "--access", "read", "--area", `Learnings/Aaa-Privat=${area}`]).stdout) as { schluessel: string }).schluessel;
  const keys = { Alfa: key("Alfa", "read"), Beta: key("Beta", "kein") };
  const servers: Server[] = [];
  return {
    dir,
    v,
    keys,
    servers,
    start: (name) => {
      const server = new Server(v, name, keys[name]);
      servers.push(server);
      return server;
    },
  };
}

/** Vault aufbauen, `body` ausführen, alle Server beenden und den Vault wegräumen. */
async function withVault(body: (setup: Setup) => Promise<void>) {
  const setup = vault(true);
  try {
    await body(setup);
  } finally {
    for (const server of setup.servers) server.close();
    rmSync(setup.dir, { recursive: true, force: true });
  }
}

const REVOKED = "Schleife abgebrochen: Rechte widerrufen";
const SETUP_ALFA = (v: string, privat: "read" | "kein", extra: string[] = []) => ["agent", "setup", v, "--agent", "Alfa", "--access", "read", "--area", `Learnings/Aaa-Privat=${privat}`, ...extra];

test.describe("Agent-Schleife mit Rechteprüfung je Schritt", () => {
  // Server und CLI-Aufrufe je Fall (bun-Start): mehr als die 30 s der Vorgabe.
  test.setTimeout(120_000);

  test("@t683 K1 Widerruf mitten in der Schleife: Schritt 2 wird abgewiesen, ohne Treffer und Auszug", async () => {
    await withVault(async (setup) => {
      const alfa = setup.start("Alfa");
      const step1 = await alfa.call("bloommd_search", { query: SECRET, loop: "A" });
      expect(step1.isError).toBe(false);
      expect(hitsOf(step1.text).some((hit) => hit.citation?.source === "Learnings/Aaa-Privat/Geheim.md")).toBe(true);

      cli(SETUP_ALFA(setup.v, "kein"));
      for (const [tool, args] of [
        ["bloommd_search", { query: SECRET }],
        ["bloommd_search", { query: COMMON }],
        ["bloommd_get_map", { path: "Learnings/Offen/Eins.md" }],
      ] as const) {
        const refused = await alfa.call(tool, { ...args, loop: "A" });
        expect(refused).toEqual({ isError: true, text: REVOKED });
        for (const leak of [...LEAKS, "Offen", "Eins", COMMON]) expect(refused.text).not.toContain(leak);
      }
    });
  });

  test("@t683 K2 Rechte zurück: loop=A bleibt abgewiesen, eine neue Schleife loop=B liefert Treffer im Rahmen der aktuellen Rechte", async () => {
    await withVault(async (setup) => {
      const alfa = setup.start("Alfa");
      expect((await alfa.call("bloommd_search", { query: SECRET, loop: "A" })).isError).toBe(false);
      cli(SETUP_ALFA(setup.v, "kein"));
      expect((await alfa.call("bloommd_search", { query: SECRET, loop: "A" })).text).toBe(REVOKED);

      cli(SETUP_ALFA(setup.v, "read"));
      expect(await alfa.call("bloommd_search", { query: SECRET, loop: "A" })).toEqual({ isError: true, text: REVOKED });
      const loopB = await alfa.call("bloommd_search", { query: SECRET, loop: "B" });
      expect(loopB.isError).toBe(false);
      expect(hitsOf(loopB.text).some((hit) => hit.citation?.source === "Learnings/Aaa-Privat/Geheim.md")).toBe(true);

      // B hält sich an die Rechte von jetzt: Bereich wieder entzogen, B endet auch, ohne dass A oder die Anfrage ohne loop etwas anderes sagen.
      cli(SETUP_ALFA(setup.v, "kein"));
      expect((await alfa.call("bloommd_search", { query: SECRET, loop: "B" })).text).toBe(REVOKED);
      expect(hitsOf((await alfa.call("bloommd_search", { query: SECRET })).text)).toEqual([]);
    });
  });

  test("@t683 K3 Schlüssel ersetzt, während die Schleife offen ist: der nächste Schritt wird abgewiesen", async () => {
    await withVault(async (setup) => {
      const alfa = setup.start("Alfa");
      expect((await alfa.call("bloommd_search", { query: COMMON, loop: "A" })).isError).toBe(false);
      cli(SETUP_ALFA(setup.v, "read", ["--neuer-schluessel"]));
      const refused = await alfa.call("bloommd_search", { query: COMMON, loop: "A" });
      expect(refused).toEqual({ isError: true, text: REVOKED });
      for (const leak of LEAKS) expect(refused.text).not.toContain(leak);
      // Auch eine neue Schleife mit dem alten Schlüssel beginnt nicht.
      expect((await alfa.call("bloommd_search", { query: COMMON, loop: "N" })).text).toBe(REVOKED);
    });
  });

  test("@t683 K4 Höchstzahl: 5 Schritte liefern Ergebnisse, der 6. wird abgewiesen und liefert keine Treffer", async () => {
    await withVault(async (setup) => {
      const alfa = setup.start("Alfa");
      for (let i = 1; i <= 5; i++) {
        const step = await alfa.call("bloommd_search", { query: COMMON, loop: "C" });
        expect(step.isError, `Schritt ${i}`).toBe(false);
        expect(hitsOf(step.text).length).toBeGreaterThan(0);
      }
      const sixth = await alfa.call("bloommd_search", { query: COMMON, loop: "C" });
      expect(sixth).toEqual({ isError: true, text: "Schleife abgebrochen: Höchstzahl erreicht" });
      for (const leak of [...LEAKS, "Offen", COMMON]) expect(sixth.text).not.toContain(leak);
      // Der Zähler gilt je Schleife; ohne loop bleibt alles wie bisher.
      expect((await alfa.call("bloommd_search", { query: COMMON, loop: "D" })).isError).toBe(false);
      expect((await alfa.call("bloommd_search", { query: COMMON })).isError).toBe(false);
    });
  });
});
