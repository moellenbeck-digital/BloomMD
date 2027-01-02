import { describe, expect, test } from "bun:test";
import { needsPersonRelease, releaseBannerMode, releaseRefusalText, releaseStatusUrl, type ReleaseStatusView } from "./knowledge-release-banner";

const status = (patch: Partial<ReleaseStatusView> = {}): ReleaseStatusView => ({ filename: "Team › ops – Karte.md", wissens: true, karte: true, freigabe: "zur-freigabe", verifiziert: false, darfFreigeben: true, ...patch });

describe("release banner on the map (#1596)", () => {
  test("a plain card in a Team area gets the button too, a note elsewhere does not", () => {
    expect(releaseBannerMode(status({ wissens: false, karte: true, freigabe: "entwurf" }), false)).toBe("freigeben");
    expect(releaseBannerMode(status({ wissens: false, karte: false, freigabe: "entwurf" }), false)).toBeNull();
  });

  test("the button shows for a person who may release a card that waits, is a draft, or was released without a person's sign-off", () => {
    expect(releaseBannerMode(status(), false)).toBe("freigeben");
    expect(releaseBannerMode(status({ freigabe: "entwurf" }), false)).toBe("freigeben");
    expect(releaseBannerMode(status({ freigabe: "freigegeben", verifiziert: false }), false)).toBe("freigeben");
  });

  test("nothing shows for someone who may not release, for plain notes, rejected cards and while the state is unknown", () => {
    expect(releaseBannerMode(status({ darfFreigeben: false, grund: "selbstfreigabe" }), false)).toBeNull();
    expect(releaseBannerMode(status({ wissens: false, karte: false }), false)).toBeNull();
    expect(releaseBannerMode(status({ freigabe: "abgelehnt" }), false)).toBeNull();
    expect(releaseBannerMode(null, false)).toBeNull();
  });

  test("after the release the card shows its state freigegeben, but only on the map where the person released it", () => {
    const done = status({ freigabe: "freigegeben", verifiziert: true });
    expect(releaseBannerMode(done, true)).toBe("freigegeben");
    expect(releaseBannerMode(done, false)).toBeNull();
    expect(needsPersonRelease(done)).toBe(false);
  });

  test("the state url carries the file name and the workspace, both escaped", () => {
    expect(releaseStatusUrl("Team › ops – Karte.md", "w 1")).toBe("/api/knowledge-release?filename=Team%20%E2%80%BA%20ops%20%E2%80%93%20Karte.md&workspace=w%201");
    expect(releaseStatusUrl("A.md", null)).toBe("/api/knowledge-release?filename=A.md");
  });

  test("refusals of the rule have a text; every other code gets the generic one", () => {
    expect(releaseRefusalText("selbstfreigabe", "de")).toContain("nicht selbst freigeben");
    expect(releaseRefusalText("kein_pruefer", "en")).toContain("reviewers");
    expect(releaseRefusalText("irgendwas", "de")).toBe(releaseRefusalText(undefined, "de"));
  });
});
