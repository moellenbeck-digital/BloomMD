import { describe, expect, test } from "bun:test";
import { nameAfterRenames, trackRename, type PendingRenames } from "./pending-renames";

function rename() {
  let answer!: (filename: string | null) => void;
  const result = new Promise<{ success: true; filename: string } | { success: false }>((resolve) => {
    answer = (filename) => resolve(filename ? { success: true, filename } : { success: false });
  });
  return { result, answer };
}

describe("opening a note whose rename is under way", () => {
  test("gets the new name, or the old one when the rename fails", async () => {
    for (const [answer, expected] of [["b.md", "b.md"], [null, "a.md"]] as const) {
      const pending: PendingRenames = new Map();
      const first = rename();
      trackRename(pending, "a.md", first.result);
      const opened = nameAfterRenames(pending, "a.md");
      first.answer(answer);
      expect(await opened).toBe(expected);
      expect(pending.size).toBe(0);
    }
  });

  test("follows a rename of the new name that started meanwhile", async () => {
    const pending: PendingRenames = new Map();
    const first = rename();
    const second = rename();
    trackRename(pending, "a.md", first.result);
    const opened = nameAfterRenames(pending, "a.md");
    trackRename(pending, "b.md", second.result);
    first.answer("b.md");
    await Bun.sleep(0);
    second.answer("c.md");
    expect(await opened).toBe("c.md");
  });

  test("keeps the first new name when a second rename of the same note fails", async () => {
    const pending: PendingRenames = new Map();
    const first = rename();
    const second = rename();
    trackRename(pending, "a.md", first.result);
    trackRename(pending, "a.md", second.result);
    const opened = nameAfterRenames(pending, "a.md");
    first.answer("b.md");
    second.answer(null);
    expect(await opened).toBe("b.md");
  });
});
