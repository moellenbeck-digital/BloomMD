import { defineConfig, devices } from "@playwright/test";
import { nextServerCommand } from "./playwright-server";

const PORT = Number(process.env.PLAYWRIGHT_PORT ?? 3211);
const baseURL = process.env.PLAYWRIGHT_BASE_URL ?? `http://localhost:${PORT}`;

export default defineConfig({
  testDir: "./e2e",
  // These suites need dedicated server env/ports. The default run keeps release contracts honest
  // and runs the specialized suites through their own configs.
  testIgnore: [/wiki(?:-timelapse-demo)?\.spec\.ts/, /wiki-proposals-t533\.spec\.ts/, /wiki-typlos-t1507\.spec\.ts/, /wiki-bereichsrechte-t950\.spec\.ts/, /wiki-abnahme-t698\.spec\.ts/, /learnings-w0-t(?:345|432)\.spec\.ts/, /offline-t346\.spec\.ts/, /offline-first-sync-t(?:529|551)\.spec\.ts/, /offline-crossed-moves-t860\.spec\.ts/, /sync-first-edits-t1060\.spec\.ts/, /sync-shared-history-t861\.spec\.ts/, /sync-reopen-t1213\.spec\.ts/, /rename-open-note-t1221\.spec\.ts/, /offline-file-conflict-t1251\.spec\.ts/, /open-field-reload-t1305\.spec\.ts/, /metadaten-unberuehrt-t1462\.spec\.ts/, /beta-gate\.spec\.ts/, /open-signup\.spec\.ts/, /trial-readonly-t378\.spec\.ts/, /collaboration\.spec\.ts/, /sync-persistence-t46\.spec\.ts/, /visual-regression\.spec\.ts/, /plausible-tracking-local\.spec\.ts/, /embedding-dienst-t692\.spec\.ts/, /palette-inhaltssuche-cloud-t835\.spec\.ts/, /link-preview-rate-limit-t208\.spec\.ts/, /remote-mcp-t1301\.spec\.ts/],
  timeout: 30_000,
  expect: {
    timeout: 10_000,
  },
  fullyParallel: false,
  retries: process.env.CI ? 2 : 0,
  workers: 1,
  globalSetup: "./playwright-global-setup.ts",
  reporter: [["list"], ["html", { open: "never" }]],
  use: {
    baseURL,
    trace: "on-first-retry",
    screenshot: "only-on-failure",
  },
  webServer: {
    command: nextServerCommand(PORT),
    url: baseURL,
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
    env: {
      NEXT_PUBLIC_SITE_URL: baseURL,
      NEXT_PUBLIC_APP_URL: baseURL,
      NEXT_PUBLIC_MARKETING_URL: "https://bloommd.io",
      BLOOMMD_REQUIRE_AUTH: "1",
      BLOOMMD_AUTH_SECRET: "ci-only-auth-secret-that-is-long-and-random",
      BLOOMMD_E2E_AUTH_BYPASS: "1",
      BLOOMMD_E2E_TEST_MODE: "1",
      BLOOMMD_LOCAL_DEPLOYMENT: "1",
    },
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
      // A project-level testIgnore replaces the top-level one, so separate-suite specs repeat here.
      testIgnore: [/mobile-(smoke|matrix)\.spec\.ts/, /wiki(?:-timelapse-demo)?\.spec\.ts/, /wiki-proposals-t533\.spec\.ts/, /wiki-typlos-t1507\.spec\.ts/, /wiki-bereichsrechte-t950\.spec\.ts/, /wiki-abnahme-t698\.spec\.ts/, /learnings-w0-t(?:345|432)\.spec\.ts/, /offline-t346\.spec\.ts/, /offline-first-sync-t(?:529|551)\.spec\.ts/, /offline-crossed-moves-t860\.spec\.ts/, /sync-first-edits-t1060\.spec\.ts/, /sync-shared-history-t861\.spec\.ts/, /sync-reopen-t1213\.spec\.ts/, /rename-open-note-t1221\.spec\.ts/, /offline-file-conflict-t1251\.spec\.ts/, /open-field-reload-t1305\.spec\.ts/, /metadaten-unberuehrt-t1462\.spec\.ts/, /beta-gate\.spec\.ts/, /open-signup\.spec\.ts/, /trial-readonly-t378\.spec\.ts/, /collaboration\.spec\.ts/, /sync-persistence-t46\.spec\.ts/, /visual-regression\.spec\.ts/, /plausible-tracking-local\.spec\.ts/, /embedding-dienst-t692\.spec\.ts/, /palette-inhaltssuche-cloud-t835\.spec\.ts/, /link-preview-rate-limit-t208\.spec\.ts/, /remote-mcp-t1301\.spec\.ts/],
    },
    {
      name: "chromium-mobile",
      use: { ...devices["Pixel 5"] },
      testMatch: /mobile-(smoke|matrix)\.spec\.ts/,
    },
    {
      name: "chromium-mobile-themes",
      use: { ...devices["Pixel 5"], colorScheme: "light" },
      testMatch: /theme-matrix\.spec\.ts/,
    },
  ],
});
