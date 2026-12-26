import { describe, expect, test } from "bun:test";
import { cloudAreaOf } from "@bloommd/core/agent-ledger";
import { areasOfFiles, filenameInArea, renamedCloudFilename } from "./map-area";

describe("area of a cloud map (#838)", () => {
  test("lists each area once, without maps outside an area", () => {
    expect(areasOfFiles(["Team › ops – a.md", "Arbeit – b.md", "Team › ops – c.md", "frei.md"])).toEqual(["Arbeit", "Team/ops"]);
  });

  test("builds the stored spelling from a typed area", () => {
    expect(filenameInArea("Team/ops", "mindmap-1.md")).toBe("Team › ops – mindmap-1.md");
    expect(cloudAreaOf(filenameInArea(" Team › ops ", "x.md"))).toBe("Team/ops");
    expect(filenameInArea("  ", "x.md")).toBe("x.md");
  });

  test("renaming keeps the area unless another one is chosen", () => {
    expect(renamedCloudFilename("Team › ops – alt.md", "Neuer Plan")).toBe("Team › ops – neuer-plan.md");
    expect(renamedCloudFilename("Team › ops – alt.md", "Neuer Plan", "Arbeit")).toBe("Arbeit – neuer-plan.md");
    expect(renamedCloudFilename("Team › ops – alt.md", "Neuer Plan", "")).toBe("neuer-plan.md");
    expect(renamedCloudFilename("alt.md", "Neuer Plan")).toBe("neuer-plan.md");
  });

  test("keeps the title separator out of an area name", () => {
    for (const typed of ["Kunde – Nord", "Kunde –/Nord", "Kunde –", "Kunde – – Nord"]) {
      const filename = filenameInArea(typed, "plan.md");
      expect(filename.split(" – ")).toHaveLength(2);
      expect(filename.endsWith(" – plan.md")).toBe(true);
    }
    expect(cloudAreaOf(filenameInArea("Kunde – Nord", "plan.md"))).toBe("Kunde-Nord");
    expect(cloudAreaOf(renamedCloudFilename("alt.md", "Plan", "Team/Kunde – Nord"))).toBe("Team/Kunde-Nord");
  });
});
