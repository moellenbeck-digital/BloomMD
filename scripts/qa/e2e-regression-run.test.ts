import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

// Entry point of the cluster run (#687): exit-code rules, redaction and issue dry-runs without a test system.
// The suite itself (Playwright against the test system) only runs in the cluster; here the script either stops before
// it (configuration, reachability) or processes a fixture report (--from-report).

const ROOT = path.resolve(import.meta.dir, "../..");
const SCRIPT = path.join(ROOT, "scripts/qa/e2e-regression-run.sh");
const FIXTURES = path.join(ROOT, "scripts/qa/fixtures");
const BASE_URL = "http://app.e2e-target.example.test:3000";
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
async function run(args: string[], env: Record<string, string>) {
  const out = tempDir();
  const proc = Bun.spawn(["bash", SCRIPT, ...args], {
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
