/**
 * Ticket #893 — the help page "agent-wissen" (DE and EN) was corrected (27 tools instead of 19) but is still `draft: true`
 * (it goes live with the release of the feature). Surface criterion: the drafts are not reachable on the site and do not
 * show up in the docs navigation. The content (tool count and names against KNOWLEDGE_TOOLS) is covered by the unit test
 * packages/wiki-cli/src/agent-docs-tools.test.ts, because a draft page cannot be opened in the browser.
 */
import { expect, test } from "@playwright/test";

const locales = [
  { locale: "de", path: "/docs/agent-wissen", navigation: "/docs" },
  { locale: "en", path: "/docs/agent-wissen?lang=en", navigation: "/docs?lang=en" },
] as const;

for (const { locale, path, navigation } of locales) {
  test(`@t893 draft help page agent-wissen is not reachable (${locale})`, async ({ page }) => {
    const response = await page.goto(path);
    expect(response?.status(), `${path} must answer 404 while the page is a draft`).toBe(404);
    await expect(page.getByTestId("docs-article")).toHaveCount(0);
  });

  test(`@t893 draft help page agent-wissen is not linked in the docs navigation (${locale})`, async ({ page }) => {
    const response = await page.goto(navigation);
    expect(response?.ok(), navigation).toBe(true);
    await expect(page.locator('a[href^="/docs/agent-wissen"]')).toHaveCount(0);
  });
}
