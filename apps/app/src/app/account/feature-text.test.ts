import { describe, expect, test } from "bun:test";
import { noPlanText } from "./feature-text";

describe("account text without a paid plan (#838)", () => {
  test("names the cloud trial while it runs, in both languages", () => {
    expect(noPlanText("de", "14.01.2027")).toBe("Du nutzt gerade den Cloud-Testzeitraum (bis 14.01.2027).");
    expect(noPlanText("en", "14 Jan 2027")).toBe("You are currently using the cloud trial (until 14 Jan 2027).");
  });

  test("names the free local entry point without a running trial", () => {
    expect(noPlanText("de", null)).toContain("kostenlosen lokalen Einstieg");
    expect(noPlanText("en", null)).toContain("free local entry point");
  });
});
