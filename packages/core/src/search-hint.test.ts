import { describe, expect, test } from "bun:test";
import { isKeywordSearchHintText, isQuestionLike, keywordSearchHint, KEYWORD_SEARCH_HINT, KEYWORD_SEARCH_HINTS, retiredSearchHint } from "./search-hint";

/** Ticket #821, test marker @t821: when does a search input count as a question, and what is the hint. */
describe("isQuestionLike @t821", () => {
  test("a question mark makes it question-like, even for one word", () => {
    expect(isQuestionLike("Bahnfahrt?")).toBe(true);
    expect(isQuestionLike("Wer bezahlt meine Bahnfahrt zum Kunden?")).toBe(true);
  });

  test("more than 3 words make it question-like, 1 to 3 words do not", () => {
    expect(isQuestionLike("Fahrkarten")).toBe(false);
    expect(isQuestionLike("Fahrkarten Dienstreisen")).toBe(false);
    expect(isQuestionLike("alpha beta gamma")).toBe(false);
    expect(isQuestionLike("alpha beta gamma delta")).toBe(true);
  });

  test("words are split at any whitespace; extra spaces and empty input do not count", () => {
    expect(isQuestionLike("  alpha   beta\tgamma  ")).toBe(false);
    expect(isQuestionLike("alpha\nbeta  gamma\tdelta")).toBe(true);
    expect(isQuestionLike("")).toBe(false);
    expect(isQuestionLike("   ")).toBe(false);
  });
});

describe("keywordSearchHint @t821", () => {
  test("the texts are the ones of the ticket", () => {
    expect(KEYWORD_SEARCH_HINTS.de).toBe("Mit Stichwörtern suchen (2–3 Wörter, keine ganze Frage)");
    expect(KEYWORD_SEARCH_HINTS.en).toBe("Search with keywords (2–3 words, not a full question)");
    expect(KEYWORD_SEARCH_HINT).toBe(KEYWORD_SEARCH_HINTS.de);
  });

  test("0 hits and a question: the hint; hits or keywords: none", () => {
    expect(keywordSearchHint("Wer bezahlt meine Bahnfahrt zum Kunden?", 0)).toBe(KEYWORD_SEARCH_HINT);
    expect(keywordSearchHint("Wer bezahlt meine Bahnfahrt zum Kunden?", 1)).toBeUndefined();
    expect(keywordSearchHint("xyzqwv", 0)).toBeUndefined();
  });

  test("an existing hint is kept and the keyword hint is joined with \" · \"", () => {
    expect(keywordSearchHint("Wie geht das?", 0, "semantisch nicht verfügbar")).toBe(`semantisch nicht verfügbar · ${KEYWORD_SEARCH_HINT}`);
    expect(keywordSearchHint("xyzqwv", 0, "semantisch nicht verfügbar")).toBeUndefined();
    expect(keywordSearchHint("Wie geht das?", 2, "semantisch nicht verfügbar")).toBeUndefined();
  });
});

/** Ticket #1367, test marker @t1367: the hint for maps left out as overdue. */
describe("retiredSearchHint, isKeywordSearchHintText @t1367", () => {
  test("singular, plural, none", () => {
    expect(retiredSearchHint(1)).toBe("1 passende Karte ist überfällig oder veraltet (includeStale: true)");
    expect(retiredSearchHint(3)).toBe("3 passende Karten sind überfällig oder veraltet (includeStale: true)");
    expect(retiredSearchHint(0)).toBeUndefined();
  });

  test("keyword hints are recognised alone and joined; others are not", () => {
    expect(isKeywordSearchHintText(retiredSearchHint(2)!)).toBe(true);
    expect(isKeywordSearchHintText(`${retiredSearchHint(1)!} · ${KEYWORD_SEARCH_HINT}`)).toBe(true);
    expect(isKeywordSearchHintText(KEYWORD_SEARCH_HINT)).toBe(true);
    expect(isKeywordSearchHintText(`semantisch nicht verfügbar · ${retiredSearchHint(1)!}`)).toBe(false);
    expect(isKeywordSearchHintText("irgendein Hinweis")).toBe(false);
  });
});
