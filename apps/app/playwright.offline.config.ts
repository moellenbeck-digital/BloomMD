import { defineConfig, devices } from "@playwright/test";
import { firstFailureTrace, nextDevCommand } from "./playwright-server";

const WEB_PORT = Number(process.env.PLAYWRIGHT_OFFLINE_PORT ?? 3612);
const SYNC_PORT = Number(process.env.PLAYWRIGHT_OFFLINE_SYNC_PORT ?? 4612);
// Control port of the restartable sync server (#493): `POST /restart` stops and starts the process.
const SYNC_RESTART_CONTROL_PORT = Number(process.env.PLAYWRIGHT_OFFLINE_SYNC_CONTROL_PORT ?? 4622);
const baseURL = process.env.PLAYWRIGHT_OFFLINE_BASE_URL ?? `http://localhost:${WEB_PORT}`;
const syncURL = process.env.PLAYWRIGHT_OFFLINE_SYNC_URL ?? `ws://localhost:${SYNC_PORT}`;
// Credential of the internal restore call between app and sync server (#505); a test value, not a secret.
const INTERNAL_KEY = "offline-e2e-internal-key";
const workspaceDir = "../../.qa/playwright-offline-workspace";

export default defineConfig({
  testDir: "./e2e",
  // Cases of offline-collaboration.spec.ts that only the cloud config runs (#492).
  grepInvert: /@cloud-only/,
  testMatch: /(?:offline-(?:collaboration|first-sync-t(?:529|551)|crossed-moves-t860)|offline-file-conflict-t1251|open-field-reload-t1305|metadaten-unberuehrt-t1462|sync-first-edits-t1060|sync-shared-history-t861|sync-reopen-t1213|offline-textloeschung-voll-speichern-t1567|konflikt-erneut-oeffnen-t1560|offline-zwei-tabs-t1580)\.spec\.ts/,
  // Reset (see docs/offline-konflikt.md): test room, snapshots and starting files are recreated.
  globalSetup: "./playwright-offline-setup.ts",
  timeout: 180_000,
  expect: { timeout: 12_000 },
  fullyParallel: false,
  retries: process.env.CI ? 2 : 0,
  workers: 1,
  reporter: [["list"], ["html", { open: "never", outputFolder: "playwright-report-offline" }]],
  use: {
    baseURL,
    trace: firstFailureTrace,
    screenshot: "only-on-failure",
    ...devices["Desktop Chrome"],
    viewport: { width: 1280, height: 800 },
  },
  webServer: [
    {
      // The real sync server as a child process that a test can restart (e2e/sync-restart-server.ts).
      command: "bun run e2e/sync-restart-server.ts",
      url: `http://localhost:${SYNC_PORT}/health`,
      reuseExistingServer: false,
      timeout: 120_000,
      env: {
        BLOOMMD_DIR: workspaceDir,
        SYNC_PORT: String(SYNC_PORT),
        SYNC_RESTART_CONTROL_PORT: String(SYNC_RESTART_CONTROL_PORT),
        SYNC_PERSIST_DEBOUNCE: "250",
        SYNC_DESTROY_DELAY: "1000",
        SYNC_INTERNAL_KEY: INTERNAL_KEY,
      },
    },
    {
      command: nextDevCommand(WEB_PORT),
      url: `${baseURL}/app`,
      reuseExistingServer: false,
      timeout: 120_000,
      env: {
        NEXT_PUBLIC_SITE_URL: baseURL,
        NEXT_PUBLIC_SYNC_URL: syncURL,
        BLOOMMD_REQUIRE_AUTH: "1",
        BLOOMMD_E2E_AUTH_BYPASS: "1",
        BLOOMMD_DIR: workspaceDir,
        SYNC_INTERNAL_KEY: INTERNAL_KEY,
      },
    },
  ],
  projects: [{ name: "chromium-offline", use: { ...devices["Desktop Chrome"] } }],
});
