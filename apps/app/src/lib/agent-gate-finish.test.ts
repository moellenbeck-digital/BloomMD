import { describe, expect, test } from "bun:test";
import { GATE_NOTHING_NEW_BODY_MAX, parseGateFinishBody } from "./agent-gate-finish";

describe("parseGateFinishBody (#600)", () => {
  test("task is trimmed, nothingNew is passed on as sent (the gate judges the reason)", () => {
    expect(parseGateFinishBody({ task: " T1 " })).toEqual({ task: "T1" });
    expect(parseGateFinishBody({ task: "T1", nothingNew: null })).toEqual({ task: "T1" });
    expect(parseGateFinishBody({ task: "T1", nothingNew: "" })).toEqual({ task: "T1", nothingNew: "" });
    expect(parseGateFinishBody({ task: "T1", nothingNew: "a\nb" })).toEqual({ task: "T1", nothingNew: "a\nb" });
  });

  test("errors for a missing, multi-line or too long task and for a reason that is no text or absurdly long", () => {
    for (const body of [null, "x", {}, { task: " " }, { task: "a\nb" }, { task: "x".repeat(201) }, { task: "T", nothingNew: 1 }, { task: "T", nothingNew: "y".repeat(GATE_NOTHING_NEW_BODY_MAX + 1) }]) {
      expect(parseGateFinishBody(body)).toHaveProperty("error");
    }
    expect(parseGateFinishBody({ task: "x".repeat(200) })).toEqual({ task: "x".repeat(200) });
  });
});
