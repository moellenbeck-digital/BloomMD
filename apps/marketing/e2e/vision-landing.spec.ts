import { expect, test } from "@playwright/test";

for (const locale of [
  { path: "/", available: "Heute nutzbar", pilot: "Interner Pilot · #116", exploring: "In Prüfung", roadmap: "/roadmap", desktop: "/download" },
  { path: "/en", available: "Available today", pilot: "Internal pilot · #116", exploring: "Exploring", roadmap: "/en/roadmap", desktop: "/download?lang=en" },
] as const) {
  test(`${locale.path} separates shipped product from pilot and roadmap`, async ({ page }) => {
    await page.goto(locale.path);

    const vision = page.locator("#vision");
    await expect(vision.getByText(locale.available, { exact: true })).toBeVisible();
    await expect(vision.getByText(locale.pilot, { exact: true })).toBeVisible();
    await expect(vision.getByText(locale.exploring, { exact: true })).toBeVisible();
    await expect(vision.getByRole("link", { name: /Roadmap/i })).toHaveAttribute("href", locale.roadmap);

    await expect(page.getByRole("link", { name: /Desktop herunterladen|Download desktop/i }).first()).toHaveAttribute("href", locale.desktop);
    await expect(page.locator("#templates article")).toHaveCount(3);
  });
}

for (const javaScriptEnabled of [true, false]) {
  test.describe(`vision fields, ${javaScriptEnabled ? "with" : "without"} JavaScript`, () => {
    test.use({ javaScriptEnabled });

    for (const path of ["/", "/en"]) {
      test(`${path} keeps every field closed and reachable by keyboard and pointer`, async ({ page }) => {
        await page.goto(path);
        const fields = page.locator("#vision details");
        await expect(fields).toHaveCount(4);
        await expect(page.locator("#vision details[open]")).toHaveCount(0);

        for (const [index, field] of (await fields.all()).entries()) {
          const summary = field.locator("summary");
          const links = field.getByRole("link", { includeHidden: true });
          await expect(summary.locator("h3")).toBeVisible();
          await expect(links.first()).toBeHidden();
          // Keyboard for the first two fields, pointer for the others.
          if (index < 2) {
            await summary.focus();
            await page.keyboard.press("Enter");
          } else {
            await summary.click();
          }
          await expect(field).toHaveAttribute("open", "");
          for (const link of await links.all()) await expect(link).toBeVisible();
          if (index < 2) {
            await page.keyboard.press("Tab");
            await expect(links.first()).toBeFocused();
          }
        }
        // Opened leaves never cover each other or a field switch.
        const boxes = await page.locator("#vision summary, #vision details > div").evaluateAll((elements) => elements.map((element) => element.getBoundingClientRect().toJSON() as DOMRect));
        for (const [i, a] of boxes.entries()) {
          for (const b of boxes.slice(i + 1)) {
            expect(a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1).toBe(false);
          }
        }
      });
    }
  });
}

for (const width of [1180, 1280, 1440, 1920]) {
  for (const path of ["/", "/en"]) {
    test(`${path} at ${width}px opens every field without covering other content`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(path);
      const fields = page.locator("#vision details");
      for (let index = 0; index < 4; index += 1) {
        await fields.nth(index).locator("summary").click();
        await expect(fields.nth(index)).toHaveAttribute("open", "");
        /* The opened leaf against every other text of the section. */
        const covered = await page.locator("#vision").evaluate((vision) => {
          const leaf = vision.querySelector("details[open] > div")!;
          const box = leaf.getBoundingClientRect();
          return [...vision.querySelectorAll("h2, h3, p, a, summary span")]
            .filter((element) => !leaf.contains(element) && element.checkVisibility())
            .filter((element) => {
              const range = document.createRange();
              range.selectNodeContents(element);
              return [...range.getClientRects()].some((r) => r.left < box.right - 1 && box.left < r.right - 1 && r.top < box.bottom - 1 && box.top < r.bottom - 1);
            })
            .map((element) => element.textContent);
        });
        expect(covered).toEqual([]);
        await fields.nth(index).locator("summary").click();
      }
    });
  }
}
