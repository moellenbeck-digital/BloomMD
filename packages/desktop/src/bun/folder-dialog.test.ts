import { describe, expect, test } from "bun:test";
import { parseFolderSelection } from "./folder-dialog";

describe("native folder result", () => {
  test("preserves Unicode, commas, quotes and line breaks as one path", () => {
    const path = "/Users/test/Neu, Grüße 'Test'\nzweite Zeile";
    expect(parseFolderSelection(JSON.stringify([path]))).toEqual([path]);
  });

  test("cancel is an empty selection", () => {
    expect(parseFolderSelection("[]\n")).toEqual([]);
  });

  test("native errors are reported, not treated as cancellation", () => {
    expect(() => parseFolderSelection('{"error":"Dialog unavailable"}')).toThrow("Dialog unavailable");
  });

  test("rejects malformed replies and non-folder paths", () => {
    for (const result of ["null", "{}", '"/tmp"', '["relative"]', '["/a","/b"]', '[42]', '["/a\\u0000b"]', 'invalid']) {
      expect(() => parseFolderSelection(result)).toThrow();
    }
  });
});
