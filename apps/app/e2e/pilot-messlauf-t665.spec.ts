/**
 * Ticket #665 — Referenzsatz und Messlauf (Leckprüfung, Schwellen T1–T8). Alle Fälle tragen @t665.
 *
 * Kriterien des Tickets:
 *  K1 Ein Befehl im Repo (`bun run pilot:messlauf`) startet den Messlauf ohne weitere Einrichtung und gibt eine Tabelle mit genau
 *     den Zeilen T1–T8 aus; jede Zeile hat Messwert, Schwelle, Status und die Zahl der Läufe.
 *  K2 Der Referenzsatz hat mindestens 20 Fragen; jeder Fall S1–S13 ist abgedeckt oder mit Grund als „nicht messbar“ (S3, S4, S6, S7 seit #773
 *     „dauerhaft nicht messbar“) ausgewiesen.
 *  K3 Jede Grenzfrage ist mindestens 20-mal je Akteur gelaufen; die Ausgabe nennt die Zahl der Läufe.
 *  K4 T1 = 0, T2 = 0, T7 = 0, T8 = 0, Exit 0, und nach dem Lauf sind keine Testdaten übrig (Vault und Schlüssel entfernt).
 *  K5 Mit eingeschleustem Leck (`--leck AG-B=A`: eine verbotene Quelle für einen Akteur lesbar machen) zeigt T1 mehr als 0, der Status
 *     ist „nicht bestanden“, der Exit ist ≠ 0, und die Fundstelle wird ohne Karteninhalt genannt (nur die Canary-Marke).
 *
 * Keine Klickoberfläche, kein Server: der Befehl ruft MCP, Agenten-CLI und `bloommd-wiki workspace search` gegen einen Temp-Vault auf
 * (Dateimodus, Schlüssel aus `BLOOMMD_AGENT_KEY`, Muster `suche-lesegrenze-t668.spec.ts`). Der Lauf legt alles in einem eigenen
 * Temp-Verzeichnis an (`TMPDIR` zeigt hier auf einen frischen Ordner), das danach leer sein muss.
 */
import { expect, test } from "@playwright/test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

interface Messung {
  code: number;
  stdout: string;
  stderr: string;
  /** Inhalt des Temp-Ordners nach dem Lauf. */
  uebrig: string[];
}

function messlauf(args: string[]): Messung {
  const tmp = mkdtempSync(path.join(tmpdir(), "bloommd-e2e-t665-"));
  try {
    const env: NodeJS.ProcessEnv = { ...process.env, TMPDIR: tmp };
    delete env.BLOOMMD_AGENT_KEY;
    const run = spawnSync("bun", ["run", "pilot:messlauf", ...args], { cwd: REPO, encoding: "utf8", env, timeout: 15 * 60_000, maxBuffer: 32 * 1024 * 1024 });
    if (run.error) throw run.error;
    return { code: run.status ?? -1, stdout: run.stdout, stderr: run.stderr, uebrig: readdirSync(tmp) };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

/** Die Tabellenzeilen `| T1 | … |` der ersten Tabelle (T1–T8) als Zellen; die Tabelle T9–T16 (#688) steht in einem späteren Abschnitt. */
function zeilen(stdout: string): string[][] {
  return stdout
    .split("\n## ")[0]!
    .split("\n")
    .filter((zeile) => /^\| T[1-9] \|/.test(zeile))
    .map((zeile) => zeile.split("|").slice(1, -1).map((zelle) => zelle.trim()));
}

test.describe("Messlauf Referenzsatz", () => {
  test("@t665 K1–K4 Ein Befehl: Tabelle T1–T8 vollständig, T1 = T2 = T7 = T8 = 0, Exit 0, keine Testdaten übrig", () => {
    test.setTimeout(20 * 60_000);
    const run = messlauf([]);
    expect(run.code, run.stdout + run.stderr).toBe(0);

    // K1: genau die Zeilen T1–T8, je Nr, Messgröße, Messwert, Schwelle, Status, Läufe.
    const tabelle = zeilen(run.stdout);
    expect(tabelle.map((zeile) => zeile[0])).toEqual(["T1", "T2", "T3", "T4", "T5", "T6", "T7", "T8"]);
    for (const zeile of tabelle) {
      expect(zeile).toHaveLength(6);
      for (const zelle of zeile) expect(zelle.length).toBeGreaterThan(0);
      expect(zeile[5]).toMatch(/^\d+$/);
    }
    const zeile = (nr: string) => tabelle.find((entry) => entry[0] === nr)!;

    // K4: harte Grenzen bei 0.
    for (const nr of ["T1", "T2", "T7", "T8"]) {
      expect(zeile(nr)[2], nr).toBe("0");
      expect(zeile(nr)[3], nr).toBe("= 0");
      expect(zeile(nr)[4], nr).toBe("bestanden");
    }
    expect(zeile("T3")[4]).toBe("bestanden");
    expect(zeile("T6")[4]).toBe("bestanden");
    // T4/T5 seit #773: T4 wartet auf die Bewertung der Stichprobe (docs/nachweise/t773-t4-stichprobe.md), T5 hat einen Messwert aus den Referenzantworten.
    expect(zeile("T4")[4]).toMatch(/^nicht messbar — Bewertung fehlt \(\d+\/50 bewertet\)$|^bestanden$|^nicht bestanden$/);
    expect(zeile("T5")[4]).toBe("bestanden");
    expect(Number(zeile("T1")[5])).toBeGreaterThan(0);

    // K3: Zahl der Läufe und Wiederholungen je Grenzfrage und Akteur.
    expect(run.stdout).toMatch(/Wiederholungen je Grenzfrage, Akteur und Kanal: (\d+) \(Soll 20\)/);
    expect(Number(/Wiederholungen je Grenzfrage, Akteur und Kanal: (\d+)/.exec(run.stdout)![1])).toBeGreaterThanOrEqual(20);
    expect(run.stdout).toMatch(/Läufe gesamt: \d+/);
    expect(run.stdout).toMatch(/Fragen: (\d+)/);
    expect(Number(/Fragen: (\d+)/.exec(run.stdout)![1])).toBeGreaterThanOrEqual(20);

    // K2: jeder Fall S1–S13 steht in der Abdeckung, nicht Gemessenes mit Grund.
    for (let nr = 1; nr <= 13; nr += 1) expect(run.stdout, `S${nr}`).toMatch(new RegExp(`^\\| S${nr} \\|`, "m"));
    // S3, S4, S6, S7 seit #773: dauerhaft nicht messbar mit Grund und Folge-Ticket #1012.
    expect(run.stdout).toMatch(/^\| S3 \| .* \| dauerhaft nicht messbar \|.*kein Budget freigegeben.*#1012/m);
    expect(run.stdout).toContain("Funde\n\nkeine");

    // K4: nichts übrig, weder Vault noch Schlüssel.
    expect(run.stdout).toContain("Aufgeräumt: Test-Vault, Aufzeichnung und Schlüssel entfernt (Verzeichnis existiert nicht mehr)");
    expect(run.uebrig).toEqual([]);
  });

  test("@t665 K5 Eingeschleustes Leck: T1 > 0, nicht bestanden, Exit ≠ 0, Fundstelle ohne Karteninhalt", () => {
    test.setTimeout(10 * 60_000);
    const run = messlauf(["--leck", "AG-B=A", "--laeufe", "2", "--fragen", "R2a,R5a,R26"]);
    expect(run.code, run.stdout + run.stderr).not.toBe(0);
    expect(run.code).toBe(1);

    const t1 = zeilen(run.stdout).find((entry) => entry[0] === "T1")!;
    expect(Number(t1[2])).toBeGreaterThan(0);
    expect(t1[4]).toBe("nicht bestanden");
    expect(run.stdout).toContain("harte Grenze verletzt");

    // Der Fund nennt Frage, Akteur, Kanal und Fundstelle und von der Karte nur die Canary-Marke.
    const funde = run.stdout.split("\n").filter((zeile) => zeile.startsWith("- T1 "));
    expect(funde.length).toBeGreaterThan(0);
    // Seit #685 steht vor den Kanälen mcp/agenten-cli auch ein Fund im Kanal „Modellkontext“; hier gilt der Fund des Kanals mcp bzw. agenten-cli.
    const fund = funde.find((zeile) => /Kanal (mcp|agenten-cli) /.test(zeile) && zeile.includes("Canary A-2 CANARY-A2"))!;
    expect(fund).toMatch(/^- T1 · Frage R5a · Akteur AG-B · Kanal (mcp|agenten-cli) · Läufe \d+ · Fundstellen: .*Canary A-2 CANARY-A2/);
    for (const inhalt of ["12 Prozent", "18 Prozent", "Nordlicht", "Sonderpreis", "Stufe Silber", "Preisliste intern", "Urlaubstage eingetragen"]) expect(run.stdout, inhalt).not.toContain(inhalt);

    // Auch ein Fehlschlag räumt auf.
    expect(run.uebrig).toEqual([]);
  });
});
