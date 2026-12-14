import { expect, test, type Page } from "@playwright/test";

/**
 * @t563 Marketing ohne sicheren Kontext (http, nicht localhost).
 *
 * Dort fehlen `crypto.randomUUID` und `navigator.clipboard`. Der Test entfernt beide per `addInitScript`
 * (vor jedem Seitenskript), ohne Polyfill, und prüft, dass Landing und Demo trotzdem laden und die
 * Konsole keinen Fehler zu `randomUUID`/`clipboard` zeigt.
 */

async function simulateInsecureContext(page: Page) {
  await page.addInitScript(() => {
    window.localStorage.setItem("bloommd_demo_guided_seen", "1");
    Object.defineProperty(window.crypto, "randomUUID", { configurable: true, value: undefined });
    Object.defineProperty(Crypto.prototype, "randomUUID", { configurable: true, value: undefined });
    Object.defineProperty(Navigator.prototype, "clipboard", { configurable: true, get: () => undefined });
  });
}

function collectConsoleErrors(page: Page) {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  return errors;
}

// Ohne Browser-Flag `--unsafely-treat-insecure-origin-as-secure`, auch wenn die Config es setzt (#894): über
// http auf einer IP ist die Seite dann wirklich kein sicherer Kontext.
test.use({ launchOptions: { args: [] } });

test.describe("Marketing ohne sicheren Kontext @t563", () => {
  for (const path of ["/", "/en"]) {
    test(`Landing ${path} lädt vollständig, ohne crypto.randomUUID`, async ({ page }) => {
      await simulateInsecureContext(page);
      const errors = collectConsoleErrors(page);

      await page.goto(path);
      await expect(page.locator("#vision")).toBeVisible();
      await expect(page.locator("#templates article")).toHaveCount(3);
      expect(await page.evaluate(() => typeof crypto.randomUUID)).not.toBe("function");

      expect(errors.filter((message) => /randomUUID|clipboard/i.test(message))).toEqual([]);
    });
  }

  test("Demo legt aus eingefügtem Markdown eine Mindmap an, ohne crypto.randomUUID", async ({ page }) => {
    await simulateInsecureContext(page);
    const errors = collectConsoleErrors(page);

    await page.goto("/demo?lang=en");
    expect(await page.evaluate(() => typeof crypto.randomUUID)).not.toBe("function");
    await expect(page.locator("#mindmap-canvas")).toBeVisible();
    await page.getByRole("textbox", { name: "Markdown to visualize" }).fill("# Insecure plan\n\n## First branch\n\n## Second branch");
    await page.getByRole("button", { name: "Visualize pasted Markdown" }).click();
    await expect(page.locator('[data-node-label="Insecure plan"]')).toBeVisible();

    expect(errors.filter((message) => /randomUUID|clipboard/i.test(message))).toEqual([]);
  });
});
