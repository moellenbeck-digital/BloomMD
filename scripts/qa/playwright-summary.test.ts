import { describe, expect, test } from "bun:test";
import path from "node:path";

// scripts/ci-playwright-summary.sh (#1034): the strict evaluation of a Playwright log in the full-e2e job. Playwright
// itself exits 0 for skipped and flaky cases, so the step has to read the summary lines. The fixtures are trimmed list-reporter
// logs; mobile-matrix-ok.txt has the summary lines of the real run of the spec (12 passed, 2 skipped).

const ROOT = path.resolve(import.meta.dir, "../..");
const SCRIPT = path.join(ROOT, "scripts/ci-playwright-summary.sh");
const FIXTURES = path.join(ROOT, "scripts/qa/fixtures/playwright-summary");

function check(fixture: string, label: string, passed: number, skipped: number) {
  const proc = Bun.spawnSync(["bash", SCRIPT, path.join(FIXTURES, fixture), label, String(passed), String(skipped)], {
    env: { PATH: process.env.PATH ?? "", GITHUB_STEP_SUMMARY: "" },
  });
  return { code: proc.exitCode, out: proc.stdout.toString() + proc.stderr.toString() };
}

describe("mobile-matrix: 12 passed, 2 skipped (the two skips are documented in ci.yml)", () => {
  test("all cases green with exactly the two known skips: step green", () => {
    const { code, out } = check("mobile-matrix-ok.txt", "mobile-matrix", 12, 2);
    expect(code).toBe(0);
    expect(out).toContain("mobile-matrix: 12 passed, 0 flaky, 2 skipped, 0 failed, 0 interrupted, 0 did not run");
    expect(out).not.toContain("::error");
    expect(out).not.toContain("::warning");
  });

  test("one more skipped case: step red", () => {
    const { code, out } = check("mobile-matrix-extra-skip.txt", "mobile-matrix", 12, 2);
    expect(code).toBe(1);
    expect(out).toContain("::error title=mobile-matrix::expected 2 skipped, got 3");
  });

  test("one skip fewer than expected: step red (the expectation and its comment must be updated)", () => {
    const { code, out } = check("mobile-matrix-ok.txt", "mobile-matrix", 12, 3);
    expect(code).toBe(1);
    expect(out).toContain("expected 3 skipped, got 2");
  });

  test("different case count: step red", () => {
    const { code, out } = check("mobile-matrix-fewer-cases.txt", "mobile-matrix", 12, 2);
    expect(code).toBe(1);
    expect(out).toContain("::error title=mobile-matrix::expected 12 passed, got 10 passed + 0 flaky");
  });

  test("a failed case: step red", () => {
    const { code, out } = check("mobile-matrix-failed.txt", "mobile-matrix", 12, 2);
    expect(code).toBe(1);
    expect(out).toContain("failed, interrupted or not run cases found (1 failed");
  });

  test("a flaky case (passed only on a retry): step red with an error line, passed + flaky is the case count", () => {
    const { code, out } = check("mobile-matrix-flaky.txt", "mobile-matrix", 12, 2);
    expect(code).toBe(1);
    expect(out).toContain("mobile-matrix: 11 passed, 1 flaky, 2 skipped");
    expect(out).toContain("::error title=mobile-matrix::1 flaky: passed only on a retry");
    expect(out).not.toContain("::warning");
    // the case count is right (11 + 1 = 12), so the flaky error is the only one
    expect(out).not.toContain("expected 12 passed");
  });
});

describe("robustness", () => {
  test("empty log (no summary line at all): step red, not green", () => {
    const { code, out } = check("empty.txt", "mobile-matrix", 12, 2);
    expect(code).toBe(1);
    expect(out).toContain("expected 12 passed, got 0 passed + 0 flaky");
  });

  test("bad usage and missing log: exit 2", () => {
    expect(Bun.spawnSync(["bash", SCRIPT]).exitCode).toBe(2);
    expect(Bun.spawnSync(["bash", SCRIPT, "/nonexistent.txt", "x", "1", "0"]).exitCode).toBe(2);
    expect(Bun.spawnSync(["bash", SCRIPT, path.join(FIXTURES, "empty.txt"), "x", "one", "0"]).exitCode).toBe(2);
  });
});
