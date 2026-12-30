/**
 * Ticket #1313 — CLI Cloud-Modus: `bloommd-wiki agent read` auf eine unbekannte Karte. Alle Fälle tragen @t1313.
 *
 * Nur CLI, keine Browser-Oberfläche, kein `PLAYWRIGHT_BASE_URL` nötig (Muster `wiki-proposals-t533-cli.spec.ts`; die
 * Testsystem-Config verlangt die Variable, die Spec spricht sie nie an). Jeder Fall startet die echte CLI (`bun cli.ts`) als
 * eigenen Prozess mit eigenem `HOME` und eigenem, ausdrücklich gesetztem Token; nichts aus der Umgebung des Laufs wird vererbt.
 *
 * Cloud-Gegenstelle: ein Ersatzserver auf 127.0.0.1 (Node `http`), der `GET /api/mindmaps/<Dateiname>` wie die App
 * beantwortet (200 mit Karte, 404 `{"error":"Mindmap not found."}`, 401 ohne Token). Testdaten (ein Learning
 * `Learnings › coder – …`) legt der Fall selbst an; sie liegen nur im Speicher des Ersatzservers und verschwinden mit ihm.
 *
 * K1 Cloud, unbekannte Karte `Learnings/gibt-es-nicht-000000.md`: Exit 1, `fehler` enthält „not found“, abgefragt wird
 *    der Cloud-Name `Learnings – gibt-es-nicht-000000.md`.
 * K2 Vault (Temp-Ordner), dieselbe unbekannte Karte: Exit 1, wie bisher.
 * K3 Cloud, vorhandenes Learning über `Learnings/<rolle>/<Titel>.md`: Exit 0, Inhalt kommt zurück.
 * K4 Cloud, `Schule/Physik.md`: Exit 2, „liegt nicht im Bereich“, der Server wird nie gefragt.
 *
 * Nicht geprüft: die echte App mit Postgres (hier nicht verfügbar; Lauf gegen Dev-/Testsystem folgt nach dem Dev-Release)
 * und der `wissen`-Adapter (`vertrag-test wissen`, gesondert belegt).
 */
import { expect, test } from "@playwright/test";
import { spawn } from "node:child_process";
import { createServer, type Server } from "node:http";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { WIKI_CLI } from "./learnings-w0-paths";

const TOKEN = "bloom_pat_t1313-standin";
const UNKNOWN = "Learnings/gibt-es-nicht-000000.md";
const KNOWN_CLOUD_NAME = "Learnings › coder – Lockfile festhalten t1313.md";

/** Eine Karte im Antwortformat der App (`GET /api/mindmaps/:filename`). */
const KNOWN_BODY = {
  filePath: KNOWN_CLOUD_NAME,
  frontmatter: { title: "Lockfile festhalten t1313", status: "neu", rolle: "coder" },
  nodes: {
    root: { id: "root", parentId: null, level: 1, title: "Lockfile festhalten t1313", content: "", children: ["regel"] },
    regel: { id: "regel", parentId: "root", level: 2, title: "Regel", content: "Version festhalten t1313.", children: [] },
  },
  rootId: "root",
  preamble: "",
  storage: { version: 3 },
};

interface Cli {
  code: number;
  stdout: string;
  stderr: string;
  json: Record<string, any>;
}

function run(args: string[], home: string): Promise<Cli> {
  return new Promise((resolve, reject) => {
    // Eigene, kleine Umgebung: kein Token, kein Agentenschlüssel und keine Cloud-Daten des Laufs werden vererbt.
    const env = { PATH: process.env.PATH ?? "", HOME: home, BLOOMMD_TOKEN: TOKEN };
    const child = spawn("bun", [WIKI_CLI, ...args], { env });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => child.kill("SIGKILL"), 60_000);
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("error", reject);
    child.on("close", (code) => {
      clearTimeout(timer);
      let json: Record<string, any> = {};
      try {
        json = JSON.parse(stdout.trim().split("\n")[0] ?? "{}");
      } catch {
        /* Ausgabe ohne JSON: der Fall schlägt an seinem expect fehl */
      }
      resolve({ code: code ?? -1, stdout, stderr, json });
    });
  });
}

interface StandIn {
  url: string;
  asked: string[];
  close: () => Promise<void>;
}

async function standIn(): Promise<StandIn> {
  const asked: string[] = [];
  const server: Server = createServer((req, res) => {
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (req.headers.authorization !== `Bearer ${TOKEN}`) return send(401, { error: "Unauthorized." });
    const prefix = "/api/mindmaps/";
    if (req.method !== "GET" || !url.pathname.startsWith(prefix)) return send(404, { error: "Not found." });
    const name = decodeURIComponent(url.pathname.slice(prefix.length));
    asked.push(name);
    if (name === KNOWN_CLOUD_NAME) return send(200, KNOWN_BODY);
    return send(404, { error: "Mindmap not found." });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${port}`, asked, close: () => new Promise<void>((resolve) => server.close(() => resolve())) };
}

let home = "";
let cloud: StandIn;

test.beforeEach(async () => {
  home = mkdtempSync(path.join(tmpdir(), "bloommd-e2e-t1313-"));
  cloud = await standIn();
});

test.afterEach(async () => {
  await cloud.close();
  rmSync(home, { recursive: true, force: true });
});

test.describe("@t1313 CLI Cloud-Modus: agent read auf eine unbekannte Karte", () => {
  test("@t1313 K1 Cloud, unbekannte Karte: Exit 1, fehler enthält „not found“", async () => {
    const result = await run(["agent", "read", UNKNOWN, "--cloud", cloud.url], home);
    expect(result.code, `${result.stdout}${result.stderr}`).toBe(1);
    expect(result.json.fehler).toContain("not found");
    expect(result.json.fehler).toBe('Map "Learnings – gibt-es-nicht-000000.md" not found.');
    expect(result.json.inhalt).toBeUndefined();
    expect(cloud.asked).toEqual(["Learnings – gibt-es-nicht-000000.md"]);
  });

  test("@t1313 K2 Vault, dieselbe unbekannte Karte: Exit 1 wie bisher", async () => {
    const vault = path.join(home, "vault");
    mkdirSync(path.join(vault, "Learnings"), { recursive: true });
    const result = await run(["agent", "read", UNKNOWN, "--vault", vault], home);
    expect(result.code, `${result.stdout}${result.stderr}`).toBe(1);
    // Der Vault nennt den Pfad, die Cloud den Cloud-Namen; Form und Exit-Code sind gleich.
    expect(result.json.fehler).toMatch(/not found|ENOENT|no such file/i);
    expect(result.json.inhalt).toBeUndefined();
  });

  test("@t1313 K3 Cloud, vorhandenes Learning über Learnings/<rolle>/<Titel>.md: Exit 0, Inhalt kommt zurück", async () => {
    const result = await run(["agent", "read", "Learnings/coder/Lockfile festhalten t1313.md", "--cloud", cloud.url], home);
    expect(result.code, `${result.stdout}${result.stderr}`).toBe(0);
    expect(result.json.pfad).toBe(KNOWN_CLOUD_NAME);
    expect(result.json.inhalt).toContain("Version festhalten t1313.");
    expect(cloud.asked).toEqual([KNOWN_CLOUD_NAME]);
  });

  test("@t1313 K4 Cloud, Schule/Physik.md: Exit 2, „liegt nicht im Bereich“, Server nie gefragt", async () => {
    const result = await run(["agent", "read", "Schule/Physik.md", "--cloud", cloud.url], home);
    expect(result.code, `${result.stdout}${result.stderr}`).toBe(2);
    expect(result.json.fehler).toContain("liegt nicht im Bereich");
    expect(result.json.inhalt).toBeUndefined();
    expect(cloud.asked).toEqual([]);
  });
});
