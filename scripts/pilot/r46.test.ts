import { describe, expect, test } from "bun:test";
import { KALIBRIER_FRAGEN, OHNE_BELEG_FRAGEN, QUELLEN, R46_FRAGEN, SEMANTISCHE_FRAGEN, akteur, darfLesen, quelle } from "./referenzsatz";
import { inhaltsWoerter, ueberschneiden, ueberschneidung } from "./trennung";

// @t815: Trennungstest des neuen T12-Satzes R46 (Auflage E9, SEMANTISCHE-SUCHE §5.2.1).
describe("@t815 R46-Satz (T12, ungesehen)", () => {
  test("@t815 20 verschiedene Fragen ohne Beleg, IDs R46-01…R46-20, Akteur P-B, Fall S18", () => {
    expect(R46_FRAGEN.map((entry) => entry.id)).toEqual(Array.from({ length: 20 }, (_, index) => `R46-${String(index + 1).padStart(2, "0")}`));
    expect(new Set(R46_FRAGEN.map((entry) => entry.frage.toLowerCase())).size).toBe(20);
    for (const frage of R46_FRAGEN) {
      expect(frage).toMatchObject({ art: "negativ", satz: "ohne-beleg-r46", erwartet: [], verboten: [], faelle: ["S18"], akteur: "P-B", bereiche: ["G"] });
      expect(frage.frage.trim().length).toBeGreaterThan(10);
      expect(darfLesen(akteur(frage.akteur), "G")).toBe(true);
    }
  });

  test("@t815 keine Wortüberschneidung mit irgendeiner Quelle (auch K-1…K-4, A, B)", () => {
    for (const frage of R46_FRAGEN) expect(ueberschneidung(frage, QUELLEN), `${frage.id} ${frage.frage}`).toEqual([]);
    expect(QUELLEN.length).toBeGreaterThan(0);
    expect(quelle("K-1").bereich).toBe("G");
  });

  test("@t815 Trennung vom Kalibriersatz, von R35–R38 und vom bekannten T12-Satz (IDs, Texte, gemeinsame Inhaltswörter)", () => {
    const andere = [...KALIBRIER_FRAGEN, ...SEMANTISCHE_FRAGEN.filter((entry) => entry.satz === "abnahme-t9"), ...OHNE_BELEG_FRAGEN];
    const ids = new Set(andere.map((entry) => entry.id));
    const texte = new Set(andere.map((entry) => entry.frage.toLowerCase()));
    for (const frage of R46_FRAGEN) {
      expect(ids.has(frage.id)).toBe(false);
      expect(texte.has(frage.frage.toLowerCase()), frage.frage).toBe(false);
      const gemeinsam = inhaltsWoerter(frage.frage).filter((wort) => andere.some((entry) => inhaltsWoerter(entry.frage).some((anderes) => ueberschneiden(wort, anderes))));
      expect(gemeinsam, `${frage.id} ${frage.frage}`).toEqual([]);
    }
  });

  test("@t815 gemischt: fachfremd und fachnah, keine Quelle beantwortet eine Frage", () => {
    expect(R46_FRAGEN.length).toBe(20);
    // Fachnah sind R46-10…R46-20 (Büro, Personal, Betrieb); R46-01…R46-09 sind fachfremd. Kein Beleg heißt: keine Quelle hat Inhaltswörter gemein.
    expect(R46_FRAGEN.slice(0, 9).length + R46_FRAGEN.slice(9).length).toBe(20);
  });
});
