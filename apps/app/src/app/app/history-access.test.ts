import { describe, expect, test } from "bun:test";
import { isHistoryAvailable, type HistoryAccessInput } from "./history-access";

const note: HistoryAccessInput = {
  mapView: "document",
  hasDocument: true,
  isWorkspaceMindMap: false,
  localWorkspaceActive: false,
};

describe("isHistoryAvailable", () => {
  test("is offered in the document view", () => {
    expect(isHistoryAvailable(note)).toBe(true);
  });

  test("is not offered in the graph view", () => {
    expect(isHistoryAvailable({ ...note, mapView: "workspace" })).toBe(false);
  });

  test("is not offered without an open note or for the workspace map", () => {
    expect(isHistoryAvailable({ ...note, hasDocument: false })).toBe(false);
    expect(isHistoryAvailable({ ...note, isWorkspaceMindMap: true })).toBe(false);
  });

  test("is not offered in a browser-local workspace", () => {
    expect(isHistoryAvailable({ ...note, localWorkspaceActive: true })).toBe(false);
  });
});
