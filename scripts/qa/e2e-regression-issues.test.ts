import { describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  assertNoLeak,
  type CaseResult,
  classify,
  cleanError,
  containsCheckoutPath,
  COLLECTIVE_MARKER,
  collectiveBody,
  collectiveTitle,
  commentBody,
  containsIp,
  decide,
  decideCollective,
  formatDuration,
  isPossibleSystemFailure,
  issueBody,
  issueNumberFromUrl,
  issueTitle,
  LeakError,
  IP_LEAK,
  leaks,
  marker,
  marksOf,
  PATH_LEAK,
  parseArgs,
  parseReport,
  planIssues,
  planRun,
  publicFiles,
  type PwReport,
  ranCount,
  redact,
  redactedReport,
  redactIps,
  redCases,
  openIssueListArgs,
  ROOT_ENV,
  secretsFromEnv,
  secretVariants,
  type SingleOutcome,
  stableId,
  stripAnsi,
  stripCheckoutPaths,
  summaryMarkdown,
  truncate,
  VERSION_LABEL,
} from "./e2e-regression-issues";

// Real Playwright 1.62 JSON report, reduced to the fields the script reads (paths replaced), plus one hand-made
// interrupted case. The second fixture is hand-made: 12 red of 13 cases (fewer than 20 ran, so no collective issue).
// The third one is a single red case whose errors carry the host in upper and mixed case and IPv4/IPv6 addresses.
const FIXTURE = path.join(import.meta.dir, "fixtures", "e2e-regression-report.json");
const MASS_FIXTURE = path.join(import.meta.dir, "fixtures", "e2e-regression-mass-failure.json");
const UPPER_FIXTURE = path.join(import.meta.dir, "fixtures", "e2e-regression-uppercase-host.json");
// Stack traces from checkouts that are not a GitHub runner: a container (/workspace/…), a Mac (/Users/…), a file URL.
const PATHS_FIXTURE = path.join(import.meta.dir, "fixtures", "e2e-regression-checkout-paths.json");
const SCRIPT = path.join(import.meta.dir, "e2e-regression-issues.ts");
const report = JSON.parse(readFileSync(FIXTURE, "utf8")) as PwReport;
const massReport = JSON.parse(readFileSync(MASS_FIXTURE, "utf8")) as PwReport;
const upperReport = JSON.parse(readFileSync(UPPER_FIXTURE, "utf8")) as PwReport;
// No gh login and no repository: listing open issues fails, a dry-run carries on without them.
const NO_GH = { PATH: process.env.PATH ?? "", HOME: "/nonexistent", GH_TOKEN: "", GH_CONFIG_DIR: "/nonexistent" };
// Host, hostname, IPv4 and IPv6 of the test system in any letter case, an http URL, the runner path and ANSI codes.
// (The run URL on github.com is https and public; the static text names `bloommd-test` without the host.)
const HOST_PATTERN = /app\.e2e-target|example\.test|http:\/\/|192\.0\.2\.19|2001:db8:42|\/home\/runner|\u001b/i;

/** A Playwright report with `red` failing and `green` passing cases (one file, titles `Fall <n> @t<n>`). */
function syntheticReport(red: number, green: number): PwReport {
  const spec = (i: number, ok: boolean) => ({
    title: `Fall ${i} @t${10000 + i}`,
    file: "synthetisch.spec.ts",
    line: i + 1,
    tests: [
      ok
        ? { projectName: "chromium", status: "expected", results: [{ status: "passed", duration: 100 }] }
        : { projectName: "chromium", status: "unexpected", results: [{ status: "failed", duration: 100, errors: [{ message: `Error: Fall ${i} rot at ${BASE_URL}/maps/${i}` }] }] },
    ],
  });
  return {
    suites: [{ title: "synthetisch.spec.ts", file: "synthetisch.spec.ts", specs: Array.from({ length: red + green }, (_, i) => spec(i + 1, i >= red)) }],
    stats: { startTime: "2026-12-07T02:00:04.000Z", duration: 60_000 },
  };
}

function writeReport(r: PwReport): string {
  const file = path.join(mkdtempSync(path.join(tmpdir(), "e2e-report-")), "report.json");
  writeFileSync(file, JSON.stringify(r));
  return file;
}

function dryRun(reportFile: string, env: Record<string, string> = {}, runUrl = "https://github.com/moellenbeck-digital/BloomMD/actions/runs/42") {
  const proc = Bun.spawnSync(["bun", SCRIPT, "issues", "--report", reportFile, "--run-url", runUrl, "--dry-run"], {
    env: { ...NO_GH, PLAYWRIGHT_BASE_URL: BASE_URL, ...env },
    stdout: "pipe",
    stderr: "pipe",
  });
  const out = proc.stdout.toString();
  return {
    code: proc.exitCode,
    out,
    err: proc.stderr.toString(),
    created: (out.match(/^\[dry-run\] Neues Issue \(Label bug\): E2E-Regression: (?!Sammel-Issue)/gm) ?? []).length,
    collective: (out.match(/^\[dry-run\] Neues Issue \(Label bug\): E2E-Regression: Sammel-Issue/gm) ?? []).length,
  };
}
const BASE_URL = "http://app.e2e-target.example.test:3000";
const secrets = secretsFromEnv({ PLAYWRIGHT_BASE_URL: BASE_URL });
const ctx = { runUrl: "https://github.com/moellenbeck-digital/BloomMD/actions/runs/42", filePrefix: "apps/app/e2e/", secrets };

function byTitle(cases: CaseResult[], title: string): CaseResult {
  const found = cases.find((c) => c.title === title);
  if (!found) throw new Error(`no case ${title}`);
  return found;
}

describe("parseReport", () => {
  const parsed = parseReport(report);

  test("counts every outcome of the fixture", () => {
    expect(parsed.counts).toEqual({ passed: 2, failed: 1, timedOut: 1, interrupted: 1, flaky: 1, skipped: 1 });
    expect(parsed.cases).toHaveLength(7);
    expect(parsed.durationMs).toBeGreaterThan(0);
    expect(parsed.topErrors).toEqual([]);
  });

  test("red cases are failed, timedOut and interrupted; flaky and expected failures are not", () => {
    const red = redCases(parsed).map((c) => [c.title, c.outcome]);
    expect(red).toEqual([
      ["Freigaben @t9002 › Link wird angezeigt", "failed"],
      ["Freigaben @t9002 › Speichern dauert zu lange", "timedOut"],
      ["Raum wird abgebaut @t9006", "interrupted"],
    ]);
    expect(byTitle(parsed.cases, "Wackelt @t9004").outcome).toBe("flaky");
    expect(byTitle(parsed.cases, "Erwartet rot @t9005").outcome).toBe("passed");
    expect(byTitle(parsed.cases, "Mailtest ohne Key @t9003").outcome).toBe("skipped");
  });

  test("title path includes describe blocks but not the file suite; file and line come from the spec", () => {
    const c = byTitle(parsed.cases, "Freigaben @t9002 › Link wird angezeigt");
    expect(c.titlePath).toEqual(["Freigaben @t9002", "Link wird angezeigt"]);
    expect(c.file).toBe("beispiel.spec.ts");
    expect(c.line).toBe(4);
    expect(c.project).toBe("chromium");
    expect(c.marks).toEqual(["@t9002"]);
    expect(stripAnsi(c.error)).toContain("toBe(expected)");
  });

  test("one red case per test id even when several projects fail", () => {
    const twice: PwReport = {
      suites: [
        {
          title: "a.spec.ts",
          file: "a.spec.ts",
          specs: [
            {
              title: "X @t1",
              file: "a.spec.ts",
              line: 3,
              tests: [
                { projectName: "chromium", status: "unexpected", results: [{ status: "failed" }] },
                { projectName: "chromium-mobile", status: "unexpected", results: [{ status: "failed" }] },
              ],
            },
          ],
        },
      ],
      errors: [{ message: "Error: global setup broke" }],
    };
    const parsed2 = parseReport(twice);
    expect(parsed2.counts.failed).toBe(2);
    expect(redCases(parsed2)).toHaveLength(1);
    expect(parsed2.topErrors).toEqual(["Error: global setup broke"]);
  });
});

describe("classify", () => {
  test("uses the last attempt", () => {
    expect(classify({ status: "unexpected", results: [{ status: "passed" }, { status: "timedOut" }] })).toBe("timedOut");
    expect(classify({ status: "skipped", results: [{ status: "interrupted" }] })).toBe("interrupted");
    expect(classify({ status: "flaky", results: [{ status: "failed" }, { status: "passed" }] })).toBe("flaky");
    expect(classify({ status: "expected", results: [{ status: "failed" }] })).toBe("passed");
    expect(classify({ status: "skipped", results: [] })).toBe("skipped");
    expect(classify({ status: "unexpected", results: [{ status: "passed" }] })).toBe("failed");
  });
});

describe("title and marker", () => {
  const parsed = parseReport(report);
  const c = byTitle(parsed.cases, "Freigaben @t9002 › Link wird angezeigt");

  test("title carries the test name with its @t mark", () => {
    expect(issueTitle(c)).toBe("E2E-Regression: Freigaben @t9002 › Link wird angezeigt");
  });

  test("a mark that is only a Playwright tag is appended to the title", () => {
    expect(marksOf(["Nur Tag"], ["t77", "@t78", "slow"])).toEqual(["@t77", "@t78"]);
    expect(issueTitle({ ...c, title: "Nur Tag", titlePath: ["Nur Tag"], marks: ["@t77"] })).toBe("E2E-Regression: Nur Tag @t77");
  });

  test("very long titles are cut", () => {
    const long = "x".repeat(400);
    expect(issueTitle({ ...c, title: long, titlePath: [long], marks: [] }).length).toBe(240);
  });

  test("id is stable for file and title path and differs otherwise", () => {
    expect(c.id).toBe(stableId("beispiel.spec.ts", ["Freigaben @t9002", "Link wird angezeigt"]));
    expect(c.id).toMatch(/^e2e-[0-9a-f]{12}$/);
    expect(stableId("b.spec.ts", c.titlePath)).not.toBe(c.id);
    expect(marker(c)).toBe(`<!-- e2e-regression-id: ${c.id} -->`);
  });

  test("body has name, file:line, cleaned excerpt, run link and marker, and no base URL", () => {
    const body = issueBody(c, ctx);
    expect(body.startsWith(marker(c))).toBe(true);
    expect(body).toContain("`Freigaben @t9002 › Link wird angezeigt`");
    expect(body).toContain("`apps/app/e2e/beispiel.spec.ts:4`");
    expect(body).toContain(ctx.runUrl);
    expect(body).toContain("<PLAYWRIGHT_BASE_URL>/api/share");
    expect(body).not.toContain("e2e-target.example");
    expect(body).not.toContain("\u001b[");
    expect(body).not.toContain("/home/runner/");
    expect(commentBody(c, ctx)).toContain(marker(c));
  });

  test("a backtick run in the error cannot close the code fence", () => {
    const body = issueBody({ ...c, error: "boom ```` end" }, ctx);
    expect(body).toContain("`````text\nboom ```` end\n`````");
  });
});

describe("duplicates", () => {
  const parsed = parseReport(report);
  const c = byTitle(parsed.cases, "Raum wird abgebaut @t9006");

  test("no open issue → create", () => {
    expect(decide(c, [{ number: 5, title: "anderes", body: "" }])).toEqual({ action: "create", title: issueTitle(c) });
  });

  test("open issue with the marker → comment, even when renamed", () => {
    expect(decide(c, [{ number: 9, title: "umbenannt", body: `text\n${marker(c)}` }])).toEqual({ action: "comment", issue: 9, title: issueTitle(c) });
  });

  test("open issue with the same title → comment", () => {
    expect(decide(c, [{ number: 11, title: issueTitle(c), body: "von Hand angelegt" }])).toMatchObject({ action: "comment", issue: 11 });
  });

  test("marker wins over title", () => {
    const open = [
      { number: 11, title: issueTitle(c), body: "" },
      { number: 12, title: "x", body: marker(c) },
    ];
    expect(decide(c, open)).toMatchObject({ action: "comment", issue: 12 });
  });
});

describe("cleaning", () => {
  test("stripAnsi removes colour and hyperlink sequences", () => {
    expect(stripAnsi("\u001b[31mrot\u001b[39m \u001b]8;;https://x\u0007link\u001b]8;;\u0007")).toBe("rot link");
  });

  test("truncate cuts by lines and by characters and says so", () => {
    expect(truncate("kurz")).toBe("kurz");
    const many = Array.from({ length: 50 }, (_, i) => `z${i}`).join("\n");
    const cut = truncate(many, 1500, 40);
    expect(cut.split("\n")).toHaveLength(41);
    expect(cut.endsWith("… (gekürzt)")).toBe(true);
    expect(truncate("a".repeat(3000), 100).length).toBe(100 + "\n… (gekürzt)".length);
  });

  test("redact replaces env secrets, URL hosts, credentials, database URLs and tokens", () => {
    const env = secretsFromEnv({
      PLAYWRIGHT_BASE_URL: "https://test.example.net",
      PLAYWRIGHT_RESEND_API_KEY: "re_abcdefghijklmnopqrstuv",
      GITHUB_TOKEN: "ghs_0123456789abcdefghijklmnopqrstuv",
      HOME: "/home/runner",
      SHORT_TOKEN: "abc",
    });
    expect(env.map(([n]) => n).sort()).toEqual(["GITHUB_TOKEN", "PLAYWRIGHT_BASE_URL", "PLAYWRIGHT_RESEND_API_KEY"]);
    const text = [
      "goto https://test.example.net/maps failed; host test.example.net",
      "key re_abcdefghijklmnopqrstuv token ghs_0123456789abcdefghijklmnopqrstuv",
      "db postgres://u:p@db:5432/x",
      "proxy https://user:pass@proxy.example.org/x",
      "other re_zzzzzzzzzzzzzzzzzzzz ghp_aaaaaaaaaaaaaaaaaaaaaaaa",
    ].join("\n");
    const out = redact(text, env);
    expect(out).toContain("goto <PLAYWRIGHT_BASE_URL>/maps failed; host <PLAYWRIGHT_BASE_URL>");
    expect(out).toContain("key <PLAYWRIGHT_RESEND_API_KEY> token <GITHUB_TOKEN>");
    expect(out).toContain("db <database-url>");
    expect(out).toContain("https://<credentials>@proxy.example.org/x");
    expect(out).toContain("other <resend-key> <github-token>");
    expect(out).not.toMatch(/test\.example\.net|abcdefghij|u:p@|user:pass/);
  });

  test("redact replaces the hostname without port, origin with and without port and the host as written", () => {
    const env = secretsFromEnv({ PLAYWRIGHT_BASE_URL: "https://Test.Example.org:8443/base/" });
    expect(secretVariants("https://Test.Example.org:8443/base/")).toEqual(
      expect.arrayContaining(["https://test.example.org:8443", "https://test.example.org", "test.example.org:8443", "test.example.org", "Test.Example.org:8443", "Test.Example.org"]),
    );
    const text = [
      "page.goto: net::ERR_NAME_NOT_RESOLVED test.example.org",
      "at https://test.example.org/maps and https://test.example.org:8443/x",
      "getaddrinfo ENOTFOUND Test.Example.org",
      "origin test.example.org:8443 base https://Test.Example.org:8443/base/",
    ].join("\n");
    const out = redact(text, env);
    expect(out).toBe(
      [
        "page.goto: net::ERR_NAME_NOT_RESOLVED <PLAYWRIGHT_BASE_URL>",
        "at <PLAYWRIGHT_BASE_URL>/maps and <PLAYWRIGHT_BASE_URL>/x",
        "getaddrinfo ENOTFOUND <PLAYWRIGHT_BASE_URL>",
        "origin <PLAYWRIGHT_BASE_URL> base <PLAYWRIGHT_BASE_URL>",
      ].join("\n"),
    );
    expect(leaks(out, env)).toEqual([]);
  });

  test("optional secrets are redacted too (mail base, from address, marketing URL, Resend key, database URL)", () => {
    const env = secretsFromEnv({
      PLAYWRIGHT_T274_MAIL_BASE: "https://mail.intern.example.com",
      PLAYWRIGHT_T274_RESEND_FROM_EMAIL: "absender@intern.example.com",
      PLAYWRIGHT_MARKETING_URL: "https://marketing.intern.example.com",
      PLAYWRIGHT_RESEND_API_KEY: "re_123456789",
      PLAYWRIGHT_T274_DATABASE_URL: "postgres://db.intern.example.com/x",
    });
    const out = redact("mail.intern.example.com absender@intern.example.com marketing.intern.example.com re_123456789 db.intern.example.com", env);
    expect(out).toBe("<PLAYWRIGHT_T274_MAIL_BASE> <PLAYWRIGHT_T274_RESEND_FROM_EMAIL> <PLAYWRIGHT_MARKETING_URL> <PLAYWRIGHT_RESEND_API_KEY> <PLAYWRIGHT_T274_DATABASE_URL>");
  });

  test("leaks finds a value, host or hostname regardless of case and names the secret", () => {
    const env = secretsFromEnv({ PLAYWRIGHT_BASE_URL: "http://app.e2e-target.example.test:3000", GH_TOKEN: "ghs_abcdefabcdefabcdef" });
    expect(leaks("nothing here", env)).toEqual([]);
    expect(leaks("ENOTFOUND APP.E2E-TARGET.example.test", env)).toEqual(["PLAYWRIGHT_BASE_URL"]);
    expect(leaks("token ghs_abcdefabcdefabcdef", env)).toEqual(["GH_TOKEN"]);
    expect(leaks("connect 10.1.2.3:3000", env)).toEqual(["IP-Adresse"]);
    expect(leaks("connect [2001:db8::7]:3000", env)).toEqual(["IP-Adresse"]);
  });

  test("redact ignores letter case of value, origin, host and hostname", () => {
    const out = redact("HTTP://APP.E2E-TARGET.EXAMPLE.TEST:3000/x Http://App.E2e-target.Example.Test:3000 ENOTFOUND APP.E2E-TARGET.EXAMPLE.TEST", secrets);
    expect(out).toBe("<PLAYWRIGHT_BASE_URL>/x <PLAYWRIGHT_BASE_URL> ENOTFOUND <PLAYWRIGHT_BASE_URL>");
    const token = secretsFromEnv({ SOME_SECRET: "AbCdEf123456" });
    expect(redact("x abcdef123456 ABCDEF123456 y", token)).toBe("x <SOME_SECRET> <SOME_SECRET> y");
  });

  test("redact replaces the IPs of the test system and any other IPv4 or IPv6 address", () => {
    const env = secretsFromEnv({ PLAYWRIGHT_BASE_URL: BASE_URL, E2E_TEST_SYSTEM_IPS: "192.0.2.19 2001:db8:42::7\n" });
    expect(env.filter(([n]) => n === "E2E_TEST_SYSTEM_IPS").map(([, v]) => v)).toEqual(["192.0.2.19", "2001:db8:42::7"]);
    const text = "ECONNREFUSED 192.0.2.19:3000 and [2001:DB8:42::7]:3000; other 192.168.1.20, ::ffff:172.16.0.1, 2001:db8:0:0:0:0:0:1, fe80::1%eth0";
    expect(redact(text, env)).toBe("ECONNREFUSED <E2E_TEST_SYSTEM_IPS>:3000 and [<E2E_TEST_SYSTEM_IPS>]:3000; other <ip>, <ip>, <ip>, <ip>%eth0");
    expect(redactIps("no ip: at 12:30:45, a.spec.ts:3:7, MAC aa:bb:cc:dd:ee:ff, std::vector, Playwright 1.62.1, version 1.2.3.4.5")).toBe(
      "no ip: at 12:30:45, a.spec.ts:3:7, MAC aa:bb:cc:dd:ee:ff, std::vector, Playwright 1.62.1, version 1.2.3.4.5",
    );
    expect(containsIp("host 10.0.0.1")).toBe(true);
    expect(containsIp("fe80::1")).toBe(true);
    expect(containsIp("12:30:45")).toBe(false);
  });

  test("cleanError chains all three", () => {
    const raw = `\u001b[2m${"x\n".repeat(60)}\u001b[22m at /home/runner/work/BloomMD/BloomMD/apps/app/e2e/a.spec.ts:1:1`;
    const out = cleanError(raw, []);
    expect(out).not.toContain("\u001b");
    expect(out.endsWith("… (gekürzt)")).toBe(true);
  });
});

describe("redacted artifact", () => {
  test("report.redacted.json and summary.md carry the cases but no URL, host, hostname, path or ANSI", () => {
    for (const r of [report, massReport]) {
      const files = publicFiles(parseReport(r), secrets);
      expect(Object.keys(files).sort()).toEqual(["report.redacted.json", "summary.md"]);
      const all = Object.values(files).join("\n");
      expect(all).not.toMatch(/e2e-target|example\.test|:3000|https?:\/\/|\/home\/runner|\u001b/);
      expect(all).toContain("<PLAYWRIGHT_BASE_URL>");
    }
  });

  test("the redacted report keeps only the known fields", () => {
    const red = redactedReport(parseReport(report), secrets);
    expect(red.counts).toEqual(parseReport(report).counts);
    expect(red.possibleSystemFailure).toBe(false);
    expect(Object.keys(red.cases[0] ?? {}).sort()).toEqual(["durationMs", "error", "file", "id", "line", "marks", "outcome", "project", "title"]);
    // 12 red of 13: more than half, but fewer than 20 ran.
    expect(redactedReport(parseReport(massReport), secrets).possibleSystemFailure).toBe(false);
    expect(redactedReport(parseReport(syntheticReport(15, 10)), secrets).possibleSystemFailure).toBe(true);
  });

  test("a secret value in a field that is not redacted stops the write", () => {
    const parsed = parseReport({ suites: [], errors: [{ message: "Error: ENOTFOUND app.e2e-target.example.test" }] });
    expect(() => publicFiles(parsed, secrets)).not.toThrow();
    // startTime is copied as it is; should it ever carry the host, the check refuses to write.
    expect(() => publicFiles({ ...parsed, startTime: "APP.e2e-target.example.test" }, secrets)).toThrow(/PLAYWRIGHT_BASE_URL/);
  });

  test("CLI redact writes only the two files, URL-free", () => {
    const out = mkdtempSync(path.join(tmpdir(), "e2e-redact-"));
    const proc = Bun.spawnSync(["bun", SCRIPT, "redact", "--report", MASS_FIXTURE, "--out-dir", out], {
      env: { PATH: process.env.PATH ?? "", PLAYWRIGHT_BASE_URL: BASE_URL },
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(proc.exitCode).toBe(0);
    expect(readdirSync(out).sort()).toEqual(["report.redacted.json", "summary.md"]);
    const all = readdirSync(out).map((f) => readFileSync(path.join(out, f), "utf8")).join("\n") + proc.stdout.toString();
    expect(all).not.toMatch(/e2e-target|example\.test|https?:\/\//);
    expect(all).toContain("| rot | 12 (failed 12, timedOut 0, interrupted 0) |");
    expect(all).not.toContain("Systemausfall");
  });

  test("CLI redact without report writes only the summary", () => {
    const out = mkdtempSync(path.join(tmpdir(), "e2e-redact-"));
    const proc = Bun.spawnSync(["bun", SCRIPT, "redact", "--report", path.join(out, "missing.json"), "--out-dir", out], { stdout: "pipe", stderr: "pipe" });
    expect(proc.exitCode).toBe(0);
    expect(readdirSync(out)).toEqual(["summary.md"]);
  });
});

describe("collective issue", () => {
  const mass = parseReport(massReport);
  const normal = parseReport(report);

  test("a possible system failure needs more than half red and at least 20 cases that ran", () => {
    expect(redCases(mass)).toHaveLength(12);
    expect(ranCount(mass)).toBe(13);
    expect(isPossibleSystemFailure(mass)).toBe(false);
    expect(ranCount(normal)).toBe(6);
    expect(isPossibleSystemFailure(normal)).toBe(false);
    expect(isPossibleSystemFailure(parseReport(syntheticReport(10, 10)))).toBe(false);
    expect(isPossibleSystemFailure(parseReport(syntheticReport(11, 9)))).toBe(true);
    expect(isPossibleSystemFailure(parseReport(syntheticReport(10, 9)))).toBe(false);
    expect(isPossibleSystemFailure(parseReport(syntheticReport(11, 328)))).toBe(false);
  });

  test("1 red of 1 → 1 single issue, no collective issue", () => {
    const plan = planRun(parseReport(syntheticReport(1, 0)), []);
    expect(plan.planned.map((p) => p.decision.action)).toEqual(["create"]);
    expect(plan.collective).toBeNull();
  });

  test("11 red of 339 → 11 single issues, no collective issue", () => {
    const plan = planRun(parseReport(syntheticReport(11, 328)), []);
    expect(plan.planned.filter((p) => p.decision.action === "create")).toHaveLength(11);
    expect(plan.skipped).toEqual([]);
    expect(plan.collective).toBeNull();
  });

  test("25 red of 339 → 20 new single issues plus a collective issue with the other 5", () => {
    const parsed = parseReport(syntheticReport(25, 314));
    const plan = planRun(parsed, []);
    expect(plan.planned.filter((p) => p.decision.action === "create")).toHaveLength(20);
    expect(plan.skipped.map((c) => c.title)).toEqual(["Fall 21 @t10021", "Fall 22 @t10022", "Fall 23 @t10023", "Fall 24 @t10024", "Fall 25 @t10025"]);
    expect(plan.collective).toEqual({ overflow: plan.skipped, systemFailure: false });
  });

  test("12 red of 13 (fewer than 20 ran) → 12 single issues, no collective issue", () => {
    const plan = planRun(mass, []);
    expect(plan.planned.filter((p) => p.decision.action === "create")).toHaveLength(12);
    expect(plan.collective).toBeNull();
  });

  test("comments on open issues do not count: 25 red with 5 open → 20 new, 5 comments, no collective issue", () => {
    const parsed = parseReport(syntheticReport(25, 314));
    const open = redCases(parsed).slice(0, 5).map((c, i) => ({ number: 100 + i, title: issueTitle(c), body: marker(c) }));
    const plan = planRun(parsed, open);
    expect(plan.planned.filter((p) => p.decision.action === "comment")).toHaveLength(5);
    expect(plan.planned.filter((p) => p.decision.action === "create")).toHaveLength(20);
    expect(plan.collective).toBeNull();
  });

  test("a system failure gets single issues and the collective issue in addition", () => {
    const parsed = parseReport(syntheticReport(15, 10));
    const plan = planRun(parsed, []);
    expect(plan.planned).toHaveLength(15);
    expect(plan.collective).toEqual({ overflow: [], systemFailure: true });
  });

  test("title carries the Berlin date of the run", () => {
    expect(collectiveTitle(mass)).toBe("E2E-Regression: Sammel-Issue 2026-12-07");
    expect(collectiveTitle({ ...mass, startTime: "2026-12-06T23:30:00Z" })).toBe("E2E-Regression: Sammel-Issue 2026-12-07");
    expect(collectiveTitle({ ...mass, startTime: undefined }, new Date("2026-03-01T12:00:00Z"))).toBe("E2E-Regression: Sammel-Issue 2026-03-01");
  });

  test("body names the reasons, links the single issues of the run (new and commented) and lists the rest", () => {
    const parsed = parseReport(syntheticReport(25, 314));
    const reds = redCases(parsed);
    const open = [{ number: 77, title: issueTitle(reds[0] as CaseResult), body: "" }];
    const plan = planRun(parsed, open);
    const singles: SingleOutcome[] = plan.planned.map(({ c, decision }, i) => ({
      c,
      action: decision.action,
      issue: decision.action === "comment" ? decision.issue : 500 + i,
      ok: true,
    }));
    const body = collectiveBody(parsed, plan, singles, ctx, "create");
    expect(body.startsWith(COLLECTIVE_MARKER)).toBe(true);
    expect(body).toContain("25 rote Fälle von 339 gelaufenen");
    expect(body).toContain("**Zu viele neue Issues:** 4 rote Fälle haben kein eigenes Issue");
    expect(body).not.toContain("Systemausfall");
    expect(body).toContain("**Einzel-Issues dieses Laufs (21):**");
    expect(body).toContain("- #77 (kommentiert): `Fall 1 @t10001`");
    expect(body).toContain("- #501 (neu): `Fall 2 @t10002`");
    expect(body).toContain("**Rote Fälle ohne eigenes Issue (4):**");
    expect(body).toContain("- `Fall 25 @t10025` — `apps/app/e2e/synthetisch.spec.ts:26` (failed)");
    expect(body).toContain(ctx.runUrl);
    expect(body).not.toContain("e2e-regression-id:");
    expect(body).not.toMatch(HOST_PATTERN);
    expect(collectiveBody(parsed, plan, singles, ctx, "comment")).toContain(COLLECTIVE_MARKER);
  });

  test("a failed new issue is listed among the cases without an issue", () => {
    const parsed = parseReport(syntheticReport(15, 10));
    const plan = planRun(parsed, []);
    const singles: SingleOutcome[] = plan.planned.map(({ c }, i) => ({ c, action: "create", issue: i === 0 ? undefined : 600 + i, ok: i !== 0 }));
    const body = collectiveBody(parsed, plan, singles, ctx, "create");
    expect(body).toContain("**Möglicher Systemausfall:** 15 von 25");
    expect(body).toContain("**Rote Fälle ohne eigenes Issue (1):**");
    expect(body).toContain("- `Fall 1 @t10001`");
  });

  test("open collective issue → comment, else create", () => {
    expect(decideCollective(mass, [{ number: 3, title: "E2E-Regression: Fall 1 @t9101", body: "" }])).toEqual({ action: "create", title: collectiveTitle(mass) });
    expect(decideCollective(mass, [{ number: 7, title: "umbenannt", body: `x ${COLLECTIVE_MARKER}` }])).toMatchObject({ action: "comment", issue: 7 });
    expect(decideCollective(mass, [{ number: 8, title: "E2E-Regression: Sammel-Issue 2026-11-30", body: "" }])).toMatchObject({ action: "comment", issue: 8 });
  });

  test("issue number from the URL gh prints", () => {
    expect(issueNumberFromUrl("https://github.com/o/r/issues/812\n")).toBe(812);
    expect(issueNumberFromUrl("nichts")).toBeUndefined();
  });
});

describe("CLI dry-run of the issue rule", () => {
  test("1 red of 1 → 1 single issue, no collective issue", () => {
    const r = dryRun(writeReport(syntheticReport(1, 0)));
    expect(r.code).toBe(0);
    expect([r.created, r.collective]).toEqual([1, 0]);
  });

  test("11 red of 339 → 11 single issues, no collective issue", () => {
    const r = dryRun(writeReport(syntheticReport(11, 328)));
    expect(r.code).toBe(0);
    expect([r.created, r.collective]).toEqual([11, 0]);
  });

  test("25 red → 20 new single issues and a collective issue listing the other 5", () => {
    const r = dryRun(writeReport(syntheticReport(25, 314)));
    expect(r.code).toBe(0);
    expect([r.created, r.collective]).toEqual([20, 1]);
    expect(r.out).toContain("::warning title=E2E-Regression::5 rote Fälle ohne eigenes Issue");
    expect(r.out).toContain("**Rote Fälle ohne eigenes Issue (5):**");
    expect(r.out).toContain("(Dry-run, noch ohne Nummer) (neu): `Fall 20 @t10020`");
    expect(r.out).not.toMatch(HOST_PATTERN);
  });

  test("fixture with 12 red of 13 → 12 single issues, no collective issue", () => {
    const r = dryRun(MASS_FIXTURE);
    expect(r.code).toBe(0);
    expect([r.created, r.collective]).toEqual([12, 0]);
    expect(r.out).not.toMatch(HOST_PATTERN);
  });
});

describe("issue limit", () => {
  const parsed = parseReport(report);
  const reds = redCases(parsed);

  test("only new issues count against the limit; comments on open issues always go through", () => {
    const first = reds[0] as CaseResult;
    const open = [{ number: 4, title: issueTitle(first), body: "" }];
    const { planned, skipped } = planIssues(reds, open, 1);
    expect(planned.map((p) => p.decision.action)).toEqual(["comment", "create"]);
    expect(skipped.map((c) => c.title)).toEqual([(reds[2] as CaseResult).title]);
    expect(planIssues(reds, [], 0).planned).toEqual([]);
    const allOpen = reds.map((c, i) => ({ number: i + 1, title: issueTitle(c), body: "" }));
    expect(planIssues(reds, allOpen, 0).planned).toHaveLength(3);
  });
});

describe("summary", () => {
  test("lists counts, run time and red cases", () => {
    const md = summaryMarkdown(parseReport(report), secrets);
    expect(md).toContain("| bestanden | 2 |");
    expect(md).toContain("| rot | 3 (failed 1, timedOut 1, interrupted 1) |");
    expect(md).toContain("| flaky (ignoriert) | 1 |");
    expect(md).toContain("| übersprungen | 1 |");
    expect(md).toContain("`Raum wird abgebaut @t9006` — `apps/app/e2e/sync-beispiel.spec.ts:7` (interrupted)");
  });

  test("@t698: übersprungene Zeilen stehen als „nicht messbar“ mit Grund, nicht als grün", () => {
    const skipped = (title: string, annotations: Array<{ type: string; description?: string }>) => ({
      title,
      specs: [{ title, file: "wiki-abnahme-t698.spec.ts", tests: [{ projectName: "p", expectedStatus: "skipped", status: "skipped", annotations, results: [{ status: "skipped" }] }] }],
    });
    const parsed = parseReport({
      suites: [
        { title: "wiki-abnahme-t698.spec.ts", suites: [skipped("@t698 K10d p95", [{ type: "nicht-messbar", description: "Testsystem ohne Lastbestand" }]), skipped("@t698 K4f ohne Grund", [])] },
        { title: "x.spec.ts", suites: [skipped("anderer Fall", [{ type: "nicht-messbar", description: "egal" }])] },
      ],
    });
    const md = summaryMarkdown(parsed, secrets);
    expect(md).toContain("### Nicht messbar (@t698): 2 Zeilen der Wiki-Abnahme");
    expect(md).toContain("Testsystem ohne Lastbestand");
    expect(md).toContain("übersprungen ohne Grund");
    expect(md).not.toContain("egal");
    expect(summaryMarkdown(parseReport(report), secrets)).not.toContain("Nicht messbar");
  });

  test("errors outside of tests are redacted", () => {
    const md = summaryMarkdown(parseReport({ suites: [], errors: [{ message: `\u001b[31mError: cannot reach ${BASE_URL}\u001b[39m\nstack` }] }), secrets);
    expect(md).toContain("- Error: cannot reach <PLAYWRIGHT_BASE_URL>");
    expect(md).not.toContain("example.test");
  });

  test("formatDuration", () => {
    expect(formatDuration(4_529)).toBe("5 s");
    expect(formatDuration(125_000)).toBe("2 min 5 s");
    expect(formatDuration(3_725_000)).toBe("1 h 2 min 5 s");
  });
});

describe("parseArgs", () => {
  test("reads the flags", () => {
    expect(parseArgs(["issues", "--report", "r.json", "--run-url", "u", "--dry-run", "--max-issues", "3", "--repo", "o/r"])).toMatchObject({
      command: "issues",
      report: "r.json",
      runUrl: "u",
      dryRun: true,
      maxIssues: 3,
      repo: "o/r",
    });
  });

  test("rejects unknown commands, flags and a missing report", () => {
    expect(() => parseArgs(["send", "--report", "r"])).toThrow();
    expect(() => parseArgs(["redact", "--report", "r"])).toThrow(/--out-dir/);
    expect(parseArgs(["redact", "--report", "r", "--out-dir", "d"]).outDir).toBe("d");
    expect(() => parseArgs(["summary", "--report", "r", "--force"])).toThrow();
    expect(() => parseArgs(["summary"])).toThrow();
    expect(() => parseArgs(["issues", "--report", "r", "--max-issues", "-1"])).toThrow();
  });
});

describe("CLI dry-run", () => {
  test("prints decisions and creates nothing", () => {
    const proc = Bun.spawnSync(
      ["bun", SCRIPT, "issues", "--report", FIXTURE, "--run-url", ctx.runUrl, "--dry-run"],
      // No gh token and an unknown repo: listing open issues fails, the dry-run carries on without them.
      { env: { PATH: process.env.PATH ?? "", HOME: "/nonexistent", GH_TOKEN: "", GH_CONFIG_DIR: "/nonexistent", PLAYWRIGHT_BASE_URL: BASE_URL }, stdout: "pipe", stderr: "pipe" },
    );
    const out = proc.stdout.toString();
    expect(proc.exitCode).toBe(0);
    expect(out.match(/^\[dry-run\] Neues Issue \(Label bug\): E2E-Regression: /gm)).toHaveLength(3);
    expect(out).not.toContain("example.test");
    expect(out).not.toContain("Wackelt");
  });
});

describe("checkout paths", () => {
  // Absolute checkout paths of runner, container, Mac and a file URL, and the root the run script passes.
  const ABS_PATH = /\/home\/runner|\/workspace\/|\/Users\/|\/srv\/|file:\/\//;

  test("stripCheckoutPaths keeps the repository-relative path of any absolute checkout path", () => {
    const text = [
      "at /home/runner/work/BloomMD/BloomMD/apps/app/e2e/a.spec.ts:1:1",
      "at /workspace/bloommd/apps/app/e2e/x.spec.ts:1:2",
      "at helper (/Users/foo/dev/BloomMD/packages/core/src/parser.ts:3:4)",
      "at file:///srv/ci/checkout/scripts/qa/helper.ts:5:6",
      "at /app/apps/app/node_modules/x/packages/y.js:7:8",
    ].join("\n");
    expect(stripCheckoutPaths(text)).toBe(
      [
        "at apps/app/e2e/a.spec.ts:1:1",
        "at apps/app/e2e/x.spec.ts:1:2",
        "at helper (packages/core/src/parser.ts:3:4)",
        "at scripts/qa/helper.ts:5:6",
        "at apps/app/node_modules/x/packages/y.js:7:8",
      ].join("\n"),
    );
  });

  test("relative paths, URLs and paths outside the repository stay as they are", () => {
    const text = "apps/app/e2e/a.spec.ts:3 `scripts/qa/e2e-regression-run.sh` https://github.com/o/r/apps/x http://host/packages/y /lib/x.js ~/apps/z /maps/1";
    expect(stripCheckoutPaths(text)).toBe(text);
    expect(containsCheckoutPath(text)).toBe(false);
  });

  test("the root of the run script is cut, also outside of apps/, packages/ and scripts/; `/` alone is ignored", () => {
    const env = secretsFromEnv({ [ROOT_ENV]: "/ci/build/bloommd/" });
    expect(env).toEqual([[ROOT_ENV, "/ci/build/bloommd"]]);
    expect(redact("at /ci/build/bloommd/node_modules/pw/x.js:1:2 in /CI/BUILD/BLOOMMD", env)).toBe("at node_modules/pw/x.js:1:2 in <E2E_REGRESSION_ROOT>");
    // A root under a system root is a path of its own as well: the folder alone becomes <pfad>.
    const opt = secretsFromEnv({ [ROOT_ENV]: "/opt/build/bloommd/" });
    expect(redact("at /opt/build/bloommd/node_modules/pw/x.js:1:2 in /OPT/BUILD/BLOOMMD", opt)).toBe("at node_modules/pw/x.js:1:2 in <pfad>");
    expect(secretsFromEnv({ [ROOT_ENV]: "/" })).toEqual([]);
  });

  test("leak guard: an absolute checkout path left in a public text is a finding (no value printed)", () => {
    expect(leaks("at /workspace/bloommd/apps/app/e2e/x.spec.ts:1:2", [])).toEqual([PATH_LEAK]);
    expect(leaks("in /ci/build/bloommd", [[ROOT_ENV, "/ci/build/bloommd"]])).toEqual([ROOT_ENV]);
    expect(leaks("in /opt/build/bloommd", [[ROOT_ENV, "/opt/build/bloommd"]])).toEqual([ROOT_ENV, PATH_LEAK]);
    expect(leaks("at /opt/build/bloommd/node_modules/x.js", [[ROOT_ENV, "/opt/build/bloommd"]])).toEqual([ROOT_ENV, PATH_LEAK]);
    expect(() => assertNoLeak("e2e-1", "Titel", "at /Users/foo/BloomMD/packages/core/src/a.ts:1:1", [])).toThrow("e2e-1: Titel oder Text enthält noch Checkout-Pfad; nichts angelegt.");
  });

  test("fixture with foreign checkout paths: issue, summary and redacted report carry only relative paths", () => {
    const parsed = parseReport(JSON.parse(readFileSync(PATHS_FIXTURE, "utf8")) as PwReport);
    const c = redCases(parsed)[0] as CaseResult;
    const body = issueBody(c, ctx);
    expect(body).toContain("at apps/app/e2e/pfade.spec.ts:1:2");
    expect(body).toContain("at helper (packages/core/src/parser.ts:3:4)");
    expect(body).toContain("at scripts/qa/helper.ts:5:6");
    expect(body).not.toMatch(ABS_PATH);
    expect(leaks(body, secrets)).toEqual([]);
    const files = Object.values(publicFiles(parsed, secrets)).join("\n");
    expect(files).not.toMatch(ABS_PATH);
    expect(files).toContain("worker crashed in apps/app/e2e/global-setup.ts:9:1");
  });

  test("CLI dry-run of the fixture: one issue, no absolute path in the output", () => {
    const r = dryRun(PATHS_FIXTURE, { [ROOT_ENV]: "/workspace/bloommd" });
    expect(r.code).toBe(0);
    expect([r.created, r.collective]).toEqual([1, 0]);
    expect(r.out + r.err).not.toMatch(ABS_PATH);
  });
});

describe("dry-run without gh", () => {
  test("gh missing from PATH: open issues count as not readable, the dry-run still prints, exit 0", () => {
    const proc = Bun.spawnSync([process.execPath, SCRIPT, "issues", "--report", FIXTURE, "--run-url", ctx.runUrl, "--dry-run"], {
      env: { PATH: "/nonexistent-bin", HOME: "/nonexistent", PLAYWRIGHT_BASE_URL: BASE_URL },
      stdout: "pipe",
      stderr: "pipe",
    });
    const out = proc.stdout.toString();
    expect(proc.exitCode).toBe(0);
    expect(out).toContain("Hinweis: offene Issues nicht lesbar (gh (GitHub CLI) nicht gefunden)");
    expect(out.match(/^\[dry-run\] Neues Issue \(Label bug\): E2E-Regression: /gm)).toHaveLength(3);
  });

  test("gh missing without dry-run: nothing filed, exit 1", () => {
    const proc = Bun.spawnSync([process.execPath, SCRIPT, "issues", "--report", FIXTURE, "--run-url", ctx.runUrl, "--repo", "owner/name"], {
      env: { PATH: "/nonexistent-bin", HOME: "/nonexistent", PLAYWRIGHT_BASE_URL: BASE_URL },
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(proc.exitCode).toBe(1);
    expect(proc.stderr.toString()).toContain("Offene Issues nicht lesbar (gh issue list: gh (GitHub CLI) nicht gefunden)");
    expect(proc.stdout.toString()).not.toContain("Neues Issue");
  });
});

describe("leak guard", () => {
  test("assertNoLeak names the case and the secret, never the value", () => {
    expect(() => assertNoLeak("e2e-1", "Titel", "sauber", secrets)).not.toThrow();
    let message = "";
    try {
      assertNoLeak("e2e-1", "Titel", "ENOTFOUND APP.E2E-TARGET.EXAMPLE.TEST", secrets);
    } catch (error) {
      expect(error).toBeInstanceOf(LeakError);
      message = (error as Error).message;
    }
    expect(message).toBe("e2e-1: Titel oder Text enthält noch PLAYWRIGHT_BASE_URL; nichts angelegt.");
    expect(() => assertNoLeak("e2e-2", "Titel 10.0.0.9", "", secrets)).toThrow(/IP-Adresse/);
  });

  test("upper-case host fixture: summary, artifact and issue carry no host, hostname or IP in any case", () => {
    const env = secretsFromEnv({ PLAYWRIGHT_BASE_URL: BASE_URL, E2E_TEST_SYSTEM_IPS: "192.0.2.19 2001:db8:42::7" });
    const parsed = parseReport(upperReport);
    const c = redCases(parsed)[0] as CaseResult;
    const body = issueBody(c, { ...ctx, secrets: env });
    expect(body).toContain("<PLAYWRIGHT_BASE_URL>/maps/1");
    expect(body).toContain("ECONNREFUSED <E2E_TEST_SYSTEM_IPS>:3000");
    expect(body).toContain("at 12:30:45 in beispiel.spec.ts:3:7");
    expect(body).not.toMatch(HOST_PATTERN);
    expect(leaks(body, env)).toEqual([]);
    const files = publicFiles(parsed, env);
    expect(Object.values(files).join("\n")).not.toMatch(HOST_PATTERN);
    // Without the IP list the pattern still catches them.
    expect(Object.values(publicFiles(parsed, secrets)).join("\n")).not.toMatch(HOST_PATTERN);
  });

  test("CLI dry-run of the upper-case host fixture: 1 single issue, no host in the output", () => {
    const r = dryRun(UPPER_FIXTURE);
    expect(r.code).toBe(0);
    expect([r.created, r.collective]).toEqual([1, 0]);
    expect(r.out + r.err).not.toMatch(HOST_PATTERN);
    expect(r.out).toContain("<ip>:3000");
  });

  test("CLI redact of the upper-case host fixture writes no host, hostname or IP in any case", () => {
    const out = mkdtempSync(path.join(tmpdir(), "e2e-redact-"));
    const proc = Bun.spawnSync(["bun", SCRIPT, "redact", "--report", UPPER_FIXTURE, "--out-dir", out], {
      env: { PATH: process.env.PATH ?? "", PLAYWRIGHT_BASE_URL: BASE_URL, E2E_TEST_SYSTEM_IPS: "192.0.2.19" },
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(proc.exitCode).toBe(0);
    const all = readdirSync(out).map((f) => readFileSync(path.join(out, f), "utf8")).join("\n") + proc.stdout.toString();
    expect(all).not.toMatch(HOST_PATTERN);
    expect(all).toContain("<PLAYWRIGHT_BASE_URL>");
  });

  test("CLI: a leak in a text that is not redacted (here the run URL) files and prints nothing, exit 3", () => {
    const r = dryRun(UPPER_FIXTURE, {}, "HTTP://APP.E2E-TARGET.EXAMPLE.TEST:3000/run/1");
    expect(r.code).toBe(3);
    expect(r.out).not.toContain("[dry-run]");
    expect(r.err).toContain("::error title=E2E-Regression::Leck-Sperre: ");
    expect(r.err).toContain("PLAYWRIGHT_BASE_URL; nichts angelegt.");
    expect(r.out + r.err).not.toMatch(HOST_PATTERN);
  });
});

// Low review hints from PR #706 (#714): one block per hint.
describe("review hints #706 (#714)", () => {
  const ipEnv = secretsFromEnv({ PLAYWRIGHT_BASE_URL: BASE_URL, E2E_TEST_SYSTEM_IPS: "192.0.2.19 2001:db8:42::7" });

  test("1: the Playwright project name is redacted in the issue text, so the leak guard does not stop the night", () => {
    const c = { ...(redCases(parseReport(report))[0] as CaseResult), project: "testsystem-app.e2e-target.example.test-192.0.2.19" };
    const body = issueBody(c, { ...ctx, secrets: ipEnv });
    expect(body).toContain("- **Projekt:** testsystem-<PLAYWRIGHT_BASE_URL>-<E2E_TEST_SYSTEM_IPS>");
    expect(body).not.toMatch(HOST_PATTERN);
    expect(leaks(body, ipEnv)).toEqual([]);
    expect(issueBody({ ...c, project: "" }, ctx)).toContain("- **Projekt:** (ohne)");
  });

  test("2: the duplicate check lists every open issue, not only those with the label bug", () => {
    const args = openIssueListArgs("owner/name");
    expect(args).not.toContain("--label");
    expect(args).toEqual(["issue", "list", "--repo", "owner/name", "--state", "open", "--limit", "1000", "--json", "number,title,body"]);
  });

  test("2: CLI: an open issue of an earlier run without the label bug gets a comment, no duplicate", () => {
    const parsed = parseReport(report);
    const [first] = redCases(parsed) as [CaseResult];
    // Fake gh: an issue list filtered by label bug is empty (the issue lost its label); without the filter it has it.
    const dir = mkdtempSync(path.join(tmpdir(), "e2e-fake-gh-"));
    writeFileSync(path.join(dir, "open.json"), JSON.stringify([{ number: 77, title: "umbenannt", body: `${marker(first)}\nalter Text` }]));
    const gh = path.join(dir, "gh");
    writeFileSync(gh, `#!/usr/bin/env bash\nfor a in "$@"; do [[ "$a" == "--label" ]] && { echo "[]"; exit 0; }; done\ncat "${path.join(dir, "open.json")}"\n`);
    chmodSync(gh, 0o755);
    const r = dryRun(FIXTURE, { PATH: `${dir}:${process.env.PATH ?? ""}` });
    expect(r.code).toBe(0);
    expect(r.out).toContain("[dry-run] Kommentar an #77: ");
    expect(r.created).toBe(redCases(parsed).length - 1);
  });

  test("3: loopback, unspecified addresses and versions after a product name stay; other addresses go", () => {
    const keep = "127.0.0.1:3000 [::1]:3000 0.0.0.0 :: ::ffff:127.0.0.1 HeadlessChrome/131.0.0.0 Safari/537.36 v1.2.3.4 999.1.2.3";
    expect(redactIps(keep)).toBe(keep);
    expect(containsIp(keep)).toBe(false);
    // Titles of the real suite with addresses in them (@t299, @t209) are no leak.
    expect(leaks("Fremder Host (127.0.0.1 statt localhost) @t299; IPv4-mapped IPv6 (::ffff:127.0.0.1) @t209", [])).toEqual([]);
    expect(redactIps("http://10.0.0.1/x 172.16.0.1 fe80::1 128.0.0.1")).toBe("http://<ip>/x <ip> <ip> <ip>");
  });

  test("3: an IPv4-mapped IPv6 address becomes one <ip>, also for an IP of the test system", () => {
    expect(redactIps("::ffff:10.0.0.1 and ::FFFF:172.16.0.1, 64:ff9b::192.0.2.33.")).toBe("<ip> and <ip>, <ip>.");
    expect(redact("connect ::ffff:192.0.2.19:3000", ipEnv)).toBe("connect <E2E_TEST_SYSTEM_IPS>:3000");
  });

  test("3: an IP of the test system hits only as a whole address", () => {
    const env = secretsFromEnv({ E2E_TEST_SYSTEM_IPS: "10.0.0.1 fd::1" });
    expect(redact("10.0.0.1 10.0.0.12 110.0.0.1 fd::1 fd::12", env)).toBe("<E2E_TEST_SYSTEM_IPS> <ip> <ip> <E2E_TEST_SYSTEM_IPS> <ip>");
    expect(leaks("10.0.0.12 was redacted elsewhere: <ip>", env)).toEqual(["IP-Adresse"]);
    // Another address that contains the secret one is a finding of the pattern, not of the secret.
    expect(leaks("route 110.0.0.15", env)).toEqual(["IP-Adresse"]);
  });

  test("4: CLI summary checks for leaks: a host in the heading prints nothing, exit 3", () => {
    const run = (heading?: string) =>
      Bun.spawnSync(["bun", SCRIPT, "summary", "--report", UPPER_FIXTURE, ...(heading ? ["--heading", heading] : [])], {
        env: { PATH: process.env.PATH ?? "", PLAYWRIGHT_BASE_URL: BASE_URL },
        stdout: "pipe",
        stderr: "pipe",
      });
    const ok = run();
    expect(ok.exitCode).toBe(0);
    expect(ok.stdout.toString()).toContain("| rot | 1");
    expect(ok.stdout.toString()).not.toMatch(HOST_PATTERN);
    const leak = run("Lauf gegen APP.E2E-TARGET.EXAMPLE.TEST");
    expect(leak.exitCode).toBe(3);
    expect(leak.stdout.toString()).toBe("");
    expect(leak.stderr.toString()).toContain("Leck-Sperre: Zusammenfassung enthält noch PLAYWRIGHT_BASE_URL; nichts ausgegeben.");
    expect(leak.stderr.toString()).not.toMatch(HOST_PATTERN);
  });

  test("6: the checkout prefix is cut only in stack frames; URL paths in assertions stay", () => {
    const text = "expect(page).toHaveURL('/docs/apps/x') failed\n    at /workspace/bloommd/apps/app/e2e/a.spec.ts:4:5";
    expect(stripCheckoutPaths(text)).toBe("expect(page).toHaveURL('/docs/apps/x') failed\n    at apps/app/e2e/a.spec.ts:4:5");
    expect(leaks(redact(text, secrets), secrets)).toEqual([]);
    expect(containsCheckoutPath("goto(\"/team/packages/settings\")")).toBe(false);
  });

  test("7: a short root (WORKDIR /app) is cut in stack frames, not in URL paths, and is a finding when left", () => {
    const env = secretsFromEnv({ [ROOT_ENV]: "/app" });
    expect(env).toEqual([[ROOT_ENV, "/app"]]);
    const text = "toHaveURL('/app/settings')\n    at /app/node_modules/playwright/lib/x.js:7:8\n    at file:///app/scripts/qa/h.ts:1:2";
    expect(redact(text, env)).toBe("toHaveURL('/app/settings')\n    at node_modules/playwright/lib/x.js:7:8\n    at scripts/qa/h.ts:1:2");
    expect(leaks("at /app/node_modules/x.js:1:2", env)).toEqual([PATH_LEAK]);
    expect(leaks("toHaveURL('/app/settings') /apps/", env)).toEqual([]);
  });

  test("7: several roots (physical and logical path of a symlinked checkout), one per line", () => {
    const env = secretsFromEnv({ [ROOT_ENV]: "/private/var/ci/bloommd\n/var/ci/bloommd/\n" });
    expect(env).toEqual([
      [ROOT_ENV, "/private/var/ci/bloommd"],
      [ROOT_ENV, "/var/ci/bloommd"],
    ]);
    expect(redact("at /private/var/ci/bloommd/node_modules/a.js:1:2 at /var/ci/bloommd/node_modules/b.js:3:4", env)).toBe(
      "at node_modules/a.js:1:2 at node_modules/b.js:3:4",
    );
  });

  test("8: absolute file paths outside of apps/, packages/ and scripts/ become <pfad>/<file>; the leak guard sees them", () => {
    const text = "ENOENT: open '/opt/bloommd/docs/README.md' at file:///srv/x/node_modules/pw/cli.js:3:4 /home/node/.cache/ms-playwright/x.tar.gz";
    expect(stripCheckoutPaths(text)).toBe("ENOENT: open '<pfad>/README.md' at <pfad>/cli.js:3:4 <pfad>/x.tar.gz");
    expect(leaks("ENOENT: open '/opt/bloommd/docs/README.md'", [])).toEqual([PATH_LEAK]);
    expect(leaks(redact(text, []), [])).toEqual([]);
    // App routes stay.
    for (const keep of ["/maps/1", "/docs/apps/x", "/api/config", "/assets/app.js"]) expect(stripCheckoutPaths(keep)).toBe(keep);
  });
});

describe("Korrekturrunde 1 (#716)", () => {
  test("1: a folder path under a system root is cut to the repository everywhere, also without extension and line number", () => {
    const text = "ENOENT: open '/home/ci-user/bloommd/apps/app/test-results/x'";
    expect(stripCheckoutPaths(text)).toBe("ENOENT: open 'apps/app/test-results/x'");
    expect(redact(text, [])).toBe("ENOENT: open 'apps/app/test-results/x'");
    expect(leaks(text, [])).toEqual([PATH_LEAK]);
    expect(leaks(redact(text, []), [])).toEqual([]);
    for (const root of ["/Users/u/dev/BloomMD", "/opt/build/r", "/private/var/folders/ab/r", "/tmp/r", "/root/r", "/srv/r", "/workspace/r", "/builds/g/r", "/runner/_work/r/r"]) {
      expect(stripCheckoutPaths(`mkdir ${root}/scripts/qa/out failed`)).toBe("mkdir scripts/qa/out failed");
    }
  });

  test("1: other paths under a system root become <pfad>; a folder or user name never stays", () => {
    expect(stripCheckoutPaths("EACCES: mkdir '/home/max.mustermann'")).toBe("EACCES: mkdir '<pfad>'");
    expect(stripCheckoutPaths("cache in /home/node/.cache/ms-playwright, see /opt/a.js.")).toBe("cache in <pfad>, see <pfad>.");
    expect(stripCheckoutPaths("at file:///tmp/pw-xyz/trace/index.html")).toBe("at <pfad>/index.html");
    expect(leaks("cwd /var/lib/ci/work", [])).toEqual([PATH_LEAK]);
    expect(leaks(redact("cwd /var/lib/ci/work", []), [])).toEqual([]);
  });

  test("1: names with spaces under a system root do not leave their second word behind (#740)", () => {
    expect(stripCheckoutPaths("open /Users/Max Mustermann/x.txt failed")).toBe("open <pfad>/x.txt failed");
    expect(stripCheckoutPaths("EACCES: mkdir '/home/Max Mustermann'")).toBe("EACCES: mkdir '<pfad>'");
    expect(stripCheckoutPaths("cwd /Users/Max Mustermann")).toBe("cwd <pfad>");
    // Several names with spaces in one path.
    expect(stripCheckoutPaths("open /Users/Max Mustermann/My Projects/Kunde Meier/x.txt")).toBe("open <pfad>/x.txt");
    expect(stripCheckoutPaths("open /Volumes/Macintosh HD/Users/Max Mustermann/x.txt")).toBe("open <pfad>/x.txt");
    // A folder with a dot before the closing `/` is no file name.
    expect(stripCheckoutPaths("ls /Users/max/Max Mustermann.backup/")).toBe("ls <pfad>/");
    expect(stripCheckoutPaths("log /Users/max/Library/Application Support/BloomMD/a.log")).toBe("log <pfad>/a.log");
    expect(stripCheckoutPaths("at /Users/Max Mustermann/dev/BloomMD/apps/app/e2e/x.spec.ts:3:4")).toBe("at apps/app/e2e/x.spec.ts:3:4");
    // Words after a path are message text, not part of a name.
    expect(stripCheckoutPaths("mkdir /home/node Permission denied")).toBe("mkdir <pfad> Permission denied");
    expect(stripCheckoutPaths("spawn /usr/bin/git failed in src/x")).toBe("spawn <pfad> failed in src/x");
  });

  test("1: app routes and URL paths stay as they are, also with apps/, packages/ or scripts/ in them", () => {
    const keep = [
      "expect(page).toHaveURL('/maps/1') failed",
      "toHaveURL('/app/settings')",
      "toHaveURL('/docs/apps/x')",
      "goto(\"/login?next=/app\")",
      "goto(\"/team/packages/settings\")",
      "/wiki/scripts/x /share/t79 /api/config /account?lang=en",
      "https://example.test/home/u/apps/x http://host/tmp/x",
    ];
    for (const text of keep) {
      expect(stripCheckoutPaths(text)).toBe(text);
      expect(leaks(text, [])).toEqual([]);
    }
  });

  test("2: an IPv4 after any other `<word>/` is an address; only versions after a known product name stay", () => {
    expect(redactIps("x/10.0.0.5")).toBe("x/<ip>");
    expect(redactIps("GET /proxy/10.244.1.7 failed")).toBe("GET /proxy/<ip> failed");
    expect(redactIps("path/192.168.1.5")).toBe("path/<ip>");
    // `node/` is a common URL segment, and Node versions have only three parts (#740).
    expect(redactIps("GET /cluster/node/10.244.1.7 failed")).toBe("GET /cluster/node/<ip> failed");
    expect(leaks("GET /proxy/10.244.1.7 failed", [])).toEqual([IP_LEAK]);
    const keep = "Mozilla/5.0 AppleWebKit/537.36 HeadlessChrome/131.0.0.0 Chrome/131.0.0.0 Safari/537.36 Edg/131.0.2903.86 Firefox/133.0 node/22.11.0 Playwright/1.62.1";
    expect(redactIps(keep)).toBe(keep);
    expect(leaks(keep, [])).toEqual([]);
  });
});

describe("Korrekturrunde 2 (#716)", () => {
  // Report form of Playwright 1.62.1 with --retries=1: attempt 1 ran into the test timeout, the global time limit
  // cancelled the retry (skipped). Playwright counts the case as "1 failed" (status unexpected).
  const cutRetry = JSON.parse(readFileSync(path.join(import.meta.dir, "fixtures/e2e-regression-cut-retry.json"), "utf8")) as PwReport;
  const onlySkipped: PwReport = {
    ...cutRetry,
    suites: (cutRetry.suites ?? []).map((s) => ({ ...s, specs: (s.specs ?? []).filter((spec) => spec.title.startsWith("Nie gestartet")) })),
  };

  test("1: a red first attempt whose retry the time limit cancelled stays red, with the error of that attempt", () => {
    expect(classify({ status: "unexpected", results: [{ status: "timedOut" }, { status: "skipped" }] })).toBe("timedOut");
    expect(classify({ status: "unexpected", results: [{ status: "failed" }, { status: "skipped" }] })).toBe("failed");
    expect(classify({ status: "skipped", results: [{ status: "failed" }, { status: "skipped" }] })).toBe("failed");
    const parsed = parseReport(cutRetry);
    const red = byTitle(parsed.cases, "Export dauert zu lange @t9101");
    expect(red.outcome).toBe("timedOut");
    expect(red.error).toContain("Test timeout of 30000ms exceeded.");
    expect(redCases(parsed).map((c) => c.title)).toEqual(["Export dauert zu lange @t9101"]);
  });

  test("1: real skips stay skipped", () => {
    expect(classify({ status: "skipped", results: [{ status: "skipped" }] })).toBe("skipped");
    expect(classify({ status: "skipped", results: [{ status: "skipped" }, { status: "skipped" }] })).toBe("skipped");
    expect(classify({ status: "expected", results: [{ status: "skipped" }] })).toBe("skipped");
    expect(classify({ status: "unexpected", results: [{ status: "skipped" }] })).toBe("skipped");
    expect(byTitle(parseReport(cutRetry).cases, "Nie gestartet @t9102").outcome).toBe("skipped");
  });

  test("2: the dry run files an issue with the timeout error for the cut retry, none for a run with only skips", () => {
    const red = dryRun(writeReport(cutRetry));
    expect(red.code).toBe(0);
    expect(red.created).toBe(1);
    expect(red.collective).toBe(0);
    expect(red.out).toContain("E2E-Regression: Export dauert zu lange @t9101");
    expect(red.out).toContain("Test timeout of 30000ms exceeded.");
    expect(red.out).not.toContain("Nie gestartet");

    const skipped = dryRun(writeReport(onlySkipped));
    expect(skipped.code).toBe(0);
    expect(skipped.out).toContain("Keine roten Fälle");
    expect(skipped.created).toBe(0);
    expect(skipped.collective).toBe(0);
  });
});

describe("embedding service URL (@t692)", () => {
  const EMBEDDING_URL = "http://embedding.e2e-target.example.test:7997";
  const raw =
    `Error: Dienst nicht erreichbar: ${EMBEDDING_URL} (Voraussetzung: Embedding-Dienst ausgerollt). ` +
    "Probe: Embedding-Dienst nicht erreichbar (embedding.e2e-target.example.test:7997)";

  test("PLAYWRIGHT_EMBEDDING_URL counts as a secret: the host is redacted and the leak guard knows it", () => {
    const env = secretsFromEnv({ PLAYWRIGHT_BASE_URL: BASE_URL, PLAYWRIGHT_EMBEDDING_URL: EMBEDDING_URL });
    expect(env.map(([name]) => name)).toContain("PLAYWRIGHT_EMBEDDING_URL");
    const cleaned = cleanError(raw, env);
    expect(cleaned).not.toMatch(/embedding\.e2e-target/i);
    expect(cleaned).toContain("<PLAYWRIGHT_EMBEDDING_URL>");
    expect(leaks(cleaned, env)).toEqual([]);
    expect(leaks(raw, env)).toContain("PLAYWRIGHT_EMBEDDING_URL");
    expect(() => assertNoLeak("e2e-t692", "Titel", raw, env)).toThrow(/PLAYWRIGHT_EMBEDDING_URL/);
  });
});

describe("checked version (#1245)", () => {
  // A dev release tag and short SHAs, among them one made only of digits and one with an `e` between digits: the redaction
  // (IP addresses, paths, hosts, secrets) must leave all of them alone.
  const LABELS = ["dev-v0.8.0-develop.79", "d5b0a3f", "1234567", "2026e12", "0.8.0-develop.79"];
  const red = () => redCases(parseReport(report))[0] as CaseResult;
  const withEnv = secretsFromEnv({ PLAYWRIGHT_BASE_URL: BASE_URL, E2E_TEST_SYSTEM_IPS: "192.0.2.19 2001:db8:42::7" });

  test("the label is a plain token: tags and short SHAs pass, anything else does not", () => {
    for (const label of LABELS) expect(VERSION_LABEL.test(label)).toBe(true);
    for (const bad of ["", " ", "a b", "-x", "a/b", "a:b", "http://x", "a\nb", "a".repeat(65), "<ip>"]) expect(VERSION_LABEL.test(bad)).toBe(false);
  });

  test("single issue, comment and collective issue name the version", () => {
    const body = issueBody(red(), { ...ctx, version: "dev-v0.8.0-develop.79" });
    expect(body).toContain("- **Geprüfte Version:** `dev-v0.8.0-develop.79`");
    expect(commentBody(red(), { ...ctx, version: "dev-v0.8.0-develop.79" })).toContain("- **Geprüfte Version:** `dev-v0.8.0-develop.79`");
    const parsed = parseReport(massReport);
    const plan = planRun(parsed, [], 20);
    const singles: SingleOutcome[] = plan.planned.map(({ c }) => ({ c, action: "create", ok: true }));
    expect(collectiveBody(parsed, plan, singles, { ...ctx, version: "d5b0a3f" }, "create")).toContain("- **Geprüfte Version:** `d5b0a3f`");
  });

  test("without a version the texts stay as before", () => {
    expect(issueBody(red(), ctx)).not.toContain("Geprüfte Version");
    expect(summaryMarkdown(parseReport(report), secrets)).not.toContain("Geprüfte Version");
  });

  test("summary.md and report.redacted.json carry the version; the leak guard lets them through", () => {
    for (const label of LABELS) {
      const files = publicFiles(parseReport(report), withEnv, undefined, undefined, label);
      expect(files["summary.md"]).toContain(`| Geprüfte Version | \`${label}\` |`);
      expect(JSON.parse(files["report.redacted.json"] as string).testedVersion).toBe(label);
      expect(leaks(files["summary.md"] as string, withEnv)).toEqual([]);
    }
    expect(publicFiles(null, withEnv, undefined, undefined, "d5b0a3f")["summary.md"]).toContain("Geprüfte Version: `d5b0a3f`");
  });

  test("the redaction leaves the label unchanged, in every text it can be in", () => {
    for (const label of LABELS) {
      expect(redact(label, withEnv)).toBe(label);
      expect(redactIps(label)).toBe(label);
      const body = issueBody(red(), { ...ctx, secrets: withEnv, version: label });
      expect(body).toContain(`\`${label}\``);
      expect(() => assertNoLeak("e2e-x", "Titel", body, withEnv)).not.toThrow();
    }
  });

  test("parseArgs reads --version and rejects a label that is no token", () => {
    expect(parseArgs(["issues", "--report", "r", "--version", "dev-v0.8.0-develop.79"]).version).toBe("dev-v0.8.0-develop.79");
    expect(parseArgs(["issues", "--report", "r"]).version).toBeUndefined();
    expect(() => parseArgs(["issues", "--report", "r", "--version", "http://x"])).toThrow(/--version/);
    expect(() => parseArgs(["issues", "--report", "r", "--version", ""])).toThrow(/--version/);
    expect(() => parseArgs(["issues", "--report", "r", "--version"])).toThrow(/--version/);
  });

  test("CLI dry-run: every issue text names the version", () => {
    const proc = Bun.spawnSync(["bun", SCRIPT, "issues", "--report", MASS_FIXTURE, "--run-url", ctx.runUrl, "--version", "dev-v0.8.0-develop.79", "--dry-run"], {
      env: { ...NO_GH, PLAYWRIGHT_BASE_URL: BASE_URL },
      stdout: "pipe",
      stderr: "pipe",
    });
    const out = proc.stdout.toString();
    expect(proc.exitCode).toBe(0);
    const created = out.match(/^\[dry-run\] Neues Issue \(Label bug\): E2E-Regression: /gm) ?? [];
    expect(created.length).toBeGreaterThan(0);
    expect(out.match(/- \*\*Geprüfte Version:\*\* `dev-v0.8.0-develop.79`/g)).toHaveLength(created.length);
  });
});
