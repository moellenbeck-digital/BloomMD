/**
 * Ticket #895 — PUT /api/mindmaps/:datei mit fremdem Workspace liefert 404 statt 500. Alle Fälle tragen @t895.
 *
 * K4 Regression im Browser: Eine Karte im eigenen Workspace lässt sich in der Oberfläche speichern wie bisher
 *    (der PUT der Oberfläche antwortet 200, der Server liefert den neuen Stand aus, der Ungesichert-Marker verschwindet).
 *    Der Sync-Raum bleibt draußen (`withoutSyncRoom`), damit die Oberfläche den Weg über den PUT nimmt, den das Ticket geändert hat.
 *
 * Nicht in dieser Spec (nicht als bestanden gewertet): K1–K3 und der 409-Teil von K4. Die Oberfläche sendet nie einen
 * fremden Workspace, und das Testsystem läuft im Dateimodus: `X-BloomMD-Workspace-ID` wird dort nicht ausgewertet, ein
 * Workspace existiert nicht, und `expectedVersion` gibt es nur bei Karten in der Datenbank. Diese Fälle belegt der
 * DB-Integrationstest K8 in `tests/integration/agent-permissions-abuse-t210-db.integration.test.ts` (Postgres, CI).
 *
 * Lauf: `--grep @t895`, Testsystem-Config.
 */
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

const PASSWORD = "Testpass12345";
const API_ORIGIN = process.env.PLAYWRIGHT_BASE_URL ?? `http://localhost:${process.env.PLAYWRIGHT_PORT ?? "3211"}`;
const SAME_ORIGIN_HEADERS = { Origin: API_ORIGIN };

function uniqueEmail(label: string) {
  return `e2e-t895-${label}-${Date.now()}-${Math.random().toString(36).slice(2)}@bloommd.local`;
}

async function createAccount(request: APIRequestContext, email: string) {
  const response = await request.post("/api/auth/signup", {
    headers: SAME_ORIGIN_HEADERS,
    form: { name: "E2E T895", email, password: PASSWORD, acceptTerms: "1", next: "/app" },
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
    "",
    "## Evidence",
    "",
    "Ein Absatz.",
  ].join("\n");
  const response = await request.post("/api/mindmaps", { headers: SAME_ORIGIN_HEADERS, data: { filename, markdown } });
  expect(response.ok()).toBe(true);
}

/** Hält den Sync-Raum aus der Oberfläche heraus, damit sie per PUT speichert (siehe auth-shortcuts.spec.ts). */
async function withoutSyncRoom(page: Page) {
  await page.route("**/api/config", (route) => route.fulfill({ json: { syncUrl: "", ticketEndpoint: "" } }));
}

async function storedTitles(request: APIRequestContext, filename: string) {
  const response = await request.get(`/api/mindmaps/${encodeURIComponent(filename)}`, { headers: SAME_ORIGIN_HEADERS });
  if (!response.ok()) return [];
  const document = (await response.json()) as { nodes?: Record<string, { title?: string }> };
  return Object.values(document.nodes ?? {}).map((node) => node.title);
}

test("K4 eine Karte im eigenen Workspace lässt sich in der Oberfläche speichern, der PUT antwortet 200 @t895", async ({ page, request }) => {
  const email = uniqueEmail("save");
  const filename = `e2e-t895-save-${Date.now()}.md`;
  const title = `E2E T895 Speichern ${Date.now()}`;
  const editedTitle = `Evidence gespeichert ${Date.now()}`;
  await createAccount(request, email);
  await createMindmapFixture(request, filename, title);
  try {
    await page.addInitScript(() => window.localStorage.setItem("bloommd_onboarding_seen", "1"));
    await withoutSyncRoom(page);
    await login(page, email);

    await page.keyboard.press("Control+K");
    await page.getByTestId("command-palette-input").fill(title);
    await page.getByTestId("command-palette-item-mindmap").first().click();
    await expect(page.locator(`[data-node-label="${title}"]`).first()).toBeVisible();

    const node = page.locator('[data-node-label="Evidence"]').first();
    await node.click();
    await page.keyboard.press("R");
    await expect(node.locator("input")).toBeVisible();
    await node.locator("input").fill(editedTitle);
    await node.locator("input").press("Enter");
    await expect(page.locator(`[data-node-label="${editedTitle}"]`).first()).toBeVisible();

    const put = page.waitForResponse((response) => response.url().includes(`/api/mindmaps/${encodeURIComponent(filename)}`) && response.request().method() === "PUT");
    await page.keyboard.press("Control+K");
    await page.locator('[data-command-id="action-save"]').click();
    expect((await put).status()).toBe(200);

    await expect(page.getByTestId("mindmap-tab-unsaved")).toHaveCount(0);
    await expect.poll(async () => (await storedTitles(request, filename)).includes(editedTitle), { message: "gespeicherter Stand beim Server", timeout: 20_000 }).toBe(true);
  } finally {
    await request.delete(`/api/mindmaps/${encodeURIComponent(filename)}`, { headers: SAME_ORIGIN_HEADERS });
  }
});
