/**
 * Ticket #597 — Rechte je Agent auch im Vault. Alle Fälle tragen @t597.
 *
 * Kriterien des Tickets:
 *  K1 Agent A hat in `Learnings/team-a` `write`, Agent B dort `kein`: B kann dort weder lesen noch schreiben, und die
 *     Ablehnung zeigt sich in Suche und Übersicht (weder Titel noch Treffer).
 *  K2 Agent A liest und schreibt im eigenen Bereich (Positivfall).
 *  K3 B hat im gemeinsamen Bereich `propose`: Bs Änderung landet dort als Vorschlag, nicht direkt.
 *  K4 Nach `setup` für B zeigt `agent rights --agent A` unverändert die Rechte von A.
 *  K5 Ein Vault mit alter `agent.json` behält exakt seine Rechte; ein Aufruf ohne Schlüssel verhält sich wie vorher.
 *  K6 Ein Aufruf mit unbekanntem Schlüssel wird überall abgelehnt (`kein`).
 *  K7 `agent log` zeigt erlaubte und abgelehnte Zugriffe mit Agent, Bereich und Aktion, aber ohne Karteninhalt.
 *  K8 `docs/LEARNINGS-ABLAGE.md` und `docs/RECHTE-UND-DELEGATION.md` beschreiben Rechte je Agent, Rückfall und Migration.
 *
 * Keine Klickoberfläche, kein Server: Die Fälle laufen über die Agenten-CLI und den MCP-Server (`bloommd-wiki agent …`) gegen
 * einen Temp-Vault; der Schlüssel eines Agenten kommt wie im Betrieb aus der Umgebung (`BLOOMMD_AGENT_KEY`). Jeder Fall legt
 * seine Daten selbst an und räumt sie weg; die Spec läuft ohne laufende App (Muster `updated-at-folgebefunde-t528.spec.ts`).
 *
 * Nicht geprüft: Rechte in der Cloud bzw. auf dem Server (#598), OS- und Container-Rechte, das Obsidian-Plugin.
 */
import { expect, test } from "@playwright/test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { WIKI_CLI } from "./learnings-w0-paths";

const REPO_ROOT = path.resolve(path.dirname(WIKI_CLI), "../../..");
const SECRET = "Quarkstrudel";
const PLAN = "Learnings/team-a/Plan Alpha.md";
const SHARED = "Learnings/shared/Gemeinsam.md";

const map = (title: string, text: string) => `# ${title} <!-- bloommd:id=root01 -->\n\n## ${text} <!-- bloommd:id=n01 -->\n\nText ${text}\n`;

function cli(args: string[], key?: string): { code: number; stdout: string; stderr: string } {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.BLOOMMD_AGENT_KEY;
  if (key !== undefined) env.BLOOMMD_AGENT_KEY = key;
  const result = spawnSync("bun", [WIKI_CLI, ...args], { encoding: "utf8", env, timeout: 60_000 });
  if (result.error) throw result.error;
  return { code: result.status ?? -1, stdout: result.stdout, stderr: result.stderr };
}

const ok = (result: { code: number; stdout: string; stderr: string }) => {
  expect(result.code, result.stdout + result.stderr).toBe(0);
  return result;
};

/** Ein MCP-Aufruf an `agent mcp --vault <v>` mit dem Schlüssel des Agenten; liefert Text und Fehlerflag der Antwort. */
function mcp(v: string, key: string | undefined, name: string, args: Record<string, unknown>): { isError: boolean; text: string } {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.BLOOMMD_AGENT_KEY;
  if (key !== undefined) env.BLOOMMD_AGENT_KEY = key;
  const lines = [
    { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "t597", version: "1" } } },
    { jsonrpc: "2.0", method: "notifications/initialized" },
    { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name, arguments: { ...args, target: "vault" } } },
  ].map((line) => JSON.stringify(line)).join("\n");
  // `--name` ist nur ein Etikett: hier behauptet jeder Aufruf, „Agent A“ zu sein.
  const run = spawnSync("bun", [WIKI_CLI, "agent", "mcp", "--vault", v, "--name", "Agent A"], { encoding: "utf8", input: `${lines}\n`, timeout: 30_000, env });
  const answer = run.stdout.split("\n").filter(Boolean).map((l) => JSON.parse(l) as { id?: number; result?: { isError?: boolean; content: { text: string }[] } }).find((m) => m.id === 2);
  expect(answer, run.stdout + run.stderr).toBeDefined();
  return { isError: answer!.result!.isError ?? false, text: answer!.result!.content[0]?.text ?? "" };
}

/** Temp-Vault mit privatem Bereich von Team A, gemeinsamem Bereich und Arbeit; A und B sind eingerichtet. */
function team() {
  const dir = mkdtempSync(path.join(tmpdir(), "bloommd-e2e-t597-"));
  const v = path.join(dir, "vault");
  for (const folder of ["Learnings/team-a", "Learnings/shared", "Arbeit"]) mkdirSync(path.join(v, folder), { recursive: true });
  writeFileSync(path.join(v, PLAN), map("Plan Alpha", SECRET));
  writeFileSync(path.join(v, SHARED), map("Gemeinsam", "Gemeinsamwort"));
  writeFileSync(path.join(v, "Arbeit/Notiz.md"), map("Notiz", "Arbeitswort"));
  const a = JSON.parse(ok(cli(["agent", "setup", v, "--agent", "A", "--access", "read", "--area", "Learnings/team-a=write", "--area", "Learnings/shared=write"])).stdout) as { schluessel: string };
  const b = JSON.parse(ok(cli(["agent", "setup", v, "--agent", "B", "--access", "read", "--area", "Learnings/team-a=kein", "--area", "Learnings/shared=propose"])).stdout) as { schluessel: string };
  return { dir, v, keyA: a.schluessel, keyB: b.schluessel };
}

const disk = (v: string, file: string) => readFileSync(path.join(v, file), "utf8");

test.describe("Rechte je Agent im Vault", () => {
  test("@t597 K1 B hat in team-a kein: weder Lesen noch Schreiben, nichts in Suche und Übersicht", () => {
    const { dir, v, keyB } = team();
    try {
      // Lesen und Schreiben: dieselbe Antwort wie für eine Map, die es nicht gibt.
      const read = mcp(v, keyB, "bloommd_get_map", { path: PLAN });
      expect(read.isError).toBe(true);
      expect(read.text).toContain("not found");
      expect(read.text).not.toContain(SECRET);
      const missing = mcp(v, keyB, "bloommd_get_map", { path: "Learnings/team-a/Gibt es nicht.md" });
      expect(missing.text.replace("Gibt es nicht", "Plan Alpha")).toBe(read.text);
      const write = mcp(v, keyB, "bloommd_update_map", { path: PLAN, nodes: [{ parent: "n01", title: "Eingriff von B" }] });
      expect(write.isError).toBe(true);
      const create = mcp(v, keyB, "bloommd_create_map", { area: "Learnings/team-a", title: "Fremd" });
      expect(create.isError).toBe(true);
      expect(disk(v, PLAN)).toBe(map("Plan Alpha", SECRET));

      // Suche und Übersicht: weder Titel noch Treffer noch der Bereich.
      const search = mcp(v, keyB, "bloommd_search", { query: SECRET });
      expect(JSON.parse(search.text).hits).toEqual([]);
      const overview = mcp(v, keyB, "bloommd_overview", {});
      expect(overview.text).not.toContain("Plan Alpha");
      expect(overview.text).not.toContain("team-a");
      expect(overview.text).toContain("Gemeinsam");
      const files = ok(cli(["agent", "search", SECRET, "--vault", v], keyB));
      expect(JSON.parse(files.stdout).anzahl).toBe(0);
      expect(files.stdout).not.toContain("Plan Alpha");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("@t597 K2 A liest und schreibt im eigenen Bereich", () => {
    const { dir, v, keyA } = team();
    try {
      const read = mcp(v, keyA, "bloommd_get_map", { path: PLAN });
      expect(read.isError, read.text).toBe(false);
      expect(read.text).toContain(SECRET);
      const write = mcp(v, keyA, "bloommd_update_map", { path: PLAN, nodes: [{ parent: "n01", title: "Ergänzung von A" }] });
      expect(write.isError, write.text).toBe(false);
      expect(JSON.parse(write.text).mode).toBe("written");
      expect(disk(v, PLAN)).toContain("Ergänzung von A");
      expect(JSON.parse(ok(cli(["agent", "search", SECRET, "--vault", v], keyA)).stdout).anzahl).toBe(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("@t597 K3 B hat im gemeinsamen Bereich propose: die Änderung ist ein Vorschlag", () => {
    const { dir, v, keyB } = team();
    try {
      const write = mcp(v, keyB, "bloommd_update_map", { path: SHARED, nodes: [{ parent: "n01", title: "Vorschlag von B" }] });
      expect(write.isError, write.text).toBe(false);
      expect(JSON.parse(write.text).mode).toBe("proposed");
      expect(disk(v, SHARED)).toBe(map("Gemeinsam", "Gemeinsamwort"));
      const proposals = JSON.parse(ok(cli(["agent", "proposals", v])).stdout) as Array<{ agent: string; path: string }>;
      expect(proposals).toMatchObject([{ agent: "B", path: SHARED }]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("@t597 K4 Nach setup für B zeigt rights --agent A unverändert die Rechte von A", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "bloommd-e2e-t597-"));
    const v = path.join(dir, "vault");
    mkdirSync(v, { recursive: true });
    try {
      ok(cli(["agent", "setup", v, "--agent", "A", "--access", "read", "--area", "Learnings/team-a=write"]));
      const before = ok(cli(["agent", "rights", v, "--agent", "A"])).stdout;
      ok(cli(["agent", "setup", v, "--agent", "B", "--access", "kein", "--area", "Learnings/shared=propose"]));
      expect(ok(cli(["agent", "rights", v, "--agent", "A"])).stdout).toBe(before);
      expect(JSON.parse(before)).toMatchObject({ agent: "A", access: "read", areas: { "Learnings/team-a": "write" } });
      expect(JSON.parse(ok(cli(["agent", "rights", v, "--agent", "B"])).stdout)).toMatchObject({ agent: "B", access: "kein", areas: { "Learnings/shared": "propose" } });
      // Ein erneutes setup für A ändert nur A und stellt keinen zweiten Schlüssel aus.
      const again = JSON.parse(ok(cli(["agent", "setup", v, "--agent", "A", "--access", "write"])).stdout) as { schluessel?: string };
      expect(again.schluessel).toBeUndefined();
      expect(JSON.parse(ok(cli(["agent", "rights", v, "--agent", "B"])).stdout)).toMatchObject({ access: "kein" });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("@t597 @t760 K5 Alte agent.json: Rechte bleiben exakt, ein Aufruf ohne Schlüssel verhält sich wie vorher", () => {
    const { dir, v } = team();
    try {
      // Altes Setup: eine agent.json (von `setup` ohne --agent) und kein Schlüssel.
      const fresh = path.join(dir, "alt");
      mkdirSync(path.join(fresh, "Arbeit"), { recursive: true });
      mkdirSync(path.join(fresh, "Learnings/team-a"), { recursive: true });
      writeFileSync(path.join(fresh, "Arbeit/Notiz.md"), map("Notiz", "Arbeitswort"));
      writeFileSync(path.join(fresh, PLAN), map("Plan Alpha", SECRET));
      mkdirSync(path.join(fresh, ".bloommd"), { recursive: true });
      const legacy = `${JSON.stringify({ access: "read", areas: { Arbeit: "write", Schule: "propose" } }, null, 2)}\n`;
      writeFileSync(path.join(fresh, ".bloommd/agent.json"), legacy);

      const write = mcp(fresh, undefined, "bloommd_update_map", { path: "Arbeit/Notiz.md", nodes: [{ parent: "n01", title: "Alt schreibt" }] });
      expect(JSON.parse(write.text).mode).toBe("written");
      const denied = mcp(fresh, undefined, "bloommd_update_map", { path: PLAN, nodes: [{ parent: "n01", title: "Alt schreibt" }] });
      expect(denied.isError).toBe(true);
      expect(denied.text).toContain("may only read");
      expect(mcp(fresh, undefined, "bloommd_get_map", { path: PLAN }).text).toContain(SECRET);

      // Ein setup für einen anderen Agenten überschreibt nichts; agent.json bleibt Byte für Byte, die Rechte bleiben.
      ok(cli(["agent", "setup", fresh, "--agent", "Neu", "--access", "kein"]));
      expect(readFileSync(path.join(fresh, ".bloommd/agent.json"), "utf8")).toBe(legacy);
      expect(JSON.parse(ok(cli(["agent", "rights", fresh])).stdout).ohneSchluessel).toEqual({ access: "read", areas: { Arbeit: "write", Schule: "propose" }, quelle: "agent.json" });
      // Seit #559 steht keine `bloommd:id=` mehr in der Datei: Die Alt-ID `n01` gilt nur für den ersten Schreibvorgang, danach
      // gilt die aus Text und Struktur abgeleitete ID, die `bloommd_get_map` nennt. Die Rechte (Schreiben im Bereich Arbeit) bleiben.
      const outline = JSON.parse(mcp(fresh, undefined, "bloommd_get_map", { path: "Arbeit/Notiz.md" }).text) as { nodes: { id: string; title: string }[] };
      const parent = outline.nodes.find((node) => node.title === "Arbeitswort")?.id;
      expect(parent, "Knoten „Arbeitswort“ in der Übersicht").toBeTruthy();
      expect(JSON.parse(mcp(fresh, undefined, "bloommd_update_map", { path: "Arbeit/Notiz.md", nodes: [{ parent, title: "Weiter" }] }).text).mode).toBe("written");
      expect(disk(fresh, "Arbeit/Notiz.md")).toContain("Weiter");

      // Ohne Altdatei und ohne Schlüssel gilt kein.
      const none = mcp(v, undefined, "bloommd_get_map", { path: "Arbeit/Notiz.md" });
      expect(none.isError).toBe(true);
      expect(none.text).toContain("not found");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("@t597 K6 Unbekannter Schlüssel: überall abgelehnt", () => {
    const { dir, v } = team();
    try {
      const unknown = `bmk_${"A".repeat(43)}`;
      for (const key of [unknown, "irgendwas"]) {
        expect(mcp(v, key, "bloommd_get_map", { path: "Arbeit/Notiz.md" }).isError).toBe(true);
        expect(mcp(v, key, "bloommd_update_map", { path: "Arbeit/Notiz.md", nodes: [{ parent: "n01", title: "x" }] }).isError).toBe(true);
        expect(mcp(v, key, "bloommd_create_map", { area: "Arbeit", title: "Fremd" }).isError).toBe(true);
        const overview = JSON.parse(mcp(v, key, "bloommd_overview", {}).text) as { areas: unknown[]; maps: unknown[] };
        expect(overview.areas).toEqual([]);
        expect(overview.maps).toEqual([]);
        expect(JSON.parse(mcp(v, key, "bloommd_search", { query: "Text" }).text).hits).toEqual([]);
        expect(JSON.parse(mcp(v, key, "bloommd_tasks", {}).text).tasks).toEqual([]);
      }
      expect(disk(v, "Arbeit/Notiz.md")).toBe(map("Notiz", "Arbeitswort"));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("@t597 K7 agent log: erlaubt und abgelehnt mit Agent, Bereich, Aktion; ohne Karteninhalt", () => {
    const { dir, v, keyA, keyB } = team();
    try {
      mcp(v, keyA, "bloommd_update_map", { path: PLAN, nodes: [{ parent: "n01", title: "Neu bei A" }] });
      mcp(v, keyB, "bloommd_get_map", { path: PLAN });
      mcp(v, keyB, "bloommd_search", { query: SECRET });
      mcp(v, keyB, "bloommd_update_map", { path: SHARED, nodes: [{ parent: "n01", title: "Von B" }] });

      const log = JSON.parse(ok(cli(["agent", "log", v, "--limit", "100"])).stdout) as { access: Array<{ agent: string; area: string; action: string; decision: string; at: string }> };
      const has = (agent: string, area: string, action: string, decision: string) => log.access.some((e) => e.agent === agent && e.area === area && e.action === action && e.decision === decision);
      expect(has("A", "Learnings/team-a", "write", "allowed")).toBe(true);
      expect(has("B", "Learnings/team-a", "read", "denied")).toBe(true);
      expect(has("B", "Learnings/team-a", "list", "denied")).toBe(true);
      expect(has("B", "Learnings/shared", "propose", "allowed")).toBe(true);
      expect(log.access.every((e) => !Number.isNaN(Date.parse(e.at)))).toBe(true);

      const raw = readFileSync(path.join(v, ".bloommd/access-log.jsonl"), "utf8");
      for (const content of [SECRET, "Plan Alpha", "Neu bei A", "Von B", "Gemeinsam.md", "Notiz"]) expect(raw, content).not.toContain(content);
      // Nach Agent gefiltert.
      const onlyB = JSON.parse(ok(cli(["agent", "log", v, "--agent", "B"])).stdout) as { access: Array<{ agent: string }> };
      expect(onlyB.access.length).toBeGreaterThan(0);
      expect(onlyB.access.every((e) => e.agent === "B")).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("@t597 K8 Doku: Rechte je Agent, Rückfall und Migration", () => {
    const ablage = readFileSync(path.join(REPO_ROOT, "docs/LEARNINGS-ABLAGE.md"), "utf8");
    const rechte = ablage.slice(ablage.indexOf("\n## Rechte"), ablage.indexOf("\n## MCP-Einträge in OpenClaw"));
    expect(rechte).toContain("--agent");
    expect(rechte).toContain("BLOOMMD_AGENT_KEY");
    expect(rechte).toContain("`kein`");
    expect(rechte).toMatch(/Rückfall/);
    expect(rechte).toMatch(/Migration/);
    // Rückfall seit E4 = V2 (#705): ohne eigenes Recht gilt `kein`, nicht mehr „Vorschlag zur Bestätigung“ (`propose`).
    expect(rechte).toContain("Rückfall (E4 = V2: ohne eigenes Recht gilt `kein`)");
    expect(rechte).toContain("**Ohne `agent.json` bekommt er `kein`.**");
    expect(rechte).toContain("Unbekannter oder ungültiger Schlüssel:** `kein`");
    expect(rechte).not.toContain("**Einschränkung:**");
    expect(rechte).not.toContain("nicht je Agent");
    const delegation = readFileSync(path.join(REPO_ROOT, "docs/RECHTE-UND-DELEGATION.md"), "utf8");
    expect(delegation).toContain("#597");
    expect(delegation).toContain("agents.json");
  });
});
