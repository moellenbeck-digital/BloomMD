/**
 * Ticket #532 (Testsystem) — /wiki: „Prüfung überholt“, wenn der Text nach der Prüfung geändert wurde. Alle Fälle tragen @t532.
 *
 * Gleiches Muster wie `wiki-badge-t435.spec.ts`: `GET /api/wiki` wird per `page.route` durch eine feste Antwort im Format von
 * `src/app/api/wiki/route.ts` ersetzt; der Spec prüft die Darstellung des ausgerollten Builds und läuft mit jeder Config.
 *
 * Die Mock-Seite `delta.md` entspricht dem Repro des Tickets: ein `verified`-Eintrag (`reviewer-a`, 2026-01-01T10:00:00Z), Text danach
 * geändert → Vertrauensstufe `outdated`. `gamma.md` ist unverändert geprüft (`verified`).
 *
 * Nicht geprüft:
 *  - Die Berechnung der Stufe (Hash, Zeit-Ersatzweg, propose/apply): Unit-Tests in `packages/core/src/wiki.test.ts` und
 *    `packages/wiki-cli/src/index.test.ts`. Die API-Antwort trägt `trustTier` hier nur, weil der Mock sie liefert.
 *  - Statischer Export und Marketing-Seite (Unit-Test `wiki-export-browser.test.ts`).
 */
import { expect, test, type Page } from "@playwright/test";

const DELTA_PAGE = "wiki/delta.md";
const GAMMA_PAGE = "wiki/gamma.md";
const DELTA_TITLE = "T532 Delta Grenzwert";
const GAMMA_TITLE = "T532 Gamma Grenzwert";

function wikiPage(path: string, title: string, trustTier: "verified" | "outdated", body: string) {
  return {
    path,
    title,
    type: "concept",
    updated: "2026-12-03",
    content: `# ${title}\n\n${body}\n`,
    sources: [],
    lifecycle: "stable",
    trustTier,
    generated: null,
    verified: [{ by: "reviewer-a", at: "2026-01-01T10:00:00Z" }],
    staleAfter: null,
    expired: false,
    resources: [],
    previews: [],
    citations: [],
    citationSummary: { total: 0, drifted: 0, unknown: 0, withoutHash: 0, changed: 0, missing: 0 },
    tags: ["t532"],
    issues: [],
  };
}

// Form wie `GET /api/wiki` (route.ts).
const WIKI_RESPONSE = {
  enabled: true,
  sourceVerification: "verified",
  sourceMode: "live",
  status: {
    okfVersion: "0.2",
    pageCount: 2,
    sourceCount: 0,
    staleSourceCount: 0,
    missingSourceFileCount: 0,
    unmonitoredSourceCount: 0,
    pendingPageCount: 0,
    expiredPageCount: 0,
    statusCounts: { stable: 2, draft: 0, deprecated: 0 },
    trustCounts: { verified: 1, outdated: 1, generated: 0, unattributed: 0 },
    issueCount: 1,
  },
  index: "# Wiki\n",
  log: "## 2026-12-03\n- Proposal angewendet\n",
  graph: {
    nodes: [
      { id: DELTA_PAGE, path: DELTA_PAGE, title: DELTA_TITLE, kind: "concept", status: "stable", trustTier: "outdated", citationCount: 0, missingProvenance: false },
      { id: GAMMA_PAGE, path: GAMMA_PAGE, title: GAMMA_TITLE, kind: "concept", status: "stable", trustTier: "verified", citationCount: 0, missingProvenance: false },
    ],
    edges: [],
  },
  graphHealth: { brokenLinks: 0, pagesWithoutProvenance: 0, concepts: 2 },
  pages: [
    wikiPage(DELTA_PAGE, DELTA_TITLE, "outdated", "The limit is 9999."),
    wikiPage(GAMMA_PAGE, GAMMA_TITLE, "verified", "The limit is 10."),
  ],
};

async function openWiki(page: Page, locale: "de" | "en" = "de") {
  await page.addInitScript((value) => {
    window.localStorage.setItem("bloommd_onboarding_seen", "1");
    window.localStorage.setItem("bloommd-theme", "light");
    window.localStorage.setItem("bloommd-locale", value);
  }, locale);
  await page.route("**/api/wiki", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(WIKI_RESPONSE) }));
  await page.goto("/wiki", { waitUntil: "domcontentloaded" });
  await expect(page.getByTestId("wiki-search")).toBeVisible({ timeout: 90_000 });
}

async function openPage(page: Page, title: string) {
  await page.getByRole("navigation").getByRole("button", { name: title }).click();
  await expect(page.getByRole("heading", { name: title })).toBeVisible();
}

test.describe("Wiki: Prüfung überholt (Mock-API)", () => {
  test("@t532 delta.md: Badge „Prüfung überholt“ im Artikel und in der Knowledge Map, kein „verified“", async ({ page }) => {
    test.setTimeout(120_000);
    // Vorbedingung: Die Mock-Seite trägt die Stufe (sonst prüft der Test nichts).
    expect(WIKI_RESPONSE.pages[0]).toMatchObject({ trustTier: "outdated" });

    await openWiki(page);
    await openPage(page, DELTA_TITLE);
    const article = page.locator("article");
    await expect(article.getByText("Prüfung überholt", { exact: true })).toBeVisible();
    await expect(article.getByText("verified", { exact: true })).toHaveCount(0);

    await page.getByTestId("wiki-view-map").click();
    const node = page.getByTestId("wiki-knowledge-map").locator("li").filter({ has: page.getByRole("button", { name: DELTA_TITLE }) });
    await expect(node).toHaveCount(1);
    await expect(node.getByText("Prüfung überholt", { exact: true })).toBeVisible();
    await expect(node.getByText("verified", { exact: true })).toHaveCount(0);
  });

  test("@t532 Kopfzeile zählt „1 Prüfung überholt“ neben „1 geprüft“", async ({ page }) => {
    test.setTimeout(120_000);
    await openWiki(page);
    await expect(page.getByText("1 Prüfung überholt", { exact: true })).toBeVisible();
    await expect(page.getByText("1 geprüft", { exact: true })).toBeVisible();
  });

  test("@t532 englisch: „Verification outdated“", async ({ page }) => {
    test.setTimeout(120_000);
    await openWiki(page, "en");
    await openPage(page, DELTA_TITLE);
    await expect(page.locator("article").getByText("Verification outdated", { exact: true })).toBeVisible();
  });

  test("@t532 Regression: unverändert geprüfte Seite zeigt weiter „verified“", async ({ page }) => {
    test.setTimeout(120_000);
    await openWiki(page);
    await openPage(page, GAMMA_TITLE);
    const article = page.locator("article");
    await expect(article.getByText("verified", { exact: true })).toBeVisible();
    await expect(article.getByText("Prüfung überholt", { exact: true })).toHaveCount(0);
  });
});
