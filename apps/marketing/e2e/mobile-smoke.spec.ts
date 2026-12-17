import { expect, test } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

test("mobile demo stays usable and local Markdown can be visualized", async ({ page }) => {
  await page.addInitScript(() => window.localStorage.setItem("bloommd_demo_guided_seen", "1"));
  await page.goto("/demo?lang=en");
  await expect(page.locator("#mindmap-canvas")).toBeVisible();
  await page.getByRole("button", { name: "Try your own Markdown" }).click();
  const input = page.locator("textarea");
  await input.fill("# Mobile plan\n\n## First branch\n\nLocal content.\n\n## Second branch");
  await page.getByRole("button", { name: "Visualize pasted Markdown" }).click();
  await expect(page.locator('[data-node-label="Mobile plan"]')).toBeVisible();

  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
});

test("mobile landing page and template library have no horizontal overflow", async ({ page }) => {
  for (const path of ["/", "/en", "/templates"]) {
    await page.goto(path);
    await expect(page.locator("h1")).toBeVisible();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow, `${path} should fit the mobile viewport`).toBeLessThanOrEqual(1);
  }
});

test("mobile editorial, download and OpenClaw docs keep their next action reachable", async ({ page }) => {
  const flows = [
    { path: "/blog", action: "Demo testen", actionType: "link" },
    { path: "/news", action: "Desktop laden", actionType: "link" },
    { path: "/download", action: "DMG herunterladen", actionType: "link" },
    { path: "/docs/openclaw-agent", action: "Dokumentation", actionType: "summary" },
  ] as const;

  for (const flow of flows) {
    await page.goto(flow.path);
    await expect(page.locator("h1")).toBeVisible();
    const action = flow.actionType === "link"
      ? page.getByRole("link", { name: flow.action, exact: true })
      : page.locator("summary");
    await expect(action.first()).toBeVisible();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow, `${flow.path} should fit the mobile viewport`).toBeLessThanOrEqual(1);
  }
});

// Long German compounds in a legal headline must wrap instead of widening the page on small phones.
for (const path of ["/datenschutz", "/impressum", "/agb", "/widerruf", "/cookies", "/lizenz"]) {
  test(`legal page ${path} has no horizontal overflow on narrow phones @t496`, async ({ page }) => {
    for (const lang of ["de", "en"]) {
      await page.goto(lang === "de" ? path : `${path}?lang=en`);
      await expect(page.locator("h1")).toBeVisible();
      for (const width of [320, 360, 390]) {
        await page.setViewportSize({ width, height: 700 });
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        expect(overflow, `${path} (${lang}) should fit ${width}px`).toBeLessThanOrEqual(1);
      }
    }
  });
}

// Keep each route's navigation and scan inside its own unchanged test budget.
// Readiness follows visible content, not analytics/media network activity.
for (const path of ["/", "/en", "/demo", "/templates"]) {
  test(`mobile marketing ${path} has no serious accessibility violations`, async ({ page }) => {
    const response = await page.goto(path, { waitUntil: "domcontentloaded" });
    expect(response?.ok()).toBe(true);
    await expect(page.locator("h1")).toBeVisible();
    if (path === "/demo") {
      await expect(page.locator("#mindmap-canvas")).toBeVisible();
      await expect(page.getByRole("heading", { name: "Geführte Demo", exact: true })).toBeVisible();
    }
    // The landing page fades in for 450 ms. Scan its final contrast, not partial opacity.
    await page.evaluate(() => document.fonts.ready);
    await expect.poll(() => page.evaluate(() => document.getAnimations().filter((animation) =>
      animation.playState === "running" && animation.effect?.getComputedTiming().iterations !== Infinity
    ).length)).toBe(0);
    const result = await new AxeBuilder({ page }).analyze();
    const summary = result.violations
      .filter((violation) => ["serious", "critical"].includes(violation.impact ?? ""))
      .map((violation) => ({ id: violation.id, targets: violation.nodes.map((node) => node.target.join(" ")) }));
    expect(summary, path).toEqual([]);
  });
}

// #498: The hero heading is visible from the first frame (no fade-in animation, no opacity-0 start), so it counts as LCP early.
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
    await expect(page.locator("img.bloommd-logo-light").first()).toBeVisible();
  });
}

// #498 (criterion 3): header logo and hero keep their look after loading, in light and dark mode, without a layout shift.
for (const scheme of ["light", "dark"] as const) {
  test.describe(`hero and header logo, ${scheme} mode @t498`, () => {
    test.use({ colorScheme: scheme });
    for (const path of ["/", "/en"]) {
      test(`${path} shows logo and hero without layout shift (${scheme}) @t498`, async ({ page }) => {
        await page.addInitScript(() => {
          const w = window as unknown as { __cls: number };
          w.__cls = 0;
          new PerformanceObserver((list) => {
            for (const entry of list.getEntries() as unknown as Array<{ value: number; hadRecentInput: boolean }>) {
              if (!entry.hadRecentInput) w.__cls += entry.value;
            }
          }).observe({ type: "layout-shift", buffered: true });
        });
        await page.goto(path, { waitUntil: "load" });
        const h1 = page.locator("main h1").first();
        await expect(h1).toBeVisible();
        await expect(page.locator(`img.bloommd-logo-${scheme}`).first()).toBeVisible();
        await expect(page.locator(`img.bloommd-logo-${scheme === "light" ? "dark" : "light"}`).first()).toBeHidden();
        await page.waitForTimeout(1500);
        const { cls, opacity, animationName } = await h1.evaluate((el) => {
          let node: HTMLElement | null = el as HTMLElement;
          let o = 1;
          while (node) {
            o *= Number(getComputedStyle(node).opacity);
            node = node.parentElement;
          }
          return {
            cls: (window as unknown as { __cls: number }).__cls,
            opacity: o,
            animationName: getComputedStyle(el.closest("section") as HTMLElement).animationName,
          };
        });
        expect(opacity).toBe(1);
        expect(animationName).toBe("none");
        expect(cls, `${path} layout shift (${scheme})`).toBeLessThan(0.01);
      });
    }
  });
}
