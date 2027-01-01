// #1530. Compare predictions with observed outcomes. Never use this report as a check or an approval.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { omittedForFiles, parts, planStep, readPlan } from "./ci-preflight";

const repo = "moellenbeck-digital/BloomMD";
const sha = /^[a-f0-9]{40}$/;
const exec = promisify(execFile);

export interface Run {
  id: number;
  workflow_id: number;
  path: string;
  event: string;
  head_sha: string;
  head_branch: string;
  head_repository: { full_name: string } | null;
  created_at: string;
  status: string;
}

export interface Job {
  id: number;
  name: string;
  run_attempt: number;
  runner_id: number;
  labels: string[];
  conclusion: string | null;
  created_at: string;
  started_at: string | null;
  completed_at: string | null;
  steps?: { name: string; conclusion: string | null; started_at?: string | null; completed_at?: string | null }[];
}

interface Commit {
  sha: string;
  parents: { sha: string }[];
  commit: { tree: { sha: string } };
  files?: { filename: string; status: string }[];
}

interface Pull {
  number: number;
  head: { sha: string; repo: { full_name: string } | null };
  base: { ref: string; repo: { full_name: string } };
  merged_at: string | null;
  merge_commit_sha: string;
}

interface Sample {
  run: Run;
  jobs: Job[];
  commit?: Commit;
  pr?: number;
  frozen?: boolean;
  reason: string;
  omit: string[];
}

// Only read the pinned checkout's output, never a branch's current head or a PR artifact.
export function checkout(log: string) {
  const match = log.match(/\[command\]\/usr\/bin\/git log -1 --format=%H\r?\n\S+Z ([a-f0-9]{40})\r?$/m);
  const ref = log.match(/\+([a-f0-9]{40}):refs\/remotes\/pull\/(\d+)\/merge\b/);
  const image = log.match(/##\[group\]Runner Image\r?\n\S+Z Image: (ubuntu-[\d.]+)\r?\n\S+Z Version: ([\d.]+)\r?$/m);
  return {
    commit: match?.[1],
    pr: ref && ref[1] === match?.[1] ? Number(ref[2]) : undefined,
    image: image ? image[1] + "@" + image[2] : undefined,
  };
}

function job(sample: Sample, name: string) {
  return sample.jobs.find(j => j.name === name);
}

function comparable(sample: Sample) {
  const names = sample.jobs.filter(j => j.name.startsWith("e2e-")).map(j => j.name);
  return names.length === parts.length && parts.every(name => names.includes(name)) &&
    sample.jobs.every(j => j.run_attempt === 1) &&
    ["changes", "verify", "full-e2e"].every(name => sample.jobs.filter(j => j.name === name).length === 1);
}

function greenBefore(sample: Sample, merged: string) {
  return comparable(sample) && ["changes", "verify", "full-e2e", ...parts].every(name => {
    const j = job(sample, name);
    return j?.conclusion === "success" && j.completed_at && Date.parse(j.completed_at) <= Date.parse(merged);
  });
}

type Read = (path: string) => Promise<string>;
const read: Read = async path => {
  // Job logs contain ANSI sequences. Never forward raw logs or command errors into the report.
  const { stdout } = await exec("gh", ["api", "--allow-escape-sequences", "repos/" + repo + "/" + path],
    { maxBuffer: 16 * 1024 * 1024, timeout: 45_000 });
  return stdout;
};

async function evidence(sample: Sample, name: string, get: Read) {
  const j = job(sample, name);
  if (!j?.runner_id || !Number.isSafeInteger(j.id)) return;
  const log = await get("actions/jobs/" + j.id + "/logs");
  return { ...checkout(log), log: name === "changes" ? log : "" };
}

async function inspect(run: Run, get: Read): Promise<Sample> {
  const sample: Sample = { run, jobs: [], omit: [], reason: "Daten fehlen" };
  try {
    const data: { jobs: Job[]; total_count: number } = JSON.parse(await get("actions/runs/" + run.id + "/attempts/1/jobs?per_page=100"));
    if (data.jobs.length !== data.total_count) return sample;
    sample.jobs = data.jobs;
    const preflight = job(sample, "changes")?.steps?.find(step => step.name === planStep);
    if (preflight?.conclusion === "failure") {
      sample.reason = "Vorprüfung fehlgeschlagen – keine E2E-Prognose gewertet";
      return sample;
    }
    if (!comparable(sample) || job(sample, "changes")?.conclusion !== "success") {
      sample.reason = "Unvollständige oder abweichende Jobliste";
      return sample;
    }
    if (run.head_repository?.full_name !== repo || run.path !== ".github/workflows/ci.yml" || !sha.test(run.head_sha)) {
      sample.reason = "Unbekannte Herkunft";
      return sample;
    }
    const source = await evidence(sample, "changes", get);
    if (!source?.commit || (run.event === "pull_request" ? !source.pr : source.commit !== run.head_sha)) return sample;
    const commit: Commit = JSON.parse(await get("commits/" + source.commit + "?per_page=100"));
    if (commit.sha !== source.commit || !sha.test(commit.commit.tree.sha)) return sample;
    if (run.event === "pull_request") {
      if (commit.parents.length !== 2 || commit.parents[1]?.sha !== run.head_sha) return sample;
      sample.pr = source.pr;
      if (preflight) {
        const plan = readPlan(source.log, commit.parents[0]!.sha, source.commit);
        if (preflight.conclusion !== "success" || !plan) return sample;
        sample.frozen = true;
        sample.omit = plan;
      } else {
        sample.omit = omittedForFiles(commit.files);
      }
      sample.reason = sample.omit.length ? "PR #" + sample.pr + (preflight ? " vorab" : " rückblickend") : "Breite oder unbekannte Änderung";
    } else sample.reason = "Kein eindeutiger grüner PR im Zeitraum";
    sample.commit = commit;
  } catch {
    console.warn("GitHub-Daten unvollständig für Lauf " + run.id + ". Keine Auswahl.");
  }
  return sample;
}

async function comparePush(push: Sample, samples: Sample[], get: Read) {
  if (!push.commit) return;
  try {
    const pulls: Pull[] = JSON.parse(await get("commits/" + push.run.head_sha + "/pulls?per_page=100"));
    if (pulls.length !== 1) return;
    const pull = pulls[0]!;
    if (!pull.merged_at || pull.merge_commit_sha !== push.run.head_sha || pull.head.repo?.full_name !== repo ||
        pull.base.repo.full_name !== repo || pull.base.ref !== "main") return;
    const merged = pull.merged_at;
    const candidates = samples.filter(s => s.pr === pull.number && s.run.head_sha === pull.head.sha &&
      s.run.workflow_id === push.run.workflow_id && greenBefore(s, merged));
    if (candidates.length !== 1) return;
    const pr = candidates[0]!;
    if (!pr.commit || pr.commit.commit.tree.sha !== push.commit.commit.tree.sha) {
      push.reason = "Anderer Git-Tree";
      return;
    }
    push.reason = "Checkout oder Umgebung abweichend";
    for (const name of parts) {
      const [a, b] = await Promise.all([evidence(pr, name, get), evidence(push, name, get)]);
      if (!a?.image?.startsWith("ubuntu-24.04@") || a.image !== b?.image || a.commit !== pr.commit.sha || b.commit !== push.run.head_sha ||
          a.pr !== pull.number || [pr, push].some(s => job(s, name)?.labels.join() !== "ubuntu-24.04")) return;
    }
    push.omit = [...parts];
    push.reason = "Wiederholung nach PR #" + pull.number;
  } catch {
    push.reason = "Vergleichsdaten fehlen";
    console.warn("PR-Vergleich unvollständig für Lauf " + push.run.id + ". Keine Auswahl.");
  }
}

async function mapLimited<T, U>(values: T[], fn: (value: T) => Promise<U>) {
  const results: U[] = [];
  for (let i = 0; i < values.length; i += 4) results.push(...await Promise.all(values.slice(i, i + 4).map(fn)));
  return results;
}

export async function analyze(runs: Run[], get: Read = read) {
  const eligible = runs.filter(r => r.status === "completed" && (r.event === "pull_request" ||
    (r.event === "push" && r.head_branch === "main")));
  const samples = await mapLimited(eligible, r => inspect(r, get));
  await mapLimited(samples.filter(s => s.run.event === "push"), s => comparePush(s, samples, get));
  return samples;
}

function minutes(start: string | null, end: string | null) {
  if (!start || !end) return;
  const milliseconds = Date.parse(end) - Date.parse(start);
  return milliseconds >= 0 ? milliseconds / 60_000 : undefined;
}

function active(j: Job) {
  return j.runner_id ? minutes(j.started_at, j.completed_at) : undefined;
}

function median(values: (number | undefined)[]) {
  const sorted = values.filter((x): x is number => x !== undefined).sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length ? ((sorted[mid]! + sorted[Math.floor((sorted.length - 1) / 2)]!) / 2).toFixed(1) : "–";
}

export function report(samples: Sample[]) {
  const jobs = samples.flatMap(s => s.jobs);
  const candidates = samples.filter(s => s.omit.length);
  const prs = samples.filter(s => s.run.event === "pull_request");
  const blocked: string[] = [];
  const durations: number[] = [];
  for (const sample of prs) {
    const steps = job(sample, "changes")?.steps;
    const setup = steps?.find(step => step.name === "Set up Bun for the optional PR preflight");
    const check = steps?.find(step => step.name === planStep);
    if (!check || !["failure", "success"].includes(check.conclusion ?? "")) continue;
    const elapsed = minutes(setup?.started_at ?? null, check.completed_at ?? null);
    if (elapsed !== undefined) durations.push(elapsed * 60);
    if (check.conclusion === "failure") {
      const audit = job(sample, "verify")?.steps?.find(step => step.name === "Audit workspace dependencies");
      const status = audit?.conclusion ?? "unbekannt";
      const flag = status === "failure" ? "" : "**Abgleich prüfen** ";
      blocked.push(`- ${flag}[${sample.run.id}](https://github.com/${repo}/actions/runs/${sample.run.id}/attempts/1) – Workspace-Audit in verify · ${status}`);
    }
  }
  const feedback = prs.flatMap(s => {
    const checks = [job(s, "verify"), job(s, "full-e2e")];
    if (!checks.every(j => j?.conclusion === "success" && j.completed_at)) return [];
    return [minutes(s.run.created_at, checks.map(j => j!.completed_at!).sort()[1]!)];
  });
  const lines = [
    "# BloomMD – CI-Vergleich",
    "",
    "Die Testauswahl ist eine Simulation. Zeiten in den Tabellen in Minuten, jeweils erster Versuch. Keine Freigabe zum Überspringen von Jobs.",
    "",
    samples.length + " abgeschlossene Läufe, davon " + candidates.length + " mit möglicher Reduktion.",
    "",
    "Zeit bis verify und full-e2e grün waren (Median, " + feedback.length + " PR-Läufe) · " + median(feedback) + " Minuten.",
    "",
    "| Job | Gestartet | Wartezeit (Median) | Laufzeit (Median) | Aktiv gesamt |",
    "|---|---:|---:|---:|---:|",
  ];
  for (const name of ["changes", "verify", ...parts, "full-e2e"]) {
    const group = jobs.filter(j => j.name === name && j.runner_id && active(j) !== undefined);
    const wait = median(group.map(j => minutes(j.created_at, j.started_at)));
    const total = group.reduce((sum, j) => sum + active(j)!, 0);
    lines.push(`| ${name} | ${group.length} | ${wait} | ${median(group.map(active))} | ${total.toFixed(1)} |`);
  }
  lines.push("", "## PR-Vorprüfung", "",
    `Bun-Setup bis Ende der Vorprüfung (Median, ${durations.length} Messungen) · ${median(durations)} Sekunden. Fehlgeschlagene Vorprüfungen · ${blocked.length}.`,
    "", ...blocked, "", "## E2E-Prognosen", "",
    "| Prognose | Läufe | Davon vollständig grün in den ausgelassenen Jobs | Fehler in ausgelassenen Jobs | Nicht auswertbare Läufe | Potenzial bei Grün |",
    "|---|---:|---:|---:|---:|---:|");
  const details: string[] = [];
  const groups = [
    ["PR vorab", candidates.filter(s => s.frozen)],
    ["PR rückblickend", candidates.filter(s => s.run.event === "pull_request" && !s.frozen)],
    ["Wiederholung auf main", candidates.filter(s => s.run.event === "push")],
  ] as const;
  for (const [label, group] of groups) {
    let ok = 0, missed = 0, unknown = 0, potential = 0;
    for (const s of group) {
      const proposed = s.omit.map(name => job(s, name)!);
      const failures = proposed.filter(j => j.conclusion === "failure" || j.conclusion === "timed_out");
      missed += failures.length;
      const complete = proposed.every(j => j.conclusion === "success" && active(j) !== undefined);
      if (complete) {
        ok++;
        potential += proposed.reduce((sum, j) => sum + active(j)!, 0);
      } else if (!failures.length) unknown++;
      const results = proposed.map(j => {
        const setup = j.steps?.some(step => step.name === "Install Playwright system dependencies" && step.conclusion === "failure");
        return j.name + " " + (j.conclusion ?? "unbekannt") + (setup ? " (Playwright-Systempakete)" : "");
      }).join(", ");
      const flag = failures.length ? "**Fehler übersehen** " : complete ? "" : "**Unvollständig** ";
      details.push(`- ${flag}[${s.run.id}](https://github.com/${repo}/actions/runs/${s.run.id}/attempts/1) – ${s.reason}. ${results}`);
    }
    lines.push(`| ${label} | ${group.length} | ${ok} | ${missed} | ${unknown} | ${potential.toFixed(1)} |`);
  }
  lines.push("", "Das Potenzial summiert nur die aktiven Minuten vollständig grüner Vorschläge. Jeder übersehene Fehler spricht gegen eine automatische Kürzung.",
    "", "## Läufe ohne Kürzungsvorschlag", "");
  const reasons = new Map<string, number>();
  for (const s of samples) if (!s.omit.length) reasons.set(s.reason, (reasons.get(s.reason) ?? 0) + 1);
  for (const [reason, count] of reasons) lines.push("- " + count + " × " + reason);
  lines.push("", "## Zum Auslassen vorgeschlagene Jobs und tatsächliche Ergebnisse", "", ...details);
  return lines.join("\n");
}

async function main() {
  const date = process.argv[2];
  if (process.argv.length > 3 || (date !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(date))) {
    throw new Error("Usage: bun scripts/qa/ci-shadow.ts [YYYY-MM-DD]");
  }
  const runs = new Map<number, Run>();
  for (let page = 1; page <= 10; page++) {
    const path = "actions/workflows/ci.yml/runs?per_page=100&page=" + page + (date ? "&created=" + date : "");
    const data: { workflow_runs: Run[]; total_count: number } = JSON.parse(await read(path));
    for (const r of data.workflow_runs) runs.set(r.id, r);
    if (!date || runs.size >= data.total_count) break;
    if (page === 10 || !data.workflow_runs.length) throw new Error("Incomplete date range");
  }
  const samples = await analyze([...runs.values()]);
  if (!samples.some(s => s.jobs.length)) throw new Error("No completed jobs available");
  console.log(report(samples));
  console.log("\nZeitraum nach Startzeit (UTC) · " + (date ?? "letzte 100 Workflow-Läufe") + " · Stand " + new Date().toISOString());
}

if (import.meta.main) {
  main().catch(error => {
    console.error(error instanceof Error && !("cmd" in error) ? error.message : "GitHub API unavailable. Check gh auth status.");
    process.exitCode = 1;
  });
}
