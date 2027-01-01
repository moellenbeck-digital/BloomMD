import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

/**
 * @t563 App im unsicheren Kontext (http, nicht localhost).
 *
 * Dort fehlen `crypto.randomUUID` und `navigator.clipboard`. Der Test entfernt beide per `addInitScript`
 * (vor jedem Seitenskript) und prüft, dass die App trotzdem funktioniert und keine Konsolenfehler wirft.
 */

const PASSWORD = "Testpass12345";
const API_ORIGIN = process.env.PLAYWRIGHT_BASE_URL ?? `http://localhost:${process.env.PLAYWRIGHT_PORT ?? "3211"}`;
const SAME_ORIGIN_HEADERS = { Origin: API_ORIGIN };
const NEW_NODE_SELECTOR = '[data-node-label="New node"], [data-node-label="Neuer Node"]';

function uniqueEmail(label: string) {
  return `e2e-${label}-${Date.now()}-${Math.random().toString(36).slice(2)}@bloommd.local`;
}

async function createAccount(request: APIRequestContext, email: string) {
  const response = await request.post("/api/auth/signup", {
    headers: SAME_ORIGIN_HEADERS,
    form: { name: "E2E Test", email, password: PASSWORD, acceptTerms: "1", next: "/app" },
    maxRedirects: 0,
  });
  expect(response.status()).toBe(303);
}

async function createMindmapFixture(request: APIRequestContext, filename: string, title: string) {
  const now = new Date().toISOString();
  const markdown = [
    "---",
    `title: ${title}`,
    `id: ${filename.replace(/[^a-z0-9]/gi, "-")}`,
    `created: "${now}"`,
    `updated: "${now}"`,
    "tags:",
    "  - e2e",
    "layout:",
    "  direction: LR",
    "---",
    "",
    `# ${title}`,
  ].join("\n");
  const response = await request.post("/api/mindmaps", { headers: SAME_ORIGIN_HEADERS, data: { filename, markdown } });
  expect(response.ok()).toBe(true);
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

/** Simuliert den unsicheren Kontext: weder `crypto.randomUUID` noch `navigator.clipboard`, auch kein `execCommand`. */
async function simulateInsecureContext(page: Page, options: { execCommand: boolean }) {
  await page.addInitScript((keepExecCommand) => {
    window.localStorage.setItem("bloommd_onboarding_seen", "1");
    Object.defineProperty(window.crypto, "randomUUID", { configurable: true, value: undefined });
    Object.defineProperty(Crypto.prototype, "randomUUID", { configurable: true, value: undefined });
    Object.defineProperty(Navigator.prototype, "clipboard", { configurable: true, get: () => undefined });
    if (!keepExecCommand) document.execCommand = () => false;
  }, options.execCommand);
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

test.describe("App ohne sicheren Kontext @t563", () => {
  test("legt in einer Mindmap einen Knoten an, ohne crypto.randomUUID", async ({ page, request }) => {
    const email = uniqueEmail("t563-node");
    // Eigene Karte mit eindeutigem Namen und bekannter Wurzel statt der gemeinsamen Beispielkarte (#1554): fehlt
    // `typescript-basics.md` im Datenverzeichnis des Testsystems, öffnet die App eine andere Karte.
    const stamp = `${Date.now()}${Math.random().toString(36).slice(2, 8)}`;
    const filename = `t563-${stamp}.md`;
    const rootTitle = `T563 Wurzel ${stamp}`;
    await createAccount(request, email);
    try {
      await createMindmapFixture(request, filename, rootTitle);
      await simulateInsecureContext(page, { execCommand: true });
      const errors = collectConsoleErrors(page);
      await login(page, email);
      expect(await page.evaluate(() => typeof window.crypto.randomUUID)).toBe("undefined");

      await page.getByTitle(/Open file browser|Datei-Browser/).click();
      await expect(page.getByTestId("file-drawer")).toBeVisible();
      await page.locator(`[data-testid="file-drawer-open-file"][data-filename="${filename}"]`).click();

      const rootNode = page.locator(`[data-node-label="${rootTitle}"]`).first();
      await expect(rootNode).toBeVisible();
      await rootNode.click();
      await page.getByTestId("node-action-add-child").click();
      await expect(page.locator(NEW_NODE_SELECTOR).first()).toBeVisible();

      expect(errors.filter((message) => /randomUUID|clipboard/i.test(message))).toEqual([]);
    } finally {
      // Auch bei einem Fehlschlag aufräumen; ein Fehler beim Löschen verdeckt das Testergebnis nicht.
      await request.delete(`/api/mindmaps/${encodeURIComponent(filename)}`, { headers: SAME_ORIGIN_HEADERS }).catch(() => undefined);
    }
  });

  test("Kopieren beim Zugriffstoken stürzt ohne navigator.clipboard nicht ab", async ({ page, request }) => {
    const email = uniqueEmail("t563-token");
    await createAccount(request, email);
    await simulateInsecureContext(page, { execCommand: false });
    const errors = collectConsoleErrors(page);
    await login(page, email);

    await page.route("**/api/account/access-tokens", async (route) => {
      if (route.request().method() !== "POST") return route.fallback();
      await route.fulfill({
        contentType: "application/json",
        body: JSON.stringify({
          id: "11111111-1111-4111-8111-111111111111",
          name: "t563",
          token: "bloommd_t563_testtoken",
          createdAt: new Date().toISOString(),
          expiresAt: null,
          scope: "write",
          workspaceIds: null,
        }),
      });
    });

    await page.goto("/account", { waitUntil: "domcontentloaded" });
    await page.getByRole("button", { name: /Token erzeugen|Create token/ }).click();
    await expect(page.getByLabel(/Neues persönliches Token|New personal access token/)).toBeVisible();
    await page.getByRole("button", { name: /Token kopieren|Copy token/ }).click();

    // Weder Zwischenablage noch execCommand: sichtbare Meldung statt Absturz.
    await expect(page.getByRole("alert").filter({ hasText: /Kopieren war nicht möglich|Copying was not possible/ })).toBeVisible();
    expect(errors.filter((message) => /clipboard/i.test(message))).toEqual([]);
  });

  test("Kopieren beim Zugriffstoken nutzt den Fallback über execCommand", async ({ page, request }) => {
    const email = uniqueEmail("t563-token-fallback");
    await createAccount(request, email);
    await simulateInsecureContext(page, { execCommand: true });
    await page.addInitScript(() => {
      (window as unknown as { __copied: string[] }).__copied = [];
      document.execCommand = (command: string) => {
        if (command !== "copy") return false;
        const field = document.activeElement as HTMLTextAreaElement | null;
        (window as unknown as { __copied: string[] }).__copied.push(field?.value ?? "");
        return true;
      };
    });
    await login(page, email);

    await page.route("**/api/account/access-tokens", async (route) => {
      if (route.request().method() !== "POST") return route.fallback();
      await route.fulfill({
        contentType: "application/json",
        body: JSON.stringify({
          id: "22222222-2222-4222-8222-222222222222",
          name: "t563",
          token: "bloommd_t563_fallbacktoken",
          createdAt: new Date().toISOString(),
          expiresAt: null,
          scope: "write",
          workspaceIds: null,
        }),
      });
    });

    await page.goto("/account", { waitUntil: "domcontentloaded" });
    await page.getByRole("button", { name: /Token erzeugen|Create token/ }).click();
    await page.getByRole("button", { name: /Token kopieren|Copy token/ }).click();
    await expect.poll(() => page.evaluate(() => (window as unknown as { __copied: string[] }).__copied)).toEqual(["bloommd_t563_fallbacktoken"]);
    await expect(page.getByRole("alert").filter({ hasText: /Kopieren war nicht möglich|Copying was not possible/ })).toHaveCount(0);
  });
});
