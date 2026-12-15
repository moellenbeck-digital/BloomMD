import { describe, expect, test } from "bun:test";
import { parseGateStartBody } from "./agent-gate-start";

describe("parseGateStartBody", () => {
  test("trims task, normalizes the area, keeps the maps", () => {
    expect(parseGateStartBody({ task: " T1 ", area: " Learnings / dev-team ", maps: [{ path: "a.md", version: "3" }] })).toEqual({ task: "T1", area: "Learnings/dev-team", maps: [{ path: "a.md", version: "3" }] });
    expect(parseGateStartBody({ task: "T1", area: "A" })).toEqual({ task: "T1", area: "A", maps: [] });
  });

  test("refuses what the CLI refuses too", () => {
    for (const body of [null, {}, { task: "T" }, { task: "T", area: " " }, { task: "a\r\nb", area: "A" }, { task: "x".repeat(201), area: "A" }, { task: "T", area: "A", maps: [{ path: "", version: "1" }] }, { task: "T", area: "A", maps: [{ path: "a", version: "v".repeat(65) }] }]) {
      expect(parseGateStartBody(body)).toHaveProperty("error");
    }
  });
});
