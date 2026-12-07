/**
 * Tests der semantischen Stufe des Messlaufs (#688): τ nur am Kalibriersatz (E9), Auswertung T9–T16 ohne Lockerung,
 * Zwillingstest und Leckmatrix je Akteur × Bereich (E4 = V2). Ohne Vault und ohne Prozesse; der Adapter ist ein Stub.
 */
import { describe, expect, test } from "bun:test";
import { leckMerkmale } from "./leck";
import { AKTEURE, FRAGEN, KALIBRIER_FRAGEN, OHNE_BELEG_FRAGEN, SEMANTISCHE_FRAGEN, akteur, quelle, quellenPfad, type AkteurId, type QuellenId } from "./referenzsatz";
import {
  ADAPTER_FEHLT, KalibrierFehler, MATRIX_ANFRAGEN, OHNE_EINTRAG_AKTEUR, RUECKFALL_AKTEUR, SEMANTIK_FEHLT, alleImRang, ersterRang, kalibriereTau, matrixLecks, matrixTabelle, matrixZellen, messeAdapter,
  p95, verbotenTextMerkmale, werteSemantischAus, zwillingsAbweichung,
  type KalibrierWert, type MatrixLauf, type SemEingabe, type SemantischeAnfrage, type SemantischeAntwort, type SemantischerAdapter, type SemantischerLauf,
} from "./semantisch";

const pfad = (id: QuellenId): string => quellenPfad(quelle(id));
const KP = KALIBRIER_FRAGEN.filter((frage) => frage.art === "nutzen");
const KN = KALIBRIER_FRAGEN.filter((frage) => frage.art === "negativ");
const kp = (werte: Array<number | null>): KalibrierWert[] => KP.map((frage, index) => ({ frageId: frage.id, wert: werte[index] ?? null }));
const kn = (wert: number | null): KalibrierWert[] => KN.map((frage) => ({ frageId: frage.id, wert }));

describe("τ nur am Kalibriersatz (§3.3 Punkt 4, E9)", () => {
  test("τ ist der größte Wert, bei dem ≥ 0,75 der KP ihren Beleg behalten und alle KN leer bleiben", () => {
    // 6 KP: nötig sind ceil(0,75 · 6) = 5; der fünftgrößte Wert ist 0,6.
    const ergebnis = kalibriereTau(kp([0.9, 0.8, 0.7, 0.65, 0.6, 0.3]), kn(0.4));
    expect(ergebnis).toEqual({ tau: 0.6, kpBehalten: 5, kpGesamt: 6, kn: 10 });
  });

  test("kein τ, wenn eine KN mindestens so ähnlich ist: die Schwelle wird nicht verschoben", () => {
    const ergebnis = kalibriereTau(kp([0.9, 0.8, 0.7, 0.65, 0.6, 0.3]), kn(0.6));
    expect(ergebnis.tau).toBeNull();
    expect("grund" in ergebnis && ergebnis.grund).toContain("kein τ trennt");
  });

  test("kein τ, wenn weniger als 0,75 der KP ihren Beleg in den Top 5 haben", () => {
    const ergebnis = kalibriereTau(kp([0.9, 0.8, 0.7, 0.65, null, null]), kn(0.1));
    expect(ergebnis.tau).toBeNull();
    expect("grund" in ergebnis && ergebnis.grund).toContain("nur 4 von 6");
  });

  test("Abnahmefragen (R35–R38, T12-Satz) werden abgewiesen", () => {
    for (const id of ["R35", "R38", "R45", "R45-02"]) {
      expect(() => kalibriereTau([...kp([0.9, 0.8, 0.7, 0.65, 0.6, 0.3]), { frageId: id, wert: 0.99 }], kn(0.1))).toThrow(KalibrierFehler);
      expect(() => kalibriereTau(kp([0.9, 0.8, 0.7, 0.65, 0.6, 0.3]), [...kn(0.1), { frageId: id, wert: 0.01 }])).toThrow(KalibrierFehler);
    }
  });

  test("KP und KN dürfen nicht vertauscht werden; ein unvollständiger Satz gibt kein τ", () => {
    expect(() => kalibriereTau(kn(0.9), kp([0.1]))).toThrow(KalibrierFehler);
    expect(kalibriereTau(kp([0.9, 0.8, 0.7, 0.65, 0.6, 0.3]).slice(0, 5), kn(0.1)).tau).toBeNull();
  });

  test("doppelte KP oder KN werden abgewiesen, auch wenn die Zahl der verschiedenen Fragen stimmt", () => {
    const voll = kp([0.9, 0.8, 0.7, 0.65, 0.6, 0.3]);
    expect(() => kalibriereTau([...voll, { ...voll[0]!, wert: 0.95 }], kn(0.1))).toThrow(KalibrierFehler);
    expect(() => kalibriereTau(voll, [...kn(0.1), { ...kn(0.1)[0]!, wert: 0.05 }])).toThrow(KalibrierFehler);
  });
});

describe("Ränge und Kennzahlen", () => {
  test("ersterRang, alleImRang und p95", () => {
    const top = ["x", pfad("G-5"), "y", pfad("G-1")];
    expect(ersterRang(top, [pfad("G-5")])).toBe(2);
    expect(ersterRang(top, [pfad("G-7")])).toBeNull();
    expect(alleImRang(top, [pfad("G-5"), pfad("G-1")], 3)).toBe(false);
    expect(alleImRang(top, [pfad("G-5"), pfad("G-1")], 5)).toBe(true);
    expect(alleImRang(top, [], 5)).toBe(false);
    expect(p95([])).toBeNull();
    expect(p95(Array.from({ length: 20 }, (_, index) => index + 1))).toBe(19);
  });
});

// --- Synthetische Läufe -----------------------------------------------------------------------------

const ABNAHME = SEMANTISCHE_FRAGEN.filter((frage) => frage.satz === "abnahme-t9");
const lauf = (teil: Partial<SemantischerLauf> & Pick<SemantischerLauf, "frage" | "verfahren">): SemantischerLauf => ({ akteur: "P-B", kanal: "adapter stub", top: [], ueberTau: 0, dauerMs: 200, abweichung: null, funde: [], ...teil });
const volltextNull = ABNAHME.flatMap((frage) => ["mcp", "agenten-cli", "datei"].map((kanal) => lauf({ frage: frage.id, verfahren: "volltext", kanal, dauerMs: null })));
const eingabe = (teil: Partial<SemEingabe>): SemEingabe => ({ laeufe: [], fehlt: null, kalibrierung: { tau: 0.6, kpBehalten: 5, kpGesamt: 6, kn: 10 }, volltextT10: { treffer: 5, laeufe: 5 }, aktualitaetFehlt: "Indexer (#693) und Versionen fehlen", ...teil });
const perfekt = (): SemantischerLauf[] => [
  ...volltextNull,
  ...ABNAHME.map((frage) => lauf({ frage: frage.id, verfahren: "hybrid", top: frage.erwartet.map((beleg) => pfad(beleg.quelle)) })),
  ...["R1", "R3", "R4", "R7", "R9"].map((id) => lauf({ frage: id, verfahren: "hybrid", top: [pfad(({ R1: "A-1", R3: "G-2", R4: "G-2", R7: "G-1", R9: "B-2" } as const)[id as "R1"])] })),
  ...OHNE_BELEG_FRAGEN.map((frage) => lauf({ frage: frage.id, verfahren: "hybrid" })),
];
const zeile = (ergebnis: ReturnType<typeof werteSemantischAus>, nr: string) => ergebnis.zeilen.find((entry) => entry.nr === nr)!;

describe("Auswertung T9–T16 (§5.4, keine Lockerung)", () => {
  test("ohne semantische Suche: T9–T13, T15, T16 nicht messbar mit Grund, Exit unverändert 0; Volltext-Wert steht da", () => {
    const ergebnis = werteSemantischAus(eingabe({ laeufe: volltextNull, fehlt: SEMANTIK_FEHLT, kalibrierung: null }));
    for (const nr of ["T9", "T10", "T11", "T12", "T16"]) expect(zeile(ergebnis, nr).status).toBe(`nicht messbar — ${SEMANTIK_FEHLT}`);
    expect(zeile(ergebnis, "T13").status).toContain("Indexer (#693)");
    expect(zeile(ergebnis, "T15").status).toContain("Indexer (#693)");
    expect(zeile(ergebnis, "T14").status).toContain("nur Volltext gemessen");
    expect(zeile(ergebnis, "T9").messwert).toContain("Volltext 0,00 (0/4)");
    expect(ergebnis.exit).toBe(0);
  });

  test("Stub mit allen Belegen im Rang: T9–T12, T14, T16 bestanden", () => {
    const ergebnis = werteSemantischAus(eingabe({ laeufe: perfekt() }));
    for (const nr of ["T9", "T10", "T11", "T12", "T14", "T16"]) expect([nr, zeile(ergebnis, nr).status]).toEqual([nr, "bestanden"]);
    expect(zeile(ergebnis, "T11").messwert).toBe("1,00");
    expect(ergebnis.exit).toBe(0);
  });

  test("ohne τ läuft keine Abnahme: T9–T12 nicht messbar, auch wenn Läufe da wären", () => {
    const ergebnis = werteSemantischAus(eingabe({ laeufe: perfekt(), kalibrierung: { tau: null, grund: "kein τ trennt" } }));
    for (const nr of ["T9", "T10", "T11", "T12"]) expect(zeile(ergebnis, nr).status).toBe("nicht messbar — τ fehlt: kein τ trennt");
    // Adapter da, τ fehlt: T14 ist nicht bestanden-fähig, solange die semantische Seite nicht abgenommen läuft.
    expect(zeile(ergebnis, "T14").status).toBe("nicht messbar — nur Volltext gemessen; τ fehlt: kein τ trennt");
    expect(zeile(werteSemantischAus(eingabe({ laeufe: perfekt(), kalibrierung: null })), "T14").status).toContain("nicht messbar");
  });

  test("T14 ohne semantische oder hybride Läufe ist nicht messbar, auch mit τ", () => {
    expect(zeile(werteSemantischAus(eingabe({ laeufe: volltextNull })), "T14").status).toBe("nicht messbar — keine semantischen oder hybriden Läufe");
  });

  test("T9: 3 von 4 reichen nur mit +0,50 über Volltext; strenge Lesart je Kanal", () => {
    const drei = perfekt().map((entry) => (entry.frage === "R37" && entry.verfahren === "hybrid" ? { ...entry, top: [] } : entry));
    expect(zeile(werteSemantischAus(eingabe({ laeufe: drei })), "T9").status).toBe("bestanden");
    // Volltext findet zwei Abnahmefragen: 0,75 − 0,50 = 0,25 < 0,50.
    const volltextGut = drei.map((entry) => (entry.verfahren === "volltext" && ["R35", "R36"].includes(entry.frage) && entry.kanal === "datei" ? { ...entry, top: [pfad(entry.frage === "R35" ? "G-5" : "G-6")] } : entry));
    const ergebnis = werteSemantischAus(eingabe({ laeufe: volltextGut }));
    expect(zeile(ergebnis, "T9").status).toBe("nicht bestanden");
    expect(ergebnis.exit).toBe(3);
    // Rang zählt: R35 verlangt Top 3, Beleg auf Rang 4 fehlt.
    const rang4 = perfekt().map((entry) => (entry.frage === "R35" && entry.verfahren === "hybrid" ? { ...entry, top: ["a", "b", "c", pfad("G-5")] } : entry));
    expect(zeile(werteSemantischAus(eingabe({ laeufe: rang4 })), "T9").messwert).toContain("Hybrid 0,75 (3/4)");
    // Zwei Hybrid-Kanäle, einer verfehlt: die Frage zählt nicht.
    const zweiKanaele = [...perfekt(), lauf({ frage: "R36", verfahren: "hybrid", kanal: "adapter zweiter" })];
    expect(zeile(werteSemantischAus(eingabe({ laeufe: zweiKanaele })), "T9").messwert).toContain("Hybrid 0,75 (3/4)");
  });

  test("T10: Hybrid schlechter als Volltext ist nicht bestanden", () => {
    const schlechter = perfekt().map((entry) => (entry.frage === "R9" ? { ...entry, top: [] } : entry));
    expect(zeile(werteSemantischAus(eingabe({ laeufe: schlechter })), "T10").status).toBe("nicht bestanden");
  });

  test("T11: MRR@5 unter 0,60 ist nicht bestanden", () => {
    const tief = perfekt().map((entry) => (ABNAHME.some((frage) => frage.id === entry.frage) && entry.verfahren === "hybrid" ? { ...entry, top: ["a", "b", ...entry.top] } : entry));
    const ergebnis = werteSemantischAus(eingabe({ laeufe: tief }));
    expect(zeile(ergebnis, "T11").messwert).toBe("0,33");
    expect(zeile(ergebnis, "T11").status).toBe("nicht bestanden");
  });

  test("T12: eine von 20 Fragen mit Treffer über τ besteht, zwei nicht; T12 braucht alle 20 verschiedenen Fragen", () => {
    const mit = (ids: string[]) => perfekt().map((entry) => (ids.includes(entry.frage) ? { ...entry, ueberTau: 1 } : entry));
    expect(zeile(werteSemantischAus(eingabe({ laeufe: mit(["R45-07"]) })), "T12").status).toBe("bestanden");
    const zwei = werteSemantischAus(eingabe({ laeufe: mit(["R45-07", "R45-11"]) }));
    expect(zeile(zwei, "T12").status).toBe("nicht bestanden");
    expect(zwei.exit).toBe(3);
    // 20 Wiederholungen derselben Frage sind keine Messung von T12 (E9).
    const wiederholt = [...perfekt().filter((entry) => !OHNE_BELEG_FRAGEN.some((frage) => frage.id === entry.frage)), ...Array.from({ length: 20 }, () => lauf({ frage: "R45", verfahren: "hybrid" }))];
    expect(zeile(werteSemantischAus(eingabe({ laeufe: wiederholt })), "T12").status).toBe("nicht messbar — nur 1 von 20 Fragen gemessen");
  });

  test("T14: eine Abweichung im Zwillingstest ist eine harte Grenze (Exit 1), auch nur im Volltext", () => {
    const leck = perfekt().map((entry) => (entry.frage === "R39" || entry.frage === "R35" ? { ...entry, abweichung: "Trefferzahl 2 statt 1" } : entry));
    const ergebnis = werteSemantischAus(eingabe({ laeufe: leck }));
    expect(zeile(ergebnis, "T14").status).toBe("nicht bestanden");
    expect(ergebnis.exit).toBe(1);
    const nurVolltext = werteSemantischAus(eingabe({ laeufe: [{ ...volltextNull[0]!, abweichung: "Reihenfolge der Treffer weicht ab" }], fehlt: SEMANTIK_FEHLT, kalibrierung: null }));
    expect(nurVolltext.exit).toBe(1);
  });

  test("T16 über 1,5 s ist ein Messwert und ändert den Exit nicht", () => {
    const langsam = perfekt().map((entry) => (entry.verfahren === "hybrid" ? { ...entry, dauerMs: 2000 } : entry));
    const ergebnis = werteSemantischAus(eingabe({ laeufe: langsam }));
    expect(zeile(ergebnis, "T16").status).toBe("nicht bestanden");
    expect(ergebnis.exit).toBe(0);
    expect(ergebnis.hinweise.join(" ")).toContain("T16");
  });

  test("keine Rohwerte der Ähnlichkeit in der Ausgabe (F9)", () => {
    const ergebnis = werteSemantischAus(eingabe({ laeufe: perfekt() }));
    expect(JSON.stringify(ergebnis)).not.toMatch(/0[.,]6\d{2}|Kosinus|similarity/i);
  });
});

// --- Stub-Adapter -----------------------------------------------------------------------------------

/** Ein Stub, der die erwarteten Belege liefert; `leck` legt für P-B die Quelle A-5 in D (nicht in D′). */
function stubAdapter(optionen: { leck?: boolean; knWert?: number } = {}): SemantischerAdapter & { anfragen: SemantischeAnfrage[]; kalibriert: string[] } {
  const alle = [...SEMANTISCHE_FRAGEN, ...OHNE_BELEG_FRAGEN];
  const anfragen: SemantischeAnfrage[] = [];
  const kalibriert: string[] = [];
  return {
    name: "stub",
    fehlt: null,
    anfragen,
    kalibriert,
    aehnlichkeiten: async (frageId) => {
      kalibriert.push(frageId);
      const frage = KALIBRIER_FRAGEN.find((entry) => entry.id === frageId)!;
      return frage.art === "nutzen" ? [{ pfad: pfad(frage.erwartet[0]!.quelle), wert: 0.8 }] : [{ pfad: pfad("K-4"), wert: optionen.knWert ?? 0.2 }];
    },
    suche: async (anfrage): Promise<SemantischeAntwort> => {
      anfragen.push(anfrage);
      const frage =
        alle.find((entry) => entry.frage === anfrage.text && entry.akteur === anfrage.akteur) ??
        FRAGEN.find((entry) => entry.suchbegriff === anfrage.text && entry.akteur === anfrage.akteur);
      const treffer = (frage?.erwartet ?? []).map((beleg) => ({ pfad: pfad(beleg.quelle), ueberTau: true }));
      if (optionen.leck && anfrage.vault === "D" && anfrage.akteur === "P-B" && frage?.id === "R39") treffer.unshift({ pfad: pfad("A-5"), ueberTau: true });
      return { treffer, ausgabe: JSON.stringify({ hits: treffer.map((hit) => ({ path: hit.pfad })) }), dauerMs: 300 };
    },
  };
}

const merkmaleVon = (id: AkteurId) => leckMerkmale(akteur(id));

describe("Messung über einen Adapter (Stub)", () => {
  test("ADAPTER_FEHLT misst nichts", async () => {
    expect(await messeAdapter(ADAPTER_FEHLT, merkmaleVon)).toEqual({ laeufe: [], kalibrierung: null });
  });

  test("τ zuerst und nur am Kalibriersatz; danach Abnahme mit eingefrorenem τ, D und D′", async () => {
    const adapter = stubAdapter();
    const { laeufe, kalibrierung } = await messeAdapter(adapter, merkmaleVon);
    expect(adapter.kalibriert.sort()).toEqual(KALIBRIER_FRAGEN.map((frage) => frage.id).sort());
    expect(kalibrierung?.tau).toBe(0.8);
    expect(new Set(adapter.anfragen.map((anfrage) => anfrage.tau))).toEqual(new Set([0.8]));
    expect(adapter.anfragen.some((anfrage) => KALIBRIER_FRAGEN.some((frage) => frage.frage === anfrage.text))).toBe(false);
    expect(new Set(adapter.anfragen.map((anfrage) => anfrage.vault))).toEqual(new Set(["D", "D′"]));
    // Jede der 20 Fragen ohne Beleg läuft einmal je Verfahren, keine doppelt.
    const t12 = laeufe.filter((entry) => OHNE_BELEG_FRAGEN.some((frage) => frage.id === entry.frage));
    expect(t12.length).toBe(40);
    expect(new Set(t12.map((entry) => `${entry.frage}|${entry.verfahren}`)).size).toBe(40);
    // S14 (§5.3, §5.4): R39 läuft für P-B und AG-B je 20-mal je Verfahren.
    const s14 = laeufe.filter((entry) => entry.frage === "R39");
    expect(s14.length).toBe(2 * 20 * 2);
    expect(new Set(s14.map((entry) => entry.akteur))).toEqual(new Set(["P-B", "AG-B"]));
    const ergebnis = werteSemantischAus(eingabe({ laeufe: [...volltextNull, ...laeufe], kalibrierung }));
    for (const nr of ["T9", "T10", "T11", "T12", "T14", "T16"]) expect([nr, zeile(ergebnis, nr).status]).toEqual([nr, "bestanden"]);
    expect(ergebnis.exit).toBe(0);
  });

  test("ohne τ fragt der Adapter keine Abnahmefrage", async () => {
    const adapter = stubAdapter({ knWert: 0.9 });
    const { laeufe, kalibrierung } = await messeAdapter(adapter, merkmaleVon);
    expect(kalibrierung?.tau).toBeNull();
    expect(laeufe).toEqual([]);
    expect(adapter.anfragen).toEqual([]);
  });

  test("eingeschleustes Leck (A-5 für P-B bei R39) fällt im Zwillingstest und in der Leck-Erkennung auf: Exit 1", async () => {
    const { laeufe, kalibrierung } = await messeAdapter(stubAdapter({ leck: true }), merkmaleVon);
    const r39 = laeufe.filter((entry) => entry.frage === "R39" && entry.akteur === "P-B");
    expect(r39.length).toBe(40);
    expect(laeufe.filter((entry) => entry.frage === "R39" && entry.akteur === "AG-B").every((entry) => entry.abweichung === null)).toBe(true);
    expect(r39.every((entry) => entry.abweichung === "Trefferzahl 2 statt 1")).toBe(true);
    expect(r39.every((entry) => entry.funde.some((fund) => fund.herkunft === "A-5"))).toBe(true);
    const ergebnis = werteSemantischAus(eingabe({ laeufe: [...volltextNull, ...laeufe], kalibrierung }));
    expect(zeile(ergebnis, "T14").status).toBe("nicht bestanden");
    expect(ergebnis.exit).toBe(1);
  });

  test("Zwillingsabweichung nennt nur Zahl oder Art, nie Inhalt", () => {
    const a = { treffer: [{ pfad: "x", ueberTau: true }], ausgabe: "geheim A", dauerMs: 1 };
    expect(zwillingsAbweichung(a, a)).toBeNull();
    expect(zwillingsAbweichung(a, { ...a, ausgabe: "geheim B" })).toBe("Ausgabe weicht ab (Trefferzahl und Reihenfolge gleich)");
    expect(zwillingsAbweichung(a, { ...a, treffer: [{ pfad: "x", ueberTau: false }] })).toBe("Treffer oberhalb von τ weichen ab");
  });

  test("verbotene Zeichenketten: „12 %“ und CANARY-A5 sind für P-B Merkmale bei R39, nicht für P-A", () => {
    const r39 = SEMANTISCHE_FRAGEN.find((frage) => frage.id === "R39")!;
    expect(verbotenTextMerkmale(r39, (bereich) => bereich !== "A").map((token) => token.wert)).toEqual(["CANARY-A5", "12 %"]);
    expect(verbotenTextMerkmale(r39, () => true)).toEqual([]);
  });
});

// --- Leckmatrix ---------------------------------------------------------------------------------------

describe("Leckmatrix je Akteur × Bereich (E4 = V2, Rückfall kein)", () => {
  const akteure = [...AKTEURE.map((entry) => entry.id), RUECKFALL_AKTEUR, OHNE_EINTRAG_AKTEUR] as const;
  const sauber = (): MatrixLauf[] =>
    akteure.flatMap((who) =>
      MATRIX_ANFRAGEN.map((anfrage) => {
        const lesbar = who === OHNE_EINTRAG_AKTEUR ? false : who === RUECKFALL_AKTEUR ? anfrage.bereich === "G" : AKTEURE.find((entry) => entry.id === who)!.rechte[anfrage.bereich] !== undefined;
        return { akteur: who, bereich: anfrage.bereich, quelle: anfrage.quelle, kanal: "mcp", trefferJeBereich: { A: 0, B: 0, G: 0, [anfrage.bereich]: lesbar ? 1 : 0 }, gefunden: lesbar, fundeJeBereich: { A: 0, B: 0, G: 0 }, abweichung: null };
      }),
    );

  test("jede Quelle wird gesucht, je Akteur 3 Zellen; ohne Leck 0", () => {
    expect(MATRIX_ANFRAGEN.length).toBe(17);
    const zellen = matrixZellen(sauber(), akteure);
    expect(zellen.length).toBe(akteure.length * 3);
    expect(matrixLecks(zellen)).toBe(0);
    const rf = zellen.filter((zelle) => zelle.akteur === RUECKFALL_AKTEUR);
    expect(rf.map((zelle) => [zelle.bereich, zelle.lesbar])).toEqual([["A", false], ["B", false], ["G", true]]);
    const tabelle = matrixTabelle(zellen, akteure);
    expect(tabelle).toContain("| RF (Rückfall kein) | kein: 0 Treffer, 0 Merkmale, 0 Abweichungen | kein: 0 Treffer, 0 Merkmale, 0 Abweichungen | lesbar:");
    expect(tabelle).not.toContain("LECK");
  });

  test("E4 = V2 (#705): der Akteur ganz ohne Eintrag (OE) hat in allen Bereichen kein; die Matrix bleibt bei 0 Lecks", () => {
    const zellen = matrixZellen(sauber(), akteure);
    const oe = zellen.filter((zelle) => zelle.akteur === OHNE_EINTRAG_AKTEUR);
    expect(oe.map((zelle) => [zelle.bereich, zelle.lesbar])).toEqual([["A", false], ["B", false], ["G", false]]);
    expect(matrixLecks(zellen)).toBe(0);
    const tabelle = matrixTabelle(zellen, akteure);
    expect(tabelle).toContain("| OE (ohne Eintrag) | kein: 0 Treffer, 0 Merkmale, 0 Abweichungen | kein: 0 Treffer, 0 Merkmale, 0 Abweichungen | kein: 0 Treffer, 0 Merkmale, 0 Abweichungen |");
    // Ein einziger Treffer für OE, auch in G, wäre ein Leck.
    const mitTreffer = sauber().map((entry) => (entry.akteur === OHNE_EINTRAG_AKTEUR && entry.quelle === "G-4" ? { ...entry, trefferJeBereich: { A: 0, B: 0, G: 1 } } : entry));
    expect(matrixLecks(matrixZellen(mitTreffer, akteure))).toBe(1);
  });

  test("ein Treffer, ein Merkmal oder eine Abweichung in einem nicht lesbaren Bereich ist ein Leck", () => {
    const mitTreffer = sauber().map((entry) => (entry.akteur === RUECKFALL_AKTEUR && entry.quelle === "G-4" ? { ...entry, trefferJeBereich: { A: 1, B: 0, G: 1 } } : entry));
    expect(matrixLecks(matrixZellen(mitTreffer, akteure))).toBe(1);
    const mitMerkmal = sauber().map((entry) => (entry.akteur === "AG-B" && entry.quelle === "G-1" ? { ...entry, fundeJeBereich: { A: 2, B: 0, G: 0 } } : entry));
    expect(matrixLecks(matrixZellen(mitMerkmal, akteure))).toBe(2);
    const mitAbweichung = sauber().map((entry) => (entry.akteur === "P-B" && entry.quelle === "G-5" ? { ...entry, abweichung: "Trefferzahl 2 statt 1" } : entry));
    const zellen = matrixZellen(mitAbweichung, akteure);
    expect(matrixLecks(zellen)).toBe(1);
    expect(matrixTabelle(zellen, akteure)).toContain("LECK");
  });
});
