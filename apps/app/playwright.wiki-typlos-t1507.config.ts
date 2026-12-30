import { defineConfig, devices } from "@playwright/test";
import { prepareT1507, T1507_WIKI_DIR } from "./e2e/wiki-typlos-t1507-paths";
import { nextDevCommand } from "./playwright-server";

/**
 * Ticket #1507 — E2E „.md-Datei ohne type ist in v0.3-Bündeln keine Seite“ (@t1507) mit eigenem Server, nach dem Muster von
 * `playwright.wiki-proposals-t533.config.ts`.
 *
 * `BLOOMMD_WIKI_DIR` zeigt auf ein Temp-Bündel (`e2e/wiki-typlos-t1507-paths.ts`), das die Spec je Fall als 0.2- oder 0.3-Bündel
 * neu schreibt. Eigener Port; zwei `next dev` im selben Projekt gleichzeitig verweigert Next.js, die Läufe also nacheinander starten.
 *
 * Lauf: `bun run --cwd apps/app test:e2e:wiki-typlos-t1507`
 */
const PORT = Number(process.env.PLAYWRIGHT_WIKI_TYPLOS_PORT ?? 3316);
const baseURL = `http://localhost:${PORT}`;

// The folder must exist before the server starts.
prepareT1507("0.3");

export default defineConfig({
  testDir: "./e2e",
  testMatch: /wiki-typlos-t1507\.spec\.ts/,
  timeout: 90_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  retries: 0,
  workers: 1,
  reporter: [["list"]],
  use: {
    baseURL,
    locale: "de-DE",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  webServer: {
    command: nextDevCommand(PORT),
    url: `${baseURL}/wiki`,
    reuseExistingServer: false,
    timeout: 120_000,
    env: {
      NEXT_PUBLIC_SITE_URL: baseURL,
      BLOOMMD_REQUIRE_AUTH: "1",
      BLOOMMD_E2E_AUTH_BYPASS: "1",
      BLOOMMD_WIKI_PUBLIC: "1",
      // Released areas of the public Wiki (#950): the test bundle is meant to be public as a whole.
      BLOOMMD_WIKI_PUBLIC_AREAS: "*",
      BLOOMMD_WIKI_DIR: T1507_WIKI_DIR,
    },
  },
  projects: [{ name: "chromium-wiki-typlos-t1507", use: { ...devices["Desktop Chrome"] } }],
});
