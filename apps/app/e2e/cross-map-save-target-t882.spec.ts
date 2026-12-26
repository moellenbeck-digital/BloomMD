/**
 * Ticket #882 — nach einem Klick auf eine Relation oder Map-Link-Karte in eine andere Map schreibt „Speichern“ in genau diese Map.
 *
 * Geprüft wird die Schreibwirkung: Inhalt der Cloud-Maps (API) und des lokalen Ordners (In-Memory-Mock von
 * `showDirectoryPicker`), auch bei gleichen Dateinamen in Cloud und Ordner.
 *
 * Läuft zweimal: im Haupt-E2E (Datei-Modus) und in `playwright.agent-gate-t599.config.ts` mit Datenbank, Sync und
 * echter Anmeldung. Nur dort tragen Cloud-Maps `storage.mode: "database"` und als Pfad den bloßen Dateinamen.
 */
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { latestLink } from "./fixtures/mail-outbox";

const PASSWORD = "Testpass12345";
const API_ORIGIN = (process.env.PLAYWRIGHT_BASE_URL?.trim() || `http://localhost:${process.env.PLAYWRIGHT_PORT ?? "3211"}`).replace(/\/$/, "");
const HEADERS = { Origin: API_ORIGIN };
const runId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const EDIT = "Neu nach dem Klick";

function markdown(title: string, body: string[]) {
  const now = new Date().toISOString();
  const id = `${title}-${runId}`.replace(/[^a-z0-9]/gi, "-");
  return ["---", `title: ${title}`, `id: ${id}`, `created: "${now}"`, `updated: "${now}"`, "---", "", `# ${title}`, "", ...body, ""].join("\n");
}
/** „Plan“ verweist über eine Relation (`relation` = Ziel samt Knoten-ID) oder, ohne sie, über eine Map-Link-Karte. */
const sourceMarkdown = (who: string, goal: string, relation?: string) =>
  markdown(`${who} Quelle`, relation
    ? [`## Plan <!-- bloommd:meta=${JSON.stringify({ kind: "topic", relations: [{ target: relation, label: "liefert" }] })} -->`]
    : ["## Plan", "", `[[${goal}]]`]);
const goalMarkdown = (who: string) => markdown(`${who} Ziel`, ["## Ergebnis"]);

async function prepare(page: Page, caseId: string, folder: Record<string, string>) {
  // `page.request` teilt die Cookies mit der Seite: eine Anmeldung gilt für API und Oberfläche.
  const request = page.request;
  // Eigene Quelladresse je Fall: das Anmelde-Limit zählt sonst alle Specs des Laufs zusammen.
  const headers = { ...HEADERS, "x-forwarded-for": `10.82.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}` };
  const email = `e2e-t882s-${caseId}-${runId}@bloommd.local`;
  const signup = await request.post("/api/auth/signup", {
    headers,
    form: { name: "E2E Test", email, password: PASSWORD, acceptTerms: "1", next: "/app", website: "", formStartedAt: String(Date.now() - 2_000) },
    maxRedirects: 0,
  });
  expect(signup.status()).toBe(303);
  // Nur mit echter Anmeldung (Datenbank-Lauf) gibt es eine Bestätigungsmail.
  if (process.env.PLAYWRIGHT_MAIL_OUTBOX) {
    await expect.poll(() => latestLink(email, "/api/auth/verify-email"), { timeout: 15_000 }).not.toBeNull();
    expect((await request.get((await latestLink(email, "/api/auth/verify-email"))!, { headers })).ok()).toBe(true);
    const loggedIn = await request.post("/api/auth/login", { headers, form: { email, password: PASSWORD, next: "/app" }, maxRedirects: 0 });
    expect(loggedIn.status()).toBe(303);
  }
  await page.addInitScript((initial) => {
    window.localStorage.setItem("bloommd_onboarding_seen", "1");
    const files: Record<string, string> = { ...initial };
    class MockFile {
      kind = "file";
      constructor(public name: string) {}
      async getFile() {
        const content = files[this.name] ?? "";
        return { text: async () => content, lastModified: 1, size: content.length };
      }
      async queryPermission() { return "granted"; }
      async requestPermission() { return "granted"; }
      async createWritable() {
        const name = this.name;
        return { async write(value: string) { files[name] = value; }, async close() {}, async abort() {} };
      }
    }
    class MockDirectory {
      kind = "directory";
      name = "Mock Workspace";
      async queryPermission() { return "granted"; }
      async requestPermission() { return "granted"; }
      async *entries() { for (const name of Object.keys(files)) yield [name, new MockFile(name)]; }
      async getFileHandle(name: string) { return new MockFile(name); }
    }
    Object.defineProperty(window, "__folder", { value: files, configurable: true });
    Object.defineProperty(window, "showDirectoryPicker", { value: async () => new MockDirectory(), configurable: true });
  }, folder);
  if (process.env.PLAYWRIGHT_MAIL_OUTBOX) {
    await page.goto("/app", { waitUntil: "domcontentloaded" });
  } else {
    await page.goto("/login?next=/app", { waitUntil: "domcontentloaded" });
    await page.getByLabel("E-Mail", { exact: true }).fill(email);
    await page.getByLabel("Passwort").fill(PASSWORD);
    await page.locator('form[action="/api/auth/login"]').evaluate((form) => (form as HTMLFormElement).requestSubmit());
  }
  await expect(page.locator("#mindmap-canvas")).toBeVisible();
}

async function createCloudMap(request: APIRequestContext, filename: string, content: string) {
  const response = await request.post("/api/mindmaps", { headers: HEADERS, data: { filename, markdown: content } });
  expect(response.ok(), `create ${filename}: ${response.status()}`).toBe(true);
}

/** Die API verwirft ID-Kommentare (#560); eine Relation muss auf die abgeleitete ID zeigen. */
async function cloudNodeId(request: APIRequestContext, filename: string, title: string): Promise<string> {
  const response = await request.get(`/api/mindmaps/${encodeURIComponent(filename)}`, { headers: HEADERS });
  const doc = (await response.json()) as { nodes: Record<string, { id: string; title: string }> };
  return Object.values(doc.nodes).find((entry) => entry.title === title)!.id;
}

async function cloudTitles(request: APIRequestContext, filename: string): Promise<string[]> {
  const response = await request.get(`/api/mindmaps/${encodeURIComponent(filename)}`, { headers: HEADERS });
  expect(response.ok(), `read ${filename}: ${response.status()}`).toBe(true);
  const doc = (await response.json()) as { nodes: Record<string, { title: string }> };
  return Object.values(doc.nodes).map((node) => node.title);
}

const folderFiles = (page: Page) => page.evaluate(() => (window as unknown as { __folder: Record<string, string> }).__folder);
const node = (page: Page, title: string) => page.locator(`[data-testid="mindmap-node"][data-node-label="${title}"]`).first();

async function openCloudMap(page: Page, filename: string) {
  await page.getByTitle(/Open file browser|Datei-Browser/).click();
  await page.locator(`[data-testid="file-drawer-open-file"][data-filename="${filename}"]`).press("Enter");
  await expect(node(page, "CLOUD Quelle")).toBeVisible();
}

const openLocal = (page: Page, filename: string) => page.getByRole("combobox", { name: "Local workspace file" }).selectOption(filename);

async function openFolder(page: Page) {
  await page.getByTestId("open-browser-workspace").click();
  await expect(page.getByRole("combobox", { name: "Local workspace file" })).toBeVisible();
}

/** Titel aller Cloud-Maps: Umbenennen ändert den Dateinamen, deshalb wird die Liste gelesen. */
async function allCloudTitles(request: APIRequestContext): Promise<string[]> {
  const response = await request.get("/api/mindmaps", { headers: HEADERS });
  // Während des Umbenennens kann die Liste kurz fehlschlagen (Dateimodus); der Aufrufer fragt erneut.
  if (!response.ok()) return [];
  const { files } = (await response.json()) as { files: Array<{ filename: string }> };
  const mine = files.filter((file) => file.filename.includes(runId) || file.filename.includes("Neuer"));
  // Zwischen Liste und Lesen kann die Datei schon umbenannt sein; auch dann fragt der Aufrufer erneut.
  return (await Promise.all(mine.map((file) => cloudTitles(request, file.filename).catch(() => [] as string[])))).flat();
}

async function clickEditAndSave(page: Page, link: "node-cross-map-relation" | "map-link-resource") {
  await node(page, "Plan").click();
  if (!(await page.getByTestId("node-editor").isVisible())) await page.getByTestId("node-action-open-editor").click();
  await page.getByTestId(link).first().click();
  await expect(node(page, "Ergebnis")).toBeVisible();
  await node(page, "Ergebnis").click();
  await page.getByTestId("node-action-add-child").click();
  const input = page.locator('[data-testid="mindmap-node"] input').first();
  await input.fill(EDIT);
  await input.press("Enter");
  await expect(node(page, EDIT)).toBeVisible();
  const save = page.getByTestId("toolbar-save");
  if ((await save.count()) && (await save.isEnabled())) await save.click();
}

test.describe("Speicherziel nach dem Klick in eine andere Map (#882)", () => {
  test.setTimeout(120_000);

  // Im Dateimodus liegen die Maps unter apps/app/data: nur die Dateien dieses Laufs wieder löschen.
  test.afterEach(async ({ page }) => {
    const response = await page.request.get("/api/mindmaps", { headers: HEADERS });
    if (!response.ok()) return;
    const { files } = (await response.json()) as { files: Array<{ filename: string }> };
    for (const { filename } of files.filter((file) => file.filename.includes(runId))) {
      await page.request.delete(`/api/mindmaps/${encodeURIComponent(filename)}`, { headers: HEADERS });
    }
  });

  test("@t882 ohne lokalen Ordner: Klick auf eine Relation, geschrieben wird die Zielmap", async ({ page }) => {
    const request = page.request;
    const source = `e2e-t882s-rq-${runId}.md`;
    const goal = `e2e-t882s-rz-${runId}.md`;
    await prepare(page, "relation", {});
    await createCloudMap(request, goal, goalMarkdown("CLOUD"));
    await createCloudMap(request, source, sourceMarkdown("CLOUD", goal, `${goal}#${await cloudNodeId(request, goal, "Ergebnis")}`));
    // Kein Neuladen: sonst steht „Plan“ schon als Startmap da, `openCloudMap` wartet dann nicht auf das Öffnen,
    // und dessen späte Antwort setzt die Auswahl nach dem Klick auf die Wurzel zurück.
    await expect(node(page, "CLOUD Quelle")).toHaveCount(0);
    await openCloudMap(page, source);

    await clickEditAndSave(page, "node-cross-map-relation");

    await expect.poll(() => cloudTitles(request, goal)).toContain(EDIT);
    expect(await cloudTitles(request, source)).not.toContain(EDIT);
  });

  test("@t882 Cloud-Map offen, gleicher Name im Ordner: geschrieben wird die Cloud-Map", async ({ page }) => {
    const request = page.request;
    const source = `e2e-t882s-cq-${runId}.md`;
    const goal = `e2e-t882s-cz-${runId}.md`;
    const folder = { [goal]: goalMarkdown("LOKAL") };
    await prepare(page, "cloud", folder);
    await createCloudMap(request, goal, goalMarkdown("CLOUD"));
    await createCloudMap(request, source, sourceMarkdown("CLOUD", goal));
    await page.reload();
    await page.getByTestId("open-browser-workspace").click();
    await expect(page.getByRole("combobox", { name: "Local workspace file" })).toBeVisible();
    await openCloudMap(page, source);

    await clickEditAndSave(page, "map-link-resource");

    await expect.poll(() => cloudTitles(request, goal)).toContain(EDIT);
    expect(await cloudTitles(request, source)).not.toContain(EDIT);
    expect(await folderFiles(page)).toEqual(folder);
  });

  test("@t882 lokale Datei offen, gleiche Namen in der Cloud: geschrieben wird die lokale Zieldatei", async ({ page }) => {
    const request = page.request;
    const source = `e2e-t882s-lq-${runId}.md`;
    const goal = `e2e-t882s-lz-${runId}.md`;
    const folder = { [source]: sourceMarkdown("LOKAL", goal), [goal]: goalMarkdown("LOKAL") };
    await prepare(page, "local", folder);
    await createCloudMap(request, goal, goalMarkdown("CLOUD"));
    await createCloudMap(request, source, sourceMarkdown("CLOUD", goal));
    await page.reload();
    await page.getByTestId("open-browser-workspace").click();
    await expect(page.getByRole("combobox", { name: "Local workspace file" })).toBeVisible();
    await openLocal(page, source);
    await expect(node(page, "LOKAL Quelle")).toBeVisible();

    await clickEditAndSave(page, "map-link-resource");

    await expect.poll(async () => (await folderFiles(page))[goal]).toContain(EDIT);
    expect((await folderFiles(page))[source]).toBe(folder[source]);
    await expect(node(page, "LOKAL Ziel")).toBeVisible();
    expect(await cloudTitles(request, source)).not.toContain(EDIT);
    expect(await cloudTitles(request, goal)).not.toContain(EDIT);
  });

  test("@t882 Cloud-Map offen, gleicher Name im Ordner: Titel ändern lässt den Ordner unberührt", async ({ page }) => {
    const request = page.request;
    const goal = `e2e-t882s-tz-${runId}.md`;
    const folder = { [goal]: goalMarkdown("LOKAL") };
    await prepare(page, "title", folder);
    await createCloudMap(request, goal, goalMarkdown("CLOUD"));
    await page.reload();
    await openFolder(page);
    await page.getByTitle(/Open file browser|Datei-Browser/).click();
    await page.locator(`[data-testid="file-drawer-open-file"][data-filename="${goal}"]`).press("Enter");

    await node(page, "CLOUD Ziel").dblclick();
    const input = page.locator('[data-testid="mindmap-node"] input').first();
    await input.fill(`Neuer Titel ${runId}`);
    await input.press("Enter");

    await expect.poll(() => allCloudTitles(request)).toContain(`Neuer Titel ${runId}`);
    expect(await folderFiles(page)).toEqual(folder);
  });

  test("@t882 lokale Datei offen: Umbenennen der gleichnamigen Cloud-Map lässt den Ordner unberührt", async ({ page }) => {
    const request = page.request;
    const goal = `e2e-t882s-uz-${runId}.md`;
    const folder = { [goal]: goalMarkdown("LOKAL") };
    await prepare(page, "sidebar", folder);
    await createCloudMap(request, goal, goalMarkdown("CLOUD"));
    await page.reload();
    await openFolder(page);
    await openLocal(page, goal);
    await expect(node(page, "LOKAL Ziel")).toBeVisible();

    await page.getByTitle(/Open file browser|Datei-Browser/).click();
    await page.locator(`[data-testid="file-drawer-item"][data-filename="${goal}"]`).click({ button: "right", position: { x: 24, y: 18 } });
    await page.getByTestId("file-context-rename").click();
    await page.getByTestId("rename-mindmap-input").fill(`Neuer Name ${runId}`);
    await page.getByTestId("rename-mindmap-submit").click();

    await expect.poll(() => allCloudTitles(request)).toContain(`Neuer Name ${runId}`);
    expect(await folderFiles(page)).toEqual(folder);
    await expect(node(page, "LOKAL Ziel")).toBeVisible();
  });

  test("@t882 Cloud-Map auf einen Namen aus dem Ordner umbenannt: gespeichert wird weiter in die Cloud-Map", async ({ page }) => {
    const request = page.request;
    const goal = `e2e-t882s-nz-${runId}.md`;
    // Der Name, den die Cloud-Map beim Umbenennen bekommt, liegt schon im Ordner.
    const folder = { [`zweitname-${runId}.md`]: goalMarkdown("LOKAL") };
    await prepare(page, "renamed", folder);
    await createCloudMap(request, goal, goalMarkdown("CLOUD"));
    await page.reload();
    await openFolder(page);
    await page.getByTitle(/Open file browser|Datei-Browser/).click();
    await page.locator(`[data-testid="file-drawer-open-file"][data-filename="${goal}"]`).press("Enter");
    await expect(node(page, "CLOUD Ziel")).toBeVisible();

    await page.getByTitle(/Open file browser|Datei-Browser/).click();
    await page.locator(`[data-testid="file-drawer-item"][data-filename="${goal}"]`).click({ button: "right", position: { x: 24, y: 18 } });
    await page.getByTestId("file-context-rename").click();
    await page.getByTestId("rename-mindmap-input").fill(`Zweitname ${runId}`);
    await page.getByTestId("rename-mindmap-submit").click();
    await expect.poll(() => allCloudTitles(request)).toContain(`Zweitname ${runId}`);
    await page.keyboard.press("Escape");

    await node(page, "Ergebnis").click();
    await page.getByTestId("node-action-add-child").click();
    const input = page.locator('[data-testid="mindmap-node"] input').first();
    await input.fill(EDIT);
    await input.press("Enter");
    await expect(node(page, EDIT)).toBeVisible();
    const save = page.getByTestId("toolbar-save");
    if ((await save.count()) && (await save.isEnabled())) await save.click();

    // Zuerst der Ordner: ohne Fix landet die Eingabe dort.
    await page.waitForTimeout(1_500);
    expect(await folderFiles(page)).toEqual(folder);
    await expect.poll(async () => (await allCloudTitles(request)).includes(EDIT)).toBe(true);
    await expect(page.locator(`[data-testid="mindmap-tab"][data-filename="zweitname-${runId}.md"]`)).toHaveCount(1);
  });

  // Nur mit Datenbank und Sync gibt es das Ticket: bis es da ist, ist die Map noch in keinem Raum.
  if (process.env.PLAYWRIGHT_MAIL_OUTBOX) {
    for (const action of ["umbenennen", "löschen"] as const) {
      test(`@t882 Cloud-Map ${action}, während das Sync-Ticket noch unterwegs ist: kein später Beitritt in den Raum`, async ({ page }) => {
        const request = page.request;
        const goal = `e2e-t882s-w${action === "umbenennen" ? "u" : "l"}-${runId}.md`;
        await prepare(page, action === "umbenennen" ? "wait-rename" : "wait-delete", {});
        await createCloudMap(request, goal, goalMarkdown("CLOUD"));
        // Das erste Ticket für diese Map bleibt liegen und kommt erst an, wenn schon geändert wird:
        // genau dann trat der Client bisher bei, und der Sync-Server lehnte die Änderung ab.
        let release = () => {};
        const held = new Promise<void>((resolve) => { release = resolve; });
        let asked = false;
        await page.route("**/api/sync-ticket", async (route) => {
          if (asked || !route.request().postData()?.includes(goal)) return route.continue();
          asked = true;
          await held;
          await route.continue();
        });
        let mutated = false;
        await page.route(`**/api/mindmaps/${goal}*`, async (route) => {
          if (mutated || !["PUT", "PATCH", "DELETE"].includes(route.request().method())) return route.continue();
          mutated = true;
          release();
          // Zeit für Ticket und Beitritt, falls der alte Versuch noch gilt.
          await page.waitForTimeout(2_500);
          await route.continue();
        });
        await page.reload();
        await page.getByTitle(/Open file browser|Datei-Browser/).click();
        await page.locator(`[data-testid="file-drawer-open-file"][data-filename="${goal}"]`).press("Enter");
        await expect(node(page, "CLOUD Ziel")).toBeVisible();
        await expect.poll(() => asked).toBe(true);

        await page.getByTitle(/Open file browser|Datei-Browser/).click();
        await page.locator(`[data-testid="file-drawer-item"][data-filename="${goal}"]`).click({ button: "right", position: { x: 24, y: 18 } });
        if (action === "umbenennen") {
          await page.getByTestId("file-context-rename").click();
          await page.getByTestId("rename-mindmap-input").fill(`Wartename ${runId}`);
          await page.getByTestId("rename-mindmap-submit").click();
          await expect(page.getByTestId("rename-mindmap-input")).toHaveCount(0);
          await expect.poll(() => allCloudTitles(request)).toContain(`Wartename ${runId}`);
        } else {
          await page.getByTestId("file-context-delete").click();
          await page.getByTestId("file-context-confirm-delete").click();
          await expect
            .poll(async () => (await request.get(`/api/mindmaps/${encodeURIComponent(goal)}`, { headers: HEADERS })).status())
            .toBe(404);
        }
        expect(mutated).toBe(true);
      });
    }
  }

  test("@t882 gleicher Name und Titel im Ordner und in der Cloud: beide bekommen einen Tab", async ({ page }) => {
    const request = page.request;
    const goal = `e2e-t882s-bz-${runId}.md`;
    await prepare(page, "tabs", { [goal]: goalMarkdown("GLEICH") });
    await createCloudMap(request, goal, goalMarkdown("GLEICH"));
    await page.reload();
    await openFolder(page);
    const tabs = page.locator(`[data-testid="mindmap-tab"][data-filename="${goal}"]`);
    await page.getByTitle(/Open file browser|Datei-Browser/).click();
    await page.locator(`[data-testid="file-drawer-open-file"][data-filename="${goal}"]`).press("Enter");
    await expect(tabs).toHaveCount(1);

    await openLocal(page, goal);

    await expect(tabs).toHaveCount(2);
  });
});
