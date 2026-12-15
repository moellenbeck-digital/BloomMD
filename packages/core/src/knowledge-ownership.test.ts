import { describe, expect, test } from "bun:test";
import {
  applyKnowledgeFrontmatter,
  checkKnowledgeOwnership,
  effectiveReviewBy,
  isKnowledgeMap,
  KnowledgeInputError,
  knowledgeLifecycle,
  parseKnowledgeFrontmatterInput,
  readKnowledgeFrontmatter,
} from "./knowledge";
import { inTeamBereich, knowledgeOwnershipFindings, lintWorkspace } from "./workspace-lint";

const map = (fields: string[]) => `---\n${fields.join("\n")}\n---\n\n# Titel\n`;

describe("owner and review_by: reading", () => {
  test("owner and review_by are read; stale_after stays as written", () => {
    const frontmatter = readKnowledgeFrontmatter(map(['owner: "dev-team-coder"', 'review_by: "2027-01-31"', 'stale_after: "2026-12-01"']));
    expect(frontmatter).toEqual(expect.objectContaining({ owner: "dev-team-coder", review_by: "2027-01-31", stale_after: "2026-12-01" }));
  });

  test("review_by wins over stale_after; without it stale_after is the review date", () => {
    expect(effectiveReviewBy(readKnowledgeFrontmatter(map(['review_by: "2027-01-31"', 'stale_after: "2026-12-01"'])))).toBe("2027-01-31");
    expect(effectiveReviewBy(readKnowledgeFrontmatter(map(['stale_after: "2026-12-01"'])))).toBe("2026-12-01");
    expect(effectiveReviewBy(readKnowledgeFrontmatter(map(['title: "x"'])))).toBeUndefined();
  });

  test("the lifecycle shows the effective review_by, stale_after and owner; expiry follows review_by", () => {
    const both = knowledgeLifecycle(readKnowledgeFrontmatter(map(['owner: "coder"', 'review_by: "2027-01-31"', 'stale_after: "2026-12-01"'])), "2026-12-04");
    expect(both).toEqual({ owner: "coder", stale_after: "2026-12-01", review_by: "2027-01-31", expired: false });
    const alias = knowledgeLifecycle(readKnowledgeFrontmatter(map(['stale_after: "2026-12-01"'])), "2026-12-04");
    expect(alias).toEqual({ stale_after: "2026-12-01", review_by: "2026-12-01", expired: true });
    expect(knowledgeLifecycle(readKnowledgeFrontmatter(map(['review_by: "2026-12-04"'])), "2026-12-04").expired).toBe(false);
  });
});

describe("owner and review_by: writing", () => {
  test("parse: owner is one non-empty line, review_by a real date, not together with stale_after", () => {
    expect(parseKnowledgeFrontmatterInput({ owner: "  dev-team\ncoder ", review_by: "2027-02-28" })).toEqual({ owner: "dev-team coder", review_by: "2027-02-28" });
    expect(() => parseKnowledgeFrontmatterInput({ owner: "  " })).toThrow(KnowledgeInputError);
    expect(() => parseKnowledgeFrontmatterInput({ owner: 3 })).toThrow(/owner must be a string/);
    expect(() => parseKnowledgeFrontmatterInput({ owner: "x".repeat(121) })).toThrow(/too long/);
    expect(() => parseKnowledgeFrontmatterInput({ review_by: "2027-02-30" })).toThrow(/real date/);
    expect(() => parseKnowledgeFrontmatterInput({ review_by: "morgen" })).toThrow(/real date/);
    expect(() => parseKnowledgeFrontmatterInput({ review_by: "2027-02-28", stale_after: "2027-02-27" })).toThrow(/not both/);
  });

  test("review_by replaces stale_after in the map; owner is set in place; other lines stay", () => {
    const before = map(["type: learning", 'status: "neu"', 'stale_after: "2026-12-01"', 'owner: "alt"', "tags: [a]"]);
    const { markdown, fields } = applyKnowledgeFrontmatter(before, { owner: "neu", review_by: "2027-03-01" });
    expect(fields).toEqual(["owner", "review_by", "stale_after"]);
    expect(markdown).not.toContain("stale_after");
    expect(markdown).toContain('owner: "neu"');
    expect(markdown).toContain('review_by: "2027-03-01"');
    expect(markdown).toContain("tags: [a]");
    expect(markdown.match(/^owner:/gm)).toHaveLength(1);
  });

  test("review_by on a map without stale_after reports only review_by", () => {
    const { markdown, fields } = applyKnowledgeFrontmatter(map(['status: "neu"']), { review_by: "2027-03-01" });
    expect(fields).toEqual(["review_by"]);
    expect(markdown).toContain('review_by: "2027-03-01"');
  });
});

describe("owner and review_by: knowledge map and check", () => {
  test("a knowledge map has type learning or at least one trust field", () => {
    expect(isKnowledgeMap(map(["type: learning"]))).toBe(true);
    for (const field of ['status: "neu"', 'stale_after: "2027-01-01"', 'review_by: "2027-01-01"', 'owner: "x"', "verified: []"]) {
      expect(isKnowledgeMap(map([field]))).toBe(true);
    }
    expect(isKnowledgeMap(map(['title: "x"', "tags: [a]", "type: concept"]))).toBe(false);
    expect(isKnowledgeMap("# Ohne Frontmatter\n")).toBe(false);
  });

  test("owner: missing, invalid (empty, not text, several lines) or ok", () => {
    const owner = (line: string[]) => checkKnowledgeOwnership(map(["type: learning", ...line])).owner;
    expect(owner([])).toBe("missing");
    expect(owner(['owner: "coder"'])).toBe("ok");
    expect(owner(['owner: ""'])).toBe("invalid");
    expect(owner(["owner: 42"])).toBe("invalid");
    expect(owner(["owner: [a, b]"])).toBe("invalid");
    expect(owner(["owner: |", "  eins", "  zwei"])).toBe("invalid");
  });

  test("review_by: missing, invalid or ok; stale_after counts as review_by", () => {
    const check = (lines: string[]) => checkKnowledgeOwnership(map(["type: learning", ...lines]));
    expect(check([]).reviewBy).toBe("missing");
    expect(check(['review_by: "2027-01-31"']).reviewBy).toBe("ok");
    expect(check(['review_by: "2027-02-30"']).reviewBy).toBe("invalid");
    expect(check(['review_by: "2027-01-31T10:00:00Z"']).reviewBy).toBe("invalid");
    expect(check(["review_by: 20270131"]).reviewBy).toBe("invalid");
    expect(check(['stale_after: "2026-12-01"']).reviewBy).toBe("ok");
    expect(check(['stale_after: "bald"']).reviewBy).toBe("invalid");
    // review_by wins, so an invalid stale_after behind a valid review_by is no finding of its own.
    expect(check(['review_by: "2027-01-31"', 'stale_after: "bald"']).reviewBy).toBe("ok");
  });

  test("both fields that differ are a conflict; equal ones are not", () => {
    expect(checkKnowledgeOwnership(map(['review_by: "2027-01-31"', 'stale_after: "2026-12-01"'])).conflict).toEqual({ review_by: "2027-01-31", stale_after: "2026-12-01" });
    expect(checkKnowledgeOwnership(map(['review_by: "2027-01-31"', 'stale_after: "2027-01-31"'])).conflict).toBeUndefined();
    expect(checkKnowledgeOwnership(map(['review_by: "2027-01-31"'])).conflict).toBeUndefined();
  });
});

describe("owner and review_by: lint severity", () => {
  const files = [
    { path: "team/gueltig.md", markdown: map(["type: learning", 'owner: "coder"', 'review_by: "2027-01-31"']) },
    { path: "team/ohne-owner.md", markdown: map(["type: learning", 'review_by: "2027-01-31"']) },
    { path: "team/falsches-datum.md", markdown: map(["type: learning", 'owner: "coder"', 'review_by: "2027-02-30"']) },
    { path: "team/nur-stale-after.md", markdown: map(["type: learning", 'owner: "coder"', 'stale_after: "2026-12-01"']) },
    { path: "team/nichts.md", markdown: map(["type: learning"]) },
    { path: "teamwork/ausserhalb.md", markdown: map(["type: learning", 'review_by: "2027-01-31"']) },
    { path: "notizen/status-ohne-owner.md", markdown: map(['status: "neu"', 'review_by: "2027-01-31"']) },
    { path: "notizen/gewoehnlich.md", markdown: "# Gewöhnliche Notiz\n" },
  ];
  const summary = (teamBereich?: string[]) => knowledgeOwnershipFindings(files, teamBereich).map((finding) => `${finding.severity} ${finding.code} ${finding.path}`);

  test("inside the team area a missing or invalid owner/review_by is an error", () => {
    expect(summary(["team"])).toEqual([
      "error knowledge-missing-owner team/ohne-owner.md",
      "error knowledge-invalid-review-by team/falsches-datum.md",
      "error knowledge-missing-owner team/nichts.md",
      "error knowledge-missing-review-by team/nichts.md",
      "info knowledge-missing-owner teamwork/ausserhalb.md",
      "info knowledge-missing-owner notizen/status-ohne-owner.md",
    ]);
  });

  test("without a team area (the default) the same cases are only infos", () => {
    const result = summary();
    expect(result).toHaveLength(6);
    expect(result.every((line) => line.startsWith("info "))).toBe(true);
    expect(summary([])).toEqual(result);
  });

  test("a folder matches whole path segments, with or without ./ and trailing slash", () => {
    expect(inTeamBereich("team/a.md", ["team"])).toBe(true);
    expect(inTeamBereich("team/sub/a.md", ["./team/"])).toBe(true);
    expect(inTeamBereich("teamwork/a.md", ["team"])).toBe(false);
    expect(inTeamBereich("a.md", ["team"])).toBe(false);
    expect(inTeamBereich("a.md", ["."])).toBe(true);
  });

  test("a learning with only stale_after gets no review_by finding", () => {
    expect(summary(["team"]).some((line) => line.includes("nur-stale-after"))).toBe(false);
  });

  test("a conflict is a warning, in and outside the team area", () => {
    const conflict = [{ path: "x/k.md", markdown: map(["type: learning", 'owner: "c"', 'review_by: "2027-01-31"', 'stale_after: "2026-12-01"']) }];
    expect(knowledgeOwnershipFindings(conflict, ["x"]).map((f) => [f.code, f.severity])).toEqual([["knowledge-review-by-conflict", "warning"]]);
    expect(knowledgeOwnershipFindings(conflict).map((f) => [f.code, f.severity])).toEqual([["knowledge-review-by-conflict", "warning"]]);
  });

  test("lintWorkspace carries the findings; the summary counts them and errors need the team area", () => {
    const withArea = lintWorkspace(files, { teamBereich: ["team"] });
    expect(withArea.summary).toEqual(expect.objectContaining({ errors: 4, infos: 2 }));
    const without = lintWorkspace(files);
    expect(without.summary).toEqual(expect.objectContaining({ errors: 0, warnings: 0, infos: 6 }));
  });
});
