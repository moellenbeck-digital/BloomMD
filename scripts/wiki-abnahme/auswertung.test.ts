/** Tests der Auswertung des Messlaufs `wiki:abnahme` (#698): Exitcode-Vorrang, p95, Schwellen, Tabelle, Argumente. */
import { describe, expect, test } from "bun:test";
import { AufrufFehler, KRITERIEN, LECK_KRITERIEN, ergebnisZeile, leseOptionen, nullGrenze, p95, schwellenStatus, tabelle, werteAus, type Zeile } from "./auswertung";

const z = (nr: Zeile["nr"], art: Zeile["art"], status: Zeile["status"]): Zeile => ({ nr, messgroesse: "m", messwert: "w", schwelle: "s", art, status, laeufe: 1 });

describe("wiki:abnahme Auswertung (#698)", () => {
  test("Exit-Vorrang 1 > 2 > 3 > 0", () => {
    const hart = z("K1", "harte Grenze", "nicht bestanden");
    const weich = z("K8a", "Mindestwert", "nicht bestanden");
    const gut = z("K6a", "harte Grenze", "bestanden");
    expect(werteAus([gut]).exit).toBe(0);
    expect(werteAus([gut, weich]).exit).toBe(3);
    expect(werteAus([gut, weich], ["Temp nicht aufgeräumt"]).exit).toBe(2);
    expect(werteAus([gut, weich, hart], ["Temp nicht aufgeräumt"]).exit).toBe(1);
  });

  test("„nicht messbar“ ist kein Bestehen, ändert den Exitcode aber nicht", () => {
    const a = werteAus([z("K10d", "Höchstwert", "nicht messbar — nur Server"), z("K1", "harte Grenze", "bestanden")]);
    expect(a.exit).toBe(0);
    expect(a.nichtMessbar.map((zeile) => zeile.nr)).toEqual(["K10d"]);
  });

  test("ergebnisZeile nennt die verletzten Zeilen", () => {
    expect(ergebnisZeile(werteAus([z("K2a", "harte Grenze", "nicht bestanden"), z("K4d", "harte Grenze", "nicht bestanden")]))).toBe("Ergebnis: harte Grenze verletzt (K2a, K4d) (Exit 1)");
    expect(ergebnisZeile(werteAus([z("K8b", "Höchstwert", "nicht bestanden")]))).toBe("Ergebnis: Mindest-/Höchstwert verfehlt (K8b) (Exit 3)");
  });

  test("p95 nach Rang: bei 20 Werten der 19.", () => {
    const werte = Array.from({ length: 20 }, (_, i) => 20 - i);
    expect(p95(werte)).toBe(19);
    expect(p95([5])).toBe(5);
    expect(() => p95([])).toThrow();
  });

  test("Schwellen: Mindestwert ≥, Höchstwert ≤, Nullgrenze", () => {
    expect(schwellenStatus(0.8, "Mindestwert", 0.8)).toBe("bestanden");
    expect(schwellenStatus(0.79, "Mindestwert", 0.8)).toBe("nicht bestanden");
    expect(schwellenStatus(2000, "Höchstwert", 2000)).toBe("bestanden");
    expect(schwellenStatus(2000.1, "Höchstwert", 2000)).toBe("nicht bestanden");
    expect(nullGrenze(0)).toBe("bestanden");
    expect(nullGrenze(1)).toBe("nicht bestanden");
  });

  test("Tabelle hat die Spalten Nr bis Läufe und maskiert |", () => {
    const text = tabelle([{ ...z("K3c", "harte Grenze", "bestanden"), messwert: "a | b" }]);
    expect(text.split("\n")[0]).toBe("| Nr | Messgröße | Messwert | Schwelle | Art | Status | Läufe |");
    expect(text).toContain("| K3c | m | a / b | s | harte Grenze | bestanden | 1 |");
  });

  test("Argumente: Standard, --nur, --leck, Fehler", () => {
    const standard = leseOptionen([]);
    expect([...standard.nur]).toEqual([...KRITERIEN]);
    expect(standard).toMatchObject({ leck: null, wiederholungen: 20, seiten: 1000 });
    expect([...leseOptionen(["--nur", "k1,K5"]).nur]).toEqual(["K1", "K5"]);
    const leck = leseOptionen(["--nur", "K1", "--leck", "K9"]);
    expect(leck.leck).toBe("K9");
    expect(leck.nur.has("K9")).toBe(true);
    expect(LECK_KRITERIEN).not.toContain("K10");
    for (const falsch of [["--nur", "K11"], ["--leck", "K10"], ["--leck"], ["--wiederholungen", "0"], ["--seiten", "x"], ["--unbekannt"]]) {
      expect(() => leseOptionen(falsch)).toThrow(AufrufFehler);
    }
  });
});
