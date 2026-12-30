/**
 * Ticket #1367 — `bloommd_search` nennt, wie viele passende, lesbare Karten nur wegen Überfälligkeit oder Status veraltet/ersetzt/verworfen fehlen.
 * Alle Fälle tragen @t1367.
 *
 * Kriterien des Tickets (MCP im Vault und in der Cloud):
 *  K1 passende, lesbare, abgelaufene Karte ohne `includeStale` → keine Treffer, `hint` „1 passende Karte ist überfällig oder veraltet (includeStale: true)“.
 *  K2 dieselbe Suche mit `includeStale: true` → die Karte ist ein Treffer, kein Überfällig-Hinweis.
 *  K3 passende Karte mit Status `veraltet` → genauso gezählt.
 *  K4 passende, abgelaufene Karte ohne Leserecht (Bereich `Privat`) → kein Hinweis, keine Zählung, kein Pfad.
 *  K5 zwei passende überfällige Karten neben einem gültigen Treffer → Treffer und „2 passende Karten sind …“.
 *  K6 mit `status`-Filter → kein Überfällig-Hinweis.
 *  K7 überfällige Karte, die nicht zur Anfrage passt → kein Hinweis.
 *  K8 Werkzeugbeschreibung von `bloommd_search` nennt den Hinweis.
 *
 * Keine Klickoberfläche (Muster `get-map-trust-t1366.spec.ts`): der MCP-Server `agent mcp` als Prozess. Vault: Temp-Vault mit Agent-Schlüssel
 * (`Arbeit=read`, sonst `kein`). Cloud: CLI und HTTP-Speicher laufen echt, der Server dahinter ist ein Stand-in (`fixtures/search-retired-cloud-t1367.ts`);
 * die echte Route mit Postgres ist damit NICHT geprüft (dafür braucht es das Testsystem mit Konto und Workspace). Der Lauf legt alles selbst an und räumt es weg.
 */
import { expect, test } from "@playwright/test";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { WIKI_CLI } from "./learnings-w0-paths";
import { T1367_FILES } from "./fixtures/search-retired-hint-t1367-files";

const here = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE = path.join(here, "fixtures", "search-retired-cloud-t1367.ts");

type Json = Record<string, any>;
const ONE = "1 passende Karte ist überfällig oder veraltet (includeStale: true)";
const TWO = "2 passende Karten sind überfällig oder veraltet (includeStale: true)";

/** Die Suchen einer Sitzung; der Schlüssel ist der Name im Ergebnis. */
const SEARCHES: Record<string, Json> = {
  k1: { query: "Zuluwort" },
  k2: { query: "Zuluwort", includeStale: true },
  k3: { query: "Yankeewort" },
  k4a: { query: "Whiskeywort" },
  k4b: { query: "Quarkstrudel" },
  k5: { query: "Xraywort" },
  k6: { query: "Yankeewort", status: "veraltet" },
  k7: { query: "Nichtvorhandenwort" },
};
const KEYS = Object.keys(SEARCHES);

interface Session {
  answers: Record<string, Json>;
  description: string;
}

function requests(mode: "vault" | "cloud"): string {
  const calls: Json[] = [
    { jsonrpc: "2.0", id: 2, method: "tools/list" },
    ...KEYS.map((key, index) => ({ jsonrpc: "2.0", id: 3 + index, method: "tools/call", params: { name: "bloommd_search", arguments: { ...SEARCHES[key], target: mode } } })),
  ];
  return [
    { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "t1367", version: "1" } } },
    { jsonrpc: "2.0", method: "notifications/initialized" },
    ...calls,
  ].map((line) => JSON.stringify(line)).join("\n") + "\n";
}

function evaluate(stdout: string, stderr: string): Session {
  const messages = stdout.split("\n").filter(Boolean).map((line) => JSON.parse(line) as { id?: number; result?: Json });
  const result = (id: number): Json => {
    const answer = messages.find((message) => message.id === id);
    expect(answer, stdout + stderr).toBeDefined();
    return answer!.result!;
  };
  const tools = result(2).tools as Array<{ name: string; description: string }>;
  const answers: Record<string, Json> = {};
  KEYS.forEach((key, index) => {
    const call = result(3 + index);
    expect(call.isError ?? false, JSON.stringify(call)).toBe(false);
    answers[key] = JSON.parse(call.content[0].text) as Json;
  });
  return { answers, description: tools.find((tool) => tool.name === "bloommd_search")!.description };
}

function vaultSession(): Session {
  const dir = mkdtempSync(path.join(tmpdir(), "bloommd-e2e-t1367-"));
  try {
    const v = path.join(dir, "vault");
    for (const [area, files] of Object.entries(T1367_FILES)) {
      mkdirSync(path.join(v, area), { recursive: true });
      for (const [file, markdown] of Object.entries(files)) writeFileSync(path.join(v, area, file), markdown);
    }
    const env: NodeJS.ProcessEnv = { ...process.env, HOME: dir };
    delete env.BLOOMMD_AGENT_KEY;
    delete env.BLOOMMD_TOKEN;
    const setup = spawnSync("bun", [WIKI_CLI, "agent", "setup", v, "--agent", "t1367", "--access", "kein", "--area", "Arbeit=read"], { encoding: "utf8", env, timeout: 60_000 });
    expect(setup.status, setup.stdout + setup.stderr).toBe(0);
    const key = (JSON.parse(setup.stdout) as { schluessel: string }).schluessel;
    const run = spawnSync("bun", [WIKI_CLI, "agent", "mcp", "--vault", v, "--name", "egal"], { encoding: "utf8", input: requests("vault"), timeout: 60_000, env: { ...env, BLOOMMD_AGENT_KEY: key } });
    return evaluate(run.stdout, run.stderr);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function cloudSession(): Promise<Session> {
  const home = mkdtempSync(path.join(tmpdir(), "bloommd-e2e-t1367-cloud-"));
  const server: ChildProcess = spawn("bun", [FIXTURE], { stdio: ["ignore", "pipe", "pipe"] });
  try {
    const port = await new Promise<number>((resolve, reject) => {
      let seen = "";
      const timer = setTimeout(() => reject(new Error(`Stand-in-Server startet nicht: ${seen}`)), 30_000);
      server.stdout!.on("data", (chunk: Buffer) => {
        seen += chunk.toString();
        const match = /PORT=(\d+)/.exec(seen);
        if (match) (clearTimeout(timer), resolve(Number(match[1])));
      });
      server.stderr!.on("data", (chunk: Buffer) => (seen += chunk.toString()));
      server.on("exit", () => reject(new Error(`Stand-in-Server beendet: ${seen}`)));
    });
    const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, BLOOMMD_TOKEN: "e2e-agent-token" };
    delete env.BLOOMMD_AGENT_KEY;
    const { stdout, stderr } = await new Promise<{ stdout: string; stderr: string }>((resolve, reject) => {
      const child = spawn("bun", [WIKI_CLI, "agent", "mcp", "--cloud", `http://127.0.0.1:${port}`, "--workspace", "w1", "--name", "T1367"], { env, stdio: ["pipe", "pipe", "pipe"] });
      let out = "";
      let err = "";
      const timer = setTimeout(() => (child.kill(), reject(new Error("Zeitüberschreitung: agent mcp --cloud"))), 60_000);
      child.stdout.on("data", (chunk: Buffer) => (out += chunk.toString()));
      child.stderr.on("data", (chunk: Buffer) => (err += chunk.toString()));
      child.on("close", () => (clearTimeout(timer), resolve({ stdout: out, stderr: err })));
      child.stdin.end(requests("cloud"));
    });
    return evaluate(stdout, stderr);
  } finally {
    server.kill();
    rmSync(home, { recursive: true, force: true });
  }
}

const paths = (answer: Json) => (answer.hits as Array<{ path: string }>).map((hit) => hit.path.replace(" – ", "/").replace(" › ", "/"));

test.describe.serial("bloommd_search nennt Karten, die nur wegen Überfälligkeit fehlen (MCP)", () => {
  const sessions: Partial<Record<"vault" | "cloud", Session>> = {};
  test.beforeAll(async () => {
    sessions.vault = vaultSession();
    sessions.cloud = await cloudSession();
  });

  for (const mode of ["vault", "cloud"] as const) {
    const answer = (key: string) => sessions[mode]!.answers[key]!;

    test(`@t1367 K1 ${mode}: eine abgelaufene, lesbare, passende Karte → keine Treffer, Hinweis „1 passende Karte …“`, () => {
      expect(answer("k1").hits).toEqual([]);
      expect(answer("k1").hint).toBe(ONE);
    });

    test(`@t1367 K2 ${mode}: mit includeStale ist die Karte ein Treffer, kein Überfällig-Hinweis`, () => {
      expect(paths(answer("k2"))).toContain("Arbeit/Abgelaufen.md");
      expect(answer("k2")).not.toHaveProperty("hint");
    });

    test(`@t1367 K3 ${mode}: Status veraltet wird genauso gezählt`, () => {
      expect(answer("k3").hits).toEqual([]);
      expect(answer("k3").hint).toBe(ONE);
    });

    test(`@t1367 K4 ${mode}: abgelaufene Karte ohne Leserecht → kein Hinweis, keine Zählung, kein Pfad`, () => {
      for (const key of ["k4a", "k4b"]) {
        expect(answer(key).hits, key).toEqual([]);
        expect(answer(key), key).not.toHaveProperty("hint");
        expect(JSON.stringify(answer(key)), key).not.toMatch(/Privat|Geheim/);
      }
      // „Zuluwort“ steht lesbar und gesperrt vor: gezählt wird nur die lesbare.
      expect(answer("k1").hint).toBe(ONE);
    });

    test(`@t1367 K5 ${mode}: zwei überfällige Karten neben einem gültigen Treffer → Treffer und „2 passende Karten …“`, () => {
      expect(paths(answer("k5"))).toEqual(["Arbeit/Gueltig.md"]);
      expect(answer("k5").hint).toBe(TWO);
    });

    test(`@t1367 K6 ${mode}: mit status-Filter kein Überfällig-Hinweis`, () => {
      expect(answer("k6").hits.length).toBeGreaterThan(0);
      expect(answer("k6")).not.toHaveProperty("hint");
    });

    test(`@t1367 K7 ${mode}: überfällige Karte, die nicht zur Anfrage passt → kein Hinweis`, () => {
      expect(answer("k7").hits).toEqual([]);
      expect(answer("k7")).not.toHaveProperty("hint");
    });

    test(`@t1367 K8 ${mode}: Werkzeugbeschreibung nennt den Hinweis`, () => {
      expect(sessions[mode]!.description).toContain("passende Karten sind überfällig oder veraltet (includeStale: true)");
    });
  }

  test("@t1367 K9 Cloud antwortet wie der Vault", () => {
    const strip = (value: Json) => ({ ...value, hits: paths(value) });
    for (const key of KEYS) expect(strip(sessions.cloud!.answers[key]!), key).toEqual(strip(sessions.vault!.answers[key]!));
  });
});
