#!/usr/bin/env bun
/**
 * Nightly E2E regression against the test system (#687, `.github/workflows/e2e-regression.yml`).
 *
 * Reads the Playwright JSON report of the run and
 * - `summary`: prints a Markdown summary (passed / red / flaky / skipped, run time) for `$GITHUB_STEP_SUMMARY`;
 * - `redact`: writes the only files the workflow uploads as artifact: `report.redacted.json` (cases with cleaned
 *   error excerpts) and `summary.md`. It refuses to write when a secret value, host or hostname is still in them;
 * - `issues`: files one `bug` issue per red case (failed, timedOut, interrupted; flaky is ignored). An open issue
 *   with the same marker (HTML comment with the test id) or the same title gets a comment instead of a new issue.
 *   On a mass failure (more than 10 red cases, or more than half of the cases that ran) it files one collective
 *   issue instead, or comments on the open one. `--max-issues` limits new issues only; comments do not count.
 *   `--dry-run` only prints what it would do; it still reads the open issues (read-only) when `gh` can.
 *
 * Usage:
 *   bun scripts/qa/e2e-regression-issues.ts summary --report <report.json>
 *   bun scripts/qa/e2e-regression-issues.ts redact --report <report.json> --out-dir <dir>
 *   bun scripts/qa/e2e-regression-issues.ts issues --report <report.json> --run-url <url> [--repo owner/name]
 *     [--dry-run] [--max-issues 20] [--file-prefix apps/app/e2e/]
 *
 * Everything this script prints or writes has ANSI codes removed and the values of secret-like environment variables
 * (base URL, tokens, keys, database URLs; for URLs also origin, host and hostname) replaced by `<NAME>`. The repository
 * is public: issues, job logs, step summaries and artifacts can all be read by anyone. The raw Playwright output (HTML
 * report, traces, screenshots) is never uploaded.
 */

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

// --- Playwright JSON report (the subset this script reads) -----------------------------------------------------------

export interface PwLocation {
  file?: string;
  line?: number;
  column?: number;
}

export interface PwError {
  message?: string;
  stack?: string;
  value?: string;
  location?: PwLocation;
}

export interface PwResult {
  status?: string;
  duration?: number;
  retry?: number;
  error?: PwError;
  errors?: PwError[];
}

export interface PwTest {
  projectName?: string;
  expectedStatus?: string;
  status?: string;
  results?: PwResult[];
}

export interface PwSpec {
  title: string;
  id?: string;
  file?: string;
  line?: number;
  column?: number;
  tags?: string[];
  tests?: PwTest[];
}

export interface PwSuite {
  title: string;
  file?: string;
  line?: number;
  specs?: PwSpec[];
  suites?: PwSuite[];
}

export interface PwReport {
  suites?: PwSuite[];
  errors?: PwError[];
  stats?: { startTime?: string; duration?: number };
}

// --- Parsing ---------------------------------------------------------------------------------------------------------

export type Outcome = "passed" | "failed" | "timedOut" | "interrupted" | "flaky" | "skipped";
export const RED_OUTCOMES: readonly Outcome[] = ["failed", "timedOut", "interrupted"];

export interface CaseResult {
  /** Stable id from file and title path (not the project): the marker of the issue. */
  id: string;
  titlePath: string[];
  title: string;
  /** `@t<nr>` marks from the title and the Playwright tags, in order, without duplicates. */
  marks: string[];
  file: string;
  line?: number;
  project: string;
  outcome: Outcome;
  durationMs: number;
  /** Raw error text of the last attempt (message and stack), not yet cleaned. */
  error: string;
}

export interface ParsedReport {
  cases: CaseResult[];
  counts: Record<Outcome, number>;
  durationMs: number;
  /** Start of the run (ISO), from the report stats. */
  startTime?: string;
  /** Errors outside of a test (config, global setup, worker crash). */
  topErrors: string[];
}

/** Outcome of one test in one project; based on the last attempt so interrupted runs count as red (#687). */
export function classify(test: PwTest): Outcome {
  if (test.status === "flaky") return "flaky";
  const last = test.results?.at(-1);
  if (!last || last.status === "skipped") return "skipped";
  if (last.status === "interrupted") return "interrupted";
  if (test.status === "expected") return "passed";
  if (last.status === "timedOut") return "timedOut";
  return "failed";
}

export function stableId(file: string, titlePath: string[]): string {
  return `e2e-${createHash("sha256").update([file, ...titlePath].join("\u0000")).digest("hex").slice(0, 12)}`;
}

export function marksOf(titlePath: string[], tags: string[] = []): string[] {
  const found = [...titlePath.join(" ").matchAll(/@t\d+\b/g)].map((m) => m[0]);
  for (const tag of tags) {
    const normalized = tag.startsWith("@") ? tag : `@${tag}`;
    if (/^@t\d+$/.test(normalized)) found.push(normalized);
  }
  return [...new Set(found)];
}

function errorText(result: PwResult | undefined): string {
  if (!result) return "";
  const errors = result.errors?.length ? result.errors : result.error ? [result.error] : [];
  return errors
    .map((e) => {
      const message = e.message ?? e.value ?? "";
      // The stack usually repeats the message; keep only the lines after it.
      const stack = e.stack && e.message && e.stack.startsWith(e.message) ? e.stack.slice(e.message.length) : (e.stack ?? "");
      return [message, stack.trim()].filter(Boolean).join("\n");
    })
    .filter(Boolean)
    .join("\n\n");
}

export function parseReport(report: PwReport): ParsedReport {
  const cases: CaseResult[] = [];
  const walk = (suite: PwSuite, describes: string[], depth: number) => {
    // Top-level suites are files (title = file path); deeper ones are `test.describe` blocks.
    const path = depth === 0 ? describes : [...describes, suite.title];
    for (const spec of suite.specs ?? []) {
      const titlePath = [...path, spec.title].filter((t) => t !== "");
      const file = spec.file ?? suite.file ?? suite.title;
      for (const test of spec.tests ?? []) {
        const last = test.results?.at(-1);
        cases.push({
          id: stableId(file, titlePath),
          titlePath,
          title: titlePath.join(" › "),
          marks: marksOf(titlePath, spec.tags),
          file,
          line: spec.line,
          project: test.projectName ?? "",
          outcome: classify(test),
          durationMs: (test.results ?? []).reduce((sum, r) => sum + (r.duration ?? 0), 0),
          error: errorText(last),
        });
      }
    }
    for (const child of suite.suites ?? []) walk(child, path, depth + 1);
  };
  for (const suite of report.suites ?? []) walk(suite, [], 0);

  const counts: Record<Outcome, number> = { passed: 0, failed: 0, timedOut: 0, interrupted: 0, flaky: 0, skipped: 0 };
  for (const c of cases) counts[c.outcome] += 1;
  return {
    cases,
    counts,
    durationMs: report.stats?.duration ?? 0,
    startTime: report.stats?.startTime,
    topErrors: (report.errors ?? []).map((e) => e.message ?? e.value ?? "").filter(Boolean),
  };
}

/** Red cases, one per stable id (several projects of one test become one issue). */
export function redCases(parsed: ParsedReport): CaseResult[] {
  const seen = new Set<string>();
  return parsed.cases.filter((c) => {
    if (!RED_OUTCOMES.includes(c.outcome) || seen.has(c.id)) return false;
    seen.add(c.id);
    return true;
  });
}

// --- Cleaning --------------------------------------------------------------------------------------------------------

// CSI sequences (colours, cursor) and OSC sequences (hyperlinks) that Playwright writes into error messages.
const ANSI = /\u001b\[[0-?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g;

export function stripAnsi(text: string): string {
  return text.replace(ANSI, "");
}

export function truncate(text: string, maxChars = 1500, maxLines = 40): string {
  let lines = text.split("\n");
  let cut = false;
  if (lines.length > maxLines) {
    lines = lines.slice(0, maxLines);
    cut = true;
  }
  let out = lines.join("\n");
  if (out.length > maxChars) {
    out = out.slice(0, maxChars);
    cut = true;
  }
  return cut ? `${out.trimEnd()}\n… (gekürzt)` : out;
}

const SECRET_ENV_NAMES = [
  "PLAYWRIGHT_BASE_URL",
  "PLAYWRIGHT_MARKETING_URL",
  "PLAYWRIGHT_RESEND_API_KEY",
  "PLAYWRIGHT_T274_DATABASE_URL",
  "PLAYWRIGHT_T274_RESEND_FROM_EMAIL",
  "PLAYWRIGHT_T274_MAIL_BASE",
  "PLAYWRIGHT_MAIL_OUTBOX",
];
const SECRET_ENV_PATTERN = /(TOKEN|SECRET|PASSWORD|API_KEY|DATABASE_URL)$/;

/** Name → value of the environment variables whose values must not appear in an issue. */
export function secretsFromEnv(env: Record<string, string | undefined>): Array<[string, string]> {
  return Object.entries(env)
    .filter(([name, value]) => value && value.trim().length >= 6 && (SECRET_ENV_NAMES.includes(name) || SECRET_ENV_PATTERN.test(name)))
    .map(([name, value]) => [name, (value as string).trim()]);
}

/**
 * The strings of one secret that must not appear: the value itself and, for a URL, its origin (with and without
 * port), host (with port) and hostname (without port). Error texts often name only the hostname, e.g.
 * `net::ERR_NAME_NOT_RESOLVED test.example.org`. Strings shorter than 6 characters are left out (too many false hits).
 */
export function secretVariants(value: string): string[] {
  const variants = [value];
  try {
    const url = new URL(value);
    if (url.hostname) {
      variants.push(url.origin, `${url.protocol}//${url.hostname}`, url.host, url.hostname);
      // `new URL` lowercases the host; the text may carry it as written in the secret.
      const written = /^[a-z][a-z0-9+.-]*:\/\/(?:[^/@?#]*@)?([^/?#]+)/i.exec(value)?.[1];
      if (written) variants.push(written, written.replace(/:\d+$/, ""));
    }
  } catch {
    // not a URL
  }
  return [...new Set(variants)].filter((v) => v.length >= 6);
}

export function redact(text: string, secrets: Array<[string, string]>): string {
  const pairs: Array<[string, string]> = [];
  for (const [name, value] of secrets) for (const variant of secretVariants(value)) pairs.push([variant, `<${name}>`]);
  pairs.sort((a, b) => b[0].length - a[0].length);
  let out = text;
  for (const [value, placeholder] of pairs) out = out.split(value).join(placeholder);
  return (
    out
      // Checkout path of the runner (stack traces): keep the repository-relative path only.
      .replace(/\/home\/runner\/work\/[^/\s]+\/[^/\s]+\//g, "")
      // Credentials in any URL, and database URLs as a whole.
      .replace(/\b(postgres(?:ql)?|mysql|redis):\/\/\S+/gi, "<database-url>")
      .replace(/\b([a-z][a-z0-9+.-]*:\/\/)[^\s/@:]+:[^\s/@]+@/gi, "$1<credentials>@")
      // Resend API keys and GitHub tokens, should they be printed by a test.
      .replace(/\bre_[A-Za-z0-9_]{16,}\b/g, "<resend-key>")
      .replace(/\b(gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g, "<github-token>")
  );
}

export function cleanError(raw: string, secrets: Array<[string, string]>, maxChars = 1500): string {
  return truncate(redact(stripAnsi(raw), secrets).trim(), maxChars);
}

/** Names of the secrets of which a value, origin, host or hostname still appears in `text` (case-insensitive). */
export function leaks(text: string, secrets: Array<[string, string]>): string[] {
  const lower = text.toLowerCase();
  return [...new Set(secrets.filter(([, value]) => secretVariants(value).some((v) => lower.includes(v.toLowerCase()))).map(([name]) => name))];
}

// --- Issue text and decisions ----------------------------------------------------------------------------------------

export const TITLE_PREFIX = "E2E-Regression: ";

export function issueTitle(c: CaseResult): string {
  const missing = c.marks.filter((m) => !c.title.includes(m));
  const title = `${TITLE_PREFIX}${[c.title, ...missing].join(" ")}`;
  return title.length > 240 ? `${title.slice(0, 239)}…` : title;
}

export function marker(c: CaseResult): string {
  return `<!-- e2e-regression-id: ${c.id} -->`;
}

/** A code fence longer than every backtick run in the text, so error output cannot break out of it. */
function fence(text: string): string {
  const longest = Math.max(2, ...[...text.matchAll(/`+/g)].map((m) => m[0].length));
  return "`".repeat(longest + 1);
}

function seconds(ms: number): string {
  return `${(ms / 1000).toFixed(1)} s`;
}

export interface IssueContext {
  runUrl: string;
  filePrefix: string;
  secrets: Array<[string, string]>;
}

function location(c: CaseResult, filePrefix: string): string {
  return `${filePrefix}${c.file}${c.line ? `:${c.line}` : ""}`;
}

export function issueBody(c: CaseResult, ctx: IssueContext): string {
  const excerpt = cleanError(c.error, ctx.secrets) || "(keine Fehlermeldung im Report)";
  const f = fence(excerpt);
  return [
    marker(c),
    "Der nächtliche E2E-Regressionslauf gegen das Testsystem `bloommd-test` ist bei diesem Fall rot.",
    "",
    `- **Test:** \`${redact(c.title, ctx.secrets)}\``,
    `- **Marke:** ${c.marks.join(" ") || "(keine @t-Marke)"}`,
    `- **Datei:** \`${location(c, ctx.filePrefix)}\``,
    `- **Projekt:** ${c.project || "(ohne)"}`,
    `- **Status:** ${c.outcome} (Laufzeit ${seconds(c.durationMs)})`,
    `- **Lauf:** ${ctx.runUrl}`,
    "",
    "**Fehler (gekürzt):**",
    "",
    `${f}text`,
    excerpt,
    f,
    "",
    "Angelegt von `.github/workflows/e2e-regression.yml` (#687). Ist dieses Issue offen und der Fall wieder rot, kommt der neue Lauf als Kommentar hierher.",
  ].join("\n");
}

export function commentBody(c: CaseResult, ctx: IssueContext): string {
  const excerpt = cleanError(c.error, ctx.secrets, 800) || "(keine Fehlermeldung im Report)";
  const f = fence(excerpt);
  return [
    marker(c),
    `Wieder rot im E2E-Regressionslauf: ${ctx.runUrl}`,
    "",
    `- **Status:** ${c.outcome} (Laufzeit ${seconds(c.durationMs)})`,
    `- **Datei:** \`${location(c, ctx.filePrefix)}\``,
    "",
    `${f}text`,
    excerpt,
    f,
  ].join("\n");
}

export interface OpenIssue {
  number: number;
  title: string;
  body?: string;
}

export type Decision = { action: "create"; title: string } | { action: "comment"; issue: number; title: string };

// --- Mass failure ----------------------------------------------------------------------------------------------------

/** More red cases than this → one collective issue instead of one issue per case. */
export const MASS_FAILURE_MIN_RED = 10;
export const MASS_FAILURE_MARKER = "<!-- e2e-regression-mass-failure -->";
export const MASS_FAILURE_TITLE_PREFIX = `${TITLE_PREFIX}Massenausfall`;
/** Upper bound for the list of test names, so the body stays below GitHub's limit of 65 536 characters. */
const MASS_FAILURE_MAX_LISTED = 200;

/** Cases that ran (not skipped), one per stable id. */
export function ranCount(parsed: ParsedReport): number {
  return new Set(parsed.cases.filter((c) => c.outcome !== "skipped").map((c) => c.id)).size;
}

/** The test system broke away during the run: more than 10 red cases, or more than half of the cases that ran. */
export function isMassFailure(parsed: ParsedReport): boolean {
  const red = redCases(parsed).length;
  return red > MASS_FAILURE_MIN_RED || red * 2 > ranCount(parsed);
}

/** Date of the run in Berlin time (YYYY-MM-DD); `now` when the report has no start time. */
export function runDate(parsed: ParsedReport, now = new Date()): string {
  const start = parsed.startTime ? new Date(parsed.startTime) : now;
  const date = Number.isNaN(start.getTime()) ? now : start;
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Berlin", year: "numeric", month: "2-digit", day: "2-digit" }).format(date);
}

export function massFailureTitle(parsed: ParsedReport, now?: Date): string {
  return `${MASS_FAILURE_TITLE_PREFIX} ${runDate(parsed, now)}`;
}

function massFailureList(reds: CaseResult[], ctx: IssueContext): string[] {
  const lines = reds
    .slice(0, MASS_FAILURE_MAX_LISTED)
    .map((c) => `- \`${redact(c.title, ctx.secrets).replace(/`/g, "'")}\` — \`${location(c, ctx.filePrefix)}\` (${c.outcome})`);
  if (reds.length > MASS_FAILURE_MAX_LISTED) lines.push(`- … und ${reds.length - MASS_FAILURE_MAX_LISTED} weitere (siehe Lauf)`);
  return lines;
}

function firstExcerpt(reds: CaseResult[], ctx: IssueContext, maxChars: number): string[] {
  const first = reds.find((c) => c.error.trim() !== "");
  if (!first) return [];
  const excerpt = cleanError(first.error, ctx.secrets, maxChars);
  const f = fence(excerpt);
  return ["", `**Erster Fehler** (\`${redact(first.title, ctx.secrets).replace(/`/g, "'")}\`, gekürzt):`, "", `${f}text`, excerpt, f];
}

export function massFailureBody(parsed: ParsedReport, ctx: IssueContext): string {
  const reds = redCases(parsed);
  return [
    MASS_FAILURE_MARKER,
    `Der nächtliche E2E-Regressionslauf gegen das Testsystem \`bloommd-test\` hat ${reds.length} rote Fälle von ${ranCount(parsed)} gelaufenen.`,
    "Das deutet auf einen Ausfall des Testsystems während des Laufs, nicht auf einzelne Fehler. Deshalb gibt es dieses eine Sammel-Issue statt eines Issues je Fall.",
    "",
    `- **Lauf:** ${ctx.runUrl}`,
    `- **Laufzeit:** ${formatDuration(parsed.durationMs)}`,
    "",
    "**Rote Fälle:**",
    "",
    ...massFailureList(reds, ctx),
    ...firstExcerpt(reds, ctx, 800),
    "",
    "Angelegt von `.github/workflows/e2e-regression.yml` (#687). Ist dieses Issue offen und der nächste Lauf wieder ein Massenausfall, kommt er als Kommentar hierher.",
  ].join("\n");
}

export function massFailureComment(parsed: ParsedReport, ctx: IssueContext): string {
  const reds = redCases(parsed);
  return [
    MASS_FAILURE_MARKER,
    `Wieder Massenausfall im E2E-Regressionslauf (${reds.length} rot von ${ranCount(parsed)} gelaufenen): ${ctx.runUrl}`,
    "",
    ...massFailureList(reds, ctx),
    ...firstExcerpt(reds, ctx, 500),
  ].join("\n");
}

/** Open collective issue (marker, else title prefix) → comment; otherwise a new one. */
export function decideMassFailure(parsed: ParsedReport, open: OpenIssue[], now?: Date): Decision {
  const title = massFailureTitle(parsed, now);
  const match = open.find((i) => i.body?.includes(MASS_FAILURE_MARKER)) ?? open.find((i) => i.title.trim().startsWith(MASS_FAILURE_TITLE_PREFIX));
  return match ? { action: "comment", issue: match.number, title } : { action: "create", title };
}

/** Per-case decisions; `limit` caps new issues only, comments on open issues always go through. */
export function planIssues(reds: CaseResult[], open: OpenIssue[], limit: number): { planned: Array<{ c: CaseResult; decision: Decision }>; skipped: CaseResult[] } {
  const planned: Array<{ c: CaseResult; decision: Decision }> = [];
  const skipped: CaseResult[] = [];
  let created = 0;
  for (const c of reds) {
    const decision = decide(c, open);
    if (decision.action === "create") {
      if (created >= limit) {
        skipped.push(c);
        continue;
      }
      created += 1;
    }
    planned.push({ c, decision });
  }
  return { planned, skipped };
}

/** Open issue with the marker of the case, else one with the same title → comment; otherwise a new issue. */
export function decide(c: CaseResult, open: OpenIssue[]): Decision {
  const title = issueTitle(c);
  const byMarker = open.find((i) => i.body?.includes(marker(c)));
  const byTitle = open.find((i) => i.title.trim() === title);
  const match = byMarker ?? byTitle;
  return match ? { action: "comment", issue: match.number, title } : { action: "create", title };
}

// --- Summary ---------------------------------------------------------------------------------------------------------

export function formatDuration(ms: number): string {
  const total = Math.round(ms / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return h > 0 ? `${h} h ${m} min ${s} s` : m > 0 ? `${m} min ${s} s` : `${s} s`;
}

export function summaryMarkdown(
  parsed: ParsedReport,
  secrets: Array<[string, string]>,
  heading = "E2E-Regression gegen das Testsystem",
  filePrefix = "apps/app/e2e/",
): string {
  const { counts } = parsed;
  const red = counts.failed + counts.timedOut + counts.interrupted;
  const lines = [
    `## ${heading}`,
    "",
    "| Ergebnis | Anzahl |",
    "| --- | ---: |",
    `| bestanden | ${counts.passed} |`,
    `| rot | ${red} (failed ${counts.failed}, timedOut ${counts.timedOut}, interrupted ${counts.interrupted}) |`,
    `| flaky (ignoriert) | ${counts.flaky} |`,
    `| übersprungen | ${counts.skipped} |`,
    `| Laufzeit | ${formatDuration(parsed.durationMs)} |`,
  ];
  const reds = redCases(parsed);
  if (reds.length > 0) {
    if (isMassFailure(parsed)) {
      lines.push("", `**Massenausfall:** ${reds.length} rot von ${ranCount(parsed)} gelaufenen Fällen. Es gibt ein Sammel-Issue statt eines Issues je Fall.`);
    }
    lines.push("", "### Rote Fälle", "");
    for (const c of reds) lines.push(`- \`${redact(c.title, secrets).replace(/`/g, "'")}\` — \`${redact(location(c, filePrefix), secrets)}\` (${c.outcome})`);
  }
  if (parsed.topErrors.length > 0) {
    lines.push("", `### Fehler außerhalb der Tests (${parsed.topErrors.length})`, "");
    for (const e of parsed.topErrors.slice(0, 5)) {
      const first = redact(stripAnsi(e), secrets).split("\n")[0]?.slice(0, 300) ?? "";
      lines.push(`- ${first.replace(/`/g, "'")}`);
    }
  }
  return `${lines.join("\n")}\n`;
}

// --- Redacted copy (the artifact) -------------------------------------------------------------------------------------

export interface RedactedReport {
  generatedBy: string;
  startTime?: string;
  durationMs: number;
  counts: Record<Outcome, number>;
  massFailure: boolean;
  cases: Array<Pick<CaseResult, "id" | "title" | "marks" | "file" | "line" | "project" | "outcome" | "durationMs" | "error">>;
  topErrors: string[];
}

/**
 * The public copy of the report: only fields this script understands, every text cleaned. Not included: stdout,
 * stderr, attachments (screenshots, traces), config and absolute paths of the Playwright report.
 */
export function redactedReport(parsed: ParsedReport, secrets: Array<[string, string]>): RedactedReport {
  const r = (text: string) => redact(stripAnsi(text), secrets);
  return {
    generatedBy: "scripts/qa/e2e-regression-issues.ts redact (#687)",
    startTime: parsed.startTime,
    durationMs: parsed.durationMs,
    counts: parsed.counts,
    massFailure: redCases(parsed).length > 0 && isMassFailure(parsed),
    cases: parsed.cases.map((c) => ({
      id: c.id,
      title: r(c.title),
      marks: c.marks,
      file: r(c.file),
      line: c.line,
      project: r(c.project),
      outcome: c.outcome,
      durationMs: c.durationMs,
      error: cleanError(c.error, secrets),
    })),
    topErrors: parsed.topErrors.map((e) => truncate(r(e).trim(), 1500)),
  };
}

/** Files of the artifact, by name. Throws when a secret is still in one of them: then nothing is written. */
export function publicFiles(parsed: ParsedReport | null, secrets: Array<[string, string]>, heading?: string, filePrefix?: string): Record<string, string> {
  const files: Record<string, string> = parsed
    ? {
        "report.redacted.json": `${JSON.stringify(redactedReport(parsed, secrets), null, 2)}\n`,
        "summary.md": summaryMarkdown(parsed, secrets, heading, filePrefix),
      }
    : { "summary.md": noReportSummary(heading) };
  for (const [name, text] of Object.entries(files)) {
    const found = leaks(text, secrets);
    if (found.length > 0) throw new Error(`${name} still contains values of ${found.join(", ")}; nothing written`);
  }
  return files;
}

function noReportSummary(heading = "E2E-Regression gegen das Testsystem"): string {
  return `## ${heading}\n\nKein Playwright-JSON-Report gefunden: Die Suite ist nicht gelaufen (siehe Log).\n`;
}

// --- CLI -------------------------------------------------------------------------------------------------------------

interface Args {
  command: string;
  report: string;
  runUrl: string;
  outDir: string;
  repo?: string;
  dryRun: boolean;
  maxIssues: number;
  filePrefix: string;
  heading?: string;
}

export function parseArgs(argv: string[]): Args {
  const args: Args = { command: argv[0] ?? "", report: "", runUrl: "", outDir: "", dryRun: false, maxIssues: 20, filePrefix: "apps/app/e2e/" };
  for (let i = 1; i < argv.length; i++) {
    const flag = argv[i];
    const value = () => {
      const v = argv[++i];
      if (v === undefined) throw new Error(`${flag} needs a value`);
      return v;
    };
    if (flag === "--report") args.report = value();
    else if (flag === "--run-url") args.runUrl = value();
    else if (flag === "--out-dir") args.outDir = value();
    else if (flag === "--repo") args.repo = value();
    else if (flag === "--dry-run") args.dryRun = true;
    else if (flag === "--max-issues") args.maxIssues = Number(value());
    else if (flag === "--file-prefix") args.filePrefix = value();
    else if (flag === "--heading") args.heading = value();
    else throw new Error(`unknown argument: ${flag}`);
  }
  if (!["summary", "redact", "issues"].includes(args.command)) throw new Error('first argument must be "summary", "redact" or "issues"');
  if (!args.report) throw new Error("--report is required");
  if (args.command === "redact" && !args.outDir) throw new Error("--out-dir is required for redact");
  if (!Number.isInteger(args.maxIssues) || args.maxIssues < 0) throw new Error("--max-issues must be a whole number >= 0");
  return args;
}

function gh(args: string[], stdin?: string): { ok: boolean; stdout: string; stderr: string } {
  const proc = Bun.spawnSync(["gh", ...args], { stdin: stdin === undefined ? "ignore" : Buffer.from(stdin), stdout: "pipe", stderr: "pipe" });
  return { ok: proc.exitCode === 0, stdout: proc.stdout.toString(), stderr: proc.stderr.toString() };
}

function repoArgs(repo?: string): string[] {
  return repo ? ["--repo", repo] : [];
}

function listOpenIssues(repo: string | undefined): OpenIssue[] | null {
  const res = gh(["issue", "list", ...repoArgs(repo), "--state", "open", "--label", "bug", "--limit", "1000", "--json", "number,title,body"]);
  if (!res.ok) return null;
  return JSON.parse(res.stdout) as OpenIssue[];
}

/** Runs one decision: prints it (dry-run) or calls gh. Returns false when gh failed. */
function apply(decision: Decision, body: string, label: string, args: Args, secrets: Array<[string, string]>): boolean {
  const prefix = args.dryRun ? "[dry-run] " : "";
  const title = redact(decision.title, secrets);
  if (decision.action === "create") {
    console.log(`${prefix}Neues Issue (Label bug): ${title}`);
    if (args.dryRun) {
      console.log(body.replace(/^/gm, "    "));
      return true;
    }
    const res = gh(["issue", "create", ...repoArgs(args.repo), "--title", title, "--label", "bug", "--body-file", "-"], body);
    if (res.ok) console.log(`  angelegt: ${res.stdout.trim()}`);
    else console.error(`::error title=E2E-Regression::Issue für ${label} nicht angelegt: ${redact(res.stderr.trim(), secrets).slice(0, 300)}`);
    return res.ok;
  }
  console.log(`${prefix}Kommentar an #${decision.issue}: ${title}`);
  if (args.dryRun) {
    console.log(body.replace(/^/gm, "    "));
    return true;
  }
  const res = gh(["issue", "comment", String(decision.issue), ...repoArgs(args.repo), "--body-file", "-"], body);
  if (res.ok) console.log(`  kommentiert: ${res.stdout.trim()}`);
  else console.error(`::error title=E2E-Regression::Kommentar an #${decision.issue} fehlgeschlagen: ${redact(res.stderr.trim(), secrets).slice(0, 300)}`);
  return res.ok;
}

function main(argv: string[]): number {
  const args = parseArgs(argv);
  const secrets = secretsFromEnv(process.env);
  if (!existsSync(args.report)) {
    if (args.command === "summary") {
      console.log(noReportSummary(args.heading));
      return 0;
    }
    if (args.command === "redact") {
      mkdirSync(args.outDir, { recursive: true });
      writeFileSync(path.join(args.outDir, "summary.md"), noReportSummary(args.heading));
      process.stdout.write(noReportSummary(args.heading));
      return 0;
    }
    console.error(`::error title=E2E-Regression::Report ${args.report} fehlt; keine Issues angelegt.`);
    return 1;
  }
  const parsed = parseReport(JSON.parse(readFileSync(args.report, "utf8")) as PwReport);

  if (args.command === "summary") {
    process.stdout.write(summaryMarkdown(parsed, secrets, args.heading, args.filePrefix));
    return 0;
  }

  if (args.command === "redact") {
    const files = publicFiles(parsed, secrets, args.heading, args.filePrefix);
    mkdirSync(args.outDir, { recursive: true });
    for (const [name, text] of Object.entries(files)) writeFileSync(path.join(args.outDir, name), text);
    process.stdout.write(files["summary.md"] ?? "");
    return 0;
  }

  if (!args.runUrl) throw new Error("--run-url is required for issues");
  const ctx: IssueContext = { runUrl: args.runUrl, filePrefix: args.filePrefix, secrets };
  const reds = redCases(parsed);
  if (reds.length === 0) {
    console.log("Keine roten Fälle: nichts zu tun.");
    return 0;
  }
  const open = listOpenIssues(args.repo);
  if (open === null) {
    if (!args.dryRun) {
      console.error("::error title=E2E-Regression::Offene Issues nicht lesbar (gh issue list); keine Issues angelegt, um Duplikate zu vermeiden.");
      return 1;
    }
    console.log("Hinweis: offene Issues nicht lesbar (gh nicht angemeldet?); Dry-run nimmt an, dass keine offen sind.");
  }

  if (isMassFailure(parsed)) {
    console.log(`Massenausfall: ${reds.length} rot von ${ranCount(parsed)} gelaufenen Fällen; ein Sammel-Issue statt eines Issues je Fall.`);
    const decision = decideMassFailure(parsed, open ?? []);
    const body = decision.action === "create" ? massFailureBody(parsed, ctx) : massFailureComment(parsed, ctx);
    return apply(decision, body, "Massenausfall", args, secrets) ? 0 : 1;
  }

  const { planned, skipped } = planIssues(reds, open ?? [], args.maxIssues);
  if (skipped.length > 0) {
    console.log(`::warning title=E2E-Regression::${skipped.length} rote Fälle ohne neues Issue: höchstens ${args.maxIssues} neue Issues je Lauf (--max-issues).`);
  }
  let failures = 0;
  for (const { c, decision } of planned) {
    const body = decision.action === "create" ? issueBody(c, ctx) : commentBody(c, ctx);
    if (!apply(decision, body, c.id, args, secrets)) failures += 1;
  }
  return failures > 0 ? 1 : 0;
}

if (import.meta.main) {
  try {
    process.exit(main(process.argv.slice(2)));
  } catch (error) {
    console.error(`e2e-regression-issues: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(2);
  }
}
