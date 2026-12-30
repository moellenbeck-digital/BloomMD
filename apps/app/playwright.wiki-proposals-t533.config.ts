import { defineConfig, devices } from "@playwright/test";
import { t698Metadata } from "./e2e/wiki-abnahme-t698-metadata";
import { prepareT533, T533_PROPOSALS_DIR, T533_WIKI_DIR } from "./e2e/wiki-proposals-t533-paths";
import { nextDevCommand } from "./playwright-server";

/**
 * Ticket #533 — E2E „Quellenpflicht für Wiki-Vorschläge“ (@t533) mit eigenem Server, nach dem Muster von
 * `playwright.learnings-w0.config.ts`.
 *
 * Die Review-Ansicht unter Wiki → Vorschläge gibt es nur, wenn `BLOOMMD_WIKI_PROPOSALS_DIR` und `BLOOMMD_WIKI_DIR`
 * gesetzt sind; beides zeigt hier auf Temp-Ordner (`e2e/wiki-proposals-t533-paths.ts`), die die Spec selbst befüllt.
 * Eigener Port; zwei `next dev` im selben Projekt gleichzeitig verweigert Next.js, die Läufe also nacheinander starten.
 *
 * Lauf: `bun run --cwd apps/app test:e2e:wiki-proposals-t533`
 */
const PORT = Number(process.env.PLAYWRIGHT_WIKI_PROPOSALS_PORT ?? 3313);
const baseURL = `http://localhost:${PORT}`;

prepareT533();

export default defineConfig({
  testDir: "./e2e",
  testMatch: /wiki-proposals-t533\.spec\.ts/,
  // Der Bericht dieses Laufs geht mit in `wiki:abnahme --e2e-bericht` (K3b); die Angaben gleichen die der anderen Berichte.
  metadata: t698Metadata("lokal", baseURL),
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
      // Released areas of the public Wiki (#950): the fixture bundle is meant to be public as a whole.
      BLOOMMD_WIKI_PUBLIC_AREAS: "*",
      BLOOMMD_WIKI_DIR: T533_WIKI_DIR,
      BLOOMMD_WIKI_PROPOSALS_DIR: T533_PROPOSALS_DIR,
    },
  },
  projects: [{ name: "chromium-wiki-proposals-t533", use: { ...devices["Desktop Chrome"] } }],
});
