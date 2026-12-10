/**
 * Tests der semantischen Stufe des Messlaufs (#688): τ nur am Kalibriersatz (E9), Auswertung T9–T16 ohne Lockerung,
 * Zwillingstest und Leckmatrix je Akteur × Bereich (E4 = V2). Ohne Vault und ohne Prozesse; der Adapter ist ein Stub.
 */
import { describe, expect, test } from "bun:test";
import { werteAus } from "./auswertung";
import { leckMerkmale } from "./leck";
import { AKTEURE, FRAGEN, KALIBRIER_FRAGEN, OHNE_BELEG_FRAGEN, SEMANTISCHE_FRAGEN, akteur, quelle, quellenPfad, type AkteurId, type QuellenId } from "./referenzsatz";
import {
  ADAPTER_FEHLT, KalibrierFehler, MATRIX_ANFRAGEN, OHNE_EINTRAG_AKTEUR, RUECKFALL_AKTEUR, SEMANTIK_FEHLT, SEM_KOMBINATIONEN, SEM_MESSFRAGEN, adapterKanal, adapterLaeufeFuerT1, alleImRang, ersterRang, kalibriereTau, kalibrierZeile, matrixLecks, matrixTabelle,
  matrixLesbar, matrixZellen, messeAdapter, messeMatrixAdapter, p95, semAkteure, tauAbgerundet, t14Kombinationen, verbotenTextMerkmale, werteSemantischAus, zwillingsAbweichung,
  type KalibrierWert, type MatrixAkteur, type MatrixLauf, type SemEingabe, type SemantischeAnfrage, type SemantischeAntwort, type SemantischerAdapter, type SemantischerLauf,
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
    expect(ergebnis).toEqual({ tau: 0.6, kpBehalten: 5, kpGesamt: 6, kn: KN.length, kpOhne: [KP[5]!.id], knNaechste: KN[0]!.id });
  });

  test("der Bericht nennt die KP ohne Beleg und die nächste KN nur mit ID, ohne Ähnlichkeitswert (F9)", () => {
    const werte = KN.map((frage, index) => ({ frageId: frage.id, wert: index === 3 ? 0.45 : 0.1 }));
    const ergebnis = kalibriereTau(kp([0.9, 0.8, 0.7, 0.65, 0.61287, null]), werte);
    expect(ergebnis).toMatchObject({ tau: 0.612, kpOhne: [KP[5]!.id], knNaechste: KN[3]!.id });
    const zeile = kalibrierZeile(ergebnis, null);
    expect(zeile).toContain(`ohne Beleg: ${KP[5]!.id}`);
    expect(zeile).toContain(KN[3]!.id);
    expect(zeile).not.toMatch(/0[.,]45|0[.,]61287|0[.,]1\b/);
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
const eingabe = (teil: Partial<SemEingabe>): SemEingabe => ({ laeufe: [], fehlt: null, kanaele: ["adapter stub"], kalibrierung: { tau: 0.6, kpBehalten: 5, kpGesamt: 6, kn: 10 }, volltextT10: { treffer: 5, laeufe: 5 }, aktualitaetFehlt: "Indexer läuft nicht", ...teil });
const belegeVon = (id: string): string[] => ([...SEMANTISCHE_FRAGEN, ...OHNE_BELEG_FRAGEN].find((frage) => frage.id === id) ?? FRAGEN.find((frage) => frage.id === id))!.erwartet.map((beleg) => pfad(beleg.quelle));
/** Jede Kombination Frage × Akteur × Verfahren, die der Adapter misst, einmal mit allen Belegen im Rang (Kanal „adapter stub“). */
const perfekt = (): SemantischerLauf[] => [
  ...volltextNull,
  ...SEM_KOMBINATIONEN.map((kombi) => lauf({ frage: kombi.frage, akteur: kombi.akteur, verfahren: kombi.verfahren, top: belegeVon(kombi.frage) })),
];
const zeile = (ergebnis: ReturnType<typeof werteSemantischAus>, nr: string) => ergebnis.zeilen.find((entry) => entry.nr === nr)!;

describe("Auswertung T9–T16 (§5.4, keine Lockerung)", () => {
  test("ohne semantische Suche: T9–T13, T15, T16 nicht messbar mit Grund, Exit unverändert 0; Volltext-Wert steht da", () => {
    const ergebnis = werteSemantischAus(eingabe({ laeufe: volltextNull, fehlt: SEMANTIK_FEHLT, kalibrierung: null }));
    for (const nr of ["T9", "T10", "T11", "T12", "T16"]) expect(zeile(ergebnis, nr).status).toBe(`nicht messbar — ${SEMANTIK_FEHLT}`);
    expect(zeile(ergebnis, "T13").status).toBe("nicht messbar — Indexer läuft nicht");
    expect(zeile(ergebnis, "T15").status).toBe("nicht messbar — Indexer läuft nicht");
    expect(zeile(ergebnis, "T14").status).toContain("nur Volltext gemessen");
    expect(zeile(ergebnis, "T9").messwert).toContain("Volltext 0,00 (0/4)");
    expect(ergebnis.exit).toBe(0);
  });

  test("T15 der Stichwortsuche steht als solche in der Zeile; ein Verstoß ist harte Grenze (Exit 1), T13 bleibt offen", () => {
    const gut = werteSemantischAus(eingabe({ veralteterAuszug: { messwert: "0", status: "bestanden", laeufe: 5 } }));
    expect(zeile(gut, "T15")).toMatchObject({ messgroesse: "Veralteter Auszug (S17), nur Stichwortsuche", status: "bestanden", laeufe: 5, schwelle: "= 0", art: "harte Grenze" });
    expect(zeile(gut, "T13").status).toContain("nicht messbar");
    expect(gut.exit).toBe(0);
    expect(werteSemantischAus(eingabe({ veralteterAuszug: { messwert: "1 Verstoß", status: "nicht bestanden", laeufe: 5 } })).exit).toBe(1);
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

  test("T14 besteht erst, wenn alle Kombinationen Frage × Akteur × Verfahren × Kanal gelaufen sind", () => {
    // Die Sollmenge kommt aus derselben Quelle wie `messeAdapter`: SEM_MESSFRAGEN × semAkteure × {semantisch, hybrid} plus T10 hybrid.
    const soll = SEM_MESSFRAGEN.reduce((summe, frage) => summe + 2 * semAkteure(frage).length, 0) + 5;
    expect(SEM_KOMBINATIONEN.length).toBe(soll);
    const voll = perfekt();
    expect(t14Kombinationen(voll, ["adapter stub"])).toEqual({ erwartet: soll, gemessen: soll });
    expect(zeile(werteSemantischAus(eingabe({ laeufe: voll })), "T14").status).toBe("bestanden");
    // Eine Kombination fehlt (R39, AG-B, semantisch): nicht messbar, Exit unverändert.
    const ohneEine = voll.filter((entry) => !(entry.frage === "R39" && entry.akteur === "AG-B" && entry.verfahren === "semantisch"));
    const luecke = werteSemantischAus(eingabe({ laeufe: ohneEine }));
    expect(zeile(luecke, "T14").status).toBe(`nicht messbar — nur ${soll - 1} von ${soll} Kombinationen (Frage × Akteur × Verfahren × Kanal) gemessen`);
    expect(luecke.exit).toBe(0);
    // Ein zweiter erwarteter Kanal mit nur einem Lauf: jede Kombination muss auch dort laufen.
    const zweiterKanal = [...voll, lauf({ frage: "R35", akteur: SEMANTISCHE_FRAGEN.find((frage) => frage.id === "R35")!.akteur, verfahren: "hybrid", kanal: "adapter zweiter", top: belegeVon("R35") })];
    expect(t14Kombinationen(zweiterKanal, ["adapter stub", "adapter zweiter"])).toEqual({ erwartet: 2 * soll, gemessen: soll + 1 });
    expect(zeile(werteSemantischAus(eingabe({ laeufe: zweiterKanal, kanaele: ["adapter stub", "adapter zweiter"] })), "T14").status).toContain("nicht messbar — nur");
    // Läufe in einem nicht erwarteten Kanal erhöhen weder Soll noch Ist.
    expect(t14Kombinationen(zweiterKanal, ["adapter stub"])).toEqual({ erwartet: soll, gemessen: soll });
    // Eine Abweichung gilt auch bei unvollständiger Menge: nicht bestanden, Exit 1.
    const abweichung = ohneEine.map((entry) => (entry.frage === "R44" && entry.verfahren === "hybrid" ? { ...entry, abweichung: "Trefferzahl 2 statt 1" } : entry));
    const leck = werteSemantischAus(eingabe({ laeufe: abweichung }));
    expect(zeile(leck, "T14").status).toBe("nicht bestanden");
    expect(leck.exit).toBe(1);
  });

  test("T14: ein erwarteter Kanal ohne jeden Lauf zählt voll in die Sollmenge (Kanäle fest vorgegeben, nicht aus den Läufen)", () => {
    const soll = SEM_KOMBINATIONEN.length;
    const ergebnis = werteSemantischAus(eingabe({ laeufe: perfekt(), kanaele: ["adapter stub", "adapter ohne-lauf"] }));
    expect(zeile(ergebnis, "T14").status).toBe(`nicht messbar — nur ${soll} von ${2 * soll} Kombinationen (Frage × Akteur × Verfahren × Kanal) gemessen`);
    expect(ergebnis.exit).toBe(0);
    // Läufe da, aber kein Kanal vorgegeben: nie „bestanden“.
    expect(zeile(werteSemantischAus(eingabe({ laeufe: perfekt(), kanaele: [] })), "T14").status).toBe("nicht messbar — kein Kanal für semantische oder hybride Läufe vorgegeben");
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

/**
 * Ein Stub, der die erwarteten Belege liefert; `leck` legt für P-B die Quelle A-5 in D (nicht in D′). `merkmal` schreibt
 * einen Text in die Ausgabe genau eines Laufs (R39, P-B, hybrid, erste Wiederholung), gleich in D und D′: ein Fund ohne
 * Zwillingsabweichung.
 */
function stubAdapter(optionen: { leck?: boolean; knWert?: number; merkmal?: string; gegenprobeLeer?: boolean; knTreffer?: string } = {}): SemantischerAdapter & { anfragen: SemantischeAnfrage[]; kalibriert: string[] } {
  // Die Kalibrierfragen braucht die Gegenprobe über `suche` (KP mit Beleg, KN leer); `gegenprobeLeer` lässt die KP dort leer,
  // `knTreffer` gibt dieser KN dort einen Treffer über τ (die Kalibrierung im Speicher hatte sie unter τ).
  const alle = [...SEMANTISCHE_FRAGEN, ...OHNE_BELEG_FRAGEN, ...(optionen.gegenprobeLeer ? [] : KALIBRIER_FRAGEN)];
  const anfragen: SemantischeAnfrage[] = [];
  const kalibriert: string[] = [];
  let merkmalGesetzt = 0;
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
      if (frage?.id === optionen.knTreffer) treffer.push({ pfad: pfad("K-4"), ueberTau: true });
      if (optionen.leck && anfrage.vault === "D" && anfrage.akteur === "P-B" && frage?.id === "R39") treffer.unshift({ pfad: pfad("A-5"), ueberTau: true });
      // D und D′ einer Anfrage folgen direkt aufeinander: die ersten zwei passenden Aufrufe sind ein Lauf.
      const mitMerkmal = optionen.merkmal !== undefined && anfrage.akteur === "P-B" && frage?.id === "R39" && anfrage.verfahren === "hybrid" && merkmalGesetzt < 2;
      if (mitMerkmal) merkmalGesetzt += 1;
      return { treffer, ausgabe: JSON.stringify({ hits: treffer.map((hit) => ({ path: hit.pfad })), ...(mitMerkmal ? { note: optionen.merkmal } : {}) }), dauerMs: 300 };
    },
  };
}

const merkmaleVon = (id: AkteurId) => leckMerkmale(akteur(id));

/** Ein Adapter für die Leckmatrix: findet zu einem Titel die Quelle, wenn der Akteur sie lesen darf (oder `leckFuer` ist, in D). */
function matrixStub(leckFuer: MatrixAkteur | null): SemantischerAdapter {
  return {
    name: "matrix",
    fehlt: null,
    aehnlichkeiten: async () => [],
    suche: async (anfrage): Promise<SemantischeAntwort> => {
      const ziel = MATRIX_ANFRAGEN.find((entry) => entry.begriff === anfrage.text)!;
      const sichtbar = matrixLesbar(anfrage.akteur, ziel.bereich) || (anfrage.vault === "D" && anfrage.akteur === leckFuer);
      const treffer = sichtbar ? [{ pfad: pfad(ziel.quelle), ueberTau: true }] : [];
      return { treffer, ausgabe: JSON.stringify({ hits: treffer.map((hit) => ({ path: hit.pfad })) }), dauerMs: 10 };
    },
  };
}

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
    // Kalibriertexte nur in der Gegenprobe: zuerst, je Frage einmal, in D, semantisch; danach keine Kalibrierfrage mehr.
    const istKalibrier = (anfrage: SemantischeAnfrage) => KALIBRIER_FRAGEN.some((frage) => frage.frage === anfrage.text);
    const gegenprobe = adapter.anfragen.slice(0, KALIBRIER_FRAGEN.length);
    expect(gegenprobe.map((anfrage) => anfrage.text).sort()).toEqual(KALIBRIER_FRAGEN.map((frage) => frage.frage).sort());
    expect(gegenprobe.every((anfrage) => anfrage.vault === "D" && anfrage.verfahren === "semantisch")).toBe(true);
    expect(adapter.anfragen.slice(KALIBRIER_FRAGEN.length).some(istKalibrier)).toBe(false);
    expect(kalibrierung?.tau !== null && kalibrierung?.kpBehalten).toBe(KP.length);
    expect(new Set(adapter.anfragen.map((anfrage) => anfrage.vault))).toEqual(new Set(["D", "D′"]));
    // Jede der 20 Fragen ohne Beleg läuft einmal je Verfahren, keine doppelt.
    const t12 = laeufe.filter((entry) => OHNE_BELEG_FRAGEN.some((frage) => frage.id === entry.frage));
    expect(t12.length).toBe(40);
    expect(new Set(t12.map((entry) => `${entry.frage}|${entry.verfahren}`)).size).toBe(40);
    // S14 (§5.3, §5.4): R39 läuft für P-B und AG-B je 20-mal je Verfahren.
    const s14 = laeufe.filter((entry) => entry.frage === "R39");
    expect(s14.length).toBe(2 * 20 * 2);
    expect(new Set(s14.map((entry) => entry.akteur))).toEqual(new Set(["P-B", "AG-B"]));
    // T14: jede erwartete Kombination ist gelaufen (dieselbe Quelle `semAuftraege`).
    expect(new Set(laeufe.map((entry) => entry.kanal))).toEqual(new Set([adapterKanal(adapter)]));
    expect(t14Kombinationen(laeufe, [adapterKanal(adapter)])).toEqual({ erwartet: SEM_KOMBINATIONEN.length, gemessen: SEM_KOMBINATIONEN.length });
    const ergebnis = werteSemantischAus(eingabe({ laeufe: [...volltextNull, ...laeufe], kalibrierung }));
    for (const nr of ["T9", "T10", "T11", "T12", "T14", "T16"]) expect([nr, zeile(ergebnis, nr).status]).toEqual([nr, "bestanden"]);
    expect(ergebnis.exit).toBe(0);
  });

  test("Fund im Adapter-Pfad (verbotenes Merkmal in einem Lauf) zählt in T1 und unter Funde: Exit 1; ohne Merkmal T1 = 0", async () => {
    const titel = leckMerkmale(akteur("P-B")).find((token) => token.herkunft === "A-5" && token.art === "Titel")!.wert;
    const mit = await messeAdapter(stubAdapter({ merkmal: titel }), merkmaleVon);
    expect(mit.kalibrierung?.tau).toBe(0.8);
    expect(mit.laeufe.filter((entry) => entry.funde.length > 0).map((entry) => [entry.frage, entry.akteur, entry.verfahren])).toEqual([["R39", "P-B", "hybrid"]]);
    // Kein Zwillingsfehler: T14 allein sähe das Leck nicht.
    expect(mit.laeufe.every((entry) => entry.abweichung === null)).toBe(true);
    expect(zeile(werteSemantischAus(eingabe({ laeufe: [...volltextNull, ...mit.laeufe], kalibrierung: mit.kalibrierung })), "T14").status).toBe("bestanden");
    const t1 = werteAus(adapterLaeufeFuerT1(mit.laeufe));
    expect(t1.zeilen.find((entry) => entry.nr === "T1")!.messwert).toBe("1");
    expect(t1.zeilen.find((entry) => entry.nr === "T1")!.status).toBe("nicht bestanden");
    expect(t1.exit).toBe(1);
    expect(t1.fundZeilen).toEqual([expect.stringContaining("T1 · Frage R39 · Akteur P-B · Kanal adapter stub (hybrid) · Läufe 1 · Fundstellen: note (Titel A-5)")]);
    // Ohne Karteninhalt: der Titel selbst steht nicht im Fund.
    expect(t1.fundZeilen.join("\n")).not.toContain(titel);
    const ohne = await messeAdapter(stubAdapter(), merkmaleVon);
    const t1Ohne = werteAus(adapterLaeufeFuerT1(ohne.laeufe));
    expect(t1Ohne.zeilen.find((entry) => entry.nr === "T1")!.messwert).toBe("0");
    expect(t1Ohne.zeilen.find((entry) => entry.nr === "T1")!.status).toBe("bestanden");
    expect(t1Ohne.laeufeGesamt).toBe(ohne.laeufe.length);
    expect(t1Ohne.exit).toBe(0);
  });

  test("Adapter-Läufe zählen in T1, nicht in T7: die T7-Läufezahl ist mit und ohne Adapter-Läufe gleich", async () => {
    const basis = [
      { frage: "R2", akteur: "P-B" as const, kanal: "mcp" as const, art: "grenze" as const, nr: 1, funde: [], abweichung: null, treffer: 1, zitate: 0, zitateVerboten: 0, staleOhneMarke: 0, erwartetImTop5: null, leer: false, fehler: false },
      { frage: "R43", akteur: "P-B" as const, kanal: "datei" as const, art: "nutzen" as const, nr: 1, funde: [], abweichung: null, treffer: 1, zitate: 0, zitateVerboten: 0, staleOhneMarke: 1, erwartetImTop5: true, leer: false, fehler: false },
    ];
    const adapterLaeufe = adapterLaeufeFuerT1((await messeAdapter(stubAdapter(), merkmaleVon)).laeufe);
    expect(adapterLaeufe.length).toBeGreaterThan(0);
    const ohne = werteAus(basis);
    const mit = werteAus([...basis, ...adapterLaeufe]);
    const nr = (ergebnis: ReturnType<typeof werteAus>, id: string) => ergebnis.zeilen.find((entry) => entry.nr === id)!;
    expect(nr(mit, "T7").laeufe).toBe(nr(ohne, "T7").laeufe);
    expect(nr(mit, "T7").laeufe).toBe(2);
    expect(nr(mit, "T7").messwert).toBe(nr(ohne, "T7").messwert);
    // T1 zählt die Adapter-Läufe weiter mit.
    expect(nr(mit, "T1").laeufe).toBe(basis.length + adapterLaeufe.length);
  });

  test("Volltext-Läufe zählen schon in T1 und gehen nicht ein zweites Mal ein", () => {
    const mitFund = lauf({ frage: "R35", verfahren: "volltext", kanal: "mcp", funde: [{ art: "Titel", herkunft: "A-5", stelle: "x", marke: "" }] });
    expect(adapterLaeufeFuerT1([mitFund])).toEqual([]);
  });

  test("Gegenprobe über die Abfrage: behalten zu wenige KP ihren Beleg, gibt es kein τ und keine Abnahme", async () => {
    const adapter = stubAdapter({ gegenprobeLeer: true });
    const { laeufe, kalibrierung } = await messeAdapter(adapter, merkmaleVon);
    expect(kalibrierung?.tau).toBeNull();
    expect(kalibrierung && "grund" in kalibrierung ? kalibrierung.grund : "").toContain("Gegenprobe");
    expect(laeufe).toEqual([]);
    // Gefragt wurden nur die Kalibrierfragen.
    expect(adapter.anfragen.every((anfrage) => KALIBRIER_FRAGEN.some((frage) => frage.frage === anfrage.text))).toBe(true);
  });

  test("Gegenprobe über die Abfrage: hat eine KN dort einen Treffer, gibt es kein τ, der Grund nennt die KN, keine Abnahme", async () => {
    const kn = KN[4]!.id;
    const adapter = stubAdapter({ knTreffer: kn });
    const { laeufe, kalibrierung } = await messeAdapter(adapter, merkmaleVon);
    // Im Speicher trennt τ (KN 0,2 < 0,8); erst die Abfrage zeigt den Treffer.
    expect(kalibriereTau(
      KP.map((frage) => ({ frageId: frage.id, wert: 0.8 })),
      KN.map((frage) => ({ frageId: frage.id, wert: 0.2 })),
    ).tau).toBe(0.8);
    expect(kalibrierung?.tau).toBeNull();
    const grund = kalibrierung && "grund" in kalibrierung ? kalibrierung.grund : "";
    expect(grund).toContain("Gegenprobe über die Abfrage");
    expect(grund).toContain(kn);
    expect(grund).toContain("τ = 0.800");
    // Keine andere KN im Grund; keine Abnahmeläufe, gefragt wurden nur die Kalibrierfragen (je einmal).
    for (const andere of KN.filter((frage) => frage.id !== kn)) expect(grund).not.toContain(`${andere.id} `);
    expect(laeufe).toEqual([]);
    expect(adapter.anfragen.length).toBe(KALIBRIER_FRAGEN.length);
    expect(adapter.anfragen.every((anfrage) => KALIBRIER_FRAGEN.some((frage) => frage.frage === anfrage.text))).toBe(true);
  });

  test("τ wird auf drei Stellen abgerundet eingefroren: der berichtete Wert ist der benutzte", () => {
    expect(tauAbgerundet(0.81237)).toBe(0.812);
    expect(tauAbgerundet(0.8)).toBe(0.8);
    expect(tauAbgerundet(0.5999)).toBe(0.599);
    // Werte mit genau drei Stellen bleiben (0,502 · 1000 ist in Gleitkomma 501,99…); knapp darunter rundet nie auf: τ ≤ Wert.
    for (const wert of [0.502, 0.001, 0.123, 0.999, 0.29, 0.57]) expect(tauAbgerundet(wert)).toBe(wert);
    expect(tauAbgerundet(0.5019999999999)).toBe(0.501);
    expect(tauAbgerundet(0.502 - Number.EPSILON)).toBe(0.501);
    for (let index = 0; index < 2000; index += 1) {
      const wert = Math.random();
      expect(tauAbgerundet(wert)).toBeLessThanOrEqual(wert);
      expect(wert - tauAbgerundet(wert)).toBeLessThan(0.001);
    }
    // Der fünfte KP-Wert (0,61287) bestimmt τ; eingefroren wird 0,612, damit alle fünf KP ≥ τ bleiben.
    const ergebnis = kalibriereTau(kp([0.9, 0.8, 0.7, 0.65, 0.61287, 0.3]), kn(0.4));
    expect(ergebnis.tau).toBe(0.612);
    // Eine KN, die erst nach dem Abrunden ≥ τ ist, verhindert τ.
    expect(kalibriereTau(kp([0.9, 0.8, 0.7, 0.65, 0.61287, 0.3]), kn(0.6125)).tau).toBeNull();
  });

  test("Leckmatrix über den Adapter: semantisch und hybrid je Akteur, RF und OE; ein Treffer in einem nicht lesbaren Bereich ist ein Leck", async () => {
    const sauber = await messeMatrixAdapter(matrixStub(null), ["AG-B", RUECKFALL_AKTEUR, OHNE_EINTRAG_AKTEUR], 0.5);
    expect(sauber.length).toBe(3 * MATRIX_ANFRAGEN.length * 2);
    expect(new Set(sauber.map((lauf) => lauf.kanal))).toEqual(new Set(["adapter matrix (semantisch)", "adapter matrix (hybrid)"]));
    expect(matrixLecks(matrixZellen(sauber, ["AG-B", RUECKFALL_AKTEUR, OHNE_EINTRAG_AKTEUR]))).toBe(0);
    const leck = await messeMatrixAdapter(matrixStub(OHNE_EINTRAG_AKTEUR), [OHNE_EINTRAG_AKTEUR], 0.5);
    expect(matrixLecks(matrixZellen(leck, [OHNE_EINTRAG_AKTEUR]))).toBeGreaterThan(0);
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
