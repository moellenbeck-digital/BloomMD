import { defineConfig, devices } from "@playwright/test";
import { prepareT950, T950_MODES, T950_WIKI_DIR, t950Mode } from "./e2e/wiki-bereichsrechte-t950-paths";
import { nextServerCommand } from "./playwright-server";

/**
 * Ticket #950 — E2E „Bereichsrechte im Wiki-Bundle“ (@t950) mit eigenem Server, nach dem Muster von
 * `playwright.wiki-proposals-t533.config.ts`.
 *
 * `BLOOMMD_WIKI_PUBLIC_AREAS` wird beim Start des Servers gelesen und gilt für den ganzen Lauf. Jeder Lauf prüft deshalb
 * einen Wert (`PLAYWRIGHT_T950_MODE`: ohne, alpha, alles, varianten; Tabelle in `e2e/wiki-bereichsrechte-t950-paths.ts`),
 * `bun run test:e2e:wiki-bereichsrechte-t950` startet sie nacheinander. Das Bundle liegt in einem Temp-Ordner mit eigenen
 * Bereichen (nicht in den Fixtures der übrigen Wiki-Specs, die mit `*` laufen). Eigener Port; zwei `next dev` im selben
 * Projekt gleichzeitig verweigert Next.js.
 */
const PORT = Number(process.env.PLAYWRIGHT_WIKI_BEREICHSRECHTE_PORT ?? 3314);
const baseURL = `http://localhost:${PORT}`;
const mode = t950Mode();
const areas = T950_MODES[mode];

prepareT950();

export default defineConfig({
  testDir: "./e2e",
  testMatch: /wiki-bereichsrechte-t950\.spec\.ts/,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  retries: 0,
  workers: 1,
  globalSetup: "./playwright-wiki-setup.ts",
  reporter: [["list"]],
  use: {
    baseURL,
    locale: "de-DE",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  webServer: {
    // `env -u`: Playwright reicht die eigene Umgebung durch; im Fall K1 muss die Variable wirklich fehlen, nicht leer sein.
    command: areas === undefined ? `env -u BLOOMMD_WIKI_PUBLIC_AREAS ${nextServerCommand(PORT)}` : nextServerCommand(PORT),
    url: `${baseURL}/api/wiki`,
    reuseExistingServer: false,
    timeout: 180_000,
    env: {
      NEXT_PUBLIC_SITE_URL: baseURL,
      BLOOMMD_REQUIRE_AUTH: "1",
      BLOOMMD_E2E_AUTH_BYPASS: "1",
      BLOOMMD_E2E_TEST_MODE: "1",
      BLOOMMD_LOCAL_DEPLOYMENT: "1",
      BLOOMMD_WIKI_PUBLIC: "1",
      // Ohne Wert (K1) bleibt die Variable ungesetzt, siehe `env -u` im Befehl.
      ...(areas === undefined ? {} : { BLOOMMD_WIKI_PUBLIC_AREAS: areas }),
      BLOOMMD_WIKI_DIR: T950_WIKI_DIR,
    },
  },
  projects: [{ name: "chromium-wiki-bereichsrechte-t950", use: { ...devices["Desktop Chrome"] } }],
});
