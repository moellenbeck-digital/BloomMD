#!/usr/bin/env bun
/**
 * Nightly E2E regression against the test system (#687). Called by `scripts/qa/e2e-regression-run.sh`, the entry point
 * of the CronJob in the cluster; `.github/workflows/e2e-regression.yml` only runs a self-test with fixtures.
 *
 * Reads the Playwright JSON report of the run and
 * - `summary`: prints a Markdown summary (passed / red / flaky / skipped, run time);
 * - `redact`: writes the only report files meant for publication: `report.redacted.json` (cases with cleaned
 *   error excerpts) and `summary.md`. It refuses to write when a secret value, host, hostname or IP address is still
 *   in them;
 * - `issues`: files one `bug` issue per red case (failed, timedOut, interrupted; flaky is ignored), always, up to
 *   `--max-issues` (20) new issues. An open issue (with any label or none) with the same marker (HTML comment with the
 *   test id) or the same title gets a comment instead; comments do not count against the limit. In addition, not instead, it files one
 *   collective issue (or comments on the open one) when (a) more new issues would be needed than the limit allows:
 *   it lists the red cases without an issue of their own; or (b) more than half of the cases that ran are red and at
 *   least 20 ran: a hint at a failure of the test system. The collective issue links the single issues of the run.
 *   Before every `gh issue create/comment` and before the dry-run output it checks title and body for secret values,
 *   hosts, IP addresses and absolute checkout paths; on a hit it files nothing and ends with exit code 3, without printing the value.
 *   `--dry-run` only prints what it would do; it still reads the open issues (read-only) when `gh` can, and without
 *   `gh` (or without login) assumes none are open.
 *
 * Usage:
 *   bun scripts/qa/e2e-regression-issues.ts summary --report <report.json>
 *   bun scripts/qa/e2e-regression-issues.ts redact --report <report.json> --out-dir <dir>
 *   bun scripts/qa/e2e-regression-issues.ts issues --report <report.json> --run-url <url> [--repo owner/name]
 *     [--dry-run] [--max-issues 20] [--file-prefix apps/app/e2e/]
 *   All three take `--version <label>` (#1245): the stand the run checked (dev release tag, else short SHA). It stands
 *   in the summary, `report.redacted.json` and every issue text, as it is (see `VERSION_LABEL`).
 *
 * Everything this script prints or writes has ANSI codes removed and the values of secret-like environment variables
 * (base URL, tokens, keys, database URLs; for URLs also origin, host and hostname; in any letter case) replaced by
 * `<NAME>`. Absolute paths into the checkout (`E2E_REGRESSION_ROOT`, a GitHub runner, a path under a system root such
 * as `/home/` or `/opt/` up to `apps/`, `packages/` or `scripts/` anywhere, any other absolute path only in a stack
 * frame) become repository-relative; other paths under a system root become `<pfad>` or `<pfad>/<file name>`. App
 * routes (`/maps/1`, `/docs/apps/x`) stay. IP addresses become `<ip>`: those of the
 * test system come from `E2E_TEST_SYSTEM_IPS` (resolved by the run script, `scripts/qa/e2e-regression-ips.sh`),
 * every other IPv4 or IPv6 address by pattern. Loopback and unspecified addresses (127.0.0.0/8, 0.0.0.0, ::1, ::)
 * and version numbers after a known product name (`Chrome/131.0.0.0`, `node/22.11.0`) or a `v` (`v1.2.3.4`) stay:
 * they reveal nothing.
 * Every subcommand, `summary` included, checks its output with the leak guard before printing or writing it. The repository is public: issues can be read by anyone. The raw Playwright output (HTML report, traces, screenshots) is never
 * published.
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
  annotations?: Array<{ type: string; description?: string }>;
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
  /** Raw error text of the deciding attempt (`decisiveResult`: message and stack), not yet cleaned. */
  error: string;
  /** #698: Grund der Anmerkung `nicht-messbar`, wenn ein @t698-Fall übersprungen wurde (die Zeile ist dann „nicht messbar“, nicht grün). */
  notMeasurable?: string;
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

/**
 * The attempt that decides the outcome: normally the last one. When the last attempt was skipped (a retry that the
 * global time limit cancelled) but the test is red (`status: "unexpected"`) or an earlier attempt failed, it is the
 * last attempt that ran, so a case that went red before the time limit stays red with its error (#716).
 */
export function decisiveResult(test: PwTest): PwResult | undefined {
  const results = test.results ?? [];
  const last = results.at(-1);
  if (!last || last.status !== "skipped") return last;
  // Not `findLast`: the repository compiles against ES2022.
  const ran = [...results].reverse().find((r) => r.status !== "skipped");
  if (!ran) return last;
  const red = test.status === "unexpected" || RED_OUTCOMES.includes(ran.status as Outcome);
  return red ? ran : last;
}

/** Outcome of one test in one project; based on the deciding attempt so interrupted runs count as red (#687). */
export function classify(test: PwTest): Outcome {
  if (test.status === "flaky") return "flaky";
  const last = decisiveResult(test);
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

/** @t698-Fälle, die der Lauf übersprang, tragen den Grund der Anmerkung `nicht-messbar` (ohne Anmerkung: „ohne Grund“). */
function notMeasurableOf(spec: PwSpec, test: PwTest): { notMeasurable?: string } {
  if (classify(test) !== "skipped" || !(spec.title.includes("@t698") || (spec.tags ?? []).includes("@t698"))) return {};
  const reason = test.annotations?.find((a) => a.type === "nicht-messbar")?.description?.trim();
  return { notMeasurable: reason || "übersprungen ohne Grund" };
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
        const last = decisiveResult(test);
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
          ...notMeasurableOf(spec, test),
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
  "PLAYWRIGHT_EMBEDDING_URL",
  "PLAYWRIGHT_MARKETING_URL",
  "PLAYWRIGHT_RESEND_API_KEY",
  "PLAYWRIGHT_T274_DATABASE_URL",
  "PLAYWRIGHT_T274_RESEND_FROM_EMAIL",
  "PLAYWRIGHT_T274_MAIL_BASE",
  "PLAYWRIGHT_MAIL_OUTBOX",
];
const SECRET_ENV_PATTERN = /(TOKEN|SECRET|PASSWORD|API_KEY|DATABASE_URL)$/;
/** IP addresses of the test system, separated by blanks, commas or new lines (set by the run script, never printed). */
export const IPS_ENV = "E2E_TEST_SYSTEM_IPS";
/**
 * Absolute path of the repository checkout (set by the run script): `<root>/` is cut from stack traces. Several paths
 * (physical and logical path of a symlinked checkout) are separated by new lines.
 */
export const ROOT_ENV = "E2E_REGRESSION_ROOT";
/** Roots shorter than this (e.g. `/app` in a container) are cut only in stack frames, never as a plain string. */
const SHORT_ROOT = 6;

/**
 * Name → value of the environment variables whose values must not appear in an issue; one entry per IP address and
 * one per checkout path (without trailing slash; `/` alone is ignored).
 */
export function secretsFromEnv(env: Record<string, string | undefined>): Array<[string, string]> {
  const named = Object.entries(env)
    .filter(([name, value]) => value && value.trim().length >= 6 && (SECRET_ENV_NAMES.includes(name) || SECRET_ENV_PATTERN.test(name)))
    .map(([name, value]): [string, string] => [name, (value as string).trim()]);
  const ips = (env[IPS_ENV] ?? "")
    .split(/[\s,]+/)
    .filter(Boolean)
    .map((ip): [string, string] => [IPS_ENV, ip]);
  const roots = (env[ROOT_ENV] ?? "")
    .split("\n")
    .map((root) => root.trim().replace(/\/+$/, ""))
    .filter((root) => root.length >= 2)
    .map((root): [string, string] => [ROOT_ENV, root]);
  return [...named, ...ips, ...roots];
}

// Start of an absolute path: a `file://` URL, or a `/` not after a word character, `/`, `.`, `:`, `~`, `-` or `>`, so
// relative paths, other URLs (`https://host/apps/`) and placeholders (`<pfad>/…`) stay as they are.
const PATH_START = String.raw`(?:\bfile:\/\/|(?<![\w/.:~>-]))`;
// One path segment: file name characters.
const SEGMENT = String.raw`[^\s/:'"\`()<>[\]]+`;
// Rest of a stack-frame path: file name characters up to `:<line>`.
const FRAME_REST = String.raw`[^\s:'"\`()<>[\]]*:\d+`;
// Absolute path (or `file://` URL) up to the first `apps/`, `packages/` or `scripts/` of a stack frame (`…:line`): a
// checkout in a container with any root (`/app/apps/…`). Only stack frames, so a URL path in an assertion
// (`toHaveURL('/docs/apps/x')`) stays as it is.
const CHECKOUT_PREFIX = new RegExp(String.raw`${PATH_START}(?:\/${SEGMENT})+?\/(?=(?:apps|packages|scripts)\/${FRAME_REST})`, "gi");
// Typical file system roots of runners, containers and Macs. No route of the app starts with one of them, so a path
// under such a root is a file path everywhere, not only in a stack frame.
const SYSTEM_ROOT = String.raw`\/(?:home|Users|opt|srv|var|tmp|private|root|workspace|builds|runner|mnt|usr|etc|data|Volumes|__w)`;
// Path under a system root up to the first `apps/`, `packages/` or `scripts/`, anywhere (also without line number,
// e.g. `ENOENT: open '/home/u/repo/apps/app/test-results/x'`).
const SYSTEM_CHECKOUT_PREFIX = new RegExp(
  String.raw`${PATH_START}${SYSTEM_ROOT}(?:\/${SEGMENT})*?\/(?=(?:apps|packages|scripts)\/)`,
  "gi",
);
// Any other path under a system root (outside of the repository, e.g. /opt/…/README.md, or a folder such as
// /home/<user>): replaced by `<pfad>`. The file name stays when it has an extension and at least one folder lies
// between root and file, so a user name (`/home/max.m`) never stays.
const FOREIGN_PATH = new RegExp(String.raw`${PATH_START}${SYSTEM_ROOT}(?:\/${SEGMENT})+`, "gi");
export const FOREIGN_PATH_PLACEHOLDER = "<pfad>";
// File name with extension (`README.md`, `x.tar.gz`, `.env.local`); a folder such as `.cache` is no file name.
const FILE_NAME = /^\.?[^.]+\..*[A-Za-z0-9]$/;

// Names with spaces (`/Users/Max Mustermann`, `Application Support`): further capitalised words belong to the segment
// when a `/` follows, or, for the user folder itself, a quote or the end of the line. Anything else is message text.
const MORE_WORDS = String.raw`(?: [A-ZÄÖÜ0-9][^\s/:'"\`()<>[\]]*)+`;
const SPACED_NAME = new RegExp(
  [
    String.raw`(?<=${PATH_START}\/(?:Users|home)\/)${SEGMENT}${MORE_WORDS}(?=\/|['"\`]|$)`,
    String.raw`(?<=${PATH_START}${SYSTEM_ROOT}(?:\/${SEGMENT})*\/)${SEGMENT}${MORE_WORDS}(?=\/)`,
  ].join("|"),
  "gm",
);

/** Joins the words of each name, so the path patterns see one segment. */
function joinSpacedNames(text: string): string {
  // Repeat: a later name matches only after the spaces before it in the same path are gone.
  const joined = text.replace(SPACED_NAME, (name) => name.replaceAll(" ", "_"));
  return joined === text ? text : joinSpacedNames(joined);
}

/** `<pfad>` or `<pfad>/<file>` for one path under a system root; trailing sentence punctuation stays. */
function foreignPath(match: string, offset: number, text: string): string {
  const trail = /[.,;!?]+$/.exec(match)?.[0] ?? "";
  const path = match.slice(0, match.length - trail.length).replace(/^file:\/\//i, "");
  const segments = path.split("/").filter(Boolean);
  const file = segments[segments.length - 1] ?? "";
  const isFolder = text[offset + match.length] === "/";
  const keep = !isFolder && segments.length >= 3 && FILE_NAME.test(file);
  return `${FOREIGN_PATH_PLACEHOLDER}${keep ? `/${file}` : ""}${trail}`;
}

/** Matches `<root>/` of one checkout root: everywhere for a long root, only in stack frames for a short one. */
function rootPattern(root: string): RegExp {
  const escaped = escapeRegExp(root);
  return root.length >= SHORT_ROOT
    ? new RegExp(`${escaped}/`, "gi")
    : new RegExp(String.raw`${PATH_START}${escaped}\/(?=${FRAME_REST})`, "g");
}

/**
 * Cuts the checkout path from absolute paths into the repository, so only the repository-relative path is left, and
 * replaces the directories of other absolute file paths by `<pfad>`.
 */
export function stripCheckoutPaths(text: string, secrets: Array<[string, string]> = []): string {
  let out = text;
  for (const [name, root] of secrets) {
    if (name === ROOT_ENV) out = out.replace(rootPattern(root), "");
  }
  return (
    joinSpacedNames(out)
      // Checkout path of a GitHub runner, also for files outside of apps/, packages/ and scripts/.
      .replace(/\/home\/runner\/work\/[^/\s]+\/[^/\s]+\//g, "")
      .replace(CHECKOUT_PREFIX, "")
      .replace(SYSTEM_CHECKOUT_PREFIX, "")
      .replace(FOREIGN_PATH, foreignPath)
  );
}

/** True when `text` still has an absolute path into the checkout (also a short root) or another absolute file path. */
export function containsCheckoutPath(text: string, secrets: Array<[string, string]> = []): boolean {
  return stripCheckoutPaths(text, secrets) !== text;
}

// IPv4: four groups of 1–3 digits, not part of a longer dotted number, and not a version after a `v` (`v1.2.3.4`) or
// after a known product name (`HeadlessChrome/131.0.0.0`, `Safari/537.36`). Only those names: an address after any
// other `<word>/` (`/proxy/10.244.1.7`, `path/192.168.1.5`) is an address.
const VERSION_PRODUCTS = [
  "HeadlessChrome",
  "Chrome",
  "Chromium",
  "CriOS",
  "Safari",
  "Firefox",
  "Version",
  "AppleWebKit",
  "Mozilla",
  "Gecko",
  "Edg",
  "Edge",
  "OPR",
  "Node\\.js",
  "bun",
  "deno",
  "npm",
  "pnpm",
  "yarn",
  "Playwright",
];
const IPV4_BODY = String.raw`(?:\d{1,3}\.){3}\d{1,3}`;
const IPV4_AFTER = String.raw`(?!\d|\.\d)`;
const IPV4 = new RegExp(String.raw`(?<![\d.]|\b(?:${VERSION_PRODUCTS.join("|")})\/|\bv)${IPV4_BODY}${IPV4_AFTER}`, "gi");
// IPv6 with an embedded IPv4 address (::ffff:10.0.0.1, 64:ff9b::10.0.0.1): one address, one `<ip>`.
const IPV6_V4 = new RegExp(String.raw`(?<![0-9A-Za-z:])(?:[0-9A-Fa-f]{0,4}:){2,6}${IPV4_BODY}${IPV4_AFTER}`, "g");
// IPv6 candidates: hex groups with at least two colons. Only those with `::` or all eight groups are addresses, so
// times (12:30:45), line:column pairs and MAC addresses stay as they are.
const IPV6_CANDIDATE = /(?<![0-9A-Za-z:])(?:[0-9A-Fa-f]{0,4}:){2,7}[0-9A-Fa-f]{0,4}(?![0-9A-Za-z:]|\.\d)/g;

function isIpv4(candidate: string): boolean {
  return candidate.split(".").every((octet) => Number(octet) <= 255);
}

/** Loopback (127.0.0.0/8) and unspecified (0.0.0.0): no information about any system, so not redacted. */
function isLocalIpv4(ip: string): boolean {
  return ip.startsWith("127.") || ip === "0.0.0.0";
}

function isIpv6(candidate: string): boolean {
  return /[0-9A-Fa-f]/.test(candidate) && (candidate.includes("::") || candidate.split(":").length === 8);
}

/** `::1`, `::` and their long forms: loopback and unspecified, not redacted. */
function isLocalIpv6(ip: string): boolean {
  const groups = ip.toLowerCase().split(":").filter((g) => g !== "" && !/^0+$/.test(g));
  return groups.length === 0 || (groups.length === 1 && /^0*1$/.test(groups[0] ?? "") && /:0*1$/.test(ip));
}

/**
 * Replaces every IPv4 and IPv6 address by `<ip>`, except loopback, unspecified addresses and versions. Embedded IPv4
 * first (::ffff:10.0.0.1 is one address), then IPv4, then IPv6.
 */
export function redactIps(text: string): string {
  return text
    .replace(IPV6_V4, (m) => {
      const v4 = m.slice(m.lastIndexOf(":") + 1);
      const head = m.slice(0, m.lastIndexOf(":") + 1);
      const valid = isIpv4(v4) && (head.includes("::") || head.split(":").length === 7);
      return valid && !isLocalIpv4(v4) ? "<ip>" : m;
    })
    .replace(IPV4, (m) => (isIpv4(m) && !isLocalIpv4(m) ? "<ip>" : m))
    .replace(IPV6_CANDIDATE, (m) => (isIpv6(m) && !isLocalIpv6(m) ? "<ip>" : m));
}

/**
 * Pattern of one secret string. IP addresses of the test system only as a whole address (10.0.0.1 does not hit
 * 10.0.0.12), an IPv4 one also with the IPv4-mapped prefix (::ffff:10.0.0.1); every other value anywhere, in any case.
 */
function secretPattern(name: string, value: string, flags = "gi"): RegExp {
  const escaped = escapeRegExp(value);
  if (name !== IPS_ENV) return new RegExp(escaped, flags);
  if (value.includes(":")) return new RegExp(String.raw`(?<![0-9A-Za-z:])${escaped}(?![0-9A-Za-z:])`, flags);
  return new RegExp(String.raw`(?:(?<![0-9A-Za-z:])::ffff:|(?<![\d.]))${escaped}${IPV4_AFTER}`, flags);
}

export function containsIp(text: string): boolean {
  return redactIps(text) !== text;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * The strings of one secret that must not appear: the value itself and, for a URL, its origin (with and without
 * port), host (with port) and hostname (without port). Error texts often name only the hostname, e.g.
 * `net::ERR_NAME_NOT_RESOLVED test.example.org`. Strings shorter than 6 characters are left out (too many false hits).
 */
export function secretVariants(value: string, name = ""): string[] {
  // An IP address of the test system is matched as a whole address (see `secretPattern`), also a short one (fd::1).
  if (name === IPS_ENV) return [value];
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
  for (const [name, value] of secrets) for (const variant of secretVariants(value, name)) pairs.push([name, variant]);
  pairs.sort((a, b) => b[1].length - a[1].length);
  // Checkout path first (stack traces): keep the repository-relative path only.
  let out = stripCheckoutPaths(text, secrets);
  // Regardless of letter case: hosts are case-insensitive, and error texts may carry them in any case.
  for (const [name, value] of pairs) out = out.replace(secretPattern(name, value), () => `<${name}>`);
  return redactIps(
    out
      // Credentials in any URL, and database URLs as a whole.
      .replace(/\b(postgres(?:ql)?|mysql|redis):\/\/\S+/gi, "<database-url>")
      .replace(/\b([a-z][a-z0-9+.-]*:\/\/)[^\s/@:]+:[^\s/@]+@/gi, "$1<credentials>@")
      // Resend API keys and GitHub tokens, should they be printed by a test.
      .replace(/\bre_[A-Za-z0-9_]{16,}\b/g, "<resend-key>")
      .replace(/\b(gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g, "<github-token>"),
  );
}

export function cleanError(raw: string, secrets: Array<[string, string]>, maxChars = 1500): string {
  return truncate(redact(stripAnsi(raw), secrets).trim(), maxChars);
}

/** Name of the finding when `text` still contains an IP address that no secret names. */
export const IP_LEAK = "IP-Adresse";
/** Name of the finding when `text` still contains an absolute path into the checkout or another absolute file path. */
export const PATH_LEAK = "Checkout-Pfad";

/**
 * Names of the secrets of which a value, origin, host or hostname still appears in `text` (case-insensitive; IP
 * addresses of the test system as a whole address), plus `IP-Adresse` for any IPv4 or IPv6 address and
 * `Checkout-Pfad` for an absolute path into the checkout or another absolute file path. Never the values themselves:
 * the result may be printed.
 */
export function leaks(text: string, secrets: Array<[string, string]>): string[] {
  const found = secrets
    .filter(([name, value]) => secretVariants(value, name).some((v) => secretPattern(name, v, "i").test(text)))
    .map(([name]) => name);
  if (containsIp(text)) found.push(IP_LEAK);
  if (containsCheckoutPath(text, secrets)) found.push(PATH_LEAK);
  return [...new Set(found)];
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
  /** `--max-issues` of the run (default 20); only named in the collective issue. */
  maxIssues?: number;
  /** `--version`: the stand the run checked (dev release tag, else short SHA, #1245). Named in every issue text. */
  version?: string;
}

/**
 * A version label is a dev release tag (`dev-v0.8.0-develop.79`) or a short SHA. It is written into public texts as it
 * is, so it must be a plain token: letters, digits and `. _ + -`, at most 64 characters. Nothing in it can look like a
 * host, an IP address or a path to the redaction, so it survives it unchanged.
 */
export const VERSION_LABEL = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/;

/** Markdown line naming the checked version; empty when the run gave none. */
function versionLine(version: string | undefined): string[] {
  return version ? [`- **Geprüfte Version:** \`${version}\``] : [];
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
    `- **Datei:** \`${redact(location(c, ctx.filePrefix), ctx.secrets)}\``,
    `- **Projekt:** ${c.project ? redact(c.project, ctx.secrets) : "(ohne)"}`,
    `- **Status:** ${c.outcome} (Laufzeit ${seconds(c.durationMs)})`,
    `- **Lauf:** ${ctx.runUrl}`,
    ...versionLine(ctx.version),
    "",
    "**Fehler (gekürzt):**",
    "",
    `${f}text`,
    excerpt,
    f,
    "",
    "Angelegt vom nächtlichen E2E-Regressionslauf (`scripts/qa/e2e-regression-run.sh`, #687). Ist dieses Issue offen und der Fall wieder rot, kommt der neue Lauf als Kommentar hierher.",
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
    `- **Datei:** \`${redact(location(c, ctx.filePrefix), ctx.secrets)}\``,
    ...versionLine(ctx.version),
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

// --- Collective issue ------------------------------------------------------------------------------------------------

/** Default and run-script value of `--max-issues`: at most this many new single issues per run. */
export const MAX_NEW_ISSUES = 20;
/** A possible failure of the test system needs at least this many cases that ran (and more than half of them red). */
export const SYSTEM_FAILURE_MIN_RAN = 20;
export const COLLECTIVE_MARKER = "<!-- e2e-regression-collective -->";
export const COLLECTIVE_TITLE_PREFIX = `${TITLE_PREFIX}Sammel-Issue`;
/** Upper bound for each list of test names, so the body stays below GitHub's limit of 65 536 characters. */
const COLLECTIVE_MAX_LISTED = 200;

/** Cases that ran (not skipped), one per stable id. */
export function ranCount(parsed: ParsedReport): number {
  return new Set(parsed.cases.filter((c) => c.outcome !== "skipped").map((c) => c.id)).size;
}

/** More than half of the cases that ran are red, and at least 20 ran: the test system may have broken away. */
export function isPossibleSystemFailure(parsed: ParsedReport): boolean {
  const ran = ranCount(parsed);
  return ran >= SYSTEM_FAILURE_MIN_RAN && redCases(parsed).length * 2 > ran;
}

/** Why the run gets a collective issue in addition to the single issues. */
export interface CollectiveReason {
  /** More new issues needed than `--max-issues` allows; the cases without an issue of their own. */
  overflow: CaseResult[];
  /** More than half of at least 20 cases that ran are red. */
  systemFailure: boolean;
}

export interface RunPlan {
  reds: CaseResult[];
  planned: Array<{ c: CaseResult; decision: Decision }>;
  /** Red cases without a single issue of their own (over the limit). */
  skipped: CaseResult[];
  /** Set when a collective issue is due, in addition to the single issues. */
  collective: CollectiveReason | null;
}

/** Single issues for every red case up to the limit; a collective issue in addition when (a) or (b) holds. */
export function planRun(parsed: ParsedReport, open: OpenIssue[], limit = MAX_NEW_ISSUES): RunPlan {
  const reds = redCases(parsed);
  const { planned, skipped } = planIssues(reds, open, limit);
  const systemFailure = isPossibleSystemFailure(parsed);
  const collective = skipped.length > 0 || systemFailure ? { overflow: skipped, systemFailure } : null;
  return { reds, planned, skipped, collective };
}

/** Date of the run in Berlin time (YYYY-MM-DD); `now` when the report has no start time. */
export function runDate(parsed: ParsedReport, now = new Date()): string {
  const start = parsed.startTime ? new Date(parsed.startTime) : now;
  const date = Number.isNaN(start.getTime()) ? now : start;
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Berlin", year: "numeric", month: "2-digit", day: "2-digit" }).format(date);
}

export function collectiveTitle(parsed: ParsedReport, now?: Date): string {
  return `${COLLECTIVE_TITLE_PREFIX} ${runDate(parsed, now)}`;
}

/** What happened to one red case in this run, for the links of the collective issue. */
export interface SingleOutcome {
  c: CaseResult;
  action: "create" | "comment";
  /** Issue number; missing for a dry-run or when `gh` gave no number back. */
  issue?: number;
  ok: boolean;
}

function code(text: string, ctx: IssueContext): string {
  return `\`${redact(text, ctx.secrets).replace(/`/g, "'")}\``;
}

function capped(lines: string[]): string[] {
  if (lines.length <= COLLECTIVE_MAX_LISTED) return lines;
  return [...lines.slice(0, COLLECTIVE_MAX_LISTED), `- … und ${lines.length - COLLECTIVE_MAX_LISTED} weitere (siehe Lauf)`];
}

function singleLines(singles: SingleOutcome[], dryRun: boolean, ctx: IssueContext): string[] {
  return capped(
    singles
      .filter((s) => s.ok)
      .map((s) => {
        const what = s.action === "create" ? "neu" : "kommentiert";
        const ref = s.issue ? `#${s.issue}` : dryRun ? "(Dry-run, noch ohne Nummer)" : "(Nummer unbekannt)";
        return `- ${ref} (${what}): ${code(s.c.title, ctx)}`;
      }),
  );
}

function withoutIssueLines(cases: CaseResult[], ctx: IssueContext): string[] {
  return capped(cases.map((c) => `- ${code(c.title, ctx)} — \`${redact(location(c, ctx.filePrefix), ctx.secrets)}\` (${c.outcome})`));
}

function firstExcerpt(reds: CaseResult[], ctx: IssueContext, maxChars: number): string[] {
  const first = reds.find((c) => c.error.trim() !== "");
  if (!first) return [];
  const excerpt = cleanError(first.error, ctx.secrets, maxChars);
  const f = fence(excerpt);
  return ["", `**Erster Fehler** (${code(first.title, ctx)}, gekürzt):`, "", `${f}text`, excerpt, f];
}

/**
 * Body of the collective issue (`create`) or of the comment on the open one (`comment`): why it exists, the single
 * issues of this run (new and commented) and the red cases without an issue of their own.
 */
export function collectiveBody(
  parsed: ParsedReport,
  plan: RunPlan,
  singles: SingleOutcome[],
  ctx: IssueContext,
  kind: "create" | "comment",
  dryRun = false,
): string {
  const reason = plan.collective ?? { overflow: [], systemFailure: false };
  const ran = ranCount(parsed);
  // Cases whose new issue failed to be filed have no issue of their own either.
  const failed = singles.filter((s) => !s.ok).map((s) => s.c);
  const without = [...reason.overflow, ...failed];
  const linked = singleLines(singles, dryRun, ctx);
  const why: string[] = [];
  if (reason.systemFailure) {
    why.push(`- **Möglicher Systemausfall:** ${plan.reds.length} von ${ran} gelaufenen Fällen sind rot (mehr als die Hälfte, mindestens ${SYSTEM_FAILURE_MIN_RAN} gelaufen). Das deutet auf einen Ausfall des Testsystems während des Laufs hin.`);
  }
  if (reason.overflow.length > 0) {
    why.push(`- **Zu viele neue Issues:** ${reason.overflow.length} rote Fälle haben kein eigenes Issue, weil ein Lauf höchstens ${ctx.maxIssues ?? MAX_NEW_ISSUES} neue Issues anlegt.`);
  }
  const intro =
    kind === "create"
      ? `Der nächtliche E2E-Regressionslauf gegen das Testsystem \`bloommd-test\` hat ${plan.reds.length} rote Fälle von ${ran} gelaufenen. Jeder rote Fall hat sein eigenes Issue, bis zur Grenze von ${ctx.maxIssues ?? MAX_NEW_ISSUES} neuen Issues. Dieses Sammel-Issue kommt dazu:`
      : `Wieder ein Sammel-Fall im E2E-Regressionslauf (${plan.reds.length} rot von ${ran} gelaufenen):`;
  return [
    COLLECTIVE_MARKER,
    intro,
    "",
    ...why,
    "",
    `- **Lauf:** ${ctx.runUrl}`,
    ...versionLine(ctx.version),
    `- **Laufzeit:** ${formatDuration(parsed.durationMs)}`,
    "",
    `**Einzel-Issues dieses Laufs (${singles.filter((s) => s.ok).length}):**`,
    "",
    ...(linked.length > 0 ? linked : ["- (keine)"]),
    "",
    `**Rote Fälle ohne eigenes Issue (${without.length}):**`,
    "",
    ...(without.length > 0 ? withoutIssueLines(without, ctx) : ["- (keine)"]),
    ...firstExcerpt(plan.reds, ctx, kind === "create" ? 800 : 500),
    ...(kind === "create"
      ? ["", "Angelegt vom nächtlichen E2E-Regressionslauf (`scripts/qa/e2e-regression-run.sh`, #687). Ist dieses Issue offen und braucht ein späterer Lauf wieder ein Sammel-Issue, kommt er als Kommentar hierher."]
      : []),
  ].join("\n");
}

/** Open collective issue (marker, else title prefix) → comment; otherwise a new one. */
export function decideCollective(parsed: ParsedReport, open: OpenIssue[], now?: Date): Decision {
  const title = collectiveTitle(parsed, now);
  const match = open.find((i) => i.body?.includes(COLLECTIVE_MARKER)) ?? open.find((i) => i.title.trim().startsWith(COLLECTIVE_TITLE_PREFIX));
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
  version?: string,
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
    ...(version ? [`| Geprüfte Version | \`${version}\` |`] : []),
  ];
  const reds = redCases(parsed);
  if (reds.length > 0) {
    if (isPossibleSystemFailure(parsed)) {
      lines.push(
        "",
        `**Möglicher Systemausfall:** ${reds.length} rot von ${ranCount(parsed)} gelaufenen Fällen. Jeder rote Fall bekommt sein Issue (bis ${MAX_NEW_ISSUES} neue); dazu kommt ein Sammel-Issue.`,
      );
    }
    if (reds.length > MAX_NEW_ISSUES) {
      lines.push("", `**Mehr als ${MAX_NEW_ISSUES} rote Fälle:** Ein Lauf legt höchstens ${MAX_NEW_ISSUES} neue Issues an. Rote Fälle darüber hinaus ohne offenes Issue stehen im Sammel-Issue.`);
    }
    lines.push("", "### Rote Fälle", "");
    for (const c of reds) lines.push(`- \`${redact(c.title, secrets).replace(/`/g, "'")}\` — \`${redact(location(c, filePrefix), secrets)}\` (${c.outcome})`);
  }
  const unmeasurable = parsed.cases.filter((c) => c.notMeasurable !== undefined);
  if (unmeasurable.length > 0) {
    lines.push(
      "",
      `### Nicht messbar (@t698): ${unmeasurable.length} Zeilen der Wiki-Abnahme`,
      "",
      "Diese Fälle wurden übersprungen. Sie sind **nicht bestanden und nicht grün**: die Zeile ist nicht gemessen.",
      "",
    );
    for (const c of unmeasurable) lines.push(`- \`${redact(c.title, secrets).replace(/`/g, "'")}\` — ${redact(c.notMeasurable ?? "", secrets).replace(/\n/g, " ").slice(0, 300)}`);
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
  /** More than half of at least 20 cases that ran are red (see `isPossibleSystemFailure`). */
  possibleSystemFailure: boolean;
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
    possibleSystemFailure: isPossibleSystemFailure(parsed),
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
export function publicFiles(parsed: ParsedReport | null, secrets: Array<[string, string]>, heading?: string, filePrefix?: string, version?: string): Record<string, string> {
  const files: Record<string, string> = parsed
    ? {
        "report.redacted.json": `${JSON.stringify({ ...redactedReport(parsed, secrets), ...(version ? { testedVersion: version } : {}) }, null, 2)}\n`,
        "summary.md": summaryMarkdown(parsed, secrets, heading, filePrefix, version),
      }
    : { "summary.md": noReportSummary(heading, version) };
  for (const [name, text] of Object.entries(files)) {
    const found = leaks(text, secrets);
    if (found.length > 0) throw new Error(`${name} still contains values of ${found.join(", ")}; nothing written`);
  }
  return files;
}

function noReportSummary(heading = "E2E-Regression gegen das Testsystem", version?: string): string {
  const checked = version ? `Geprüfte Version: \`${version}\`.\n\n` : "";
  return `## ${heading}\n\n${checked}Kein Playwright-JSON-Report gefunden: Die Suite ist nicht gelaufen (siehe Log).\n`;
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
  version?: string;
}

export function parseArgs(argv: string[]): Args {
  const args: Args = { command: argv[0] ?? "", report: "", runUrl: "", outDir: "", dryRun: false, maxIssues: MAX_NEW_ISSUES, filePrefix: "apps/app/e2e/" };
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
    else if (flag === "--version") args.version = value();
    else throw new Error(`unknown argument: ${flag}`);
  }
  if (!["summary", "redact", "issues"].includes(args.command)) throw new Error('first argument must be "summary", "redact" or "issues"');
  if (!args.report) throw new Error("--report is required");
  if (args.command === "redact" && !args.outDir) throw new Error("--out-dir is required for redact");
  if (args.version !== undefined && !VERSION_LABEL.test(args.version)) throw new Error("--version must be a dev release tag or a short SHA (letters, digits, . _ + -; at most 64 characters)");
  if (!Number.isInteger(args.maxIssues) || args.maxIssues < 0) throw new Error("--max-issues must be a whole number >= 0");
  return args;
}

function gh(args: string[], stdin?: string): { ok: boolean; stdout: string; stderr: string } {
  // Without gh (dry run in an image without it) this is a failed call, not a crash: the caller decides.
  if (!Bun.which("gh")) return { ok: false, stdout: "", stderr: "gh (GitHub CLI) nicht gefunden" };
  const proc = Bun.spawnSync(["gh", ...args], { stdin: stdin === undefined ? "ignore" : Buffer.from(stdin), stdout: "pipe", stderr: "pipe" });
  return { ok: proc.exitCode === 0, stdout: proc.stdout.toString(), stderr: proc.stderr.toString() };
}

function repoArgs(repo?: string): string[] {
  return repo ? ["--repo", repo] : [];
}

/**
 * `gh` arguments that list the open issues for the duplicate check: every open issue, regardless of labels, so an
 * issue of an earlier run whose `bug` label was removed still gets the comment instead of a duplicate.
 */
export function openIssueListArgs(repo?: string): string[] {
  return ["issue", "list", ...repoArgs(repo), "--state", "open", "--limit", "1000", "--json", "number,title,body"];
}

/** Open issues (any label), or the reason why they could not be read (no gh, not logged in, gh error). */
function listOpenIssues(repo: string | undefined): { open: OpenIssue[] } | { error: string } {
  const res = gh(openIssueListArgs(repo));
  if (!res.ok) return { error: res.stderr.trim().split("\n")[0] ?? "" };
  return { open: JSON.parse(res.stdout) as OpenIssue[] };
}

/** Thrown when a text that would go public still carries a secret value, host or IP address. */
export class LeakError extends Error {}

/**
 * Last check before `gh issue create/comment` and before the dry-run output: throws a `LeakError` naming the case and
 * the secrets (never the values) when title or body still carries a value, origin, host, hostname or IP address.
 */
export function assertNoLeak(label: string, title: string, body: string, secrets: Array<[string, string]>): void {
  const found = leaks(`${title}\n${body}`, secrets);
  if (found.length > 0) throw new LeakError(`${label}: Titel oder Text enthält noch ${found.join(", ")}; nichts angelegt.`);
}

/** Issue number from the URL that `gh issue create` prints. */
export function issueNumberFromUrl(url: string): number | undefined {
  const m = /\/issues\/(\d+)\b/.exec(url);
  return m ? Number(m[1]) : undefined;
}

/** Runs one decision: prints it (dry-run) or calls gh. Checks for leaks first; returns ok and the issue number. */
function apply(decision: Decision, body: string, label: string, args: Args, secrets: Array<[string, string]>): { ok: boolean; issue?: number } {
  const prefix = args.dryRun ? "[dry-run] " : "";
  const title = redact(decision.title, secrets);
  assertNoLeak(label, title, body, secrets);
  if (decision.action === "create") {
    console.log(`${prefix}Neues Issue (Label bug): ${title}`);
    if (args.dryRun) {
      console.log(body.replace(/^/gm, "    "));
      return { ok: true };
    }
    const res = gh(["issue", "create", ...repoArgs(args.repo), "--title", title, "--label", "bug", "--body-file", "-"], body);
    if (res.ok) console.log(`  angelegt: ${res.stdout.trim()}`);
    else console.error(`::error title=E2E-Regression::Issue für ${label} nicht angelegt: ${redact(res.stderr.trim(), secrets).slice(0, 300)}`);
    return { ok: res.ok, issue: res.ok ? issueNumberFromUrl(res.stdout) : undefined };
  }
  console.log(`${prefix}Kommentar an #${decision.issue}: ${title}`);
  if (args.dryRun) {
    console.log(body.replace(/^/gm, "    "));
    return { ok: true, issue: decision.issue };
  }
  const res = gh(["issue", "comment", String(decision.issue), ...repoArgs(args.repo), "--body-file", "-"], body);
  if (res.ok) console.log(`  kommentiert: ${res.stdout.trim()}`);
  else console.error(`::error title=E2E-Regression::Kommentar an #${decision.issue} fehlgeschlagen: ${redact(res.stderr.trim(), secrets).slice(0, 300)}`);
  return { ok: res.ok, issue: decision.issue };
}

function main(argv: string[]): number {
  const args = parseArgs(argv);
  const secrets = secretsFromEnv(process.env);
  if (!existsSync(args.report)) {
    if (args.command === "summary") {
      console.log(noReportSummary(args.heading, args.version));
      return 0;
    }
    if (args.command === "redact") {
      mkdirSync(args.outDir, { recursive: true });
      writeFileSync(path.join(args.outDir, "summary.md"), noReportSummary(args.heading, args.version));
      process.stdout.write(noReportSummary(args.heading, args.version));
      return 0;
    }
    console.error(`::error title=E2E-Regression::Report ${args.report} fehlt; keine Issues angelegt.`);
    return 1;
  }
  const parsed = parseReport(JSON.parse(readFileSync(args.report, "utf8")) as PwReport);

  if (args.command === "summary") {
    // The same leak guard as for the files of `redact`: print nothing when a secret, host, IP or path remains.
    const md = summaryMarkdown(parsed, secrets, args.heading, args.filePrefix, args.version);
    const found = leaks(md, secrets);
    if (found.length > 0) {
      console.error(`::error title=E2E-Regression::Leck-Sperre: Zusammenfassung enthält noch ${found.join(", ")}; nichts ausgegeben.`);
      return 3;
    }
    process.stdout.write(md);
    return 0;
  }

  if (args.command === "redact") {
    const files = publicFiles(parsed, secrets, args.heading, args.filePrefix, args.version);
    mkdirSync(args.outDir, { recursive: true });
    for (const [name, text] of Object.entries(files)) writeFileSync(path.join(args.outDir, name), text);
    process.stdout.write(files["summary.md"] ?? "");
    return 0;
  }

  if (!args.runUrl) throw new Error("--run-url is required for issues");
  const ctx: IssueContext = { runUrl: args.runUrl, filePrefix: args.filePrefix, secrets, maxIssues: args.maxIssues, version: args.version };
  if (redCases(parsed).length === 0) {
    console.log("Keine roten Fälle: nichts zu tun.");
    return 0;
  }
  const listed = listOpenIssues(args.repo);
  const open = "open" in listed ? listed.open : null;
  if ("error" in listed) {
    const reason = redact(listed.error, secrets).slice(0, 300);
    if (!args.dryRun) {
      console.error(`::error title=E2E-Regression::Offene Issues nicht lesbar (gh issue list: ${reason}); keine Issues angelegt, um Duplikate zu vermeiden.`);
      return 1;
    }
    console.log(`Hinweis: offene Issues nicht lesbar (${reason}); Dry-run nimmt an, dass keine offen sind.`);
  }

  const plan = planRun(parsed, open ?? [], args.maxIssues);
  const singles = plan.planned.map(({ c, decision }) => ({ c, decision, body: decision.action === "create" ? issueBody(c, ctx) : commentBody(c, ctx) }));
  const collective = plan.collective ? decideCollective(parsed, open ?? []) : null;
  try {
    // Every text is checked before the first issue is filed or printed: a leak stops the whole run.
    for (const s of singles) assertNoLeak(s.c.id, redact(s.decision.title, secrets), s.body, secrets);
    if (collective) {
      const preview = plan.planned.map(({ c, decision }): SingleOutcome => ({ c, action: decision.action, issue: decision.action === "comment" ? decision.issue : undefined, ok: true }));
      assertNoLeak("Sammel-Issue", redact(collective.title, secrets), collectiveBody(parsed, plan, preview, ctx, collective.action, args.dryRun), secrets);
    }

    if (plan.skipped.length > 0) {
      console.log(`::warning title=E2E-Regression::${plan.skipped.length} rote Fälle ohne eigenes Issue: höchstens ${args.maxIssues} neue Issues je Lauf (--max-issues); sie stehen im Sammel-Issue.`);
    }
    if (plan.collective?.systemFailure) {
      console.log(`Möglicher Systemausfall: ${plan.reds.length} rot von ${ranCount(parsed)} gelaufenen Fällen; Einzel-Issues und dazu ein Sammel-Issue.`);
    }
    let failures = 0;
    const outcomes: SingleOutcome[] = [];
    for (const { c, decision, body } of singles) {
      const res = apply(decision, body, c.id, args, secrets);
      if (!res.ok) failures += 1;
      outcomes.push({ c, action: decision.action, issue: res.issue, ok: res.ok });
    }
    if (collective) {
      const body = collectiveBody(parsed, plan, outcomes, ctx, collective.action, args.dryRun);
      if (!apply(collective, body, "Sammel-Issue", args, secrets).ok) failures += 1;
    }
    return failures > 0 ? 1 : 0;
  } catch (error) {
    if (!(error instanceof LeakError)) throw error;
    console.error(`::error title=E2E-Regression::Leck-Sperre: ${error.message}`);
    return 3;
  }
}

if (import.meta.main) {
  try {
    process.exit(main(process.argv.slice(2)));
  } catch (error) {
    console.error(`e2e-regression-issues: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(2);
  }
}
