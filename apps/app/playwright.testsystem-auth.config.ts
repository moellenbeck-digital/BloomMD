import path from "node:path";
import { defineConfig, devices } from "@playwright/test";

/**
 * Cloud cases that create real accounts and need the confirmation mail, against an already running test system WITHOUT the
 * auth bypass (real sign-in, mails in an outbox the tests can read). Unlike `playwright.testsystem.config.ts` (instance with
 * `BLOOMMD_E2E_AUTH_BYPASS=1`, which excludes these specs) this config runs exactly:
 * - `agent-gate-start-cloud-t599.spec.ts` (#599 K6; the cloud spec contains only K6),
 * - `agent-gate-finish-cloud-t600.spec.ts` (#600 K8),
 * - `agent-bereich-unbekannt-t1297.spec.ts` (#1297 K1-K5: unknown area, request for an area, owner decision in the UI),
 * - `agent-karte-doppelt-409-t1310.spec.ts` (#1310: second create of a map with the same name by an agent token → 409 `MAP_EXISTS`, no copy),
 * - `agent-vorschlaege-sichtbar-t1298.spec.ts` (#1298 K1-K8: own open proposals visible to the agent, owner badge, bulk release and rejection; agent calls via the CLI MCP against the instance),
 * - `remote-mcp-t1301.spec.ts` (#1301 K1-K8: Remote-MCP `POST /mcp` with an agent token; rights, 401/403, 429, size limit; the limits of the instance are read from `BLOOMMD_MCP_*`, see below),
 * - `freigabe-verifiziert-cloud-t1596.spec.ts` (#1596 K1-K7: release by the owner signs a card off, `agent context` loads it; agent token, mail outbox over HTTP, cleanup in `afterEach`),
 * - `account-abuse-protection.spec.ts` (#277 K1-K5; K6 only with `PLAYWRIGHT_MARKETING_URL`, see below).
 * `team-init-cloud-t743.spec.ts` is not part of it. This config starts nothing: no `webServer`, no `globalSetup`.
 *
 * Env (both required, no defaults; the values are not part of this repository):
 * - `PLAYWRIGHT_BASE_URL`: the app of the auth instance, e.g. `http://<auth-instance-host>:3000`.
 * - `PLAYWRIGHT_MAIL_OUTBOX`: its mail outbox, an `http(s)` URL (e.g. `<PLAYWRIGHT_BASE_URL>/_outbox/mail-outbox.jsonl`,
 *   404 = no mail yet) or a file path (see `e2e/fixtures/mail-outbox.ts`).
 * - `BLOOMMD_MCP_RATE_LIMIT` and `BLOOMMD_MCP_MAX_RESPONSE_BYTES` (optional, only for @t1301): the limits the instance runs with (calls per minute
 *   and token; bytes of one tool answer). The test cannot read them from a foreign system. Unset, the step that needs the value (K6: 429, K7: answer too large)
 *   is skipped with a reason shown in the list; all other steps run. Set them, and the instance must have been started with the same values, to run K6/K7.
 * - `PLAYWRIGHT_MARKETING_URL` (optional): marketing site; only then K6 of #277 (privacy policy on app and marketing) runs.
 * - `PLAYWRIGHT_ARTIFACTS_DIR` (optional, default `./test-results-testsystem-auth`; `results/` and `report/`).
 *
 * Run the cases one ticket at a time, not as one combined run: `--grep @t599`, `--grep @t600`, `--grep @t1297`, `--grep @t1310`, `--grep @t1298`, `--grep @t1301`, `--grep @t1596`, `--grep @t277`. @t277 uses up the
 * login limit of the instance (`login`, 10 attempts per 15 minutes); in a combined run t599 K6 and t600 K8 then fail with
 * "Zu viele Versuche". After @t277 wait at least 15 minutes or restart the instance (throwaway DB). A failed login leaves the
 * account of the case behind.
 *
 * Over plain http the browser is started with `--unsafely-treat-insecure-origin-as-secure=<origin of PLAYWRIGHT_BASE_URL>`
 * (same reason as in the testsystem config). Select further with `--grep` on the command line. See `e2e/README.md`.
 */

const example =
  "PLAYWRIGHT_BASE_URL=http://<auth-instance-host>:3000 PLAYWRIGHT_MAIL_OUTBOX=http://<auth-instance-host>:3000/_outbox/mail-outbox.jsonl bun run test:e2e:testsystem-auth";

const baseURL = process.env.PLAYWRIGHT_BASE_URL?.trim();
if (!baseURL) {
  throw new Error(`PLAYWRIGHT_BASE_URL is not set. playwright.testsystem-auth.config.ts tests an already running system with real sign-in and starts no server. Example: ${example} (see apps/app/e2e/README.md)`);
}
try {
  new URL(baseURL);
} catch {
  throw new Error(`PLAYWRIGHT_BASE_URL is not a valid URL: "${baseURL}". Expected e.g. http://<auth-instance-host>:3000 (see apps/app/e2e/README.md)`);
}

const mailOutbox = process.env.PLAYWRIGHT_MAIL_OUTBOX?.trim();
if (!mailOutbox) {
  throw new Error(
    "PLAYWRIGHT_MAIL_OUTBOX is not set. These cases create real accounts and follow the confirmation link from the mail, so the config needs the outbox of the system under test " +
      `(an http(s) URL or a file path). Example: ${example} (see apps/app/e2e/README.md)`,
  );
}
if (/^https?:/i.test(mailOutbox)) {
  try {
    new URL(mailOutbox);
  } catch {
    throw new Error(`PLAYWRIGHT_MAIL_OUTBOX is not a valid URL: "${mailOutbox}". Expected an http(s) URL or a file path (see apps/app/e2e/README.md)`);
  }
}

// Plain http is not a secure context (no `crypto.randomUUID`, `navigator.clipboard`); treat exactly the origin under test as secure.
const baseOrigin = new URL(baseURL).origin;
const insecureOriginArgs = baseURL.toLowerCase().startsWith("http:") ? [`--unsafely-treat-insecure-origin-as-secure=${baseOrigin}`] : [];

const artifactsDir = path.resolve(process.env.PLAYWRIGHT_ARTIFACTS_DIR?.trim() || "./test-results-testsystem-auth");

export default defineConfig({
  testDir: "./e2e",
  testMatch: [/agent-gate-start-cloud-t599\.spec\.ts/, /agent-gate-finish-cloud-t600\.spec\.ts/, /agent-bereich-unbekannt-t1297\.spec\.ts/, /agent-karte-doppelt-409-t1310\.spec\.ts/, /agent-vorschlaege-sichtbar-t1298\.spec\.ts/, /remote-mcp-t1301\.spec\.ts/, /freigabe-verifiziert-cloud-t1596\.spec\.ts/, /account-abuse-protection\.spec\.ts/],
  // K6 of #277 reads the privacy policy on the marketing site, which the auth instance does not serve; it runs only when `PLAYWRIGHT_MARKETING_URL` is set.
  grepInvert: process.env.PLAYWRIGHT_MARKETING_URL?.trim() ? undefined : /K6: Datenschutzerklärung/,
  // Real sign-in, CLI calls and mail polling over the network: generous like the local agent-gate and account-abuse stages.
  timeout: 180_000,
  expect: { timeout: 30_000 },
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
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
});
