import { expect, test } from "bun:test";
import { analyze, checkout, report, type Job, type Run } from "./ci-shadow";
import { omittedForFiles, planStep } from "./ci-preflight";

const head = "1".repeat(40);
const merge = "2".repeat(40);
const main = "3".repeat(40);
const tree = "4".repeat(40);
const repository = { full_name: "moellenbeck-digital/BloomMD" };
const modified = (filename: string) => ({ filename, status: "modified" });
const post = modified("apps/marketing/content/blog/post-en.md");

function log(commit: string, version = "20261214.36") {
  return [
    "##[group]Runner Image",
    "T00Z Image: ubuntu-24.04",
    "T00Z Version: " + version,
    commit === merge ? "+" + merge + ":refs/remotes/pull/42/merge" : "",
    "[command]/usr/bin/git log -1 --format=%H",
    "T00Z " + commit,
  ].join("\n");
}

function fixture() {
  const pr: Run = {
    id: 1, workflow_id: 7, path: ".github/workflows/ci.yml", event: "pull_request",
    head_sha: head, head_branch: "feature", head_repository: repository,
    created_at: "2026-12-30T09:00:00Z", status: "completed",
  };
  const push: Run = { ...pr, id: 2, event: "push", head_branch: "main", head_sha: main };
  const pull = {
    number: 42, head: { sha: head, repo: repository }, base: { ref: "main", repo: repository },
    merged_at: "2026-12-30T09:30:00Z", merge_commit_sha: main,
  };
  const names = ["changes", "verify", "full-e2e", "e2e-core", "e2e-agent-gate", "e2e-offline-file", "e2e-offline-cloud"];
  const jobs = (base: number): Job[] => names.map((name, i) => ({
    name, id: base + i, run_attempt: 1, runner_id: 235, labels: ["ubuntu-24.04"], conclusion: "success",
    created_at: pr.created_at, started_at: "2026-12-30T09:02:00Z", completed_at: "2026-12-30T09:05:00Z",
  }));
  const before = jobs(10);
  const after = jobs(20);
  const tested = { sha: merge, commit: { tree: { sha: tree } }, parents: [{ sha: main }, { sha: head }], files: [post] };
  const landed = { sha: main, commit: { tree: { sha: tree } } };
  const logs = new Map([...before, ...after].map(j => [j.id, log(j.id < 20 ? merge : main)]));
  const get = async (path: string) => {
    if (path === "commits/" + main + "/pulls?per_page=100") return JSON.stringify([pull]);
    if (path === "commits/" + main + "?per_page=100") return JSON.stringify(landed);
    if (path === "commits/" + merge + "?per_page=100") return JSON.stringify(tested);
    for (const [id, list] of [[1, before], [2, after]] as const) {
      if (path === "actions/runs/" + id + "/attempts/1/jobs?per_page=100") {
        return JSON.stringify({ jobs: list, total_count: list.length });
      }
    }
    const match = /^actions\/jobs\/(\d+)\/logs$/.exec(path);
    if (match) return logs.get(Number(match[1])) ?? "";
    throw new Error("Unexpected request: " + path);
  };
  return { pr, push, before, after, pull, logs, tested, landed, run: () => analyze([push, pr], get) };
}

test("checkout requires the full git log SHA, and binds it to the PR ref", () => {
  expect(checkout(log(merge).replaceAll("\n", "\r\n"))).toEqual({ commit: merge, pr: 42, image: "ubuntu-24.04@20261214.36" });
  expect(checkout(log(merge).replace("+" + merge, "+" + head)).pr).toBeUndefined();
  expect(checkout("HEAD is now at " + head).commit).toBeUndefined();
});

test("only narrow changes select fewer groups, retaining each changed spec's owner", () => {
  expect(omittedForFiles([post])).toEqual(["e2e-offline-file", "e2e-offline-cloud", "e2e-agent-gate"]);
  expect(omittedForFiles([modified("apps/app/e2e/metadaten-unberuehrt-t1462.spec.ts"),
    modified("apps/app/e2e/remote-mcp-t1301.spec.ts")])).toEqual(["e2e-offline-cloud"]);
  for (const files of [undefined, [], Array(100).fill(post), [{ ...post, status: "renamed" }],
    [{ ...post, status: "removed" }], [post, modified("packages/core/src/parser.ts")],
    [modified("apps/app/playwright.offline.config.ts")], [modified("apps/marketing/content/blog/x.ts")]]) {
    expect(omittedForFiles(files)).toEqual([]);
  }
});

test("same tree across different commits counts only real active minutes, separate from queue time", async () => {
  const f = fixture();
  const result = await f.run();
  expect(result[0]?.omit).toHaveLength(4);
  const md = report(result);
  expect(md).toContain("| e2e-core | 2 | 2.0 | 3.0 | 6.0 |");
  expect(md).toContain("| Wiederholung auf main | 1 | 1 | 0 | 0 | 12.0 |");
  expect(md).toContain("| PR rückblickend | 1 | 1 | 0 | 0 | 9.0 |");
});

test("a real failure on main is reported instead of filtering failed runs out of the prediction", async () => {
  const f = fixture();
  f.after[5]!.conclusion = "failure";
  f.after[2]!.conclusion = "failure";
  const md = report(await f.run());
  expect(md).toContain("| Wiederholung auf main | 1 | 0 | 1 | 0 | 0.0 |");
  expect(md).toContain("e2e-offline-file failure");
});

test("a failed or cancelled PR job is never counted as saved or as proof for main", async () => {
  const f = fixture();
  f.before[4]!.conclusion = "failure";
  expect(report(await f.run())).toContain("| PR rückblickend | 1 | 0 | 1 | 0 | 0.0 |");
  f.before[4]!.conclusion = "cancelled";
  f.before[4]!.runner_id = 0;
  const result = await f.run();
  expect(result[0]?.omit).toEqual([]);
  expect(report(result)).toContain("| PR rückblickend | 1 | 0 | 0 | 1 | 0.0 |");
});

test("foreign, incomplete, late or incompatible evidence always retains all main jobs", async () => {
  const changes: ((f: ReturnType<typeof fixture>) => void)[] = [
    f => { f.pr.head_repository = null; },
    f => { f.pull.head.repo = { full_name: "fork/other" }; },
    f => { f.pull.merged_at = "2026-12-30T09:04:59Z"; },
    f => { f.landed.commit.tree.sha = main; },
    f => { f.pr.workflow_id++; },
    f => { f.tested.parents[1]!.sha = main; },
    f => { f.before[1]!.conclusion = "failure"; },
    f => { f.before[2]!.conclusion = "skipped"; },
    f => { f.before[3]!.run_attempt = 2; },
    f => { f.after[3]!.labels = ["ubuntu-latest"]; },
    f => { f.logs.set(24, log(main, "20261223.12")); },
    f => { f.logs.set(15, log(head)); },
    f => { f.logs.delete(10); },
    f => { f.after.pop(); },
  ];
  for (const change of changes) {
    const f = fixture();
    change(f);
    expect((await f.run())[0]?.omit).toEqual([]);
  }
});

test("only the current job set and the first attempt can inform a comparison", async () => {
  const f = fixture();
  f.before.push({ ...f.before[3]!, name: "e2e-extra" });
  expect((await f.run()).every(s => !s.omit.length)).toBe(true);
  f.pr.event = "workflow_dispatch";
  f.push.head_branch = "feature";
  expect(await f.run()).toEqual([]);
});

test("infrastructure failures remain visible without publishing logs", async () => {
  const f = fixture();
  f.after[4]!.steps = [{ name: "Install Playwright system dependencies", conclusion: "failure" }];
  f.after[4]!.conclusion = "failure";
  f.logs.set(24, log(main) + "\nnever-echo-log-content");
  const md = report(await f.run());
  expect(md).toContain("**Fehler übersehen**");
  expect(md).toContain("Playwright-Systempakete");
  expect(md).not.toContain("never-echo-log-content");
});

test("the two rename specs have different owners in the agent suite", () => {
  expect(omittedForFiles([modified("apps/app/e2e/new-map-save-target-t882.spec.ts")])).toContain("e2e-agent-gate");
  expect(omittedForFiles([modified("apps/app/e2e/cross-map-save-target-t882.spec.ts")])).not.toContain("e2e-agent-gate");
});

test("frozen prediction is independent of today's selector and the observed failure", async () => {
  const f = fixture();
  f.before[0]!.steps = [{ name: planStep, conclusion: "success" }];
  f.logs.set(10, log(merge) + "\nT01Z bloommd-e2e-plan-v1 " + main + " " + merge + " e2e-offline-cloud");
  f.before[6]!.conclusion = "failure";
  const result = await f.run();
  expect(result[1]?.omit).toEqual(["e2e-offline-cloud"]);
  expect(report(result)).toContain("| PR vorab | 1 | 0 | 1 | 0 | 0.0 |");
  expect(report(result)).toContain("| PR rückblickend | 0 |");
});

test("incomplete or blocked preflight cannot become a retrospective success", async () => {
  for (const conclusion of ["success", "failure", "skipped"]) {
    const f = fixture();
    f.before[0]!.steps = [{ name: planStep, conclusion }];
    expect((await f.run()).every(s => !s.omit.length)).toBe(true);
  }
});

test("the report measures setup cost and flags blocked PRs without an independent audit failure", async () => {
  const f = fixture();
  f.before[0]!.steps = [
    { name: "Set up Bun for the optional PR preflight", conclusion: "success", started_at: "2026-12-30T09:02:01Z" },
    { name: planStep, conclusion: "failure", completed_at: "2026-12-30T09:02:06Z" },
  ];
  f.before[0]!.conclusion = "failure";
  const audit = { name: "Audit workspace dependencies", conclusion: "success" };
  f.before[1]!.steps = [audit];
  const md = report(await f.run());
  expect(md).toContain("5.0 Sekunden. Fehlgeschlagene Vorprüfungen · 1");
  expect(md).toContain("**Abgleich prüfen**");
  audit.conclusion = "failure";
  expect(report(await f.run())).not.toContain("**Abgleich prüfen**");
});
