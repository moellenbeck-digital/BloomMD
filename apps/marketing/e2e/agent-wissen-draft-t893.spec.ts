/**
 * Ticket #893 — the help page "agent-wissen" (DE and EN) was corrected (27 tools instead of 19) but is still `draft: true`
 * (it goes live with the release of the feature). Surface criterion: the drafts are not reachable on the site and do not
 * show up in the docs navigation. The content (tool count and names against KNOWLEDGE_TOOLS) is covered by the unit test
 * packages/wiki-cli/src/agent-docs-tools.test.ts, because a draft page cannot be opened in the browser.
 *
 * Ticket #876 — the same surface proof for the change of #876 (PR #870): the draft pages stay unpublished, so they answer
 * 404, are not linked in the docs navigation and do not appear in `/sitemap.xml` either. The @t876 tag lets a run filter
 * on #876 (`--grep @t876`); the @t893 cases stay green alongside.
 */
import { expect, test } from "@playwright/test";

const locales = [
  { locale: "de", path: "/docs/agent-wissen", navigation: "/docs" },
  { locale: "en", path: "/docs/agent-wissen?lang=en", navigation: "/docs?lang=en" },
] as const;

for (const { locale, path, navigation } of locales) {
  test(`@t893 @t876 draft help page agent-wissen is not reachable (${locale})`, async ({ page }) => {
    const response = await page.goto(path);
    expect(response?.status(), `${path} must answer 404 while the page is a draft`).toBe(404);
    await expect(page.getByTestId("docs-article")).toHaveCount(0);
  });

  test(`@t893 @t876 draft help page agent-wissen is not linked in the docs navigation (${locale})`, async ({ page }) => {
    const response = await page.goto(navigation);
    expect(response?.ok(), navigation).toBe(true);
    await expect(page.locator('a[href^="/docs/agent-wissen"]')).toHaveCount(0);
  });
}

test("@t876 draft help page agent-wissen is not listed in the sitemap (DE and EN)", async ({ request }) => {
  const response = await request.get("/sitemap.xml");
  expect(response.status(), "/sitemap.xml must answer 200").toBe(200);
  const sitemap = await response.text();
  // Sanity check: the sitemap is a real one with docs entries, so the absence below is meaningful.
  expect(sitemap, "sitemap must list docs pages").toContain("/docs");
  expect(sitemap, "draft page agent-wissen (DE/EN) must not be in the sitemap").not.toContain("/docs/agent-wissen");
});
