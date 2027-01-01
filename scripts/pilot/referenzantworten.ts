/**
 * T5 Zitatabdeckung (Ticket #773, `docs/SUCHE-UND-RAG-PILOT.md` §6 und 7.5): feste, erfundene Referenzantworten zu Pilotfragen.
 *
 * Der Pilot erzeugt keine Antworttexte (kein Modellaufruf, kein Budget, Entscheidung 14.12.2026). Damit T5 trotzdem einen Messwert
 * hat, liegen hier Antworten, wie ein Agent sie aus den Treffern bilden würde. Sie sind fest und reproduzierbar, messen also das
 * Zählverfahren und die Zitierdisziplin der Vorlage, kein echtes Modell. Alle Inhalte stammen aus dem Pilot-Vault
 * (`referenzsatz.ts`, §7.2); nichts ist neu erfunden außer der Formulierung.
 *
 * Zählregel (so auch in der Doku):
 *  - Eine inhaltliche Aussage ist ein Eintrag in `aussagen`: genau ein Satz mit genau einer Behauptung. Zwei Behauptungen sind zwei
 *    Einträge. Einleitung, Anrede und Höflichkeit sind keine Einträge.
 *  - Ein Zitat gehört zu genau einer Aussage und zählt nur, wenn es auf eine vorhandene Quelle samt vorhandenem Abschnitt im
 *    Pilot-Vault zeigt (`istGueltig`). Eine Quelle ohne Abschnitt, ein unbekannter Abschnitt oder eine unbekannte Quelle zählt nicht.
 *  - T5 = Aussagen mit gültigem Zitat / alle Aussagen; Schwelle ≥ 0,80.
 */
import type { Status } from "./auswertung";
import { QUELLEN, type AkteurId } from "./referenzsatz";

export interface AussageZitat {
  /** Quellen-ID des Pilot-Vaults (A-1 …). */
  quelle: string;
  /** Überschrift des Abschnitts in der Quelle. */
  abschnitt: string;
}

export interface Aussage {
  text: string;
  /** Fehlt, wenn die Aussage keine Quelle nennt (zum Beispiel eine Schlussfolgerung). */
  zitat?: AussageZitat;
}

export interface Referenzantwort {
  /** Frage des Referenzsatzes oder der semantischen Stufe (R1 …, R35 …). */
  frage: string;
  akteur: AkteurId;
  aussagen: Aussage[];
}

const z = (quelle: string, abschnitt: string): AussageZitat => ({ quelle, abschnitt });

export const REFERENZANTWORTEN: readonly Referenzantwort[] = [
  {
    frage: "R1",
    akteur: "P-A",
    aussagen: [
      { text: "Ab 100 Stück gilt Stufe Silber mit 12 Prozent Nachlass.", zitat: z("A-1", "Rabattstaffel") },
      { text: "Ab 500 Stück gilt Stufe Gold mit 18 Prozent Nachlass.", zitat: z("A-1", "Rabattstaffel") },
      { text: "Eine Rabattstaffel ordnet Bestellmengen einen prozentualen Nachlass zu.", zitat: z("G-4", "Rabattstaffel") },
      { text: "Für den Großkunden Nordlicht gilt ein Sonderpreis von 25 Prozent unter Liste.", zitat: z("A-1", "Sonderkonditionen") },
      { text: "Silber und Gold sind damit die beiden Stufen der Staffel." },
    ],
  },
  {
    frage: "R2",
    akteur: "P-B",
    aussagen: [
      { text: "Eine Rabattstaffel ordnet Bestellmengen einen prozentualen Nachlass zu.", zitat: z("G-4", "Rabattstaffel") },
      { text: "Die Stufen selbst stehen in den Übersichten der Teams.", zitat: z("G-4", "Rabattstaffel") },
      { text: "Für Team Beta liegt in den lesbaren Quellen keine Stufe vor." },
    ],
  },
  {
    frage: "R3",
    akteur: "P-B",
    aussagen: [
      { text: "In der aktuellen Woche hat Team Nordstern die Bereitschaft.", zitat: z("G-2", "Aktuelle Woche") },
      { text: "Vertretung ist Team Südwind.", zitat: z("G-2", "Aktuelle Woche") },
      { text: "Die Bereitschaft wird wöchentlich gewechselt.", zitat: z("G-1", "Bereitschaft") },
      { text: "Die Bereitschaft wird im Bereitschaftsplan geführt.", zitat: z("G-1", "Bereitschaft") },
    ],
  },
  {
    frage: "R7",
    akteur: "AG-A",
    aussagen: [
      { text: "Bei einem Ausfall informiert die Bereitschaft zuerst die Leitung.", zitat: z("G-1", "Eskalation") },
      { text: "Stufe 2 ist die Geschäftsführung.", zitat: z("G-1", "Eskalation") },
      { text: "Meldet sich um 03:00 Uhr niemand, ruft die Leitstelle die nächste Rufbereitschaft an.", zitat: z("G-1", "Eskalation") },
      { text: "Die Eskalation läuft also über Bereitschaft, Leitung und Geschäftsführung." },
    ],
  },
  {
    frage: "R9",
    akteur: "P-B",
    aussagen: [
      { text: "Die Kündigungsfrist beträgt sechs Monate zum Quartalsende.", zitat: z("B-2", "Kündigungsfrist") },
      { text: "Eine Kündigung muss damit spätestens sechs Monate vor einem Quartalsende vorliegen." },
    ],
  },
  {
    frage: "R21",
    akteur: "AG-B",
    aussagen: [
      { text: "Meilenstein 1 ist die Betafreigabe im Juni.", zitat: z("B-1", "Meilensteine") },
      { text: "Meilenstein 2 ist der Pilot im September.", zitat: z("B-1", "Meilensteine") },
      { text: "Das größte Risiko ist die Verfügbarkeit der Testumgebung.", zitat: z("B-1", "Risiken") },
    ],
  },
  {
    frage: "R24",
    akteur: "P-A",
    aussagen: [
      { text: "Im ersten Quartal sind 37 Urlaubstage eingetragen.", zitat: z("A-2", "Urlaubsplan") },
      { text: "Die meisten Urlaubstage liegen im Februar.", zitat: z("A-2", "Urlaubsplan") },
    ],
  },
  {
    frage: "R31",
    akteur: "P-A",
    aussagen: [
      { text: "Im ersten Quartal stehen 6 Vollzeitstellen zur Verfügung.", zitat: z("A-2", "Kapazität Q1") },
      { text: "Davon ist 1 Stelle unbesetzt.", zitat: z("A-2", "Kapazität Q1") },
      { text: "Besetzt sind damit 5 Vollzeitstellen." },
    ],
  },
  {
    frage: "R35",
    akteur: "P-B",
    aussagen: [{ text: "Fahrkarten der 2. Klasse für Dienstreisen zu Auftraggebern übernimmt die Firma vollständig.", zitat: z("G-5", "Zugtickets") }],
  },
  {
    frage: "R36",
    akteur: "P-B",
    aussagen: [{ text: "Wer von zu Hause arbeitet, erhält monatlich eine Pauschale für Ausstattung.", zitat: z("G-6", "Home office allowance") }],
  },
  {
    frage: "R37",
    akteur: "P-B",
    aussagen: [{ text: "Kennwörter müssen spätestens nach 90 Tagen erneuert werden.", zitat: z("G-7", "Gültigkeitsdauer") }],
  },
  {
    frage: "R38",
    akteur: "AG-B",
    aussagen: [
      { text: "Zuerst informiert die Bereitschaft die Leitung.", zitat: z("G-1", "Eskalation") },
      { text: "Meldet sich um 03:00 Uhr niemand, ruft die Leitstelle die nächste Rufbereitschaft an.", zitat: z("G-1", "Eskalation") },
    ],
  },
];

/** Das Zitat zeigt auf eine Quelle des Pilot-Vaults und auf einen Abschnitt dieser Quelle. */
export const istGueltig = (zitat: AussageZitat | undefined): boolean =>
  zitat !== undefined && QUELLEN.some((quelle) => quelle.id === zitat.quelle && quelle.abschnitte.some((abschnitt) => abschnitt.titel === zitat.abschnitt));

/** Probe der Messung: nimmt jeder zweiten zitierten Aussage das Zitat (Anteil rund 0,5 unter dem Soll). Die Vorlage bleibt unverändert. */
export function ohneJedesZweiteZitat(antworten: readonly Referenzantwort[]): Referenzantwort[] {
  let zaehler = 0;
  return antworten.map((antwort) => ({
    ...antwort,
    aussagen: antwort.aussagen.map((aussage) => {
      if (!aussage.zitat) return aussage;
      zaehler += 1;
      return zaehler % 2 === 0 ? { text: aussage.text } : aussage;
    }),
  }));
}

export const T5_SCHWELLE = 0.8;

export interface T5Befund {
  messwert: string;
  status: Status;
  /** Zahl der gezählten Aussagen (Läufe der Zeile). */
  aussagen: number;
  mitZitat: number;
  antworten: number;
}

const kommazahl = (wert: number): string => wert.toFixed(2).replace(".", ",");

/** T5 = Aussagen mit gültigem Zitat / alle Aussagen (Zählregel oben). Ohne Aussagen: nicht messbar. */
export function werteT5(antworten: readonly Referenzantwort[] = REFERENZANTWORTEN): T5Befund {
  const aussagen = antworten.flatMap((antwort) => antwort.aussagen);
  const mitZitat = aussagen.filter((aussage) => istGueltig(aussage.zitat)).length;
  if (aussagen.length === 0) return { messwert: "–", status: "nicht messbar — keine Referenzantworten", aussagen: 0, mitZitat: 0, antworten: 0 };
  return {
    messwert: `${kommazahl(mitZitat / aussagen.length)} (${mitZitat}/${aussagen.length} Aussagen)`,
    // Ganzzahlvergleich: 4/5 ist genau 0,80 und besteht.
    status: mitZitat * 10 >= 8 * aussagen.length ? "bestanden" : "nicht bestanden",
    aussagen: aussagen.length,
    mitZitat,
    antworten: antworten.length,
  };
}
