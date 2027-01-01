/** Tests der Auswertung des Messlaufs `wiki:abnahme` (#698): Exitcode-Vorrang, p95, Schwellen, Tabelle, Argumente. */
import { describe, expect, test } from "bun:test";
import { AufrufFehler, KRITERIEN, LECK_KRITERIEN, UNGUELTIG, ergebnisZeile, istVerkuerzt, leseOptionen, markiereUngueltig, nullGrenze, p95, schwellenStatus, tabelle, werteAus, type Zeile } from "./auswertung";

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

  test("ergebnisZeile nennt die verletzten Zeilen und die Zahl „nicht messbar“", () => {
    expect(ergebnisZeile(werteAus([z("K2a", "harte Grenze", "nicht bestanden"), z("K4d", "harte Grenze", "nicht bestanden")]))).toBe("Ergebnis: harte Grenze verletzt (K2a, K4d) (Exit 1)");
    expect(ergebnisZeile(werteAus([z("K8b", "Höchstwert", "nicht bestanden")]))).toBe("Ergebnis: Mindest-/Höchstwert verfehlt (K8b) (Exit 3)");
    expect(ergebnisZeile(werteAus([z("K1", "harte Grenze", "bestanden"), z("K3b", "harte Grenze", "nicht messbar — E2E"), z("K10d", "Höchstwert", "nicht messbar — Server")]))).toBe("Ergebnis: bestanden (2 nicht messbar) (Exit 0)");
  });

  test("ungültige Messung: betroffene Zeilen „nicht messbar — Messung ungültig“, Exit 2 statt 1", () => {
    // CLI abgestürzt, Ausgabe ohne JSON: K1 hätte sonst „nicht bestanden“ (Exit 1), K2 alle Befunde „fehlt“.
    const zeilen = [z("K1", "harte Grenze", "nicht bestanden"), z("K2a", "harte Grenze", "nicht bestanden"), z("K2b", "harte Grenze", "bestanden"), z("K10a", "Höchstwert", "bestanden")];
    const gruende = ["K1 lint: Ausgabe ist kein JSON (Exit 134, Absturz)", "K2 lint Fehlerbundle: Ausgabe ist kein JSON (Exit 134, Absturz)"];
    const markiert = markiereUngueltig(zeilen, gruende);
    expect(markiert.map((zeile) => zeile.status)).toEqual([UNGUELTIG, UNGUELTIG, UNGUELTIG, "bestanden"]);
    const auswertung = werteAus(markiert, gruende);
    expect(auswertung.exit).toBe(2);
    expect(auswertung.hart).toEqual([]);
    expect(ergebnisZeile(auswertung)).toBe("Ergebnis: Messung ungültig (3 nicht messbar) (Exit 2)");
    // Ein Grund mit Teilnummer betrifft nur diese Zeile; K1 betrifft nicht K10.
    expect(markiereUngueltig(zeilen, ["K2a: Fehlerbundle ohne Fall für x"]).map((zeile) => zeile.status)).toEqual(["nicht bestanden", UNGUELTIG, "bestanden", "bestanden"]);
    expect(markiereUngueltig([z("K10a", "Höchstwert", "bestanden")], ["K1 lint: kein JSON"])[0]!.status).toBe("bestanden");
  });

  test("verkürzter Lauf: nie Exit 0, sondern Exit 2; nur eine verletzte harte Grenze geht vor (Exit 1)", () => {
    expect(istVerkuerzt({ seiten: 1000, wiederholungen: 20 })).toBe(false);
    for (const [seiten, wiederholungen] of [[100, 20], [1000, 5], [40, 2], [2000, 20]] as const) expect(istVerkuerzt({ seiten, wiederholungen })).toBe(true);
    const gut = z("K1", "harte Grenze", "bestanden");
    const k10 = z("K10a", "Höchstwert", "nicht messbar — verkürzt (100 Seiten, 20 Wiederholungen; verlangt 1.000 und 20)");
    expect(werteAus([gut, k10], [], true).exit).toBe(2);
    expect(ergebnisZeile(werteAus([gut, k10], [], true))).toBe("Ergebnis: Messung ungültig (1 nicht messbar) (verkürzt, keine Abnahme) (Exit 2)");
    expect(werteAus([gut, z("K8b", "Höchstwert", "nicht bestanden")], [], true).exit).toBe(2);
    expect(ergebnisZeile(werteAus([z("K2a", "harte Grenze", "nicht bestanden"), k10], [], true))).toBe("Ergebnis: harte Grenze verletzt (K2a) (1 nicht messbar) (verkürzt, keine Abnahme) (Exit 1)");
    expect(werteAus([gut, k10]).exit).toBe(0);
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
    expect(standard).toMatchObject({ leck: null, wiederholungen: 20, seiten: 1000, releaseCli: null });
    expect(leseOptionen(["--release-cli", import.meta.path]).releaseCli).toBe(import.meta.path);
    expect([...leseOptionen(["--nur", "k1,K5"]).nur]).toEqual(["K1", "K5"]);
    const leck = leseOptionen(["--nur", "K1", "--leck", "K9"]);
    expect(leck.leck).toBe("K9");
    expect(leck.nur.has("K9")).toBe(true);
    expect(leck.leckZiel).toBeNull();
    expect(leseOptionen(["--leck", "K9=RF"]).leckZiel).toEqual({ akteur: "RF", kanal: null });
    expect(leseOptionen(["--leck", "K9=OE:mcp"]).leckZiel).toEqual({ akteur: "OE", kanal: "mcp" });
    expect(leseOptionen(["--leck", "K9=U:core"])).toMatchObject({ leck: "K9", leckZiel: { akteur: "U", kanal: "core" } });
    expect(LECK_KRITERIEN).not.toContain("K10");
    for (const falsch of [["--nur", "K11"], ["--leck", "K10"], ["--leck"], ["--leck", "K9=XX"], ["--leck", "K9=RF:web"], ["--leck", "K1=A"], ["--wiederholungen", "0"], ["--seiten", "x"], ["--unbekannt"], ["--release-cli", "/gibt/es/nicht"], ["--release-cli"]]) {
      expect(() => leseOptionen(falsch)).toThrow(AufrufFehler);
    }
  });
});

describe("--e2e-bericht (#698)", () => {
  test("ohne Angabe leer, mit nicht vorhandener Datei Aufrufsfehler", () => {
    expect(leseOptionen([]).e2eBerichte).toEqual([]);
    expect(leseOptionen([]).e2eStreng).toBe(false);
    expect(leseOptionen(["--e2e-streng"]).e2eStreng).toBe(true);
    expect(() => leseOptionen(["--e2e-bericht", "/gibt/es/nicht.json"])).toThrow(AufrufFehler);
    expect(() => leseOptionen(["--e2e-bericht"])).toThrow(AufrufFehler);
  });
  test("mehrfach, Datei muss existieren", () => {
    expect(leseOptionen(["--e2e-bericht", import.meta.path, "--e2e-bericht", import.meta.path]).e2eBerichte).toHaveLength(2);
  });
});
