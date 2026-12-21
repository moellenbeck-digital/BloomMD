import { defineConfig, devices } from "@playwright/test";
import { nextServerCommand } from "./playwright-server";

/**
 * The Wiki suite runs on its own, with its own server.
 *
 * Two reasons it cannot share the main run:
 *
 * 1. The main server must keep `BLOOMMD_WIKI_PUBLIC` unset, because a release contract asserts the
 *    public Wiki stays off unless someone enables it deliberately. That is the behaviour being
 *    protected, not a test detail — turning it on globally to make these tests convenient would
 *    delete the guarantee.
 * 2. Next.js refuses to run a second `next dev` for the same project ("Another next dev server is
 *    already running"), so two servers in one config is not an option either.
 *
 * In CI the suite runs against a production build (`PLAYWRIGHT_SERVER_MODE=production`, `next start`),
 * not `next dev` (#866). `next dev` compiles every route on its first request: the first test's
 * `page.goto("/wiki")` sat inside that cold compile and hit the 30 s test timeout in every run, passing
 * only on a retry. `next start` compiles nothing on demand. `BLOOMMD_WIKI_PUBLIC` and `BLOOMMD_WIKI_DIR`
 * are read per request (`/api/wiki` is `force-dynamic`), so they stay runtime variables of this server;
 * `NEXT_PUBLIC_*` are baked in at build time and must match PORT, hence the build step of its own in
 * ci.yml (the build before it is the closed-beta one).
 *
 * Run with: `bun run --cwd apps/app test:e2e:wiki` (dev server, nothing to build first).
 * Production mode, as in CI: `bun run --cwd apps/app build` with the variables of the CI build step,
 * then `PLAYWRIGHT_SERVER_MODE=production bun run --cwd apps/app test:e2e:wiki`.
 */

const PORT = Number(process.env.PLAYWRIGHT_WIKI_PORT ?? 3311);
const baseURL = `http://localhost:${PORT}`;

export default defineConfig({
  testDir: "./e2e",
  // wiki-sources-t87 mocks `/api/wiki` itself; it is listed here because CI runs no other suite that contains it (#709).
  testMatch: [/wiki\.spec\.ts/, /wiki-sources-t87\.spec\.ts/],
  timeout: 30_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  retries: process.env.CI ? 2 : 0,
  workers: 1,
  globalSetup: "./playwright-wiki-setup.ts",
  reporter: [["list"]],
  use: {
    baseURL,
    trace: "on-first-retry",
    screenshot: "only-on-failure",
  },
  webServer: {
    command: nextServerCommand(PORT),
    url: `${baseURL}/api/wiki`,
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
    env: {
      NEXT_PUBLIC_SITE_URL: baseURL,
      BLOOMMD_REQUIRE_AUTH: "1",
      BLOOMMD_E2E_AUTH_BYPASS: "1",
      // A production build honours the bypass only with both markers (see e2e-mode.ts); the dev server needs neither.
      BLOOMMD_E2E_TEST_MODE: "1",
      BLOOMMD_LOCAL_DEPLOYMENT: "1",
      // The fixture bundle carries a broken link, a missing local file and a remote image on
      // purpose: those are the cases worth asserting.
      BLOOMMD_WIKI_PUBLIC: "1",
      // Released areas of the public Wiki (#950): the fixture bundle is meant to be public as a whole.
      BLOOMMD_WIKI_PUBLIC_AREAS: "*",
      BLOOMMD_WIKI_DIR: "./e2e/fixtures/wiki",
    },
  },
  projects: [{ name: "chromium-wiki", use: { ...devices["Desktop Chrome"] } }],
});
