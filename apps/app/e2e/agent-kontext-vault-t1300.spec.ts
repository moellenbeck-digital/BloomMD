/**
 * Ticket #1300 — `bloommd-wiki agent context` ohne `--stand` und MCP `bloommd_agent_context`: die Startseite eines Agenten und die
 * freigegebenen Karten, auf die sie direkt verlinkt. Alle Fälle tragen @t1300. Jeder Fall legt seinen Temp-Vault selbst an und
 * räumt ihn weg (Muster `agent-stand-vault-t1299.spec.ts`); keine Klickoberfläche, kein Server, kein Konto.
 *
 *  K1 `agent context --bereich Team/x` liefert die Startseite zuerst und die freigegebenen verlinkten Karten mit Version und Hash;
 *     ohne `--bereich` gilt der Team-Bereich des Agenten.
 *  K2 Eine unverifizierte oder `generated`-Karte und eine Karte, deren Text nach `verified` geändert wurde, stehen nur unter `hinweise`,
 *     ohne Inhalt.
 *  K3 Eine Karte mit `type: skill` hat `typ: skill`.
 *  K4 Ein Link in einen Bereich ohne Leserecht erhöht nur `ausgeblendet`; Pfad und Inhalt stehen nirgends in der Ausgabe.
 *  K5 Ein Agent legt per MCP eine Karte an und setzt `verified` selbst: sie steht nicht in seinem Kontext, auch nicht nach dem Aktualisieren.
 *  K6 Über dem Limit stehen die übrigen Karten vollständig unter `abgeschnitten`; keine Karte erscheint halb.
 *  K7 CLI und MCP liefern für denselben Stand dieselben Karten; `agent context --stand` verhält sich wie bisher.
 *  K8 Nicht freigegebene Startseite: `startseite_nicht_freigegeben`; Startseite über dem Limit: `limit_zu_klein`; jeweils Exit 1, keine Karten.
 */
import { expect, test } from "@playwright/test";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { WIKI_CLI } from "./learnings-w0-paths";

const FUTURE = "2099-01-01";
const GEHEIM = "Quarkstrudel";

interface Run {
  code: number;
  stdout: string;
  stderr: string;
  json: Record<string, any>;
}

/** `key` undefined: die Person (ohne BLOOMMD_AGENT_KEY); sonst der Agent mit diesem Schlüssel. */
function cli(args: string[], key?: string): Run {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.BLOOMMD_AGENT_KEY;
  delete env.BLOOMMD_TOKEN;
  if (key !== undefined) env.BLOOMMD_AGENT_KEY = key;
  const result = spawnSync("bun", [WIKI_CLI, ...args], { encoding: "utf8", env, timeout: 60_000 });
  if (result.error) throw result.error;
  let json: Record<string, any> = {};
  try {
    json = JSON.parse(result.stdout) as Record<string, any>;
  } catch {
    // Ausgaben ohne JSON bleiben in stdout.
  }
  return { code: result.status ?? -1, stdout: result.stdout, stderr: result.stderr, json };
}

const ok = (run: Run): Run => {
  expect(run.code, run.stdout + run.stderr).toBe(0);
  return run;
};

/** Mehrere MCP-Aufrufe in einer Sitzung von `agent mcp --vault`; die Antworten in der Reihenfolge der Aufrufe. */
function mcp(v: string, key: string, calls: Array<{ name: string; args: Record<string, unknown> }>): Array<{ isError: boolean; text: string; json: Record<string, any> }> {
  const env: NodeJS.ProcessEnv = { ...process.env, BLOOMMD_AGENT_KEY: key };
  const lines = [
    { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "t1300", version: "1" } } },
    { jsonrpc: "2.0", method: "notifications/initialized" },
    ...calls.map((call, index) => ({ jsonrpc: "2.0", id: index + 2, method: "tools/call", params: { name: call.name, arguments: { ...call.args, target: "vault" } } })),
  ].map((line) => JSON.stringify(line)).join("\n");
  const run = spawnSync("bun", [WIKI_CLI, "agent", "mcp", "--vault", v, "--name", "T1300"], { encoding: "utf8", input: `${lines}\n`, timeout: 60_000, env });
  const answers = run.stdout.split("\n").filter(Boolean).map((line) => JSON.parse(line) as { id?: number; result?: { isError?: boolean; content: { text: string }[] } });
  return calls.map((_call, index) => {
    const answer = answers.find((entry) => entry.id === index + 2);
    expect(answer, run.stdout + run.stderr).toBeDefined();
    const text = answer!.result!.content[0]?.text ?? "";
    let json: Record<string, any> = {};
    try {
      json = JSON.parse(text) as Record<string, any>;
    } catch {
      // Fehlertext ohne JSON.
    }
    return { isError: answer!.result!.isError ?? false, text, json };
  });
}

interface CardOptions {
  type?: string;
  verifiedBy?: string | null;
  staleSignOff?: boolean;
  generated?: boolean;
  text?: string;
  links?: string[];
}

/** Eine freigegebene Karte: Kopf mit Bestätigung und Freigabe, beide an den Text gebunden. */
function card(title: string, options: CardOptions = {}): string {
  const body = [`# ${title} <!-- bloommd:id=root01 -->`, "", "## Regel <!-- bloommd:id=n01 -->", "", options.text ?? `Regel von ${title}`, ...(options.links ?? []).flatMap((link) => ["", link]), ""].join("\n");
  const hash = (text: string) => `sha256:${createHash("sha256").update(text).digest("hex")}`;
  const lines = ["---", `title: ${title}`, ...(options.type ? [`type: ${options.type}`] : []), "status: stable", "owner: team", `review_by: ${FUTURE}`, "source: Test"];
  if (options.generated) lines.push("generated:", "  by: Modell", '  at: "2026-12-01"');
  if (options.verifiedBy !== null) lines.push("verified:", `  - by: ${options.verifiedBy ?? "Max"}`, '    at: "2026-12-01"', `    content_hash: ${JSON.stringify(hash(options.staleSignOff ? "anderer Text" : body))}`);
  lines.push("freigabe: freigegeben", "freigegeben_von: Erika", 'freigegeben_am: "2026-12-02"', `freigegeben_hash: ${JSON.stringify(hash(body))}`, "---", body);
  return lines.join("\n");
}

const start = (links: string[]) => card("Übersicht", { type: "team-bereich", links });

function vault(files: Record<string, string>): { dir: string; v: string } {
  const dir = mkdtempSync(path.join(tmpdir(), "bloommd-e2e-t1300-"));
  const v = path.join(dir, "vault");
  for (const [file, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(v, file)), { recursive: true });
    writeFileSync(path.join(v, file), content);
  }
  return { dir, v };
}

/** Legt einen Agenten an und gibt seinen Schlüssel zurück. */
function agent(v: string, name: string, access: string, areas: string[] = []): string {
  const args = ["agent", "setup", v, "--agent", name, "--access", access, ...areas.flatMap((area) => ["--area", area])];
  return (ok(cli(args)).json as { schluessel: string }).schluessel;
}

const paths = (run: Run) => (run.json.karten as Array<{ pfad: string }>).map((entry) => entry.pfad);

test.describe("Agent-Kontext: Startseite und freigegebene Karten (#1300)", () => {
  test("K1: Startseite zuerst, freigegebene verlinkte Karten mit Version und Hash; ohne --bereich der Team-Bereich des Agenten @t1300", () => {
    const { dir, v } = vault({
      "Team/ops/Übersicht.md": start(["[[Team/ops/Entscheidung]]", "[[Team/ops/Runbook]]"]),
      "Team/ops/Entscheidung.md": card("Entscheidung"),
      "Team/ops/Runbook.md": card("Runbook"),
      "Team/coder/Übersicht.md": start(["[[Team/ops/Runbook]]"]),
    });
    try {
      const key = agent(v, "coder", "read");
      const run = ok(cli(["agent", "context", "--bereich", "Team/ops", "--vault", v], key));
      expect(run.json).toMatchObject({ ok: true, bereich: "Team/ops", startseite: "Team/ops/Übersicht.md", abgeschnitten: [], hinweise: [] });
      expect(paths(run)).toEqual(["Team/ops/Übersicht.md", "Team/ops/Entscheidung.md", "Team/ops/Runbook.md"]);
      for (const entry of run.json.karten as Array<{ version: string; hash: string; gliederung: string; titel: string; typ: string }>) {
        expect(entry.version).toBeTruthy();
        expect(entry.hash).toMatch(/^[0-9a-f]{16}$/);
        expect(entry.gliederung).toContain("Regel");
        expect(entry.typ).toBeTruthy();
      }
      const standard = ok(cli(["agent", "context", "--vault", v], key));
      expect(standard.json.bereich).toBe("Team/coder");
      expect(paths(standard)).toEqual(["Team/coder/Übersicht.md", "Team/ops/Runbook.md"]);
      // Ohne Startseite: klarer Fehler mit Code.
      const missing = cli(["agent", "context", "--bereich", "Team/gibtsnicht", "--vault", v], key);
      expect(missing.code).toBe(1);
      expect(missing.json).toMatchObject({ ok: false, code: "startseite_fehlt" });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("K2: unverifizierte, generated und nach verified geänderte Karten stehen nur unter hinweise, ohne Inhalt @t1300", () => {
    const { dir, v } = vault({
      "Team/ops/Übersicht.md": start(["[[Team/ops/Frei]]", "[[Team/ops/Unverifiziert]]", "[[Team/ops/Generiert]]", "[[Team/ops/Geaendert]]"]),
      "Team/ops/Frei.md": card("Frei"),
      "Team/ops/Unverifiziert.md": card("Unverifiziert", { verifiedBy: null, text: `${GEHEIM}-u` }),
      "Team/ops/Generiert.md": card("Generiert", { verifiedBy: null, generated: true, text: `${GEHEIM}-g` }),
      "Team/ops/Geaendert.md": card("Geaendert", { staleSignOff: true, text: `${GEHEIM}-c` }),
    });
    try {
      const key = agent(v, "coder", "read");
      const run = ok(cli(["agent", "context", "--bereich", "Team/ops", "--vault", v], key));
      expect(paths(run)).toEqual(["Team/ops/Übersicht.md", "Team/ops/Frei.md"]);
      expect(run.json.hinweise).toEqual([
        { pfad: "Team/ops/Unverifiziert.md", grund: "nicht_verifiziert" },
        { pfad: "Team/ops/Generiert.md", grund: "generated" },
        { pfad: "Team/ops/Geaendert.md", grund: "outdated" },
      ]);
      expect(run.stdout).not.toContain(GEHEIM);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("K3: type: skill steht als typ skill in der Ausgabe @t1300", () => {
    const { dir, v } = vault({ "Team/ops/Übersicht.md": start(["[[Team/ops/Skill]]", "[[Team/ops/Regel]]"]), "Team/ops/Skill.md": card("Skill Alpha", { type: "skill" }), "Team/ops/Regel.md": card("Regel") });
    try {
      const run = ok(cli(["agent", "context", "--bereich", "Team/ops", "--vault", v], agent(v, "coder", "read")));
      const byPath = Object.fromEntries((run.json.karten as Array<{ pfad: string; typ: string }>).map((entry) => [entry.pfad, entry.typ]));
      expect(byPath["Team/ops/Skill.md"]).toBe("skill");
      expect(byPath["Team/ops/Regel.md"]).toBe("karte");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("K4: ein Link in einen Bereich ohne Leserecht erhöht nur ausgeblendet; Pfad und Inhalt stehen nirgends @t1300", () => {
    const { dir, v } = vault({
      "Team/ops/Übersicht.md": start(["[[Team/ops/Offen]]", "[[Privat/Gehalt]]"]),
      "Team/ops/Offen.md": card("Offen"),
      "Privat/Gehalt.md": card("Gehalt", { text: GEHEIM }),
    });
    try {
      const key = agent(v, "coder", "read", ["Privat=kein"]);
      const run = ok(cli(["agent", "context", "--bereich", "Team/ops", "--vault", v], key));
      expect(run.json.ausgeblendet).toBe(1);
      expect(paths(run)).toEqual(["Team/ops/Übersicht.md", "Team/ops/Offen.md"]);
      expect(run.json.hinweise).toEqual([]);
      for (const leak of ["Privat", "Gehalt", GEHEIM]) expect(run.stdout + run.stderr).not.toContain(leak);
      // Die Person ohne Agentenschlüssel sieht die Karte.
      const person = ok(cli(["agent", "context", "--bereich", "Team/ops", "--vault", v]));
      expect(paths(person)).toContain("Privat/Gehalt.md");
      expect(person.json.ausgeblendet).toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("K5: ein Agent legt eine Karte an und setzt verified selbst: sie steht nicht in seinem Kontext, auch nicht nach dem Aktualisieren @t1300", () => {
    const { dir, v } = vault({ "Team/ops/Übersicht.md": start([]) });
    try {
      const key = agent(v, "coder", "kein", ["Team/ops=write"]);
      const [created] = mcp(v, key, [
        {
          name: "bloommd_create_map",
          args: { area: "Team/ops", title: "Mein Skill", nodes: [{ title: "Regel", content: "Mach es so." }], status: "bestätigt", owner: "coder", review_by: FUTURE, verified: { by: "coder", at: "2026-12-01" }, source: "Test" },
        },
      ]);
      expect(created!.isError, created!.text).toBe(false);
      const skillPath = created!.json.path as string;
      // Die Startseite der Person verweist auf die Karte; der Agent hat sie nicht freigegeben und kann es nicht.
      writeFileSync(path.join(v, "Team/ops/Übersicht.md"), start([`[[${skillPath.replace(/\.md$/, "")}]]`]));
      const first = ok(cli(["agent", "context", "--bereich", "Team/ops", "--vault", v], key));
      expect(paths(first)).toEqual(["Team/ops/Übersicht.md"]);
      expect(first.json.hinweise).toHaveLength(1);
      expect(first.json.hinweise[0].pfad).toBe(skillPath);
      expect(first.stdout).not.toContain("Mach es so");
      // Aktualisieren: Text ändern und verified neu setzen.
      const map = mcp(v, key, [{ name: "bloommd_get_map", args: { path: skillPath } }])[0]!;
      const nodeId = (map.json.nodes as Array<{ id: string; title: string }>).find((node) => node.title === "Regel")!.id;
      const [updated] = mcp(v, key, [{ name: "bloommd_update_map", args: { path: skillPath, nodes: [{ id: nodeId, content: "Mach es anders.", contentMode: "replace" }], verified: { by: "coder", at: "2026-12-05" }, source: "Test" } }]);
      expect(updated!.isError, updated!.text).toBe(false);
      const second = ok(cli(["agent", "context", "--bereich", "Team/ops", "--vault", v], key));
      expect(paths(second)).toEqual(["Team/ops/Übersicht.md"]);
      expect(second.stdout).not.toContain("Mach es anders");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("K6: über dem Limit stehen die übrigen Karten vollständig unter abgeschnitten; keine Karte erscheint halb @t1300", () => {
    const big = (name: string) => card(name, { text: `${name} `.repeat(150) });
    const { dir, v } = vault({
      "Team/ops/Übersicht.md": start(["[[Team/ops/Aaa]]", "[[Team/ops/Bbb]]", "[[Team/ops/Ccc]]"]),
      "Team/ops/Aaa.md": big("Aaa"),
      "Team/ops/Bbb.md": big("Bbb"),
      "Team/ops/Ccc.md": big("Ccc"),
    });
    try {
      const key = agent(v, "coder", "read");
      const all = ok(cli(["agent", "context", "--bereich", "Team/ops", "--vault", v], key));
      expect(all.json.abgeschnitten).toEqual([]);
      const limit = (all.json.zeichen as number) - 100;
      const cut = ok(cli(["agent", "context", "--bereich", "Team/ops", "--max-zeichen", String(limit), "--vault", v], key));
      expect(paths(cut)).toEqual(["Team/ops/Übersicht.md", "Team/ops/Aaa.md", "Team/ops/Bbb.md"]);
      expect((cut.json.abgeschnitten as Array<{ pfad: string }>).map((entry) => entry.pfad)).toEqual(["Team/ops/Ccc.md"]);
      expect(cut.json.zeichen).toBeLessThanOrEqual(limit);
      expect(cut.stdout).not.toContain("Ccc Ccc");
      // Ungültiges Limit: klarer Fehler.
      expect(cli(["agent", "context", "--bereich", "Team/ops", "--max-zeichen", "5", "--vault", v], key).json.code).toBe("ungueltige_eingabe");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("K7: CLI und MCP liefern dieselben Karten; --stand verhält sich wie bisher @t1300", () => {
    const { dir, v } = vault({
      "Team/ops/Übersicht.md": start(["[[Team/ops/Eins]]", "[[Team/ops/Zwei]]"]),
      "Team/ops/Eins.md": card("Eins", { type: "skill" }),
      "Team/ops/Zwei.md": card("Zwei", { verifiedBy: null }),
    });
    try {
      const key = agent(v, "coder", "read");
      const viaCli = ok(cli(["agent", "context", "--bereich", "Team/ops", "--vault", v], key));
      const [viaMcp] = mcp(v, key, [{ name: "bloommd_agent_context", args: { bereich: "Team/ops" } }]);
      expect(viaMcp!.isError, viaMcp!.text).toBe(false);
      expect(viaMcp!.json).toEqual(viaCli.json);
      expect(paths(viaCli)).toEqual(["Team/ops/Übersicht.md", "Team/ops/Eins.md"]);
      // `--stand` wie bisher: der festgeschriebene Text, auch nach einer Änderung.
      ok(cli(["agent", "stand", "anlegen", "v1", "Team/ops/Eins.md", "--vault", v]));
      writeFileSync(path.join(v, "Team/ops/Eins.md"), card("Eins", { text: "Neu" }));
      const stand = ok(cli(["agent", "context", "--stand", "v1", "--vault", v], key));
      expect(stand.json).toMatchObject({ ok: true, stand: "v1", karten: [expect.objectContaining({ pfad: "Team/ops/Eins.md" })] });
      expect(stand.stdout).toContain("Regel von Eins");
      expect(stand.stdout).not.toContain("Neu");
      expect(cli(["agent", "context", "--stand", "gibtsnicht", "--vault", v], key).json.code).toBe("stand_unbekannt");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("K8: nicht freigegebene Startseite und zu kleines Limit sind Fehler mit Code und Exit 1, es wird nichts geladen @t1300", () => {
    const { dir, v } = vault({
      "Team/ops/Übersicht.md": card("Übersicht", { type: "team-bereich", links: ["[[Team/ops/Frei]]"], text: "Startseite ".repeat(100) }),
      "Team/ops/Frei.md": card("Frei"),
      "Team/entwurf/Übersicht.md": card("Übersicht", { type: "team-bereich", verifiedBy: null, text: `${GEHEIM}-s` }),
    });
    try {
      const key = agent(v, "coder", "read");
      const unfree = cli(["agent", "context", "--bereich", "Team/entwurf", "--vault", v], key);
      expect(unfree.code).toBe(1);
      expect(unfree.json).toMatchObject({ ok: false, code: "startseite_nicht_freigegeben" });
      expect(unfree.json.karten).toBeUndefined();
      expect(unfree.stdout).not.toContain(GEHEIM);
      // Passt schon die Startseite nicht ins Limit: limit_zu_klein, keine halbe Seite.
      const tight = cli(["agent", "context", "--bereich", "Team/ops", "--max-zeichen", "500", "--vault", v], key);
      expect(tight.code).toBe(1);
      expect(tight.json).toMatchObject({ ok: false, code: "limit_zu_klein", pfad: "Team/ops/Übersicht.md" });
      expect(tight.json.karten).toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
