import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";

// Full E2E runs in parallel parts; the job `full-e2e` in .github/workflows/ci.yml is the only check the merge rule reads.
// These tests keep it strict: every part is in its `needs` and result list, and anything but "success" is red.

const ROOT = path.resolve(import.meta.dir, "../..");
const SCRIPT = path.join(ROOT, "scripts/ci-require-success.sh");
type Job = { needs?: string | string[]; if?: string; steps: { run?: string }[] };
const jobs = (Bun.YAML.parse(readFileSync(path.join(ROOT, ".github/workflows/ci.yml"), "utf8")) as { jobs: Record<string, Job> }).jobs;
const parts = Object.keys(jobs).filter((name) => name.startsWith("e2e-"));
const gate = jobs["full-e2e"]!;

const run = (...args: string[]) => Bun.spawnSync(["bash", SCRIPT, ...args]).exitCode;

describe("gate script", () => {
  test("every part success: green", () => {
    expect(run("a=success", "b=success")).toBe(0);
  });

  for (const result of ["failure", "cancelled", "skipped", "", "SUCCESS", "neutral"]) {
    test(`one part "${result}": red, at any position`, () => {
      expect(run(`a=${result}`, "b=success")).toBe(1);
      expect(run("a=success", `b=${result}`)).toBe(1);
    });
  }

  test("no argument or no NAME=RESULT: exit 2, never green", () => {
    expect(run()).toBe(2);
    expect(run("success")).toBe(2);
    expect(run("=success")).toBe(2);
  });
});

describe("ci.yml", () => {
  test("the gate needs changes and every part, and passes each result to the script", () => {
    expect(parts.length).toBeGreaterThanOrEqual(4);
    const expected = ["changes", ...parts];
    expect([...(gate.needs as string[])].sort()).toEqual([...expected].sort());
    const command = gate.steps.at(-1)!.run!;
    expect(command).toStartWith("scripts/ci-require-success.sh ");
    for (const name of expected) expect(command).toContain(`"${name}=\${{ needs.${name}.result }}"`);
  });

  test("the gate always runs where the parts run; all parts share one condition", () => {
    const condition = jobs[parts[0]!]!.if!.replace(/\s+/g, " ").trim();
    for (const name of parts) expect(jobs[name]!.if!.replace(/\s+/g, " ").trim()).toBe(condition);
    expect(gate.if!.replace(/\s+/g, " ").trim()).toBe(`always() && ( needs.changes.result != 'success' || ${condition} )`);
  });
});
