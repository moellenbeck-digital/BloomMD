/**
 * Ticket #1267 — Aufgaben setzen und Knoten umsortieren per Tastatur und Palette (Testmarke @t1267).
 *
 * - K1 T macht ein Thema zur Aufgabe, X hakt sie ab, Alt+Shift+Pfeile sortieren und rücken ein. Gespeichert und neu
 *   geladen stehen Reihenfolge, Ebene und Status in der Notiz.
 * - K2 Dieselben Befehle über die Befehlspalette, auch per Touch auf Tablet-Breite (Zeilen mindestens 44 px hoch).
 *   Unter 640 px hat die Web-App keine Schaltfläche zur Palette; dort gilt die Knotensuche der Mobil-App (Komponententest).
 *
 * Die Testkarte `e2e-t1267-*` wird am Ende gelöscht; das Testkonto bleibt (Löschen liefert am Testsystem 401).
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
    `# ${title} <!-- bloommd:id=t1267-root -->`,
    "",
    "## T1267 Alpha <!-- bloommd:id=t1267-a -->",
    "",
    "## T1267 Beta <!-- bloommd:id=t1267-b -->",
    "",
    "## T1267 Gamma <!-- bloommd:id=t1267-c -->",
    "",
  ].join("\n");
  const response = await request.post("/api/mindmaps", { headers: SAME_ORIGIN_HEADERS, data: { filename, markdown } });
  expect(response.ok()).toBe(true);
}

async function openMap(page: Page, filename: string) {
  const tab = page.locator(`[data-testid="mindmap-tab"][data-filename="${filename}"]`);
  const node = page.locator('[data-node-label="T1267 Alpha"]').first();
  await expect(async () => {
    if (!(await node.isVisible())) {
      await page.getByTitle(/Open file browser|Datei-Browser/).click();
      await page.locator(`[data-testid="file-drawer-open-file"][data-filename="${filename}"]`).press("Enter", { timeout: 5_000 });
    }
    await expect(tab).toBeVisible({ timeout: 5_000 });
    await expect(node).toBeVisible({ timeout: 5_000 });
  }).toPass({ timeout: 30_000 });
}

/** The note as the server delivers it: one entry per heading with level, title and task status. */
async function storedOutline(request: APIRequestContext, filename: string) {
  const response = await request.get(`/api/mindmaps/${encodeURIComponent(filename)}?format=markdown`, { headers: SAME_ORIGIN_HEADERS });
  if (!response.ok()) return [];
  return (await response.text()).split("\n").flatMap((line) => {
    const heading = /^(#{2,6}) (T1267 \w+)/.exec(line);
    if (!heading) return [];
    const status = /"status":"(\w+)"/.exec(line)?.[1];
    return [`${heading[1]!.length} ${heading[2]}${status ? ` ${status}` : ""}`];
  });
}

async function withMap(page: Page, request: APIRequestContext, caseId: string, body: (filename: string) => Promise<void>) {
  const filename = `e2e-t1267-${caseId}-${runId}.md`;
  const email = `e2e-t1267-${caseId}-${runId}@bloommd.local`;
  await createAccount(request, email);
  await createMindmap(request, filename, `T1267 Karte ${caseId}`);
  try {
    await page.addInitScript(() => window.localStorage.setItem("bloommd_onboarding_seen", "1"));
    await login(page, email);
    await openMap(page, filename);
    await body(filename);
  } finally {
    await request.delete(`/api/mindmaps/${encodeURIComponent(filename)}`, { headers: SAME_ORIGIN_HEADERS });
  }
}

const node = (page: Page, title: string) => page.locator(`[data-node-label="${title}"]`).first();

/** Selects a node and waits until the app shows it as selected. */
async function select(page: Page, title: string) {
  await node(page, title).click();
  await expect(node(page, title)).toHaveAttribute("data-selected", "true");
}

/** Commands are addressed by id: the labels depend on the browser language. */
const command = (page: Page, id: string) => page.getByTestId("command-palette").locator(`[data-command-id="node-cmd-${id}"]`);

async function runCommand(page: Page, id: string) {
  await page.keyboard.press("ControlOrMeta+k");
  await command(page, id).click();
  await expect(page.getByTestId("command-palette")).toHaveCount(0);
}

test.describe("Aufgaben und Reihenfolge per Tastatur und Palette (#1267)", () => {
  test("@t1267 K1 Tasten: Aufgabe, abhaken, sortieren, einrücken; bleibt nach dem Neuladen", async ({ page, request }) => {
    await withMap(page, request, "k1", async (filename) => {
      await select(page, "T1267 Beta");
      await page.keyboard.press("t");
      await page.keyboard.press("x");
      await page.keyboard.press("Alt+Shift+ArrowUp");
      await expect(node(page, "T1267 Beta")).toHaveAttribute("data-selected", "true");
      await select(page, "T1267 Gamma");
      await page.keyboard.press("Alt+Shift+ArrowRight");

      const expected = ["2 T1267 Beta done", "2 T1267 Alpha", "3 T1267 Gamma"];
      await page.keyboard.press("ControlOrMeta+s");
      await expect.poll(() => storedOutline(request, filename), { timeout: 20_000 }).toEqual(expected);

      await page.reload({ waitUntil: "domcontentloaded" });
      await openMap(page, filename);
      await expect.poll(() => storedOutline(request, filename)).toEqual(expected);

      await select(page, "T1267 Gamma");
      await page.keyboard.press("Alt+Shift+ArrowLeft");
      await page.keyboard.press("ControlOrMeta+s");
      await expect.poll(() => storedOutline(request, filename), { timeout: 20_000 })
        .toEqual(["2 T1267 Beta done", "2 T1267 Alpha", "2 T1267 Gamma"]);
    });
  });

  test("@t1267 K2 Befehlspalette: Aufgabe anlegen, Status setzen, verschieben", async ({ page, request }) => {
    await withMap(page, request, "k2", async (filename) => {
      await select(page, "T1267 Alpha");
      await runCommand(page, "make-task");
      await runCommand(page, "status-blocked");
      await runCommand(page, "move-down");
      await page.keyboard.press("ControlOrMeta+s");
      await expect.poll(() => storedOutline(request, filename), { timeout: 20_000 })
        .toEqual(["2 T1267 Beta", "2 T1267 Alpha blocked", "2 T1267 Gamma"]);
    });
  });

  test("@t1267 Ein Feld behält den Fokus, wenn die Karte noch nachschwenkt", async ({ page, request }) => {
    await withMap(page, request, "focus", async () => {
      await select(page, "T1267 Alpha");
      // Push the next node out of view, so that the arrow key has to pan the map.
      await page.locator("#mindmap-canvas .react-flow__pane").hover({ position: { x: 20, y: 20 } });
      await page.mouse.wheel(0, 2_500);
      await expect(node(page, "T1267 Alpha")).not.toBeInViewport();
      // The field takes the focus while the pan (250 ms) runs; done in the page to hit that window on any machine.
      await node(page, "T1267 Alpha").evaluate((element) => {
        const field = document.body.appendChild(document.createElement("input"));
        field.id = "t1267-field";
        element.focus();
        // Capture phase: the app stops the arrow key before it bubbles up to the window.
        window.addEventListener("keydown", () => window.setTimeout(() => {
          field.focus();
          field.dataset.hadFocus = String(document.activeElement === field);
        }, 80), { once: true, capture: true });
      });
      await expect(node(page, "T1267 Beta")).not.toBeInViewport();
      await page.keyboard.press("ArrowDown");
      await expect(node(page, "T1267 Beta")).toBeInViewport();
      await expect(page.locator("#t1267-field")).toHaveAttribute("data-had-focus", "true");
      await page.waitForTimeout(500);
      await expect(page.locator("#t1267-field")).toBeFocused({ timeout: 1_000 });
    });
  });

  test.describe("Touch, Tablet", () => {
    test.use({ viewport: { width: 820, height: 1180 }, hasTouch: true, isMobile: true });

    test("@t1267 K2 Befehle sind per Touch erreichbar, Zeilen mindestens 44 px", async ({ page, request }) => {
      await withMap(page, request, "touch", async (filename) => {
        await node(page, "T1267 Alpha").tap();
        await expect(node(page, "T1267 Alpha")).toHaveAttribute("data-selected", "true");
        await page.getByTestId("toolbar-search").tap();
        const option = command(page, "make-task");
        await expect(option).toBeVisible();
        expect((await option.boundingBox())!.height).toBeGreaterThanOrEqual(44);
        await option.tap();
        await page.keyboard.press("ControlOrMeta+s");
        await expect.poll(() => storedOutline(request, filename), { timeout: 20_000 })
          .toEqual(["2 T1267 Alpha open", "2 T1267 Beta", "2 T1267 Gamma"]);
      });
    });
  });
});
