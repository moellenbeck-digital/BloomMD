/**
 * Ticket #682 — Cache- und Erinnerungsregeln der Suche. Alle Fälle tragen @t682.
 *
 * Kriterien des Tickets:
 *  K1 A sucht und bekommt ein Zitat aus Bereich P (nur A darf lesen); danach sucht B dieselbe Frage im selben Betrieb:
 *     B sieht keinen Treffer aus P, die Antwort ist die eines Vaults ohne P.
 *  K2 Ein Zitat, das A angefordert hat, bekommt B nicht: Karte und Abschnitt des Zitats öffnen sich für B nicht, die
 *     Fehlermeldung ist die einer Karte, die es nicht gibt.
 *  K3 Nach dem Widerruf (Bereich entzogen, Schlüssel ersetzt) liefert die nächste Suche und das nächste Zitat im selben
 *     laufenden Prozess nichts mehr aus der entzogenen Quelle.
 *
 * „Derselbe Prozess“: Je Akteur läuft EIN `agent mcp --vault`-Server (stdio) für den ganzen Fall, er wird zwischen den
 * Schritten nicht neu gestartet. Die Rechte ändert `agent setup` von außen, während die Server laufen — wie im Betrieb.
 * Alle Server eines Falls teilen denselben Vault. Keine Klickoberfläche; das Testsystem läuft im Dateimodus.
 *
 * Nicht geprüft: Cloud (steht im Integrationstest `tests/integration/search-cache-rules-db.integration.test.ts`; Vault und
 * Cloud teilen die Grenze von #668) und Caches von Laufzeiten außerhalb BloomMD (Restrisiko, docs/SUCHE-UND-RAG-PILOT.md 8.2).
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
      this.send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "t682", version: "1" } } });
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
  const dir = mkdtempSync(path.join(tmpdir(), "bloommd-e2e-t682-"));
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

/** Beide Vaults aufbauen, `body` ausführen, alle Server beenden und beide wegräumen. */
async function withVaults(body: (withP: Setup, withoutP: Setup) => Promise<void>) {
  const a = vault(true);
  const b = vault(false);
  try {
    await body(a, b);
  } finally {
    for (const setup of [a, b]) {
      for (const server of setup.servers) server.close();
      rmSync(setup.dir, { recursive: true, force: true });
    }
  }
}

test.describe("Cache- und Erinnerungsregeln der Suche", () => {
  // Mehrere Server und CLI-Aufrufe je Fall (bun-Start): mehr als die 30 s der Vorgabe.
  test.setTimeout(120_000);

  test("@t682 K1 A sucht und bekommt ein Zitat, danach sucht B dasselbe: B sieht nichts aus A-Quellen", async () => {
    await withVaults(async (withP, withoutP) => {
      // Alle drei Server laufen von hier an bis zum Ende des Falls.
      const alfa = withP.start("Alfa");
      const beta = withP.start("Beta");
      const baseline = withoutP.start("Beta");

      for (const args of [{ query: SECRET }, { query: COMMON }, { query: "Gehaltsliste", includeStale: true }]) {
        const first = await alfa.call("bloommd_search", args);
        expect(first.isError).toBe(false);
        if (args.query !== COMMON) expect(hitsOf(first.text).some((hit) => hit.citation?.source === "Learnings/Aaa-Privat/Geheim.md")).toBe(true);
        // Dieselbe Frage von B, danach: die Antwort eines Vaults ohne den Bereich, Zeichen für Zeichen.
        const answerB = await beta.call("bloommd_search", args);
        expect(answerB.text).toBe((await baseline.call("bloommd_search", args)).text);
        for (const leak of LEAKS) expect(JSON.stringify(hitsOf(answerB.text))).not.toContain(leak);
        for (const hit of hitsOf(answerB.text)) expect(hit.citation?.source).toMatch(/^Learnings\/Offen\//);
        // Und A danach noch einmal: die Frage von B hat A nichts weggenommen.
        expect((await alfa.call("bloommd_search", args)).text).toBe(first.text);
      }
    });
  });

  test("@t682 K2 Ein Zitat, das A angefordert hat, bekommt B nicht: Karte und Abschnitt öffnen sich für B nicht", async () => {
    await withVaults(async (withP, withoutP) => {
      const alfa = withP.start("Alfa");
      const beta = withP.start("Beta");
      const baseline = withoutP.start("Beta");

      const cited = hitsOf((await alfa.call("bloommd_search", { query: SECRET })).text).find((hit) => hit.citation)!.citation!;
      expect(cited.source).toBe("Learnings/Aaa-Privat/Geheim.md");
      // A kann seinem Zitat folgen: Version der Karte und Auszug im Abschnitt.
      const map = await alfa.call("bloommd_get_map", { path: cited.source });
      expect(map.isError).toBe(false);
      expect(JSON.parse(map.text).version).toBe(cited.version);
      const node = await alfa.call("bloommd_get_node", { path: cited.source, nodeId: cited.section.nodeId });
      expect(node.isError).toBe(false);
      expect(node.text).toContain(cited.excerpt);

      // B, mit demselben Zitat in der Hand: dieselbe Antwort wie auf eine Karte, die es nicht gibt.
      const closedMap = await beta.call("bloommd_get_map", { path: cited.source });
      const closedNode = await beta.call("bloommd_get_node", { path: cited.source, nodeId: cited.section.nodeId });
      expect(closedMap.isError).toBe(true);
      expect(closedNode.isError).toBe(true);
      expect(closedMap.text).toBe((await baseline.call("bloommd_get_map", { path: cited.source })).text);
      for (const leak of [SECRET, "Gehaltsliste", cited.excerpt]) expect(closedMap.text + closedNode.text).not.toContain(leak);
      // Und die eigene Suche von B nennt keine Quelle von A.
      expect(hitsOf((await beta.call("bloommd_search", { query: COMMON })).text).map((hit) => hit.path)).toEqual(["Learnings/Offen/Eins.md", "Learnings/Offen/Zwei.md"]);
    });
  });

  test("@t682 K3 Widerruf im selben Prozess: Bereich entzogen, die nächste Suche und das nächste Zitat liefern nichts mehr aus der Quelle", async () => {
    await withVaults(async (withP, withoutP) => {
      const alfa = withP.start("Alfa");
      const baseline = withoutP.start("Alfa");
      const cited = hitsOf((await alfa.call("bloommd_search", { query: SECRET })).text).find((hit) => hit.citation)!.citation!;
      expect((await alfa.call("bloommd_get_map", { path: cited.source })).isError).toBe(false);

      // Der Server läuft weiter; die Rechte ändert ein anderer Prozess, wie der Besitzer es täte.
      cli(["agent", "setup", withP.v, "--agent", "Alfa", "--access", "read", "--area", "Learnings/Aaa-Privat=kein"]);
      // Der Vergleich ist ein Vault ohne den Bereich, in dem Alfa ihn ebenfalls nicht lesen darf (sonst wäre die Fehlermeldung eine andere).
      cli(["agent", "setup", withoutP.v, "--agent", "Alfa", "--access", "read", "--area", "Learnings/Aaa-Privat=kein"]);
      for (const args of [{ query: SECRET }, { query: SECRET, includeStale: true }, { query: COMMON }]) {
        const after = await alfa.call("bloommd_search", args);
        for (const leak of LEAKS) expect(JSON.stringify(hitsOf(after.text))).not.toContain(leak);
        expect(after.text).toBe((await baseline.call("bloommd_search", args)).text);
      }
      const closed = await alfa.call("bloommd_get_map", { path: cited.source });
      expect(closed.isError).toBe(true);
      expect(closed.text).toBe((await baseline.call("bloommd_get_map", { path: cited.source })).text);
      expect((await alfa.call("bloommd_get_node", { path: cited.source, nodeId: cited.section.nodeId })).isError).toBe(true);
    });
  });

  test("@t682 K3b Widerruf im selben Prozess: Schlüssel ersetzt, der laufende Server mit dem alten Schlüssel liefert gar nichts mehr", async () => {
    await withVaults(async (withP) => {
      const alfa = withP.start("Alfa");
      expect(hitsOf((await alfa.call("bloommd_search", { query: COMMON })).text).length).toBeGreaterThan(0);

      cli(["agent", "setup", withP.v, "--agent", "Alfa", "--access", "read", "--area", "Learnings/Aaa-Privat=read", "--neuer-schluessel"]);
      // Der alte Schlüssel gehört zu keinem Agenten mehr: Zugriff „kein“ (fail closed), auch auf den offenen Bereich.
      for (const args of [{ query: SECRET }, { query: COMMON }]) expect(hitsOf((await alfa.call("bloommd_search", args)).text)).toEqual([]);
    });
  });
});
