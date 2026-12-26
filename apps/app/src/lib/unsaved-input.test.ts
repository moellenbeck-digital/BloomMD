import { describe, expect, test } from "bun:test";
import { hasUnprotectedInput, type LeaveState } from "./unsaved-input";

const open: LeaveState = { readOnly: false, syncStatus: "disconnected", offlinePending: false, editRevision: 2, savedRevision: 1 };

describe("hasUnprotectedInput (#1213)", () => {
  test("warns for unsaved input without a session", () => {
    for (const syncStatus of ["disconnected", "connecting"]) expect(hasUnprotectedInput({ ...open, syncStatus })).toBe(true);
  });

  test("stays silent when the input is saved, synced, queued or cannot exist", () => {
    for (const change of [{ editRevision: 1 }, { syncStatus: "connected" }, { offlinePending: true }, { readOnly: true }]) {
      expect(hasUnprotectedInput({ ...open, ...change })).toBe(false);
    }
  });
});
