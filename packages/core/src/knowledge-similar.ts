/**
 * Similar maps for a keyword search that found nothing.
 *
 * The keyword search wants every word of the query literally in the map. "Bestätigungsmail" therefore misses
 * "Bestätigungs-E-Mail", and a whole question never hits. This is the second look for exactly that case: it ignores
 * filler words, hyphens, umlauts and word endings, and ranks the maps by how much of the query they cover.
 *
 * It never replaces the search: the result is a suggestion ("this map may be meant"), kept apart from the hits.
 * Pure: the caller passes only maps the actor may read, so neither the result nor the word weights show anything else.
 */

export interface SimilarMapInput {
  path: string;
  title: string;
  markdown: string;
}

export interface SimilarMap {
  path: string;
  title: string;
  /** The words of the query (as typed, lower-cased) that the map covers. */
  matched: string[];
}

export const SIMILAR_MAPS_LIMIT = 3;

/** How much of the weighted query a map has to reach to be suggested; a word in the title counts double. */
const MIN_SCORE = 0.3;

const FILLER = new Set(
  ("der die das den dem des ein eine einen einem einer eines und oder aber ist sind war wird werden wie was wer wen wem wo wann warum wieso welche welcher welches " +
    "ich du er sie es wir ihr mir mich dir dich uns euch man mein meine meinen meiner meinem unser unsere unseren kein keine nicht nur auch noch schon mal bitte denn dann " +
    "für mit von vom zum zur zu im in ins am an auf aus bei bis nach über unter um ohne durch gegen vor kann kannst können könnt muss müssen darf dürfen soll sollen will wollen " +
    "habe hab hat haben hatte hatten gibt gibts geht machen macht mach tun wenn weil dass ob so da hier jetzt " +
    "als alle alles dann damit dazu danach dieser diese dieses eigentlich einfach etwas ganz gar gerade gern heute immer irgendwo mehr nix nichts schon sehr sein seine seinen seit statt wieder " +
    "the a an and or is are was be to of in on at for with from by my your our we you it this that how what who when where why which can do does not no if")
    .split(" ")
    .map(fold),
);

/** Lower case, umlauts and accents without their marks, `ß` as `ss`. */
function fold(value: string): string {
  return value.toLowerCase().replace(/ß/g, "ss").normalize("NFD").replace(/\p{M}/gu, "");
}

/** The words of a text; a hyphenated word counts joined and in its parts ("E-Mail": `email`, `mail`). */
function words(text: string): Set<string> {
  const found = new Set<string>();
  for (const [token] of fold(text).matchAll(/[\p{L}\p{N}]+(?:-[\p{L}\p{N}]+)*/gu)) {
    const parts = token.split("-");
    for (const word of [parts.join(""), ...parts]) if (word.length >= 3) found.add(word);
  }
  return found;
}

/**
 * How much of two words is the same (0 to 1): one contains the other, or both share a long beginning
 * ("kündigen", "Kündigung"). "Mail" is only a small part of "Bestätigungsmail" and counts little.
 */
function overlap(a: string, b: string): number {
  if (a === b) return 1;
  const [shorter, longer] = a.length < b.length ? [a, b] : [b, a];
  if (shorter.length >= 4 && longer.includes(shorter)) return shorter.length / longer.length;
  let shared = 0;
  while (shared < shorter.length && a[shared] === b[shared]) shared += 1;
  return shared >= 5 && shared >= longer.length * 0.6 ? shared / longer.length : 0;
}

/** The maps that cover the query best, best first; empty when none covers enough of it. */
export function similarMaps(query: string, maps: SimilarMapInput[], limit: number = SIMILAR_MAPS_LIMIT): SimilarMap[] {
  return rankMaps(query, maps)
    .filter(({ score }) => score >= MIN_SCORE)
    .slice(0, limit)
    .map(({ map, matched }) => ({ path: map.path, title: map.title, matched }));
}

/** All maps by how well they fit the query, best first; empty when the query has filler words only. */
export function rankMaps<T extends SimilarMapInput>(query: string, maps: T[]): Array<{ map: T; matched: string[]; score: number }> {
  const terms = [...new Set((query.toLowerCase().match(/[\p{L}\p{N}]+(?:-[\p{L}\p{N}]+)*/gu) ?? []))]
    .map((typed) => ({ typed, word: fold(typed).replace(/-/g, "") }))
    .filter(({ word }) => word.length >= 3 && !FILLER.has(word));
  if (terms.length === 0) return [];

  const indexed = maps.map((map) => {
    const title = words(map.title);
    const body = words(map.markdown.replace(/<!--[\s\S]*?-->/g, " "));
    const strength = terms.map(({ word }): number => {
      const best = (candidates: Set<string>) => (candidates.has(word) ? 1 : Math.max(0, ...[...candidates].map((other) => overlap(word, other))));
      return Math.max(2 * best(title), best(body));
    });
    return { map, strength };
  });

  // A word that many maps have says little about which one is meant; a word no map has says only that something is missing.
  const weight = terms.map((_, index) => {
    const known = indexed.filter(({ strength }) => strength[index]! > 0).length;
    return known === 0 ? 0.5 : Math.log(1 + maps.length / known);
  });
  const total = weight.reduce((sum, value) => sum + value, 0);

  return indexed
    .map(({ map, strength }) => ({
      map,
      matched: terms.filter((_, index) => strength[index]! > 0).map(({ typed }) => typed),
      score: strength.reduce((sum, value, index) => sum + value * weight[index]!, 0) / total,
    }))
    .sort((a, b) => b.score - a.score || a.map.path.localeCompare(b.map.path));
}
