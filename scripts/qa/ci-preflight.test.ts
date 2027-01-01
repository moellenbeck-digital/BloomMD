import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { auditVerdict, planFromDiff, planStep, readPlan } from "./ci-preflight";

const root = join(import.meta.dir, "../..");
interface Step {
  id?: string;
  name?: string;
  run?: string;
  if?: string;
  with?: Record<string, string>;
}
interface Job {
  steps: Step[];
  needs?: string | string[];
  if?: string;
}
const { jobs } = Bun.YAML.parse(readFileSync(join(root, ".github/workflows/ci.yml"), "utf8")) as {
  jobs: Record<string, Job>;
};
const changes = jobs.changes!.steps;
const check = changes.find(step => step.name === planStep)!;
const finding = {
  id: 123, url: "https://github.com/advisories/GHSA-abcd-efgh-1234", severity: "moderate",
};

test("only a complete advisory plus exit 1 can block E2E", () => {
  const valid = JSON.stringify({ pkg: [finding] });
  expect(auditVerdict(0, "{}", "")).toBe("clean");
  expect(auditVerdict(1, valid, "")).toBe("blocked");
  for (const code of [0, 2, null, 124]) expect(auditVerdict(code, valid, "")).toBe("unknown");
  expect(auditVerdict(1, valid, "registry unavailable")).toBe("unknown");
  for (const body of ["", "{}", "[]", "network error", valid.slice(0, -1), '{"errors":[]}',
    JSON.stringify({ pkg: [finding, null] }), JSON.stringify({ pkg: [finding], other: [] }),
    JSON.stringify({ pkg: [{ ...finding, url: "https://github.com/advisories/GHSA-gcqx-w48m-w2h4" }] })]) {
    expect(auditVerdict(1, body, "")).toBe("unknown");
  }
});

test("workflow still runs verify in parallel, keeps both audits and blocks no manual runs", () => {
  const setup = changes.find(step => step.id === "preflight-bun")!;
  expect(setup.if).toBe("github.event_name == 'pull_request' && steps.filter.outputs.critical == 'true'");
  expect(setup.with?.["bun-version"]).toBe(JSON.parse(readFileSync(join(root, "package.json"), "utf8")).packageManager.slice(4));
  expect(check.if).toBe("steps.preflight-bun.outcome == 'success'");
  expect(jobs.verify!.needs).toBeUndefined();
  expect(jobs.verify!.steps.filter(step => step.run?.startsWith("bun audit ")).map(step => step.run))
    .toEqual(["bun audit --ignore GHSA-gcqx-w48m-w2h4", "bun audit --ignore GHSA-gcqx-w48m-w2h4"]);
  for (const [name, job] of Object.entries(jobs)) {
    if (name.startsWith("e2e-")) {
      expect(job.needs).toBe("changes");
      expect(job.if).toContain("inputs.run_full_e2e == true");
      expect(job.if).not.toContain("always()");
    }
  }
  expect(jobs["full-e2e"]!.if).toContain("needs.changes.result != 'success'");
});

test("execute the real workflow shell: a crashed or timed-out preflight admits the full suite", () => {
  for (const code of [0, 1, 2, 42, 124, 127, 137]) {
    const result = Bun.spawnSync(["bash", "-ec", 'bun() { return "$STATUS"; }\n' + check.run], {
      env: { ...process.env, STATUS: String(code), PR_BASE_SHA: "base", GITHUB_SHA: "commit" },
    });
    expect(result.exitCode).toBe(code === 42 ? 1 : 0);
    if (code !== 0 && code !== 42) expect(result.stdout.toString()).toContain("::warning::");
  }
});

test("unknown paths and non-additive changes never reduce the proposed set", () => {
  const path = "apps/marketing/content/docs/tests.md";
  expect(planFromDiff("M\0" + path + "\0")).toHaveLength(3);
  for (const diff of ["", "D\0" + path + "\0", "R100\0old\0" + path + "\0", "A\0" + path,
    "M\0" + path + "\0M\0bun.lock\0", "A\0" + path + "\nnew\0"]) {
    expect(planFromDiff(diff)).toEqual([]);
  }
});

test("plans are bound to the exact base and tested checkout, never to a later revision", () => {
  const base = "1".repeat(40);
  const commit = "2".repeat(40);
  const line = "T00Z bloommd-e2e-plan-v1 " + base + " " + commit + " ";
  expect(readPlan(line + "none", base, commit)).toEqual([]);
  expect(readPlan(line + "e2e-agent-gate", base, commit)).toEqual(["e2e-agent-gate"]);
  expect(readPlan(line + "none", commit, base)).toBeUndefined();
  for (const suffix of ["e2e-core", "other", "none\n" + line + "none", "e2e-agent-gate,e2e-agent-gate"]) {
    expect(readPlan(line + suffix, base, commit)).toBeUndefined();
  }
});

test("the workflow sees both sides of a rename even with quotes and line breaks in the old path", () => {
  const dir = mkdtempSync(join(tmpdir(), "ci-filter-"));
  const git = (...args: string[]) => {
    const result = Bun.spawnSync(["git", ...args], { cwd: dir });
    if (result.exitCode !== 0) throw new Error(result.stderr.toString());
    return result.stdout.toString().trim();
  };
  try {
    git("init", "-q");
    git("config", "user.name", "CI fixture");
    git("config", "user.email", "test@example.invalid");
    git("config", "commit.gpgsign", "false");
    git("config", "core.hooksPath", "/dev/null");
    const path = 'scripts/path"with\nnewline';
    git("config", "core.quotePath", "true");
    mkdirSync(join(dir, "scripts"));
    writeFileSync(join(dir, path), "test");
    git("add", ".");
    git("commit", "-qm", "base");
    const base = git("rev-parse", "HEAD");
    git("mv", path, "README.md");
    git("commit", "-qm", "move");
    const head = git("rev-parse", "HEAD");
    const run = (event: string) => {
      const result = Bun.spawnSync(["bash", "-ec", changes.find(step => step.id === "filter")!.run!], {
        cwd: dir,
        env: {
          ...process.env, EVENT_NAME: event, EVENT_BEFORE: base, PR_BASE_SHA: base, GITHUB_SHA: head,
          RUNNER_TEMP: dir, GITHUB_OUTPUT: join(dir, "out"), RUN_FULL_E2E: "true", RUN_RELEASE_ARTIFACTS: "true",
        },
      });
      expect(result.exitCode).toBe(0);
      return result.stdout.toString().trim();
    };
    expect(run("pull_request")).toBe("critical=true release=false embedding=false");
    expect(run("push")).toBe("critical=true release=false embedding=false");
    expect(run("workflow_dispatch")).toBe("critical=true release=true embedding=true");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
