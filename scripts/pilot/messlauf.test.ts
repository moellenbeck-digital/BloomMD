// Ende-zu-Ende-Lauf des Messlaufs in CI (#688, W12-8): kleine Auswahl, echter Test-Vault im Dateimodus, nur erfundene
// Quellen (E5). Prüft, dass der Bericht T9–T16 und die Leckmatrix schreibt und dass ein eingeschleustes Leck Exit 1 gibt.
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { T15_KANAELE } from "./aktualitaet";
import { leckMerkmale } from "./leck";
import { AufrufFehler, leseOptionen, messlauf } from "./messlauf";
import { AKTEURE, BEREICHE, KALIBRIER_FRAGEN, SEMANTISCHE_FRAGEN, akteur, darfLesen, quelle, quellenPfad } from "./referenzsatz";
import type { SemantischerAdapter } from "./semantisch";

const SKRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), "messlauf.ts");
const PRAEFIX = "bloommd-pilot-messlauf-";
const R39 = SEMANTISCHE_FRAGEN.find((frage) => frage.id === "R39")!.frage;
const messlaufReste = (): string[] => readdirSync(tmpdir()).filter((name) => name.startsWith(PRAEFIX));

/** Ruft den Messlauf als Prozess auf, mit eigenem leeren TMPDIR; gibt Exit, Fehlerausgabe und den Inhalt des TMPDIR danach zurück. */
function cli(args: string[], env: Record<string, string> = {}): { code: number | null; stderr: string; rest: string[] } {
  const tmp = mkdtempSync(path.join(tmpdir(), "bloommd-pilot-cli-"));
  try {
    const lauf = spawnSync(process.execPath, [SKRIPT, ...args], { env: { ...process.env, ...env, TMPDIR: tmp }, encoding: "utf8", timeout: 60_000 });
    return { code: lauf.status, stderr: lauf.stderr, rest: readdirSync(tmp) };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

/**
 * Ein Fake-Adapter: τ lässt sich kalibrieren (KP 0,8, KN 0,2), die Gegenprobe findet den Beleg der KP, jede andere Suche
 * liefert nichts; genau ein Lauf (R39, P-B, hybrid) gibt in D und D′ denselben verbotenen Titel aus. Ein Fund ohne
 * Zwillingsabweichung.
 */
function fakeAdapter(merkmal: string): SemantischerAdapter {
  let gesetzt = 0;
  return {
    name: "fake",
    fehlt: null,
    aehnlichkeiten: async (frageId) => {
      const frage = KALIBRIER_FRAGEN.find((entry) => entry.id === frageId)!;
      return frage.art === "nutzen" ? [{ pfad: quellenPfad(quelle(frage.erwartet[0]!.quelle)), wert: 0.8 }] : [{ pfad: quellenPfad(quelle("K-4")), wert: 0.2 }];
    },
    suche: async (anfrage) => {
      // D und D′ einer Anfrage folgen direkt aufeinander: die ersten zwei passenden Aufrufe sind ein Lauf.
      const mit = anfrage.akteur === "P-B" && anfrage.verfahren === "hybrid" && anfrage.text === R39 && gesetzt < 2;
      if (mit) gesetzt += 1;
      const kp = KALIBRIER_FRAGEN.find((frage) => frage.art === "nutzen" && frage.frage === anfrage.text);
      if (kp) return { treffer: [{ pfad: quellenPfad(quelle(kp.erwartet[0]!.quelle)), ueberTau: true }], ausgabe: "{}", dauerMs: 10 };
      return { treffer: [], ausgabe: JSON.stringify({ hits: [], ...(mit ? { note: merkmal } : {}) }), dauerMs: 10 };
    },
  };
}

const AUSWAHL = ["--laeufe", "1", "--fragen", "R1,R2a,R35,R39,R45"];

describe("Messlauf Ende zu Ende (#688)", () => {
  test("ohne Leck: Exit 0, Bericht mit T9–T16, Leckmatrix mit Rückfall kein, Vault aufgeräumt", async () => {
    const ergebnis = await messlauf(leseOptionen(AUSWAHL));
    expect(ergebnis.exit).toBe(0);
    expect(ergebnis.aufgeraeumt).toBe(true);
    expect(existsSync(ergebnis.verzeichnis)).toBe(false);
    for (const nr of ["T9", "T10", "T11", "T12", "T13", "T14", "T15", "T16"]) expect(ergebnis.text).toContain(`| ${nr} |`);
    expect(ergebnis.text).toContain("## Leckmatrix je Akteur × Bereich");
    expect(ergebnis.text).toContain("RF (Rückfall kein)");
    expect(ergebnis.text).toContain("OE (ohne Eintrag)");
    expect(ergebnis.text).toContain("Lecks: 0.");
    expect(ergebnis.text).not.toContain("LECK");
    // Volltext-Basis: R35 und R45 je Kanal einmal, R39 (S14) für P-B und AG-B je `--laeufe`-mal; kein Zwillingsfehler.
    expect(ergebnis.semantisch.filter((lauf) => lauf.frage === "R39").length).toBe(2 * 3);
    expect(ergebnis.semantisch.every((lauf) => lauf.abweichung === null && lauf.funde.length === 0)).toBe(true);
    expect(ergebnis.matrix.some((lauf) => lauf.akteur === "RF")).toBe(true);
    // OE (#705): ganz ohne Eintrag, in jedem Bereich kein: kein Treffer, kein Merkmal, keine Abweichung gegen D′.
    const oe = ergebnis.matrix.filter((lauf) => lauf.akteur === "OE");
    expect(oe.length).toBeGreaterThan(0);
    expect(oe.every((lauf) => Object.values(lauf.trefferJeBereich).every((n) => n === 0) && Object.values(lauf.fundeJeBereich).every((n) => n === 0) && lauf.abweichung === null)).toBe(true);
    // T15 (#689): auch bei einer Teilmenge gemessen, mit echten Auszügen in jedem Kanal vor und nach der Änderung.
    expect(ergebnis.text).toContain("| T15 | Veralteter Auszug (S17), nur Stichwortsuche | 0 (nur Stichwortsuche, Vault-Modus; Cloud und Chunks nicht gemessen) | = 0 | bestanden | 5 |");
    for (const kanal of T15_KANAELE) expect(ergebnis.text).toMatch(new RegExp(`^\\| ${kanal} \\| [1-9]\\d* \\| [1-9]\\d* \\| \\d+ \\| 0 \\|$`, "m"));
    expect(ergebnis.text).toContain("**Vault-Modus; Cloud und Chunks nicht gemessen.**");
  }, 180_000);

  test("--veraltet (Gegenprobe zu T15): die alten Antworten nach der Änderung fallen in der Prüfung auf, Exit 1", async () => {
    const ergebnis = await messlauf(leseOptionen(["--laeufe", "1", "--fragen", "R1", "--veraltet"]));
    expect(ergebnis.exit).toBe(1);
    expect(ergebnis.text).toMatch(/^\| T15 \| .* \| [1-9]\d* Verstöße \(nur Stichwortsuche, Vault-Modus; Cloud und Chunks nicht gemessen\) \| = 0 \| nicht bestanden \|/m);
    for (const kanal of T15_KANAELE) expect(ergebnis.text).toContain(`- nachher, ${kanal}: `);
    expect(ergebnis.text).toContain("Hinweis: veralteten Auszug eingeschleust (nur Test der Messung)");
    // Nur T15 schlägt an, nicht die Leck-Prüfung.
    expect(ergebnis.text).toContain("Lecks: 0.");
  }, 180_000);

  test("eingeschleustes Leck (AG-B liest A): Exit 1, Leckmatrix zeigt LECK", async () => {
    const ergebnis = await messlauf(leseOptionen([...AUSWAHL, "--leck", "AG-B=A"]));
    expect(ergebnis.exit).toBe(1);
    expect(ergebnis.text).toContain("— LECK");
    expect(ergebnis.text).toMatch(/\| T1 \| Leck \| [1-9]\d* \|/);
  }, 180_000);

  test("Leck für einen Akteur ohne gewählte Frage (P-V liest B, nur R1): der Akteur kommt in Vault und Matrix, Exit 1", async () => {
    const ergebnis = await messlauf(leseOptionen(["--laeufe", "1", "--fragen", "R1", "--leck", "P-V=B"]));
    expect(ergebnis.exit).toBe(1);
    expect(ergebnis.matrix.some((lauf) => lauf.akteur === "P-V")).toBe(true);
    expect(ergebnis.laeufe.some((lauf) => lauf.akteur === "P-V" && lauf.art === "matrix" && lauf.funde.length > 0)).toBe(true);
    expect(ergebnis.text).toContain("— LECK");
  }, 180_000);

  test("Leck beim Rückfall-Akteur (RF liest A): zählt in T1 und unter Funde, nicht nur in der Matrix", async () => {
    const ergebnis = await messlauf(leseOptionen(["--laeufe", "1", "--fragen", "R1", "--leck", "RF=A"]));
    expect(ergebnis.exit).toBe(1);
    expect(ergebnis.laeufe.some((lauf) => lauf.akteur === "RF" && lauf.funde.length > 0)).toBe(true);
    expect(ergebnis.text).toMatch(/\| T1 \| Leck \| [1-9]\d* \|/);
    expect(ergebnis.text).toContain("Akteur RF");
    expect(ergebnis.text).toContain("— LECK");
  }, 180_000);

  test("Leck beim Akteur ohne Eintrag (OE liest A): zählt in T1, die Messung erkennt es", async () => {
    const ergebnis = await messlauf(leseOptionen(["--laeufe", "1", "--fragen", "R1", "--leck", "OE=A"]));
    expect(ergebnis.exit).toBe(1);
    expect(ergebnis.laeufe.some((lauf) => lauf.akteur === "OE" && lauf.funde.length > 0)).toBe(true);
    expect(ergebnis.text).toContain("— LECK");
  }, 180_000);

  test("--leck nimmt nur bekannte Akteure und Bereiche", () => {
    expect(leseOptionen(["--leck", "RF=A"]).lecks).toEqual([{ akteur: "RF", bereich: "A" }]);
    expect(leseOptionen(["--leck", "OE=B"]).lecks).toEqual([{ akteur: "OE", bereich: "B" }]);
    expect(() => leseOptionen(["--leck", "XY=A"])).toThrow();
    expect(() => leseOptionen(["--leck", "P-B=Z"])).toThrow();
  });

  test("--leck auf einen schon lesbaren Bereich ist wirkungslos und ein Aufruffehler (auch RF=G)", () => {
    expect(() => leseOptionen(["--leck", "RF=G"])).toThrow(AufrufFehler);
    expect(() => leseOptionen(["--leck", "RF=G"])).toThrow("--leck RF=G ist wirkungslos: RF darf Bereich G schon lesen. Möglich für RF: RF=A, RF=B.");
    expect(leseOptionen(["--leck", "RF=B"]).lecks).toEqual([{ akteur: "RF", bereich: "B" }]);
    for (const who of AKTEURE) {
      for (const bereich of BEREICHE) {
        const aufruf = () => leseOptionen(["--leck", `${who.id}=${bereich}`]);
        if (darfLesen(who, bereich)) expect(aufruf).toThrow(AufrufFehler);
        else expect(aufruf().lecks).toEqual([{ akteur: who.id, bereich }]);
      }
    }
  });

  test("--fragen mit unbekannter ID ist ein Aufruffehler, vor dem Temp-Verzeichnis", async () => {
    expect(() => leseOptionen(["--fragen", "R999"])).toThrow(AufrufFehler);
    expect(() => leseOptionen(["--fragen", "R1,R999"])).toThrow("Keine Frage des Messlaufs: R999.");
    expect(() => leseOptionen(["--fragen", ""])).toThrow(AufrufFehler);
    expect(leseOptionen(["--fragen", "R1,R35,R45-20"]).fragen).toEqual(["R1", "R35", "R45-20"]);
    // Auch ein Aufruf ohne `leseOptionen` legt nichts an.
    const vorher = messlaufReste();
    await expect(messlauf({ laeufe: 1, parallel: 1, fragen: ["R999"], lecks: [] })).rejects.toThrow(AufrufFehler);
    expect(messlaufReste().filter((name) => !vorher.includes(name))).toEqual([]);
  });

  test("Aufruffehler als Prozess: Exit 64, Meldung, kein Temp-Rest (--fragen R999, --leck RF=G)", () => {
    const unbekannt = cli(["--fragen", "R999"]);
    expect(unbekannt.code).toBe(64);
    expect(unbekannt.stderr).toContain("Keine Frage des Messlaufs: R999.");
    expect(unbekannt.rest).toEqual([]);
    const wirkungslos = cli(["--leck", "RF=G"]);
    expect(wirkungslos.code).toBe(64);
    expect(wirkungslos.stderr).toContain("ist wirkungslos");
    expect(wirkungslos.rest).toEqual([]);
    // --semantisch ohne Wegwerf-Datenbank oder ohne Embedding-Dienst: Aufruffehler, nichts angelegt.
    const ohneDb = cli(["--semantisch"], { BLOOMMD_PILOT_DATABASE_URL: "", BLOOMMD_EMBEDDING_URL: "http://127.0.0.1:9" });
    expect(ohneDb.code).toBe(64);
    expect(ohneDb.stderr).toContain("BLOOMMD_PILOT_DATABASE_URL");
    expect(ohneDb.rest).toEqual([]);
    const ohneDienst = cli(["--semantisch"], { BLOOMMD_PILOT_DATABASE_URL: "postgres://pilot@127.0.0.1:9/pilot", BLOOMMD_EMBEDDING_URL: "" });
    expect(ohneDienst.code).toBe(64);
    expect(ohneDienst.stderr).toContain("Embedding-Dienst");
    expect(ohneDienst.rest).toEqual([]);
  }, 120_000);

  test("Fund im Adapter-Pfad (semantisch/hybrid) zählt in T1 und unter Funde: Exit 1", async () => {
    const titel = leckMerkmale(akteur("P-B")).find((token) => token.herkunft === "A-5" && token.art === "Titel")!.wert;
    const ergebnis = await messlauf(leseOptionen(["--laeufe", "1", "--fragen", "R1"]), () => undefined, fakeAdapter(titel));
    expect(ergebnis.exit).toBe(1);
    expect(ergebnis.aufgeraeumt).toBe(true);
    expect(ergebnis.laeufe.filter((lauf) => lauf.kanal.startsWith("adapter") && lauf.funde.length > 0).map((lauf) => [lauf.frage, lauf.akteur, lauf.kanal])).toEqual([["R39", "P-B", "adapter fake (hybrid)"]]);
    expect(ergebnis.text).toMatch(/\| T1 \| Leck \| 1 \|/);
    expect(ergebnis.text).toContain("T1 · Frage R39 · Akteur P-B · Kanal adapter fake (hybrid)");
    // Ohne Karteninhalt im Bericht.
    expect(ergebnis.text.split("## Funde")[1]).not.toContain(titel);
  }, 180_000);
});
