/**
 * Rules of the "full questions with keyword search" measurement (pilot E11). Fixed and committed BEFORE the test questions
 * were written, and not changed afterwards: no tuning on the test set. Report: docs/PILOT-GANZE-FRAGEN.md.
 */

/** Variant (b): German and English function words (question words, articles, pronouns, prepositions, auxiliaries, filler verbs). */
export const STOPPWOERTER: ReadonlySet<string> = new Set(
  `aber alle allem allen aller alles als also am an andere anderen anderer auch auf aus bei beim bin bis bist bitte bzw
  da dabei dadurch dafür damit danach dann daran darauf darf darfst darüber das dass davon dazu dein deine deinem deinen deiner
  dem den denn der des dessen deshalb die dies diese diesem diesen dieser dieses dir doch dort du durch dürfen
  eigentlich ein eine einem einen einer eines einige er es etwa etwas euch euer eure
  für ganz geht gegen genau gerade gerne gewesen gibt gilt gelten
  habe haben habt hast hat hatte hatten hier hin hinter
  ich ihm ihn ihnen ihr ihre ihrem ihren ihrer im immer in ins ist
  ja jede jedem jeden jeder jedes jemand jetzt
  kann kannst kein keine keinem keinen keiner können könnte
  lang lange läuft liegt
  mache machen macht mal man manche mein meine meinem meinen meiner mich mir mit muss musst müssen möchte
  nach neben nicht nichts noch nun nur ob oder ohne
  sehr sein seine seinem seinen seiner seit selbst sich sie sind so solche soll sollen sollte sondern sonst später steht stehen
  über um und uns unser unsere unserem unseren unserer unter
  viel viele vom von vor
  während wann warum was weil welche welchem welchen welcher welches wem wen wenn wer werde werden werdet wes wessen
  weshalb wie wieder wieso will wir wird wirst wo woher wohin wollen wurde wurden
  zu zum zur zwar zwischen
  a about after all also am an and any are as at be been before being between but by can could did do does doing during each
  for from had has have having he her here hers him his how i if in into is it its just may me might more most must my
  no nor not of off on once only or other our out over own shall she should so some such than that the their them then there
  these they this those through to too under until up us very was we were what when where which while who whom why will with
  would you your`.split(/\s+/).filter(Boolean),
);

/** The words of a question without punctuation and function words, in their order and spelling, each once. */
export function inhaltswoerter(frage: string): string[] {
  const words = frage.split(/[\s?!.,;:()"'„“”‚‘’«»…]+/).filter(Boolean);
  const seen = new Set<string>();
  return words.filter((word) => {
    const key = word.toLowerCase();
    if (STOPPWOERTER.has(key) || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export const MAX_SUCHEN = 3;

/** (a): the question as typed. */
export const sucheRoh = (frage: string): string[] => [frage];

/** (b): one search with the remaining words. */
export function sucheOhneFuellwoerter(frage: string): string[] {
  const words = inhaltswoerter(frage);
  return words.length > 0 ? [words.join(" ")] : [];
}

/** (b2): (b), then the single words, longest first (ties: order in the question). Stops at the first search with a hit. */
export function sucheOhneFuellwoerterEinzeln(frage: string): string[] {
  const words = inhaltswoerter(frage);
  const single = [...words].sort((left, right) => right.length - left.length);
  return [...new Set([...sucheOhneFuellwoerter(frage), ...single])].slice(0, MAX_SUCHEN);
}

/** (c), part 1: how the agent forms its searches. The model gets this and the question, no sources, no results. */
export const ANWEISUNG_SUCHEN = `Die BloomMD-Suche ist eine Wortsuche: Jedes Wort der Eingabe muss in derselben Karte vorkommen. Teilwörter zählen, Groß-/Kleinschreibung ist egal. Sie kennt keine Synonyme und keine Beugung.

So wird aus einer Frage eine Suche:
1. Gib nie die Frage selbst ein. Keine Satzzeichen, keine Frage- oder Füllwörter.
2. Bilde bis zu 3 Suchen mit je 1 oder 2 Wörtern, in dieser Reihenfolge:
   - Suche 1: das Thema der Frage als Substantiv, so wie es als Überschrift oder Dokumenttitel stehen würde.
   - Suche 2: ein anderes einzelnes Fachwort für dasselbe Thema (Synonym, Behörden- oder Vertragsdeutsch; Englisch, wenn das Dokument englisch sein könnte).
   - Suche 3: ein einzelner kurzer Wortstamm (Teil eines zusammengesetzten Worts, ohne Endung, mindestens 5 Buchstaben).`;

/** (c), part 2: how the agent decides on the hits. */
export const ANWEISUNG_URTEIL = `Prüfe die Treffer in der Reihenfolge der Suchen.
3. Belege nur mit einem Treffer, dessen Auszug die Frage wirklich beantwortet. Ein passender Titel oder ein gemeinsames Wort reicht nicht.
4. Beantwortet kein Auszug die Frage, sage: „Ich habe keinen Beleg gefunden.“ Rate nicht. Behaupte auch nicht, dass es das Dokument nicht gibt: Du siehst nur deine Bereiche.`;
