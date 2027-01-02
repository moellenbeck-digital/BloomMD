import path from "node:path";
import { defineConfig, devices } from "@playwright/test";
import { t698Metadata } from "./e2e/wiki-abnahme-t698-metadata";

/**
 * UI tests against an already running test system (e.g. `http://<testsystem-host>:3000`). Unlike `playwright.config.ts`
 * this config starts nothing: no `webServer`, no `globalSetup` (the dev-route warm-up is for `next dev`).
 *
 * Prerequisite: the test system runs in test mode (`BLOOMMD_REQUIRE_AUTH=1`, `BLOOMMD_E2E_AUTH_BYPASS=1`,
 * `BLOOMMD_E2E_TEST_MODE=1`, `BLOOMMD_LOCAL_DEPLOYMENT=1`; in a production build the bypass needs all three).
 *
 * Env: `PLAYWRIGHT_BASE_URL` (required), `PLAYWRIGHT_ARTIFACTS_DIR` (optional, default
 * `./test-results-testsystem`; results go to `results/`, the HTML report to `report/`).
 *
 * Over plain http the browser is started with `--unsafely-treat-insecure-origin-as-secure=<origin of PLAYWRIGHT_BASE_URL>`
 * so the page is a secure context (see `insecureOriginArgs` below).
 *
 * Select tests only on the command line: `--grep @t<nr>`. This config sets no `grep`.
 * See `e2e/README.md`.
 */

const baseURL = process.env.PLAYWRIGHT_BASE_URL?.trim();
if (!baseURL) {
  throw new Error(
    "PLAYWRIGHT_BASE_URL is not set. playwright.testsystem.config.ts tests an already running system and starts no server. " +
      "Example: PLAYWRIGHT_BASE_URL=http://<testsystem-host>:3000 bunx playwright test -c playwright.testsystem.config.ts --grep @t<nr> (see apps/app/e2e/README.md)",
  );
}
try {
  new URL(baseURL);
} catch {
  throw new Error(`PLAYWRIGHT_BASE_URL is not a valid URL: "${baseURL}". Expected e.g. http://<testsystem-host>:3000 (see apps/app/e2e/README.md)`);
}

// Test systems are often reachable only over plain http (e.g. `http://<testsystem-host>:3000`), which
// is not a secure context: `crypto.randomUUID` and `navigator.clipboard` are missing there, although the app expects
// them in production (https). Treat exactly the origin under test as secure so the specs exercise the real code paths.
// https and unchanged local runs get no extra flag.
const baseOrigin = new URL(baseURL).origin;
const insecureOriginArgs = baseURL.toLowerCase().startsWith("http:") ? [`--unsafely-treat-insecure-origin-as-secure=${baseOrigin}`] : [];

const artifactsDir = path.resolve(process.env.PLAYWRIGHT_ARTIFACTS_DIR?.trim() || "./test-results-testsystem");

// Need real sign-in and cloud storage, which the auth bypass of the test system does not provide. PR CI runs them in
// `e2e-offline-cloud` (playwright.offline-cloud.config.ts).
const cloudSpecs = [/sync-unsaved-t1248\.spec\.ts/, /sync-reopen-t1213\.spec\.ts/, /rename-open-note-t1221\.spec\.ts/, /unsent-notes-t1307\.spec\.ts/];

export default defineConfig({
  testDir: "./e2e",
  // A project-level testIgnore replaces the top-level one, so the exclusions live in the project below.
  // offline-t346.spec.ts stays ignored (own servers and ports); its former case @t505 (restore via the history dialog, tab open) lives in history-restore-t505.spec.ts and runs against a running system.
  // Angaben für `wiki:abnahme --e2e-bericht` (Commit, Ziel, Zeitpunkt, Ort); das Ziel steht nur im Bericht.
  metadata: t698Metadata("testsystem", baseOrigin),
  timeout: 30_000,
  expect: {
    timeout: 10_000,
  },
  fullyParallel: false,
  retries: 0,
  workers: 1,
  outputDir: path.join(artifactsDir, "results"),
  reporter: [["list"], ["html", { open: "never", outputFolder: path.join(artifactsDir, "report") }]],
  use: {
    baseURL,
    trace: "on-first-retry",
    screenshot: "only-on-failure",
    // The old headless shell ignores the flag; the full Chromium (new headless mode) honours it.
    ...(insecureOriginArgs.length > 0 ? { channel: "chromium" as const, launchOptions: { args: insecureOriginArgs } } : {}),
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
      // Suites that need their own server env/ports (see their own configs), plus the mobile smoke suite.
      testIgnore: [/mobile-(smoke|matrix)\.spec\.ts/, /wiki(?:-timelapse-demo)?\.spec\.ts/, /wiki-proposals-t533\.spec\.ts/, /wiki-bereichsrechte-t950\.spec\.ts/, /learnings-w0-t(?:345|432|433|435)\.spec\.ts/, /offline-t346\.spec\.ts/, /beta-gate\.spec\.ts/, /open-signup\.spec\.ts/, /trial-readonly-t378\.spec\.ts/, /agent-gate-start-cloud-t599\.spec\.ts/, /agent-gate-finish-cloud-t600\.spec\.ts/, /agent-bereich-unbekannt-t1297\.spec\.ts/, /agent-karte-doppelt-409-t1310\.spec\.ts/, /agent-vorschlaege-sichtbar-t1298\.spec\.ts/, /remote-mcp-t1301\.spec\.ts/, /freigabe-verifiziert-cloud-t1596\.spec\.ts/, /team-init-cloud-t743\.spec\.ts/, /palette-inhaltssuche-cloud-t835\.spec\.ts/, /knoten-kommentare-t469\.spec\.ts/, /link-preview-rate-limit-t208\.spec\.ts/, /(^|\/)collaboration\.spec\.ts$/, /visual-regression\.spec\.ts/, /plausible-tracking-local\.spec\.ts/, /offline-file-conflict-t1251\.spec\.ts/, ...cloudSpecs],
    },
  ],
});
