/**
 * Ticket #882 — nach einem Klick auf eine Relation oder Map-Link-Karte in eine andere Map schreibt „Speichern“ in genau diese Map.
 *
 * Geprüft wird die Schreibwirkung: Inhalt der Cloud-Maps (API) und des lokalen Ordners (In-Memory-Mock von
 * `showDirectoryPicker`), auch bei gleichen Dateinamen in Cloud und Ordner.
 */
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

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

async function prepare(page: Page, request: APIRequestContext, caseId: string, folder: Record<string, string>) {
  const email = `e2e-t882s-${caseId}-${runId}@bloommd.local`;
  const signup = await request.post("/api/auth/signup", {
    headers: HEADERS,
    form: { name: "E2E Test", email, password: PASSWORD, acceptTerms: "1", next: "/app" },
    maxRedirects: 0,
  });
  expect(signup.status()).toBe(303);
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
  await page.goto("/login?next=/app", { waitUntil: "domcontentloaded" });
  await page.getByLabel("E-Mail", { exact: true }).fill(email);
  await page.getByLabel("Passwort").fill(PASSWORD);
  await page.locator('form[action="/api/auth/login"]').evaluate((form) => (form as HTMLFormElement).requestSubmit());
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

  test("@t882 ohne lokalen Ordner: Klick auf eine Relation, geschrieben wird die Zielmap", async ({ page, request }) => {
    const source = `e2e-t882s-rq-${runId}.md`;
    const goal = `e2e-t882s-rz-${runId}.md`;
    await prepare(page, request, "relation", {});
    await createCloudMap(request, goal, goalMarkdown("CLOUD"));
    await createCloudMap(request, source, sourceMarkdown("CLOUD", goal, `${goal}#${await cloudNodeId(request, goal, "Ergebnis")}`));
    await page.reload();
    await openCloudMap(page, source);

    await clickEditAndSave(page, "node-cross-map-relation");

    await expect.poll(() => cloudTitles(request, goal)).toContain(EDIT);
    expect(await cloudTitles(request, source)).not.toContain(EDIT);
  });

  test("@t882 Cloud-Map offen, gleicher Name im Ordner: geschrieben wird die Cloud-Map", async ({ page, request }) => {
    const source = `e2e-t882s-cq-${runId}.md`;
    const goal = `e2e-t882s-cz-${runId}.md`;
    const folder = { [goal]: goalMarkdown("LOKAL") };
    await prepare(page, request, "cloud", folder);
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

  test("@t882 lokale Datei offen, gleiche Namen in der Cloud: geschrieben wird die lokale Zieldatei", async ({ page, request }) => {
    const source = `e2e-t882s-lq-${runId}.md`;
    const goal = `e2e-t882s-lz-${runId}.md`;
    const folder = { [source]: sourceMarkdown("LOKAL", goal), [goal]: goalMarkdown("LOKAL") };
    await prepare(page, request, "local", folder);
    await createCloudMap(request, goal, goalMarkdown("CLOUD"));
    await createCloudMap(request, source, sourceMarkdown("CLOUD", goal));
    await page.reload();
    await page.getByTestId("open-browser-workspace").click();
    await expect(page.getByRole("combobox", { name: "Local workspace file" })).toBeVisible();
    await page.evaluate((file) => window.dispatchEvent(new CustomEvent("bloommd:open-resource", { detail: { kind: "portal", file } })), source);
    await expect(node(page, "LOKAL Quelle")).toBeVisible();

    await clickEditAndSave(page, "map-link-resource");

    await expect.poll(async () => (await folderFiles(page))[goal]).toContain(EDIT);
    expect((await folderFiles(page))[source]).toBe(folder[source]);
    await expect(node(page, "LOKAL Ziel")).toBeVisible();
    expect(await cloudTitles(request, source)).not.toContain(EDIT);
    expect(await cloudTitles(request, goal)).not.toContain(EDIT);
  });
});
