/**
 * Hint for keyword searches that found nothing although the input was written as a question (#821, E11: the pilot runs
 * lexically only). The check is central so the CLI, the MCP tool and the app agree on what a "question" is.
 */

/** Words above which an input counts as a sentence rather than keywords. */
export const QUESTION_LIKE_MAX_WORDS = 3;

/** The hint text per language. CLI and MCP answer with the German text (like `semantisch nicht verfügbar`), the app picks by locale. */
export const KEYWORD_SEARCH_HINTS = {
  de: "Mit Stichwörtern suchen (2–3 Wörter, keine ganze Frage)",
  en: "Search with keywords (2–3 words, not a full question)",
} as const;

export type KeywordSearchHintLocale = keyof typeof KEYWORD_SEARCH_HINTS;

export const KEYWORD_SEARCH_HINT = KEYWORD_SEARCH_HINTS.de;

/** True when the input contains a "?" or has more than 3 words (split at whitespace). Empty input is not question-like. */
export function isQuestionLike(query: string): boolean {
  if (query.includes("?")) return true;
  const words = query.trim().split(/\s+/).filter(Boolean);
  return words.length > QUESTION_LIKE_MAX_WORDS;
}

/**
 * The hint for an answer: set only for 0 hits and a question-like query. An existing hint (e.g. `semantisch nicht verfügbar`)
 * is kept and the keyword hint is appended with " · ". Otherwise undefined: the answer stays as it is.
 */
export function keywordSearchHint(query: string, hitCount: number, existing?: string): string | undefined {
  if (hitCount > 0 || !isQuestionLike(query)) return undefined;
  return existing ? `${existing} · ${KEYWORD_SEARCH_HINT}` : KEYWORD_SEARCH_HINT;
}

/**
 * #1367: the hint for maps that match the query and the filters but are left out only because they are expired or retired
 * (status veraltet/ersetzt/verworfen) while `includeStale` is not set. Only maps the caller may read are counted. Only the number
 * leaves — no path, no title.
 */
export function retiredSearchHint(count: number): string | undefined {
  if (!Number.isFinite(count) || count < 1) return undefined;
  return count === 1
    ? "1 passende Karte ist überfällig oder veraltet (includeStale: true)"
    : `${count} passende Karten sind überfällig oder veraltet (includeStale: true)`;
}

const RETIRED_SEARCH_HINT = /^(?:1 passende Karte ist|[1-9]\d* passende Karten sind) überfällig oder veraltet \(includeStale: true\)$/;

/**
 * True when every part (split at " · ") of a hint is one the keyword search itself gives: the hint for a question without hits (#821)
 * or the one for maps left out as overdue (#1367). `semantisch nicht verfügbar` and the like are not.
 */
export function isKeywordSearchHintText(hint: string): boolean {
  return hint.split(" · ").every((part) => part === KEYWORD_SEARCH_HINT || RETIRED_SEARCH_HINT.test(part));
}
