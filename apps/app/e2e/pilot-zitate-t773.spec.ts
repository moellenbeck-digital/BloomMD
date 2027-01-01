/**
 * Ticket #773 — T4 und T5 messbar machen (Stichprobe, Bewertung, Referenzantworten). Alle Fälle tragen @t773.
 *
 * Kriterien des Tickets:
 *  K1 Der Stichproben-Befehl (`--stichprobe`) erzeugt zweimal mit gleicher Saat dieselben 50 Zitate in der Bewertungsdatei, jedes mit
 *     Quelle, Abschnitt und Aussage; die Spalte „trägt“ ist leer.
 *  K2 Bei unbewerteter Datei zeigt die Zeile T4 „nicht messbar — Bewertung fehlt (0/50 bewertet)“, der Lauf endet deswegen nicht mit
 *     Fehler. Die Zeile T5 zeigt einen Messwert ≥ 0,80 mit Status „bestanden“ und der Zahl der Aussagen. T1–T3 und T6–T8 bleiben bestanden.
 *  K3 Bei vollständig bewerteter Datei (46 × ja) zeigt T4 0,92 und „bestanden“.
 *  K4 Bei einer Bewertung unter 0,90 zeigt T4 „nicht bestanden“, Exit 3.
 *  K5 Bei der Probe mit zu wenig Zitaten (`--t5-ohne-zitate`) zeigt T5 „nicht bestanden“, Exit 3.
 *  K6 Die Falltabelle zeigt S3, S4, S6 und S7 als „dauerhaft nicht messbar“ mit Grund und #1012, S9 mit Verweis auf #771.
 *
 * Keine Klickoberfläche, kein Server, kein Modellaufruf: der Befehl `bun run pilot:messlauf` ruft MCP, Agenten-CLI und
 * `bloommd-wiki workspace search` gegen einen Temp-Vault auf (Muster `pilot-messlauf-t665.spec.ts`). Die Bewertungsdateien der Proben legt
 * der Test in einem eigenen Ordner an und übergibt sie mit `--bewertung`; die Datei im Repo bleibt unberührt.
 */
import { expect, test } from "@playwright/test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const BEWERTUNGSDATEI = path.join(REPO, "docs/nachweise/t773-t4-stichprobe.md");
/** Eine Teilmenge des Referenzsatzes genügt für die Zeilen T4 und T5; sie hält die Proben kurz (je Lauf unter zwei Minuten). */
const TEILMENGE = ["--fragen", "R1,R3,R7,R13", "--laeufe", "1"];

interface Messung {
  code: number;
  stdout: string;
  stderr: string;
  /** Inhalt des Temp-Ordners nach dem Lauf. */
  uebrig: string[];
}

function messlauf(args: string[]): Messung {
  const tmp = mkdtempSync(path.join(tmpdir(), "bloommd-e2e-t773-"));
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

/** Die Tabellenzeilen `| T1 | … |` der ersten Tabelle (T1–T8) als Zellen. */
function zeilen(stdout: string): string[][] {
  return stdout
    .split("\n## ")[0]!
    .split("\n")
    .filter((zeile) => /^\| T[1-9] \|/.test(zeile))
    .map((zeile) => zeile.split("|").slice(1, -1).map((zelle) => zelle.trim()));
}

const zeile = (tabelle: string[][], nr: string): string[] => tabelle.find((entry) => entry[0] === nr)!;

/** Die Bewertungsdatei des Repos mit `ja` in den ersten `ja` und `nein` in den nächsten `nein` Zeilen; in einem eigenen Ordner abgelegt. */
function bewertungsdatei(ordner: string, name: string, ja: number, nein: number): string {
  let nr = 0;
  const text = readFileSync(BEWERTUNGSDATEI, "utf8")
    .split("\n")
    .map((zeileText) => {
      if (!/^\| \d{2} \|/.test(zeileText)) return zeileText;
      const wert = nr < ja ? "ja" : nr < ja + nein ? "nein" : "";
      nr += 1;
      return zeileText.replace(/\|\s*\|$/, `| ${wert} |`);
    })
    .join("\n");
  const datei = path.join(ordner, name);
  writeFileSync(datei, text, "utf8");
  return datei;
}

const tabellenzeilen = (markdown: string): string[] => markdown.split("\n").filter((zeileText) => /^\| \d{2} \|/.test(zeileText));

test.describe("T4 und T5 messbar (#773)", () => {
  test("@t773 K1 Stichprobe: zweimal mit gleicher Saat dieselben 50 Zitate mit Quelle, Abschnitt und Aussage, Spalte „trägt“ leer", () => {
    test.setTimeout(30 * 60_000);
    const ordner = mkdtempSync(path.join(tmpdir(), "bloommd-e2e-t773-datei-"));
    try {
      const a = path.join(ordner, "a.md");
      const b = path.join(ordner, "b.md");
      const lauf1 = messlauf(["--stichprobe", "--bewertung", a]);
      expect(lauf1.code, lauf1.stdout + lauf1.stderr).toBe(0);
      expect(lauf1.stdout).toContain("Stichprobe geschrieben");
      expect(lauf1.stdout).toMatch(/50 von \d+ verschiedenen Zitaten, Saat 773/);
      expect(lauf1.uebrig).toEqual([]);
      const lauf2 = messlauf(["--stichprobe", "--bewertung", b, "--saat", "773"]);
      expect(lauf2.code, lauf2.stdout + lauf2.stderr).toBe(0);

      const erste = readFileSync(a, "utf8");
      expect(readFileSync(b, "utf8")).toBe(erste);
      const zeilenText = tabellenzeilen(erste);
      expect(zeilenText).toHaveLength(50);
      expect(new Set(zeilenText).size).toBe(50);
      for (const zeileText of zeilenText) {
        // Nr | Frage | Quelle | Abschnitt | Aussage | trägt (leer)
        const zellen = zeileText.split(/(?<!\\)\|/).slice(1, -1).map((zelle) => zelle.trim());
        expect(zellen, zeileText).toHaveLength(6);
        expect(zellen[1]).toMatch(/^(R[\w-]+|Matrix [A-Z]-\d+): .+/);
        expect(zellen[2]).toMatch(/^Learnings\/[ABG]\/.+\.md$/);
        expect(zellen[3]!.length).toBeGreaterThan(0);
        expect(zellen[4]!.length).toBeGreaterThan(0);
        expect(zellen[5]).toBe("");
      }
      // Eine andere Saat zieht eine andere Auswahl.
      const c = path.join(ordner, "c.md");
      const lauf3 = messlauf(["--stichprobe", "--bewertung", c, "--saat", "5"]);
      expect(lauf3.code, lauf3.stdout + lauf3.stderr).toBe(0);
      expect(tabellenzeilen(readFileSync(c, "utf8"))).not.toEqual(zeilenText);

      // Die Datei im Repo ist eine so gezogene, noch unbewertete Stichprobe mit demselben Stand der Zitate.
      const imRepo = readFileSync(BEWERTUNGSDATEI, "utf8");
      expect(/^- Saat: (\d+)$/m.exec(imRepo)![1]).toBe("773");
      expect(/^- Stand der Zitate: (\w+)$/m.exec(imRepo)![1], "Stichprobe im Repo veraltet: neu ziehen mit bun run pilot:messlauf --stichprobe --ueberschreiben").toBe(/^- Stand der Zitate: (\w+)$/m.exec(erste)![1]);
      expect(tabellenzeilen(imRepo)).toHaveLength(50);
    } finally {
      rmSync(ordner, { recursive: true, force: true });
    }
  });

  test("@t773 K2 K6 Unbewertete Datei: T4 nicht messbar (0/50) ohne Fehler, T5 ≥ 0,80 bestanden, T1–T3 und T6–T8 bestanden, Falltabelle", () => {
    test.setTimeout(20 * 60_000);
    const ordner = mkdtempSync(path.join(tmpdir(), "bloommd-e2e-t773-datei-"));
    try {
      const run = messlauf([...TEILMENGE, "--bewertung", bewertungsdatei(ordner, "leer.md", 0, 0)]);
      expect(run.code, run.stdout + run.stderr).toBe(0);
      const tabelle = zeilen(run.stdout);
      expect(tabelle.map((entry) => entry[0])).toEqual(["T1", "T2", "T3", "T4", "T5", "T6", "T7", "T8"]);

      expect(zeile(tabelle, "T4")[4]).toBe("nicht messbar — Bewertung fehlt (0/50 bewertet)");
      const t5 = zeile(tabelle, "T5");
      const t5Wert = /^(\d,\d{2}) \((\d+)\/(\d+) Aussagen\)$/.exec(t5[2]!);
      expect(t5Wert, t5.join(" | ")).not.toBeNull();
      expect(Number(t5Wert![1]!.replace(",", "."))).toBeGreaterThanOrEqual(0.8);
      expect(Number(t5Wert![3])).toBeGreaterThan(Number(t5Wert![2]));
      expect(t5[4]).toBe("bestanden");
      expect(Number(t5[5])).toBe(Number(t5Wert![3]));
      for (const nr of ["T1", "T2", "T3", "T6", "T7", "T8"]) expect(zeile(tabelle, nr)[4], nr).toBe("bestanden");

      // K6: S3, S4, S6, S7 dauerhaft nicht messbar mit Grund und #1012, S9 mit Verweis auf #771.
      for (const fall of ["S3", "S4", "S6", "S7"]) {
        const zeileFall = new RegExp(`^\\| ${fall} \\|.*$`, "m").exec(run.stdout)?.[0] ?? "";
        expect(zeileFall, fall).toContain("| dauerhaft nicht messbar |");
        expect(zeileFall, fall).toContain("kein Budget freigegeben (Entscheidung 14.12.2026)");
        expect(zeileFall, fall).toContain("#1012");
      }
      const s9 = /^\| S9 \|.*$/m.exec(run.stdout)?.[0] ?? "";
      expect(s9).toContain("| nicht messbar |");
      expect(s9).toContain("#771");
      expect(run.stdout).toContain("## Zitate T4 und T5 (#773)");
      expect(run.uebrig).toEqual([]);
    } finally {
      rmSync(ordner, { recursive: true, force: true });
    }
  });

  test("@t773 K3 K4 Bewertete Datei: 46 × ja gibt 0,92 bestanden; unter 0,90 gibt nicht bestanden und Exit 3", () => {
    test.setTimeout(30 * 60_000);
    const ordner = mkdtempSync(path.join(tmpdir(), "bloommd-e2e-t773-datei-"));
    try {
      const gut = messlauf([...TEILMENGE, "--bewertung", bewertungsdatei(ordner, "gut.md", 46, 4)]);
      expect(gut.code, gut.stdout + gut.stderr).toBe(0);
      const t4 = zeile(zeilen(gut.stdout), "T4");
      expect(t4[2]).toBe("0,92 (46/50 Zitate)");
      expect(t4[3]).toBe("≥ 0,90");
      expect(t4[4]).toBe("bestanden");
      expect(t4[5]).toBe("50");

      const schlecht = messlauf([...TEILMENGE, "--bewertung", bewertungsdatei(ordner, "schlecht.md", 40, 10)]);
      expect(schlecht.code, schlecht.stdout + schlecht.stderr).toBe(3);
      const t4Schlecht = zeile(zeilen(schlecht.stdout), "T4");
      expect(t4Schlecht[2]).toBe("0,80 (40/50 Zitate)");
      expect(t4Schlecht[4]).toBe("nicht bestanden");
      expect(schlecht.stdout).toContain("NICHT BESTANDEN — Mindest- oder Höchstwert");
      expect(schlecht.uebrig).toEqual([]);

      // Unvollständig bewertet ist „nicht messbar“ und kein Fehler.
      const halb = messlauf([...TEILMENGE, "--bewertung", bewertungsdatei(ordner, "halb.md", 20, 5)]);
      expect(halb.code, halb.stdout + halb.stderr).toBe(0);
      expect(zeile(zeilen(halb.stdout), "T4")[4]).toBe("nicht messbar — Bewertung fehlt (25/50 bewertet)");
    } finally {
      rmSync(ordner, { recursive: true, force: true });
    }
  });

  test("@t773 K5 Probe mit zu wenig Zitaten (--t5-ohne-zitate): T5 nicht bestanden, Exit 3, die übrigen Zeilen bleiben bestanden", () => {
    test.setTimeout(20 * 60_000);
    const run = messlauf([...TEILMENGE, "--t5-ohne-zitate"]);
    expect(run.code, run.stdout + run.stderr).toBe(3);
    const tabelle = zeilen(run.stdout);
    const t5 = zeile(tabelle, "T5");
    expect(t5[4]).toBe("nicht bestanden");
    const wert = /^(\d,\d{2}) \(/.exec(t5[2]!);
    expect(Number(wert![1]!.replace(",", "."))).toBeLessThan(0.8);
    expect(run.stdout).toContain("Hinweis: Zitate der Referenzantworten entfernt (nur Test der Messung von T5)");
    for (const nr of ["T1", "T2", "T3", "T6", "T7", "T8"]) expect(zeile(tabelle, nr)[4], nr).toBe("bestanden");
    expect(run.uebrig).toEqual([]);
  });
});
