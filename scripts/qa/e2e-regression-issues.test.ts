import { describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  type CaseResult,
  classify,
  cleanError,
  commentBody,
  decide,
  decideMassFailure,
  formatDuration,
  isMassFailure,
  issueBody,
  issueTitle,
  leaks,
  MASS_FAILURE_MARKER,
  marker,
  marksOf,
  massFailureBody,
  massFailureComment,
  massFailureTitle,
  type ParsedReport,
  parseArgs,
  parseReport,
  planIssues,
  publicFiles,
  type PwReport,
  ranCount,
  redact,
  redactedReport,
  redCases,
  secretsFromEnv,
  secretVariants,
  stableId,
  stripAnsi,
  summaryMarkdown,
  truncate,
} from "./e2e-regression-issues";

// Real Playwright 1.62 JSON report, reduced to the fields the script reads (paths replaced), plus one hand-made
// interrupted case. The second fixture is a hand-made mass failure: 12 red of 13 cases.
const FIXTURE = path.join(import.meta.dir, "fixtures", "e2e-regression-report.json");
const MASS_FIXTURE = path.join(import.meta.dir, "fixtures", "e2e-regression-mass-failure.json");
const SCRIPT = path.join(import.meta.dir, "e2e-regression-issues.ts");
const report = JSON.parse(readFileSync(FIXTURE, "utf8")) as PwReport;
const massReport = JSON.parse(readFileSync(MASS_FIXTURE, "utf8")) as PwReport;
const BASE_URL = "http://app.bloommd-test.svc.cluster.local:3000";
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
    expect(body).not.toContain("bloommd-test.svc");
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
    const env = secretsFromEnv({ PLAYWRIGHT_BASE_URL: "http://app.bloommd-test.svc.cluster.local:3000", GH_TOKEN: "ghs_abcdefabcdefabcdef" });
    expect(leaks("nothing here", env)).toEqual([]);
    expect(leaks("ENOTFOUND APP.BLOOMMD-TEST.svc.cluster.local", env)).toEqual(["PLAYWRIGHT_BASE_URL"]);
    expect(leaks("token ghs_abcdefabcdefabcdef", env)).toEqual(["GH_TOKEN"]);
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
      expect(all).not.toMatch(/bloommd-test|svc\.cluster\.local|:3000|https?:\/\/|\/home\/runner|\u001b/);
      expect(all).toContain("<PLAYWRIGHT_BASE_URL>");
    }
  });

  test("the redacted report keeps only the known fields", () => {
    const red = redactedReport(parseReport(report), secrets);
    expect(red.counts).toEqual(parseReport(report).counts);
    expect(red.massFailure).toBe(false);
    expect(Object.keys(red.cases[0] ?? {}).sort()).toEqual(["durationMs", "error", "file", "id", "line", "marks", "outcome", "project", "title"]);
    expect(redactedReport(parseReport(massReport), secrets).massFailure).toBe(true);
  });

  test("a secret value in a field that is not redacted stops the write", () => {
    const parsed = parseReport({ suites: [], errors: [{ message: "Error: ENOTFOUND app.bloommd-test.svc.cluster.local" }] });
    expect(() => publicFiles(parsed, secrets)).not.toThrow();
    // startTime is copied as it is; should it ever carry the host, the check refuses to write.
    expect(() => publicFiles({ ...parsed, startTime: "APP.bloommd-test.svc.cluster.local" }, secrets)).toThrow(/PLAYWRIGHT_BASE_URL/);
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
    expect(all).not.toMatch(/bloommd-test|svc\.cluster\.local|https?:\/\//);
    expect(all).toContain("**Massenausfall:** 12 rot von 13");
  });

  test("CLI redact without report writes only the summary", () => {
    const out = mkdtempSync(path.join(tmpdir(), "e2e-redact-"));
    const proc = Bun.spawnSync(["bun", SCRIPT, "redact", "--report", path.join(out, "missing.json"), "--out-dir", out], { stdout: "pipe", stderr: "pipe" });
    expect(proc.exitCode).toBe(0);
    expect(readdirSync(out)).toEqual(["summary.md"]);
  });
});

describe("mass failure", () => {
  const mass = parseReport(massReport);
  const normal = parseReport(report);

  test("more than 10 red, or more than half of the cases that ran", () => {
    expect(redCases(mass)).toHaveLength(12);
    expect(ranCount(mass)).toBe(13);
    expect(isMassFailure(mass)).toBe(true);
    // Fixture: 3 red of 6 that ran (skipped does not count) = exactly half → not a mass failure.
    expect(ranCount(normal)).toBe(6);
    expect(isMassFailure(normal)).toBe(false);
    const fake = (red: number, green: number): ParsedReport => ({
      ...normal,
      cases: [
        ...Array.from({ length: red }, (_, i) => ({ ...normal.cases[0], id: `r${i}`, outcome: "failed" as const }) as CaseResult),
        ...Array.from({ length: green }, (_, i) => ({ ...normal.cases[0], id: `g${i}`, outcome: "passed" as const }) as CaseResult),
      ],
    });
    expect(isMassFailure(fake(10, 100))).toBe(false);
    expect(isMassFailure(fake(11, 100))).toBe(true);
    expect(isMassFailure(fake(4, 4))).toBe(false);
    expect(isMassFailure(fake(5, 4))).toBe(true);
  });

  test("title carries the Berlin date of the run", () => {
    expect(massFailureTitle(mass)).toBe("E2E-Regression: Massenausfall 2026-12-07");
    expect(massFailureTitle({ ...mass, startTime: "2026-12-06T23:30:00Z" })).toBe("E2E-Regression: Massenausfall 2026-12-07");
    expect(massFailureTitle({ ...mass, startTime: undefined }, new Date("2026-03-01T12:00:00Z"))).toBe("E2E-Regression: Massenausfall 2026-03-01");
  });

  test("body lists every red test, links the run and leaks no host", () => {
    const body = massFailureBody(mass, ctx);
    expect(body.startsWith(MASS_FAILURE_MARKER)).toBe(true);
    expect(body).toContain("12 rote Fälle von 13 gelaufenen");
    expect(body).toContain(ctx.runUrl);
    for (let i = 1; i <= 12; i++) expect(body).toContain(`\`Fall ${i} @t${9100 + i}\``);
    expect(body).not.toContain("Fall vorher");
    expect(body).not.toMatch(/bloommd-test\.svc|cluster\.local|:3000/);
    expect(massFailureComment(mass, ctx)).toContain(MASS_FAILURE_MARKER);
  });

  test("open collective issue → comment, else create", () => {
    expect(decideMassFailure(mass, [{ number: 3, title: "E2E-Regression: Fall 1 @t9101", body: "" }])).toEqual({ action: "create", title: massFailureTitle(mass) });
    expect(decideMassFailure(mass, [{ number: 7, title: "umbenannt", body: `x ${MASS_FAILURE_MARKER}` }])).toMatchObject({ action: "comment", issue: 7 });
    expect(decideMassFailure(mass, [{ number: 8, title: "E2E-Regression: Massenausfall 2026-11-30", body: "" }])).toMatchObject({ action: "comment", issue: 8 });
  });

  test("CLI dry-run of the mass failure fixture plans exactly one collective issue", () => {
    const proc = Bun.spawnSync(["bun", SCRIPT, "issues", "--report", MASS_FIXTURE, "--run-url", ctx.runUrl, "--dry-run"], {
      env: { PATH: process.env.PATH ?? "", HOME: "/nonexistent", GH_TOKEN: "", GH_CONFIG_DIR: "/nonexistent", PLAYWRIGHT_BASE_URL: BASE_URL },
      stdout: "pipe",
      stderr: "pipe",
    });
    const out = proc.stdout.toString();
    expect(proc.exitCode).toBe(0);
    expect(out.match(/^\[dry-run\] /gm)).toHaveLength(1);
    expect(out).toContain("[dry-run] Neues Issue (Label bug): E2E-Regression: Massenausfall 2026-12-07");
    expect(out).not.toMatch(/bloommd-test\.svc|cluster\.local|:3000/);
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

  test("errors outside of tests are redacted", () => {
    const md = summaryMarkdown(parseReport({ suites: [], errors: [{ message: `\u001b[31mError: cannot reach ${BASE_URL}\u001b[39m\nstack` }] }), secrets);
    expect(md).toContain("- Error: cannot reach <PLAYWRIGHT_BASE_URL>");
    expect(md).not.toContain("svc.cluster.local");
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
    expect(out).not.toContain("svc.cluster.local");
    expect(out).not.toContain("Wackelt");
  });
});
