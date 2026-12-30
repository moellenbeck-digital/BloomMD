import { expect, test } from "bun:test";
import { retryUnassignedMac } from "./retry-macos";

const repo = "moellenbeck-digital/BloomMD";
const failure = { annotation_level: "failure", message: "The job was not acquired by Runner of type hosted even after multiple attempts" };
const notice = { annotation_level: "notice", message: "Due to capacity constraints, jobs targeting macOS arm64 runners may experience longer queue times." };

function fixture() {
  const run = {
    path: ".github/workflows/ios.yml", event: "push", head_branch: "main", head_sha: "current",
    head_repository: { full_name: repo }, status: "completed", conclusion: "failure", run_attempt: 1,
  };
  const job = {
    id: 21, name: "simulator", status: "completed", conclusion: "cancelled", run_attempt: 1,
    labels: ["macos-26"], runner_id: 0, runner_name: "", steps: [] as string[],
  };
  const state = {
    run, job, jobs: [job], annotations: [failure, notice], head: "current", open: true,
    onDelay: () => {}, writes: [] as string[], delays: 0,
  };
  const execute = () => retryUnassignedMac(repo, 17, async (path, method) => {
    if (method === "POST") return state.writes.push(path);
    switch (path) {
      case "actions/runs/17": return run;
      case "actions/runs/17/jobs?per_page=100": return { jobs: state.jobs, total_count: state.jobs.length };
      case "check-runs/21/annotations": return state.annotations;
      case "commits/main": return { sha: state.head };
      case "pulls?state=open&head=moellenbeck-digital%3Afix%2Fexample": return state.open ? [{ head: { sha: state.head } }] : [];
      default: throw new Error(path);
    }
  }, async () => { state.delays++; state.onDelay(); });
  return { state, execute };
}

for (const desktop of [false, true]) {
  test(`one delayed job request for ${desktop ? "desktop PR" : "iOS main"}`, async () => {
    const { state, execute } = fixture();
    if (desktop) {
      Object.assign(state.run, { event: "pull_request", path: ".github/workflows/desktop.yml", head_branch: "fix/example" });
      state.job.name = "macOS (arm64)";
      state.jobs.push({ ...state.job, id: 22, name: "Linux (ARM64)", conclusion: "success" });
    }
    expect(await execute()).toBe(true);
    expect(state.delays).toBe(1);
    expect(state.writes).toEqual(["actions/jobs/21/rerun"]);
  });
}

const block: Record<string, (state: ReturnType<typeof fixture>["state"]) => void> = {
  "manual release": s => { s.run.event = "workflow_dispatch"; },
  fork: s => { s.run.head_repository.full_name = "external/BloomMD"; },
  "another workflow": s => { s.run.path = ".github/workflows/ios-release.yml"; },
  "workflow cancelled": s => { s.run.conclusion = "cancelled"; },
  "second attempt": s => { s.run.run_attempt++; },
  "steps started": s => { s.job.steps.push("checkout"); },
  "runner allocated": s => { s.job.runner_id = 1; },
  "job failed": s => { s.job.conclusion = "failure"; },
  "non macOS": s => { s.job.labels = ["ubuntu-latest"]; },
  "wrong job": s => { s.job.name = "another"; },
  "another failing job": s => { s.jobs.push({ ...s.job, id: 22, conclusion: "failure" }); },
  "capacity warning alone": s => { s.annotations = [notice]; },
  "no capacity warning": s => { s.annotations = [failure]; },
  "new push": s => { s.onDelay = () => { s.head = "new"; }; },
  "closed PR": s => { Object.assign(s.run, { event: "pull_request", head_branch: "fix/example" }); s.open = false; },
  "manual retry during delay": s => { s.onDelay = () => { s.run.run_attempt++; }; },
};

for (const [reason, change] of Object.entries(block)) {
  test(`no retry: ${reason}`, async () => {
    const { state, execute } = fixture();
    change(state);
    expect(await execute()).toBe(false);
    expect(state.writes).toEqual([]);
  });
}
