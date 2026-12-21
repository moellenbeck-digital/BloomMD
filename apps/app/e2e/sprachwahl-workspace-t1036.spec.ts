import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

/**
 * Ticket #1036 — Die Sprachwahl überlebt Arbeitsbereich-Wechsel und „Verlassen“ (Folge zu #1026).
 *
 * Die Sprache der App kommt serverseitig aus `?lang=` (proxy.ts). Beide Wege navigieren per
 * `window.location.assign` neu; ohne `?lang=` im Ziel startet die App wieder auf Deutsch.
 * Bewusst nicht Teil des Tickets: ein neuer Tab oder ein Lesezeichen auf `/app` ohne `?lang` startet auf Deutsch.
 */

const PASSWORD = "Testpass12345";
const API_ORIGIN = process.env.PLAYWRIGHT_BASE_URL ?? `http://localhost:${process.env.PLAYWRIGHT_PORT ?? "3211"}`;

const PERSONAL = { id: "11111111-1111-4111-8111-111111111111", name: "Mein Bereich", slug: "personal", kind: "personal" as const, role: "owner" as const };
const TEAM = { id: "22222222-2222-4222-8222-222222222222", name: "Research Team", slug: "team-research", kind: "team" as const, role: "editor" as const };

function uniqueEmail() {
  return `e2e-t1036-${Date.now()}-${Math.random().toString(36).slice(2)}@bloommd.local`;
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

/** Zwei Arbeitsbereiche, der aktive ist `active`. Antworten sind gemockt; die Sprache kommt trotzdem echt aus dem Server. */
async function mockWorkspaces(page: Page, active: typeof PERSONAL | typeof TEAM) {
  const documentPayload = {
    filePath: "welcome.md",
    frontmatter: { title: "Welcome", id: "welcome" },
    nodes: { root: { id: "root", title: "Welcome", level: 1, parentId: null, children: [], content: "" } },
    rootId: "root",
    storage: { mode: "database", documentId: "44444444-4444-4444-8444-444444444444", workspaceId: active.id, version: 1, permission: "write" },
  };
  await page.route("**/api/mindmaps**", async (route) => {
    const url = new URL(route.request().url());
    if (route.request().method() !== "GET") return route.fallback();
    if (url.pathname.endsWith("/api/mindmaps") || url.pathname.endsWith("/api/mindmaps/")) {
      await route.fulfill({
        contentType: "application/json",
        body: JSON.stringify({ files: [{ filename: "welcome.md", frontmatter: documentPayload.frontmatter }], storageMode: "database", workspace: active }),
      });
      return;
    }
    if (url.pathname.endsWith("/api/mindmaps/welcome.md")) {
      await route.fulfill({ contentType: "application/json", body: JSON.stringify(documentPayload) });
      return;
    }
    await route.fallback();
  });
  await page.route("**/api/workspaces", async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    await route.fulfill({ contentType: "application/json", body: JSON.stringify({ workspace: active, workspaces: [PERSONAL, TEAM] }) });
  });
  await page.route(`**/api/workspaces/${TEAM.id}/members`, async (route) => {
    await route.fulfill({ contentType: "application/json", body: JSON.stringify({ members: [] }) });
  });
  await page.route(`**/api/workspaces/${TEAM.id}/agents`, async (route) => {
    await route.fulfill({ contentType: "application/json", body: JSON.stringify({ agents: [] }) });
  });
}

/** Öffnet das Hilfe-Menü, falls es noch zu ist (der Knopf schaltet sonst wieder zu). */
async function openHelpMenu(page: Page) {
  if (!(await page.getByTestId("toolbar-locale").isVisible())) await page.getByTestId("toolbar-help-menu").click();
  await expect(page.getByTestId("toolbar-locale")).toBeVisible();
}

async function switchToEnglish(page: Page) {
  await openHelpMenu(page);
  await page.getByTestId("toolbar-locale").click();
  await expect(page).toHaveURL((url) => url.searchParams.get("lang") === "en");
}

/** Das Hilfe-Menü zeigt „Language“ (EN) bzw. „Sprache“ (DE); das ist die sichtbare Sprache der Oberfläche. */
async function expectUiLanguage(page: Page, locale: "de" | "en") {
  await expect(page.locator("#mindmap-canvas")).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("lang", locale);
  await openHelpMenu(page);
  await expect(page.getByTestId("toolbar-locale")).toContainText(locale === "en" ? "Language" : "Sprache");
}

test.describe("Sprachwahl bei Arbeitsbereich-Wechsel und Verlassen @t1036", () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
      window.localStorage.setItem("bloommd_onboarding_seen", "1");
      window.localStorage.setItem("bloommd-theme", "light");
    });
  });

  test("K1: Arbeitsbereich wechseln auf Englisch behält ?lang=en und die englische Oberfläche", async ({ page, request }) => {
    const email = uniqueEmail();
    await createAccount(request, email);
    await mockWorkspaces(page, PERSONAL);
    await login(page, email);
    await switchToEnglish(page);

    const navigation = page.waitForRequest((req) => req.isNavigationRequest() && new URL(req.url()).searchParams.get("workspace") === TEAM.id);
    await page.getByTestId("workspace-manager-toggle").click();
    await page.getByTestId("workspace-option").filter({ hasText: TEAM.name }).click();
    const target = new URL((await navigation).url());
    expect(target.pathname).toBe("/app");
    expect(target.searchParams.get("lang")).toBe("en");

    await expect(page.locator("html")).toHaveAttribute("lang", "en");
    await expectUiLanguage(page, "en");
    await expect(page).toHaveURL((url) => url.pathname === "/app" && url.searchParams.get("lang") === "en");
  });

  test("K2: Arbeitsbereich wechseln auf Deutsch führt ?lang=de mit", async ({ page, request }) => {
    const email = uniqueEmail();
    await createAccount(request, email);
    await mockWorkspaces(page, PERSONAL);
    await login(page, email);

    const navigation = page.waitForRequest((req) => req.isNavigationRequest() && new URL(req.url()).searchParams.get("workspace") === TEAM.id);
    await page.getByTestId("workspace-manager-toggle").click();
    await page.getByTestId("workspace-option").filter({ hasText: TEAM.name }).click();
    expect(new URL((await navigation).url()).searchParams.get("lang")).toBe("de");
    await expectUiLanguage(page, "de");
  });

  test("K3: „Verlassen“ auf Englisch behält ?lang=en und die englische Oberfläche", async ({ page, request }) => {
    const email = uniqueEmail();
    await createAccount(request, email);
    await mockWorkspaces(page, TEAM);
    await page.route(`**/api/workspaces/${TEAM.id}/leave`, async (route) => {
      await route.fulfill({ contentType: "application/json", body: JSON.stringify({ left: true }) });
    });
    await login(page, email);
    await switchToEnglish(page);
    page.on("dialog", (dialog) => void dialog.accept());

    const navigation = page.waitForRequest((req) => req.isNavigationRequest() && new URL(req.url()).pathname === "/app" && !new URL(req.url()).searchParams.has("workspace"));
    await page.getByTestId("workspace-manager-toggle").click();
    await page.getByRole("button", { name: "Leave workspace" }).click();
    const target = new URL((await navigation).url());
    expect(target.searchParams.get("lang")).toBe("en");

    await expect(page.locator("html")).toHaveAttribute("lang", "en");
    await expectUiLanguage(page, "en");
  });

  test("K4: neuer Aufruf von /app ohne ?lang startet weiter auf Deutsch (bewusst, kein Cookie)", async ({ page, request }) => {
    const email = uniqueEmail();
    await createAccount(request, email);
    await mockWorkspaces(page, PERSONAL);
    await login(page, email);
    await switchToEnglish(page);

    await page.goto("/app", { waitUntil: "domcontentloaded" });
    await expectUiLanguage(page, "de");
  });
});
