// Prüfregel „keine Wortüberschneidung“ (SEMANTISCHE-SUCHE §5.1, §5.2.1, §5.2.2). Aus referenzsatz.test.ts herausgelöst (#815),
// damit der Trennungstest des R46-Satzes dieselbe Regel nutzt.
import type { Quelle, SemantischeFrage } from "./referenzsatz";

/** Wörter, die keine Überschneidung begründen (Funktionswörter, Fragewörter). */
export const STOPPWOERTER = new Set([
  "aber", "alle", "auch", "beim", "bekommen", "darf", "dass", "dein", "deine", "eine", "einem", "einen", "einer", "eines", "gibt", "habe", "haben",
  "hatte", "kann", "mein", "meine", "meinen", "muss", "nach", "oder", "sich", "sind", "über", "unter", "wann", "welche", "welchem", "welchen", "welcher",
  "wenn", "werden", "wird", "wie", "about", "does", "from", "have", "their", "there", "this", "that", "what", "when", "which", "with", "your",
]);

/** Inhaltswörter: klein, NFC, ab vier Buchstaben, ohne Zahlen und Stoppwörter. */
export const inhaltsWoerter = (text: string): string[] =>
  (text.normalize("NFC").toLowerCase().match(/\p{L}+/gu) ?? []).filter((wort) => wort.length >= 4 && !STOPPWOERTER.has(wort));

/** Zwei Wörter überschneiden sich, wenn sie gleich sind, einen Anfang von 5 Zeichen teilen oder eines das andere enthält. */
export const ueberschneiden = (a: string, b: string): boolean =>
  a === b || (a.length >= 5 && b.length >= 5 && a.slice(0, 5) === b.slice(0, 5)) || (Math.min(a.length, b.length) >= 5 && (a.includes(b) || b.includes(a)));

export const quellenWoerter = (entry: Quelle): string[] =>
  inhaltsWoerter([entry.titel, entry.datei.replace(/\.md$/, "").replace(/-/g, " "), ...entry.abschnitte.flatMap((abschnitt) => [abschnitt.titel, abschnitt.text])].join(" "));

export const ueberschneidung = (frage: SemantischeFrage, quellen: readonly Quelle[]): string[] => {
  const woerter = quellen.flatMap(quellenWoerter);
  return inhaltsWoerter(frage.frage).filter((wort) => woerter.some((andere) => ueberschneiden(wort, andere)));
};

