import { expect, test } from "@playwright/test";

// #498: Hero-H1 ist ab dem ersten Paint voll sichtbar (keine Einblend-Animation, kein opacity-0-Start).
for (const path of ["/", "/en"]) {
  test(`hero heading is visible from the first frame on ${path} @t498`, async ({ page }) => {
    await page.goto(path, { waitUntil: "domcontentloaded" });
    const h1 = page.locator("main h1").first();
    await expect(h1).toBeVisible();
    const state = await h1.evaluate((el) => {
      const section = el.closest("section") as HTMLElement;
      let node: HTMLElement | null = el as HTMLElement;
      let opacity = 1;
      while (node) {
        opacity *= Number(getComputedStyle(node).opacity);
        node = node.parentElement;
      }
      return { opacity, animationName: getComputedStyle(section).animationName };
    });
    expect(state.animationName).toBe("none");
    expect(state.opacity).toBe(1);
    await expect(page.locator("img.bloommd-logo-light, header img").first()).toBeVisible();
  });
}
