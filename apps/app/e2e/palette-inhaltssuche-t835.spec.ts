/**
 * Ticket #835 — die Befehlspalette (Strg+K) findet auch Text aus Karten, die nicht geöffnet sind (Testmarke @t835).
 * Die Komponentenebene deckt `packages/ui/src/components/CommandPalette.content-t835.test.tsx` ab. Die Rechtegrenze (K2, andere
 * Person findet nichts) braucht echte Konten und eine Datenbank: `palette-inhaltssuche-cloud-t835.spec.ts`.
 *
 * Aus Sicht des Benutzers prüfbar:
 * - K1: Ein Wort aus dem Text einer nicht geöffneten Karte ergibt einen Treffer; Auswahl öffnet die Karte beim Knoten.
 *
 * Die Fälle warten nur auf Bedingungen: kein festes Warten, kein Retry. Jeder Lauf legt neue Konten an.
 */
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

const PASSWORD = "Testpass12345";
const API_ORIGIN = (process.env.PLAYWRIGHT_BASE_URL?.trim() || `http://localhost:${process.env.PLAYWRIGHT_PORT ?? "3211"}`).replace(/\/$/, "");
const SAME_ORIGIN_HEADERS = { Origin: API_ORIGIN };

const runId = `${Date.now()}${Math.random().toString(36).slice(2, 8)}`;
const WORD = `Fahrkarten${runId}`;
const filename = `e2e-t835-${runId}.md`;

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
  await page.addInitScript(() => window.localStorage.setItem("bloommd_onboarding_seen", "1"));
  await page.goto("/login?next=/app", { waitUntil: "domcontentloaded" });
  const loginForm = page.locator('form[action="/api/auth/login"]');
  await expect(loginForm).toBeVisible();
  await page.getByLabel("E-Mail", { exact: true }).fill(email);
  await page.getByLabel("Passwort").fill(PASSWORD);
  await loginForm.evaluate((form) => (form as HTMLFormElement).requestSubmit());
  await expect(page).toHaveURL((url) => url.pathname === "/app");
  await expect(page.locator("#mindmap-canvas")).toBeVisible();
}

async function search(page: Page, query: string) {
  await page.keyboard.press("Control+K");
  await expect(page.getByTestId("command-palette")).toBeVisible();
  await page.getByTestId("command-palette-input").fill(query);
}

async function createOwnerWithMap(request: APIRequestContext) {
  const owner = `e2e-t835-${runId}@bloommd.local`;
  await createAccount(request, owner);
  const markdown = ["---", `title: T835 Reisen ${runId}`, "---", "", `# T835 Reisen ${runId}`, "", "## Dienstreisen", "", `${WORD} bucht das Sekretariat.`, ""].join("\n");
  const created = await request.post("/api/mindmaps", { headers: SAME_ORIGIN_HEADERS, data: { filename, markdown } });
  expect(created.ok()).toBe(true);
  return owner;
}

test.describe("Befehlspalette findet Karteninhalte (#835)", () => {
  test("@t835 K1: Text einer ungeöffneten Karte wird gefunden, die Auswahl öffnet die Karte", async ({ page, request }) => {
    const owner = await createOwnerWithMap(request);
    await login(page, owner);
    await search(page, `Dienstreisen ${WORD}`);
    const hit = page.getByTestId("command-palette-item-content").first();
    await expect(hit).toContainText(`${WORD} bucht das Sekretariat.`);
    await expect(hit).not.toContainText("bloommd:");
    await hit.click();
    await expect(page.getByTestId("command-palette")).toBeHidden();
    await expect(page.locator(`[data-testid="mindmap-tab"][data-filename="${filename}"]`)).toBeVisible();
    await expect(page.locator('[data-node-label="Dienstreisen"]').first()).toBeVisible();
  });

});
