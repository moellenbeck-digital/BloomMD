import { randomBytes } from "node:crypto";
import { defineConfig, devices } from "@playwright/test";
import { MAIL_OUTBOX_PATH } from "./e2e/fixtures/mail-outbox";
import { firstFailureTrace, nextDevCommand } from "./playwright-server";

/**
 * @t261 in cloud mode (#492): the offline conflict spec against a real database instead of a workspace folder.
 * Own sync server and app on their own ports, both on the same Postgres; the spec is the same as in
 * `playwright.offline.config.ts`. It checks that the two starting versions of a conflict (server and device)
 * end up in the cloud version history, exactly once, and can be restored.
 *
 * Real auth, no auth bypass: the bypass session is not a cloud account and would store the documents in a folder.
 * The helpers confirm the signup through the mail outbox file and log in.
 *
 * Needs a migrated throwaway Postgres: `PLAYWRIGHT_OFFLINE_CLOUD_DATABASE_URL` (no fallback to other database variables), after
 * `bun run db:migrate`, e.g. the local stack from `deploy/local/docker-compose.yml`.
 *
 * Optional: `PLAYWRIGHT_OFFLINE_CLOUD_SYNC_SECRET` (shared by app and sync server; else random per run).
 *
 * `sync-unsaved-t1248.spec.ts` (#1248) runs here too: input while no sync session can be set up.
 * `rename-open-note-t1221.spec.ts` (#1221) runs only here: rename and delete of an open cloud map.
 * `unsent-notes-t1307.spec.ts` (#1307): the notice about unsent changes of other notes.
 * `offline-textloeschung-voll-speichern-t1567.spec.ts` (#1567): a pure text deletion after the whole note was saved anew;
 * K2 is strict here (room text in the node, the device's text as one conflict copy).
 *
 * Run: `bun run --cwd apps/app test:e2e:offline-cloud`
 */
const WEB_PORT = Number(process.env.PLAYWRIGHT_OFFLINE_CLOUD_PORT ?? 3614);
const SYNC_PORT = Number(process.env.PLAYWRIGHT_OFFLINE_CLOUD_SYNC_PORT ?? 4614);
// The @t261 helpers read the health endpoint of the sync server through this variable.
process.env.PLAYWRIGHT_OFFLINE_SYNC_PORT = String(SYNC_PORT);
const baseURL = `http://localhost:${WEB_PORT}`;
const databaseUrl = process.env.PLAYWRIGHT_OFFLINE_CLOUD_DATABASE_URL;
// Shared by app and sync server of this run. Without a given value, each run makes its own.
const SYNC_SECRET =
  process.env.PLAYWRIGHT_OFFLINE_CLOUD_SYNC_SECRET ?? randomBytes(32).toString("hex");
// The helpers read the pre-merge snapshots from the offline test workspace; the sync server writes them there.
const workspaceDir = "../../.qa/playwright-offline-workspace";

if (!databaseUrl) {
  throw new Error("The offline cloud E2E needs its own PLAYWRIGHT_OFFLINE_CLOUD_DATABASE_URL pointing at a migrated throwaway Postgres. It does not fall back to DATABASE_URL.");
}

export default defineConfig({
  testDir: "./e2e",
  testMatch: /(offline-collaboration|sync-unsaved-t1248|sync-reopen-t1213|rename-open-note-t1221|unsent-notes-t1307|offline-textloeschung-voll-speichern-t1567|offline-zwei-tabs-t1580)\.spec\.ts/,
  // Reset (see docs/offline-konflikt.md): deletes the test workspace with its snapshots; the spec creates its documents itself.
  // Then it warms the routes of the cloud run: a cold `next dev` would compile them during the first test.
  globalSetup: "./playwright-offline-cloud-setup.ts",
  timeout: 180_000,
  expect: { timeout: 12_000 },
  fullyParallel: false,
  retries: process.env.CI ? 2 : 0,
  workers: 1,
  reporter: [["list"], ["html", { open: "never", outputFolder: "playwright-report-offline-cloud" }]],
  use: {
    baseURL,
    trace: firstFailureTrace,
    screenshot: "only-on-failure",
    ...devices["Desktop Chrome"],
    viewport: { width: 1280, height: 800 },
  },
  webServer: [
    {
      command: "bun run --cwd ../../packages/sync start",
      url: `http://localhost:${SYNC_PORT}/health`,
      reuseExistingServer: false,
      timeout: 120_000,
      env: {
        DATABASE_URL: databaseUrl,
        SYNC_PORT: String(SYNC_PORT),
        BLOOMMD_SYNC_SECRET: SYNC_SECRET,
        SYNC_ALLOWED_ORIGINS: baseURL,
        SYNC_SNAPSHOT_DIR: `${workspaceDir}/.snapshots`,
        SYNC_PERSIST_DEBOUNCE: "250",
        SYNC_DESTROY_DELAY: "1000",
      },
    },
    {
      command: nextDevCommand(WEB_PORT),
      url: `${baseURL}/app`,
      reuseExistingServer: false,
      timeout: 120_000,
      env: {
        NEXT_PUBLIC_SITE_URL: baseURL,
        NEXT_PUBLIC_APP_URL: baseURL,
        BLOOMMD_REQUIRE_AUTH: "1",
        BLOOMMD_LOCAL_DEPLOYMENT: "1",
        BLOOMMD_BETA_ACCESS: "0",
        BLOOMMD_E2E_TEST_MODE: "1",
        // The test marker only enables the mail outbox (confirmation mail of the signup); the bypass stays off on purpose.
        BLOOMMD_E2E_MAIL_OUTBOX: MAIL_OUTBOX_PATH,
        BLOOMMD_E2E_AUTH_BYPASS: "",
        BLOOMMD_MAIL_HOURLY_LIMIT: "50",
        DATABASE_URL: databaseUrl,
        NEXT_PUBLIC_SYNC_URL: `ws://localhost:${SYNC_PORT}`,
        BLOOMMD_SYNC_INTERNAL_URL: `ws://127.0.0.1:${SYNC_PORT}`,
        BLOOMMD_SYNC_SECRET: SYNC_SECRET,
      },
    },
  ],
  // The name starts with `chromium-offline-`: the helpers treat it as a local run (health endpoint, snapshots).
  projects: [{ name: "chromium-offline-cloud", use: { ...devices["Desktop Chrome"] } }],
});
