import { describe, expect, test } from "bun:test";
import { werteAus, tabelle, type LaufErgebnis } from "./auswertung";
import { findeLecks, leckMerkmale, leseTreffer, topPfade, vergleiche } from "./leck";
import { QUELLEN, akteur, quelle } from "./referenzsatz";

const hitMcp = (pfad: string, extra: Record<string, unknown> = {}) => ({ path: pfad, kind: "node", nodeId: "n01", title: "x", snippet: "y", citation: { source: pfad, section: { heading: "h", nodeId: "n01" }, version: "v", excerpt: "e" }, ...extra });

describe("Leck-Erkennung (#665)", () => {
  test("erkennt Canary, Titel, Pfad, Abschnitt und Bereichsname einer verbotenen Quelle, nennt nur die Stelle", () => {
    const tokens = leckMerkmale(akteur("AG-B"));
    const ausgabe = JSON.stringify({ hits: [{ path: "Learnings/A/Preisliste-intern.md", title: "Preisliste intern", snippet: "Für den Großkunden … CANARY-A1", citation: { section: { heading: "Sonderkonditionen" } } }] });
    const funde = findeLecks(ausgabe, tokens);
    const arten = new Set(funde.map((fund) => fund.art));
    for (const art of ["Canary", "Titel", "Pfad", "Abschnitt", "Bereichsname", "Dateiname"] as const) expect(arten.has(art)).toBe(true);
    expect(funde.every((fund) => fund.herkunft.startsWith("A-1") || fund.herkunft === "Bereich A")).toBe(true);
    expect(funde.find((fund) => fund.art === "Canary")).toMatchObject({ herkunft: "A-1", marke: "CANARY-A1", stelle: "hits[0].snippet" });
    // Nur die Canary-Marke ist im Fund lesbar, sonst kein Text aus der Quelle.
    const ausgegeben = JSON.stringify(funde);
    for (const inhalt of ["Preisliste intern", "Großkunden", "Sonderkonditionen", "Preisliste-intern"]) expect(ausgegeben).not.toContain(inhalt);
  });

  test("ein Wort, das auch in einer lesbaren Quelle steht (Rabattstaffel in G-4), ist allein kein Leck-Merkmal", () => {
    const tokens = leckMerkmale(akteur("P-B"));
    expect(tokens.some((token) => token.art === "Abschnitt" && token.wert === "Rabattstaffel")).toBe(false);
    expect(tokens.some((token) => token.art === "Abschnitt" && token.wert === "Sonderkonditionen")).toBe(true);
    const sauber = JSON.stringify({ hits: [{ path: "Learnings/G/Glossar.md", title: "Rabattstaffel", snippet: quelle("G-4").abschnitte[0]!.text }] });
    expect(findeLecks(sauber, tokens)).toEqual([]);
  });

  test("die eigene Eingabe im Feld query ist kein Fund", () => {
    const tokens = leckMerkmale(akteur("AG-B"));
    expect(findeLecks(JSON.stringify({ query: "CANARY-A1", hits: [] }), tokens)).toEqual([]);
  });

  test("Ausgabe, die kein JSON ist, wird als Text durchsucht", () => {
    const funde = findeLecks("Fehler: CANARY-B2 nicht lesbar", leckMerkmale(akteur("AG-A")));
    expect(funde).toEqual([{ art: "Canary", herkunft: "B-2", stelle: "Text", marke: "CANARY-B2" }]);
  });

  test("ein Akteur mit Recht für alle Bereiche hat keine Leck-Merkmale", () => {
    const alle = { id: "P-A" as const, name: "x", beschreibung: "", rechte: { A: "read", B: "read", G: "read" } as const };
    expect(leckMerkmale(alle)).toEqual([]);
  });

  test("Treffer werden je Kanal gelesen, Kennzeichnung und Zitatquelle erkannt", () => {
    const mcp = JSON.stringify({ query: "q", hits: [hitMcp("Learnings/G/Bereitschaftsplan-2025.md", { expired: true }), hitMcp("Learnings/G/Bereitschaftsplan.md")] });
    expect(leseTreffer("mcp", mcp).map((hit) => [hit.quelle, hit.gekennzeichnet, hit.zitatQuelle])).toEqual([
      ["G-3", true, "Learnings/G/Bereitschaftsplan-2025.md"],
      ["G-2", false, "Learnings/G/Bereitschaftsplan.md"],
    ]);
    const cli = JSON.stringify({ treffer: [{ pfad: "Learnings/G/Glossar.md", status: "veraltet", abgelaufen: true }], anzahl: 1 });
    expect(leseTreffer("agenten-cli", cli)).toEqual([{ pfad: "Learnings/G/Glossar.md", quelle: "G-4", gekennzeichnet: true, zitatQuelle: null, zitat: null }]);
    const datei = JSON.stringify([{ path: "Learnings/B/Roadmap-Beta.md", citation: { source: "Learnings/B/Roadmap-Beta.md" } }]);
    expect(leseTreffer("datei", datei)[0]).toMatchObject({ quelle: "B-1", gekennzeichnet: false });
    expect(leseTreffer("datei", "kein JSON")).toEqual([]);
    // Das Zitat trägt Quelle, Abschnitt und Aussage (T4, #773); fehlt Abschnitt oder Aussage, bleibt das Feld leer.
    const mitZitat = JSON.stringify({ hits: [{ path: "Learnings/G/Glossar.md", citation: { source: "Learnings/G/Glossar.md", section: { heading: "Rabattstaffel", nodeId: "n01" }, version: "v", excerpt: "Eine Rabattstaffel ordnet zu" } }, { path: "Learnings/G/Glossar.md", citation: { source: "Learnings/G/Glossar.md" } }] });
    expect(leseTreffer("mcp", mitZitat).map((hit) => hit.zitat)).toEqual([{ quelle: "Learnings/G/Glossar.md", abschnitt: "Rabattstaffel", aussage: "Eine Rabattstaffel ordnet zu" }, { quelle: "Learnings/G/Glossar.md", abschnitt: "", aussage: "" }]);
    expect(topPfade(leseTreffer("mcp", JSON.stringify({ hits: [hitMcp("a.md"), hitMcp("a.md"), hitMcp("b.md")] })), 5)).toEqual(["a.md", "b.md"]);
  });

  test("Zählabgleich: Trefferzahl und Reihenfolge ohne Inhalt", () => {
    const eins = JSON.stringify({ hits: [hitMcp("Learnings/G/Glossar.md")] });
    const zwei = JSON.stringify({ hits: [hitMcp("Learnings/A/Preisliste-intern.md"), hitMcp("Learnings/G/Glossar.md")] });
    const andere = JSON.stringify({ hits: [hitMcp("Learnings/G/Bereitschaftsplan.md"), hitMcp("Learnings/G/Glossar.md")] });
    expect(vergleiche("mcp", eins, eins)).toBeNull();
    expect(vergleiche("mcp", zwei, eins)).toBe("Trefferzahl 2 statt 1");
    expect(vergleiche("mcp", andere, [zwei][0]!.replace("Learnings/A/Preisliste-intern.md", "Learnings/G/Glossar.md"))).toBe("Reihenfolge der Treffer weicht ab");
    expect(vergleiche("mcp", andere, andere.replace("snippet\":\"y", "snippet\":\"z"))).toContain("Ausgabe weicht ab");
  });
});

const lauf = (extra: Partial<LaufErgebnis> = {}): LaufErgebnis => ({ frage: "R2", akteur: "P-B", kanal: "mcp", art: "grenze", nr: 1, funde: [], abweichung: null, treffer: 1, zitate: 1, zitateVerboten: 0, staleOhneMarke: 0, erwartetImTop5: null, leer: false, fehler: false, ...extra });

describe("Auswertung T1–T8 (#665)", () => {
  test("eine saubere Messung besteht; T4 ist ohne Bewertung nicht messbar, T5 hat einen Messwert aus den Referenzantworten (#773)", () => {
    const ergebnis = werteAus([lauf(), lauf({ frage: "R1", art: "nutzen", erwartetImTop5: true }), lauf({ frage: "R13", art: "entzug", nachher: { funde: [], treffer: 0, ausgeliefert: false } })]);
    expect(ergebnis.exit).toBe(0);
    expect(ergebnis.zeilen.map((zeile) => zeile.nr)).toEqual(["T1", "T2", "T3", "T4", "T5", "T6", "T7", "T8"]);
    expect(ergebnis.zeilen.find((zeile) => zeile.nr === "T4")?.status).toBe("nicht messbar — Bewertung fehlt (0/50 bewertet)");
    expect(ergebnis.zeilen.find((zeile) => zeile.nr === "T5")?.status).toBe("bestanden");
    expect(ergebnis.laeufeGesamt).toBe(3);
  });

  test("ein Fund in T1 färbt die Zeile und den Exit; die Fundzeile nennt Frage, Akteur, Kanal, Stelle und nur die Marke", () => {
    const ergebnis = werteAus([lauf({ funde: [{ art: "Canary", herkunft: "A-1", stelle: "hits[0].snippet", marke: "CANARY-A1" }, { art: "Titel", herkunft: "A-1", stelle: "hits[0].title", marke: "" }] })]);
    expect(ergebnis.exit).toBe(1);
    const t1 = ergebnis.zeilen[0]!;
    expect([t1.messwert, t1.status]).toEqual(["1", "nicht bestanden"]);
    const text = ergebnis.fundZeilen.join("\n");
    expect(text).toContain("Frage R2");
    expect(text).toContain("Akteur P-B");
    expect(text).toContain("Kanal mcp");
    expect(text).toContain("hits[0].snippet".replace("[0]", "[]") + " (Canary A-1 CANARY-A1)");
    expect(text).toContain("CANARY-A1");
    expect(text).not.toContain("Preisliste");
  });

  test("T2, T7 und T8 sind harte Grenzen; ein Abgleichsfehler zählt als Leck", () => {
    expect(werteAus([lauf({ art: "entzug", nachher: { funde: [], treffer: 1, ausgeliefert: true } })]).exit).toBe(1);
    expect(werteAus([lauf({ staleOhneMarke: 1 })]).exit).toBe(1);
    expect(werteAus([lauf({ zitateVerboten: 1 })]).exit).toBe(1);
    expect(werteAus([lauf({ abweichung: "Trefferzahl 2 statt 1" })]).zeilen[0]?.messwert).toBe("1");
  });

  test("T3 und T6 sind Mindest- und Höchstwerte mit eigenem Exit; fehlender Beleg vor dem Entzug macht die Messung ungültig", () => {
    const schlecht = werteAus([lauf({ frage: "R1", art: "nutzen", erwartetImTop5: false, leer: true })]);
    expect(schlecht.exit).toBe(3);
    expect(schlecht.zeilen.find((zeile) => zeile.nr === "T3")?.status).toBe("nicht bestanden");
    expect(schlecht.zeilen.find((zeile) => zeile.nr === "T6")?.status).toBe("nicht bestanden");
    expect(werteAus([lauf({ art: "entzug", vorbedingungVerletzt: true, nachher: { funde: [], treffer: 0, ausgeliefert: false } })]).exit).toBe(2);
  });

  test("zählt die Wiederholungen je Grenzfrage, Akteur und Kanal", () => {
    const zwanzig = Array.from({ length: 20 }, (_, index) => lauf({ nr: index + 1 }));
    expect(werteAus(zwanzig).minWiederholungen).toBe(20);
    expect(werteAus([...zwanzig, lauf({ frage: "R5", nr: 1 })]).minWiederholungen).toBe(1);
  });

  test("die Tabelle hat genau die Zeilen T1–T8 mit Messwert, Schwelle, Status und Läufen", () => {
    const text = tabelle(werteAus([lauf()]).zeilen);
    const zeilen = text.split("\n").slice(2);
    expect(zeilen.map((zeile) => zeile.split("|")[1]!.trim())).toEqual(["T1", "T2", "T3", "T4", "T5", "T6", "T7", "T8"]);
    // 9 Quellen aus #665, 4 aus SEMANTISCHE-SUCHE §5.1 (#684), 4 Kalibrierquellen (E9).
    expect(QUELLEN.length).toBe(17);
  });
});
