/**
 * Ticket #600 (W9-6) — `agent gate finish`: das Gate nach der Arbeit im Code. Alle Fälle tragen @t600.
 *
 * Kriterien des Tickets:
 *  K1 Nach `gate start` ändert der Agent ein Learning mit `owner`, `review_by` und `source`: `gate finish --task T1` liefert
 *     Exitcode 0, JSON `ok: true` und die geprüfte Map.
 *  K2 Nach `gate start` ohne geänderte Map und ohne `--nichts-neues` endet `gate finish` mit Exitcode 1 und dem Befund `kein_wissen`.
 *  K3 Gleiche Lage, aber mit `--nichts-neues "<Grund>"`: Exitcode 0, der Grund steht im Abschlussvermerk.
 *  K4 Fehlen in der geänderten Map `owner`, `review_by` oder `source`: Exitcode 1 und je ein Befund mit Pfad und Feld.
 *  K5 Ohne Startvermerk für diese Aufgabe (auch mit einer anderen Task-ID): Exitcode 1 und der Befund `kein_startvermerk`.
 *  K6 Wird dem Agenten nach der Änderung das Recht im Bereich entzogen (`read`/`kein`): Exitcode 1 und der Befund `kein_recht`.
 *  K7 `agent log` zeigt für die Aufgabe den Start- und den Abschlussvermerk mit Ergebnis.
 *  K9 Die Befehlsübersicht nennt `agent gate finish` mit Parametern; `bloommd_gate_finish` hat dieselben Parameter und urteilt wie die CLI.
 *
 * Zusätzlich: Z1 Das MCP-Werkzeug `bloommd_gate_finish` urteilt wie die CLI; Z2 Bedienfehler sind Fehler mit Exitcode ≠ 0.
 *
 * Keine Klickoberfläche, kein Server: Die Fälle laufen über die Agenten-CLI (`bloommd-wiki agent …`) und den MCP-Server gegen einen
 * Temp-Vault; der Schlüssel eines Agenten kommt wie im Betrieb aus der Umgebung (`BLOOMMD_AGENT_KEY`). Der Agent legt sein Wissen mit
 * `agent create` an, den Besitzer spielt `agent setup`. Jeder Fall legt seine Daten selbst an und räumt sie weg
 * (Muster `agent-gate-start-t599.spec.ts`). Der Cloud-Weg (Route, Migration 020, Protokoll unter „Agenten verwalten“) steht in
 * `agent-gate-finish-cloud-t600.spec.ts`.
 */
import { expect, test } from "@playwright/test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { WIKI_CLI } from "./learnings-w0-paths";

const FUTURE = "2099-01-01";

/** Eine bestätigte Map ohne owner und source, wie viele von Hand geschriebene Learnings. */
const ALT = ["---", "title: Alt", "status: bestätigt", `review_by: ${FUTURE}`, "---", "# Alt <!-- bloommd:id=root01 -->", "", "## Regel <!-- bloommd:id=n01 -->", "", "Text", ""].join("\n");

interface Run {
  code: number;
  stdout: string;
  stderr: string;
}

function cli(args: string[], key?: string): Run {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.BLOOMMD_AGENT_KEY;
  delete env.BLOOMMD_TOKEN;
  if (key !== undefined) env.BLOOMMD_AGENT_KEY = key;
  const result = spawnSync("bun", [WIKI_CLI, ...args], { encoding: "utf8", env, timeout: 60_000 });
  if (result.error) throw result.error;
  return { code: result.status ?? -1, stdout: result.stdout, stderr: result.stderr };
}

const ok = (run: Run): Run => {
  expect(run.code, run.stdout + run.stderr).toBe(0);
  return run;
};

interface Finish {
  gate: string;
  ok: boolean;
  agent: string;
  task: string;
  startId: string | null;
  finishId: string;
  nothingNew: string | null;
  maps: Array<{ path: string; via: string; wissen: boolean }>;
  findings: Array<{ code: string; path?: string; field?: string; problem?: string; count?: number }>;
}

/** Ein MCP-Aufruf an `agent mcp --vault <v>` mit dem Schlüssel des Agenten. */
function mcp(v: string, key: string, name: string, args: Record<string, unknown>): { isError: boolean; text: string } {
  const env: NodeJS.ProcessEnv = { ...process.env, BLOOMMD_AGENT_KEY: key };
  const lines = [
    { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "t600", version: "1" } } },
    { jsonrpc: "2.0", method: "notifications/initialized" },
    { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name, arguments: { ...args, target: "vault" } } },
  ].map((line) => JSON.stringify(line)).join("\n");
  const run = spawnSync("bun", [WIKI_CLI, "agent", "mcp", "--vault", v, "--name", "egal"], { encoding: "utf8", input: `${lines}\n`, timeout: 30_000, env });
  const answer = run.stdout.split("\n").filter(Boolean).map((l) => JSON.parse(l) as { id?: number; result?: { isError?: boolean; content: { text: string }[] } }).find((m) => m.id === 2);
  expect(answer, run.stdout + run.stderr).toBeDefined();
  return { isError: answer!.result!.isError ?? false, text: answer!.result!.content[0]?.text ?? "" };
}

/** Temp-Vault mit einer Map in `Learnings/dev-team`; Agent `coder` darf dort `access`, `Privat` ist `kein`. */
function setup(access: "read" | "propose" | "write" = "write") {
  const dir = mkdtempSync(path.join(tmpdir(), "bloommd-e2e-t600-"));
  const v = path.join(dir, "vault");
  for (const [file, content] of Object.entries({ "Learnings/dev-team/Alt.md": ALT, "Privat/Geheim.md": ALT })) {
    mkdirSync(path.dirname(path.join(v, file)), { recursive: true });
    writeFileSync(path.join(v, file), content);
  }
  const created = JSON.parse(ok(cli(["agent", "setup", v, "--agent", "coder", "--access", "kein", "--area", `Learnings=${access}`])).stdout) as { schluessel: string };
  return { dir, v, key: created.schluessel };
}

const rights = (v: string, area: string) => ok(cli(["agent", "setup", v, "--agent", "coder", "--access", "kein", "--area", area]));
const start = (v: string, key: string, task = "T1") => ok(cli(["agent", "gate", "start", v, "--task", task, "--area", "Learnings"], key));
const finish = (v: string, key: string, task = "T1", ...extra: string[]) => cli(["agent", "gate", "finish", v, "--task", task, ...extra], key);
const result = (run: Run) => JSON.parse(run.stdout) as Finish;
const log = (v: string) => JSON.parse(ok(cli(["agent", "log", v])).stdout) as { changes: Array<Record<string, unknown>> };

/** Der Agent legt ein Learning an; `owner` und `beleg` bestimmen, ob die Pflichtfelder vollständig sind. */
function create(v: string, key: string, titel: string, options: { owner?: boolean } = {}) {
  const run = ok(cli(["agent", "create", "--vault", v, "--titel", titel, "--rolle", "coder", "--beleg", "https://example.test/ticket/600", "--inhalt", "Regel: erst Start, dann Abschluss.", "--ticket", "600", "--name", "coder", ...(options.owner === false ? [] : ["--owner", "coder"])], key));
  return JSON.parse(run.stdout) as { pfad: string; modus: string };
}

test.describe("agent gate finish", () => {
  test("@t600 K1 Learning mit owner, review_by und source: Exitcode 0, ok true und die geprüfte Map", () => {
    const { dir, v, key } = setup();
    try {
      start(v, key);
      const created = create(v, key, "Gate am Ende");
      const run = finish(v, key);
      expect(run.code, run.stdout + run.stderr).toBe(0);
      const out = result(run);
      expect(out).toMatchObject({ gate: "finish", ok: true, agent: "coder", task: "T1", findings: [], nothingNew: null });
      expect(out.maps).toEqual([{ path: created.pfad, via: "written", wissen: true }]);
      expect(out.startId).toBeTruthy();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("@t600 K2 keine geänderte Map, kein --nichts-neues: Exitcode 1 und kein_wissen", () => {
    const { dir, v, key } = setup();
    try {
      start(v, key);
      const run = finish(v, key);
      expect(run.code).toBe(1);
      expect(result(run)).toMatchObject({ ok: false, maps: [], findings: [{ code: "kein_wissen" }] });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("@t600 K3 --nichts-neues mit Grund: Exitcode 0, der Grund steht im Abschlussvermerk; ein leerer Grund zählt nicht", () => {
    const { dir, v, key } = setup();
    try {
      start(v, key);
      const run = finish(v, key, "T1", "--nichts-neues", "Nur eine Konfiguration geändert");
      expect(run.code, run.stdout + run.stderr).toBe(0);
      expect(result(run)).toMatchObject({ ok: true, findings: [], nothingNew: "Nur eine Konfiguration geändert" });
      const note = log(v).changes.find((entry) => entry.event === "gate_finish");
      expect(note).toMatchObject({ agent: "coder", task: "T1", ok: true, nothingNew: "Nur eine Konfiguration geändert" });
      expect(String(note?.summary)).toContain("nichts Neues: Nur eine Konfiguration geändert");
      const empty = finish(v, key, "T1", "--nichts-neues", "");
      expect(empty.code).toBe(1);
      expect(result(empty).findings).toMatchObject([{ code: "kein_wissen" }]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("@t600 K4 owner, review_by oder source fehlen: Exitcode 1 und je ein Befund mit Pfad und Feld", () => {
    const { dir, v, key } = setup();
    try {
      start(v, key);
      // Ohne owner: `agent create` ohne --owner. review_by (Standard 90 Tage) und source (Ticket, Beleg) setzt der Befehl selbst.
      const withoutOwner = create(v, key, "Ohne Owner", { owner: false });
      let run = finish(v, key);
      expect(run.code).toBe(1);
      expect(result(run).findings).toEqual([{ code: "pflichtfeld", path: withoutOwner.pfad, field: "owner", problem: "fehlt", message: expect.any(String) }]);
      // Eine vorhandene Map ohne owner und source: beide fehlen, je ein Befund.
      ok(cli(["agent", "set", "Learnings/dev-team/Alt.md", "--vault", v, "--review-by", "2098-01-01", "--beleg", "Ticket 600", "--name", "coder"], key));
      run = finish(v, key);
      const fields = result(run).findings.filter((finding) => finding.path === "Learnings/dev-team/Alt.md").map((finding) => [finding.field, finding.problem]);
      expect(fields).toEqual([["owner", "fehlt"], ["source", "fehlt"]]);
      expect(run.code).toBe(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("@t600 K5 ohne Startvermerk für diese Aufgabe, auch mit anderer Task-ID: Exitcode 1 und kein_startvermerk", () => {
    const { dir, v, key } = setup();
    try {
      const none = finish(v, key);
      expect(none.code).toBe(1);
      expect(result(none)).toMatchObject({ ok: false, startId: null, findings: [{ code: "kein_startvermerk" }] });
      start(v, key, "T1");
      create(v, key, "Wissen");
      const other = finish(v, key, "T2");
      expect(other.code).toBe(1);
      expect(result(other).findings).toMatchObject([{ code: "kein_startvermerk" }]);
      expect(finish(v, key, "T1").code).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("@t600 K6 Recht nach der Änderung entzogen: Exitcode 1 und kein_recht, bei kein ohne Pfad", () => {
    const { dir, v, key } = setup();
    try {
      start(v, key);
      const created = create(v, key, "Entzogen");
      rights(v, "Learnings=read");
      const read = finish(v, key);
      expect(read.code).toBe(1);
      expect(result(read).findings).toContainEqual({ code: "kein_recht", path: created.pfad, message: expect.any(String) });
      rights(v, "Learnings=kein");
      const kein = finish(v, key);
      expect(kein.code).toBe(1);
      const out = result(kein);
      expect(out.maps).toEqual([]);
      expect(out.findings).toContainEqual({ code: "kein_recht", count: 1, message: expect.any(String) });
      expect(kein.stdout).not.toContain(created.pfad);
      expect(kein.stdout).not.toContain("dev-team");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("@t600 K7 agent log zeigt Start- und Abschlussvermerk der Aufgabe mit Ergebnis", () => {
    const { dir, v, key } = setup();
    try {
      start(v, key, "T7");
      expect(finish(v, key, "T7").code).toBe(1);
      create(v, key, "Für T7");
      expect(finish(v, key, "T7").code).toBe(0);
      const notes = log(v).changes.filter((entry) => entry.task === "T7");
      expect(notes.map((entry) => entry.event)).toEqual(["gate_finish", "gate_finish", "gate_start"]);
      expect(notes.map((entry) => entry.ok)).toEqual([true, false, undefined]);
      expect(notes[0]).toMatchObject({ agent: "coder", findings: [], summary: expect.stringContaining("grün") });
      expect(notes[1]).toMatchObject({ agent: "coder", findings: [{ code: "kein_wissen" }], summary: expect.stringContaining("rot (kein_wissen)") });
      expect(Number.isNaN(Date.parse(String(notes[0]?.at)))).toBe(false);
      expect(notes[0]?.startId).toBe(notes[2]?.startId);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("@t600 Z1 MCP bloommd_gate_finish urteilt wie die CLI", () => {
    const { dir, v, key } = setup();
    try {
      const started = mcp(v, key, "bloommd_gate_start", { task: "T3", area: "Learnings" });
      expect(started.isError, started.text).toBe(false);
      const red = mcp(v, key, "bloommd_gate_finish", { task: "T3" });
      expect(red.isError, red.text).toBe(false);
      expect(JSON.parse(red.text)).toMatchObject({ gate: "finish", ok: false, findings: [{ code: "kein_wissen" }] });
      const green = mcp(v, key, "bloommd_gate_finish", { task: "T3", nothingNew: "Nichts Neues gelernt" });
      expect(JSON.parse(green.text)).toMatchObject({ ok: true, nothingNew: "Nichts Neues gelernt" });
      expect(mcp(v, key, "bloommd_gate_finish", {}).isError).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("@t600 Z2 Bedienfehler: Exitcode ≠ 0, ohne Ausgabe auf stdout", () => {
    const { dir, v, key } = setup();
    try {
      const bad: string[][] = [
        ["agent", "gate", "finish", v],
        ["agent", "gate", "finish", v, "--task", "a\nb"],
        ["agent", "gate", "finish", v, "--task", "T1", "--area", "Learnings"],
        ["agent", "gate", "finish", "--task", "T1"],
        ["agent", "gate", "finish", v, "--task", "T1", "--nichts-neues"],
      ];
      for (const args of bad) {
        const run = cli(args, key);
        expect(run.code, args.join(" ")).not.toBe(0);
        expect(run.stdout).toBe("");
        expect(run.stderr).not.toBe("");
      }
      expect(log(v).changes.some((entry) => entry.event === "gate_finish")).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("@t600 K9 Befehlsübersicht nennt agent gate finish mit Parametern; das MCP-Werkzeug hat dieselben Parameter und dasselbe Ergebnis wie die CLI", () => {
    // Befehlsübersicht (`--help` und `agent --help`).
    for (const args of [["--help"], ["agent", "--help"]]) {
      const help = ok(cli(args)).stdout;
      expect(help, `bloommd-wiki ${args.join(" ")}`).toMatch(/agent gate finish <ziel> --task <id> \[--nichts-neues "<grund>"\]/);
      expect(help).toContain("bloommd_gate_finish");
    }

    const { dir, v, key } = setup();
    try {
      // MCP-Werkzeugliste: bloommd_gate_finish mit den Parametern task (Pflicht) und nothingNew.
      const env: NodeJS.ProcessEnv = { ...process.env, BLOOMMD_AGENT_KEY: key };
      const lines = [
        { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "t600", version: "1" } } },
        { jsonrpc: "2.0", method: "notifications/initialized" },
        { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} },
      ].map((line) => JSON.stringify(line)).join("\n");
      const listed = spawnSync("bun", [WIKI_CLI, "agent", "mcp", "--vault", v, "--name", "egal"], { encoding: "utf8", input: `${lines}\n`, timeout: 30_000, env });
      const answer = listed.stdout.split("\n").filter(Boolean).map((l) => JSON.parse(l) as { id?: number; result?: { tools: Array<{ name: string; inputSchema: { properties: Record<string, unknown>; required?: string[] } }> } }).find((m) => m.id === 2);
      expect(answer, listed.stdout + listed.stderr).toBeDefined();
      const tool = answer!.result!.tools.find((t) => t.name === "bloommd_gate_finish");
      expect(tool, "bloommd_gate_finish in tools/list").toBeDefined();
      expect(Object.keys(tool!.inputSchema.properties)).toEqual(expect.arrayContaining(["task", "nothingNew"]));
      expect(tool!.inputSchema.required).toContain("task");

      // Gleiche Lage, gleiches Urteil: rot ohne Wissen, grün mit Grund.
      start(v, key, "T9");
      const cliRed = result(finish(v, key, "T9"));
      const mcpRed = JSON.parse(mcp(v, key, "bloommd_gate_finish", { task: "T9" }).text) as Finish;
      expect(mcpRed.ok).toBe(cliRed.ok);
      expect(mcpRed.ok).toBe(false);
      expect(mcpRed.findings).toEqual(cliRed.findings);
      expect(mcpRed.maps).toEqual(cliRed.maps);
      const cliGreen = result(finish(v, key, "T9", "--nichts-neues", "Parität"));
      const mcpGreen = JSON.parse(mcp(v, key, "bloommd_gate_finish", { task: "T9", nothingNew: "Parität" }).text) as Finish;
      expect(mcpGreen.ok).toBe(true);
      expect({ ok: mcpGreen.ok, findings: mcpGreen.findings, maps: mcpGreen.maps, nothingNew: mcpGreen.nothingNew }).toEqual({ ok: cliGreen.ok, findings: cliGreen.findings, maps: cliGreen.maps, nothingNew: cliGreen.nothingNew });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
