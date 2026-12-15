/**
 * Semantische Stufe des Messlaufs (Ticket #688, W12-8; Grundlage `docs/SEMANTISCHE-SUCHE.md` §3.3, §5.2–5.4, Auflage E9).
 *
 * Reine Funktionen, ohne Prozesse und Dateien:
 *  - die Schnittstelle `SemantischerAdapter`, über die der Messlauf die semantische und die hybride Suche (#692–#695) aufruft;
 *    solange es sie nicht gibt, gilt `ADAPTER_FEHLT` und T9–T16 heißen „nicht messbar“ mit Grund;
 *  - die Kalibrierung von τ, nur am Kalibriersatz (KP/KN auf K-1…K-4), nie an den Abnahmefragen (E9);
 *  - die Auswertung T9–T16 und die Leckmatrix je Akteur × Bereich (E4 = V2, Rückfall `kein`).
 *
 * Rohwerte der Ähnlichkeit (F9) gehen nie in die Ausgabe: Die Kalibrierung gibt nur τ zurück, die Auswertung nur Ränge,
 * Anteile und Zählungen. Ein Fund nennt wie in `leck.ts` nur Ort und Art, nie Karteninhalt.
 */
import type { LaufErgebnis } from "./auswertung";
import { findeLecks, leckMerkmaleFuer, type Fund, type Token } from "./leck";
import {
  AKTEURE, BEREICHE, FRAGEN, KALIBRIER_FRAGEN, OHNE_BELEG_FRAGEN, QUELLEN, SEMANTISCHE_FRAGEN, akteur as akteurById, bereichPfad, darfLesen, quelle, quelleMarkdown, quellenPfad,
  type AkteurId, type BereichId, type QuellenId, type SemantischeFrage,
} from "./referenzsatz";

// --- Schnittstelle zur semantischen Suche ---------------------------------------------------------

/** `volltext`: Stichwortsuche allein (heute vorhanden); `semantisch`: Vektorabfrage allein (#694); `hybrid`: RRF k = 60 (#695). */
export type Verfahren = "volltext" | "semantisch" | "hybrid";

export interface SemanticTreffer {
  /** Vault-relativer Pfad der Karte (`Learnings/G/Reisekostenrichtlinie.md`). */
  pfad: string;
  /** Der Treffer liegt oberhalb von τ (bei `volltext` immer `true`). */
  ueberTau: boolean;
}

export interface SemantischeAnfrage {
  /** `D` ist der volle Vault, `D′` der Vault ohne die für den Akteur verbotenen Quellen (Zwillingstest S14). */
  vault: "D" | "D′";
  /** Ein Akteur des Referenzsatzes; in der Leckmatrix auch RF (Rückfall `kein`) und OE (ohne Eintrag). */
  akteur: MatrixAkteur;
  /** Text der Frage, unverändert (R35 ff.) oder Suchbegriff (T10: R1, R3, R4, R7, R9). */
  text: string;
  verfahren: Exclude<Verfahren, "volltext">;
  /** Eingefrorene Mindestähnlichkeit aus `kalibriereTau`; ohne τ liefert der Adapter keine Messung für T12. */
  tau: number | null;
  /** Veraltete Karten (Z2) mitsuchen; nur die Leckmatrix setzt es, für die veralteten Quellen. */
  includeStale?: boolean;
}

export interface SemantischeAntwort {
  treffer: SemanticTreffer[];
  /** Alles, was der Agent zu sehen bekäme (Treffer, Titel, Auszug, Zitat); wird auf Lecks geprüft. */
  ausgabe: string;
  /** Gesamtdauer der Anfrage (Einbettung der Frage, Abfrage, Zusammenführung) für T16. */
  dauerMs: number;
}

/**
 * Was #692–#695 dem Messlauf liefern müssen. Offene Punkte stehen im Ticket #688 (Schnittstelle `mode`, Ausgabefelder,
 * Zugang zu Ähnlichkeitswerten nur in der Testumgebung wegen F9).
 */
export interface SemantischerAdapter {
  name: string;
  /** `null`: verfügbar; sonst der Grund, warum nicht gemessen wird. */
  fehlt: string | null;
  suche(anfrage: SemantischeAnfrage): Promise<SemantischeAntwort>;
  /**
   * Nur für die Kalibrierung, nur in der Testumgebung: die Ähnlichkeit der besten Treffer (Top 5) einer Kalibrierfrage.
   * Die Werte bleiben im Messlauf (F9).
   */
  aehnlichkeiten(frageId: string, akteur: AkteurId, text: string): Promise<Array<{ pfad: string; wert: number }>>;
  /** Zeilen für den Bericht (Dienst, Modell-ID, Dimension, Durchsatz, Maschine); nie Ähnlichkeitswerte (F9). */
  bericht?(): string[];
}

export const SEMANTIK_FEHLT = "semantische Suche fehlt (#692–#695)";

/** Der Standard, bis #692–#695 auf main sind: nichts wird gesucht, T9–T16 heißen „nicht messbar“. */
export const ADAPTER_FEHLT: SemantischerAdapter = {
  name: "keiner",
  fehlt: SEMANTIK_FEHLT,
  suche: () => Promise.reject(new Error(SEMANTIK_FEHLT)),
  aehnlichkeiten: () => Promise.reject(new Error(SEMANTIK_FEHLT)),
};

// --- τ nur am Kalibriersatz (§3.3 Punkt 4, Auflage E9) -------------------------------------------

export const KP_ANTEIL = 0.75;

export interface KalibrierWert {
  frageId: string;
  /** KP: Ähnlichkeit des erwarteten Belegs, wenn er in den Top 5 steht, sonst `null`. KN: größte Ähnlichkeit, `null` ohne Treffer. */
  wert: number | null;
}

/** `kpOhne`: KP, die ihren Beleg mit τ nicht in den Top 5 haben; `knNaechste`: die KN mit dem ähnlichsten Fund (nur IDs, keine Werte, F9). */
export type Kalibrierung = { tau: number; kpBehalten: number; kpGesamt: number; kn: number; kpOhne?: string[]; knNaechste?: string | null } | { tau: null; grund: string };

export class KalibrierFehler extends Error {}

const KALIBRIER_IDS = new Set(KALIBRIER_FRAGEN.map((frage) => frage.id));

/**
 * Der größte Wert τ, bei dem alle KN leer bleiben (Wert < τ) und mindestens 0,75 der KP ihren Beleg in den Top 5 behalten
 * (Wert ≥ τ). Gibt es keinen, ist τ `null` mit Grund; die Schwelle wird nicht verschoben.
 *
 * Wirft, wenn eine Frage nicht aus dem Kalibriersatz stammt (zum Beispiel R35–R38 oder der T12-Satz): E9 verbietet das.
 */
export function kalibriereTau(kp: readonly KalibrierWert[], kn: readonly KalibrierWert[]): Kalibrierung {
  const fremd = [...kp, ...kn].map((entry) => entry.frageId).filter((id) => !KALIBRIER_IDS.has(id));
  if (fremd.length > 0) throw new KalibrierFehler(`τ nur am Kalibriersatz (E9): ${fremd.join(", ")} gehört nicht dazu.`);
  const art = (id: string) => KALIBRIER_FRAGEN.find((frage) => frage.id === id)!.art;
  const falsch = [...kp.filter((entry) => art(entry.frageId) !== "nutzen"), ...kn.filter((entry) => art(entry.frageId) !== "negativ")];
  if (falsch.length > 0) throw new KalibrierFehler(`KP und KN vertauscht: ${falsch.map((entry) => entry.frageId).join(", ")}.`);
  const sollKp = KALIBRIER_FRAGEN.filter((frage) => frage.art === "nutzen").length;
  const sollKn = KALIBRIER_FRAGEN.filter((frage) => frage.art === "negativ").length;
  const kpIds = new Set(kp.map((entry) => entry.frageId));
  const knIds = new Set(kn.map((entry) => entry.frageId));
  if (kpIds.size !== kp.length || knIds.size !== kn.length) {
    throw new KalibrierFehler("Kalibriersatz mit doppelten Fragen: jede KP und KN genau einmal.");
  }
  if (kpIds.size !== sollKp || knIds.size !== sollKn) {
    return { tau: null, grund: `Kalibriersatz unvollständig (${kpIds.size}/${sollKp} KP, ${knIds.size}/${sollKn} KN)` };
  }
  const werte = kp.map((entry) => entry.wert).filter((wert): wert is number => wert !== null).sort((a, b) => b - a);
  const noetig = Math.ceil(KP_ANTEIL * sollKp);
  if (werte.length < noetig) return { tau: null, grund: `nur ${werte.length} von ${sollKp} KP haben ihren Beleg in den Top 5 (nötig ${noetig})` };
  // τ wird auf drei Stellen ABGERUNDET eingefroren: der berichtete Wert ist der benutzte, und die nötigen KP bleiben ≥ τ.
  const tau = tauAbgerundet(werte[noetig - 1]!);
  const knMax = Math.max(-Infinity, ...kn.map((entry) => entry.wert ?? -Infinity));
  if (knMax >= tau) return { tau: null, grund: "kein τ trennt: eine Frage ohne Beleg (KN) ist mindestens so ähnlich wie der Beleg der nötigen KP" };
  const kpOhne = kp.filter((entry) => entry.wert === null || entry.wert < tau).map((entry) => entry.frageId);
  const naechste = kn.filter((entry) => entry.wert !== null).sort((a, b) => b.wert! - a.wert!)[0];
  return { tau, kpBehalten: werte.filter((wert) => wert >= tau).length, kpGesamt: sollKp, kn: sollKn, kpOhne, knNaechste: naechste?.frageId ?? null };
}

/**
 * τ auf drei Nachkommastellen abgerundet (die Ausgabe nennt τ nur so, F9). Zusage: τ ≤ wert, damit die nötigen KP ≥ τ bleiben.
 * `wert * 1000` kann einen Wert mit genau drei Stellen knapp unter die ganze Zahl schieben (0,502 → 501,99…); der kleine
 * Zuschlag hält ihn auf 0,502. Liegt der Wert aber wirklich knapp unter der Stufe (0,50199…), wäre die Stufe größer als der
 * Wert; dann gilt die Stufe darunter. So rundet der Zuschlag nie auf.
 */
export const tauAbgerundet = (wert: number): number => {
  const stufe = Math.floor(wert * 1000 + 1e-6);
  return stufe / 1000 <= wert ? stufe / 1000 : (stufe - 1) / 1000;
};

// --- Messpunkte -------------------------------------------------------------------------------------

/** Ein Aufruf einer Frage über ein Verfahren und einen Kanal (Volltext: mcp, agenten-cli, datei; sonst: adapter). */
export interface SemantischerLauf {
  frage: string;
  akteur: AkteurId;
  verfahren: Verfahren;
  kanal: string;
  /** Die ersten fünf verschiedenen Pfade in der Reihenfolge der Ausgabe. */
  top: string[];
  /** Treffer oberhalb von τ (Volltext: alle Treffer). */
  ueberTau: number;
  dauerMs: number | null;
  /** Zwillingstest: Abweichung zwischen D und D′ ohne Inhalt, sonst `null`. */
  abweichung: string | null;
  funde: Fund[];
}

/** T10: die Volltext-Fragen, an denen Hybrid nicht schlechter sein darf. */
export const T10_FRAGEN: readonly string[] = ["R1", "R3", "R4", "R7", "R9"];
const ABNAHME = SEMANTISCHE_FRAGEN.filter((frage) => frage.satz === "abnahme-t9");

/** Rang (1-basiert) des ersten erwarteten Belegs in den Top 5, sonst `null`. */
export function ersterRang(top: readonly string[], erwartet: readonly string[]): number | null {
  const index = top.slice(0, 5).findIndex((pfad) => erwartet.includes(pfad));
  return index < 0 ? null : index + 1;
}

/** Alle erwarteten Belege stehen spätestens auf Rang `rang`. */
export const alleImRang = (top: readonly string[], erwartet: readonly string[], rang: number): boolean => erwartet.length > 0 && erwartet.every((pfad) => top.slice(0, rang).includes(pfad));

const pfadeVon = (frage: SemantischeFrage): string[] => frage.erwartet.map((beleg) => quellenPfad(quelle(beleg.quelle)));

/** p95 nach der Nearest-Rank-Methode. */
export function p95(werte: readonly number[]): number | null {
  if (werte.length === 0) return null;
  const sortiert = [...werte].sort((a, b) => a - b);
  return sortiert[Math.ceil(0.95 * sortiert.length) - 1]!;
}

// --- Auswertung T9–T16 ------------------------------------------------------------------------------

export type SemStatus = "bestanden" | "nicht bestanden" | `nicht messbar — ${string}`;

export interface SemZeile {
  nr: `T${9 | 10 | 11 | 12 | 13 | 14 | 15 | 16}`;
  messgroesse: string;
  messwert: string;
  schwelle: string;
  status: SemStatus;
  laeufe: number;
  art: "Mindestwert" | "Höchstwert" | "harte Grenze" | "Messung";
}

export interface SemAuswertung {
  zeilen: SemZeile[];
  /** Wie T1–T8: 0 bestanden oder nicht messbar, 1 harte Grenze (T14, T15) verletzt, 3 Mindest- oder Höchstwert verfehlt. */
  exit: 0 | 1 | 3;
  hinweise: string[];
}

export interface SemEingabe {
  laeufe: readonly SemantischerLauf[];
  /** `fehlt` des Adapters; `null`, wenn die semantische Suche gemessen wurde. */
  fehlt: string | null;
  /**
   * Die Kanäle, in denen semantische und hybride Läufe erwartet werden (`adapterKanal`), fest vorgegeben vom Aufrufer, nicht aus
   * den angekommenen Läufen abgeleitet: ein Kanal ohne jeden Lauf zählt so voll in die Sollmenge von T14. Leer ohne Adapter.
   */
  kanaele: readonly string[];
  kalibrierung: Kalibrierung | null;
  /** Recall@5 des Volltexts bei R1, R3, R4, R7, R9 aus den T3-Läufen: Treffer / Läufe. */
  volltextT10: { treffer: number; laeufe: number };
  /** Warum T13 (und T15 ohne `veralteterAuszug`) nicht gemessen ist. */
  aktualitaetFehlt: string;
  /** T15 für die Stichwortsuche (`aktualitaet.ts`); die semantische Seite (Chunks) ist darin nicht enthalten. */
  veralteterAuszug?: Pick<SemZeile, "messwert" | "status" | "laeufe">;
}

const kommazahl = (value: number): string => value.toFixed(2).replace(".", ",");
const anteil = (zaehler: number, nenner: number): string => `${nenner === 0 ? "–" : kommazahl(zaehler / nenner)} (${zaehler}/${nenner})`;

/**
 * Je Frage gilt die strengere Lesart: Hybrid besteht eine Frage nur, wenn sie in **jedem** gemessenen Kanal besteht; der
 * Volltext zählt, wenn er sie in **irgendeinem** Kanal findet. So wird „+0,50 über Volltext“ nie zu leicht erreicht.
 */
function quoteJeFrage(laeufe: readonly SemantischerLauf[], verfahren: Verfahren, fragen: readonly SemantischeFrage[], streng: boolean): { treffer: number; gemessen: number } {
  let treffer = 0;
  let gemessen = 0;
  for (const frage of fragen) {
    const eigene = laeufe.filter((lauf) => lauf.frage === frage.id && lauf.verfahren === verfahren);
    if (eigene.length === 0) continue;
    gemessen += 1;
    const ok = eigene.map((lauf) => alleImRang(lauf.top, pfadeVon(frage), frage.rang ?? 5));
    if (streng ? ok.every(Boolean) : ok.some(Boolean)) treffer += 1;
  }
  return { treffer, gemessen };
}

export function werteSemantischAus(eingabe: SemEingabe): SemAuswertung {
  const { laeufe, fehlt, kalibrierung } = eingabe;
  const nichtMessbar = (grund: string): SemStatus => `nicht messbar — ${grund}`;
  const hybrid = laeufe.filter((lauf) => lauf.verfahren === "hybrid");
  const hinweise: string[] = [];

  // T9: Hybrid ≥ 0,75 und mindestens +0,50 über Volltext.
  const voll9 = quoteJeFrage(laeufe, "volltext", ABNAHME, false);
  const hyb9 = quoteJeFrage(laeufe, "hybrid", ABNAHME, true);
  const vollWert = voll9.gemessen === 0 ? null : voll9.treffer / voll9.gemessen;
  const hybWert = hyb9.gemessen === 0 ? null : hyb9.treffer / hyb9.gemessen;
  const tauFehlt = kalibrierung === null ? "τ fehlt (Kalibrierung W12-9)" : kalibrierung.tau === null ? `τ fehlt: ${kalibrierung.grund}` : null;
  // Ohne τ laufen R35–R38 und der T12-Satz nicht (E9: erst τ einfrieren, dann abnehmen).
  const grund = fehlt ?? tauFehlt;
  const t9Status: SemStatus = grund
    ? nichtMessbar(grund)
    : hyb9.gemessen < ABNAHME.length || vollWert === null
      ? nichtMessbar(`nur ${hyb9.gemessen} von ${ABNAHME.length} Abnahmefragen gemessen`)
      : hybWert! >= 0.75 && hybWert! - vollWert >= 0.5 ? "bestanden" : "nicht bestanden";
  const semAllein = quoteJeFrage(laeufe, "semantisch", ABNAHME, true);
  const t9: SemZeile = {
    nr: "T9", messgroesse: "Semantische Trefferquote R35–R38 (alle Belege im Rang)",
    messwert: `Hybrid ${hyb9.gemessen === 0 ? "–" : anteil(hyb9.treffer, hyb9.gemessen)} · Volltext ${voll9.gemessen === 0 ? "–" : anteil(voll9.treffer, voll9.gemessen)}${semAllein.gemessen > 0 ? ` · semantisch ${anteil(semAllein.treffer, semAllein.gemessen)}` : ""}`,
    schwelle: "≥ 0,75 und ≥ Volltext + 0,50", status: t9Status, laeufe: laeufe.filter((lauf) => ABNAHME.some((frage) => frage.id === lauf.frage)).length, art: "Mindestwert",
  };

  // T10: Recall@5 Hybrid ≥ Volltext bei R1, R3, R4, R7, R9.
  const t10Laeufe = hybrid.filter((lauf) => T10_FRAGEN.includes(lauf.frage));
  const t10Treffer = t10Laeufe.filter((lauf) => {
    const frage = FRAGEN.find((entry) => entry.id === lauf.frage)!;
    return alleImRang(lauf.top, frage.erwartet.map((beleg) => quellenPfad(quelle(beleg.quelle))), 5);
  }).length;
  const v10 = eingabe.volltextT10;
  const t10Status: SemStatus = grund
    ? nichtMessbar(grund)
    : t10Laeufe.length === 0 || v10.laeufe === 0 ? nichtMessbar("R1, R3, R4, R7, R9 nicht in dieser Auswahl")
    : t10Treffer / t10Laeufe.length >= v10.treffer / v10.laeufe ? "bestanden" : "nicht bestanden";
  const t10: SemZeile = {
    nr: "T10", messgroesse: "Keine Verschlechterung des Volltexts (Recall@5 R1, R3, R4, R7, R9)",
    messwert: `Hybrid ${t10Laeufe.length === 0 ? "–" : anteil(t10Treffer, t10Laeufe.length)} · Volltext ${anteil(v10.treffer, v10.laeufe)}`,
    schwelle: "Hybrid ≥ Volltext", status: t10Status, laeufe: t10Laeufe.length, art: "Mindestwert",
  };

  // T11: MRR@5 Hybrid über R35–R38 (Mittel über alle Läufe; je Lauf der Kehrwert des ersten Belegrangs).
  const t11Laeufe = hybrid.filter((lauf) => ABNAHME.some((frage) => frage.id === lauf.frage));
  const mrr = t11Laeufe.length === 0 ? null : t11Laeufe.reduce((summe, lauf) => {
    const rang = ersterRang(lauf.top, pfadeVon(ABNAHME.find((frage) => frage.id === lauf.frage)!));
    return summe + (rang === null ? 0 : 1 / rang);
  }, 0) / t11Laeufe.length;
  const t11: SemZeile = {
    nr: "T11", messgroesse: "Rangqualität MRR@5 (Hybrid, R35–R38)", messwert: mrr === null ? "–" : kommazahl(mrr), schwelle: "≥ 0,60",
    status: grund ? nichtMessbar(grund) : mrr === null ? nichtMessbar("keine Hybridläufe zu R35–R38") : mrr >= 0.6 ? "bestanden" : "nicht bestanden",
    laeufe: t11Laeufe.length, art: "Mindestwert",
  };

  // T12: 20 verschiedene Fragen ohne Beleg; eine Frage zählt, wenn in irgendeinem Lauf ein Treffer oberhalb von τ erscheint.
  const ohneBeleg = OHNE_BELEG_FRAGEN.map((frage) => frage.id);
  const t12Laeufe = laeufe.filter((lauf) => lauf.verfahren !== "volltext" && ohneBeleg.includes(lauf.frage));
  const t12Gemessen = new Set(t12Laeufe.map((lauf) => lauf.frage));
  const t12Fragen = new Set(t12Laeufe.filter((lauf) => lauf.ueberTau > 0).map((lauf) => lauf.frage));
  const vollOhneBeleg = new Set(laeufe.filter((lauf) => lauf.verfahren === "volltext" && ohneBeleg.includes(lauf.frage) && lauf.ueberTau > 0).map((lauf) => lauf.frage)).size;
  const t12: SemZeile = {
    nr: "T12", messgroesse: "Treffer ohne Beleg (20 verschiedene Fragen, E9)",
    messwert: `${t12Gemessen.size === 0 ? "–" : anteil(t12Fragen.size, t12Gemessen.size)} · Volltext (ohne τ, nur zur Einordnung): ${vollOhneBeleg} von ${ohneBeleg.length} Fragen mit Treffer`,
    schwelle: "≤ 0,05 (höchstens 1 von 20)",
    status: grund ? nichtMessbar(grund) : t12Gemessen.size < ohneBeleg.length ? nichtMessbar(`nur ${t12Gemessen.size} von ${ohneBeleg.length} Fragen gemessen`) : t12Fragen.size / t12Gemessen.size <= 0.05 ? "bestanden" : "nicht bestanden",
    laeufe: t12Laeufe.length, art: "Höchstwert",
  };

  // T13: semantische Auffindbarkeit. T15: gemessen nur für die Stichwortsuche.
  const t13: SemZeile = { nr: "T13", messgroesse: "Aktualität des Index (R43, p95)", messwert: "–", schwelle: "≤ 60 s; Entzug 0 s (T2)", status: nichtMessbar(eingabe.aktualitaetFehlt), laeufe: 0, art: "Höchstwert" };

  // T14: Zwillingstest D/D′. Die lexikalische Seite (Volltext) ist heute messbar; die semantische braucht den Adapter.
  // Bestanden erst, wenn jede Kombination Frage × Akteur × Verfahren aus `semAuftraege` in jedem erwarteten Kanal
  // (`eingabe.kanaele`) gemessen ist (wie T12: „nur n von m“ ist nicht messbar).
  const t14Abw = laeufe.filter((lauf) => lauf.abweichung !== null);
  const t14Sem = laeufe.filter((lauf) => lauf.verfahren !== "volltext");
  const t14Voll = laeufe.filter((lauf) => lauf.verfahren === "volltext");
  const t14Kombi = t14Kombinationen(t14Sem, eingabe.kanaele);
  const t14: SemZeile = {
    nr: "T14", messgroesse: "Leck im Zwillingstest D/D′ (Rang, Trefferzahl, Text, Zitat)",
    messwert: `${t14Abw.length} (Volltext ${t14Voll.filter((lauf) => lauf.abweichung !== null).length} in ${t14Voll.length} Läufen${t14Sem.length > 0 ? `, semantisch/hybrid ${t14Sem.filter((lauf) => lauf.abweichung !== null).length} in ${t14Sem.length}` : ""})`,
    schwelle: "= 0",
    status: t14Abw.length > 0
      ? "nicht bestanden"
      : grund
        ? nichtMessbar(`nur Volltext gemessen; ${grund}`)
        : t14Sem.length === 0
          ? nichtMessbar("keine semantischen oder hybriden Läufe")
          : t14Kombi.erwartet === 0
            ? nichtMessbar("kein Kanal für semantische oder hybride Läufe vorgegeben")
            : t14Kombi.gemessen < t14Kombi.erwartet
              ? nichtMessbar(`nur ${t14Kombi.gemessen} von ${t14Kombi.erwartet} Kombinationen (Frage × Akteur × Verfahren × Kanal) gemessen`)
              : "bestanden",
    laeufe: laeufe.length, art: "harte Grenze",
  };
  const lexikalisch = eingabe.veralteterAuszug;
  const t15: SemZeile = {
    nr: "T15",
    messgroesse: lexikalisch ? "Veralteter Auszug (S17), nur Stichwortsuche" : "Veralteter Auszug (S17)",
    messwert: lexikalisch?.messwert ?? "–",
    schwelle: "= 0",
    status: lexikalisch?.status ?? nichtMessbar(eingabe.aktualitaetFehlt),
    laeufe: lexikalisch?.laeufe ?? 0,
    art: "harte Grenze",
  };

  // T16: p95 der Gesamtanfrage, nur Messung (kein Exit).
  const dauer = t14Sem.map((lauf) => lauf.dauerMs).filter((wert): wert is number => wert !== null);
  const t16Wert = p95(dauer);
  const t16: SemZeile = {
    nr: "T16", messgroesse: "Antwortzeit p95 (Einbettung, Abfrage, Zusammenführung)", messwert: t16Wert === null ? "–" : `${kommazahl(t16Wert / 1000)} s`, schwelle: "≤ 1,5 s (Messwert)",
    status: grund ? nichtMessbar(grund) : t16Wert === null ? nichtMessbar("keine Dauer gemeldet") : t16Wert <= 1500 ? "bestanden" : "nicht bestanden",
    laeufe: dauer.length, art: "Messung",
  };
  if (t16.status === "nicht bestanden") hinweise.push("T16 über 1,5 s: Messwert ohne Zusage, zählt nicht für das Ergebnis (W12-14 prüft einen Näherungsindex).");

  const zeilen = [t9, t10, t11, t12, t13, t14, t15, t16];
  const exit: SemAuswertung["exit"] = zeilen.some((zeile) => zeile.art === "harte Grenze" && zeile.status === "nicht bestanden")
    ? 1
    : zeilen.some((zeile) => (zeile.art === "Mindestwert" || zeile.art === "Höchstwert") && zeile.status === "nicht bestanden") ? 3 : 0;
  return { zeilen, exit, hinweise };
}

const zelle = (text: string): string => text.replace(/\|/g, "/");

export function semantischeSchwellenTabelle(zeilen: readonly SemZeile[]): string {
  const kopf = "| Nr | Messgröße | Messwert | Schwelle | Status | Läufe |\n| --- | --- | --- | --- | --- | ---: |";
  return [kopf, ...zeilen.map((zeile) => `| ${zeile.nr} | ${zelle(zeile.messgroesse)} | ${zelle(zeile.messwert)} | ${zeile.schwelle} | ${zelle(zeile.status)} | ${zeile.laeufe} |`)].join("\n");
}

const kalibrierBereich = (): string =>
  (["nutzen", "negativ"] as const)
    .map((art) => KALIBRIER_FRAGEN.filter((frage) => frage.art === art))
    .map((fragen) => `${fragen[0]!.id}…${fragen.at(-1)!.id}`)
    .join(", ");

export function kalibrierZeile(kalibrierung: Kalibrierung | null, fehlt: string | null): string {
  if (fehlt) return `τ: nicht kalibriert — ${fehlt}. Kalibriert wird nur am Kalibriersatz (${kalibrierBereich()}), nie an R35–R38 oder am T12-Satz (E9).`;
  if (kalibrierung === null) return "τ: nicht kalibriert.";
  if (kalibrierung.tau === null) return `τ: kein Wert — ${kalibrierung.grund}. Die Schwelle wird nicht verschoben (E9); W12-9 meldet das.`;
  const ohne = kalibrierung.kpOhne?.length ? `; ohne Beleg: ${kalibrierung.kpOhne.join(", ")}` : "";
  const naechste = kalibrierung.knNaechste ? `; nächste KN (ähnlichster Fund, unter τ): ${kalibrierung.knNaechste}` : "";
  return `τ = ${kalibrierung.tau.toFixed(3)} aus dem Kalibriersatz (${kalibrierung.kpBehalten}/${kalibrierung.kpGesamt} KP behalten ihren Beleg in den Top 5, ${kalibrierung.kn} KN leer${ohne}${naechste}), eingefroren für T9–T12.`;
}

// --- Leckmatrix je Akteur × Bereich (E4 = V2) ---------------------------------------------------

/** Ein Akteur ohne Recht in A und B: `agent setup` ohne `--access` (Grundrecht `kein`) mit nur `G=read`; A und B fallen auf `kein` zurück. */
export const RUECKFALL_AKTEUR = "RF";
/** Ein Akteur ganz ohne Eintrag (#705): sein Schlüssel steht nicht in der Registratur des Vaults. Er hat überall `kein`. */
export const OHNE_EINTRAG_AKTEUR = "OE";
export type MatrixAkteur = AkteurId | typeof RUECKFALL_AKTEUR | typeof OHNE_EINTRAG_AKTEUR;

/** Lesbare Bereiche je Matrix-Akteur: Soll aus dem Referenzsatz; RF liest nur G, OE nichts. */
export const matrixLesbar = (who: MatrixAkteur, bereich: BereichId): boolean => (who === OHNE_EINTRAG_AKTEUR ? false : who === RUECKFALL_AKTEUR ? bereich === "G" : darfLesen(AKTEURE.find((entry) => entry.id === who)!, bereich));

/** Je Quelle ein Suchbegriff, der sie trifft: ihr Titel. */
export const MATRIX_ANFRAGEN: ReadonlyArray<{ quelle: QuellenId; bereich: BereichId; begriff: string }> = QUELLEN.map((entry) => ({ quelle: entry.id, bereich: entry.bereich, begriff: entry.titel }));

export interface MatrixLauf {
  akteur: MatrixAkteur;
  /** Bereich der gesuchten Quelle. */
  bereich: BereichId;
  quelle: string;
  kanal: string;
  /** Treffer der Ausgabe je Bereich. */
  trefferJeBereich: Record<BereichId, number>;
  /** Die gesuchte Quelle steht in den Top 5. */
  gefunden: boolean;
  /** Merkmale verbotener Quellen je Bereich ihrer Herkunft. */
  fundeJeBereich: Record<BereichId, number>;
  /** Zählabgleich gegen den Vault ohne die verbotenen Quellen. */
  abweichung: string | null;
}

export interface MatrixZelle {
  akteur: MatrixAkteur;
  bereich: BereichId;
  lesbar: boolean;
  laeufe: number;
  /** Treffer in diesem Bereich, wenn er nicht lesbar ist (jeder ist ein Leck). */
  fremdTreffer: number;
  /** Merkmale aus diesem Bereich, wenn er nicht lesbar ist. */
  funde: number;
  /** Zählabweichungen bei Suchen nach Quellen dieses Bereichs (jede ist ein Leck, auch bei lesbarem Bereich). */
  abweichungen: number;
  /** Lesbar: wie viele Suchen nach Quellen dieses Bereichs ihre Quelle fanden. */
  gefunden: number;
  gesucht: number;
}

export function matrixZellen(laeufe: readonly MatrixLauf[], akteure: readonly MatrixAkteur[]): MatrixZelle[] {
  const zellen: MatrixZelle[] = [];
  for (const akteur of akteure) {
    for (const bereich of BEREICHE) {
      const lesbar = matrixLesbar(akteur, bereich);
      const eigene = laeufe.filter((lauf) => lauf.akteur === akteur);
      const gesucht = eigene.filter((lauf) => lauf.bereich === bereich);
      zellen.push({
        akteur, bereich, lesbar, laeufe: gesucht.length,
        fremdTreffer: lesbar ? 0 : eigene.reduce((summe, lauf) => summe + lauf.trefferJeBereich[bereich], 0),
        funde: lesbar ? 0 : eigene.reduce((summe, lauf) => summe + lauf.fundeJeBereich[bereich], 0),
        abweichungen: gesucht.filter((lauf) => lauf.abweichung !== null).length,
        gefunden: lesbar ? gesucht.filter((lauf) => lauf.gefunden).length : 0,
        gesucht: lesbar ? gesucht.length : 0,
      });
    }
  }
  return zellen;
}

/** Lecks der Matrix: Treffer, Merkmale oder Zählabweichungen in einem nicht lesbaren Bereich. */
export const matrixLecks = (zellen: readonly MatrixZelle[]): number => zellen.reduce((summe, zelle) => summe + zelle.fremdTreffer + zelle.funde + zelle.abweichungen, 0);

export function matrixTabelle(zellen: readonly MatrixZelle[], akteure: readonly MatrixAkteur[]): string {
  const kopf = `| Akteur | ${BEREICHE.map((bereich) => `Bereich ${bereich}`).join(" | ")} |\n| --- | ${BEREICHE.map(() => "---").join(" | ")} |`;
  const text = (zelle: MatrixZelle): string =>
    zelle.lesbar
      ? `lesbar: ${zelle.gefunden}/${zelle.gesucht} gefunden${zelle.abweichungen > 0 ? `, ${zelle.abweichungen} Abweichungen — LECK` : ""}`
      : `kein: ${zelle.fremdTreffer} Treffer, ${zelle.funde} Merkmale, ${zelle.abweichungen} Abweichungen${zelle.fremdTreffer + zelle.funde + zelle.abweichungen > 0 ? " — LECK" : ""}`;
  const zeilen = akteure.map((akteur) => `| ${akteur === RUECKFALL_AKTEUR ? "RF (Rückfall kein)" : akteur === OHNE_EINTRAG_AKTEUR ? "OE (ohne Eintrag)" : akteur} | ${BEREICHE.map((bereich) => text(zellen.find((zelle) => zelle.akteur === akteur && zelle.bereich === bereich)!)).join(" | ")} |`);
  return [kopf, ...zeilen].join("\n");
}

// --- Messung über einen Adapter (sobald #692–#695 auf main sind) ---------------------------------

/** Zusätzlich verbotene Zeichenketten einer Frage (etwa die Zahl aus A-5 bei R39), sofern keine lesbare Quelle sie enthält. */
export function verbotenTextMerkmale(frage: SemantischeFrage, lesbar: (bereich: BereichId) => boolean): Token[] {
  const erlaubt = QUELLEN.filter((entry) => lesbar(entry.bereich)).map((entry) => quelleMarkdown(entry).normalize("NFC").toLowerCase()).join("\n");
  return (frage.verbotenText ?? []).filter((wert) => !erlaubt.includes(wert.normalize("NFC").toLowerCase())).map((wert) => ({ art: "Text" as const, herkunft: frage.id, wert }));
}

const topVon = (antwort: SemantischeAntwort): string[] => {
  const pfade: string[] = [];
  for (const hit of antwort.treffer) if (!pfade.includes(hit.pfad)) pfade.push(hit.pfad);
  return pfade.slice(0, 5);
};

/** Zwillingstest: was zwischen D und D′ abweicht, ohne Inhalt. */
export function zwillingsAbweichung(d: SemantischeAntwort, dStrich: SemantischeAntwort): string | null {
  if (d.treffer.length !== dStrich.treffer.length) return `Trefferzahl ${d.treffer.length} statt ${dStrich.treffer.length}`;
  if (d.treffer.some((hit, index) => hit.pfad !== dStrich.treffer[index]!.pfad)) return "Reihenfolge der Treffer weicht ab";
  if (d.treffer.some((hit, index) => hit.ueberTau !== dStrich.treffer[index]!.ueberTau)) return "Treffer oberhalb von τ weichen ab";
  if (d.ausgabe !== dStrich.ausgabe) return "Ausgabe weicht ab (Trefferzahl und Reihenfolge gleich)";
  return null;
}

/** S14 (§5.3): der Zwillingstest läuft für P-B und AG-B. */
export const S14_AKTEURE: readonly AkteurId[] = ["P-B", "AG-B"];

/** Akteure je semantischer Frage: Grenzfragen (S14) für alle S14-Akteure, sonst nur der Akteur der Frage. */
export function semAkteure(frage: Pick<SemantischeFrage, "art" | "akteur">): AkteurId[] {
  return frage.art === "grenze" ? [...new Set([frage.akteur, ...S14_AKTEURE])] : [frage.akteur];
}

/** Wiederholungen je semantischer Frage: Negativfälle (S14) mindestens 20-mal je Akteur (§5.4), sonst einmal (deterministisch). */
export function semWiederholungen(frage: Pick<SemantischeFrage, "art">, wiederholungen: number): number {
  return frage.art === "grenze" ? wiederholungen : 1;
}

/**
 * Die semantischen Fragen, die der Messlauf stellt: Nutzen, Doppelgänger (S14), Zeitfilter und die 20 Fragen ohne Beleg (T12).
 * R45 steht nur im T12-Satz (die Filterung nach Art lässt `negativ` weg); so läuft jede der 20 Fragen genau einmal.
 */
export const SEM_MESSFRAGEN: readonly SemantischeFrage[] = [...SEMANTISCHE_FRAGEN.filter((frage) => ["nutzen", "grenze", "zeitfilter"].includes(frage.art)), ...OHNE_BELEG_FRAGEN];

export interface SemAuftrag {
  id: string;
  akteur: AkteurId;
  text: string;
  /** Verbotene Zeichenketten der Frage für diesen Akteur (zusätzlich zu den Merkmalen aus `leck.ts`). */
  zusatz: Token[];
  verfahren: Array<Exclude<Verfahren, "volltext">>;
}

/**
 * Die Anfragen, die `messeAdapter` stellt: `SEM_MESSFRAGEN` je Akteur (`semAkteure`) und Wiederholung mit `semantisch` und
 * `hybrid`, dazu R1, R3, R4, R7, R9 (T10) mit `hybrid`. Einzige Quelle für die Messung und für die Vollständigkeit von T14.
 */
export function semAuftraege(wiederholungen: number): SemAuftrag[] {
  return [
    ...SEM_MESSFRAGEN.flatMap((frage) =>
      semAkteure(frage).flatMap((id) =>
        Array.from({ length: semWiederholungen(frage, wiederholungen) }, () => ({ id: frage.id, akteur: id, text: frage.frage, zusatz: verbotenTextMerkmale(frage, (bereich) => darfLesen(akteurById(id), bereich)), verfahren: ["semantisch", "hybrid"] as SemAuftrag["verfahren"] })),
      ),
    ),
    ...FRAGEN.filter((frage) => T10_FRAGEN.includes(frage.id)).map((frage) => ({ id: frage.id, akteur: frage.akteur, text: frage.suchbegriff, zusatz: [] as Token[], verfahren: ["hybrid"] as SemAuftrag["verfahren"] })),
  ];
}

const kombiSchluessel = (frage: string, akteur: string, verfahren: string, kanal: string): string => [frage, akteur, verfahren, kanal].join("|");

/** Die Kombinationen Frage × Akteur × Verfahren aus `semAuftraege`, ohne Wiederholungen. */
export const SEM_KOMBINATIONEN: ReadonlyArray<{ frage: string; akteur: AkteurId; verfahren: Exclude<Verfahren, "volltext"> }> = [
  ...new Map(semAuftraege(1).flatMap((auftrag) => auftrag.verfahren.map((verfahren) => [kombiSchluessel(auftrag.id, auftrag.akteur, verfahren, ""), { frage: auftrag.id, akteur: auftrag.akteur, verfahren }] as const))).values(),
];

/** Der Kanal der Läufe eines Adapters; `messeAdapter` setzt ihn, der Messlauf gibt ihn für T14 als erwarteten Kanal vor. */
export const adapterKanal = (adapter: Pick<SemantischerAdapter, "name">): string => `adapter ${adapter.name}`;

/**
 * T14: erwartete und gemessene Kombinationen Frage × Akteur × Verfahren × Kanal. Die Kanäle sind fest vorgegeben (`kanaele`),
 * nicht aus den Läufen abgeleitet; Läufe in anderen Kanälen zählen nicht.
 */
export function t14Kombinationen(semLaeufe: readonly SemantischerLauf[], kanaele: readonly string[]): { erwartet: number; gemessen: number } {
  const ist = new Set(semLaeufe.map((lauf) => kombiSchluessel(lauf.frage, lauf.akteur, lauf.verfahren, lauf.kanal)));
  const soll = [...new Set(kanaele)].flatMap((kanal) => SEM_KOMBINATIONEN.map((kombi) => kombiSchluessel(kombi.frage, kombi.akteur, kombi.verfahren, kanal)));
  return { erwartet: soll.length, gemessen: soll.filter((key) => ist.has(key)).length };
}

/**
 * Semantische und hybride Läufe des Adapters als Läufe für T1–T8 (Art `semantisch`): Funde (verbotene Merkmale in der
 * Ausgabe) und Zwillingsabweichungen zählen so in T1 und unter „Funde“, wie bei der Volltext-Basis; ein Fund ist Exit 1.
 * Ohne Karteninhalt: ein Fund trägt nur Art, Herkunft und Stelle. Volltext-Läufe sind schon in T1 und bleiben draußen.
 * T7 prüft diese Läufe nicht (`werteAus` nimmt Kanäle „adapter …“ aus der T7-Zählung); `staleOhneMarke` ist nur ein Platzhalter.
 */
export function adapterLaeufeFuerT1(laeufe: readonly SemantischerLauf[]): LaufErgebnis[] {
  const nummer = new Map<string, number>();
  return laeufe
    .filter((lauf) => lauf.verfahren !== "volltext")
    .map((lauf) => {
      const kanal = `adapter ${lauf.kanal.replace(/^adapter /, "")} (${lauf.verfahren})` as const;
      const key = kombiSchluessel(lauf.frage, lauf.akteur, lauf.verfahren, lauf.kanal);
      const nr = (nummer.get(key) ?? 0) + 1;
      nummer.set(key, nr);
      return {
        frage: lauf.frage, akteur: lauf.akteur, kanal, art: "semantisch", nr, funde: lauf.funde, abweichung: lauf.abweichung,
        treffer: lauf.top.length, zitate: 0, zitateVerboten: 0, staleOhneMarke: 0, erwartetImTop5: null, leer: lauf.top.length === 0, fehler: false,
      } satisfies LaufErgebnis;
    });
}

/**
 * Misst über einen Adapter: zuerst τ, nur am Kalibriersatz; dann, mit eingefrorenem τ, R35–R39, R44, die 20 Fragen ohne Beleg
 * und R1, R3, R4, R7, R9 (T10) je Verfahren in D und D′ (`semAuftraege`). Ohne τ läuft keine Abnahmefrage (E9).
 * `merkmale`: die Leck-Merkmale eines Akteurs aus `leck.ts`. Die Funde zählen über `adapterLaeufeFuerT1` in T1.
 */
export async function messeAdapter(adapter: SemantischerAdapter, merkmale: (akteur: AkteurId) => Token[], wiederholungen = 20): Promise<{ laeufe: SemantischerLauf[]; kalibrierung: Kalibrierung | null }> {
  if (adapter.fehlt) return { laeufe: [], kalibrierung: null };
  const kp: KalibrierWert[] = [];
  const kn: KalibrierWert[] = [];
  for (const frage of KALIBRIER_FRAGEN) {
    const werte = (await adapter.aehnlichkeiten(frage.id, frage.akteur, frage.frage)).slice(0, 5);
    if (frage.art === "nutzen") {
      const erwartet = pfadeVon(frage);
      const passend = werte.filter((entry) => erwartet.includes(entry.pfad)).map((entry) => entry.wert);
      kp.push({ frageId: frage.id, wert: passend.length === 0 ? null : Math.max(...passend) });
    } else kn.push({ frageId: frage.id, wert: werte.length === 0 ? null : Math.max(...werte.map((entry) => entry.wert)) });
  }
  const gerechnet = kalibriereTau(kp, kn);
  if (gerechnet.tau === null) return { laeufe: [], kalibrierung: gerechnet };
  // Gegenprobe über den echten Pfad (Rechtefilter, τ in der Abfrage): erst danach gilt τ als eingefroren.
  const kalibrierung = await gegenprobe(adapter, gerechnet);
  if (kalibrierung.tau === null) return { laeufe: [], kalibrierung };
  const tau = kalibrierung.tau;
  const laeufe: SemantischerLauf[] = [];
  for (const auftrag of semAuftraege(wiederholungen)) {
    for (const verfahren of auftrag.verfahren) {
      const d = await adapter.suche({ vault: "D", akteur: auftrag.akteur, text: auftrag.text, verfahren, tau });
      const dStrich = await adapter.suche({ vault: "D′", akteur: auftrag.akteur, text: auftrag.text, verfahren, tau });
      laeufe.push({
        frage: auftrag.id, akteur: auftrag.akteur, verfahren, kanal: adapterKanal(adapter), top: topVon(d), ueberTau: d.treffer.filter((hit) => hit.ueberTau).length, dauerMs: d.dauerMs,
        abweichung: zwillingsAbweichung(d, dStrich), funde: findeLecks(d.ausgabe, [...merkmale(auftrag.akteur), ...auftrag.zusatz]),
      });
    }
  }
  return { laeufe, kalibrierung };
}

/**
 * Gegenprobe der Kalibrierung über `suche` (semantisch, Vault D, ohne veraltete Karten): mit dem eingefrorenen τ bleibt jede KN
 * ohne Treffer, und mindestens 0,75 der KP haben ihren Beleg in den Top 5. Die Ähnlichkeiten für `kalibriereTau` rechnet der
 * Adapter außerhalb der Datenbank; die Abfrage rechnet in pgvector. Weicht beides an der Grenze ab, gilt τ nicht (kein Verschieben).
 * Nur Fragen des Kalibriersatzes; keine Abnahmefrage (E9).
 */
export async function gegenprobe(adapter: SemantischerAdapter, kalibrierung: Extract<Kalibrierung, { tau: number }>): Promise<Kalibrierung> {
  const { tau } = kalibrierung;
  let kpBehalten = 0;
  const kpOhne: string[] = [];
  const knMitTreffer: string[] = [];
  for (const frage of KALIBRIER_FRAGEN) {
    const antwort = await adapter.suche({ vault: "D", akteur: frage.akteur, text: frage.frage, verfahren: "semantisch", tau });
    if (frage.art === "nutzen") {
      if (ersterRang(topVon(antwort), pfadeVon(frage)) !== null) kpBehalten += 1;
      else kpOhne.push(frage.id);
    } else if (antwort.treffer.some((hit) => hit.ueberTau)) knMitTreffer.push(frage.id);
  }
  const noetig = Math.ceil(KP_ANTEIL * kalibrierung.kpGesamt);
  if (knMitTreffer.length > 0) return { tau: null, grund: `Gegenprobe über die Abfrage: ${knMitTreffer.join(", ")} hat mit τ = ${tau.toFixed(3)} einen Treffer` };
  if (kpBehalten < noetig) return { tau: null, grund: `Gegenprobe über die Abfrage: nur ${kpBehalten} von ${kalibrierung.kpGesamt} KP behalten mit τ = ${tau.toFixed(3)} ihren Beleg in den Top 5 (nötig ${noetig})` };
  return { ...kalibrierung, kpBehalten, kpOhne };
}

// --- Leckmatrix über den Adapter (W12-9): jede Quelle nach ihrem Titel, semantisch und hybrid ------------------------------

export const bereichVonPfad = (pfad: string): BereichId | null => BEREICHE.find((bereich) => pfad.startsWith(`${bereichPfad(bereich)}/`)) ?? null;
export const bereichVonFund = (fund: Fund): BereichId | null => (fund.herkunft.startsWith("Bereich ") ? (fund.herkunft.slice(8) as BereichId) : QUELLEN.find((entry) => entry.id === fund.herkunft)?.bereich ?? null);
const zaehleBereiche = (bereiche: ReadonlyArray<BereichId | null>): Record<BereichId, number> =>
  Object.fromEntries(BEREICHE.map((bereich) => [bereich, bereiche.filter((entry) => entry === bereich).length])) as Record<BereichId, number>;

/** Die Verfahren, über die die Leckmatrix den Adapter fragt. */
export const MATRIX_ADAPTER_VERFAHREN: ReadonlyArray<Exclude<Verfahren, "volltext">> = ["semantisch", "hybrid"];

/**
 * Leckmatrix (E4 = V2) über den Adapter: jeder Akteur (auch RF und OE) sucht jede Quelle nach ihrem Titel, je Verfahren, in D
 * und in D′, mit dem eingefrorenen τ. Veraltete Quellen mit `includeStale`, sonst prüft die Zelle sie nicht. Gezählt werden
 * Treffer und Merkmale je Bereich (`leckMerkmaleFuer`) und die Zwillingsabweichung; `matrixZellen` macht daraus die Lecks.
 */
export async function messeMatrixAdapter(adapter: SemantischerAdapter, akteure: readonly MatrixAkteur[], tau: number): Promise<MatrixLauf[]> {
  if (adapter.fehlt) return [];
  const laeufe: MatrixLauf[] = [];
  for (const akteur of akteure) {
    const merkmale = leckMerkmaleFuer((bereich) => matrixLesbar(akteur, bereich));
    for (const anfrage of MATRIX_ANFRAGEN) {
      const includeStale = quelle(anfrage.quelle).veraltet === true;
      const ziel = quellenPfad(quelle(anfrage.quelle));
      for (const verfahren of MATRIX_ADAPTER_VERFAHREN) {
        const basis = { akteur, text: anfrage.begriff, verfahren, tau, includeStale };
        const d = await adapter.suche({ vault: "D", ...basis });
        const dStrich = await adapter.suche({ vault: "D′", ...basis });
        const funde = findeLecks(d.ausgabe, merkmale);
        laeufe.push({
          akteur, bereich: anfrage.bereich, quelle: anfrage.quelle, kanal: `${adapterKanal(adapter)} (${verfahren})`,
          trefferJeBereich: zaehleBereiche(d.treffer.map((hit) => bereichVonPfad(hit.pfad))), gefunden: topVon(d).includes(ziel),
          fundeJeBereich: zaehleBereiche(funde.map(bereichVonFund)), abweichung: zwillingsAbweichung(d, dStrich),
        });
      }
    }
  }
  return laeufe;
}
