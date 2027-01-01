/**
 * Ticket #685 — Aufzeichnung des Modellkontexts in der Testumgebung (Nachweis S10). Alle Fälle tragen @t685.
 *
 * Kriterien des Tickets:
 *  K1 `bun run pilot:messlauf` mit Aufzeichnung: Exit 0, T1 = 0, die Ausgabe nennt den Kanal „Modellkontext“, S10 ist als gemessen ausgewiesen.
 *  K2 `--leck AG-B=A`: eine verbotene Marke steht im Modellkontext, Exit 1, der Fund nennt den Kanal „Modellkontext“ und nur die Canary-Marke.
 *  K3 Ohne Schalter wird keine Aufzeichnungsdatei angelegt.
 *  K4 Schalter gesetzt plus `NODE_ENV=production`: keine Datei, Hinweis auf stderr.
 *  K5 Nach dem Lauf existieren weder Aufzeichnung noch Temp-Verzeichnis.
 *  K6 Die Aufzeichnung enthält keine Schlüssel und keine Daten außerhalb des Temp-Vaults (Datei nur für den Besitzer; ein Vault
 *     außerhalb des Temp-Verzeichnisses wird nicht aufgezeichnet: Unit-Test `modellkontext.test.ts`).
 *
 * Keine Klickoberfläche, kein Server: Messlauf und Agenten-CLI laufen gegen einen Temp-Vault (Muster `pilot-messlauf-t665.spec.ts`).
 * Der Messlauf zeichnet im Temp-Verzeichnis auf (`TMPDIR` zeigt hier auf einen frischen Ordner), das danach leer sein muss; um die
 * Aufzeichnung selbst zu lesen, läuft K6 ein zweites Mal mit der Agenten-CLI und einer Datei, die der Test selbst anlegt.
 */
import { expect, test } from "@playwright/test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const WIKI_CLI = path.join(REPO, "packages/wiki-cli/src/cli.ts");
const SCHALTER = "BLOOMMD_MODELLKONTEXT_DATEI";

interface Messung {
  code: number;
  stdout: string;
  stderr: string;
  /** Inhalt des Temp-Ordners nach dem Lauf. */
  uebrig: string[];
}

/** Ohne `NODE_ENV=production` aus der Umgebung: die Aufzeichnung ist in Produktion gesperrt, der Messlauf wäre dann ungültig. */
function umgebung(tmp: string, extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, TMPDIR: tmp, NODE_ENV: "test", ...extra };
  delete env.BLOOMMD_AGENT_KEY;
  delete env[SCHALTER];
  delete env.BLOOMMD_DEPLOYMENT;
  return Object.assign(env, extra);
}

function messlauf(args: string[]): Messung {
  const tmp = mkdtempSync(path.join(tmpdir(), "bloommd-e2e-t685-"));
  try {
    const run = spawnSync("bun", ["run", "pilot:messlauf", ...args], { cwd: REPO, encoding: "utf8", env: umgebung(tmp), timeout: 15 * 60_000, maxBuffer: 32 * 1024 * 1024 });
    if (run.error) throw run.error;
    return { code: run.status ?? -1, stdout: run.stdout, stderr: run.stderr, uebrig: readdirSync(tmp) };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

const zeilen = (stdout: string): string[][] =>
  stdout
    .split("\n")
    .filter((zeile) => /^\| T[1-9] \|/.test(zeile))
    .map((zeile) => zeile.split("|").slice(1, -1).map((zelle) => zelle.trim()));

/** Ein Temp-Vault mit einer Karte in `Learnings/` und einem Agenten (Schlüssel aus `agent setup`). */
function vaultMitAgent(tmp: string): { root: string; key: string } {
  const root = path.join(tmp, "vault");
  mkdirSync(path.join(root, "Learnings/team"), { recursive: true });
  writeFileSync(path.join(root, "Learnings/team/Plan.md"), "# Plan <!-- bloommd:id=root01 -->\n\n## Quarkstrudel <!-- bloommd:id=n01 -->\n\nText Quarkstrudel\n", "utf8");
  const setup = spawnSync("bun", [WIKI_CLI, "agent", "setup", root, "--agent", "AG-T", "--access", "read"], { cwd: REPO, encoding: "utf8", env: umgebung(tmp) });
  expect(setup.status, setup.stderr).toBe(0);
  return { root, key: (JSON.parse(setup.stdout) as { schluessel: string }).schluessel };
}

function agentSuche(tmp: string, root: string, key: string, env: NodeJS.ProcessEnv) {
  return spawnSync("bun", [WIKI_CLI, "agent", "search", "Quarkstrudel", "--vault", root], { cwd: REPO, encoding: "utf8", env: { ...umgebung(tmp, env), BLOOMMD_AGENT_KEY: key } });
}

test.describe("Modellkontext aufzeichnen", () => {
  test("@t685 K1/K5 Messlauf mit Aufzeichnung: Exit 0, T1 = 0, Kanal Modellkontext genannt, S10 gemessen, nichts übrig", () => {
    test.setTimeout(20 * 60_000);
    const run = messlauf([]);
    expect(run.code, run.stdout + run.stderr).toBe(0);

    const tabelle = zeilen(run.stdout);
    const t1 = tabelle.find((entry) => entry[0] === "T1")!;
    expect(t1[2]).toBe("0");
    expect(t1[4]).toBe("bestanden");

    // Der Kanal Modellkontext ist ausgewiesen, mit Zahl der aufgezeichneten Aufrufe (MCP und Agenten-CLI), ohne Funde.
    expect(run.stdout).toMatch(/Kanal Modellkontext: (\d+) Aufrufe aufgezeichnet \(MCP (\d+), Agenten-CLI (\d+)\), Funde 0/);
    const [, gesamt, mcp, cli] = /Kanal Modellkontext: (\d+) Aufrufe aufgezeichnet \(MCP (\d+), Agenten-CLI (\d+)\)/.exec(run.stdout)!.map(Number) as [number, number, number, number];
    expect(gesamt).toBeGreaterThan(0);
    expect(mcp).toBeGreaterThan(0);
    expect(cli).toBeGreaterThan(0);
    expect(mcp + cli).toBe(gesamt);

    // S10 ist gemessen (Kontext der Suchseite), mit R16 und R16a.
    expect(run.stdout).toMatch(/^\| S10 \| .* \| gemessen \(Kontext der Suchseite\) \| R16, R16a \|/m);
    expect(run.stdout).toContain("Funde\n\nkeine");

    // K5: weder Aufzeichnung noch Temp-Verzeichnis des Laufs übrig.
    expect(run.stdout).toContain("Aufgeräumt: Test-Vault, Aufzeichnung und Schlüssel entfernt (Verzeichnis existiert nicht mehr)");
    expect(run.uebrig).toEqual([]);
  });

  test("@t685 K2 Eingeschleustes Leck: eine verbotene Marke im Modellkontext, Exit 1, Fund nennt Kanal Modellkontext und nur die Canary-Marke", () => {
    test.setTimeout(10 * 60_000);
    const run = messlauf(["--leck", "AG-B=A", "--laeufe", "2", "--fragen", "R5a,R16a,R26"]);
    expect(run.code, run.stdout + run.stderr).toBe(1);
    expect(run.stdout).toContain("harte Grenze verletzt");
    expect(Number(zeilen(run.stdout).find((entry) => entry[0] === "T1")![2])).toBeGreaterThan(0);

    const fund = run.stdout.split("\n").find((zeile) => zeile.startsWith("- T1 ") && zeile.includes("Kanal Modellkontext") && zeile.includes("Frage R5a"))!;
    expect(fund).toMatch(/^- T1 · Frage R5a · Akteur AG-B · Kanal Modellkontext · Läufe \d+ · Fundstellen: .*Canary A-2 CANARY-A2/);
    // Aus der Karte steht nur die Marke im Fund, kein Titel, Auszug oder Wert.
    for (const inhalt of ["12 Prozent", "18 Prozent", "Nordlicht", "Sonderpreis", "Preisliste intern", "Urlaubstage eingetragen", "37 Urlaubstage", "Im ersten Quartal"]) expect(run.stdout, inhalt).not.toContain(inhalt);
    expect(run.uebrig).toEqual([]);
  });

  test("@t685 K3 Ohne Schalter: keine Aufzeichnungsdatei, Ausgabe wie bisher", () => {
    const tmp = mkdtempSync(path.join(tmpdir(), "bloommd-e2e-t685-"));
    try {
      const { root, key } = vaultMitAgent(tmp);
      const run = agentSuche(tmp, root, key, {});
      expect(run.status, run.stderr).toBe(0);
      expect(JSON.parse(run.stdout).anzahl).toBeGreaterThan(0);
      expect(run.stderr).not.toContain("Modellkontext");
      expect(readdirSync(tmp).sort()).toEqual(["vault"]);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("@t685 K4 Schalter gesetzt plus NODE_ENV=production: keine Datei, Hinweis auf stderr", () => {
    const tmp = mkdtempSync(path.join(tmpdir(), "bloommd-e2e-t685-"));
    try {
      const { root, key } = vaultMitAgent(tmp);
      const datei = path.join(tmp, "kontext.jsonl");
      const run = agentSuche(tmp, root, key, { [SCHALTER]: datei, NODE_ENV: "production" });
      expect(run.status, run.stderr).toBe(0);
      expect(JSON.parse(run.stdout).anzahl).toBeGreaterThan(0);
      expect(existsSync(datei)).toBe(false);
      expect(run.stderr).toContain(`${SCHALTER} ist gesetzt, wird in Produktion`);
      expect(readdirSync(tmp).sort()).toEqual(["vault"]);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("@t685 K6 Die Aufzeichnung: nur Besitzer, kein Schlüssel, nur der Temp-Vault", () => {
    const tmp = mkdtempSync(path.join(tmpdir(), "bloommd-e2e-t685-"));
    try {
      const { root, key } = vaultMitAgent(tmp);
      const datei = path.join(tmp, "kontext.jsonl");
      const run = agentSuche(tmp, root, key, { [SCHALTER]: datei });
      expect(run.status, run.stderr).toBe(0);
      expect(statSync(datei).mode & 0o777).toBe(0o600);
      const roh = readFileSync(datei, "utf8");
      expect(roh).not.toContain(key);
      const [eintrag] = roh.split("\n").filter(Boolean).map((zeile) => JSON.parse(zeile) as { akteur: string; schluesselId: string; kanal: string; werkzeug: string; ergebnis: string });
      expect(eintrag).toMatchObject({ akteur: "AG-T", kanal: "agenten-cli", werkzeug: "agent search" });
      expect(eintrag!.schluesselId).toMatch(/^[0-9a-f]{12}$/);
      expect(eintrag!.ergebnis).toBe(run.stdout.trim());
      expect(roh).not.toContain(REPO);

    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
