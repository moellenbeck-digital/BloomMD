/**
 * Ticket #1366 — `bloommd_get_map` liefert expired, review_by, Kopffelder und Freigabestatus. Alle Fälle tragen @t1366.
 *
 * Kriterien des Tickets (je Fall ein eigenes `expect`, MCP im Vault und in der Cloud):
 *  K1 Karte mit `review_by: 2000-01-01` → `expired: true`, `review_by: "2000-01-01"`.
 *  K2 Karte mit `review_by: 2999-01-01` → `expired: false`, `review_by` gesetzt.
 *  K3 `freigabe: freigegeben` (passender `freigegeben_hash`) → `freigabe: "freigegeben"`.
 *  K4 `freigabe: entwurf` → `"entwurf"`, `freigabe: zur-freigabe` → `"zur-freigabe"`.
 *  K5 alte Karte ohne `freigabe`, `status: bestätigt`, gültiges `verified` (passender `content_hash`) → `freigabe: "freigegeben"`.
 *  K6 Kopf mit `status`, `owner` und `status: ersetzt` + `replaced_by` → alle drei Felder kommen mit.
 *  K7 Notiz ohne Kopf → keines der neuen Felder, Gliederung und `version` wie vorher.
 *  K8 Aufruf mit `nodeId` → dieselben Felder wie ohne `nodeId`.
 *  K9 Cloud liefert dieselben Werte wie der Vault (`ageDays` darf abweichen, `path`, `version`, `area` sind je Speicher verschieden).
 *  K10 Die Werkzeugbeschreibung von `bloommd_get_map` (`tools/list`) nennt expired, review_by und freigabe.
 *
 * Keine Klickoberfläche (Muster `freigabe-vault-t636.spec.ts`, `hybrid-suche-t805.spec.ts`): der MCP-Server `agent mcp` als Prozess.
 * Vault: Temp-Vault mit Agent-Schlüssel. Cloud: CLI und HTTP-Speicher laufen echt, der Server dahinter ist ein Stand-in
 * (`fixtures/get-map-cloud-t1366.ts`) mit den Karten im Transportformat; die echte Route mit Postgres ist damit NICHT geprüft
 * (dafür braucht es das Testsystem mit Konto und Workspace, Testsystem-Lauf). Der Lauf legt Vault, Prozess und Temp-Ordner
 * selbst an und räumt sie weg.
 */
import { expect, test } from "@playwright/test";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { WIKI_CLI } from "./learnings-w0-paths";
import { T1366_BODY_IDS, T1366_FILES } from "./fixtures/get-map-trust-t1366-files";

const here = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE = path.join(here, "fixtures", "get-map-cloud-t1366.ts");

type Json = Record<string, any>;
interface Answer {
  isError: boolean;
  text: string;
  json: Json;
}
interface Session {
  maps: Record<string, Json>;
  part: Json;
  description: string;
}

const FILES = Object.keys(T1366_FILES);
/** Der Pfad einer Karte: Vault `Arbeit/<Karte>.md`, Cloud `Arbeit › <Karte>.md`. */
const mapPath = (mode: "vault" | "cloud", file: string) => (mode === "vault" ? `Arbeit/${file}` : `Arbeit › ${file}`);

/** Eine Sitzung des MCP-Servers: `tools/list` und je Karte ein `bloommd_get_map`, dazu ein Aufruf mit `nodeId`. */
function parse(stdout: string, stderr: string, calls: number): Json[] {
  const messages = stdout.split("\n").filter(Boolean).map((line) => JSON.parse(line) as { id?: number; result?: Json });
  const results: Json[] = [];
  for (let id = 2; id < 2 + calls; id += 1) {
    const answer = messages.find((message) => message.id === id);
    expect(answer, stdout + stderr).toBeDefined();
    results.push(answer!.result!);
  }
  return results;
}

function requests(mode: "vault" | "cloud"): string {
  const calls: Json[] = [
    { jsonrpc: "2.0", id: 2, method: "tools/list" },
    ...FILES.map((file, index) => ({ jsonrpc: "2.0", id: 3 + index, method: "tools/call", params: { name: "bloommd_get_map", arguments: { path: mapPath(mode, file), target: mode } } })),
    { jsonrpc: "2.0", id: 3 + FILES.length, method: "tools/call", params: { name: "bloommd_get_map", arguments: { path: mapPath(mode, "Abgelaufen.md"), nodeId: "n1", target: mode } } },
  ];
  return [
    { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "t1366", version: "1" } } },
    { jsonrpc: "2.0", method: "notifications/initialized" },
    ...calls,
  ].map((line) => JSON.stringify(line)).join("\n") + "\n";
}

function evaluate(stdout: string, stderr: string): Session {
  const results = parse(stdout, stderr, FILES.length + 2);
  const tools = results[0]!.tools as Array<{ name: string; description: string }>;
  const text = (result: Json): Json => {
    expect(result.isError ?? false, JSON.stringify(result)).toBe(false);
    return JSON.parse(result.content[0].text) as Json;
  };
  return {
    maps: Object.fromEntries(FILES.map((file, index) => [file, text(results[1 + index]!)])),
    part: text(results[1 + FILES.length]!),
    description: tools.find((tool) => tool.name === "bloommd_get_map")!.description,
  };
}

function vaultSession(): Session {
  const dir = mkdtempSync(path.join(tmpdir(), "bloommd-e2e-t1366-"));
  try {
    const v = path.join(dir, "vault");
    mkdirSync(path.join(v, "Arbeit"), { recursive: true });
    for (const [file, markdown] of Object.entries(T1366_FILES)) writeFileSync(path.join(v, "Arbeit", file), markdown);
    const env: NodeJS.ProcessEnv = { ...process.env, HOME: dir };
    delete env.BLOOMMD_AGENT_KEY;
    delete env.BLOOMMD_TOKEN;
    const setup = spawnSync("bun", [WIKI_CLI, "agent", "setup", v, "--agent", "t1366", "--access", "kein", "--area", "Arbeit=read"], { encoding: "utf8", env, timeout: 60_000 });
    expect(setup.status, setup.stdout + setup.stderr).toBe(0);
    const key = (JSON.parse(setup.stdout) as { schluessel: string }).schluessel;
    const run = spawnSync("bun", [WIKI_CLI, "agent", "mcp", "--vault", v, "--name", "egal"], { encoding: "utf8", input: requests("vault"), timeout: 60_000, env: { ...env, BLOOMMD_AGENT_KEY: key } });
    return evaluate(run.stdout, run.stderr);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function cloudSession(): Promise<Session> {
  const home = mkdtempSync(path.join(tmpdir(), "bloommd-e2e-t1366-cloud-"));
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
      const child = spawn("bun", [WIKI_CLI, "agent", "mcp", "--cloud", `http://127.0.0.1:${port}`, "--workspace", "w1", "--name", "T1366"], { env, stdio: ["pipe", "pipe", "pipe"] });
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

const NEW_FIELDS = ["status", "review_by", "stale_after", "owner", "expired", "replaced_by", "freigabe"];

test.describe.serial("bloommd_get_map zeigt Vertrauensfelder (MCP)", () => {
  const sessions: Partial<Record<"vault" | "cloud", Session>> = {};
  test.beforeAll(async () => {
    sessions.vault = vaultSession();
    sessions.cloud = await cloudSession();
  });

  for (const mode of ["vault", "cloud"] as const) {
    const map = (file: string) => sessions[mode]!.maps[file]!;

    test(`@t1366 K1 ${mode}: review_by in der Vergangenheit → expired true`, () => {
      expect(map("Abgelaufen.md")).toMatchObject({ expired: true, review_by: "2000-01-01" });
    });

    test(`@t1366 K2 ${mode}: review_by in der Zukunft → expired false`, () => {
      expect(map("Gueltig.md")).toMatchObject({ expired: false, review_by: "2999-01-01" });
    });

    test(`@t1366 K3 ${mode}: freigabe freigegeben mit passendem Hash`, () => {
      expect(map("Freigegeben.md").freigabe).toBe("freigegeben");
    });

    test(`@t1366 K4 ${mode}: freigabe entwurf und zur-freigabe`, () => {
      expect(map("Entwurf.md").freigabe).toBe("entwurf");
      expect(map("ZurFreigabe.md").freigabe).toBe("zur-freigabe");
    });

    test(`@t1366 K5 ${mode}: alte Karte ohne freigabe, bestätigt, gültiges verified → freigegeben`, () => {
      expect(map("Alt.md").freigabe).toBe("freigegeben");
    });

    test(`@t1366 K6 ${mode}: status, owner, ersetzt mit replaced_by`, () => {
      expect(map("Gueltig.md")).toMatchObject({ status: "bestätigt", owner: "team" });
      expect(map("Ersetzt.md")).toMatchObject({ status: "ersetzt", replaced_by: "Arbeit/Gueltig.md" });
    });

    test(`@t1366 K7 ${mode}: Notiz ohne Kopf bekommt keines der neuen Felder`, () => {
      const note = map("Notiz.md");
      for (const key of NEW_FIELDS) expect(note, key).not.toHaveProperty(key);
      expect((note.nodes as Array<{ id: string }>).map((node) => node.id)).toEqual(T1366_BODY_IDS);
      expect(typeof note.version).toBe("string");
    });

    test(`@t1366 K8 ${mode}: nodeId liefert dieselben Felder wie ohne nodeId`, () => {
      const whole = map("Abgelaufen.md");
      const part = sessions[mode]!.part;
      expect((part.nodes as Array<{ id: string }>).map((node) => node.id)).toEqual(["n1", "n2"]);
      for (const key of NEW_FIELDS) expect(part[key], key).toEqual(whole[key]);
      expect(part).toMatchObject({ expired: true, review_by: "2000-01-01", status: "bestätigt", owner: "team" });
    });

    test(`@t1366 K10 ${mode}: Werkzeugbeschreibung nennt expired, review_by und freigabe`, () => {
      for (const word of ["expired", "review_by", "freigabe"]) expect(sessions[mode]!.description, word).toContain(word);
    });
  }

  test("@t1366 K9 Cloud liefert dieselben Werte wie der Vault", () => {
    const trust = (map: Json) => {
      const copy = { ...map };
      for (const key of ["path", "version", "area", "ageDays"]) delete copy[key];
      return { ...copy, nodes: (map.nodes as Array<{ id: string }>).map((node) => node.id) };
    };
    for (const file of FILES) expect(trust(sessions.cloud!.maps[file]!), file).toEqual(trust(sessions.vault!.maps[file]!));
  });
});
