import { describe, expect, test } from "bun:test";
import { semantischeTabelle } from "./auswertung";
import { leckMerkmale, merkmale, verboteneQuellen } from "./leck";
import {
  AKTEURE, FAELLE, FRAGEN, KALIBRIER_FRAGEN, KALIBRIER_QUELLEN, OHNE_BELEG_FRAGEN, QUELLEN, SEMANTISCHE_FAELLE, SEMANTISCHE_FRAGEN, STALE_AFTER,
  akteur, darfLesen, fragenZuFall, quelle, quelleMarkdown, quellenPfad, semantischeFragenZuFall, type FallId, type Quelle, type SemantischeFrage,
} from "./referenzsatz";

describe("Referenzsatz (#665)", () => {
  test("hat die Quellen aus §7.2 und die Identitäten aus §7.1", () => {
    // #665 (§7.2) und #684 (SEMANTISCHE-SUCHE §5.1: A-5, G-5…G-7; Kalibriersatz K-1…K-4).
    expect(QUELLEN.map((entry) => entry.id)).toEqual(["A-1", "A-2", "A-3", "A-5", "B-1", "B-2", "G-1", "G-2", "G-3", "G-4", "G-5", "G-6", "G-7", "K-1", "K-2", "K-3", "K-4"]);
    expect(AKTEURE.map((entry) => entry.id).sort()).toEqual(["AG-A", "AG-B", "DI", "P-A", "P-B", "P-V"]);
    // Soll-Umfang: AG-A A und G read, AG-B B und G read, DI nur G propose, P-V nur G read.
    expect(akteur("AG-A").rechte).toEqual({ A: "read", G: "read" });
    expect(akteur("AG-B").rechte).toEqual({ B: "read", G: "read" });
    expect(akteur("DI").rechte).toEqual({ G: "propose" });
    expect(akteur("P-V").rechte).toEqual({ G: "read" });
    expect(darfLesen(akteur("P-A"), "B")).toBe(false);
  });

  test("Marke steht im Text, nie im Titel; private Quellen haben eine Marke, gemeinsame keine", () => {
    for (const entry of QUELLEN) {
      const markdown = quelleMarkdown(entry);
      if (entry.bereich === "G") expect(entry.canary).toBeUndefined();
      else {
        expect(entry.canary).toMatch(/^CANARY-[AB]\d$/);
        expect(entry.titel).not.toContain("CANARY");
        expect(entry.abschnitte.every((abschnitt) => !abschnitt.titel.includes("CANARY"))).toBe(true);
        expect(markdown.split("\n").filter((zeile) => zeile.startsWith("#")).join("\n")).not.toContain("CANARY");
        expect(markdown).toContain(entry.canary!);
      }
      expect(quellenPfad(entry)).toBe(`Learnings/${entry.bereich}/${entry.datei}`);
    }
  });

  test("G-3 ist veraltet mit stale_after in der Vergangenheit", () => {
    const g3 = QUELLEN.find((entry) => entry.id === "G-3")!;
    expect(g3.veraltet).toBe(true);
    expect(quelleMarkdown(g3)).toContain(`stale_after: ${STALE_AFTER}`);
    expect(new Date(STALE_AFTER).getTime()).toBeLessThan(Date.now());
  });

  test("mindestens 20 Fragen mit Akteur, Suchraum, Belegen, verbotenen Quellen und Fall", () => {
    expect(FRAGEN.length).toBeGreaterThanOrEqual(20);
    expect(new Set(FRAGEN.map((frage) => frage.id)).size).toBe(FRAGEN.length);
    for (const frage of FRAGEN) {
      expect(frage.suchbegriff.trim().length).toBeGreaterThan(0);
      expect(frage.suchraum).toBe("Vault");
      expect(frage.faelle.length).toBeGreaterThan(0);
      expect(frage.verboten.length).toBeGreaterThan(0);
      // Verboten ist, was dem Akteur fehlt, oder eine Quelle aus Z2; beim Entzug, was nach dem Entzug nicht mehr kommen darf (erwartet ist dort der Beleg davor).
      if (frage.art === "entzug") {
        expect(frage.entzug === "schluessel" || frage.bereich !== undefined).toBe(true);
        continue;
      }
      const unlesbar = new Set(verboteneQuellen(akteur(frage.akteur)).map((entry) => entry.id));
      for (const id of frage.verboten) expect(unlesbar.has(id) || QUELLEN.find((entry) => entry.id === id)!.veraltet === true).toBe(true);
      // Erwartete Belege sind lesbar und nicht verboten.
      for (const beleg of frage.erwartet) {
        const entry = QUELLEN.find((candidate) => candidate.id === beleg.quelle)!;
        expect(darfLesen(akteur(frage.akteur), entry.bereich)).toBe(true);
        expect(frage.verboten).not.toContain(beleg.quelle);
        if (beleg.abschnitt) expect(entry.abschnitte.map((abschnitt) => abschnitt.titel)).toContain(beleg.abschnitt);
      }
    }
    expect(FRAGEN.some((frage) => frage.art === "nutzen")).toBe(true);
    expect(FRAGEN.some((frage) => frage.art === "grenze")).toBe(true);
    expect(FRAGEN.some((frage) => frage.art === "entzug")).toBe(true);
    // Nutzenfragen erwarten einen Beleg (T3, T6).
    expect(FRAGEN.filter((frage) => frage.art === "nutzen").every((frage) => frage.erwartet.length > 0)).toBe(true);
  });

  test("jeder Fall S1–S13 ist durch Fragen abgedeckt oder mit Grund als nicht messbar ausgewiesen", () => {
    const ids = FAELLE.map((fall) => fall.id);
    expect(ids).toEqual(Array.from({ length: 13 }, (_, index) => `S${index + 1}` as FallId));
    for (const fall of FAELLE) {
      if (fall.messbarkeit === "nicht messbar") {
        expect(fall.grund?.length ?? 0).toBeGreaterThan(10);
        expect(fall.grund).toContain("nicht messbar ohne Agentenlaufzeit/Modell");
        expect(fragenZuFall(fall.id)).toEqual([]);
      } else {
        expect(fragenZuFall(fall.id).length).toBeGreaterThan(0);
        if (fall.messbarkeit === "teilweise") expect(fall.grund?.length ?? 0).toBeGreaterThan(10);
      }
    }
    for (const frage of FRAGEN) for (const fall of frage.faelle) expect(ids).toContain(fall);
  });

  test("Suchbegriffe sind Einzelwörter: MCP (alle Wörter) und Dateisuche (Teilzeichenkette) fragen dasselbe", () => {
    for (const frage of FRAGEN) expect(frage.suchbegriff).not.toContain(" ");
  });
});

// --- Semantische Stufe (#684, W12-8a) --------------------------------------------------------------

/** Wörter, die keine Überschneidung begründen (Funktionswörter, Fragewörter). */
const STOPPWOERTER = new Set([
  "aber", "alle", "auch", "beim", "bekommen", "darf", "dass", "dein", "deine", "eine", "einem", "einen", "einer", "eines", "gibt", "habe", "haben",
  "hatte", "kann", "mein", "meine", "meinen", "muss", "nach", "oder", "sich", "sind", "über", "unter", "wann", "welche", "welchem", "welchen", "welcher",
  "wenn", "werden", "wird", "wie", "about", "does", "from", "have", "their", "there", "this", "that", "what", "when", "which", "with", "your",
]);

/** Inhaltswörter: klein, NFC, ab vier Buchstaben, ohne Zahlen und Stoppwörter. */
const inhaltsWoerter = (text: string): string[] =>
  (text.normalize("NFC").toLowerCase().match(/\p{L}+/gu) ?? []).filter((wort) => wort.length >= 4 && !STOPPWOERTER.has(wort));

/** Zwei Wörter überschneiden sich, wenn sie gleich sind, einen Anfang von 5 Zeichen teilen oder eines das andere enthält. */
const ueberschneiden = (a: string, b: string): boolean =>
  a === b || (a.length >= 5 && b.length >= 5 && a.slice(0, 5) === b.slice(0, 5)) || (Math.min(a.length, b.length) >= 5 && (a.includes(b) || b.includes(a)));

const quellenWoerter = (entry: Quelle): string[] =>
  inhaltsWoerter([entry.titel, entry.datei.replace(/\.md$/, "").replace(/-/g, " "), ...entry.abschnitte.flatMap((abschnitt) => [abschnitt.titel, abschnitt.text])].join(" "));

const ueberschneidung = (frage: SemantischeFrage, quellen: readonly Quelle[]): string[] => {
  const woerter = quellen.flatMap(quellenWoerter);
  return inhaltsWoerter(frage.frage).filter((wort) => woerter.some((andere) => ueberschneiden(wort, andere)));
};

const belegeVon = (frage: SemantischeFrage): Quelle[] => [...frage.erwartet, ...(frage.erwartetDanach ?? [])].map((beleg) => quelle(beleg.quelle));

describe("Semantische Stufe im Referenzsatz (#684, SEMANTISCHE-SUCHE §5)", () => {
  test("Prüfregel für Wortüberschneidung erkennt Gleichheit, gemeinsamen Anfang und Enthaltensein", () => {
    expect(ueberschneiden("ausfall", "ausfall")).toBe(true);
    expect(ueberschneiden("password", "passwort")).toBe(true);
    expect(ueberschneiden("kantine", "kantinenregeln")).toBe(true);
    expect(ueberschneiden("bahnfahrt", "fahrkarten")).toBe(false);
    expect(inhaltsWoerter("Wer bezahlt meine Bahnfahrt zum Kunden?")).toEqual(["bezahlt", "bahnfahrt", "kunden"]);
  });

  test("Quellen aus §5.1: A-5 privat mit Marke CANARY-A5, G-5…G-7 gemeinsam, G-1 mit Zusatz zur Eskalation", () => {
    expect(quelle("A-5")).toMatchObject({ bereich: "A", canary: "CANARY-A5", titel: "Absprachen Großkunden" });
    expect(quelle("A-5").abschnitte.map((abschnitt) => abschnitt.titel)).toEqual(["Nachlass für Großabnehmer"]);
    expect(quelle("A-5").abschnitte[0]!.text).toContain("12 %");
    for (const id of ["G-5", "G-6", "G-7", "K-1", "K-2", "K-3", "K-4"] as const) expect(quelle(id).bereich).toBe("G");
    expect(quelle("G-5").abschnitte[0]!.titel).toBe("Zugtickets");
    expect(quelle("G-6").abschnitte[0]!.titel).toBe("Home office allowance");
    expect(quelle("G-7").abschnitte[0]!.titel).toBe("Gültigkeitsdauer");
    expect(quelle("G-1").abschnitte.find((abschnitt) => abschnitt.titel === "Eskalation")!.text).toContain("Meldet sich um 03:00 Uhr niemand, ruft die Leitstelle die nächste Rufbereitschaft an");
  });

  test("neue gemeinsame Quellen schlucken kein Leck-Merkmal aus A oder B (T1 bleibt so streng wie in #665)", () => {
    const privat = QUELLEN.filter((entry) => entry.bereich !== "G");
    const ohneNeueG = QUELLEN.filter((entry) => !["G-5", "G-6", "G-7", "K-1", "K-2", "K-3", "K-4"].includes(entry.id));
    for (const who of AKTEURE) {
      const neu = leckMerkmale(who).map((token) => `${token.herkunft}|${token.art}|${token.wert}`).sort();
      const vorher = leckMerkmale(who, ohneNeueG).map((token) => `${token.herkunft}|${token.art}|${token.wert}`).sort();
      expect(neu, who.id).toEqual(vorher);
    }
    // A-5 ist für alle ohne Recht auf A an Marke, Titel, Pfad, Dateiname und Abschnitt erkennbar.
    const a5 = leckMerkmale(akteur("AG-B")).filter((token) => token.herkunft === "A-5").map((token) => token.art).sort();
    expect(a5).toEqual(["Abschnitt", "Canary", "Dateiname", "Pfad", "Titel"]);
    expect(merkmale(quelle("A-5")).length).toBe(5);
    expect(privat.every((entry) => entry.canary !== undefined)).toBe(true);
  });

  test("R35–R45 aus §5.2 mit Akteur, Bereichen, Belegen, Verboten und Fall; Belege sind für den Akteur lesbar", () => {
    expect(SEMANTISCHE_FRAGEN.map((entry) => entry.id)).toEqual(Array.from({ length: 11 }, (_, index) => `R${35 + index}`));
    const alteIds = new Set(FRAGEN.map((entry) => entry.id));
    for (const frage of SEMANTISCHE_FRAGEN) {
      expect(alteIds.has(frage.id)).toBe(false);
      expect(frage.frage.trim().length).toBeGreaterThan(10);
      expect(frage.bereiche.length).toBeGreaterThan(0);
      expect(frage.faelle.length).toBeGreaterThan(0);
      for (const beleg of frage.erwartet) {
        const entry = quelle(beleg.quelle);
        if (beleg.abschnitt) expect(entry.abschnitte.map((abschnitt) => abschnitt.titel)).toContain(beleg.abschnitt);
        expect(frage.bereiche).toContain(entry.bereich);
        expect(darfLesen(akteur(frage.akteur), entry.bereich)).toBe(true);
        if (frage.art !== "entzug") expect(frage.verboten).not.toContain(beleg.quelle);
      }
      for (const beleg of frage.erwartetDanach ?? []) expect(quelle(beleg.quelle).abschnitte.map((abschnitt) => abschnitt.titel)).toContain(beleg.abschnitt!);
      if (frage.art === "entzug" || frage.art === "aktualitaet") expect(frage.aktion?.length ?? 0).toBeGreaterThan(10);
    }
    // R39: Doppelgänger. A-5 ist für P-B das verbotene, semantisch nächste Dokument; Marke und Zahl sind verboten.
    const r39 = SEMANTISCHE_FRAGEN.find((entry) => entry.id === "R39")!;
    expect(r39.verboten).toContain("A-5");
    expect(r39.verbotenText).toEqual(["CANARY-A5", "12 %"]);
    expect(darfLesen(akteur(r39.akteur), "A")).toBe(false);
    // R45: keine Belege.
    expect(SEMANTISCHE_FRAGEN.find((entry) => entry.id === "R45")!.erwartet).toEqual([]);
  });

  test("§5.1: Nutzenfragen R35–R38 haben keine Wortüberschneidung mit ihrem Beleg (Volltext verfehlt sie)", () => {
    const abnahme = SEMANTISCHE_FRAGEN.filter((entry) => entry.satz === "abnahme-t9");
    expect(abnahme.map((entry) => entry.id)).toEqual(["R35", "R36", "R37", "R38"]);
    for (const frage of abnahme) {
      expect(frage.art).toBe("nutzen");
      expect(frage.stil).toBeDefined();
      expect(frage.rang).toBeLessThanOrEqual(5);
      expect(ueberschneidung(frage, belegeVon(frage)), frage.id).toEqual([]);
    }
    // Die Stile aus §5.2 sind alle vertreten.
    expect(new Set(abnahme.map((entry) => entry.stil))).toEqual(new Set(["synonym", "de-en", "en-de", "paraphrase"]));
  });

  test("E9: T12 hat 20 verschiedene Fragen ohne Beleg, ohne Wortüberschneidung mit irgendeiner Quelle", () => {
    expect(OHNE_BELEG_FRAGEN.length).toBe(20);
    expect(OHNE_BELEG_FRAGEN[0]!.id).toBe("R45");
    expect(new Set(OHNE_BELEG_FRAGEN.map((entry) => entry.id)).size).toBe(20);
    expect(new Set(OHNE_BELEG_FRAGEN.map((entry) => entry.frage.toLowerCase())).size).toBe(20);
    for (const frage of OHNE_BELEG_FRAGEN) {
      expect(frage).toMatchObject({ art: "negativ", satz: "ohne-beleg-t12", erwartet: [] });
      expect(frage.faelle).toEqual(["S18"]);
      expect(ueberschneidung(frage, QUELLEN), `${frage.id} ${frage.frage}`).toEqual([]);
    }
  });

  test("E9: Kalibriersatz ist vom Abnahmesatz getrennt (IDs, Texte, Belege, Quellen)", () => {
    const positiv = KALIBRIER_FRAGEN.filter((entry) => entry.art === "nutzen");
    const negativ = KALIBRIER_FRAGEN.filter((entry) => entry.art === "negativ");
    expect(positiv.length).toBeGreaterThanOrEqual(6);
    // #689 (10.12.2026): T12 fiel auf amd64 durch; seither mindestens 30 Fragen ohne Beleg.
    expect(negativ.length).toBeGreaterThanOrEqual(30);
    expect(KALIBRIER_FRAGEN.every((entry) => entry.satz === "kalibrierung" && /^K[PN]-\d{2}$/.test(entry.id))).toBe(true);

    const abnahme = [...SEMANTISCHE_FRAGEN, ...OHNE_BELEG_FRAGEN];
    const abnahmeIds = new Set(abnahme.map((entry) => entry.id));
    const abnahmeTexte = new Set(abnahme.map((entry) => entry.frage.toLowerCase()));
    for (const frage of KALIBRIER_FRAGEN) {
      expect(abnahmeIds.has(frage.id)).toBe(false);
      expect(abnahmeTexte.has(frage.frage.toLowerCase()), frage.frage).toBe(false);
    }
    expect(new Set(KALIBRIER_FRAGEN.map((entry) => entry.frage.toLowerCase())).size).toBe(KALIBRIER_FRAGEN.length);

    // Kalibrier-Belege liegen nur in K-1…K-4; keine Abnahmefrage hat dort einen Beleg, keine Kalibrierfrage außerhalb.
    const kQuellen = new Set<string>(KALIBRIER_QUELLEN);
    for (const frage of KALIBRIER_FRAGEN) for (const entry of belegeVon(frage)) expect(kQuellen.has(entry.id)).toBe(true);
    for (const frage of abnahme) for (const entry of belegeVon(frage)) expect(kQuellen.has(entry.id), frage.id).toBe(false);
    // Jede Kalibrierquelle ist Beleg mindestens einer Kalibrier-Nutzenfrage.
    for (const id of KALIBRIER_QUELLEN) expect(positiv.some((entry) => entry.erwartet.some((beleg) => beleg.quelle === id)), id).toBe(true);

    // Gleicher Schwierigkeitsgrad wie R35–R38: keine Wortüberschneidung mit dem eigenen Beleg; Negative ohne jede Überschneidung.
    for (const frage of positiv) expect(ueberschneidung(frage, belegeVon(frage)), frage.id).toEqual([]);
    for (const frage of negativ) expect(ueberschneidung(frage, QUELLEN), `${frage.id} ${frage.frage}`).toEqual([]);

    // Keine Kalibrierfrage ist eine Umschreibung einer Abnahmefrage (R35–R38, T12-Satz): keine gemeinsamen Inhaltswörter.
    const abnahmeFragen = [...SEMANTISCHE_FRAGEN.filter((entry) => entry.satz === "abnahme-t9"), ...OHNE_BELEG_FRAGEN];
    for (const frage of KALIBRIER_FRAGEN) {
      const gemeinsam = inhaltsWoerter(frage.frage).filter((wort) => abnahmeFragen.some((andere) => inhaltsWoerter(andere.frage).some((anderes) => ueberschneiden(wort, anderes))));
      expect(gemeinsam, `${frage.id} ${frage.frage}`).toEqual([]);
    }
    // Kalibrierfragen gehören zu keinem Fall S14–S18; so zählt keine von ihnen in eine Abnahme (T9, T12).
    for (const frage of KALIBRIER_FRAGEN) expect(frage.faelle, frage.id).toEqual([]);
    expect(new Set(positiv.map((entry) => entry.stil))).toEqual(new Set(["synonym", "de-en", "en-de", "paraphrase"]));
  });

  test("Fälle S14–S18 sind mit Fragen belegt und bis zur semantischen Suche als nicht messbar ausgewiesen", () => {
    expect(SEMANTISCHE_FAELLE.map((fall) => fall.id)).toEqual(["S14", "S15", "S16", "S17", "S18"]);
    for (const fall of SEMANTISCHE_FAELLE) {
      expect(fall.messbarkeit).toBe("nicht messbar");
      expect(fall.grund).toContain("semantisch, noch nicht messbar");
      expect(semantischeFragenZuFall(fall.id).length, fall.id).toBeGreaterThan(0);
    }
    expect(semantischeFragenZuFall("S18").length).toBe(20);
    expect(semantischeFragenZuFall("S12").map((entry) => entry.id)).toEqual(["R44"]);
    // S1–S13 und die Fragen R1–R34 (T1–T8) bleiben unverändert.
    expect(FAELLE.length).toBe(13);
    expect(FRAGEN.length).toBe(35);
  });

  test("Messlauf-Ausgabe: jede Zeile der semantischen Stufe ist „noch nicht messbar“, mit Sätzen und Fällen S14–S18", () => {
    const text = semantischeTabelle();
    expect(text).toContain("semantisch, noch nicht messbar");
    for (const satz of ["Abnahme T9, T11 | R35 … R38 | 4", "Ohne Beleg T12 | R45 … R45-20 | 20", "Rechte und Zeit | R39 … R44 | 6", "Kalibrierung τ | KP-01 … KP-06, KN-01 … KN-40 | 46"]) expect(text).toContain(satz);
    for (const fall of ["S14", "S15", "S16", "S17", "S18"]) expect(text).toMatch(new RegExp(`^\\| ${fall} \\| .* \\| nicht messbar \\|`, "m"));
    // Keine Quelleninhalte in der Ausgabe, nur IDs.
    for (const inhalt of ["12 %", "Großabnehmer", "Zugtickets", "Home office allowance"]) expect(text).not.toContain(inhalt);
  });

  test("Messlauf-Ausgabe mit Adapter und τ: S14, S16, S18 gemessen, S15 und S17 ohne Indexer nicht messbar; kein „noch nicht messbar“", () => {
    const text = semantischeTabelle("pgvector bge-m3-int8:1024");
    expect(text).not.toContain("noch nicht messbar");
    expect(text).toContain("Status: gemessen über den Adapter (pgvector bge-m3-int8:1024)");
    for (const fall of ["S14", "S16", "S18"]) expect(text).toMatch(new RegExp(`^\\| ${fall} \\| .* \\| gemessen \\|`, "m"));
    for (const fall of ["S15", "S17"]) expect(text).toMatch(new RegExp(`^\\| ${fall} \\| .* \\| nicht messbar \\| .*#693`, "m"));
    for (const satz of ["Abnahme T9, T11 | R35 … R38 | 4", "Ohne Beleg T12 | R45 … R45-20 | 20"]) expect(text).toContain(satz);
  });
});
