/**
 * T4 Zitatgenauigkeit (Ticket #773, `docs/SUCHE-UND-RAG-PILOT.md` §6 und 7.5): Stichprobe aus den Zitaten des Messlaufs ziehen,
 * als Bewertungsdatei schreiben, die Bewertung wieder einlesen und daraus den Messwert bilden.
 *
 * Verfahren: Der Messlauf sammelt die verschiedenen Zitate (Frage, Quelle, Abschnitt, zitierte Aussage) aller Kanal-Läufe. `ziehe`
 * wählt daraus mit fester Saat 50 aus; gleiche Saat und gleiche Zitate ergeben dieselbe Auswahl. Die Datei trägt je Zitat eine
 * leere Spalte „trägt (ja/nein)“. Bewertet wird dort (Agent Max, ein Mensch prüft 10 davon); der Messlauf liest die Datei ein.
 * Reine Funktionen ohne Prozesse und Dateien, damit sie ohne Messlauf getestet werden.
 */
import { createHash } from "node:crypto";
import type { LaufErgebnis, Status } from "./auswertung";

export const STICHPROBE_GROESSE = 50;
/** Die Prüfstichprobe des Menschen: so viele der bewerteten Zitate prüft ein Mensch nach. */
export const PRUEFUNG_MENSCH = 10;
export const STICHPROBE_SAAT = 773;
/** Ablageort der Bewertung, vom Wurzelverzeichnis des Repos aus. */
export const BEWERTUNGSDATEI = "docs/nachweise/t773-t4-stichprobe.md";

/** Ein Zitat eines Treffers: die Frage, die Quelle (Pfad), der Abschnitt (Überschrift) und die zitierte Aussage word for word. */
export interface Zitat {
  frage: string;
  quelle: string;
  abschnitt: string;
  aussage: string;
}

const eineZeile = (text: string): string => text.replace(/\s+/g, " ").trim();
const schluessel = (zitat: Zitat): string => [zitat.frage, zitat.quelle, zitat.abschnitt, zitat.aussage].join("\u0000");
const vergleiche = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Die verschiedenen Zitate der Läufe, nach Schlüssel sortiert (Wiederholungen und Kanäle mit gleichem Zitat zählen einmal). */
export function sammleZitate(laeufe: readonly Pick<LaufErgebnis, "zitatDetails">[]): Zitat[] {
  const alle = new Map<string, Zitat>();
  for (const lauf of laeufe) {
    for (const zitat of lauf.zitatDetails ?? []) {
      const sauber = { frage: eineZeile(zitat.frage), quelle: eineZeile(zitat.quelle), abschnitt: eineZeile(zitat.abschnitt), aussage: eineZeile(zitat.aussage) };
      alle.set(schluessel(sauber), sauber);
    }
  }
  return [...alle.entries()].sort(([a], [b]) => vergleiche(a, b)).map(([, zitat]) => zitat);
}

/** Kennung der Zitate eines Laufs: ändern sich Quellen, Fragen oder Suche, gilt eine alte Bewertung nicht mehr. */
export function zitateStand(zitate: readonly Zitat[]): string {
  return createHash("sha256").update(zitate.map(schluessel).sort(vergleiche).join("\u0001")).digest("hex").slice(0, 16);
}

/** Zufallszahlen mit fester Saat (mulberry32): dieselbe Saat gibt dieselbe Folge, unabhängig von Laufzeit und Plattform. */
function zufall(saat: number): () => number {
  let zustand = saat >>> 0;
  return () => {
    zustand = (zustand + 0x6d2b79f5) >>> 0;
    let t = zustand;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** `anzahl` Einträge mit fester Saat, in der Reihenfolge der Eingabe zurück (Teilmischen nach Fisher–Yates über Indizes). */
export function ziehe<T>(eintraege: readonly T[], anzahl: number, saat: number): T[] {
  const naechste = zufall(saat);
  const index = eintraege.map((_, nr) => nr);
  const n = Math.min(anzahl, index.length);
  for (let i = 0; i < n; i += 1) {
    const j = i + Math.floor(naechste() * (index.length - i));
    [index[i], index[j]] = [index[j]!, index[i]!];
  }
  return index.slice(0, n).sort((a, b) => a - b).map((nr) => eintraege[nr]!);
}

/** Zelle einer Markdown-Tabelle: ein `|` im Text wird maskiert, Umbrüche werden zu Leerzeichen. */
const zelleAus = (text: string): string => eineZeile(text).replace(/\\/g, "\\\\").replace(/\|/g, "\\|");
const zelleEin = (text: string): string => text.trim().replace(/\\\|/g, "|").replace(/\\\\/g, "\\");

/** Spalten einer Tabellenzeile; ein maskiertes `|` trennt nicht. */
function zellen(zeile: string): string[] {
  const innen = zeile.trim().replace(/^\|/, "").replace(/\|$/, "");
  const teile: string[] = [];
  let aktuell = "";
  for (let i = 0; i < innen.length; i += 1) {
    const zeichen = innen[i]!;
    if (zeichen === "\\" && (innen[i + 1] === "|" || innen[i + 1] === "\\")) {
      aktuell += zeichen + innen[i + 1];
      i += 1;
    } else if (zeichen === "|") {
      teile.push(aktuell);
      aktuell = "";
    } else aktuell += zeichen;
  }
  teile.push(aktuell);
  return teile.map(zelleEin);
}

const nummer = (index: number): string => String(index + 1).padStart(2, "0");

/** Die Bewertungsdatei: Kopf mit Saat und Stand, Bewertungsregel, Tabelle mit leerer Spalte „trägt (ja/nein)“. */
export function stichprobeMarkdown(alle: readonly Zitat[], saat: number = STICHPROBE_SAAT, groesse: number = STICHPROBE_GROESSE): string {
  if (alle.length < groesse) throw new Error(`Nur ${alle.length} verschiedene Zitate im Messlauf; die Stichprobe braucht ${groesse}.`);
  const stichprobe = ziehe(alle, groesse, saat);
  const pruefung = ziehe(stichprobe.map((_, index) => nummer(index)), PRUEFUNG_MENSCH, saat + 1);
  const zeilen = stichprobe.map((zitat, index) => `| ${nummer(index)} | ${zelleAus(zitat.frage)} | ${zelleAus(zitat.quelle)} | ${zelleAus(zitat.abschnitt)} | ${zelleAus(zitat.aussage)} |  |`);
  return [
    "# T4 Zitatgenauigkeit — Stichprobe zur Bewertung (Ticket #773)",
    "",
    "Erzeugt mit `bun run pilot:messlauf --stichprobe` aus den Zitaten des Messlaufs. Nur die letzte Spalte wird ausgefüllt; ohne Saat-Wechsel ergibt der Befehl dieselbe Auswahl. Verfahren: `docs/SUCHE-UND-RAG-PILOT.md` §6 (T4) und 7.5.",
    "",
    `- Saat: ${saat}`,
    `- Stichprobe: ${stichprobe.length} von ${alle.length} verschiedenen Zitaten`,
    `- Stand der Zitate: ${zitateStand(alle)}`,
    `- Prüfung durch einen Menschen (${PRUEFUNG_MENSCH} davon, feste Auswahl): Nr ${pruefung.join(", ")}`,
    "",
    "Bewertung: `ja` = Quelle und Abschnitt tragen die zitierte Aussage (die Aussage steht dort und beantwortet, was die Frage meint, nicht nur ein Stichwort); `nein` = sie tragen sie nicht. Jede andere Eintragung ist ungültig. Bewertet der Agent Max, geprüft ein Mensch.",
    "",
    "| Nr | Frage | Quelle | Abschnitt | Zitierte Aussage | trägt (ja/nein) |",
    "| --- | --- | --- | --- | --- | --- |",
    ...zeilen,
    "",
    "## Prüfung durch einen Menschen",
    "",
    "Geprüft von: –",
    "",
    "Abweichungen zur Bewertung: –",
    "",
  ].join("\n");
}

export interface Bewertungseintrag {
  nr: string;
  /** `null`: noch nicht bewertet (Zelle leer). */
  wert: "ja" | "nein" | null;
  /** Die Zelle, wenn sie weder leer noch ja noch nein ist. */
  ungueltig?: string;
}

export interface Bewertung {
  saat: number | null;
  stand: string | null;
  eintraege: Bewertungseintrag[];
  /** Formfehler der Datei (doppelte Nr, falsche Spaltenzahl). */
  formfehler: string[];
}

/** Liest die Bewertungsdatei. Zeilen sind die Tabellenzeilen mit einer Nr aus Ziffern in der ersten Spalte. */
export function leseBewertung(markdown: string): Bewertung {
  const feld = (name: string) => new RegExp(`^- ${name}: (.+)$`, "m").exec(markdown)?.[1]?.trim() ?? null;
  const saat = feld("Saat");
  const eintraege: Bewertungseintrag[] = [];
  const formfehler: string[] = [];
  const gesehen = new Set<string>();
  for (const zeile of markdown.split("\n")) {
    if (!/^\|\s*\d+\s*\|/.test(zeile)) continue;
    const spalten = zellen(zeile);
    const nr = spalten[0]!;
    if (spalten.length !== 6) {
      formfehler.push(`Zeile ${nr}: ${spalten.length} statt 6 Spalten`);
      continue;
    }
    if (gesehen.has(nr)) formfehler.push(`Nr ${nr} steht mehrfach`);
    gesehen.add(nr);
    const roh = spalten[5]!;
    const wert = roh.toLowerCase();
    eintraege.push(wert === "" ? { nr, wert: null } : wert === "ja" || wert === "nein" ? { nr, wert } : { nr, wert: null, ungueltig: roh });
  }
  return { saat: saat !== null && /^\d+$/.test(saat) ? Number(saat) : null, stand: feld("Stand der Zitate"), eintraege, formfehler };
}

/** Hat jemand schon eine Zeile bewertet? Der Befehl `--stichprobe` überschreibt solche Dateien nicht. */
export const istBewertet = (markdown: string): boolean => leseBewertung(markdown).eintraege.some((eintrag) => eintrag.wert !== null || eintrag.ungueltig !== undefined);

export interface T4Befund {
  messwert: string;
  status: Status;
  /** Bewertete Zitate (Läufe der Zeile). */
  bewertet: number;
  /** Die Messung ist ungültig (Exit 2): ungültige Einträge, Formfehler der Datei oder eine Bewertung zu einer anderen Stichprobe. */
  ungueltig: boolean;
  hinweise: string[];
}

const kommazahl = (wert: number): string => wert.toFixed(2).replace(".", ",");

/**
 * T4 aus der Bewertungsdatei. `bewertung` ist `null`, wenn die Datei fehlt. `aktuellerStand`: Kennung der Zitate dieses Laufs
 * (nur bei vollständigem Referenzsatz gesetzt); weicht sie von der Datei ab, gilt eine vollständige Bewertung nicht mehr.
 * Unbewertet oder unvollständig heißt „nicht messbar“ (kein Fehler); Ungültiges wird gemeldet und zählt nicht still.
 */
export function werteT4(bewertung: Bewertung | null, geliefert: number, aktuellerStand: string | null = null, groesse: number = STICHPROBE_GROESSE): T4Befund {
  const nichtMessbar = (grund: string, bewertet: number, ungueltig = false, hinweise: string[] = []): T4Befund => ({ messwert: `– (${geliefert} Zitate geliefert)`, status: `nicht messbar — ${grund}`, bewertet, ungueltig, hinweise });
  if (bewertung === null) return nichtMessbar(`Bewertung fehlt (0/${groesse} bewertet)`, 0);
  const gueltig = bewertung.eintraege.filter((eintrag) => eintrag.wert !== null);
  const falsch = bewertung.eintraege.filter((eintrag) => eintrag.ungueltig !== undefined);
  if (falsch.length > 0) {
    const nummern = falsch.map((eintrag) => eintrag.nr).join(", ");
    return nichtMessbar(`Bewertung ungültig (${falsch.length} Einträge weder ja noch nein: Nr ${nummern})`, gueltig.length, true, [`T4: Bewertungsdatei enthält ${falsch.length} ungültige Einträge (weder ja noch nein) in Nr ${nummern}; sie zählen nicht.`]);
  }
  if (bewertung.formfehler.length > 0 || (bewertung.eintraege.length > 0 && bewertung.eintraege.length !== groesse)) {
    const fehler = [...bewertung.formfehler, ...(bewertung.eintraege.length !== groesse && bewertung.eintraege.length > 0 ? [`${bewertung.eintraege.length} Zeilen statt ${groesse}`] : [])];
    return nichtMessbar(`Bewertungsdatei fehlerhaft (${fehler.join("; ")})`, gueltig.length, true, [`T4: Bewertungsdatei fehlerhaft: ${fehler.join("; ")}.`]);
  }
  if (gueltig.length < groesse) {
    const hinweise = aktuellerStand !== null && bewertung.stand !== aktuellerStand ? ["T4: Die Stichprobe passt nicht mehr zu den Zitaten dieses Laufs (Stand weicht ab); neu ziehen mit `bun run pilot:messlauf --stichprobe`."] : [];
    return nichtMessbar(`Bewertung fehlt (${gueltig.length}/${groesse} bewertet)`, gueltig.length, false, hinweise);
  }
  if (aktuellerStand !== null && bewertung.stand !== aktuellerStand) {
    return nichtMessbar("Stichprobe veraltet (die Zitate des Laufs weichen von der Bewertung ab; neu ziehen und neu bewerten)", gueltig.length, true, ["T4: Die Bewertung gehört zu anderen Zitaten als dieser Lauf; neu ziehen mit `bun run pilot:messlauf --stichprobe` und neu bewerten."]);
  }
  const ja = gueltig.filter((eintrag) => eintrag.wert === "ja").length;
  return {
    messwert: `${kommazahl(ja / groesse)} (${ja}/${groesse} Zitate)`,
    // Ganzzahlvergleich: 45/50 ist genau 0,90 und besteht, ohne Rundungsfehler.
    status: ja * 10 >= 9 * groesse ? "bestanden" : "nicht bestanden",
    bewertet: groesse,
    ungueltig: false,
    hinweise: [],
  };
}
