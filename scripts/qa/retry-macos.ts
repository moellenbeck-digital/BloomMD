// #1504. Only GitHub's own job and check metadata can authorize a retry.
interface Run {
  id: number;
  path: string;
  event: string;
  head_repository: { full_name: string } | null;
  head_branch: string;
  head_sha: string;
  status: string;
  conclusion: string;
  run_attempt: number;
}

interface Job {
  id: number;
  name: string;
  status: string;
  conclusion: string;
  run_attempt: number;
  runner_id: number;
  runner_name: string;
  labels: string[];
  steps: unknown[];
}

type Request = (path: string, method?: "POST") => Promise<unknown>;

export async function retryUnassignedMac(repo: string, runId: number, request: Request, delay: () => Promise<void>) {
  if (!Number.isSafeInteger(runId) || runId <= 0) throw new Error("Invalid workflow run ID");
  const path = `actions/runs/${runId}`;
  const run = await request(path) as Run;
  const name = run.path === ".github/workflows/ios.yml" ? "simulator"
    : run.path === ".github/workflows/desktop.yml" ? "macOS (arm64)" : null;
  if (!name || run.head_repository?.full_name !== repo || run.status !== "completed" ||
      run.conclusion !== "failure" || run.run_attempt !== 1 ||
      !(run.event === "pull_request" || (run.event === "push" && run.head_branch === "main"))) return false;

  const { jobs, total_count } = await request(`${path}/jobs?per_page=100`) as { jobs: Job[]; total_count: number };
  const failed = jobs.filter((job) => job.conclusion !== "success");
  const job = failed[0];
  if (jobs.length !== total_count || failed.length !== 1 || !job || job.name !== name ||
      job.status !== "completed" || job.conclusion !== "cancelled" || job.run_attempt !== 1 ||
      job.runner_id !== 0 || job.runner_name !== "" || job.steps?.length !== 0 ||
      job.labels.length !== 1 || job.labels[0] !== "macos-26" || !Number.isSafeInteger(job.id)) return false;

  const annotations = await request(`check-runs/${job.id}/annotations`) as { annotation_level: string; message: string }[];
  if (!annotations.some((a) => a.annotation_level === "failure" && a.message === "The job was not acquired by Runner of type hosted even after multiple attempts") ||
      !annotations.some((a) => a.annotation_level === "notice" && a.message.startsWith("Due to capacity constraints, jobs targeting macOS arm64 runners"))) return false;

  await delay();
  // Never supersede a newer commit or a manual retry while waiting for capacity.
  if (run.event === "push") {
    const head = await request("commits/main") as { sha: string };
    if (head.sha !== run.head_sha) return false;
  } else {
    const head = encodeURIComponent(`${repo.split("/")[0]}:${run.head_branch}`);
    const pulls = await request(`pulls?state=open&head=${head}`) as { head: { sha: string } }[];
    if (pulls.length !== 1 || pulls[0]?.head.sha !== run.head_sha) return false;
  }
  const current = await request(path) as Run;
  if (current.run_attempt !== 1 || current.status !== "completed" || current.conclusion !== "failure") return false;
  await request(`actions/jobs/${job.id}/rerun`, "POST");
  return true;
}

if (import.meta.main) {
  const repository = process.env.GITHUB_REPOSITORY!;
  const event = await Bun.file(process.env.GITHUB_EVENT_PATH!).json() as { workflow_run: { id: number } };
  const retried = await retryUnassignedMac(repository, event.workflow_run.id, async (path, method) => {
    const result = await fetch(`https://api.github.com/repos/${repository}/${path}`, {
      method: method ?? "GET",
      headers: { Authorization: `Bearer ${process.env.GH_TOKEN}`, Accept: "application/vnd.github+json" },
      redirect: "error",
    });
    if (!result.ok) throw new Error(`GitHub API returned HTTP ${result.status}`);
    if (method !== "POST") return result.json();
  }, () => Bun.sleep(60_000));
  console.log(retried ? "Requested a new macOS runner for the unassigned job." : "No eligible job to retry.");
}
