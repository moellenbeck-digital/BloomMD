import { describe, expect, test } from "bun:test";
import { removeMemberLabel } from "./member-labels";

describe("remove member button", () => {
  test("names the action and the person, not a failure", () => {
    expect(removeMemberLabel("ada@example.com", "de")).toBe("ada@example.com ausladen");
    expect(removeMemberLabel("ada@example.com", "en")).toBe("Remove ada@example.com");
  });
});
