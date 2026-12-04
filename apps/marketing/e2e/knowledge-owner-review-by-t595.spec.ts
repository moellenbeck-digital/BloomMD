import { expect, test } from "@playwright/test";

// @t595 — W9-1 Pflichtfelder `owner` und `review_by` für Wissens-Maps.
// Prüft die sichtbare Doku-Seite „Command-line tools“ (DE und EN) gegen die Kriterien des Tickets:
//   K-a: Der Abschnitt nennt `owner`, `review_by` und die Option `--team-bereich`.
//   K-b: Die Seite nennt `agent stale --ohne-owner`.
//   K-c: Die Seite weist darauf hin, dass `review_by` nur mit Beleg verlängert wird.
// Die Prüfung von Lint, CLI und MCP selbst (Exit-Codes, Frontmatter, Protokoll) steht nicht hier, sondern in den
// Unit-Tests des Tickets (`knowledge-ownership.test.ts` in core und wiki-cli) und im lokalen CLI/MCP-Nachweis.

const pages = [
  {
    lang: "de",
    path: "/docs/command-line-tools",
    title: "Optionale Kommandozeilen-Tools",
    evidence: /verläng[^.]*Beleg|Beleg[^.]*verläng/i,
  },
  {
    lang: "en",
    path: "/docs/command-line-tools?lang=en",
    title: "Optional command-line tools",
    evidence: /extend[^.]*(evidence|source)|(evidence|source)[^.]*extend/i,
  },
] as const;

for (const doc of pages) {
  test.describe(`@t595 Command-line tools (${doc.lang})`, () => {
    test(`@t595 ${doc.lang}: Seite nennt owner, review_by und --team-bereich`, async ({ page }) => {
      await page.goto(doc.path);
      await expect(page.locator("html")).toHaveAttribute("lang", doc.lang);
      const article = page.getByTestId("docs-article");
      await expect(article.locator("h1")).toHaveText(doc.title);
      await expect(article.locator("code", { hasText: /^owner$/ }).first()).toBeVisible();
      await expect(article.locator("code", { hasText: /^review_by$/ }).first()).toBeVisible();
      await expect(article.locator("code", { hasText: /^--team-bereich/ }).first()).toBeVisible();
    });

    test(`@t595 ${doc.lang}: Seite nennt agent stale --ohne-owner`, async ({ page }) => {
      await page.goto(doc.path);
      const article = page.getByTestId("docs-article");
      await expect(article).toContainText("--ohne-owner");
    });

    test(`@t595 ${doc.lang}: Seite weist darauf hin, dass review_by nur mit Beleg verlängert wird`, async ({ page }) => {
      await page.goto(doc.path);
      const article = page.getByTestId("docs-article");
      await expect(article).toContainText(doc.evidence);
    });
  });
}
