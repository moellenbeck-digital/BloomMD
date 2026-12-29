import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";

// The agent-gate suite must not run against `next dev` in CI (#1341): the dev server restarts itself once its heap
// passes 80 % of the limit, and requests of the running test are reset. The job builds the app and serves that build.

const APP = path.resolve(import.meta.dir, "../..");
type Step = { run?: string; "working-directory"?: string; env?: Record<string, string> };
const workflow = Bun.YAML.parse(readFileSync(path.resolve(APP, "../../.github/workflows/ci.yml"), "utf8")) as {
  jobs: Record<string, { steps: Step[] }>;
};
const steps = workflow.jobs["e2e-agent-gate"]!.steps;
const buildIndex = steps.findIndex((step) => step.run?.trim() === "bun run build" && step["working-directory"] === "apps/app");
const testIndex = steps.findIndex((step) => step.run?.includes("bun run test:e2e:agent-gate"));

describe("ci.yml job e2e-agent-gate", () => {
  test("builds the app before the tests", () => {
    expect(buildIndex).toBeGreaterThanOrEqual(0);
    expect(testIndex).toBeGreaterThan(buildIndex);
  });

  test("runs the tests against that production build", () => {
    expect(steps[testIndex]?.env?.PLAYWRIGHT_SERVER_MODE).toBe("production");
  });

  test("bakes the values of the agent-gate Playwright config into the build", () => {
    expect(steps[buildIndex]?.env).toMatchObject({
      NEXT_PUBLIC_SITE_URL: "http://localhost:3599",
      NEXT_PUBLIC_APP_URL: "http://localhost:3599",
      NEXT_PUBLIC_MARKETING_URL: "http://127.0.0.1:3212",
      NEXT_PUBLIC_SYNC_URL: "ws://localhost:4599",
      BLOOMMD_E2E_TEST_MODE: "1",
      BLOOMMD_LOCAL_DEPLOYMENT: "1",
    });
  });
});

describe("playwright.agent-gate-t599.config.ts", () => {
  test("refuses to run in CI without the production server mode", () => {
    const env: Record<string, string | undefined> = { ...process.env, CI: "true", DATABASE_URL: "postgres://unused@localhost:1/unused" };
    delete env.PLAYWRIGHT_SERVER_MODE;
    const result = Bun.spawnSync([process.execPath, "-e", 'await import("./playwright.agent-gate-t599.config.ts")'], { cwd: APP, env });
    expect(result.exitCode).not.toBe(0);
    expect(result.stderr.toString()).toContain("PLAYWRIGHT_SERVER_MODE=production");
  });
});
