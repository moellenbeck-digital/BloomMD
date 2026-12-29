import { describe, expect, test } from "bun:test";
import { parseAreaRequestBody } from "./agent-area-request";

describe("parseAreaRequestBody (#1297)", () => {
  test("area and reason are required; access defaults to propose; the area is stored normalized", () => {
    expect(parseAreaRequestBody({ area: " Arbeit › Notizen ", reason: " Projekt X " })).toEqual({ area: "Arbeit/Notizen", reason: "Projekt X", access: "propose" });
    expect(parseAreaRequestBody({ area: "Arbeit", reason: "r", access: "write" })).toEqual({ area: "Arbeit", reason: "r", access: "write" });
  });

  test("refuses missing or malformed fields with a message", () => {
    expect(parseAreaRequestBody({ reason: "r" })).toMatchObject({ error: expect.stringContaining("area") });
    expect(parseAreaRequestBody({ area: "A" })).toMatchObject({ error: expect.stringContaining("reason") });
    expect(parseAreaRequestBody({ area: "A\nB", reason: "r" })).toMatchObject({ error: expect.stringContaining("single line") });
    expect(parseAreaRequestBody({ area: "A", reason: "r", access: "kein" })).toMatchObject({ error: expect.stringContaining("read, propose or write") });
    expect(parseAreaRequestBody({ area: "A", reason: "x".repeat(501) })).toMatchObject({ error: expect.stringContaining("500") });
    expect(parseAreaRequestBody({ area: "A/../B", reason: "r" })).toMatchObject({ error: expect.stringContaining("..") });
    expect(parseAreaRequestBody({ area: "Finanzen ›", reason: "r" })).toMatchObject({ error: expect.stringContaining("unfinished") });
    expect(parseAreaRequestBody(null)).toMatchObject({ error: expect.any(String) });
  });
});
