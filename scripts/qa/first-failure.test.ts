import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { firstFailureTrace } from "../../apps/app/playwright-server";
import { firstFailure } from "./first-failure";

const root = join(import.meta.dir, "../..");
const stack = [{ file: "/private/secret/metadaten-unberuehrt-t1462.spec.ts", line: 42 }];

test("only source locations and known signals of the first error reach the public log", () => {
  const events = [
    { type: "before", method: "expect", stack, title: "user", params: { password: "secret" } },
    { type: "error", stack, message: "node-task-assignee: element(s) not found https://private.test/?token=secret\n::warning::test" },
    { type: "error", message: "Timeout" },
  ];
  expect(firstFailure(events.map((event) => JSON.stringify(event)).join("\n")))
    .toBe("first failure: metadaten-unberuehrt-t1462.spec.ts:42 | signals: node-task-assignee, element(s) not found");
});

test("offline and agent-gate diagnose a failed first attempt even if Playwright itself exits zero", () => {
  expect(firstFailureTrace).toEqual({
    mode: "retain-on-first-failure", screenshots: false, snapshots: false, sources: false, attachments: false,
  });
  type Step = { id?: string; run?: string; if?: string };
  const { jobs } = Bun.YAML.parse(readFileSync(join(root, ".github/workflows/ci.yml"), "utf8")) as {
    jobs: Record<string, { steps: Step[] }>;
  };
  for (const [job, config] of [
    ["e2e-offline-file", "offline"], ["e2e-offline-cloud", "offline-cloud"], ["e2e-agent-gate", "agent-gate-t599"],
  ] as const) {
    const steps = jobs[job]!.steps;
    const index = steps.findIndex((step) => step.id === "playwright");
    expect(index).toBeGreaterThan(0);
    const command = steps[index]!.run!;
    if (job === "e2e-offline-file") expect(command).toContain('"offline file mode" 44 0');
    if (job === "e2e-offline-cloud") expect(command).toContain('"offline cloud mode" 39 2');
    expect(steps[index + 1]?.if).toBe("failure() && steps.playwright.outcome == 'failure'");
    expect(steps[index + 1]?.run).toContain("first-failure.ts");
    expect(readFileSync(join(root, `apps/app/playwright.${config}.config.ts`), "utf8")).toContain("trace: firstFailureTrace");
  }
});
