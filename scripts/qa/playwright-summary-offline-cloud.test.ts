import { describe, expect, test } from "bun:test";
import path from "node:path";

// scripts/ci-playwright-summary.sh for the offline conflict run in cloud mode (#1014): 2 passed (@t261), 2 skipped (@t493,
// both skip themselves unless the project is chromium-offline, because they restart a local sync server). Playwright exits 0
// for skipped and flaky cases, so the old step (exit code only) stayed green when a case stopped running.
// offline-cloud-ok.txt has the lines of a real run of the job (main, 35561fc7). The fixtures keep the case count of that
// run; the numbers the CI step expects today are in .github/workflows/ci.yml.

const ROOT = path.resolve(import.meta.dir, "../..");
const SCRIPT = path.join(ROOT, "scripts/ci-playwright-summary.sh");
const FIXTURES = path.join(ROOT, "scripts/qa/fixtures/playwright-summary");
const LABEL = "offline cloud mode";

function check(fixture: string, passed = 2, skipped = 2) {
  const proc = Bun.spawnSync(["bash", SCRIPT, path.join(FIXTURES, fixture), LABEL, String(passed), String(skipped)], {
    env: { PATH: process.env.PATH ?? "", GITHUB_STEP_SUMMARY: "" },
  });
  return { code: proc.exitCode, out: proc.stdout.toString() + proc.stderr.toString() };
}

describe("offline cloud mode: 2 passed, 2 skipped", () => {
  test("all cases green with exactly the two known skips: step green, numbers printed", () => {
    const { code, out } = check("offline-cloud-ok.txt");
    expect(code).toBe(0);
    expect(out).toContain("offline cloud mode: 2 passed, 0 flaky, 2 skipped, 0 failed, 0 interrupted, 0 did not run");
    expect(out).not.toContain("::error");
    expect(out).not.toContain("::warning");
  });

  test("one more skipped case: step red", () => {
    const { code, out } = check("offline-cloud-extra-skip.txt");
    expect(code).toBe(1);
    expect(out).toContain("::error title=offline cloud mode::expected 2 skipped, got 3");
  });

  test("a skip that is gone: step red until the expectation is updated", () => {
    const { code, out } = check("offline-cloud-ok.txt", 2, 3);
    expect(code).toBe(1);
    expect(out).toContain("expected 3 skipped, got 2");
  });

  test("different case count: step red", () => {
    const { code, out } = check("offline-cloud-fewer-cases.txt");
    expect(code).toBe(1);
    expect(out).toContain("::error title=offline cloud mode::expected 2 passed, got 1 passed + 0 flaky");
  });

  test("a failed case: step red", () => {
    const { code, out } = check("offline-cloud-failed.txt");
    expect(code).toBe(1);
    expect(out).toContain("failed, interrupted or not run cases found (1 failed");
  });

  test("a flaky case (passed only on a retry): step red with an error line, passed + flaky is the case count", () => {
    const { code, out } = check("offline-cloud-flaky.txt");
    expect(code).toBe(1);
    expect(out).toContain("offline cloud mode: 1 passed, 1 flaky, 2 skipped");
    expect(out).toContain("::error title=offline cloud mode::1 flaky: passed only on a retry");
    expect(out).not.toContain("::warning");
    // the case count is right (1 + 1 = 2), so the flaky error is the only one
    expect(out).not.toContain("expected 2 passed");
  });

  test("empty log (no summary line at all): step red, not green", () => {
    const { code, out } = check("empty.txt");
    expect(code).toBe(1);
    expect(out).toContain("expected 2 passed, got 0 passed + 0 flaky");
  });
});
