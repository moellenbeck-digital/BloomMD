/**
 * Ticket #433 (Testsystem) — /wiki: „Zitate (n)“ und „ohne Quelle“ in Seitenliste, Artikel und Knowledge Map. Alle Fälle tragen @t433.
 *
 * `learnings-w0-t433.spec.ts` prüft dasselbe gegen einen lokalen Vault mit eigenem Server (`BLOOMMD_WIKI_DIR`). Das Testsystem hat
 * kein Wiki-Bundle (`/api/wiki` liefert 0 Seiten), der Spec scheitert dort schon beim Öffnen der Seite; deshalb schließt ihn
 * `playwright.testsystem.config.ts` per `testIgnore` aus. Dieser Spec ersetzt `GET /api/wiki` per `page.route` durch eine feste
 * Antwort im Format von `src/app/api/wiki/route.ts` (Muster: `wiki-badge-t435.spec.ts`, `wiki-comments-t432.spec.ts`) und prüft die
 * Darstellung des ausgerollten Builds. Er läuft mit jeder Config.
 *
 * Die Mock-Seite `mit-quelle.md` trägt eine Quelle (wie eine Seite mit Frontmatter-Feld `source`): ein Zitat, kein
 * `missingProvenance`. `ohne-quelle.md` hat keine Zitate.
 *
 * Nicht geprüft:
 *  - Die Zählung der Quelle aus dem Frontmatter-Feld `source` als Zitat: Sie passiert auf dem Server (`wiki.ts`). Die API-Antwort
 *    trägt das Zitat hier nur, weil der Mock es liefert. Das deckt lokal `learnings-w0-t433.spec.ts` (echter Vault, eigene Config;
 *    am Testsystem per `testIgnore` ausgeschlossen) und der Unit-Test `wiki.test.ts` ab.
 *  - Seite mit `sources:`-Liste (nur im lokalen Spec).
 */
import { expect, test, type Page } from "@playwright/test";

const MIT_PAGE = "learnings/mit-quelle.md";
const OHNE_PAGE = "learnings/ohne-quelle.md";
const MIT_TITLE = "T433 Bun-Version je Repo festhalten";
const OHNE_TITLE = "T433 Learning ohne Quelle";
const MIT_SOURCE = "bloommd-cluster, Commit 1da7950, 2026-10-26";

const NO_SUMMARY = { total: 0, drifted: 0, unknown: 0, withoutHash: 0, changed: 0, missing: 0 };

function wikiPage(path: string, title: string, citations: object[]) {
  return {
    path,
    title,
    type: "learning",
    updated: "2026-11-29",
    content: `# ${title}\n\n## Regel\n\n- Beleg: PR 306 im Repo BloomMD.\n`,
    sources: [],
    lifecycle: "stable",
    trustTier: "verified",
    generated: null,
    verified: [{ by: "E2E t433", at: "2026-11-29T09:00:00.000Z" }],
    staleAfter: null,
    expired: false,
    resources: [],
    previews: [],
    citations,
    citationSummary: { ...NO_SUMMARY, total: citations.length, withoutHash: citations.length },
    tags: ["t433"],
    issues: [],
  };
}

const MIT_CITATION = {
  id: "source",
  resource: MIT_SOURCE,
  title: null,
  author: null,
  retrievedAt: null,
  contentHash: null,
  drifted: false,
  unknown: false,
};

// Form wie `GET /api/wiki` (route.ts); dieselben Felder wie der Mock in wiki-badge-t435.spec.ts.
const WIKI_RESPONSE = {
  enabled: true,
  sourceVerification: "verified",
  sourceMode: "live",
  status: {
    okfVersion: "0.2",
    pageCount: 2,
    sourceCount: 1,
    staleSourceCount: 0,
    missingSourceFileCount: 0,
    unmonitoredSourceCount: 0,
    pendingPageCount: 0,
    expiredPageCount: 0,
    statusCounts: { stable: 2 },
    trustCounts: { verified: 2 },
    issueCount: 0,
  },
  index: "# Wiki\n",
  log: "## 2026-11-29\n- Learning angelegt\n",
  graph: {
    nodes: [
      { id: MIT_PAGE, path: MIT_PAGE, title: MIT_TITLE, kind: "concept", status: "stable", trustTier: "verified", citationCount: 1, missingProvenance: false },
      { id: OHNE_PAGE, path: OHNE_PAGE, title: OHNE_TITLE, kind: "concept", status: "stable", trustTier: "verified", citationCount: 0, missingProvenance: true },
    ],
    edges: [],
  },
  graphHealth: { brokenLinks: 0, pagesWithoutProvenance: 1, concepts: 2 },
  pages: [wikiPage(MIT_PAGE, MIT_TITLE, [MIT_CITATION]), wikiPage(OHNE_PAGE, OHNE_TITLE, [])],
};

async function openWiki(page: Page) {
  await page.addInitScript(() => {
    window.localStorage.setItem("bloommd_onboarding_seen", "1");
    window.localStorage.setItem("bloommd-theme", "light");
    window.localStorage.setItem("bloommd-locale", "de");
  });
  await page.route("**/api/wiki", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(WIKI_RESPONSE) }));
  await page.goto("/wiki", { waitUntil: "domcontentloaded" });
  await expect(page.getByTestId("wiki-search")).toBeVisible({ timeout: 90_000 });
}

/** Seitenliste: der Eintrag zum Titel (Button mit Titel und Typzeile). */
const listEntry = (page: Page, title: string) => page.getByRole("navigation").getByRole("button", { name: title });

async function openPage(page: Page, title: string) {
  await listEntry(page, title).first().click();
  await expect(page.getByRole("heading", { name: title })).toBeVisible();
}

test.describe("Wiki: Zitate und „ohne Quelle“ (Mock-API)", () => {
  test("@t433 Seite mit Quelle: Zitate (1), Quelle gelistet, nicht „ohne Quelle“ in Liste und Karte", async ({ page }) => {
    test.setTimeout(120_000);
    // Vorbedingung: Der Mock trägt genau ein Zitat (sonst prüft der Test nichts).
    expect(WIKI_RESPONSE.pages[0].citationSummary.total).toBe(1);

    await openWiki(page);
    await expect(listEntry(page, MIT_TITLE)).not.toContainText("ohne Quelle");
    await openPage(page, MIT_TITLE);
    const citations = page.getByTestId("wiki-citations");
    await expect(citations).toContainText("Zitate (1)");
    await expect(citations).toContainText(MIT_SOURCE);
    await expect(citations).not.toContainText("Diese Seite nennt keine Quelle");

    await page.getByTestId("wiki-view-map").click();
    const node = page.getByTestId("wiki-knowledge-map").locator("li").filter({ has: page.getByRole("button", { name: MIT_TITLE }) });
    await expect(node).toHaveCount(1);
    await expect(node).not.toContainText("ohne Quelle");
  });

  test("@t433 Seite ohne Quelle: Zitate (0), Hinweis und „ohne Quelle“ in Liste und Karte", async ({ page }) => {
    test.setTimeout(120_000);
    expect(WIKI_RESPONSE.pages[1].citationSummary.total).toBe(0);

    await openWiki(page);
    await expect(listEntry(page, OHNE_TITLE)).toContainText("ohne Quelle");
    await openPage(page, OHNE_TITLE);
    const citations = page.getByTestId("wiki-citations");
    await expect(citations).toContainText("Zitate (0)");
    await expect(citations).toContainText("Diese Seite nennt keine Quelle");

    await page.getByTestId("wiki-view-map").click();
    const node = page.getByTestId("wiki-knowledge-map").locator("li").filter({ has: page.getByRole("button", { name: OHNE_TITLE }) });
    await expect(node).toHaveCount(1);
    await expect(node).toContainText("ohne Quelle");
  });
});
