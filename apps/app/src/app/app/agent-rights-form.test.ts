import { describe, expect, test } from "bun:test";
import { isUnfinishedArea as coreUnfinished } from "@bloommd/core/agent-ledger";
import { accessLabel, AGENT_ACCESS_LEVELS, areaWarning, draftFromRights, isUnfinishedArea, normalizeAreaName, rightsFromDraft, sameRights } from "./agent-rights-form";

describe("agent rights form", () => {
  test("a draft round-trips sub-areas and sorts them", () => {
    const draft = draftFromRights({ access: "propose", areas: { "Learnings/dev-team": "write", Arbeit: "read" } });
    expect(draft.rows.map((row) => row.area)).toEqual(["Arbeit", "Learnings/dev-team"]);
    expect(rightsFromDraft(draft)).toEqual({ access: "propose", areas: { Arbeit: "read", "Learnings/dev-team": "write" } });
  });

  test("area names are tidied and empty rows are ignored", () => {
    expect(normalizeAreaName(" Learnings / dev-team / ")).toBe("Learnings/dev-team");
    expect(rightsFromDraft({ access: "read", rows: [{ area: "  ", access: "write" }, { area: " Arbeit ", access: "propose" }] })).toEqual({ access: "read", areas: { Arbeit: "propose" } });
  });

  test("the same area twice is refused instead of silently keeping one right", () => {
    expect(() => rightsFromDraft({ access: "read", rows: [{ area: "Arbeit", access: "write" }, { area: "arbeit ", access: "read" }] })).toThrow("DUPLICATE_AREA:arbeit");
    expect(() => rightsFromDraft({ access: "read", rows: [{ area: "x".repeat(201), access: "read" }] })).toThrow("AREA_TOO_LONG");
  });

  test("rights compare by folded names", () => {
    expect(sameRights({ access: "read", areas: { Arbeit: "write" } }, { access: "read", areas: { " arbeit": "write" } })).toBe(true);
    expect(sameRights({ access: "read", areas: { Arbeit: "write" } }, { access: "read", areas: { Arbeit: "propose" } })).toBe(false);
    expect(sameRights({ access: "read", areas: {} }, { access: "write", areas: {} })).toBe(false);
  });

  test("levels have a label in both languages", () => {
    expect(accessLabel("propose", "de")).toBe("Vorschlagen");
    expect(accessLabel("write", "en")).toBe("Write directly");
    expect(accessLabel("kein", "de")).toBe("Kein Zugriff");
    expect(accessLabel("kein", "en")).toBe("No access");
  });

  test("kein can be chosen as default and per area and survives the round trip (#598)", () => {
    expect(AGENT_ACCESS_LEVELS).toEqual(["kein", "read", "propose", "write"]);
    const rights = { access: "kein" as const, areas: { "Team/privat": "kein" as const, Gemeinsam: "read" as const } };
    expect(rightsFromDraft(draftFromRights(rights))).toEqual(rights);
    expect(sameRights(rights, { access: "kein", areas: { "team/privat": "kein", Gemeinsam: "read" } })).toBe(true);
    expect(sameRights(rights, { access: "kein", areas: { "Team/privat": "read", Gemeinsam: "read" } })).toBe(false);
  });
});

describe("area names in the › spelling", () => {
  test("are stored with / and count as the same area", () => {
    expect(normalizeAreaName(" Finanzen › Spesen ")).toBe("Finanzen/Spesen");
    expect(() => rightsFromDraft({ access: "read", rows: [{ area: "Finanzen/Spesen", access: "write" }, { area: "Finanzen › Spesen", access: "kein" }] })).toThrow("DUPLICATE_AREA:Finanzen/Spesen");
  });
});

describe("half-typed and unknown areas", () => {
  const known = ["Arbeit", "Finanzen/Spesen"];

  test("a half-typed grant is refused, a half-typed lock covers the whole area", () => {
    expect(() => rightsFromDraft({ access: "read", rows: [{ area: "Finanzen ›", access: "write" }] })).toThrow("UNFINISHED_AREA:Finanzen ›");
    expect(rightsFromDraft({ access: "read", rows: [{ area: "Finanzen ›", access: "kein" }] }).areas).toEqual({ Finanzen: "kein" });
  });

  test("form and server agree on what is unfinished", () => {
    for (const name of ["Finanzen ›", "› A", "A ›› B", "A/›", "A ›/", "›", "A › B", "/A › B", "A/", "A"]) expect([name, isUnfinishedArea(name)]).toEqual([name, coreUnfinished(name)]);
  });

  test("a rule matching no area with maps gets a warning", () => {
    for (const area of ["Finanzen > Spesen", "Finanzen » Spesen", "Finanzen\\Spesen", "Finanzen - Spesen", "Finanzen – Spesen", "Finanz"]) {
      expect([area, areaWarning({ area, access: "kein" }, known)]).toEqual([area, "unknown"]);
    }
    for (const area of ["Finanzen", "finanzen › spesen", "Finanzen/Spesen", " arbeit/ ", ""]) expect([area, areaWarning({ area, access: "read" }, known)]).toEqual([area, null]);
  });

  test("a half-typed row says so; without a list of areas nothing is called unknown", () => {
    expect(areaWarning({ area: "Finanzen ›", access: "write" }, known)).toBe("unfinished");
    expect(areaWarning({ area: "›", access: "kein" }, known)).toBe("unfinished");
    expect(areaWarning({ area: "Finanzen ›", access: "kein" }, known)).toBeNull();
    expect(areaWarning({ area: "Irgendwo", access: "read" }, undefined)).toBeNull();
  });
});

describe("saving over an unfinished stored name", () => {
  test("correcting a stored half-typed grant counts as a change", () => {
    const stored = { access: "kein" as const, areas: { "Finanzen ›": "write" as const } };
    expect(sameRights({ access: "kein", areas: { Finanzen: "write" } }, stored)).toBe(false);
    expect(sameRights(stored, stored)).toBe(true);
  });

  test("a lock made of the separator alone is refused, not silently dropped", () => {
    expect(() => rightsFromDraft({ access: "write", rows: [{ area: " › ", access: "kein" }] })).toThrow("UNFINISHED_AREA:›");
  });
});
