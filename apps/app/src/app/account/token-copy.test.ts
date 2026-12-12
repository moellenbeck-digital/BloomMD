import { describe, expect, test } from "bun:test";
import { agentTokenHint, createdTokenNotice } from "./token-copy";

describe("access token texts", () => {
  test("a new agent is described as having no access, not as allowed to propose", () => {
    expect(agentTokenHint("de")).toContain("zunächst keinen Zugriff");
    expect(agentTokenHint("de")).not.toContain("vorschlagen");
    expect(agentTokenHint("en")).toContain("no access at first");
    expect(agentTokenHint("en")).not.toContain("propose");
  });

  test("an agent token is not to be pasted into the Desktop app", () => {
    for (const locale of ["de", "en"] as const) {
      expect(createdTokenNotice(locale, "OpenClaw")).toContain("BLOOMMD_TOKEN");
      expect(createdTokenNotice(locale, "OpenClaw")).not.toContain("Desktop");
      expect(createdTokenNotice(locale, null)).toContain("BloomMD Desktop");
    }
  });
});
