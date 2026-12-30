import { describe, expect, test } from "bun:test";
import { lesestandExclusion } from "./knowledge-lesestand";
import { hashWikiBody } from "./wiki-verification";

const BODY = "# Karte\n\nText\n";
const NOW = new Date("2026-06-15T12:00:00Z");

/** A released card; `fields` are added to the frontmatter, `release` replaces the release lines. */
const card = (fields: string[] = [], release = ["freigabe: freigegeben", `freigegeben_hash: ${hashWikiBody(BODY)}`]) => `---\n${[...release, ...fields].join("\n")}\n---\n${BODY}`;
const reason = (markdown: string, now = NOW) => lesestandExclusion(markdown, now);

describe("lesestandExclusion", () => {
  test("a released card without further fields is in", () => {
    expect(reason(card())).toBeNull();
  });

  test("release: only freigegeben with a hash of the text as it is now", () => {
    expect(reason(BODY)).toBe("nicht_freigegeben");
    expect(reason(card([], ["freigabe: zur-freigabe", `freigegeben_hash: ${hashWikiBody(BODY)}`]))).toBe("nicht_freigegeben");
    // The rule for existing maps (status and verified without freigabe) is not enough here.
    expect(reason(card(["status: bestätigt", "verified:", `  - { by: Max, at: "2026-06-01", content_hash: "${hashWikiBody(BODY)}" }`], []))).toBe("nicht_freigegeben");
    expect(reason(card([], ["freigabe: freigegeben"]))).toBe("freigabe_ohne_hash");
    expect(reason(`${card()}Nachtrag\n`)).toBe("text_geaendert");
    expect(reason("---\nfreigabe: [\n---\n# X\n")).toBe("nicht_freigegeben");
  });

  test("author and reviewer being the same is no reason", () => {
    expect(reason(card(["autor: Ida", "freigegeben_von: Ida"]))).toBeNull();
  });

  test.each(["neu", "bestätigt", "unbestätigt", "stable", "active", "Bestätigt"])("status %s is in", (status) => {
    expect(reason(card([`status: ${status}`]))).toBeNull();
  });

  test.each(["draft", "deprecated", "veraltet", "ersetzt", "verworfen", "Draft"])("status %s is out", (status) => {
    expect(reason(card([`status: ${status}`]))).toBe("status_ausgeschlossen");
  });

  test.each(["fertig", "[neu]", "true", "3", "constructor"])("unknown status %s is out", (status) => {
    expect(reason(card([`status: ${status}`]))).toBe("status_unbekannt");
  });

  test("superseded_by is out", () => {
    expect(reason(card(["superseded_by: Arbeit/Neu.md"]))).toBe("abgeloest");
    expect(reason(card(["superseded_by:"]))).toBeNull();
  });

  test.each(["2026-02-31", "morgen", "2026-6-1", "2027-01-01 vielleicht", "2027-01-01T25:00:00Z", "[2027-01-01]", "2027"])("unreadable date %s is out, in either field", (value) => {
    expect(reason(card([`review_by: ${value}`]))).toBe("datum_unlesbar");
    expect(reason(card([`stale_after: ${value}`]))).toBe("datum_unlesbar");
    expect(reason(card(["review_by: 2027-01-01", `stale_after: ${value}`]))).toBe("datum_unlesbar");
  });

  test("a plain date holds until the end of the day (UTC)", () => {
    const markdown = card(["review_by: 2026-06-15"]);
    expect(reason(markdown, new Date("2026-06-15T23:59:59.999Z"))).toBeNull();
    expect(reason(markdown, new Date("2026-06-16T00:00:00.000Z"))).toBe("abgelaufen");
  });

  test.each(["2026-06-15T12:00:00Z", "2026-06-15 12:00", "2026-06-15T14:00:00+02:00", "2026-06-15T12:00:00.000Z"])("a time %s expires exactly then", (value) => {
    const markdown = card([`review_by: "${value}"`]);
    expect(reason(markdown, new Date("2026-06-15T11:59:59.999Z"))).toBeNull();
    expect(reason(markdown, new Date("2026-06-15T12:00:00.000Z"))).toBe("abgelaufen");
  });

  test("review_by wins over stale_after; no field, no expiry", () => {
    expect(reason(card(["review_by: 2027-01-01", "stale_after: 2020-01-01"]))).toBeNull();
    expect(reason(card(["review_by: 2020-01-01", "stale_after: 2027-01-01"]))).toBe("abgelaufen");
    expect(reason(card(["stale_after: 2020-01-01"]))).toBe("abgelaufen");
    expect(reason(card(["review_by:", "stale_after:"]), new Date("2099-01-01T00:00:00Z"))).toBeNull();
  });
});
