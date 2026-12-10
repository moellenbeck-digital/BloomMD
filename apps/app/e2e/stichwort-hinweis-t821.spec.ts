/**
 * Ticket #821 — Hinweis „Mit Stichwörtern suchen“ in der Befehlspalette (Strg+K), wenn eine ausformulierte Frage keinen
 * Treffer hat (Testmarke @t821). Pilot nach E11: nur Stichwortsuche. Die Komponentenebene deckt
 * `packages/ui/src/components/CommandPalette.hint.test.tsx` ab, CLI und MCP `packages/wiki-cli/src/keyword-hint-t821.test.ts`.
 *
 * Aus Sicht des Benutzers prüfbar:
 * - K1: Frage ohne Treffer → „Keine Treffer gefunden.“ und darunter der Hinweis.
 * - K2: Ein Stichwort ohne Treffer → nur „Keine Treffer gefunden.“, kein Hinweis.
 * - K3: Ein Stichwort mit Treffer → Trefferliste, kein Hinweis.
 * - K4: Englische Oberfläche → der Hinweis erscheint auf Englisch.
 *
 * Die Fälle warten nur auf Bedingungen (`toBeVisible`, `toHaveCount`, `toHaveText`): kein festes Warten, kein Retry.
 * Die Testkarte `e2e-t821-*` bleibt im Konto des Testnutzers (jeder Lauf legt ein neues Konto an).
 */
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

const PASSWORD = "Testpass12345";
const API_ORIGIN = (process.env.PLAYWRIGHT_BASE_URL?.trim() || `http://localhost:${process.env.PLAYWRIGHT_PORT ?? "3211"}`).replace(/\/$/, "");
const SAME_ORIGIN_HEADERS = { Origin: API_ORIGIN };

const runId = `${Date.now()}${Math.random().toString(36).slice(2, 8)}`;
const QUESTION = "Wer bezahlt meine Bahnfahrt zum Kunden?";
const HINT_DE = "Mit Stichwörtern suchen (2–3 Wörter, keine ganze Frage)";
const HINT_EN = "Search with keywords (2–3 words, not a full question)";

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
  const markdown = ["---", `title: ${title}`, `id: ${filename.replace(/[^a-z0-9]/gi, "-")}`, `created: "${now}"`, `updated: "${now}"`, "---", "", `# ${title}`, "", "## Reisekosten", ""].join("\n");
  const response = await request.post("/api/mindmaps", { headers: SAME_ORIGIN_HEADERS, data: { filename, markdown } });
  expect(response.ok()).toBe(true);
}

async function openPalette(page: Page) {
  await page.keyboard.press("Control+K");
  await expect(page.getByTestId("command-palette")).toBeVisible();
}

async function setUp(page: Page, request: APIRequestContext, suffix: string, appPath: string) {
  const keyword = `bahnfahrt${runId}`;
  const email = `e2e-t821-${suffix}-${runId}@bloommd.local`;
  await createAccount(request, email);
  await createMindmap(request, `e2e-t821-${suffix}-${runId}.md`, `T821 ${keyword}`);
  await page.addInitScript(() => window.localStorage.setItem("bloommd_onboarding_seen", "1"));
  await login(page, email);
  if (appPath !== "/app") {
    await page.goto(appPath, { waitUntil: "domcontentloaded" });
    await expect(page.locator("#mindmap-canvas")).toBeVisible();
  }
  await openPalette(page);
  return keyword;
}

test.describe("Hinweis „Mit Stichwörtern suchen“ (#821)", () => {
  test("@t821 K1–K3: Frage ohne Treffer zeigt den Hinweis, Stichwort ohne Treffer und Stichwort mit Treffer nicht", async ({ page, request }) => {
    const keyword = await setUp(page, request, "de", "/app");
    const results = page.locator("#command-palette-results");
    const hint = page.getByTestId("command-palette-keyword-hint");

    // K1
    await page.getByTestId("command-palette-input").fill(QUESTION);
    await expect(results).toContainText("Keine Treffer gefunden.");
    await expect(hint).toHaveText(HINT_DE);

    // K2
    await page.getByTestId("command-palette-input").fill("xyzqwv");
    await expect(results).toContainText("Keine Treffer gefunden.");
    await expect(hint).toHaveCount(0);

    // K3
    await page.getByTestId("command-palette-input").fill(keyword);
    await expect(page.getByTestId("command-palette-item-mindmap").first()).toBeVisible();
    await expect(results).not.toContainText("Keine Treffer gefunden.");
    await expect(hint).toHaveCount(0);
  });

  test("@t821 K4: englische Oberfläche zeigt den Hinweis auf Englisch", async ({ page, request }) => {
    await setUp(page, request, "en", "/app?lang=en");
    await page.getByTestId("command-palette-input").fill(QUESTION);
    await expect(page.locator("#command-palette-results")).toContainText("No results found.");
    await expect(page.getByTestId("command-palette-keyword-hint")).toHaveText(HINT_EN);
  });
});
