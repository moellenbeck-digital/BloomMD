import { defineConfig, devices } from "@playwright/test";
import { t698Metadata } from "./e2e/wiki-abnahme-t698-metadata";
import { FREIGEGEBENER_BEREICH, prepareT698, T698_BESTAND, T698_QUELLEN, T698_VORSCHLAEGE } from "./e2e/wiki-abnahme-t698-paths";
import { nextServerCommand } from "./playwright-server";

/**
 * Ticket #698 — Server-Zeilen der Wiki-Abnahme (K3b, K4f, K6b, K9b, K10d) mit eigenem Server und eigenem Referenzbestand.
 *
 * Eigener Server, weil der Hauptlauf `BLOOMMD_WIKI_PUBLIC` aus lassen muss (siehe `playwright.wiki.config.ts`). Eigener Port
 * 3315; zwei `next dev` im selben Projekt verweigert Next.js, der Lauf geht also nach den anderen Wiki-Läufen.
 *
 * `prepareT698()` baut beim Laden der Config (vor dem Server) den einen Bestand (Referenzbundle, Markierungsseite mit Verweisen,
 * Lastseiten: im freigegebenen Bereich genau 1.000 Seiten, dazu 7 gesperrte), die Quellen und den Vorschlagsordner in einem eigenen
 * Unterordner von `BLOOMMD_T698_DIR` bzw. des Temp-Ordners. Nur der Bereich `konzepte` ist freigegeben (K9b). Dieselbe Env-Konfiguration
 * braucht das Testsystem (Doku §6).
 *
 * Die Spec läuft auch gegen ein Testsystem (`playwright.testsystem.config.ts`, `PLAYWRIGHT_BASE_URL`); dort misst sie, was der
 * Bestand dort hergibt, und sagt für den Rest „nicht messbar“ mit Grund (nie „bestanden“). Siehe `docs/LLM-WIKI-ABNAHME.md` §6.
 *
 * Lauf: `bun run --cwd apps/app test:e2e:wiki-abnahme-t698`. Bericht für `wiki:abnahme --e2e-bericht`:
 * `PLAYWRIGHT_JSON_OUTPUT_NAME=<datei.json> bun run --cwd apps/app test:e2e:wiki-abnahme-t698 --reporter=list,json`.
 */
const PORT = Number(process.env.PLAYWRIGHT_WIKI_ABNAHME_PORT ?? 3315);
const baseURL = `http://localhost:${PORT}`;

// Nur der Hauptprozess baut die Bestände; Worker laden die Config noch einmal und dürfen den laufenden Server nicht stören.
if (!process.env.TEST_WORKER_INDEX) prepareT698();
// Sagt der Spec, dass sie den eigenen Server und die Ordner kennt (Testsystem: Variable fehlt) und welche Bereiche freigegeben sind.
process.env.PLAYWRIGHT_T698_LOKAL = "1";
process.env.PLAYWRIGHT_T698_FREIGEGEBENE_BEREICHE = FREIGEGEBENER_BEREICH;

export default defineConfig({
  testDir: "./e2e",
  // K3b schließt die vorhandenen Fälle @t531–@t537 ein, soweit sie ohne eigenen Server laufen (@t533 K1–K3 hat seine Config).
  testMatch: [
    /wiki-abnahme-t698\.spec\.ts/,
    /wiki-reviewers-t531\.spec\.ts/,
    /wiki-verification-t532\.spec\.ts/,
    /wiki-proposals-t533-cli\.spec\.ts/,
    /wiki-sources-refresh-t534\.spec\.ts/,
    /wiki-ohne-quelle-t535\.spec\.ts/,
    /wiki-lint-code-t537\.spec\.ts/,
  ],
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
    command: nextServerCommand(PORT),
    url: `${baseURL}/api/wiki`,
    reuseExistingServer: false,
    timeout: 180_000,
    env: {
      NEXT_PUBLIC_SITE_URL: baseURL,
      NEXT_PUBLIC_APP_URL: baseURL,
      // Ein Produktions-Build verlangt ein Geheimnis für das Sitzungs-Cookie (nur für diesen Lauf, kein echtes).
      BLOOMMD_AUTH_SECRET: "ci-only-auth-secret-that-is-long-and-random",
      BLOOMMD_REQUIRE_AUTH: "1",
      BLOOMMD_E2E_AUTH_BYPASS: "1",
      BLOOMMD_E2E_TEST_MODE: "1",
      BLOOMMD_LOCAL_DEPLOYMENT: "1",
      BLOOMMD_WIKI_PUBLIC: "1",
      BLOOMMD_WIKI_PUBLIC_AREAS: FREIGEGEBENER_BEREICH,
      BLOOMMD_WIKI_DIR: T698_BESTAND,
      BLOOMMD_WIKI_SOURCES_DIR: T698_QUELLEN,
      BLOOMMD_WIKI_PROPOSALS_DIR: T698_VORSCHLAEGE,
    },
  },
  projects: [{ name: "chromium-wiki-abnahme-t698", use: { ...devices["Desktop Chrome"] } }],
});
