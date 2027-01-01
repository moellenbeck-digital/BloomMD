import { expect, test, type Page } from "@playwright/test";

/**
 * Ticket #1048 — Weitere Sprünge nach /app übernehmen `?lang=` (Folge zu #1036).
 *
 * Die Sprache bleibt nur in der URL (kein Cookie, kein Speicher; proxy.ts liest `?lang=` je Anfrage).
 * Ohne `?lang=` bleibt alles wie zuvor: Start auf Deutsch.
 * Die Rücksprung-Adresse der Abrechnung (`success_url`) ist nicht im Browser prüfbar (Billing ist im Testsystem aus);
 * sie hat einen Bun-Test in `src/app/api/billing/checkout/route.test.ts`.
 */

async function signIn(page: Page) {
  const form = page.locator('form[action="/api/auth/login"]');
  await expect(form).toBeVisible();
  await form.locator('input[name="email"]').fill(`e2e-t1048-${Date.now()}-${Math.random().toString(36).slice(2)}@bloommd.local`);
  await form.locator('input[name="password"]').fill("Testpass12345");
  await form.evaluate((element) => (element as HTMLFormElement).requestSubmit());
}

test.describe("Sprachwahl bei weiteren Sprüngen nach /app @t1048", () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
      window.localStorage.setItem("bloommd_onboarding_seen", "1");
      window.localStorage.setItem("bloommd-theme", "light");
    });
  });

  test("K1: Start-Weiterleitung und Login-Weiterleitung behalten lang=en bis in die englische App", async ({ page }) => {
    await page.goto("/?lang=en", { waitUntil: "domcontentloaded" });
    await expect(page).toHaveURL((url) => url.pathname === "/login");
    const login = new URL(page.url());
    expect(login.searchParams.get("lang")).toBe("en");
    expect(login.searchParams.get("next")).toBe("/app?lang=en");
    await expect(page.locator('form[action="/api/auth/login"] input[name="lang"]')).toHaveValue("en");

    await signIn(page);
    await expect(page).toHaveURL((url) => url.pathname === "/app" && url.searchParams.get("lang") === "en");
    await expect(page.locator("#mindmap-canvas")).toBeVisible();
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
  });

  test("K2: /app ohne Sitzung mit ?lang=en führt auf die Anmeldung mit lang=en und Rücksprung auf Englisch", async ({ page }) => {
    await page.goto("/app?lang=en", { waitUntil: "domcontentloaded" });
    await expect(page).toHaveURL((url) => url.pathname === "/login");
    expect(new URL(page.url()).searchParams.get("lang")).toBe("en");
    expect(new URL(page.url()).searchParams.get("next")).toBe("/app?lang=en");
  });

  test("K3: Standardwert von next bei Anmeldung und Registrierung ist auf Englisch /app?lang=en", async ({ page }) => {
    await page.goto("/login?lang=en", { waitUntil: "domcontentloaded" });
    await expect(page.locator('form[action="/api/auth/login"] input[name="next"]')).toHaveValue("/app?lang=en");
    await page.goto("/signup?lang=en", { waitUntil: "domcontentloaded" });
    await expect(page.locator('form[action="/api/auth/signup"] input[name="next"]')).toHaveValue("/app?lang=en");

    await page.goto("/login?lang=en", { waitUntil: "domcontentloaded" });
    await signIn(page);
    await expect(page).toHaveURL((url) => url.pathname === "/app" && url.searchParams.get("lang") === "en");
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
  });

  test("K4: ohne ?lang bleibt alles beim Alten (Start auf Deutsch, next=/app)", async ({ page }) => {
    await page.goto("/", { waitUntil: "domcontentloaded" });
    await expect(page).toHaveURL((url) => url.pathname === "/login");
    expect(new URL(page.url()).searchParams.get("lang")).toBeNull();
    expect(new URL(page.url()).searchParams.get("next")).toBe("/app");

    await page.goto("/login", { waitUntil: "domcontentloaded" });
    await expect(page.locator('form[action="/api/auth/login"] input[name="next"]')).toHaveValue("/app");
    await signIn(page);
    await expect(page).toHaveURL((url) => url.pathname === "/app" && !url.searchParams.has("lang"));
    await expect(page.locator("html")).toHaveAttribute("lang", "de");
  });

  test("K5: ungültige Sprachwerte werden nicht übernommen", async ({ page }) => {
    await page.goto("/?lang=fr", { waitUntil: "domcontentloaded" });
    await expect(page).toHaveURL((url) => url.pathname === "/login");
    expect(new URL(page.url()).searchParams.get("lang")).toBeNull();
    expect(new URL(page.url()).searchParams.get("next")).toBe("/app");
  });
});
