/** Ticket #596 — team areas: names, review periods, and the lint of `Team/<team>/`. */
import { describe, expect, test } from "bun:test";
import { isTeamName, isTeamTemplateId, knowledgeTemplate, readTeamReviewDays, TEAM_TEMPLATE_IDS, teamTemplateDays, templateFrontmatter } from "./knowledge-templates";
import { lintWorkspace, teamBereichFolders } from "./workspace-lint";

const doc = (fields: string[]) => `---\n${fields.join("\n")}\n---\n\n# Titel\n`;
const uebersicht = (extra: string[] = []) => doc(['type: "team-bereich"', 'owner: "ops"', 'review_by: "2027-12-05"', ...extra]);
const member = (template: string | null, extra: string[] = []) => doc([...(template ? [`template: "${template}"`] : []), 'owner: "ops"', 'review_by: "2027-06-01"', ...extra]);

describe("team names and review periods", () => {
  test("a team name is a-z, 0-9 and - only", () => {
    for (const ok of ["ops", "dev-team", "chief-of-staff", "team2"]) expect(isTeamName(ok)).toBe(true);
    for (const bad of ["", "Ops", "Ops/x", "..", "a/b", "a b", "ö", ".", "x".repeat(65)]) expect(isTeamName(bad)).toBe(false);
  });

  test("the four area templates and their default periods", () => {
    expect([...TEAM_TEMPLATE_IDS]).toEqual(["entscheidung", "runbook", "learning", "protokoll"]);
    expect(TEAM_TEMPLATE_IDS.map(teamTemplateDays)).toEqual([365, 180, 90, 365]);
    for (const id of TEAM_TEMPLATE_IDS) {
      expect(isTeamTemplateId(id)).toBe(true);
      expect(knowledgeTemplate(id)?.skeleton.length).toBeGreaterThan(0);
    }
    expect(isTeamTemplateId("meeting")).toBe(false);
  });

  test("the templates use the existing staleAfterDays mechanism", () => {
    expect(templateFrontmatter(knowledgeTemplate("runbook"), { date: "2026-12-05" })).toEqual({ type: "runbook", stale_after: "2027-06-03" });
    expect(templateFrontmatter(knowledgeTemplate("learning"), { date: "2026-12-05" })).toMatchObject({ type: "learning", status: "neu", stale_after: "2027-03-05" });
  });

  test("review_by_tage: known templates with whole days 1..3650, everything else is ignored", () => {
    expect(readTeamReviewDays(uebersicht(["review_by_tage: {runbook: 120, learning: 30}"]))).toEqual({ runbook: 120, learning: 30 });
    expect(readTeamReviewDays(uebersicht(["review_by_tage: {runbook: 0, entscheidung: 1.5, protokoll: x, unbekannt: 10, learning: 4000}"]))).toEqual({});
    expect(readTeamReviewDays(uebersicht(["review_by_tage: [1, 2]"]))).toEqual({});
    expect(readTeamReviewDays(uebersicht())).toEqual({});
  });
});

describe("lint: team-map-without-template", () => {
  const files = (extra: Array<{ path: string; markdown: string }> = []) => [
    { path: "Team/ops/Übersicht.md", markdown: uebersicht() },
    { path: "Team/ops/Vorlagen/Runbook.md", markdown: doc(['type: "team-vorlage"', 'template: "runbook"', 'owner: "ops"', 'review_by: "2027-06-01"']) },
    { path: "Team/ops/Vorlagen/Ohne.md", markdown: doc(['type: "team-vorlage"', 'owner: "ops"', 'review_by: "2027-06-01"']) },
    ...extra,
  ];
  const codes = (list: Parameters<typeof lintWorkspace>[0]) => lintWorkspace(list).findings.filter((finding) => finding.code === "team-map-without-template");

  test("a folder with an Übersicht of type team-bereich is a team area; the Übersicht and Vorlagen/ are exempt", () => {
    expect(teamBereichFolders(files())).toEqual(["Team/ops"]);
    expect(codes(files())).toEqual([]);
  });

  test("a map without template is an error, a conforming map is not", () => {
    const result = codes(files([
      { path: "Team/ops/Konform.md", markdown: member("runbook") },
      { path: "Team/ops/Ohne.md", markdown: member(null) },
      { path: "Team/ops/Unter/Tief.md", markdown: member("meeting") },
      { path: "Team/ops/Unter/Gut.md", markdown: member("protokoll") },
    ]));
    expect(result.map((finding) => [finding.path, finding.severity])).toEqual([["Team/ops/Ohne.md", "error"], ["Team/ops/Unter/Tief.md", "error"]]);
    expect(result[1]!.detail).toContain("steht: meeting");
  });

  test("a map without any frontmatter is a finding too", () => {
    expect(codes(files([{ path: "Team/ops/Plain.md", markdown: "# Plain\n" }])).map((finding) => finding.path)).toEqual(["Team/ops/Plain.md"]);
  });

  test("the W9-1 rules apply there as error without --team-bereich", () => {
    const result = lintWorkspace(files([{ path: "Team/ops/Konform.md", markdown: doc(['template: "runbook"', 'status: "neu"']) }])).findings;
    expect(result.filter((finding) => finding.path === "Team/ops/Konform.md").map((finding) => [finding.code, finding.severity])).toEqual([["knowledge-missing-owner", "error"], ["knowledge-missing-review-by", "error"]]);
  });

  test("maps outside Team/ and workspaces without an Übersicht get no new finding", () => {
    const outside = { path: "Notizen/Frei.md", markdown: member(null) };
    expect(codes([...files(), outside]).map((finding) => finding.path)).toEqual([]);
    expect(codes([{ path: "Team/ops/Ohne.md", markdown: member(null) }, outside])).toEqual([]);
    // a team folder does not turn a sibling team into a team area
    expect(codes([...files(), { path: "Team/andere/Ohne.md", markdown: member(null) }])).toEqual([]);
  });

  test("an Übersicht at the top, or one of another type, makes no team area", () => {
    expect(teamBereichFolders([{ path: "Übersicht.md", markdown: uebersicht() }])).toEqual([]);
    expect(teamBereichFolders([{ path: "Team/ops/Übersicht.md", markdown: doc(['type: "hub"']) }])).toEqual([]);
  });

  test("works in a nested vault path and with several teams", () => {
    const list = [
      { path: "wiki/Team/a/Übersicht.md", markdown: uebersicht() },
      { path: "wiki/Team/b/Übersicht.md", markdown: uebersicht() },
      { path: "wiki/Team/a/X.md", markdown: member(null) },
      { path: "wiki/Team/b/Y.md", markdown: member("learning") },
    ];
    expect(codes(list).map((finding) => finding.path)).toEqual(["wiki/Team/a/X.md"]);
  });
});
