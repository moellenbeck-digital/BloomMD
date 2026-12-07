// Ende-zu-Ende-Lauf des Messlaufs in CI (#688, W12-8): kleine Auswahl, echter Test-Vault im Dateimodus, nur erfundene
// Quellen (E5). Prüft, dass der Bericht T9–T16 und die Leckmatrix schreibt und dass ein eingeschleustes Leck Exit 1 gibt.
import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { leseOptionen, messlauf } from "./messlauf";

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
});
