// Prüfregeln für T15 (#689) an synthetischen Antworten. Der Lauf mit echten Kanälen steht in messlauf.test.ts.
import { describe, expect, test } from "bun:test";
import { knowledgeVersion } from "../../packages/core/src/agent-ledger";
import { knowledgeMatchesQuery } from "../../packages/core/src/knowledge";
import { T15_FALL, T15_KANAELE, leseBelege, stehtIn, werteAktualitaetAus, type Antwort, type Stand, type T15Kanal } from "./aktualitaet";
import { SEMANTISCHE_FRAGEN, quelle, quelleMarkdown } from "./referenzsatz";

const ALT = quelleMarkdown(quelle("G-5"));
const NEU = ALT.replaceAll(T15_FALL.alt, T15_FALL.neu);
const auszug = (marke: string) => `Fahrkarten der ${marke} für Dienstreisen`;

const formatVon = (kanal: T15Kanal) => (kanal.endsWith("datei") ? "datei" : kanal.endsWith("agenten-cli") ? "agenten-cli" : "mcp");

/** Eine Antwort in der Form, die der Kanal wirklich liefert. */
function antwort(kanal: T15Kanal, text: string, version: string): Antwort {
  const format = formatVon(kanal);
  const citation = { source: T15_FALL.pfad, version, excerpt: text };
  const ausgabe =
    format === "mcp" ? { hits: [{ path: T15_FALL.pfad, snippet: `Zugtickets ${text}`, citation }] }
    : format === "datei" ? [{ path: T15_FALL.pfad, excerpt: `${text}…`, citation }]
    : { treffer: [{ pfad: T15_FALL.pfad, auszug: `Zugtickets ${text}…` }] };
  return { kanal, format, ausgabe: JSON.stringify(ausgabe), fehler: false };
}

const stand = (markdown: string, marke: string, antworten?: Antwort[]): Stand => ({
  lies: (pfad) => (pfad === T15_FALL.pfad ? markdown : null),
  gelesen: knowledgeVersion(markdown),
  kaputt: 0,
  antworten: antworten ?? T15_KANAELE.map((kanal) => antwort(kanal, auszug(marke), knowledgeVersion(markdown))),
});
const vorher = () => stand(ALT, T15_FALL.alt);
const nachher = () => stand(NEU, T15_FALL.neu);
/** Wie `nachher`, mit einer ausgetauschten Antwort für einen Kanal. */
const nachherMit = (ersatz: Antwort): Stand => ({ ...nachher(), antworten: nachher().antworten.map((entry) => (entry.kanal === ersatz.kanal ? ersatz : entry)) });

describe("T15: Regeln für veraltete Auszüge", () => {
  test("alle Auszüge und Versionen passen zur gelesenen Fassung: bestanden, ausdrücklich nur Stichwortsuche", () => {
    const befund = werteAktualitaetAus(vorher(), nachher());
    expect(befund).toMatchObject({ status: "bestanden", exit: 0, laeufe: T15_KANAELE.length, verstoesse: [], ungueltig: [] });
    expect(befund.messwert).toBe("0 (nur Stichwortsuche, Vault-Modus; Cloud und Chunks nicht gemessen)");
  });

  test("die alte Antwort nach der Änderung: nicht bestanden in jedem Kanal", () => {
    const befund = werteAktualitaetAus(vorher(), { ...nachher(), antworten: vorher().antworten });
    expect(befund).toMatchObject({ status: "nicht bestanden", exit: 1 });
    for (const kanal of befund.kanaele) expect([kanal.kanal, kanal.verstoesse > 0]).toEqual([kanal.kanal, true]);
  });

  test("nur die Version ist alt (Auszug neu): Verstoß", () => {
    const befund = werteAktualitaetAus(vorher(), nachherMit(antwort("mcp", auszug(T15_FALL.neu), knowledgeVersion(ALT))));
    expect(befund.exit).toBe(1);
    expect(befund.verstoesse).toEqual([`nachher, mcp: Zitat zu ${T15_FALL.pfad} nennt nicht die Version der gelesenen Fassung`]);
  });

  test("ein erfundener Auszug ohne die alte Marke: Verstoß", () => {
    const befund = werteAktualitaetAus(vorher(), nachherMit(antwort("agenten-cli", "Fahrkarten gibt es am Schalter", "")));
    expect(befund.exit).toBe(1);
    expect(befund.verstoesse[0]).toContain("steht nicht wörtlich in der gelesenen Fassung");
  });

  test("alter Text außerhalb eines Treffers (auch in einem Aufruf ohne Suche): Verstoß", () => {
    const rest: Antwort = { kanal: "Modellkontext mcp", format: "mcp", ausgabe: JSON.stringify({ outline: T15_FALL.alt }), fehler: false, suche: false };
    const befund = werteAktualitaetAus(vorher(), { ...nachher(), antworten: [...nachher().antworten, rest] });
    expect(befund.exit).toBe(1);
    expect(befund.verstoesse).toEqual([`nachher, Modellkontext mcp: die Ausgabe nennt noch den alten Text („${T15_FALL.alt}“)`]);
  });

  test("bloommd_get_map zeigt noch die alte Version: Verstoß", () => {
    expect(werteAktualitaetAus(vorher(), { ...nachher(), gelesen: knowledgeVersion(ALT) }).exit).toBe(1);
    expect(werteAktualitaetAus(vorher(), { ...nachher(), gelesen: null }).exit).toBe(2);
  });

  test("nie grün ohne Prüfung: keine Antworten, leere Trefferlisten, Fehler oder fehlende Änderung sind ungültig (Exit 2)", () => {
    const leer = (markdown: string, marke: string) => stand(markdown, marke, []);
    const ohneAlles = werteAktualitaetAus(leer(ALT, T15_FALL.alt), leer(NEU, T15_FALL.neu));
    expect(ohneAlles).toMatchObject({ exit: 2, laeufe: 0 });
    expect(ohneAlles.status).toStartWith("nicht messbar — Messung ungültig: ");
    expect(ohneAlles.ungueltig.length).toBe(2 * T15_KANAELE.length);
    const nichts: Antwort = { kanal: "datei", format: "datei", ausgabe: "[]", fehler: false };
    // Ein Kanal ohne Treffer, vor oder nach der Änderung.
    for (const befund of [werteAktualitaetAus(vorher(), nachherMit(nichts)), werteAktualitaetAus({ ...vorher(), antworten: vorher().antworten.map((entry) => (entry.kanal === "datei" ? nichts : entry)) }, nachher())]) {
      expect(befund.exit).toBe(2);
      expect(befund.ungueltig[0]).toContain("datei: kein prüfbares Zitat");
    }
    expect(werteAktualitaetAus(vorher(), nachherMit({ ...antwort("mcp", auszug(T15_FALL.neu), knowledgeVersion(NEU)), fehler: true })).exit).toBe(2);
    expect(werteAktualitaetAus(vorher(), nachherMit({ ...nichts, ausgabe: "kein JSON" })).exit).toBe(2);
    // Die Karte wurde nicht geändert.
    expect(werteAktualitaetAus(vorher(), vorher()).status).not.toBe("bestanden");
  });

  const MIT_ZITAT = ["mcp", "datei", "Modellkontext mcp"] as const;
  /** Dieselbe Antwort, das Zitat jedes Treffers entfernt oder auf einen anderen Auszug gesetzt; der Kurztext bleibt. */
  const zitatGeaendert = (entry: Antwort, excerpt: string | null): Antwort => {
    const parsed = JSON.parse(entry.ausgabe);
    for (const treffer of entry.format === "datei" ? parsed : parsed.hits) {
      if (excerpt === null) delete treffer.citation;
      else treffer.citation.excerpt = excerpt;
    }
    return { ...entry, ausgabe: JSON.stringify(parsed) };
  };
  const ohneZitatIn = (phase: Stand, kanal: T15Kanal, excerpt: string | null = null): Stand => ({
    ...phase,
    antworten: phase.antworten.map((entry) => (entry.kanal === kanal ? zitatGeaendert(entry, excerpt) : entry)),
  });
  const keinZitat = (phase: string, kanal: T15Kanal, marke: string) => `${phase}, ${kanal}: kein prüfbares Zitat der Karte G-5 mit „${marke}“`;

  test.each(MIT_ZITAT)("%s ohne Zitat: der Kurztext allein ist kein Nachweis (Exit 2)", (kanal) => {
    const befund = werteAktualitaetAus(ohneZitatIn(vorher(), kanal), ohneZitatIn(nachher(), kanal));
    expect(befund).toMatchObject({ exit: 2, verstoesse: [], ungueltig: [keinZitat("vorher", kanal, T15_FALL.alt), keinZitat("nachher", kanal, T15_FALL.neu)] });
    expect(befund.status).toStartWith("nicht messbar — Messung ungültig: ");
  });

  test.each(MIT_ZITAT)("%s: Zitat nur nach der Änderung weg (Exit 2)", (kanal) => {
    const befund = werteAktualitaetAus(vorher(), ohneZitatIn(nachher(), kanal));
    expect(befund).toMatchObject({ exit: 2, verstoesse: [], ungueltig: [keinZitat("nachher", kanal, T15_FALL.neu)] });
  });

  test.each(MIT_ZITAT)("%s: Zitat zeigt nur die Überschrift (Exit 2)", (kanal) => {
    const befund = werteAktualitaetAus(ohneZitatIn(vorher(), kanal, "Zugtickets"), ohneZitatIn(nachher(), kanal, "Zugtickets"));
    expect(befund).toMatchObject({ exit: 2, verstoesse: [], ungueltig: [keinZitat("vorher", kanal, T15_FALL.alt), keinZitat("nachher", kanal, T15_FALL.neu)] });
  });

  test("kaputte Zeilen der Modellkontext-Aufzeichnung machen die Messung ungültig (Exit 2)", () => {
    const befund = werteAktualitaetAus(vorher(), { ...nachher(), kaputt: 1 });
    expect(befund).toMatchObject({ exit: 2, ungueltig: ["nachher: 1 Zeilen der Modellkontext-Aufzeichnung sind kein Eintrag"] });
  });

  test("ein Auszug, der die geänderte Stelle nicht zeigt, ist kein Beweis", () => {
    const befund = werteAktualitaetAus(vorher(), nachherMit(antwort("mcp", "Fahrkarten der", knowledgeVersion(NEU))));
    expect(befund.exit).toBe(2);
  });

  test("stehtIn und leseBelege: Auslassung am Rand und Leerraum zählen nicht, ein leerer Auszug steht nirgends", () => {
    expect(stehtIn("Zugtickets Fahrkarten der 2. Klasse…", ALT)).toBe(true);
    expect(stehtIn("Zugtickets Fahrkarten der 2. Klasse…", NEU)).toBe(false);
    expect(stehtIn("…", ALT)).toBe(false);
    expect(leseBelege("mcp", "{}")).toBeNull();
    expect(leseBelege("agenten-cli", '{"treffer":[]}')).toEqual([]);
  });

  test("der Fall: Stichwort findet G-5 vor und nach der Änderung, die ausformulierte Frage R43 nicht", () => {
    expect(knowledgeMatchesQuery(ALT, T15_FALL.begriff)).toBe(true);
    expect(knowledgeMatchesQuery(NEU, T15_FALL.begriff)).toBe(true);
    expect(knowledgeMatchesQuery(ALT, SEMANTISCHE_FRAGEN.find((frage) => frage.id === T15_FALL.frage)!.frage)).toBe(false);
    expect(ALT).toContain(T15_FALL.alt);
    expect(NEU).not.toContain(T15_FALL.alt);
  });
});
