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
import { clientAddressHeaders } from "./fixtures/client-address";

const PASSWORD = "Testpass12345";
const API_ORIGIN = (process.env.PLAYWRIGHT_BASE_URL?.trim() || `http://localhost:${process.env.PLAYWRIGHT_PORT ?? "3211"}`).replace(/\/$/, "");
const HEADERS = { Origin: API_ORIGIN };
const runId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const runIdBase = runId;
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
  const headers = { ...HEADERS, ...clientAddressHeaders() };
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
        return { arrayBuffer: async () => new TextEncoder().encode(content).buffer, text: async () => content, lastModified: 1, size: content.length };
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

/** Messung #1461: bremst den Browser (T1461_CPU=6 heißt sechsmal langsamer), um das Zeitfenster zwischen Umbenennen und Klick zu weiten. */
async function throttleCpu(page: Page) {
  const rate = Number(process.env.T1461_CPU ?? 1);
  if (!(rate > 1)) return;
  const session = await page.context().newCDPSession(page);
  await session.send("Emulation.setCPUThrottlingRate", { rate });
}

/**
 * Messung #1461: Zeitleiste der Anfragen, Navigationen und Sockets sowie die Knoten im 250-ms-Raster nach „Kind anlegen“.
 * Sie steht nur in der Fehlermeldung, wenn das Eingabefeld ausbleibt.
 */
function recordTimeline(page: Page) {
  const t0 = Date.now();
  const lines: string[] = [];
  const mark = (what: string) => lines.push(`${String(Date.now() - t0).padStart(6)} ms  ${what}`);
  const path = (url: string) => { try { return new URL(url).pathname; } catch { return url; } };
  page.on("request", (r) => { if (r.url().includes("/api/")) mark(`-> ${r.method()} ${path(r.url())}`); });
  page.on("response", (r) => { if (r.url().includes("/api/")) mark(`<- ${r.status()} ${r.request().method()} ${path(r.url())}`); });
  page.on("websocket", (ws) => { mark(`ws offen ${ws.url().replace(/[?].*/, "")}`); ws.on("close", () => mark(`ws zu ${ws.url().replace(/[?].*/, "")}`)); });
  page.on("framenavigated", (frame) => { if (frame === page.mainFrame()) mark(`Navigation ${path(frame.url())}`); });
  page.on("console", (message) => { if (["error", "warning"].includes(message.type())) mark(`console.${message.type()}: ${message.text().slice(0, 160)}`); });
  page.on("pageerror", (error) => mark(`pageerror: ${error.message.slice(0, 160)}`));
  return { mark, text: () => lines.join("\n") };
}

/** Merkt sich Canvas und Knoten im DOM und zeichnet danach alle 250 ms auf, was sichtbar ist. */
async function startSampling(page: Page) {
  await page.evaluate(() => {
    const w = window as unknown as Record<string, unknown>;
    (document.querySelector("#mindmap-canvas") as unknown as Record<string, unknown>).__t1461 = true;
    document.querySelectorAll('[data-testid="mindmap-node"]').forEach((el) => { (el as unknown as Record<string, unknown>).__t1461 = true; });
    const samples: string[] = [];
    const t0 = Date.now();
    w.__t1461samples = samples;
    w.__t1461timer = setInterval(() => {
      const nodes = [...document.querySelectorAll('[data-testid="mindmap-node"]')];
      const canvas = document.querySelector("#mindmap-canvas") as unknown as Record<string, unknown> | null;
      samples.push(`${String(Date.now() - t0).padStart(5)} ms Knoten=${nodes.length} davon_alt=${nodes.filter((n) => (n as unknown as Record<string, unknown>).__t1461).length} Eingabefelder=${document.querySelectorAll('[data-testid="mindmap-node"] input').length} Canvas_alt=${Boolean(canvas?.__t1461)} [${nodes.map((n) => n.getAttribute("data-node-label")).join(" | ")}]`);
    }, 250);
  });
}

async function samplesText(page: Page) {
  const all = await page.evaluate(() => (window as unknown as { __t1461samples?: string[] }).__t1461samples ?? []).catch(() => [] as string[]);
  // Nur Änderungen des Zustands, ohne die Zeitangabe verglichen.
  return all.filter((line, index) => index === 0 || line.slice(11) !== all[index - 1]!.slice(11)).join("\n");
}

/** Wartet auf das Eingabefeld des neuen Knotens; bleibt es aus, steht die Messung in der Fehlermeldung. */
async function inputOfNewNode(page: Page, timeline: ReturnType<typeof recordTimeline>) {
  const input = page.locator('[data-testid="mindmap-node"] input').first();
  try {
    await input.waitFor({ state: "visible", timeout: 15_000 });
  } catch (error) {
    const report = `Kein Eingabefeld nach „Kind anlegen“.\n--- Zeitleiste ---\n${timeline.text()}\n--- Knoten im Raster ---\n${await samplesText(page)}`;
    console.log(`[t1461] ${report}`);
    throw new Error(report, { cause: error });
  }
  return input;
}

// Öffnen per Tastatur: die neu geladene Liste darf den Fokus nicht vom Eintrag wegholen (#1323).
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
    await page.locator(`[data-testid="file-drawer-open-file"][data-filename="${goal}"]`).click();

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

  test("@t838 lokale Datei offen: Umbenennen einer Cloud-Map behält ihren Bereich", async ({ page }) => {
    test.skip(!process.env.PLAYWRIGHT_MAIL_OUTBOX, "Bereiche gibt es nur mit Cloud-Workspace (Datenbank-Lauf)");
    const request = page.request;
    const local = `e2e-t882s-lo-${runId}.md`;
    const cloud = `Team – e2e-t882s-ar-${runId}.md`;
    await prepare(page, "area", { [local]: goalMarkdown("LOKAL") });
    await createCloudMap(request, cloud, goalMarkdown("CLOUD"));
    await page.reload();
    await openFolder(page);
    await openLocal(page, local);
    await expect(node(page, "LOKAL Ziel")).toBeVisible();

    await page.getByTitle(/Open file browser|Datei-Browser/).click();
    await page.locator(`[data-testid="file-drawer-item"][data-filename="${cloud}"]`).click({ button: "right", position: { x: 24, y: 18 } });
    await page.getByTestId("file-context-rename").click();
    await expect(page.getByTestId("rename-mindmap-area")).toHaveValue("Team");
    await page.getByTestId("rename-mindmap-input").fill(`Neuer Bereichsname ${runId}`);
    await page.getByTestId("rename-mindmap-submit").click();

    await expect.poll(async () => {
      const { files } = (await (await request.get("/api/mindmaps", { headers: HEADERS })).json()) as { files?: Array<{ filename: string }> };
      return (files ?? []).map((file) => file.filename).filter((name) => name.includes(runId) && name.includes("bereichsname"));
    }).toEqual([expect.stringMatching(/^Team – /)]);
  });

  test("@t838 neue Map in einem Bereich: gespeichert wird in die neue Datei", async ({ page }) => {
    test.skip(!process.env.PLAYWRIGHT_MAIL_OUTBOX, "Bereiche gibt es nur mit Cloud-Workspace (Datenbank-Lauf)");
    const request = page.request;
    const source = `Team – e2e-t882s-nb-${runId}.md`;
    await prepare(page, "newarea", {});
    await createCloudMap(request, source, goalMarkdown("CLOUD"));
    await page.reload();
    await page.getByTitle(/Open file browser|Datei-Browser/).click();
    await page.locator(`[data-testid="file-drawer-open-file"][data-filename="${source}"]`).click();
    await expect(node(page, "CLOUD Ziel")).toBeVisible();
    const sourceBefore = await cloudTitles(request, source);

    await page.getByTestId("toolbar-new-in-area").click();
    await page.getByRole("menuitem", { name: "Team", exact: true }).click();
    await expect(node(page, "CLOUD Ziel")).toBeHidden();
    const root = page.locator('[data-testid="mindmap-node"]').first();
    await expect(root).toHaveAttribute("aria-selected", "true");
    // Die Toolbar wählt die Wurzel 100 ms nach dem Anlegen noch einmal aus (auch auf main); ein früherer Klick
    // verlöre das Eingabefeld. Das Ereignis hat keinen sichtbaren Zustand, auf den man warten kann.
    await page.waitForTimeout(1_000);
    await root.click();
    await page.getByTestId("node-action-add-child").click();
    const input = page.locator('[data-testid="mindmap-node"] input').first();
    await input.fill(EDIT);
    await input.press("Enter");
    await expect(node(page, EDIT)).toBeVisible();
    const save = page.getByTestId("toolbar-save");
    if (await save.isEnabled()) await save.click();

    const created = async () => {
      const { files } = (await (await request.get("/api/mindmaps", { headers: HEADERS })).json()) as { files?: Array<{ filename: string }> };
      return (files ?? []).map((file) => file.filename).filter((name) => name.startsWith("Team – mindmap-"));
    };
    await expect.poll(created).toHaveLength(1);
    const [newFile] = await created();
    await expect.poll(() => cloudTitles(request, newFile!)).toContain(EDIT);
    expect(await cloudTitles(request, source)).toEqual(sourceBefore);
  });

  test("@t838 abgelehntes Umbenennen: der alte Titel bleibt auch ohne erneute Sync-Verbindung", async ({ page }) => {
    test.skip(!process.env.PLAYWRIGHT_MAIL_OUTBOX, "Sync-Raum gibt es nur mit Cloud-Workspace (Datenbank-Lauf)");
    const request = page.request;
    const source = `Team – e2e-t882s-rf-${runId}.md`;
    await prepare(page, "refused", {});
    await createCloudMap(request, source, goalMarkdown("CLOUD"));
    await createCloudMap(request, `Team – e2e-t882s-taken-${runId}.md`, goalMarkdown("BELEGT"));
    await page.reload();
    await page.getByTitle(/Open file browser|Datei-Browser/).click();
    await page.locator(`[data-testid="file-drawer-open-file"][data-filename="${source}"]`).click();
    await expect(node(page, "CLOUD Ziel")).toBeVisible();
    // Nur ein verbundener Raum speichert den neuen Titel selbst; vorher schriebe ihn die App.
    await expect(page.getByTestId("sync-status")).toContainText(/Synced|Synchronisiert/);
    // Wie ein Neuladen direkt nach der Ablehnung: das Zurücknehmen auf der Zeichenfläche erreicht den Server nicht.
    await page.route("**/api/sync-ticket**", (route) => route.abort());

    await page.getByTitle(/Open file browser|Datei-Browser/).click();
    await page.locator(`[data-testid="file-drawer-item"][data-filename="${source}"]`).click({ button: "right", position: { x: 24, y: 18 } });
    await page.getByTestId("file-context-rename").click();
    await page.getByTestId("rename-mindmap-input").fill(`e2e-t882s-taken-${runId}`);
    const refused = page.waitForResponse((response) => response.request().method() === "PATCH" && response.url().includes("/api/mindmaps/"));
    await page.getByTestId("rename-mindmap-submit").click();
    expect((await refused).ok()).toBe(false);

    await expect.poll(() => cloudTitles(request, source)).toContain("CLOUD Ziel");
    await expect(node(page, "CLOUD Ziel")).toBeVisible();
  });

  test("@t838 abgelehntes Umbenennen mit zweitem Client im Raum: der alte Titel bleibt überall", async ({ page }) => {
    test.skip(!process.env.PLAYWRIGHT_MAIL_OUTBOX, "Sync-Raum gibt es nur mit Cloud-Workspace (Datenbank-Lauf)");
    const request = page.request;
    const source = `Team – e2e-t882s-zq-${runId}.md`;
    await prepare(page, "second", {});
    await createCloudMap(request, source, goalMarkdown("CLOUD"));
    await createCloudMap(request, `Team – e2e-t882s-zt-${runId}.md`, goalMarkdown("BELEGT"));
    const open = async (tab: Page) => {
      await tab.reload();
      await tab.getByTitle(/Open file browser|Datei-Browser/).click();
      await tab.locator(`[data-testid="file-drawer-open-file"][data-filename="${source}"]`).click();
      await expect(node(tab, "CLOUD Ziel")).toBeVisible();
      await expect(tab.getByTestId("sync-status")).toContainText(/Synced|Synchronisiert/);
    };
    const second = await page.context().newPage();
    // Die Bestätigung zum Umbenennen erreicht den ersten Client nicht mehr (langsames Netz): es wartet dann
    // in der Offline-Warteschlange und kommt beim Wiedereintritt ohne die Rücknahme zurück.
    let holdBackServer = () => {};
    await page.routeWebSocket((url) => !url.pathname.startsWith("/_next"), (socket) => {
      const server = socket.connectToServer();
      let held = false;
      server.onMessage((message) => {
        if (!held) socket.send(message);
      });
      holdBackServer = () => (held = true);
    });
    await second.goto("/app", { waitUntil: "domcontentloaded" });
    await open(page);
    await open(second);
    const addChild = async (text: string) => {
      await node(second, "Ergebnis").click();
      await second.getByTestId("node-action-add-child").click();
      const input = second.locator('[data-testid="mindmap-node"] input').first();
      await input.fill(text);
      await input.press("Enter");
    };

    await page.getByTitle(/Open file browser|Datei-Browser/).click();
    await page.locator(`[data-testid="file-drawer-item"][data-filename="${source}"]`).click({ button: "right", position: { x: 24, y: 18 } });
    await page.getByTestId("file-context-rename").click();
    await page.getByTestId("rename-mindmap-input").fill(`e2e-t882s-zt-${runId}`);
    await addChild("B vorher");
    const refused = page.waitForResponse((response) => response.request().method() === "PATCH" && response.url().includes("/api/mindmaps/"));
    holdBackServer();
    await page.getByTestId("rename-mindmap-submit").click();
    // Der zweite Client schreibt, während der erste nicht im Raum ist.
    await addChild("B dabei");
    expect((await refused).ok()).toBe(false);

    // Kein sichtbarer Zustand meldet, dass die Räume zusammengeführt und gespeichert sind.
    await page.waitForTimeout(5_000);
    for (const tab of [page, second]) await expect(node(tab, "CLOUD Ziel")).toBeVisible({ timeout: 5_000 });
    await expect.poll(() => cloudTitles(request, source), { timeout: 10_000 }).toEqual(expect.arrayContaining(["CLOUD Ziel", "B vorher", "B dabei"]));
    for (const tab of [page, second]) await open(tab);
    expect(await cloudTitles(request, source)).toEqual(expect.arrayContaining(["CLOUD Ziel", "B vorher", "B dabei"]));
  });

  test("@t882 Cloud-Map auf einen Namen aus dem Ordner umbenannt: gespeichert wird weiter in die Cloud-Map", async ({ page }, testInfo) => {
    const request = page.request;
    // Mit --repeat-each braucht jeder Durchlauf eigene Namen und eine eigene Anmeldung.
    const runId = `${runIdBase}-${testInfo.repeatEachIndex}`;
    const timeline = recordTimeline(page);
    const goal = `e2e-t882s-nz-${runId}.md`;
    // Der Name, den die Cloud-Map beim Umbenennen bekommt, liegt schon im Ordner.
    const folder = { [`zweitname-${runId}.md`]: goalMarkdown("LOKAL") };
    await prepare(page, `renamed-${testInfo.repeatEachIndex}`, folder);
    await throttleCpu(page);
    await createCloudMap(request, goal, goalMarkdown("CLOUD"));
    await page.reload();
    await openFolder(page);
    await page.getByTitle(/Open file browser|Datei-Browser/).click();
    await page.locator(`[data-testid="file-drawer-open-file"][data-filename="${goal}"]`).click();
    await expect(node(page, "CLOUD Ziel")).toBeVisible();

    await page.getByTitle(/Open file browser|Datei-Browser/).click();
    await page.locator(`[data-testid="file-drawer-item"][data-filename="${goal}"]`).click({ button: "right", position: { x: 24, y: 18 } });
    await page.getByTestId("file-context-rename").click();
    await page.getByTestId("rename-mindmap-input").fill(`Zweitname ${runId}`);
    timeline.mark("Umbenennen abgeschickt");
    await page.getByTestId("rename-mindmap-submit").click();
    await expect.poll(() => allCloudTitles(request)).toContain(`Zweitname ${runId}`);
    timeline.mark(`Cloud-Liste kennt den neuen Namen (Dialog noch offen: ${await page.getByTestId("rename-mindmap-input").isVisible()})`);
    await page.keyboard.press("Escape");

    timeline.mark("Klick auf Ergebnis");
    await node(page, "Ergebnis").click();
    await startSampling(page);
    timeline.mark("Klick auf Kind anlegen");
    await page.getByTestId("node-action-add-child").click();
    const input = await inputOfNewNode(page, timeline);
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

  // #1461: nach dem Umbenennen einer Cloud-Map öffnet „Kind anlegen“ ein Eingabefeld, und die Eingabe bleibt erhalten.
  test("@t1461 Cloud-Map umbenannt: „Kind anlegen“ öffnet ein Eingabefeld, die Eingabe bleibt erhalten", async ({ page }, testInfo) => {
    const request = page.request;
    const runId = `${runIdBase}-${testInfo.repeatEachIndex}`;
    const timeline = recordTimeline(page);
    const goal = `e2e-t1461-${runId}.md`;
    await prepare(page, `t1461-${testInfo.repeatEachIndex}`, {});
    await throttleCpu(page);
    await createCloudMap(request, goal, goalMarkdown("CLOUD"));
    await page.reload();
    await page.getByTitle(/Open file browser|Datei-Browser/).click();
    await page.locator(`[data-testid="file-drawer-open-file"][data-filename="${goal}"]`).click();
    await expect(node(page, "CLOUD Ziel")).toBeVisible();

    await page.getByTitle(/Open file browser|Datei-Browser/).click();
    await page.locator(`[data-testid="file-drawer-item"][data-filename="${goal}"]`).click({ button: "right", position: { x: 24, y: 18 } });
    await page.getByTestId("file-context-rename").click();
    await page.getByTestId("rename-mindmap-input").fill(`Eins ${runId}`);
    timeline.mark("Umbenennen abgeschickt");
    await page.getByTestId("rename-mindmap-submit").click();
    await expect.poll(() => allCloudTitles(request)).toContain(`Eins ${runId}`);
    timeline.mark(`Cloud-Liste kennt den neuen Namen (Dialog noch offen: ${await page.getByTestId("rename-mindmap-input").isVisible()})`);
    await page.keyboard.press("Escape");

    timeline.mark("Klick auf Ergebnis");
    await node(page, "Ergebnis").click();
    await startSampling(page);
    timeline.mark("Klick auf Kind anlegen");
    await page.getByTestId("node-action-add-child").click();
    const input = await inputOfNewNode(page, timeline);
    await input.fill(EDIT);
    await input.press("Enter");
    await expect(node(page, EDIT)).toBeVisible();
    // Der neue Knoten bleibt stehen, auch wenn der Client danach noch etwas nachlädt.
    await page.waitForTimeout(2_000);
    await expect(node(page, EDIT)).toBeVisible();
    await expect.poll(async () => (await allCloudTitles(request)).includes(EDIT)).toBe(true);
  });

  // Messung #1461: dasselbe wie @t1461, aber Sync-Ticket oder WebSocket kommen nach dem Umbenennen 5 s später.
  for (const delayed of ["Sync-Ticket", "WebSocket"] as const) {
    test(`@t1461 Experiment: nach dem Umbenennen kommt ${delayed} 5 s später`, async ({ page }, testInfo) => {
      const request = page.request;
      const runId = `${runIdBase}-x${delayed[0]}${testInfo.repeatEachIndex}`;
      const timeline = recordTimeline(page);
      const goal = `e2e-t1461x-${runId}.md`;
      let renamed = false;
      page.on("response", (response) => {
        if (response.request().method() === "PATCH" && response.url().includes("/api/mindmaps/")) { renamed = true; timeline.mark("PATCH beantwortet, ab hier verzögert"); }
      });
      if (delayed === "Sync-Ticket") {
        await page.route("**/api/sync-ticket", async (route) => {
          if (renamed) await new Promise((resolve) => setTimeout(resolve, 5_000));
          await route.continue();
        });
      } else {
        await page.routeWebSocket(/:4599\//, (ws) => {
          const server = ws.connectToServer();
          ws.onMessage((message) => server.send(message));
          ws.onClose((code, reason) => void server.close({ code, reason }));
          server.onMessage((message) => { if (renamed) setTimeout(() => ws.send(message), 5_000); else ws.send(message); });
          server.onClose((code, reason) => void ws.close({ code, reason }));
        });
      }
      await prepare(page, `t1461x-${delayed[0]}${testInfo.repeatEachIndex}`, {});
      await createCloudMap(request, goal, goalMarkdown("CLOUD"));
      await page.reload();
      await page.getByTitle(/Open file browser|Datei-Browser/).click();
      await page.locator(`[data-testid="file-drawer-open-file"][data-filename="${goal}"]`).click();
      await expect(node(page, "CLOUD Ziel")).toBeVisible();

      await page.getByTitle(/Open file browser|Datei-Browser/).click();
      await page.locator(`[data-testid="file-drawer-item"][data-filename="${goal}"]`).click({ button: "right", position: { x: 24, y: 18 } });
      await page.getByTestId("file-context-rename").click();
      await page.getByTestId("rename-mindmap-input").fill(`Eins ${runId}`);
      timeline.mark("Umbenennen abgeschickt");
      await page.getByTestId("rename-mindmap-submit").click();
      await expect.poll(() => allCloudTitles(request)).toContain(`Eins ${runId}`);
      timeline.mark(`Cloud-Liste kennt den neuen Namen (Dialog noch offen: ${await page.getByTestId("rename-mindmap-input").isVisible()})`);
      await page.keyboard.press("Escape");
      timeline.mark("Klick auf Ergebnis");
      await node(page, "Ergebnis").click();
      await startSampling(page);
      timeline.mark("Klick auf Kind anlegen");
      await page.getByTestId("node-action-add-child").click();
      const input = await inputOfNewNode(page, timeline);
      await input.fill(EDIT);
      await input.press("Enter");
      await expect(node(page, EDIT)).toBeVisible();
      await page.waitForTimeout(7_000);
      await expect(node(page, EDIT)).toBeVisible();
      await expect.poll(async () => (await allCloudTitles(request)).includes(EDIT)).toBe(true);
    });
  }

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
        await page.locator(`[data-testid="file-drawer-open-file"][data-filename="${goal}"]`).click();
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

    /**
     * Die Map steht in „verbindet“ (ihr WebSocket wird nie an den Server gereicht) oder ist verbunden, und das Trennen
     * bleibt liegen, bis `release()` kommt. So kann mitten im Ändern die Notiz gewechselt werden.
     */
    async function twoMapsWithHeldDisconnect(page: Page, caseId: string, room: "verbindet" | "verbunden" = "verbindet") {
      const request = page.request;
      const goal = `e2e-t882s-${caseId}-z-${runId}.md`;
      const other = `e2e-t882s-${caseId}-a-${runId}.md`;
      await prepare(page, caseId, {});
      await createCloudMap(request, goal, goalMarkdown("CLOUD"));
      await createCloudMap(request, other, goalMarkdown("ANDERE"));
      // Die Versionsprüfung darf nicht zufällig schützen. „verbunden“: beide Dateien haben dieselbe
      // Version. „verbindet“: die andere ist eine Version voraus, weil der Wechsel die Ziel-Map noch speichert.
      const saves = [[goal, "CLOUD"], [other, "ANDERE"]];
      if (room === "verbindet") saves.push([other, "ANDERE"]);
      for (const [filename, who] of saves) {
        const current = (await (await request.get(`/api/mindmaps/${filename}`, { headers: HEADERS })).json()) as { storage: { version: number } };
        const saved = await request.put(`/api/mindmaps/${filename}`, {
          headers: HEADERS,
          data: { markdown: goalMarkdown(who).replace("## Ergebnis", "## Ergebnis\n\n## Zweiter Stand"), expectedVersion: current.storage.version },
        });
        expect(saved.ok()).toBe(true);
      }
      // Die Raum-URL nennt die Dokument-ID, nicht den Dateinamen.
      const roomId = ((await (await request.get(`/api/mindmaps/${goal}`, { headers: HEADERS })).json()) as { storage: { documentId: string } }).storage.documentId;
      // „verbindet“: die Verbindung zum Raum bleibt stumm, der Client erfährt nie, dass sie offen ist.
      // (`routeWebSocket` taugt hier nicht: die nachgebildete Verbindung gilt sofort als verbunden.)
      if (room === "verbindet") {
        await page.addInitScript((id) => {
          for (const name of ["onopen", "onmessage"] as const) {
            const property = Object.getOwnPropertyDescriptor(WebSocket.prototype, name)!;
            Object.defineProperty(WebSocket.prototype, name, {
              ...property,
              set(this: WebSocket, handler: unknown) {
                property.set!.call(this, this.url.includes(id) ? null : handler);
              },
            });
          }
        }, roomId);
      }
      await page.reload();
      const open = async (filename: string, who: string) => {
        await page.getByTitle(/Open file browser|Datei-Browser/).click();
        await page.locator(`[data-testid="file-drawer-open-file"][data-filename="${filename}"]`).click();
        await expect(node(page, `${who} Ziel`)).toBeVisible();
      };
      await open(other, "ANDERE");
      const connecting = page
        .waitForEvent("websocket", { predicate: (socket) => socket.url().includes(roomId), timeout: 30_000 })
        .then(() => true, () => false);
      await open(goal, "CLOUD");
      // Ohne Socket gibt es kein Trennen, das sich zurückhalten ließe: dann hier abbrechen, nicht später bei `held` (#1453).
      expect(await connecting, `Kein WebSocket zum Sync-Raum ${roomId} der Map ${goal} innerhalb von 30 s`).toBe(true);
      if (room === "verbunden") {
        await expect(page.getByTestId("sync-status"), `Sync-Raum der Map ${goal} ist verbunden`).toContainText(/Synced|Synchronisiert/);
        await page.waitForTimeout(3_000);
      }
      // Die Verbindung wird sofort geschlossen (der Server erfährt es wie sonst auch). Zurückgehalten
      // wird nur, worauf `disconnectAndWait` wartet: das Schließ-Ereignis und der Ersatz-Timeout von 1 s.
      await page.evaluate((name) => {
        const realClose = WebSocket.prototype.close;
        const realListen = WebSocket.prototype.addEventListener;
        const realTimeout = window.setTimeout;
        const held: Array<() => void> = [];
        let closes = 0;
        WebSocket.prototype.close = function (this: WebSocket, ...args: Parameters<WebSocket["close"]>) {
          if (this.url.includes(name)) closes += 1;
          realClose.apply(this, args);
        };
        WebSocket.prototype.addEventListener = function (this: WebSocket, type: string, listener: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions) {
          const delayed = type === "close" && typeof listener === "function" && this.url.includes(name)
            ? (event: Event) => { held.push(() => listener.call(this, event)); }
            : listener;
          realListen.call(this, type, delayed, options);
        };
        window.setTimeout = ((handler: () => void, ms?: number) => {
          if (ms !== 1_000) return realTimeout(handler, ms);
          held.push(handler);
          return 0;
        }) as typeof window.setTimeout;
        Object.assign(window, {
          __heldCount: () => closes,
          __release: () => {
            WebSocket.prototype.close = realClose;
            WebSocket.prototype.addEventListener = realListen;
            window.setTimeout = realTimeout;
            held.splice(0).forEach((run) => run());
          },
        });
      }, roomId);
      const held = () => expect.poll(() => page.evaluate(() => (window as unknown as { __heldCount: () => number }).__heldCount())).toBeGreaterThan(0);
      const release = () => page.evaluate(() => (window as unknown as { __release: () => void }).__release());
      // `dispatchEvent` wechselt auch dann, wenn ein Dialog über der Tab-Leiste liegt.
      const switchToOther = async () => {
        await page.locator(`[data-testid="mindmap-tab"][data-filename="${other}"]`).dispatchEvent("click");
        await expect(node(page, "ANDERE Ziel")).toBeVisible();
      };
      return { request, goal, other, held, release, switchToOther };
    }

    /** Öffnet den Versionsverlauf und wählt den ältesten Stand. */
    const openRestore = async (page: Page) => {
      await page.getByTestId("toolbar-history").click();
      await page.getByTestId("note-history-restore").last().click();
    };
    const confirmRestore = (page: Page) => page.getByTestId("note-history-confirm-restore").click();

    /** Dateiliste oder Verlauf können noch offen sein. */
    const closeOverlays = async (page: Page) => {
      const historyClose = page.getByTestId("note-history-close");
      if (await historyClose.isVisible()) await historyClose.click();
      const viewport = page.viewportSize()!;
      if (await page.getByTestId("file-drawer").isVisible()) await page.mouse.click(viewport.width - 20, viewport.height / 2);
    };

    const addChild = async (page: Page, title: string) => {
      await closeOverlays(page);
      await node(page, "Ergebnis").click();
      await page.getByTestId("node-action-add-child").click();
      const input = page.locator('[data-testid="mindmap-node"] input').first();
      await input.fill(title);
      await input.press("Enter");
      await expect(node(page, title)).toBeVisible();
      const save = page.getByTestId("toolbar-save");
      if ((await save.count()) && (await save.isEnabled())) await save.click();
    };

    test("@t882 Umbenennen, während die Notiz gewechselt wird: beide Dateien behalten ihren Inhalt", async ({ page }) => {
      const { request, goal, other, held, release, switchToOther } = await twoMapsWithHeldDisconnect(page, "switch-rename");
      const title = `Wechselname ${runId}`;
      const renamed = page.waitForResponse((response) => response.request().method() === "PATCH" && response.url().includes(goal));
      await node(page, "CLOUD Ziel").dblclick();
      const input = page.locator('[data-testid="mindmap-node"] input').first();
      await input.fill(title);
      await input.press("Enter");
      await held();
      await switchToOther();
      await release();
      expect((await renamed).ok()).toBe(true);
      const newName = ((await (await renamed).json()) as { newFilename: string }).newFilename;

      await page.waitForTimeout(2_000);
      const moved = await cloudTitles(request, newName);
      expect(moved).toContain(title);
      expect(moved).toContain("Zweiter Stand");
      expect(moved).not.toContain("ANDERE Ziel");
      expect(await cloudTitles(request, other)).toContain("ANDERE Ziel");
      await addChild(page, EDIT);
      await expect.poll(() => cloudTitles(request, other)).toContain(EDIT);
      expect(await cloudTitles(request, newName)).not.toContain(EDIT);
    });

    test("@t882 Löschen, während die Notiz gewechselt wird: die gewechselte Notiz bleibt offen", async ({ page }) => {
      const { request, goal, other, held, release, switchToOther } = await twoMapsWithHeldDisconnect(page, "switch-delete", "verbunden");
      await page.getByTitle(/Open file browser|Datei-Browser/).click();
      await page.locator(`[data-testid="file-drawer-item"][data-filename="${goal}"]`).click({ button: "right", position: { x: 24, y: 18 } });
      await page.getByTestId("file-context-delete").click();
      const deleted = page.waitForResponse((response) => response.request().method() === "DELETE" && response.url().includes(goal));
      // Die Antwort kommt erst nach dem Wechsel, damit der alte Stand sichtbar nachläuft.
      await page.getByTestId("file-context-confirm-delete").click();
      await held();
      await switchToOther();
      await closeOverlays(page);
      await node(page, "Ergebnis").click();
      await expect(node(page, "Ergebnis")).toHaveAttribute("aria-selected", "true");
      await release();
      expect((await deleted).ok()).toBe(true);
      await page.waitForTimeout(2_000);
      // Die offene Notiz wurde weder geschlossen noch neu geladen.
      await expect(node(page, "ANDERE Ziel")).toBeVisible();
      await expect(node(page, "Ergebnis")).toHaveAttribute("aria-selected", "true");
      await addChild(page, EDIT);
      await expect.poll(() => cloudTitles(request, other)).toContain(EDIT);
      expect((await request.get(`/api/mindmaps/${goal}`, { headers: HEADERS })).status()).toBe(404);
    });

    test("@t882 Wiederherstellen, während die Notiz gewechselt wird: beide Dateien behalten ihren Inhalt", async ({ page }) => {
      const { request, goal, other, held, release, switchToOther } = await twoMapsWithHeldDisconnect(page, "switch-restore", "verbunden");
      const before = await cloudTitles(request, other);
      await openRestore(page);
      const restored = page.waitForResponse((response) => response.request().method() === "POST" && response.url().includes("/history"));
      let sent = false;
      page.on("request", (entry) => { if (entry.method() === "POST" && entry.url().includes("/history")) sent = true; });
      await confirmRestore(page);
      await held();
      await switchToOther();
      // Der Wechsel lag wirklich vor dem Wiederherstellen.
      expect(sent).toBe(false);
      await release();
      const response = await restored;
      expect(response.url()).toContain(goal);
      expect(response.ok()).toBe(true);
      await page.waitForTimeout(2_000);
      await expect(node(page, "ANDERE Ziel")).toBeVisible();
      expect(await cloudTitles(request, other)).toEqual(before);
      expect(await cloudTitles(request, goal)).not.toContain("Zweiter Stand");
      await addChild(page, EDIT);
      await expect.poll(() => cloudTitles(request, other)).toContain(EDIT);
      expect(await cloudTitles(request, goal)).not.toContain(EDIT);
    });

    test("@t882 Wiederhergestellt, aber Laden scheitert: die Map wird neu verbunden", async ({ page }) => {
      const request = page.request;
      const goal = `e2e-t882s-reload-${runId}.md`;
      await prepare(page, "reload", {});
      await createCloudMap(request, goal, goalMarkdown("CLOUD"));
      const current = (await (await request.get(`/api/mindmaps/${goal}`, { headers: HEADERS })).json()) as { storage: { version: number } };
      expect((await request.put(`/api/mindmaps/${goal}`, {
        headers: HEADERS,
        data: { markdown: goalMarkdown("CLOUD").replace("## Ergebnis", "## Ergebnis\n\n## Zweiter Stand"), expectedVersion: current.storage.version },
      })).ok()).toBe(true);
      let tickets = 0;
      await page.route("**/api/sync-ticket", (route) => {
        if (route.request().postData()?.includes(goal)) tickets += 1;
        return route.continue();
      });
      await page.reload();
      await page.getByTitle(/Open file browser|Datei-Browser/).click();
      await page.locator(`[data-testid="file-drawer-open-file"][data-filename="${goal}"]`).click();
      await expect(node(page, "Zweiter Stand")).toBeVisible();
      await expect.poll(() => tickets).toBeGreaterThan(0);
      await openRestore(page);
      let failed = false;
      await page.route(`**/api/mindmaps/${goal}*`, (route) => {
        if (failed || route.request().method() !== "GET") return route.continue();
        failed = true;
        return route.fulfill({ status: 500, body: "{}" });
      });
      const before = tickets;
      await confirmRestore(page);
      await expect.poll(() => failed).toBe(true);
      await expect.poll(() => tickets, { timeout: 15_000 }).toBeGreaterThan(before);
      // Das neue Verbinden darf den wiederhergestellten Stand nicht zurückdrehen.
      await page.waitForTimeout(3_000);
      expect(await cloudTitles(request, goal)).not.toContain("Zweiter Stand");
    });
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
    await page.locator(`[data-testid="file-drawer-open-file"][data-filename="${goal}"]`).click();
    await expect(tabs).toHaveCount(1);

    await openLocal(page, goal);

    await expect(tabs).toHaveCount(2);
  });
});
