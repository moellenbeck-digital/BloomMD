// Job summary of the Playwright container trial (#1531): image pull, time from job start to test start, test duration.
// Job start and the "Initialize containers" step come from the Actions API (the same fields can be read for the existing
// e2e-agent-gate job of a run with `gh api`); the API lags for steps finished seconds ago, so the test start and end are
// written by the test step itself (TRIAL_TEST_TIMES, epoch seconds). Never fails the job.
import { appendFileSync, existsSync, readFileSync } from "node:fs";

const { GITHUB_REPOSITORY, GITHUB_RUN_ID, GITHUB_RUN_ATTEMPT, GITHUB_TOKEN, GITHUB_STEP_SUMMARY, TRIAL_JOB_NAME, TRIAL_TEST_LOG, TRIAL_TEST_TIMES } = process.env;

const seconds = (from, to) => (from && to ? Math.round((Date.parse(to) - Date.parse(from)) / 1000) : null);
const fmt = (value) => (value === null ? "n/a" : `${value} s`);
const lines = [];

try {
  const url = `https://api.github.com/repos/${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID}/attempts/${GITHUB_RUN_ATTEMPT}/jobs?per_page=100`;
  const response = await fetch(url, { headers: { authorization: `Bearer ${GITHUB_TOKEN}`, accept: "application/vnd.github+json" } });
  if (!response.ok) throw new Error(`Actions API answered ${response.status}`);
  const job = (await response.json()).jobs.find((candidate) => candidate.name === TRIAL_JOB_NAME);
  if (!job) throw new Error(`job "${TRIAL_JOB_NAME}" not in the API answer`);
  const step = (name) => job.steps.find((candidate) => candidate.name === name);
  const init = step("Initialize containers");
  const times = {};
  if (TRIAL_TEST_TIMES && existsSync(TRIAL_TEST_TIMES)) {
    for (const line of readFileSync(TRIAL_TEST_TIMES, "utf8").split("\n")) {
      const [key, value] = line.split("=");
      if (key && value) times[key] = new Date(Number(value) * 1000).toISOString();
    }
  }

  let counts = "n/a";
  if (TRIAL_TEST_LOG && existsSync(TRIAL_TEST_LOG)) {
    const found = [...readFileSync(TRIAL_TEST_LOG, "utf8").matchAll(/^\s*(\d+) (passed|failed|flaky|skipped|did not run)\b/gm)];
    counts = found.map((match) => `${match[1]} ${match[2]}`).join(", ") || "no result line";
  }

  lines.push("## Playwright container trial (#1531)", "");
  lines.push("| Measure | Value |", "| --- | --- |");
  lines.push(`| Image pull + service start ("Initialize containers": Playwright image and Postgres) | ${fmt(seconds(init?.started_at, init?.completed_at))} |`);
  lines.push(`| Job start to test start (start of the test step) | ${fmt(seconds(job.started_at, times.start))} |`);
  lines.push(`| Test duration | ${fmt(seconds(times.start, times.end))} |`);
  lines.push(`| Test cases | ${counts} |`, "");
  lines.push("<details><summary>All steps so far</summary>", "", "| Step | Seconds | Result |", "| --- | --- | --- |");
  for (const item of job.steps) lines.push(`| ${item.name} | ${fmt(seconds(item.started_at, item.completed_at))} | ${item.conclusion ?? item.status} |`);
  lines.push("", "</details>");
} catch (error) {
  lines.push("## Playwright container trial (#1531)", "", `Timings not available: ${error.message}`);
  console.log(`::warning title=Trial timings::${error.message}`);
}

const text = `${lines.join("\n")}\n`;
console.log(text);
if (GITHUB_STEP_SUMMARY) appendFileSync(GITHUB_STEP_SUMMARY, text);
