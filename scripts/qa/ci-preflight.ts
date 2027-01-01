// #1539: fail fast only on positive evidence. The independent verify job still runs both audits.
import { readFileSync } from "node:fs";

const ignored = "GHSA-gcqx-w48m-w2h4";
export const parts = ["e2e-core", "e2e-offline-file", "e2e-offline-cloud", "e2e-agent-gate"];
export const planStep = "Record E2E prediction and check workspace advisories";
const sha = /^[a-f0-9]{40}$/;

export function auditVerdict(code: number | null, stdout: string, stderr: string) {
  if (stderr.trim() || (code !== 0 && code !== 1)) return "unknown";
  let result: unknown;
  try {
    result = JSON.parse(stdout);
  } catch {
    return "unknown";
  }
  if (!result || typeof result !== "object" || Array.isArray(result)) return "unknown";
  const lists = Object.values(result);
  if (!lists.length) return code === 0 ? "clean" : "unknown";
  if (code !== 1) return "unknown";
  for (const list of lists) {
    if (!Array.isArray(list) || !list.length) return "unknown";
    for (const finding of list) {
      if (!Number.isSafeInteger(finding?.id) || typeof finding.url !== "string" ||
          !/^https:\/\/github\.com\/advisories\/GHSA-[a-z0-9]{4}-[a-z0-9]{4}-[a-z0-9]{4}$/.test(finding.url) ||
          finding.url.endsWith(ignored) || !["low", "moderate", "high", "critical"].includes(finding.severity)) return "unknown";
    }
  }
  return "blocked";
}

export function workspaceAudit() {
  const pkg = JSON.parse(readFileSync("package.json", "utf8")) as { packageManager: string };
  if (pkg.packageManager !== "bun@" + Bun.version) return "unknown";
  const audit = Bun.spawnSync([process.execPath, "audit", "--ignore", ignored, "--json"], { timeout: 15_000 });
  return auditVerdict(audit.exitCode, audit.stdout.toString(), audit.stderr.toString());
}

// #1530: these proposals never control job admission. Core always stays in the plan.
type FileChange = { filename: string; status: string };
// A small allowlist is intentional. A move, a deletion or a truncated diff could hide another owner.
export function omittedForFiles(files: FileChange[] | undefined): string[] {
  if (!files?.length || files.length >= 100) return [];
  const keep = new Set(["e2e-core"]);
  for (const { filename, status } of files) {
    if (status !== "modified" && status !== "added") return [];
    if (/^apps\/marketing\/content\/(blog|news|docs)\/[a-zA-Z0-9._-]+\.md$/.test(filename)) continue;
    if (filename === "apps/app/e2e/new-map-save-target-t882.spec.ts") continue;
    if (filename === "apps/app/e2e/metadaten-unberuehrt-t1462.spec.ts") keep.add("e2e-offline-file");
    else if (filename === "apps/app/e2e/remote-mcp-t1301.spec.ts" ||
      filename === "apps/app/e2e/cross-map-save-target-t882.spec.ts") keep.add("e2e-agent-gate");
    else return [];
  }
  return parts.filter(name => !keep.has(name));
}

export function planFromDiff(diff: string): string[] {
  const fields = diff.split("\0");
  if (fields.pop() !== "" || fields.length % 2 !== 0) return [];
  const files: FileChange[] = [];
  for (let i = 0; i < fields.length; i += 2) {
    const status = fields[i];
    if (status !== "A" && status !== "M") return [];
    files.push({ status: status === "A" ? "added" : "modified", filename: fields[i + 1]! });
  }
  return omittedForFiles(files);
}

const prefix = "bloommd-e2e-plan-v1 ";

export function recordPlan(base: string, commit: string) {
  if (!sha.test(base) || !sha.test(commit)) return;
  // --no-renames represents moves as deletion + addition, both visible even for unusual paths.
  const diff = Bun.spawnSync(["git", "diff", "--no-renames", "--name-status", "-z", base, commit, "--"]);
  if (diff.exitCode !== 0) return;
  const omit = planFromDiff(diff.stdout.toString());
  console.log(prefix + [base, commit, omit.join(",") || "none"].join(" "));
}

// Reject missing, duplicate, foreign and malformed records. Do not silently re-plan completed runs.
export function readPlan(log: string, base: string, commit: string) {
  const records = log.split(/\r?\n/).map(line => line.replace(/^\S+Z /, "")).filter(line => line.startsWith(prefix));
  const expected = prefix + base + " " + commit + " ";
  if (records.length !== 1 || !records[0]?.startsWith(expected)) return;
  const list = records[0].slice(expected.length);
  if (list === "none") return [];
  const omit = list.split(",");
  if (new Set(omit).size !== omit.length || omit.some(name => !parts.slice(1).includes(name))) return;
  return omit;
}

if (import.meta.main) {
  const [base, commit] = process.argv.slice(2);
  if (base && commit) recordPlan(base, commit);

  const verdict = workspaceAudit();
  if (verdict === "blocked") {
    console.error("Workspace advisories found. See verify or run bun audit --ignore " + ignored);
    // Reserve a distinct exit code. A tool crash or a missing script commonly returns 1.
    process.exitCode = base && commit ? 42 : 1;
  } else if (verdict === "unknown") {
    console.warn("Workspace audit inconclusive. Keep the full checks.");
    process.exitCode = 2;
  } else {
    console.log("Workspace audit clean.");
  }
}
