import { defineConfig, devices } from "@playwright/test";
import { MAIL_OUTBOX_PATH } from "./e2e/fixtures/mail-outbox";
import { nextServerCommand } from "./playwright-server";
import { nextServerCommand as marketingServerCommand } from "../marketing/playwright-server";

/**
 * Abuse protection for the free trial account (#277), local stage: real database, real auth, mails
 * in the file outbox. Same server setup as the open-signup suite (no auth bypass), but the spec
 * `account-abuse-protection.spec.ts` is the one that runs, and it reads the app and the mails from
 * `PLAYWRIGHT_BASE_URL` and `PLAYWRIGHT_MAIL_OUTBOX`; this config sets both to its own local server
 * and file outbox, whatever the environment says (against a test system use the testsystem config).
 *
 * K6 reads the privacy policy on the app and on the marketing site, so the config starts both servers (marketing on
 * `PLAYWRIGHT_ACCOUNT_ABUSE_MARKETING_PORT`, default 3514) and points `PLAYWRIGHT_MARKETING_URL` at it; without it the
 * spec would derive the marketing host from the app URL and read the app twice.
 *
 * Needs a migrated database: `PLAYWRIGHT_ACCOUNT_ABUSE_DATABASE_URL` (or `DATABASE_URL`), e.g. the
 * local stack from `deploy/local/docker-compose.yml` after `bun run db:migrate`. A throwaway database.
 */

const PORT = Number(process.env.PLAYWRIGHT_ACCOUNT_ABUSE_PORT ?? 3513);
const baseURL = process.env.PLAYWRIGHT_ACCOUNT_ABUSE_BASE_URL ?? `http://localhost:${PORT}`;
const MARKETING_PORT = Number(process.env.PLAYWRIGHT_ACCOUNT_ABUSE_MARKETING_PORT ?? 3514);
const marketingURL = `http://localhost:${MARKETING_PORT}`;
const databaseUrl = process.env.PLAYWRIGHT_ACCOUNT_ABUSE_DATABASE_URL ?? process.env.DATABASE_URL;

if (!databaseUrl) {
  throw new Error("The account-abuse E2E suite needs PLAYWRIGHT_ACCOUNT_ABUSE_DATABASE_URL (or DATABASE_URL) pointing at a migrated Postgres.");
}

// The spec reads these two from the environment (it also runs against a test system by URL).
process.env.PLAYWRIGHT_BASE_URL = baseURL;
process.env.PLAYWRIGHT_MAIL_OUTBOX = MAIL_OUTBOX_PATH;
process.env.PLAYWRIGHT_MARKETING_URL = marketingURL;

export default defineConfig({
  testDir: "./e2e",
  testMatch: /account-abuse-protection\.spec\.ts/,
  // K1 walks signup, confirmation, login, /app and /account in one go. In CI `next dev` (webpack) compiles each of those
  // routes on first hit; even with the warm-up below the run needs headroom (#277: K1 took 54-72 s against 60 s).
  timeout: 120_000,
  expect: { timeout: 10_000 },
  globalSetup: "./playwright-account-abuse-setup.ts",
  fullyParallel: false,
  retries: 0,
  workers: 1,
  reporter: [["list"]],
  use: {
    baseURL,
    trace: "on-first-retry",
    screenshot: "only-on-failure",
  },
  webServer: [
    {
      command: nextServerCommand(PORT),
      url: `${baseURL}/signup`,
      // Never adopt an already running server: one with the auth bypass would pass for the wrong reason.
      reuseExistingServer: false,
      timeout: 120_000,
      env: {
        NEXT_PUBLIC_SITE_URL: baseURL,
        NEXT_PUBLIC_APP_URL: baseURL,
        NEXT_PUBLIC_MARKETING_URL: marketingURL,
        BLOOMMD_REQUIRE_AUTH: "1",
        BLOOMMD_AUTH_SECRET: "ci-only-auth-secret-that-is-long-and-random",
        BLOOMMD_LOCAL_DEPLOYMENT: "1",
        BLOOMMD_BETA_ACCESS: "0",
        // The test marker only enables the mail outbox here; the bypass flag stays unset on purpose.
        BLOOMMD_E2E_TEST_MODE: "1",
        BLOOMMD_E2E_MAIL_OUTBOX: MAIL_OUTBOX_PATH,
        BLOOMMD_E2E_AUTH_BYPASS: "",
        BLOOMMD_MAIL_HOURLY_LIMIT: "50",
        DATABASE_URL: databaseUrl,
      },
    },
    {
      // Marketing site for K6 (privacy policy, DE and EN); it needs no database and no auth.
      command: marketingServerCommand(MARKETING_PORT),
      cwd: "../marketing",
      url: `${marketingURL}/datenschutz`,
      reuseExistingServer: false,
      timeout: 120_000,
      env: {
        NEXT_PUBLIC_SITE_URL: marketingURL,
        NEXT_PUBLIC_MARKETING_URL: marketingURL,
        NEXT_PUBLIC_APP_URL: baseURL,
      },
    },
  ],
  projects: [{ name: "chromium-account-abuse", use: { ...devices["Desktop Chrome"] } }],
});
