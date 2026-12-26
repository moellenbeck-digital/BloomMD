/**
 * #1187 — Fokus auf dem Wurzelknoten nach „Umbenennen“ aus der Dateiliste (Ergänzung zu @t564).
 *
 * K1: Dialog zu, Wurzelknoten mit neuem Titel hat den Tastaturfokus.
 * K2: Direkt danach wechselt eine Pfeiltaste ohne Klick zum nächsten Knoten (Map mit 2 Knoten).
 * K3: Die Dateiliste zeigt den neuen Dateinamen, der alte fehlt.
 * K4: Klick in die Suche der Dateiliste direkt nach dem Absenden: Fokus bleibt dort (länger als das Nachfassen, 1,5 s).
 *
 * Jeder Fall legt Konto und Karte selbst an und löscht die Karte am Ende wieder.
 * Nicht prüfbar ohne eigenen Zeitgeber: die genaue Dauer des Nachfassens (1,5 s); K4 wartet 2 s und belegt nur das Ergebnis.
 */
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

const PASSWORD = "Testpass12345";
const API_ORIGIN = process.env.PLAYWRIGHT_BASE_URL ?? `http://localhost:${process.env.PLAYWRIGHT_PORT ?? "3211"}`;
const SAME_ORIGIN_HEADERS = { Origin: API_ORIGIN };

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

async function createMap(request: APIRequestContext, filename: string, title: string) {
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
    "Zweiter Knoten für den Pfeiltasten-Wechsel.",
  ].join("\n");
  const response = await request.post("/api/mindmaps", { headers: SAME_ORIGIN_HEADERS, data: { filename, markdown } });
  expect(response.ok()).toBe(true);
}

async function openFileBrowser(page: Page) {
  await page.getByTitle(/Open file browser|Datei-Browser/).click();
}

/** Öffnet die Karte, benennt sie aus der Dateiliste um und klickt „Absenden“ (wartet nicht auf die Antwort). */
async function renameFromFileList(page: Page, filename: string, title: string, newTitle: string) {
  await openFileBrowser(page);
  await page.getByTestId("file-browser-search").fill(title);
  await page.locator(`[data-testid="file-drawer-open-file"][data-filename="${filename}"]`).press("Enter");
  await expect(page.locator(`[data-testid="mindmap-tab"][data-filename="${filename}"]`)).toBeVisible();
  await expect(page.locator(`[data-node-label="${title}"]`).first()).toBeVisible();

  await openFileBrowser(page);
  await page.getByTestId("file-browser-search").fill(title);
  const row = page.locator(`[data-testid="file-drawer-item"][data-filename="${filename}"]`);
  await expect(row).toBeVisible();
  await row.click({ button: "right", position: { x: 24, y: 18 } });
  await page.getByTestId("file-context-rename").click();
  const dialog = page.getByTestId("rename-mindmap-dialog");
  await expect(dialog).toBeVisible();
  await page.getByTestId("rename-mindmap-input").fill(newTitle);
  await page.getByTestId("rename-mindmap-submit").click();
  return dialog;
}

async function prepare(page: Page, request: APIRequestContext, label: string) {
  const runId = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const filename = `rename-fokus-${label}-${runId}.md`;
  const title = `Fokus Alpha ${label} ${runId}`;
  const newTitle = `Fokus Beta ${label} ${runId}`;
  const email = uniqueEmail(`fokus-${label}`);
  await createAccount(request, email);
  await createMap(request, filename, title);
  await page.addInitScript(() => {
    window.localStorage.setItem("bloommd_onboarding_seen", "1");
    window.localStorage.setItem("bloommd-locale", "de");
  });
  await login(page, email);
  return { filename, title, newTitle };
}

async function removeMaps(request: APIRequestContext, ...filenames: string[]) {
  for (const name of filenames) {
    await request.delete(`/api/mindmaps/${encodeURIComponent(name)}`, { headers: SAME_ORIGIN_HEADERS });
  }
}

/** Dateiname, den der Server aus dem neuen Titel ableitet; gelesen aus der Dateiliste (kein Raten). */
async function renamedFilenameFor(page: Page, newTitle: string) {
  await openFileBrowser(page);
  await page.getByTestId("file-browser-search").fill(newTitle);
  const row = page.locator('[data-testid="file-drawer-item"]').first();
  await expect(row).toBeVisible();
  return (await row.getAttribute("data-filename")) ?? "";
}

test.describe("Fokus nach Umbenennen aus der Dateiliste", () => {
  test("K1: Dialog zu, Wurzelknoten mit neuem Titel hat den Tastaturfokus @t1187", async ({ page, request }) => {
    const { filename, title, newTitle } = await prepare(page, request, "k1");
    let renamed = "";
    try {
      const dialog = await renameFromFileList(page, filename, title, newTitle);
      await expect(dialog).toHaveCount(0);
      const root = page.locator(`[data-testid="mindmap-node"][data-node-label="${newTitle}"]`).first();
      await expect(root).toBeVisible();
      await expect(root).toBeFocused();
      renamed = await renamedFilenameFor(page, newTitle);
    } finally {
      await removeMaps(request, filename, renamed);
    }
  });

  test("K2: Pfeiltaste ohne Klick wechselt zum nächsten Knoten @t1187", async ({ page, request }) => {
    const { filename, title, newTitle } = await prepare(page, request, "k2");
    let renamed = "";
    try {
      const dialog = await renameFromFileList(page, filename, title, newTitle);
      await expect(dialog).toHaveCount(0);
      const root = page.locator(`[data-testid="mindmap-node"][data-node-label="${newTitle}"]`).first();
      await expect(root).toBeFocused();
      await page.keyboard.press("ArrowRight");
      const next = page.locator('[data-testid="mindmap-node"][data-node-label="Evidence"]').first();
      await expect(next).toBeFocused();
      await expect(root).not.toBeFocused();
      renamed = await renamedFilenameFor(page, newTitle);
    } finally {
      await removeMaps(request, filename, renamed);
    }
  });

  test("K3: Dateiliste zeigt den neuen Dateinamen, der alte fehlt @t1187", async ({ page, request }) => {
    const { filename, title, newTitle } = await prepare(page, request, "k3");
    let renamed = "";
    try {
      const dialog = await renameFromFileList(page, filename, title, newTitle);
      await expect(dialog).toHaveCount(0);
      await expect(page.locator(`[data-testid="mindmap-node"][data-node-label="${newTitle}"]`).first()).toBeVisible();
      await openFileBrowser(page);
      await page.getByTestId("file-browser-search").fill(newTitle);
      const rows = page.locator('[data-testid="file-drawer-item"]');
      await expect(rows).toHaveCount(1);
      renamed = (await rows.first().getAttribute("data-filename")) ?? "";
      expect(renamed).not.toBe("");
      expect(renamed).not.toBe(filename);
      await page.getByTestId("file-browser-search").fill("");
      await expect(page.locator(`[data-testid="file-drawer-item"][data-filename="${renamed}"]`)).toBeVisible();
      await expect(page.locator(`[data-testid="file-drawer-item"][data-filename="${filename}"]`)).toHaveCount(0);
    } finally {
      await removeMaps(request, filename, renamed);
    }
  });

  test("K4: Klick in die Suche direkt nach dem Absenden — Fokus bleibt dort @t1187", async ({ page, request }) => {
    const { filename, title, newTitle } = await prepare(page, request, "k4");
    let renamed = "";
    try {
      await renameFromFileList(page, filename, title, newTitle);
      // Direkt nach dem Absenden, ohne auf den Fokus des Knotens zu warten, in die Suche der Dateiliste.
      await openFileBrowser(page);
      const search = page.getByTestId("file-browser-search");
      await search.click();
      await expect(search).toBeFocused();
      // länger als das Nachfassen der App (1,5 s)
      await page.waitForTimeout(2000);
      await expect(search).toBeFocused();
      renamed = await renamedFilenameFor(page, newTitle);
    } finally {
      await removeMaps(request, filename, renamed);
    }
  });
});
