/**
 * Ticket #525 — Export-Menü per Tastatur: Cmd/Ctrl+E öffnet es, Escape schließt es wieder (Testmarke @t525).
 *
 * Aus Sicht des Benutzers prüfbar:
 * - Bei geöffneter Karte erscheint nach Cmd/Ctrl+E das Export-Menü.
 * - Der Fokus liegt danach auf dem ersten Eintrag des Menüs.
 * - Nach Escape ist das Menü nicht mehr sichtbar.
 *
 * Die Fälle warten nur auf sichtbare Wirkung (`toBeVisible`, `toBeHidden`, `toBeFocused`): kein festes Warten,
 * kein Retry, kein längeres Zeitlimit (CONTRIBUTING.md). Die Komponentenebene deckt `Toolbar.test.tsx` ab.
 * Die Testkarte `e2e-t525-*` wird am Ende wieder gelöscht.
 */
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

const PASSWORD = "Testpass12345";
const API_ORIGIN = (process.env.PLAYWRIGHT_BASE_URL?.trim() || `http://localhost:${process.env.PLAYWRIGHT_PORT ?? "3211"}`).replace(/\/$/, "");
const SAME_ORIGIN_HEADERS = { Origin: API_ORIGIN };

const runId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

async function createAccount(request: APIRequestContext, email: string) {
  const response = await request.post("/api/auth/signup", {
    headers: SAME_ORIGIN_HEADERS,
    form: { name: "E2E Test", email, password: PASSWORD, acceptTerms: "1", next: "/app" },
    maxRedirects: 0,
  });
  expect(response.status()).toBe(303);
  expect(response.headers().location).toContain("/app");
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

async function createMindmap(request: APIRequestContext, filename: string, title: string) {
  const now = new Date().toISOString();
  const markdown = [
    "---",
    `title: ${title}`,
    `id: ${filename.replace(/[^a-z0-9]/gi, "-")}`,
    `created: "${now}"`,
    `updated: "${now}"`,
    "---",
    "",
    `# ${title} <!-- bloommd:id=t525-root -->`,
    "",
  ].join("\n");
  const response = await request.post("/api/mindmaps", { headers: SAME_ORIGIN_HEADERS, data: { filename, markdown } });
  expect(response.ok()).toBe(true);
}

test.describe("Export-Menü per Tastatur (#525)", () => {
  test("@t525 Cmd/Ctrl+E öffnet das Export-Menü, Escape schließt es", async ({ page, request }) => {
    const filename = `e2e-t525-${runId}.md`;
    const title = `T525 Export ${runId}`;
    const email = `e2e-t525-${runId}@bloommd.local`;
    await createAccount(request, email);
    await createMindmap(request, filename, title);
    try {
      await page.addInitScript(() => window.localStorage.setItem("bloommd_onboarding_seen", "1"));
      await login(page, email);

      await page.getByTitle(/Open file browser|Datei-Browser/).click();
      await page.locator(`[data-testid="file-drawer-open-file"][data-filename="${filename}"]`).press("Enter");
      await expect(page.locator(`[data-testid="mindmap-tab"][data-filename="${filename}"]`)).toBeVisible();
      await expect(page.locator(`[data-node-label="${title}"]`).first()).toBeVisible();

      const exportMenu = page.getByTestId("export-menu");
      await expect(exportMenu).toBeHidden();

      await page.keyboard.press("ControlOrMeta+e");
      await expect(exportMenu).toBeVisible();
      await expect(exportMenu.getByRole("menuitem").first()).toBeFocused();

      await page.keyboard.press("Escape");
      await expect(exportMenu).toBeHidden();
    } finally {
      await request.delete(`/api/mindmaps/${encodeURIComponent(filename)}`, { headers: SAME_ORIGIN_HEADERS });
    }
  });
});
