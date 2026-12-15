/**
 * Ticket #524 — Aufgaben mit Frist und langem Namen überlappen ihre Geschwisterknoten nicht mehr (Testmarke @t524).
 *
 * Die Zeile `node-task-facts` (Frist + Name) bricht nicht mehr um: Die Frist bleibt ganz sichtbar, ein langer Name
 * wird mit „…“ gekürzt, der volle Name steht im `title` des Namens-Chips (`node-task-assignee`).
 *
 * Kriterien (je ein Fall):
 * - K1 Die Bounding-Boxen zweier Geschwister-Aufgaben mit langem Namen überschneiden sich nicht; der Knoten ist
 *   nur noch ca. 63 px statt 101 px hoch.
 * - K2 `node-task-facts` ist einzeilig (Höhe = eine Chip-Zeile), die Frist ist als vollständiges Datum sichtbar.
 * - K3 Der Name ist abgeschnitten (`scrollWidth > clientWidth`), der `title` des Chips enthält den vollen Namen.
 * - K4 Bei kurzem Namen ist der Name ganz sichtbar (nicht abgeschnitten).
 *
 * Die abgeschnittene Breite liegt am inneren `.truncate`-Element des Chips (der Chip selbst ist `min-w-0`, ohne
 * eigenes `overflow`); gemessen wird dort. Die Fälle warten nur auf sichtbare Wirkung, kein festes Warten.
 * Die Testkarte `e2e-t524-*` wird am Ende gelöscht; das Testkonto bleibt (Löschen liefert am Testsystem 401).
 */
import { expect, test, type APIRequestContext, type Locator, type Page } from "@playwright/test";

const PASSWORD = "Testpass12345";
const API_ORIGIN = (process.env.PLAYWRIGHT_BASE_URL?.trim() || `http://localhost:${process.env.PLAYWRIGHT_PORT ?? "3211"}`).replace(/\/$/, "");
const SAME_ORIGIN_HEADERS = { Origin: API_ORIGIN };

const LONG_NAME = "Alexandra Beispiel-Mustermann und Team Nordwest";
const SHORT_NAME = "Kim";
const DUE = "2027-06-30";
const LONG_A = "T524 Lang A";
const LONG_B = "T524 Lang B";
const SHORT_TASK = "T524 Kurz";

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

function task(title: string, id: string, assignee: string) {
  const meta = JSON.stringify({ kind: "task", status: "open", due: DUE, assignee });
  return [`## ${title} <!-- bloommd:id=${id} --> <!-- bloommd:meta=${meta} -->`, ""];
}

/** One map: two sibling tasks with the long name, a third one with a short name (all below the same root). */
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
    `# ${title} <!-- bloommd:id=t524-root -->`,
    "",
    ...task(LONG_A, "t524-a", LONG_NAME),
    ...task(LONG_B, "t524-b", LONG_NAME),
    ...task(SHORT_TASK, "t524-c", SHORT_NAME),
  ].join("\n");
  const response = await request.post("/api/mindmaps", { headers: SAME_ORIGIN_HEADERS, data: { filename, markdown } });
  expect(response.ok()).toBe(true);
}

/** Creates an account and the test map, opens the map and hands over the three task nodes. */
async function withMap(
  page: Page,
  request: APIRequestContext,
  caseId: string,
  body: (nodes: { a: Locator; b: Locator; short: Locator }) => Promise<void>,
) {
  const filename = `e2e-t524-${caseId}-${runId}.md`;
  const title = `T524 Karte ${caseId} ${runId}`;
  await createAccount(request, `e2e-t524-${caseId}-${runId}@bloommd.local`);
  await createMindmap(request, filename, title);
  try {
    await page.addInitScript(() => window.localStorage.setItem("bloommd_onboarding_seen", "1"));
    await login(page, `e2e-t524-${caseId}-${runId}@bloommd.local`);
    await page.getByTitle(/Open file browser|Datei-Browser/).click();
    await page.locator(`[data-testid="file-drawer-open-file"][data-filename="${filename}"]`).press("Enter");
    await expect(page.locator(`[data-testid="mindmap-tab"][data-filename="${filename}"]`)).toBeVisible();
    const a = page.locator(`[data-node-label="${LONG_A}"]`).first();
    const b = page.locator(`[data-node-label="${LONG_B}"]`).first();
    const short = page.locator(`[data-node-label="${SHORT_TASK}"]`).first();
    await expect(a).toBeVisible();
    await expect(b).toBeVisible();
    await expect(short).toBeVisible();
    await body({ a, b, short });
  } finally {
    await request.delete(`/api/mindmaps/${encodeURIComponent(filename)}`, { headers: SAME_ORIGIN_HEADERS });
  }
}

async function box(locator: Locator) {
  const result = await locator.boundingBox();
  expect(result, "node has a bounding box").not.toBeNull();
  return result!;
}

test.describe("Aufgabenzeile mit Frist und langem Namen (#524)", () => {
  test("@t524 K1 Geschwister-Aufgaben mit langem Namen überlappen sich nicht", async ({ page, request }) => {
    await withMap(page, request, "k1", async ({ a, b, short }) => {
      const boxA = await box(a);
      const boxB = await box(b);
      const separatedVertically = boxA.y + boxA.height <= boxB.y || boxB.y + boxB.height <= boxA.y;
      const separatedHorizontally = boxA.x + boxA.width <= boxB.x || boxB.x + boxB.width <= boxA.x;
      expect(separatedVertically || separatedHorizontally, `A ${JSON.stringify(boxA)} und B ${JSON.stringify(boxB)} überschneiden sich`).toBe(true);
      // Vorher 101 px hoch (zweizeilige Zeile), jetzt ca. 63 px. boundingBox() ist durch den Zoom der Karte skaliert;
      // offsetHeight liefert die Layout-Höhe ohne Zoom.
      const heightA = await a.evaluate((el) => (el as HTMLElement).offsetHeight);
      const heightB = await b.evaluate((el) => (el as HTMLElement).offsetHeight);
      const heightShort = await short.evaluate((el) => (el as HTMLElement).offsetHeight);
      expect(heightA).toBeGreaterThan(50);
      expect(heightA).toBeLessThan(75);
      expect(heightB).toBeLessThan(75);
      // Ein langer Name macht den Knoten nicht höher als ein kurzer.
      expect(Math.abs(heightA - heightShort)).toBeLessThanOrEqual(2);
      expect(Math.abs(heightB - heightShort)).toBeLessThanOrEqual(2);
    });
  });

  test("@t524 K2 node-task-facts ist einzeilig, die Frist ist vollständig sichtbar", async ({ page, request }) => {
    await withMap(page, request, "k2", async ({ a }) => {
      const facts = a.getByTestId("node-task-facts");
      await expect(facts).toBeVisible();
      const dueChip = facts.locator("span").first();
      await expect(dueChip).toContainText(DUE);
      const factsBox = await box(facts);
      const dueBox = await box(dueChip);
      // Einzeilig: die Zeile ist nicht höher als ihr Frist-Chip (eine Chip-Zeile).
      expect(factsBox.height).toBeLessThanOrEqual(dueBox.height + 2);
      // Die Frist wird nicht gekürzt oder aus der Zeile geschoben.
      expect(await dueChip.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
      expect(dueBox.x + dueBox.width).toBeLessThanOrEqual(factsBox.x + factsBox.width + 1);
      expect(dueBox.x).toBeGreaterThanOrEqual(factsBox.x - 1);
    });
  });

  test("@t524 K3 langer Name ist gekürzt, der title enthält den vollen Namen", async ({ page, request }) => {
    await withMap(page, request, "k3", async ({ a }) => {
      const chip = a.getByTestId("node-task-assignee");
      await expect(chip).toBeVisible();
      await expect(chip).toHaveAttribute("title", new RegExp(LONG_NAME));
      const name = chip.locator(".truncate");
      expect(await name.evaluate((el) => el.scrollWidth > el.clientWidth), "Name ist abgeschnitten (scrollWidth > clientWidth)").toBe(true);
    });
  });

  test("@t524 K4 kurzer Name ist ganz sichtbar", async ({ page, request }) => {
    await withMap(page, request, "k4", async ({ short }) => {
      const chip = short.getByTestId("node-task-assignee");
      await expect(chip).toBeVisible();
      const name = chip.locator(".truncate");
      await expect(name).toHaveText(SHORT_NAME);
      expect(await name.evaluate((el) => el.scrollWidth <= el.clientWidth), "Name ist nicht abgeschnitten").toBe(true);
    });
  });
});
