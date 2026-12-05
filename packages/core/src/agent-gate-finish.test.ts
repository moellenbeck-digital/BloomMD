import { describe, expect, test } from "bun:test";
import { evaluateGateFinish, gateFinishSummary, parseNothingNew, type GateFinishChange } from "./agent-gate-finish";

const doc = (fields: Record<string, string>) => ["---", ...Object.entries(fields).map(([key, value]) => `${key}: ${value}`), "---", "# Titel", ""].join("\n");
const COMPLETE = doc({ type: "learning", owner: "coder", review_by: "2027-01-31", source: "Ticket 600" });
const change = (path: string, markdown: string | null, extra: Partial<GateFinishChange> = {}): GateFinishChange => ({ path, via: "written", access: "write", markdown, ...extra });

describe("evaluateGateFinish (#600)", () => {
  test("green: a changed knowledge map with owner, review_by and source", () => {
    expect(evaluateGateFinish({ started: true, changes: [change("A.md", COMPLETE)] })).toEqual({ ok: true, maps: [{ path: "A.md", via: "written", wissen: true }], findings: [], nothingNew: null });
  });

  test("without a start note nothing else is looked at", () => {
    const result = evaluateGateFinish({ started: false, changes: [change("A.md", COMPLETE)], nothingNew: "Grund" });
    expect(result).toMatchObject({ ok: false, maps: [], findings: [{ code: "kein_startvermerk" }], nothingNew: "Grund" });
  });

  test("kein_wissen without a knowledge map and without a valid reason; a reason makes it green", () => {
    expect(evaluateGateFinish({ started: true, changes: [] }).findings).toMatchObject([{ code: "kein_wissen" }]);
    expect(evaluateGateFinish({ started: true, changes: [change("N.md", "# Notiz\n")] })).toMatchObject({ ok: false, maps: [{ path: "N.md", wissen: false }] });
    expect(evaluateGateFinish({ started: true, changes: [], nothingNew: "  Grund  " })).toEqual({ ok: true, maps: [], findings: [], nothingNew: "Grund" });
    expect(evaluateGateFinish({ started: true, changes: [], nothingNew: "" }).findings[0]!.message).toContain("leer");
  });

  test("a field finding per missing or invalid field, with path, field and problem; a blank source is invalid", () => {
    const result = evaluateGateFinish({ started: true, changes: [change("A.md", doc({ status: "neu", owner: "''", review_by: "2027-02-30", source: "''" })), change("B.md", doc({ status: "neu" }))] });
    expect(result.findings.map((finding) => [finding.path, finding.field, finding.problem])).toEqual([
      ["A.md", "owner", "ungueltig"],
      ["A.md", "review_by", "ungueltig"],
      ["A.md", "source", "ungueltig"],
      ["B.md", "owner", "fehlt"],
      ["B.md", "review_by", "fehlt"],
      ["B.md", "source", "fehlt"],
    ]);
    expect(result.ok).toBe(false);
  });

  test("the newest entry of a path counts", () => {
    const result = evaluateGateFinish({ started: true, changes: [change("A.md", doc({ status: "neu" })), change("A.md", COMPLETE, { via: "proposed", access: "propose" })] });
    expect(result).toEqual({ ok: true, maps: [{ path: "A.md", via: "proposed", wissen: true }], findings: [], nothingNew: null });
  });

  test("rights: kein only counts and names nothing, read names the map; neither map is checked; propose is enough", () => {
    const result = evaluateGateFinish({ started: true, changes: [change("Geheim.md", COMPLETE, { access: "kein" }), change("Geheim2.md", COMPLETE, { access: "kein" }), change("Lesen.md", COMPLETE, { access: "read" }), change("Ok.md", COMPLETE, { access: "propose" })] });
    expect(result.maps).toEqual([{ path: "Ok.md", via: "written", wissen: true }]);
    expect(result.findings).toEqual([
      { code: "kein_recht", path: "Lesen.md", message: expect.any(String) },
      { code: "kein_recht", count: 2, message: expect.any(String) },
    ]);
    expect(JSON.stringify(result)).not.toContain("Geheim");
  });

  test("a map that cannot be read any more is not counted", () => {
    expect(evaluateGateFinish({ started: true, changes: [change("Weg.md", null)] })).toMatchObject({ ok: false, maps: [], findings: [{ code: "kein_wissen" }] });
  });
});

describe("parseNothingNew and gateFinishSummary", () => {
  test("one non-empty line of at most 500 characters", () => {
    expect(parseNothingNew(undefined)).toEqual({ reason: null, problem: null });
    expect(parseNothingNew(" ok ")).toEqual({ reason: "ok", problem: null });
    for (const bad of ["", "  ", "a\nb", "x".repeat(501), 5]) expect(parseNothingNew(bad).problem).toEqual(expect.any(String));
    expect(parseNothingNew("x".repeat(500)).reason).toHaveLength(500);
  });

  test("summary names task, result, maps checked, codes or the reason", () => {
    expect(gateFinishSummary("T1", { ok: true, maps: [{ path: "A.md", via: "written", wissen: true }], findings: [], nothingNew: null })).toBe("T1: grün, 1 Map(s) geprüft");
    expect(gateFinishSummary("T1", { ok: false, maps: [], findings: [{ code: "kein_wissen", message: "" }, { code: "kein_wissen", message: "" }], nothingNew: null })).toBe("T1: rot (kein_wissen), 0 Map(s) geprüft");
    expect(gateFinishSummary("T1", { ok: true, maps: [], findings: [], nothingNew: "Nichts" })).toBe("T1: grün, 0 Map(s) geprüft — nichts Neues: Nichts");
  });
});
