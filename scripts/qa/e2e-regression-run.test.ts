import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

// Entry point of the cluster run (#687): exit-code rules, redaction and issue dry-runs without a test system.
// The suite itself (Playwright against the test system) only runs in the cluster; here the script either stops before
// it (configuration, reachability) or processes a fixture report (--from-report).

// Every test starts bash, which starts several bun processes and a DNS lookup (getent) of its own. That takes 0.03-0.6 s
// on an idle machine and up to 3 s with the CPU oversubscribed twice (measured in #1121). Once in CI (verify, run
// 50333642098) a child process stalled until the 5 s default cut it (exit 143 instead of 1). The limit is a safety net
// against a real hang, not an expectation of speed; no expectation changes. It applies to this file only.
setDefaultTimeout(30_000);

const ROOT = path.resolve(import.meta.dir, "../..");
const SCRIPT = path.join(ROOT, "scripts/qa/e2e-regression-run.sh");
const FIXTURES = path.join(ROOT, "scripts/qa/fixtures");
const BASE_URL = "http://app.e2e-target.example.test:3000";
// The test system also answers /api/version (#1245). Without that the run stops with exit 4 before the suite, so every
// fake test system below names this checkout's own HEAD as its stand: the suite then runs in place, as before.
const HEAD_SHA = Bun.spawnSync(["git", "-C", path.resolve(import.meta.dir, "../.."), "rev-parse", "HEAD"]).stdout.toString().trim();
function testSystem(version: Record<string, unknown> | string | number = { gitSha: HEAD_SHA, gitTag: null }, config = 200) {
  return (req: Request): Response => {
    const { pathname } = new URL(req.url);
    if (pathname === "/api/version") return typeof version === "number" ? new Response("nope", { status: version }) : typeof version === "string" ? new Response(version) : Response.json(version);
    return new Response("{}", { status: config });
  };
}
// gh without login: the dry run cannot read open issues and assumes none are open.
const NO_GH = { PATH: process.env.PATH ?? "", HOME: "/nonexistent", GH_TOKEN: "", GH_CONFIG_DIR: "/nonexistent" };
const HOST_PATTERN = /e2e-target|example\.test|http:\/\/|192\.0\.2\.19|2001:db8:42|\/home\/runner/i;

const dirs: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "e2e-regression-run-"));
  dirs.push(dir);
  return dir;
}
afterAll(() => {
  for (const dir of dirs) {
    chmodSync(dir, 0o755);
    rmSync(dir, { recursive: true, force: true });
  }
});
// Absolute checkout paths (runner, container, Mac, file URL) and this checkout itself.
const ABS_PATH = new RegExp(`/home/runner|/workspace/|/Users/|/srv/|file://|${ROOT.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`);

// Async: the reachability test answers from a server in this process, which a blocking spawn would starve.
async function run(args: string[], env: Record<string, string>, script = SCRIPT) {
  const out = tempDir();
  const proc = Bun.spawn(["bash", script, ...args], {
    cwd: ROOT,
    env: { ...NO_GH, E2E_REGRESSION_OUT_DIR: out, ...env },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  return {
    code,
    stdout,
    stderr,
    out,
    publicFiles: existsSync(path.join(out, "public")) ? readdirSync(path.join(out, "public")).sort() : [],
    created: (stdout.match(/^\[dry-run\] Neues Issue \(Label bug\): E2E-Regression: (?!Sammel-Issue)/gm) ?? []).length,
    collective: (stdout.match(/Sammel-Issue/gm) ?? []).length,
  };
}

const DRY = { E2E_REGRESSION_DRY_RUN: "1", PLAYWRIGHT_BASE_URL: BASE_URL };

describe("configuration (exit 2, nothing runs)", () => {
  test("unknown argument", async () => {
    const r = await run(["--nope"], DRY);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain("unbekanntes Argument");
  });

  test("without dry run, repository and token are required", async () => {
    const noRepo = await run([], { PLAYWRIGHT_BASE_URL: BASE_URL, GH_TOKEN: "x" });
    expect(noRepo.code).toBe(2);
    expect(noRepo.stderr).toContain("E2E_REGRESSION_REPO fehlt");
    const noToken = await run([], { PLAYWRIGHT_BASE_URL: BASE_URL, E2E_REGRESSION_REPO: "owner/name" });
    expect(noToken.code).toBe(2);
    expect(noToken.stderr).toContain("GH_TOKEN fehlt");
    expect(noToken.publicFiles).toEqual([]);
  });

  test("without base URL nothing runs", async () => {
    const r = await run([], { E2E_REGRESSION_DRY_RUN: "1", PLAYWRIGHT_BASE_URL: " " });
    expect(r.code).toBe(2);
    expect(r.stderr).toContain("PLAYWRIGHT_BASE_URL fehlt");
  });

  test("an unset (not only empty) base URL is exit 2, not an unbound-variable error", async () => {
    const r = await run([], { E2E_REGRESSION_DRY_RUN: "1" });
    expect(r.code).toBe(2);
    expect(r.stderr).toContain("PLAYWRIGHT_BASE_URL fehlt");
    expect(r.stderr).not.toContain("unbound variable");
  });

  test("--from-report needs the base URL too (the redaction must know the host)", async () => {
    const envs: Array<Record<string, string>> = [{ E2E_REGRESSION_DRY_RUN: "1" }, { E2E_REGRESSION_DRY_RUN: "1", PLAYWRIGHT_BASE_URL: "" }];
    for (const env of envs) {
      const r = await run(["--from-report", path.join(FIXTURES, "e2e-regression-report.json")], env);
      expect(r.code).toBe(2);
      expect(r.stderr).toContain("PLAYWRIGHT_BASE_URL fehlt");
      expect(r.publicFiles).toEqual([]);
      expect(r.created).toBe(0);
    }
  });

  // Root ignores directory permissions, so the case cannot happen there.
  test.skipIf(process.getuid?.() === 0)("an output directory that cannot be entered is exit 2 and removes nothing", async () => {
    const out = tempDir();
    mkdirSync(path.join(out, "public"));
    writeFileSync(path.join(out, "public", "keep.txt"), "x");
    chmodSync(out, 0o000);
    const r = await run(["--from-report", path.join(FIXTURES, "e2e-regression-report.json")], { ...DRY, E2E_REGRESSION_OUT_DIR: out });
    chmodSync(out, 0o755);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain("Ausgabeordner nicht nutzbar");
    expect(existsSync(path.join(out, "public", "keep.txt"))).toBe(true);
  });

  test("a missing report file", async () => {
    const r = await run(["--from-report", "/nonexistent/report.json"], DRY);
    expect(r.code).toBe(2);
  });
});

describe("infrastructure error (exit 4, no tests, no issues)", () => {
  let server: ReturnType<typeof Bun.serve>;
  beforeAll(() => {
    server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("nope", { status: 404 }) });
  });
  afterAll(() => {
    server.stop(true);
  });

  test("/api/config does not answer 200: stops before the suite, never prints the URL", async () => {
    const r = await run([], { E2E_REGRESSION_DRY_RUN: "1", PLAYWRIGHT_BASE_URL: `http://127.0.0.1:${server.port}` });
    expect(r.code).toBe(4);
    expect(r.stderr).toContain("HTTP 404");
    expect(`${r.stdout}${r.stderr}`).not.toContain("127.0.0.1");
    expect(existsSync(path.join(r.out, "report.json"))).toBe(false);
    expect(r.publicFiles).toEqual([]);
    expect(r.created).toBe(0);
  });
});

describe("--from-report with fixtures (dry run)", () => {
  test("report fixture: 3 red → exit 1, 3 single issues, redacted public files", async () => {
    const r = await run(["--from-report", path.join(FIXTURES, "e2e-regression-report.json")], DRY);
    expect(r.code).toBe(1);
    expect(r.stdout).toContain("Rote Fälle: 3.");
    expect(r.created).toBe(3);
    expect(r.publicFiles).toEqual(["report.redacted.json", "summary.md"]);
    const published = ["report.redacted.json", "summary.md"].map((f) => readFileSync(path.join(r.out, "public", f), "utf8")).join("\n");
    expect(published).not.toMatch(HOST_PATTERN);
    expect(r.stdout).not.toMatch(HOST_PATTERN);
  });

  test("12 red of 13 → exit 1, 12 single issues, no collective issue", async () => {
    const r = await run(["--from-report", path.join(FIXTURES, "e2e-regression-mass-failure.json")], DRY);
    expect(r.code).toBe(1);
    expect(r.created).toBe(12);
    expect(r.collective).toBe(0);
    expect(r.stdout).not.toMatch(HOST_PATTERN);
  });

  test("upper-case host and IP addresses are redacted", async () => {
    const r = await run(["--from-report", path.join(FIXTURES, "e2e-regression-uppercase-host.json")], DRY);
    expect(r.code).toBe(1);
    expect(r.created).toBe(1);
    expect(r.stdout).not.toMatch(HOST_PATTERN);
  });

  test("leak guard: a host in the run label stops everything, exit 3, nothing printed", async () => {
    const r = await run(["--from-report", path.join(FIXTURES, "e2e-regression-uppercase-host.json")], {
      ...DRY,
      E2E_REGRESSION_RUN_URL: "HTTP://APP.E2E-TARGET.EXAMPLE.TEST:3000/run",
    });
    expect(r.code).toBe(3);
    expect(r.created).toBe(0);
    expect(r.stderr).toContain("Leck-Sperre");
    expect(r.stderr).not.toMatch(/APP\.E2E-TARGET/);
  });

  test("checkout paths of a container or a Mac in the stack traces: only relative paths in public files and output", async () => {
    const r = await run(["--from-report", path.join(FIXTURES, "e2e-regression-checkout-paths.json")], DRY);
    expect(r.code).toBe(1);
    expect(r.created).toBe(1);
    const published = ["report.redacted.json", "summary.md"].map((f) => readFileSync(path.join(r.out, "public", f), "utf8")).join("\n");
    expect(published).toContain("apps/app/e2e/global-setup.ts:9:1");
    expect(published).not.toMatch(ABS_PATH);
    expect(r.stdout).toContain("at helper (packages/core/src/parser.ts:3:4)");
    expect(r.stdout).not.toMatch(ABS_PATH);
  });

  test("dry run without gh in PATH: open issues not readable, issues still printed, exit 1", async () => {
    // Only the tools the script needs, so a gh in /usr/bin (GitHub runner) stays out of reach.
    const bin = tempDir();
    for (const tool of ["bash", "dirname", "mkdir", "rm", "tr", "date", "sort", "awk", "getent"]) {
      const found = Bun.which(tool);
      if (found) symlinkSync(found, path.join(bin, tool));
    }
    symlinkSync(process.execPath, path.join(bin, "bun"));
    const r = await run(["--from-report", path.join(FIXTURES, "e2e-regression-report.json")], { ...DRY, PATH: bin });
    expect(r.code).toBe(1);
    expect(r.stdout).toContain("offene Issues nicht lesbar (gh (GitHub CLI) nicht gefunden)");
    expect(r.created).toBe(3);
  });

  test("green report → exit 0, no issue step", async () => {
    const dir = tempDir();
    const green = path.join(dir, "green.json");
    writeFileSync(
      green,
      JSON.stringify({
        stats: { startTime: "2026-12-07T02:00:00.000Z", duration: 1000 },
        errors: [],
        suites: [
          {
            title: "gruen.spec.ts",
            file: "gruen.spec.ts",
            specs: [
              {
                title: "Alles gut @t9301",
                tags: ["t9301"],
                file: "gruen.spec.ts",
                line: 2,
                tests: [{ projectName: "chromium", expectedStatus: "passed", status: "expected", results: [{ status: "passed", duration: 5, retry: 0, errors: [] }] }],
              },
            ],
          },
        ],
      }),
    );
    const r = await run(["--from-report", green], DRY);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain("Rote Fälle: 0.");
    expect(r.stdout).toContain("Grün: keine Issues.");
    expect(r.created).toBe(0);
    expect(r.publicFiles).toEqual(["report.redacted.json", "summary.md"]);
  });

  test("empty optional variables are unset, set ones are named without their value", async () => {
    const r = await run(["--from-report", path.join(FIXTURES, "e2e-regression-report.json")], {
      ...DRY,
      PLAYWRIGHT_RESEND_API_KEY: "",
      PLAYWRIGHT_T274_MAIL_BASE: "https://mail.e2e-target.example.test",
    });
    expect(r.stdout).toContain("PLAYWRIGHT_RESEND_API_KEY: nicht gesetzt");
    expect(r.stdout).toContain("PLAYWRIGHT_T274_MAIL_BASE: gesetzt");
    expect(r.stdout).not.toContain("mail.e2e-target");
  });
});

/** A report with one red case whose error carries `stack` (and one green case). */
function reportWith(stack: string): string {
  const file = path.join(tempDir(), "report.json");
  writeFileSync(
    file,
    JSON.stringify({
      stats: { startTime: "2026-12-07T02:00:00.000Z", duration: 1000 },
      errors: [],
      suites: [
        {
          title: "hinweise.spec.ts",
          file: "hinweise.spec.ts",
          specs: [
            {
              title: "Rot mit Stacktrace @t9501",
              tags: ["t9501"],
              file: "hinweise.spec.ts",
              line: 2,
              tests: [{ projectName: "chromium", status: "unexpected", results: [{ status: "failed", duration: 5, errors: [{ message: "Error: rot", stack: `Error: rot\n${stack}` }] }] }],
            },
          ],
        },
      ],
    }),
  );
  return file;
}

// Low review hints from PR #706 (#714) that concern the run script.
describe("review hints #706 (#714)", () => {
  let server: ReturnType<typeof Bun.serve>;
  beforeAll(() => {
    server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: testSystem() });
  });
  afterAll(() => {
    server.stop(true);
  });

  /** Fake `bun` in front of the real one: records the arguments of the suite call and writes a green report. */
  function fakeBun(): { bin: string; argsFile: string; envFile: string } {
    const bin = tempDir();
    const argsFile = path.join(bin, "suite-args.txt");
    const envFile = path.join(bin, "suite-env.txt");
    const green = reportWith("    at x");
    const report = JSON.parse(readFileSync(green, "utf8"));
    report.suites[0].specs[0].tests = [{ projectName: "chromium", status: "expected", results: [{ status: "passed", duration: 5 }] }];
    writeFileSync(green, JSON.stringify(report));
    writeFileSync(
      path.join(bin, "bun"),
      [
        "#!/usr/bin/env bash",
        'if [[ "${1:-}" == "run" && "${2:-}" == "test:e2e:testsystem" ]]; then',
        `  printf '%s\\n' "$@" > "${argsFile}"`,
        `  printf '%s' "\${PLAYWRIGHT_CSP_REWRITTEN_BY_PROXY-<unset>}" > "${envFile}"`,
        `  cp "${green}" "$PLAYWRIGHT_JSON_OUTPUT_NAME"`,
        "  exit 0",
        "fi",
        `exec "${process.execPath}" "$@"`,
        "",
      ].join("\n"),
    );
    chmodSync(path.join(bin, "bun"), 0o755);
    return { bin, argsFile, envFile };
  }

  test("5: the suite gets --global-timeout (default 135 min), so Playwright still writes its report", async () => {
    const { bin, argsFile } = fakeBun();
    const r = await run([], { E2E_REGRESSION_DRY_RUN: "1", PLAYWRIGHT_BASE_URL: `http://127.0.0.1:${server.port}`, PATH: `${bin}:${process.env.PATH ?? ""}` });
    expect(r.code).toBe(0);
    expect(readFileSync(argsFile, "utf8").split("\n")).toContain("--global-timeout=8100000");
  });

  test("5: E2E_REGRESSION_GLOBAL_TIMEOUT_MIN sets it; an invalid value is exit 2 before anything runs", async () => {
    const { bin, argsFile } = fakeBun();
    const env = { E2E_REGRESSION_DRY_RUN: "1", PLAYWRIGHT_BASE_URL: `http://127.0.0.1:${server.port}`, PATH: `${bin}:${process.env.PATH ?? ""}` };
    const r = await run([], { ...env, E2E_REGRESSION_GLOBAL_TIMEOUT_MIN: "10" });
    expect(r.code).toBe(0);
    expect(readFileSync(argsFile, "utf8").split("\n")).toContain("--global-timeout=600000");
    for (const bad of ["0", "abc", "1.5", "-3"]) {
      const b = await run([], { ...env, E2E_REGRESSION_GLOBAL_TIMEOUT_MIN: bad });
      expect(b.code).toBe(2);
      expect(b.stderr).toContain("E2E_REGRESSION_GLOBAL_TIMEOUT_MIN");
    }
  });

  test("#921: PLAYWRIGHT_CSP_REWRITTEN_BY_PROXY unset or blank: the suite gets the default reason", async () => {
    const DEFAULT_REASON = "Testsystem: nginx-Sidecar csp-proxy entfernt upgrade-insecure-requests";
    for (const extra of [{}, { PLAYWRIGHT_CSP_REWRITTEN_BY_PROXY: "" }, { PLAYWRIGHT_CSP_REWRITTEN_BY_PROXY: "  " }]) {
      const { bin, envFile } = fakeBun();
      const r = await run([], { E2E_REGRESSION_DRY_RUN: "1", PLAYWRIGHT_BASE_URL: `http://127.0.0.1:${server.port}`, PATH: `${bin}:${process.env.PATH ?? ""}`, ...extra });
      expect(r.code).toBe(0);
      expect(readFileSync(envFile, "utf8")).toBe(DEFAULT_REASON);
      expect(r.stdout).toContain("PLAYWRIGHT_CSP_REWRITTEN_BY_PROXY: Standard");
      expect(r.stdout).not.toContain(DEFAULT_REASON);
    }
  });

  test("#921: a PLAYWRIGHT_CSP_REWRITTEN_BY_PROXY from outside stays unchanged and is not printed", async () => {
    const { bin, envFile } = fakeBun();
    const reason = "anderer Proxy schreibt die CSP um";
    const r = await run([], { E2E_REGRESSION_DRY_RUN: "1", PLAYWRIGHT_BASE_URL: `http://127.0.0.1:${server.port}`, PATH: `${bin}:${process.env.PATH ?? ""}`, PLAYWRIGHT_CSP_REWRITTEN_BY_PROXY: reason });
    expect(r.code).toBe(0);
    expect(readFileSync(envFile, "utf8")).toBe(reason);
    expect(r.stdout).toContain("PLAYWRIGHT_CSP_REWRITTEN_BY_PROXY: gesetzt");
    expect(r.stdout).not.toContain(reason);
  });

  test("5: --from-report runs no suite, so an invalid time limit does not stop it", async () => {
    const r = await run(["--from-report", path.join(FIXTURES, "e2e-regression-report.json")], { ...DRY, E2E_REGRESSION_GLOBAL_TIMEOUT_MIN: "abc" });
    expect(r.code).toBe(1);
    expect(r.stderr).not.toContain("E2E_REGRESSION_GLOBAL_TIMEOUT_MIN");
  });

  test("7: a checkout behind a symlink: the physical root is cut from stack traces too", async () => {
    const real = realpathSync(ROOT);
    const link = path.join(tempDir(), "checkout-link");
    symlinkSync(real, link);
    const report = reportWith(`    at ${real}/node_modules/playwright/lib/runner.js:7:8`);
    const r = await run(["--from-report", report], DRY, path.join(link, "scripts/qa/e2e-regression-run.sh"));
    expect(r.code).toBe(1);
    expect(r.stdout).toContain("at node_modules/playwright/lib/runner.js:7:8");
    expect(r.stdout).not.toContain("<pfad>");
    expect(r.stdout).not.toContain(real);
  });

  // Root ignores file permissions, so the case cannot happen there.
  test.skipIf(process.getuid?.() === 0)("9: an old public/ that cannot be removed is exit 2, nothing new is written", async () => {
    const out = tempDir();
    const locked = path.join(out, "public", "locked");
    mkdirSync(locked, { recursive: true });
    writeFileSync(path.join(locked, "old.txt"), "x");
    chmodSync(locked, 0o555);
    const r = await run(["--from-report", path.join(FIXTURES, "e2e-regression-report.json")], { ...DRY, E2E_REGRESSION_OUT_DIR: out });
    chmodSync(locked, 0o755);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain("public/ im Ausgabeordner nicht löschbar");
    expect(existsSync(path.join(out, "public", "summary.md"))).toBe(false);
    expect(r.created).toBe(0);
  });
});

// Korrekturrunde 2 (#716): attempt 1 red, the retry cancelled by the global time limit (Playwright exit 1).
describe("Korrekturrunde 2 (#716)", () => {
  let server: ReturnType<typeof Bun.serve>;
  beforeAll(() => {
    server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: testSystem() });
  });
  afterAll(() => {
    server.stop(true);
  });

  /** Fake `bun` in front of the real one: the suite call copies `report` and ends like Playwright at the time limit. */
  function suiteWith(report: string): string {
    const bin = tempDir();
    writeFileSync(
      path.join(bin, "bun"),
      [
        "#!/usr/bin/env bash",
        'if [[ "${1:-}" == "run" && "${2:-}" == "test:e2e:testsystem" ]]; then',
        `  cp "${report}" "$PLAYWRIGHT_JSON_OUTPUT_NAME"`,
        "  exit 1",
        "fi",
        `exec "${process.execPath}" "$@"`,
        "",
      ].join("\n"),
    );
    chmodSync(path.join(bin, "bun"), 0o755);
    return bin;
  }
  const cutRetry = path.join(FIXTURES, "e2e-regression-cut-retry.json");
  const env = (bin: string) => ({ E2E_REGRESSION_DRY_RUN: "1", PLAYWRIGHT_BASE_URL: `http://127.0.0.1:${server.port}`, PATH: `${bin}:${process.env.PATH ?? ""}` });

  test("1: a case red before the time limit is exit 1 with its issue, also when the limit cancelled its retry", async () => {
    const r = await run([], env(suiteWith(cutRetry)));
    expect(r.code).toBe(1);
    expect(r.stdout).toContain("Rote Fälle: 1.");
    expect(r.created).toBe(1);
    expect(r.stdout).toContain("E2E-Regression: Export dauert zu lange @t9101");
  });

  test("1: only skipped cases at the time limit stay exit 4 without issues", async () => {
    const report = JSON.parse(readFileSync(cutRetry, "utf8"));
    report.suites[0].specs = report.suites[0].specs.filter((s: { title: string }) => s.title.startsWith("Nie gestartet"));
    const file = path.join(tempDir(), "only-skipped.json");
    writeFileSync(file, JSON.stringify(report));
    const r = await run([], env(suiteWith(file)));
    expect(r.code).toBe(4);
    expect(r.stdout).toContain("Rote Fälle: 0.");
    expect(r.created).toBe(0);
  });
});

// #1245: the nightly run checks the specs of the stand the test system runs, not those of main.
describe("tested stand (#1245)", () => {
  const TAG = "dev-v0.8.0-develop.79";
  let version: Record<string, unknown> | string | number = {};
  let server: ReturnType<typeof Bun.serve>;
  beforeAll(() => {
    server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: (req) => testSystem(version)(req) });
  });
  afterAll(() => {
    server.stop(true);
  });

  const git = (cwd: string, ...args: string[]) => {
    const p = Bun.spawnSync(["git", "-c", "user.name=t", "-c", "user.email=t@example.test", "-c", "commit.gpgsign=false", ...args], { cwd, stdout: "pipe", stderr: "pipe" });
    if (p.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${p.stderr.toString()}`);
    return p.stdout.toString().trim();
  };

  /**
   * A checkout with the run scripts and two commits: the deployed stand (spec `alt-t9201`) and "main" on top of it
   * (the new spec `neu-t9202`, in no release yet). HEAD is "main".
   */
  function repo() {
    const dir = tempDir();
    git(dir, "init", "-q", "-b", "main");
    mkdirSync(path.join(dir, "scripts/qa"), { recursive: true });
    for (const f of ["e2e-regression-run.sh", "e2e-regression-issues.ts", "e2e-regression-ips.sh"]) copyFileSync(path.join(ROOT, "scripts/qa", f), path.join(dir, "scripts/qa", f));
    mkdirSync(path.join(dir, "apps/app/e2e"), { recursive: true });
    writeFileSync(path.join(dir, "apps/app/e2e/alt-t9201.spec.ts"), "// im ausgerollten Stand\n");
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "ausgerollter Stand");
    const deployed = git(dir, "rev-parse", "HEAD");
    writeFileSync(path.join(dir, "apps/app/e2e/neu-t9202.spec.ts"), "// nur auf main\n");
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "neuer Fall auf main");
    return { dir, script: path.join(dir, "scripts/qa/e2e-regression-run.sh"), deployed, main: git(dir, "rev-parse", "HEAD") };
  }

  /**
   * Fake `bun` in front of the real one: `bun install` and the suite call only record their working directory. The fake
   * suite writes one red case per `e2e/*.spec.ts` it finds there, so the report shows which specs it ran on.
   */
  function fakes() {
    const bin = tempDir();
    const log = tempDir();
    writeFileSync(
      path.join(log, "suite.ts"),
      [
        'import { readdirSync, writeFileSync } from "node:fs";',
        'const files = readdirSync("e2e").filter((f) => f.endsWith(".spec.ts")).sort();',
        "const suites = files.map((f) => {",
        "  const nr = /t(\\d+)\\.spec/.exec(f)?.[1];",
        "  return { title: f, file: f, specs: [{ title: `Fall ${f} @t${nr}`, tags: [`t${nr}`], file: f, line: 1, tests: [{ projectName: 'chromium', status: 'unexpected', results: [{ status: 'failed', duration: 5, errors: [{ message: 'Error: rot' }] }] }] }] };",
        "});",
        "writeFileSync(process.env.PLAYWRIGHT_JSON_OUTPUT_NAME as string, JSON.stringify({ stats: { startTime: '2026-12-27T02:00:00.000Z', duration: 1000 }, errors: [], suites }));",
        "process.exit(1);",
        "",
      ].join("\n"),
    );
    writeFileSync(
      path.join(bin, "bun"),
      [
        "#!/usr/bin/env bash",
        'if [[ "${1:-}" == "install" ]]; then',
        `  echo "$PWD" >> "${log}/install-cwd.txt"`,
        '  [[ -n "${FAKE_INSTALL_FAIL:-}" ]] && exit 1',
        "  exit 0",
        "fi",
        'if [[ "${1:-}" == "run" && "${2:-}" == "test:e2e:testsystem" ]]; then',
        `  echo "$PWD" > "${log}/suite-cwd.txt"`,
        `  exec "${process.execPath}" "${log}/suite.ts"`,
        "fi",
        `exec "${process.execPath}" "$@"`,
        "",
      ].join("\n"),
    );
    chmodSync(path.join(bin, "bun"), 0o755);
    const read = (name: string) => (existsSync(path.join(log, name)) ? readFileSync(path.join(log, name), "utf8").trim() : null);
    return { bin, suiteCwd: () => read("suite-cwd.txt"), installCwd: () => read("install-cwd.txt") };
  }

  const env = (bin: string, tmp: string, extra: Record<string, string> = {}) => ({
    E2E_REGRESSION_DRY_RUN: "1",
    PLAYWRIGHT_BASE_URL: `http://127.0.0.1:${server.port}`,
    PATH: `${bin}:${process.env.PATH ?? ""}`,
    TMPDIR: tmp,
    ...extra,
  });

  test("a case only on main, not in the deployed stand, is not checked and files no issue", async () => {
    const { dir, script, deployed } = repo();
    const f = fakes();
    const tmp = tempDir();
    version = { gitSha: deployed, gitTag: TAG };
    const r = await run([], env(f.bin, tmp), script);
    expect(r.code).toBe(1);
    // The suite ran in a worktree of the deployed stand, after `bun install --frozen-lockfile` there.
    expect(f.suiteCwd()).not.toBeNull();
    expect(f.suiteCwd()).not.toContain(dir);
    expect(f.suiteCwd()).toEndWith("/stand/apps/app");
    expect(f.installCwd()).toBe(f.suiteCwd()?.replace(/\/apps\/app$/, ""));
    expect(r.stdout).toContain("Rote Fälle: 1.");
    expect(r.created).toBe(1);
    expect(r.stdout).toContain("E2E-Regression: Fall alt-t9201.spec.ts @t9201");
    expect(r.stdout).not.toContain("t9202");
    expect(readFileSync(path.join(r.out, "report.json"), "utf8")).not.toContain("t9202");
    // The worktree is gone again, in the checkout and on disk.
    expect(readdirSync(tmp)).toEqual([]);
    expect(git(dir, "worktree", "list").split("\n")).toHaveLength(1);
  });

  test("the same case is checked when the test system runs main", async () => {
    const { script, main } = repo();
    const f = fakes();
    version = { gitSha: main, gitTag: null };
    const r = await run([], env(f.bin, tempDir()), script);
    expect(r.code).toBe(1);
    expect(f.installCwd()).toBeNull();
    expect(f.suiteCwd()).toEndWith("/apps/app");
    expect(r.created).toBe(2);
    expect(r.stdout).toContain("t9201");
    expect(r.stdout).toContain("t9202");
  });

  test("log, summary.md, report.redacted.json and every issue name the version: tag, else short SHA", async () => {
    const { script, deployed } = repo();
    for (const [info, label] of [
      [{ gitSha: deployed, gitTag: TAG }, TAG],
      [{ gitSha: deployed, gitTag: null }, deployed.slice(0, 7)],
    ] as const) {
      version = info;
      const r = await run([], env(fakes().bin, tempDir()), script);
      expect(r.code).toBe(1);
      expect(r.stdout).toContain(`e2e-regression: Geprüfte Version: ${label}.`);
      expect(readFileSync(path.join(r.out, "public/summary.md"), "utf8")).toContain(`| Geprüfte Version | \`${label}\` |`);
      expect(JSON.parse(readFileSync(path.join(r.out, "public/report.redacted.json"), "utf8")).testedVersion).toBe(label);
      expect(r.stdout.match(new RegExp(`- \\*\\*Geprüfte Version:\\*\\* \`${label}\``, "g"))).toHaveLength(r.created);
      expect(r.created).toBeGreaterThan(0);
    }
  });

  test("a tag without a SHA in the answer is resolved in the checkout", async () => {
    const { dir, script, deployed } = repo();
    git(dir, "tag", TAG, deployed);
    const f = fakes();
    version = { gitSha: null, gitTag: TAG };
    const r = await run([], env(f.bin, tempDir()), script);
    expect(r.code).toBe(1);
    expect(f.suiteCwd()).toEndWith("/stand/apps/app");
    expect(r.stdout).toContain("t9201");
    expect(r.stdout).not.toContain("t9202");
  });

  test("version not readable: exit 4, no suite, no worktree, no issues, no public files", async () => {
    const { dir, script, deployed } = repo();
    // No 5xx here: curl would retry it twice with a pause of 10 s each.
    const cases: Array<Record<string, unknown> | string | number> = [404, "kein JSON", "[]", "null", {}, { gitSha: null, gitTag: null, version: "0.8.0" }, { gitSha: "nicht-hex", gitTag: "a b" }, { gitSha: deployed.slice(0, 5) }];
    for (const answer of cases) {
      version = answer;
      const f = fakes();
      const tmp = tempDir();
      const r = await run([], env(f.bin, tmp), script);
      expect([answer, r.code]).toEqual([answer, 4]);
      expect(r.stderr).toContain("Version des Testsystems nicht lesbar");
      expect(`${r.stdout}${r.stderr}`).not.toContain("127.0.0.1");
      expect(f.suiteCwd()).toBeNull();
      expect(f.installCwd()).toBeNull();
      expect(existsSync(path.join(r.out, "report.json"))).toBe(false);
      expect(r.publicFiles).toEqual([]);
      expect(r.created).toBe(0);
      expect(readdirSync(tmp)).toEqual([]);
      expect(git(dir, "worktree", "list").split("\n")).toHaveLength(1);
    }
  });

  test("SHA of the stand not found, also not after git fetch: exit 4, no suite, no issues", async () => {
    const { dir, script } = repo();
    version = { gitSha: "0123456789abcdef0123456789abcdef01234567", gitTag: TAG };
    const f = fakes();
    const tmp = tempDir();
    const r = await run([], env(f.bin, tmp), script);
    expect(r.code).toBe(4);
    expect(r.stderr).toContain(`Der Stand ${TAG} des Testsystems ist im Checkout nicht zu finden`);
    expect(f.suiteCwd()).toBeNull();
    expect(r.publicFiles).toEqual([]);
    expect(r.created).toBe(0);
    expect(readdirSync(tmp)).toEqual([]);
    expect(git(dir, "worktree", "list").split("\n")).toHaveLength(1);
  });

  test("bun install in the worktree fails: exit 4, no suite, the worktree is removed again", async () => {
    const { dir, script, deployed } = repo();
    version = { gitSha: deployed, gitTag: TAG };
    const f = fakes();
    const tmp = tempDir();
    const r = await run([], env(f.bin, tmp, { FAKE_INSTALL_FAIL: "1" }), script);
    expect(r.code).toBe(4);
    expect(r.stderr).toContain("bun install --frozen-lockfile");
    expect(f.suiteCwd()).toBeNull();
    expect(r.created).toBe(0);
    expect(readdirSync(tmp)).toEqual([]);
    expect(git(dir, "worktree", "list").split("\n")).toHaveLength(1);
  });

  test("--from-report: the version comes from E2E_REGRESSION_VERSION, without it \"unbekannt\"; an invalid label is exit 2", async () => {
    const report = path.join(FIXTURES, "e2e-regression-report.json");
    const named = await run(["--from-report", report], { ...DRY, E2E_REGRESSION_VERSION: TAG });
    expect(named.code).toBe(1);
    expect(named.stdout).toContain(`Geprüfte Version: ${TAG}`);
    expect(named.stdout.match(new RegExp(`Geprüfte Version:\\*\\* \`${TAG}\``, "g"))).toHaveLength(named.created);
    expect(readFileSync(path.join(named.out, "public/summary.md"), "utf8")).toContain(`\`${TAG}\``);
    const unnamed = await run(["--from-report", report], DRY);
    expect(unnamed.code).toBe(1);
    expect(unnamed.stdout).toContain("`unbekannt`");
    const bad = await run(["--from-report", report], { ...DRY, E2E_REGRESSION_VERSION: "http://x/y" });
    expect(bad.code).toBe(2);
    expect(bad.stderr).toContain("E2E_REGRESSION_VERSION");
    expect(bad.created).toBe(0);
  });
});
