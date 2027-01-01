import { defineConfig, devices } from "@playwright/test";
import { nextServerCommand } from "./playwright-server";

/**
 * Rate limit of the public link preview (#208): own server WITHOUT the E2E auth bypass.
 *
 * The default E2E run sets `BLOOMMD_E2E_AUTH_BYPASS=1`, and the bypass makes `assertRateLimit` return at once, so a 429
 * can never occur there. This run starts a server like the account-abuse suite (bypass flag unset on purpose) but
 * without a database: the counter then lives in memory, which is the same code path the Bun tests use. Nothing leaves
 * the machine; the spec only sends refused (private) targets, which are rejected before any outbound request.
 *
 * Never adopts a running server: one with the bypass would pass for the wrong reason.
 */

const PORT = Number(process.env.PLAYWRIGHT_LINK_PREVIEW_RATE_LIMIT_PORT ?? 3515);
const baseURL = `http://localhost:${PORT}`;

// The spec reads the server address from the environment.
process.env.PLAYWRIGHT_BASE_URL = baseURL;

export default defineConfig({
  testDir: "./e2e",
  testMatch: /link-preview-rate-limit-t208\.spec\.ts/,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  retries: 0,
  workers: 1,
  reporter: [["list"]],
  globalSetup: "./playwright-link-preview-rate-limit-setup.ts",
  use: {
    baseURL,
    trace: "on-first-retry",
    screenshot: "only-on-failure",
  },
  webServer: {
    command: nextServerCommand(PORT),
    url: `${baseURL}/login`,
    reuseExistingServer: false,
    timeout: 120_000,
    env: {
      NEXT_PUBLIC_SITE_URL: baseURL,
      NEXT_PUBLIC_APP_URL: baseURL,
      NEXT_PUBLIC_MARKETING_URL: "https://bloommd.io",
      BLOOMMD_REQUIRE_AUTH: "1",
      BLOOMMD_AUTH_SECRET: "ci-only-auth-secret-that-is-long-and-random",
      BLOOMMD_LOCAL_DEPLOYMENT: "1",
      BLOOMMD_BETA_ACCESS: "0",
      BLOOMMD_E2E_TEST_MODE: "1",
      // Unset on purpose: with the bypass the limit is off.
      BLOOMMD_E2E_AUTH_BYPASS: "",
      // No database: the counter is in memory and nothing persists.
      DATABASE_URL: "",
    },
  },
  projects: [{ name: "chromium-link-preview-rate-limit", use: { ...devices["Desktop Chrome"] } }],
});
