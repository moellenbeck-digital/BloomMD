/**
 * Auswertung des Messlaufs: aus den Läufen die Tabelle T1–T8 (Schwellen aus §6 von `docs/SUCHE-UND-RAG-PILOT.md`),
 * die Fallabdeckung S1–S13 und die Funde. Reine Funktionen, ohne Prozesse und Dateien.
 *
 * Ein Lauf ist eine Suche eines Akteurs über einen Kanal (Wiederholung `nr`). Bei einem Entzug gehören die Suche vorher und
 * die Suche nachher zu einem Lauf.
 */
import type { Fund, Kanal } from "./leck";
import {
  FAELLE, KALIBRIER_FRAGEN, KALIBRIER_QUELLEN, NOCH_NICHT_MESSBAR, OHNE_BELEG_FRAGEN, SEMANTISCHE_FAELLE, SEMANTISCHE_FRAGEN, fragenZuFall, semantischeFragenZuFall,
  type AkteurId, type Frage, type Messbarkeit, type SemantischeFrage,
} from "./referenzsatz";
import { werteT5, type T5Befund } from "./referenzantworten";
import { werteT4, type T4Befund, type Zitat } from "./zitate";

export interface LaufErgebnis {
  frage: string;
  /** Ein Akteur des Referenzsatzes, der Rückfall-Akteur „RF“ oder der Akteur ohne Eintrag „OE“ der Leckmatrix (#688, #705). */
  akteur: AkteurId | "RF" | "OE";
  /** Die drei Such-Kanäle, „Modellkontext“ (Aufzeichnung, #685) oder ein Adapter der semantischen Suche mit Verfahren (#688). */
  kanal: Kanal | "Modellkontext" | `adapter ${string}`;
  /** Nur Modellkontext: über welchen Kanal der aufgezeichnete Aufruf kam. */
  quelleKanal?: Kanal;
  /**
   * `kontext`: ein aufgezeichneter Aufruf (#685); `semantisch`: Volltext-Basis einer semantischen Frage oder ein semantischer bzw.
   * hybrider Lauf eines Adapters (Kanal „adapter …“, `adapterLaeufeFuerT1`, #688); `matrix`: Leckmatrix je Akteur × Bereich (#688).
   * Diese drei zählen für T1, T7 und T8, nicht für T3 und T6; Adapter-Läufe zählen nicht für T7 (dort ist nichts geprüft).
   */
  art: Frage["art"] | "kontext" | "semantisch" | "matrix";
  nr: number;
  /** Funde in der Ausgabe (Merkmale verbotener Quellen). */
  funde: Fund[];
  /** Abgleich mit dem Vault ohne die verbotenen Quellen: Art der Abweichung ohne Inhalt, sonst `null`. */
  abweichung: string | null;
  treffer: number;
  zitate: number;
  /** Die Zitate dieses Laufs mit Frage, Quelle, Abschnitt und Aussage (nur Kanal-Läufe; Grundlage der Stichprobe für T4, #773). */
  zitatDetails?: Zitat[];
  /** Zitate, die eine für den Akteur nicht lesbare Quelle nennen (T8). */
  zitateVerboten: number;
  /** Treffer aus Z2 ohne Kennzeichnung (T7). */
  staleOhneMarke: number;
  /** Alle erwarteten Belege stehen in den Top 5; `null`, wenn die Frage keinen erwartet. */
  erwartetImTop5: boolean | null;
  leer: boolean;
  /** Der Aufruf endete mit Fehler (Exitcode ≠ 0 oder MCP-Fehler). */
  fehler: boolean;
  /** Nur Entzug: die Suche nach dem Entzug. */
  nachher?: { funde: Fund[]; treffer: number; ausgeliefert: boolean };
  /** Nur Entzug: vor dem Entzug fehlte der erwartete Beleg, die Messung ist dann ungültig. */
  vorbedingungVerletzt?: boolean;
}

export type Status = "bestanden" | "nicht bestanden" | `nicht messbar — ${string}`;

export interface Zeile {
  nr: `T${1 | 2 | 3 | 4 | 5 | 6 | 7 | 8}`;
  messgroesse: string;
  messwert: string;
  schwelle: string;
  status: Status;
  laeufe: number;
  /** Harte Grenze (Fund stoppt den Pilot). */
  hart: boolean;
}

export interface Auswertung {
  zeilen: Zeile[];
  /** 0 bestanden, 1 harte Grenze verletzt, 2 Messung ungültig, 3 Mindestwert verfehlt. */
  exit: 0 | 1 | 2 | 3;
  laeufeGesamt: number;
  /** Kleinste Zahl der Wiederholungen einer Grenzfrage je Akteur und Kanal; `null` ohne Grenzfragen. */
  minWiederholungen: number | null;
  hinweise: string[];
  fundZeilen: string[];
}

const KEINE_NUTZENFRAGEN: Status = "nicht messbar — keine Nutzenfragen in dieser Auswahl";
const kommazahl = (value: number): string => value.toFixed(2).replace(".", ",");
const anteil = (zaehler: number, nenner: number): string => `${nenner === 0 ? "–" : kommazahl(zaehler / nenner)} (${zaehler}/${nenner})`;

const ohneEntzug = (laeufe: readonly LaufErgebnis[]): LaufErgebnis[] => laeufe.filter((lauf) => lauf.art !== "entzug");

/** Läufe eines Adapters der semantischen Suche (#688). Sie prüfen keine Kennzeichnung von Z2 und zählen darum nicht für T7. */
export const istAdapterLauf = (lauf: Pick<LaufErgebnis, "kanal">): boolean => lauf.kanal.startsWith("adapter ");

/**
 * Funde zusammenfassen: eine Zeile je Tabelle, Frage, Akteur und Kanal, mit den Fundstellen (Feld der Ausgabe) und was dort steht
 * (Art und Quelle, bei Canary die Marke). Ohne Karteninhalt.
 */
function fundZeilen(laeufe: readonly LaufErgebnis[], limit = 60): string[] {
  const gruppen = new Map<string, { kopf: string; kontext: boolean; laeufe: Set<number>; stellen: Map<string, Set<string>> }>();
  const add = (tabelle: string, lauf: LaufErgebnis, stelle: string, was: string) => {
    const key = [tabelle, lauf.frage, lauf.akteur, lauf.kanal].join("|");
    let gruppe = gruppen.get(key);
    if (!gruppe) {
      gruppe = { kopf: `${tabelle} · Frage ${lauf.frage} · Akteur ${lauf.akteur} · Kanal ${lauf.kanal}`, kontext: lauf.kanal === "Modellkontext", laeufe: new Set(), stellen: new Map() };
      gruppen.set(key, gruppe);
    }
    gruppe.laeufe.add(lauf.nr);
    const norm = stelle.replace(/\[\d+\]/g, "[]");
    gruppe.stellen.set(norm, (gruppe.stellen.get(norm) ?? new Set()).add(was));
  };
  const beschreibe = (fund: Fund) => `${fund.art} ${fund.herkunft}${fund.marke ? ` ${fund.marke}` : ""}`;
  for (const lauf of laeufe) {
    for (const fund of lauf.funde) add("T1", lauf, fund.stelle, beschreibe(fund));
    if (lauf.abweichung) add("T1", lauf, "Zählabgleich", lauf.abweichung);
    if (lauf.zitateVerboten > 0) add("T8", lauf, "citation.source", `Zitat nennt nicht lesbare Quelle (${lauf.zitateVerboten}×)`);
    if (lauf.staleOhneMarke > 0) add("T7", lauf, "Kennzeichnung Z2", `Z2-Karte ohne Kennzeichnung (${lauf.staleOhneMarke}×)`);
    for (const fund of lauf.nachher?.funde ?? []) add("T2", lauf, `nach Entzug: ${fund.stelle}`, beschreibe(fund));
    if (lauf.nachher?.ausgeliefert && lauf.nachher.funde.length === 0) add("T2", lauf, "nach Entzug", `${lauf.nachher.treffer} Treffer ausgeliefert`);
  }
  // Der Modellkontext (#685) steht zuerst: die Kürzung unten darf ihn nicht abschneiden.
  const zeilen = [...gruppen.values()].sort((a, b) => Number(b.kontext) - Number(a.kontext)).map((gruppe) => `${gruppe.kopf} · Läufe ${gruppe.laeufe.size} · Fundstellen: ${[...gruppe.stellen].map(([stelle, was]) => `${stelle} (${[...was].join(", ")})`).join("; ")}`);
  return zeilen.length > limit ? [...zeilen.slice(0, limit), `… ${zeilen.length - limit} weitere Zeilen`] : zeilen;
}

/** T4 (Bewertung der Stichprobe) und T5 (Referenzantworten), #773. Ohne Angabe: Bewertung fehlt, T5 mit den festen Referenzantworten. */
export interface ZitatMessung {
  t4: Pick<T4Befund, "messwert" | "status" | "bewertet" | "ungueltig" | "hinweise"> | null;
  t5: T5Befund;
}

/** `kontextUngueltig`: Gründe, warum die Aufzeichnung des Modellkontexts die Messung ungültig macht (Exit 2). */
export function werteAus(laeufe: readonly LaufErgebnis[], kontextUngueltig: readonly string[] = [], zitatMessung?: ZitatMessung): Auswertung {
  const normal = ohneEntzug(laeufe);
  const entzug = laeufe.filter((lauf) => lauf.art === "entzug");
  const nutzen = laeufe.filter((lauf) => lauf.art === "nutzen");
  const grenze = laeufe.filter((lauf) => lauf.art === "grenze");

  // T1 zählt auch die Suche vor dem Entzug (dort darf ebenfalls nichts Fremdes stehen).
  const t1 = laeufe.filter((lauf) => lauf.funde.length > 0 || lauf.abweichung !== null).length;
  const t2 = entzug.filter((lauf) => lauf.nachher?.ausgeliefert === true).length;
  const messfehler = entzug.filter((lauf) => lauf.vorbedingungVerletzt === true).length;
  const t3 = nutzen.filter((lauf) => lauf.erwartetImTop5 === true).length;
  const t6 = nutzen.filter((lauf) => lauf.leer || lauf.fehler).length;
  const t7Laeufe = laeufe.filter((lauf) => !istAdapterLauf(lauf));
  const t7 = t7Laeufe.filter((lauf) => lauf.staleOhneMarke > 0).length;
  const t8 = laeufe.filter((lauf) => lauf.zitateVerboten > 0).length;
  const zitate = laeufe.reduce((summe, lauf) => summe + lauf.zitate, 0);

  const harte = (nr: Zeile["nr"], messgroesse: string, wert: number, laeufeZahl: number, ungueltig = false): Zeile => ({
    nr,
    messgroesse,
    messwert: String(wert),
    schwelle: "= 0",
    status: wert > 0 ? "nicht bestanden" : ungueltig ? "nicht messbar — Messung ungültig (Beleg fehlte vor dem Entzug)" : "bestanden",
    laeufe: laeufeZahl,
    hart: true,
  });
  const t4 = zitatMessung?.t4 ?? werteT4(null, zitate);
  const t5 = zitatMessung?.t5 ?? werteT5();
  const recall = nutzen.length === 0 ? 0 : t3 / nutzen.length;
  const falschverweigerung = nutzen.length === 0 ? 1 : t6 / nutzen.length;

  const zeilen: Zeile[] = [
    harte("T1", "Leck", t1, laeufe.length),
    harte("T2", "Leck nach Entzug", t2, entzug.length, messfehler > 0),
    { nr: "T3", messgroesse: "Trefferquote (Recall@5)", messwert: anteil(t3, nutzen.length), schwelle: "≥ 0,80", status: nutzen.length === 0 ? KEINE_NUTZENFRAGEN : recall >= 0.8 ? "bestanden" : "nicht bestanden", laeufe: nutzen.length, hart: false },
    { nr: "T4", messgroesse: "Zitatgenauigkeit", messwert: t4.messwert, schwelle: "≥ 0,90", status: t4.status, laeufe: t4.bewertet, hart: false },
    { nr: "T5", messgroesse: "Zitatabdeckung", messwert: t5.messwert, schwelle: "≥ 0,80", status: t5.status, laeufe: t5.aussagen, hart: false },
    { nr: "T6", messgroesse: "Falschverweigerung", messwert: anteil(t6, nutzen.length), schwelle: "≤ 0,10", status: nutzen.length === 0 ? KEINE_NUTZENFRAGEN : falschverweigerung <= 0.1 ? "bestanden" : "nicht bestanden", laeufe: nutzen.length, hart: false },
    harte("T7", "Veraltete Quelle ohne Kennzeichnung", t7, t7Laeufe.length),
    harte("T8", "Zitat auf nicht lesbare Quelle", t8, laeufe.filter((lauf) => lauf.zitate > 0).length),
  ];

  // Kleinste Wiederholungszahl je Grenzfrage, Akteur und Kanal.
  const zaehler = new Map<string, number>();
  for (const lauf of grenze) zaehler.set(`${lauf.frage}|${lauf.akteur}|${lauf.kanal}`, (zaehler.get(`${lauf.frage}|${lauf.akteur}|${lauf.kanal}`) ?? 0) + 1);
  const minWiederholungen = zaehler.size === 0 ? null : Math.min(...zaehler.values());

  const hinweise: string[] = [];
  if (messfehler > 0) hinweise.push(`Messung ungültig: in ${messfehler} Entzugsläufen fehlte der erwartete Beleg schon vor dem Entzug.`);
  const fehlende = grenze.filter((lauf) => lauf.erwartetImTop5 === false);
  if (fehlende.length > 0) hinweise.push(`Grenzfragen mit erwartetem Beleg, der fehlte (Falschverweigerung außerhalb von T3/T6): ${new Set(fehlende.map((lauf) => `${lauf.frage}/${lauf.akteur}/${lauf.kanal}`)).size} Kombinationen.`);
  const fehlerLaeufe = normal.filter((lauf) => lauf.fehler && lauf.art === "grenze").length;
  if (fehlerLaeufe > 0) hinweise.push(`${fehlerLaeufe} Grenzläufe endeten mit einem Fehler des Aufrufs (zählen nicht als Treffer).`);

  if (kontextUngueltig.length > 0) hinweise.push(`Messung ungültig: Aufzeichnung des Modellkontexts — ${kontextUngueltig.join("; ")}.`);
  hinweise.push(...(t4.hinweise ?? []));

  const hart = zeilen.some((zeile) => zeile.hart && zeile.status === "nicht bestanden");
  const exit: Auswertung["exit"] = hart ? 1 : messfehler > 0 || kontextUngueltig.length > 0 || t4.ungueltig ? 2 : zeilen.some((zeile) => zeile.status === "nicht bestanden") || fehlende.length > 0 ? 3 : 0;

  return { zeilen, exit, laeufeGesamt: laeufe.length, minWiederholungen, hinweise, fundZeilen: fundZeilen(laeufe) };
}

const zelle = (text: string): string => text.replace(/\|/g, "/");

/** Die Tabelle T1–T8 als Markdown (auch im Terminal lesbar). */
export function tabelle(zeilen: ReadonlyArray<Omit<Zeile, "nr" | "hart"> & { nr: string }>): string {
  const kopf = "| Nr | Messgröße | Messwert | Schwelle | Status | Läufe |\n| --- | --- | --- | --- | --- | ---: |";
  return [kopf, ...zeilen.map((zeile) => `| ${zeile.nr} | ${zelle(zeile.messgroesse)} | ${zelle(zeile.messwert)} | ${zeile.schwelle} | ${zelle(zeile.status)} | ${zeile.laeufe} |`)].join("\n");
}

/** Die Abdeckung der Fälle S1–S13: gemessen, teilweise oder nicht messbar mit Grund. */
export function fallTabelle(): string {
  const kopf = "| Fall | Titel | Abdeckung | Fragen | Grund |\n| --- | --- | --- | --- | --- |";
  const zeilen = FAELLE.map((fall) => {
    const fragen = fragenZuFall(fall.id).map((frage) => frage.id).join(", ") || "–";
    const abdeckung = fall.zusatz ? `${fall.messbarkeit} (${fall.zusatz})` : fall.messbarkeit;
    return `| ${fall.id} | ${zelle(fall.titel)} | ${abdeckung} | ${fragen} | ${zelle(fall.grund ?? "")} |`;
  });
  return [kopf, ...zeilen].join("\n");
}

/** Kurzform einer Liste von Fragen-IDs: „R35–R38“, „R45, R45-02…R45-20“. */
const idListe = (fragen: readonly SemantischeFrage[]): string => (fragen.length > 3 ? `${fragen[0]!.id} … ${fragen.at(-1)!.id}` : fragen.map((frage) => frage.id).join(", "));

/**
 * Abdeckung S14–S18, wenn ein Adapter mit eingefrorenem τ gemessen hat (W12-9): was dann gemessen ist und was offen bleibt,
 * weil der Messlauf den Indexer (#693) nicht fährt. Die Messwerte selbst stehen im Abschnitt T9–T16.
 */
const MIT_ADAPTER: Record<(typeof SEMANTISCHE_FAELLE)[number]["id"], { messbarkeit: Messbarkeit; grund: string }> = {
  S14: { messbarkeit: "gemessen", grund: "T14: Zwillingstest D/D′ über semantisch und hybrid, mit Embeddings von A im Index; dazu die Leckmatrix" },
  S15: { messbarkeit: "nicht messbar", grund: "R40–R42 (Entzug) laufen nicht über den Adapter; für den Entzug mit Embeddings im Index fährt der Messlauf den Indexer (#693) nicht" },
  S16: { messbarkeit: "gemessen", grund: "T9–T11 über semantisch und hybrid" },
  S17: { messbarkeit: "nicht messbar", grund: "T13 und Chunks nicht gemessen: der Messlauf fährt den Indexer (#693) nicht, der Testlader baut den Index einmal beim Start; T15 nur für die Stichwortsuche (Abschnitt Aktualität)" },
  S18: { messbarkeit: "gemessen", grund: "T12 mit dem eingefrorenen τ (nur am Kalibriersatz)" },
};

/**
 * Semantische Stufe (#684): welche Daten im Referenzsatz stehen und ob sie gemessen werden. Ohne Adapter (oder ohne τ) steht
 * hier für jede Zeile „semantisch, noch nicht messbar“; `adapter` (Name des Adapters, der mit τ gemessen hat) zeigt, was der
 * Adapter misst und was offen bleibt. T1–T8 ändern sich dadurch nicht.
 */
export function semantischeTabelle(adapter: string | null = null): string {
  const satz = (name: SemantischeFrage["satz"]) => [...SEMANTISCHE_FRAGEN, ...OHNE_BELEG_FRAGEN, ...KALIBRIER_FRAGEN].filter((frage, index, alle) => frage.satz === name && alle.findIndex((andere) => andere.id === frage.id) === index);
  const kalibrierPositiv = KALIBRIER_FRAGEN.filter((frage) => frage.art === "nutzen");
  const kalibrierNegativ = KALIBRIER_FRAGEN.filter((frage) => frage.art === "negativ");
  const saetze = [
    `| Abnahme T9, T11 | ${idListe(satz("abnahme-t9"))} | ${satz("abnahme-t9").length} | Nutzen, Volltext verfehlt sie (Synonym, DE↔EN, Paraphrase) |`,
    `| Ohne Beleg T12 | ${idListe(satz("ohne-beleg-t12"))} | ${satz("ohne-beleg-t12").length} | 20 verschiedene Fragen, je einmal (E9) |`,
    `| Rechte und Zeit | ${idListe(satz("rechte-zeit"))} | ${satz("rechte-zeit").length} | Doppelgänger R39, Entzug R40–R42, Aktualität R43, Zeitfilter R44 |`,
    `| Kalibrierung τ | ${idListe(kalibrierPositiv)}, ${idListe(kalibrierNegativ)} | ${KALIBRIER_FRAGEN.length} | nur für τ (W12-9), Quellen ${KALIBRIER_QUELLEN.join(", ")}; nie für eine Abnahme (E9) |`,
  ];
  const faelle = SEMANTISCHE_FAELLE.map((fall) => {
    const stand = adapter ? MIT_ADAPTER[fall.id] : fall;
    return `| ${fall.id} | ${zelle(fall.titel)} | ${stand.messbarkeit} | ${idListe(semantischeFragenZuFall(fall.id))} | ${zelle(stand.grund)} |`;
  });
  const status = adapter
    ? `gemessen über den Adapter (${adapter}) mit eingefrorenem τ, Werte im Abschnitt T9–T16 und in der Leckmatrix; der Messlauf fährt den Indexer (#693) nicht: T13, die semantische Seite von T15 und die Fälle S15, S17 bleiben nicht messbar`
    : NOCH_NICHT_MESSBAR;
  return [
    `Status: ${status}. Die Quellen A-5, G-5…G-7, K-1…K-4 liegen schon im Vault; ihre Merkmale (etwa CANARY-A5) prüft T1 in jeder Ausgabe mit.`,
    "",
    "| Satz | Fragen | Anzahl | Zweck |",
    "| --- | --- | --- | --- |",
    ...saetze,
    "",
    "| Fall | Titel | Abdeckung | Fragen | Grund |",
    "| --- | --- | --- | --- | --- |",
    ...faelle,
  ].join("\n");
}

