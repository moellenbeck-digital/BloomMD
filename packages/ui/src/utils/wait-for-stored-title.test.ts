import { describe, expect, test } from "bun:test";
import { waitForStoredTitle } from "./wait-for-stored-title";

describe("waitForStoredTitle", () => {
  test("resolves true as soon as the title is stored", async () => {
    let calls = 0;
    const found = await waitForStoredTitle(async () => (++calls >= 3 ? "Neu" : "Alt"), "Neu", { intervalMs: 5 });
    expect(found).toBe(true);
    expect(calls).toBe(3);
  });

  test("resolves false when the title does not show within the time", async () => {
    expect(await waitForStoredTitle(async () => "Alt", "Neu", { timeoutMs: 40, intervalMs: 10 })).toBe(false);
  });

  test("a failing read counts as not there yet", async () => {
    let calls = 0;
    const found = await waitForStoredTitle(async () => {
      if (++calls < 3) throw new Error("busy");
      return "Neu";
    }, "Neu", { intervalMs: 5 });
    expect(found).toBe(true);
  });

  test("a title that is already stored resolves at once", async () => {
    expect(await waitForStoredTitle(async () => "Neu", "Neu", { timeoutMs: 0 })).toBe(true);
  });
});
