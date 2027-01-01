/**
 * Ticket #599 (W9-5) — `agent gate start`: der Preflight vor der Arbeit als Produktbefehl. Alle Fälle tragen @t599.
 *
 * Kriterien des Tickets:
 *  K1 `agent gate start <vault> --task T1 --area Learnings/dev-team` mit dem Schlüssel eines Agenten mit `read` liefert JSON
 *     mit `access: "read"` und genau den bestätigten, nicht abgelaufenen Maps des Bereichs samt Unterbereichen, je mit
 *     Pfad und Version.
 *  K2 Eine Map mit `status: neu` oder mit abgelaufenem review_by im selben Bereich fehlt in der Ausgabe.
 *
 * Aus den Todos des Tickets zusätzlich geprüft:
 *  Z1 `kein`: „kein Zugriff“, Exitcode ≠ 0, kein Wissen in der Ausgabe, kein Startvermerk, Ablehnung im Zugriffsprotokoll;
 *     die Antwort ist für einen Bereich ohne Maps dieselbe.
 *  Z2 Der Startvermerk (Agent, Aufgabe, Bereich, Zeit, gelesene Maps mit Pfad und Version) steht in `agent log`; ohne Treffer
 *     ist `maps: []` und er wird trotzdem geschrieben.
 *  Z3 Das MCP-Werkzeug `bloommd_gate_start` liefert dasselbe wie die CLI und lehnt `kein` ebenso ab.
 *  Z4 Bedienfehler (fehlende Pflichtwerte, zu lang, mehrzeilig, falsches `--limit`) sind Fehler mit Exitcode ≠ 0 und
 *     schreiben nichts; `--limit` schneidet die Liste.
 *
 * Keine Klickoberfläche, kein Server: Die Fälle laufen über die Agenten-CLI und den MCP-Server (`bloommd-wiki agent …`) gegen
 * einen Temp-Vault; der Schlüssel eines Agenten kommt wie im Betrieb aus der Umgebung (`BLOOMMD_AGENT_KEY`). Jeder Fall legt
 * seine Daten selbst an und räumt sie weg (Muster `vault-rechte-je-agent-t597.spec.ts`).
 *
 * Nicht geprüft: der Cloud-Weg gegen eine echte Datenbank (Route, Migration 019, Anzeige unter „Agenten verwalten“; dort
 * decken Unit- und Routen-Tests ab), die Anbindung des Dev-Team-Preflights (md-agents, Folgeschritt).
 */
import { expect, test } from "@playwright/test";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { WIKI_CLI } from "./learnings-w0-paths";

const FUTURE = "2099-01-01";
const PAST = "2000-01-01";

function learning(title: string, fields: { status: string; review_by?: string; verified?: string }): string {
  const body = [`# ${title} <!-- bloommd:id=root01 -->`, "", `## Regel ${title} <!-- bloommd:id=n01 -->`, "", `Text ${title}`, ""].join("\n");
  // Seit #636 gilt eine bestehende Map ohne `freigabe` nur mit gültigem verified als freigegeben: die Bestätigung ist an den Text gebunden (#532).
  const hash = `sha256:${createHash("sha256").update(body).digest("hex")}`;
  const lines = ["---", `title: ${title}`, `status: ${fields.status}`];
  if (fields.review_by) lines.push(`review_by: ${fields.review_by}`);
  if (fields.verified) lines.push("verified:", "  - by: chief-of-staff", `    at: ${fields.verified}`, `    content_hash: ${JSON.stringify(hash)}`);
  lines.push("---", body);
  return lines.join("\n");
}

const FILES: Record<string, string> = {
  "Learnings/dev-team/Aktuell.md": learning("Aktuell", { status: "bestätigt", review_by: FUTURE, verified: "2026-12-01" }),
  "Learnings/dev-team/Älter.md": learning("Älter", { status: "bestätigt", review_by: FUTURE, verified: "2026-10-01" }),
  "Learnings/dev-team/unter/Tief.md": learning("Tief", { status: "bestätigt", review_by: FUTURE, verified: "2026-11-20" }),
  "Learnings/dev-team/Neu.md": learning("Neu", { status: "neu", review_by: FUTURE, verified: "2026-12-04" }),
  "Learnings/dev-team/Abgelaufen.md": learning("Abgelaufen", { status: "bestätigt", review_by: PAST, verified: "2026-12-04" }),
  "Learnings/andere/Fremd.md": learning("Fremd", { status: "bestätigt", review_by: FUTURE, verified: "2026-12-05" }),
  "Privat/Geheim.md": learning("Geheim", { status: "bestätigt", review_by: FUTURE, verified: "2026-12-05" }),
};
const EXPECTED = ["Learnings/dev-team/Aktuell.md", "Learnings/dev-team/unter/Tief.md", "Learnings/dev-team/Älter.md"];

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

/** Ein MCP-Aufruf an `agent mcp --vault <v>` mit dem Schlüssel des Agenten. */
function mcp(v: string, key: string, name: string, args: Record<string, unknown>): { isError: boolean; text: string } {
  const env: NodeJS.ProcessEnv = { ...process.env, BLOOMMD_AGENT_KEY: key };
  const lines = [
    { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "t599", version: "1" } } },
    { jsonrpc: "2.0", method: "notifications/initialized" },
    { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name, arguments: { ...args, target: "vault" } } },
  ].map((line) => JSON.stringify(line)).join("\n");
  const run = spawnSync("bun", [WIKI_CLI, "agent", "mcp", "--vault", v, "--name", "egal"], { encoding: "utf8", input: `${lines}\n`, timeout: 30_000, env });
  const answer = run.stdout.split("\n").filter(Boolean).map((l) => JSON.parse(l) as { id?: number; result?: { isError?: boolean; content: { text: string }[] } }).find((m) => m.id === 2);
  expect(answer, run.stdout + run.stderr).toBeDefined();
  return { isError: answer!.result!.isError ?? false, text: answer!.result!.content[0]?.text ?? "" };
}

/** Temp-Vault mit Wissen in `Learnings/dev-team`; Agent `coder` darf dort `access`, `Privat` ist `kein`. */
function setup(access: "read" | "propose" | "write" | "kein" = "read") {
  const dir = mkdtempSync(path.join(tmpdir(), "bloommd-e2e-t599-"));
  const v = path.join(dir, "vault");
  for (const [file, content] of Object.entries(FILES)) {
    mkdirSync(path.dirname(path.join(v, file)), { recursive: true });
    writeFileSync(path.join(v, file), content);
  }
  const area = access === "kein" ? [] : ["--area", `Learnings/dev-team=${access}`];
  const created = JSON.parse(ok(cli(["agent", "setup", v, "--agent", "coder", "--access", "kein", ...area, "--area", "Learnings/andere=read"])).stdout) as { schluessel: string };
  return { dir, v, key: created.schluessel };
}

const paths = (stdout: string) => (JSON.parse(stdout) as { maps: Array<{ path: string }> }).maps.map((map) => map.path);
const log = (v: string) => JSON.parse(ok(cli(["agent", "log", v])).stdout) as { changes: Array<Record<string, unknown>>; access: Array<Record<string, unknown>> };

test.describe("agent gate start", () => {
  test("@t599 K1 Vault-CLI: access read und genau die bestätigten, nicht abgelaufenen Maps samt Unterbereich, mit Pfad und Version", () => {
    const { dir, v, key } = setup("read");
    try {
      const run = ok(cli(["agent", "gate", "start", v, "--task", "T1", "--area", "Learnings/dev-team"], key));
      const result = JSON.parse(run.stdout) as { gate: string; agent: string; task: string; area: string; access: string; startId: string; at: string; maps: Array<{ path: string; version: string; title: string; review_by: string }> };
      expect(result).toMatchObject({ gate: "start", agent: "coder", task: "T1", area: "Learnings/dev-team", access: "read" });
      expect(result.startId).toBeTruthy();
      expect(Number.isNaN(Date.parse(result.at))).toBe(false);
      // Neueste Bestätigung zuerst, der Unterbereich ist dabei.
      expect(result.maps.map((map) => map.path)).toEqual(EXPECTED);
      for (const map of result.maps) {
        expect(map.version).toMatch(/^[0-9a-f]{16}$/);
        expect(map.title).toBeTruthy();
        expect(map.review_by).toBe(FUTURE);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("@t599 K2 status neu und abgelaufenes review_by fehlen; andere Bereiche auch", () => {
    const { dir, v, key } = setup("read");
    try {
      const found = paths(ok(cli(["agent", "gate", "start", v, "--task", "T1", "--area", "Learnings/dev-team", "--limit", "50"], key)).stdout);
      expect(found).not.toContain("Learnings/dev-team/Neu.md");
      expect(found).not.toContain("Learnings/dev-team/Abgelaufen.md");
      expect(found.some((file) => file.startsWith("Learnings/andere") || file.startsWith("Privat"))).toBe(false);
      expect(found).toEqual(EXPECTED);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("@t599 Z1 kein: kein Zugriff, Exitcode 1, kein Wissen, kein Startvermerk, Ablehnung im Zugriffsprotokoll; gleiche Antwort ohne Bereich", () => {
    const { dir, v, key } = setup("kein");
    try {
      const refused = cli(["agent", "gate", "start", v, "--task", "T9", "--area", "Privat"], key);
      expect(refused.code).toBe(1);
      expect(refused.stdout).toBe("");
      expect(refused.stderr.trim()).toBe("kein Zugriff");
      const missing = cli(["agent", "gate", "start", v, "--task", "T9", "--area", "Gibt/es/nicht"], key);
      expect({ code: missing.code, stdout: missing.stdout, stderr: missing.stderr }).toEqual({ code: refused.code, stdout: refused.stdout, stderr: refused.stderr });
      const entries = log(v);
      expect(entries.changes.some((entry) => entry.event === "gate_start")).toBe(false);
      const denied = entries.access.filter((entry) => entry.decision === "denied" && entry.tool === "agent gate start");
      expect(denied.map((entry) => entry.area).sort()).toEqual(["Gibt/es/nicht", "Privat"]);
      expect(JSON.stringify(entries)).not.toContain("Geheim");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("@t599 Z2 Der Startvermerk steht in agent log; ohne Treffer maps [] und Exitcode 0", () => {
    const { dir, v, key } = setup("propose");
    try {
      const result = JSON.parse(ok(cli(["agent", "gate", "start", v, "--task", "T7", "--area", "Learnings/dev-team", "--limit", "2"], key)).stdout) as { startId: string; at: string; access: string; maps: Array<{ path: string; version: string }> };
      expect(result.access).toBe("propose");
      expect(result.maps).toHaveLength(2);
      const note = log(v).changes.find((entry) => entry.event === "gate_start");
      expect(note).toMatchObject({ agent: "coder", task: "T7", area: "Learnings/dev-team", startId: result.startId, at: result.at });
      expect(note?.maps).toEqual(result.maps.map(({ path, version }) => ({ path, version })));

      mkdirSync(path.join(v, "Leer"), { recursive: true });
      ok(cli(["agent", "setup", v, "--agent", "coder", "--access", "read", "--area", "Learnings/dev-team=propose"]));
      const empty = ok(cli(["agent", "gate", "start", v, "--task", "T8", "--area", "Leer"], key));
      expect(JSON.parse(empty.stdout)).toMatchObject({ maps: [], access: "read" });
      expect(log(v).changes.find((entry) => entry.event === "gate_start" && entry.task === "T8")).toMatchObject({ maps: [] });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("@t599 Z3 MCP bloommd_gate_start: dasselbe wie die CLI, kein wird abgelehnt", () => {
    const { dir, v, key } = setup("write");
    try {
      const viaMcp = mcp(v, key, "bloommd_gate_start", { task: "T3", area: "Learnings/dev-team", limit: 2 });
      expect(viaMcp.isError, viaMcp.text).toBe(false);
      const result = JSON.parse(viaMcp.text) as { access: string; agent: string; maps: Array<{ path: string }> };
      expect(result).toMatchObject({ access: "write", agent: "coder" });
      expect(result.maps.map((map) => map.path)).toEqual(EXPECTED.slice(0, 2));
      const viaCli = JSON.parse(ok(cli(["agent", "gate", "start", v, "--task", "T3", "--area", "Learnings/dev-team", "--limit", "2"], key)).stdout) as { maps: unknown[] };
      expect(result.maps).toEqual(viaCli.maps);

      const refused = mcp(v, key, "bloommd_gate_start", { task: "T3", area: "Privat" });
      expect(refused.isError).toBe(true);
      expect(refused.text).toContain("kein Zugriff");
      expect(refused.text).not.toContain("Geheim");
      const invalid = mcp(v, key, "bloommd_gate_start", { task: "T3" });
      expect(invalid.isError).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("@t599 Z4 Bedienfehler: Exitcode ≠ 0, nichts wird geschrieben; --limit schneidet", () => {
    const { dir, v, key } = setup("read");
    try {
      const base = ["agent", "gate", "start", v, "--task", "T1", "--area", "Learnings/dev-team"];
      const bad: string[][] = [
        ["agent", "gate", "start", v, "--area", "Learnings/dev-team"],
        ["agent", "gate", "start", v, "--task", "T1"],
        ["agent", "gate", "start", v, "--task", "a\nb", "--area", "x"],
        ["agent", "gate", "start", v, "--task", "x".repeat(201), "--area", "x"],
        [...base, "--limit", "0"],
        [...base, "--limit", "51"],
        [...base, "--limit", "viele"],
        ["agent", "gate", "start", "--task", "T1", "--area", "x"],
      ];
      for (const args of bad) {
        const run = cli(args, key);
        expect(run.code, args.join(" ")).not.toBe(0);
        expect(run.stdout).toBe("");
        expect(run.stderr).not.toBe("");
      }
      expect(log(v).changes.some((entry) => entry.event === "gate_start")).toBe(false);
      expect(paths(ok(cli([...base, "--limit", "1"], key)).stdout)).toEqual(EXPECTED.slice(0, 1));
      expect(paths(ok(cli(base, key)).stdout)).toEqual(EXPECTED);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("@t599 K3 --limit 1 gibt genau eine Map aus: die mit der neuesten Bestätigung", () => {
    const { dir, v, key } = setup("read");
    try {
      const run = ok(cli(["agent", "gate", "start", v, "--task", "T3", "--area", "Learnings/dev-team", "--limit", "1"], key));
      const result = JSON.parse(run.stdout) as { maps: Array<{ path: string }>; total?: number };
      expect(result.maps).toHaveLength(1);
      // Aktuell.md (verified 2026-12-01) ist die neueste Bestätigung unter den berechtigten, nicht abgelaufenen Maps.
      expect(result.maps[0]?.path).toBe("Learnings/dev-team/Aktuell.md");
      // `total` nennt weiterhin alle passenden Maps, auch die abgeschnittenen.
      expect(result.total).toBe(EXPECTED.length);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("@t599 K7 ohne --task oder ohne --area: Fehlermeldung mit Bedienung, Exitcode ≠ 0, nichts wird geschrieben", () => {
    const { dir, v, key } = setup("read");
    try {
      const missing: Array<{ args: string[]; message: string }> = [
        { args: ["agent", "gate", "start", v, "--area", "Learnings/dev-team"], message: "--task" },
        { args: ["agent", "gate", "start", v, "--task", "T1"], message: "--area" },
      ];
      for (const { args, message } of missing) {
        const run = cli(args, key);
        expect(run.code, args.join(" ")).not.toBe(0);
        expect(run.stdout).toBe("");
        expect(run.stderr).toContain(message);
        // Bedienung: die Befehlsübersicht nennt `agent gate start` mit seinen Parametern.
        expect(run.stderr).toContain("gate start");
        expect(run.stderr).toContain("--limit");
      }
      const entries = log(v);
      expect(entries.changes.some((entry) => entry.event === "gate_start")).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
