import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

/**
 * Ticket #1026 — Die Sprachwahl überlebt das Neuladen von /app.
 *
 * Die Sprache der App kommt serverseitig aus `?lang=` (proxy.ts, Header x-bloommd-locale). Der Umschalter
 * speichert nur in localStorage. Ohne weitere Maßnahme startet /app nach einem Reload wieder auf Deutsch.
 */

const PASSWORD = "Testpass12345";
const API_ORIGIN = process.env.PLAYWRIGHT_BASE_URL ?? `http://localhost:${process.env.PLAYWRIGHT_PORT ?? "3211"}`;

function uniqueEmail() {
  return `e2e-t1026-${Date.now()}-${Math.random().toString(36).slice(2)}@bloommd.local`;
}

async function createAccount(request: APIRequestContext, email: string) {
  const response = await request.post("/api/auth/signup", {
    headers: { Origin: API_ORIGIN },
    form: { name: "E2E Sprache", email, password: PASSWORD, acceptTerms: "1", next: "/app" },
    maxRedirects: 0,
  });
  expect(response.status()).toBe(303);
}

async function login(page: Page, email: string) {
  await page.goto("/login?next=/app", { waitUntil: "domcontentloaded" });
  const loginForm = page.locator('form[action="/api/auth/login"]');
  await expect(loginForm).toBeVisible();
  await page.getByLabel("E-Mail", { exact: true }).fill(email);
  await page.getByLabel("Passwort").fill(PASSWORD);
  await loginForm.evaluate((form) => (form as HTMLFormElement).requestSubmit());
  await expect(page).toHaveURL((url) => url.pathname === "/app");
  await expect(page.locator("#mindmap-canvas")).toBeVisible();
}

/** Öffnet das Hilfe-Menü, falls es noch zu ist (der Knopf schaltet sonst wieder zu). */
async function openHelpMenu(page: Page) {
  if (!(await page.getByTestId("toolbar-locale").isVisible())) await page.getByTestId("toolbar-help-menu").click();
  await expect(page.getByTestId("toolbar-locale")).toBeVisible();
}

async function switchToEnglish(page: Page) {
  await openHelpMenu(page);
  await page.getByTestId("toolbar-locale").click();
  await expect.poll(() => page.evaluate(() => window.localStorage.getItem("bloommd-locale"))).toBe("en");
}

/** Das Hilfe-Menü zeigt „Language“ (EN) bzw. „Sprache“ (DE); das ist die sichtbare Sprache der Oberfläche. */
async function expectUiLanguage(page: Page, locale: "de" | "en") {
  await expect(page.locator("#mindmap-canvas")).toBeVisible();
  await openHelpMenu(page);
  await expect(page.getByTestId("toolbar-locale")).toContainText(locale === "en" ? "Language" : "Sprache");
}

test.describe("Sprachwahl nach Reload @t1026", () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
      window.localStorage.setItem("bloommd_onboarding_seen", "1");
      window.localStorage.setItem("bloommd-theme", "light");
    });
  });

  test("K1: EN per Umschalter, Reload von /app ohne ?lang bleibt Englisch", async ({ page, request }) => {
    const email = uniqueEmail();
    await createAccount(request, email);
    await login(page, email);
    await expectUiLanguage(page, "de");

    await switchToEnglish(page);
    await expectUiLanguage(page, "en");
    await expect(page).toHaveURL((url) => url.pathname === "/app" && url.searchParams.get("lang") === "en");
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(page.locator("#mindmap-canvas")).toBeVisible();
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
    await expectUiLanguage(page, "en");

    // Zurück auf Deutsch: auch das überlebt den Reload.
    await page.getByTestId("toolbar-locale").click();
    await expect(page).toHaveURL((url) => url.searchParams.get("lang") === "de");
    await page.reload({ waitUntil: "domcontentloaded" });
    await expectUiLanguage(page, "de");
  });

  test("K3: ohne Umschalten bleibt die URL von /app unverändert", async ({ page, request }) => {
    const email = uniqueEmail();
    await createAccount(request, email);
    await login(page, email);
    await expectUiLanguage(page, "de");
    await expect(page).toHaveURL((url) => url.pathname === "/app" && !url.searchParams.has("lang"));
  });

  test("K2: ?lang=de gewinnt gegen die gespeicherte Sprache, ?lang=en gegen Deutsch", async ({ page, request }) => {
    const email = uniqueEmail();
    await createAccount(request, email);
    await login(page, email);
    await switchToEnglish(page);

    await page.goto("/app?lang=de", { waitUntil: "domcontentloaded" });
    await expectUiLanguage(page, "de");

    await page.goto("/app?lang=en", { waitUntil: "domcontentloaded" });
    await expectUiLanguage(page, "en");
  });
});
