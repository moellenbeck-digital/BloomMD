/**
 * Ticket #882 — „Neue Mindmap“, Import und Vorlage wechseln das Speicherziel mit: die zuvor offene Datei bleibt erhalten.
 *
 * Geprüft wird die Schreibwirkung an den Dateien des Servers (lokaler Server: Bytes auf der Platte; entferntes
 * Testsystem: Markdown über die API) und im lokalen Ordner (In-Memory-Mock von `showDirectoryPicker`).
 * Mit verbundenem Sync-Raum schickt „Speichern“ kein PUT (der Sync-Server speichert): dann zählt der gespeicherte Inhalt.
 */
import { readFileSync, readdirSync, rmSync } from "node:fs";
import path from "node:path";
import { expect, test, type APIRequestContext, type Page, type Response } from "@playwright/test";

const PASSWORD = "Testpass12345";
const API_ORIGIN = (process.env.PLAYWRIGHT_BASE_URL?.trim() || `http://localhost:${process.env.PLAYWRIGHT_PORT ?? "3211"}`).replace(/\/$/, "");
const HEADERS = { Origin: API_ORIGIN };
const runId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const UNSAVED = "Offene Aenderung in A";
const LATER = "Spaeter in der neuen Map";
/** Its own text per case: the server data folder is shared by all cases of a run. */
const laterText = () => `${LATER} ${Math.random().toString(36).slice(2, 6)}`;
/** Longer than the sync server's persist debounce, so that a late write would have landed. */
const SYNC_SETTLE_MS = 6_000;
const FAILED = /konnte nicht angelegt werden|Could not create the mind map/;

function markdown(title: string) {
  const now = new Date().toISOString();
  return ["---", `title: ${title}`, `id: ${title.replace(/[^a-z0-9]/gi, "-")}-${runId}`, `created: "${now}"`, `updated: "${now}"`, "---", "", `# ${title}`, "", "## Plan", "", "Inhalt von A", ""].join("\n");
}

/** A remote system keeps its files out of reach: read them over the API instead of from this disk. */
const REMOTE = !["localhost", "127.0.0.1"].includes(new URL(API_ORIGIN).hostname);

/** Names the app gives a new map ("Neu", Vorlage); the file of this run has no `runId` in it, its content tells it apart. */
const GENERATED_NAME = /(^|\/)(mindmap|research)-\d+\.md$/;
/** A file this run made: its name carries `runId`, or it is a generated name. Everything else on the server (wiki, other runs) is not read. */
const isOwnFile = (filename: string) => filename.includes(runId) || GENERATED_NAME.test(filename);

/** Every Markdown file of this run below the local server data folder, by path. */
function diskFiles(marker: string): Map<string, string> {
  const root = path.resolve(process.env.BLOOMMD_DIR || "data");
  const found = new Map<string, string>();
  for (const entry of readdirSync(root, { recursive: true, encoding: "utf8" })) {
    if (!entry.endsWith(".md") || entry.includes("backups") || !entry.includes(marker)) continue;
    found.set(entry, readFileSync(path.join(root, entry), "utf8"));
  }
  return found;
}

/** The server's Markdown files of this run whose name contains `marker`, by name (#1488: files of others are not read). */
async function serverFiles(request: APIRequestContext, marker: string): Promise<Map<string, string>> {
  if (!REMOTE) return diskFiles(marker);
  const list = await request.get("/api/mindmaps", { headers: HEADERS });
  expect(list.ok(), `list: ${list.status()}`).toBe(true);
  const { files } = (await list.json()) as { files: { filename: string }[] };
  const found = new Map<string, string>();
  for (const { filename } of files) {
    if (!filename.includes(marker) || !isOwnFile(filename)) continue;
    // Like the app: the whole name is one path segment (`[filename]`), so a "/" is `%2F`.
    const response = await request.get(`/api/mindmaps/${encodeURIComponent(filename)}?format=markdown`, { headers: HEADERS });
    // A generated name may also belong to another run and be unreadable for this user: only the content tells, so skip it.
    if (!response.ok() && !filename.includes(runId)) continue;
    expect(response.ok(), `read ${filename}: ${response.status()}`).toBe(true);
    found.set(filename, await response.text());
  }
  return found;
}
const fileNamed = async (request: APIRequestContext, filename: string) => [...(await serverFiles(request, filename)).values()][0] ?? "";
const namesContaining = async (request: APIRequestContext, text: string) =>
  [...(await serverFiles(request, ""))].filter(([, content]) => content.includes(text)).map(([name]) => name);
const withoutUpdated = (content: string) => content.replace(/^updated:.*$/m, "");
/** Locally byte for byte; a sync server may write the same map again with a new `updated` time. */
const comparable = (content: string) => (REMOTE ? withoutUpdated(content) : content);

// Im Dateimodus liegen die Maps unter apps/app/data: nur die Dateien dieses Laufs wieder löschen.
let filesBefore = new Set<string>();
test.beforeAll(() => { if (!REMOTE) filesBefore = new Set(diskFiles("").keys()); });
test.afterAll(() => {
  if (REMOTE) return;
  const root = path.resolve(process.env.BLOOMMD_DIR || "data");
  for (const entry of diskFiles("").keys()) {
    if (isOwnFile(entry) && !filesBefore.has(entry)) rmSync(path.join(root, entry), { force: true });
  }
});

async function prepare(page: Page, request: APIRequestContext, caseId: string, folder: Record<string, string> = {}) {
  const email = `e2e-t882n-${caseId}-${runId}@bloommd.local`;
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
  await page.goto("/login?next=/app", { waitUntil: "domcontentloaded" });
  await page.getByLabel("E-Mail", { exact: true }).fill(email);
  await page.getByLabel("Passwort").fill(PASSWORD);
  await page.locator('form[action="/api/auth/login"]').evaluate((form) => (form as HTMLFormElement).requestSubmit());
  await expect(page.locator("#mindmap-canvas")).toBeVisible();
}

const node = (page: Page, title: string) => page.locator(`[data-testid="mindmap-node"][data-node-label="${title}"]`).first();

async function addChild(page: Page, parent: string, title: string) {
  await page.locator(parent).first().click();
  await page.getByTestId("node-action-add-child").click();
  const input = page.locator('[data-testid="mindmap-node"] input').first();
  await input.fill(title);
  await input.press("Enter");
  await expect(node(page, title)).toBeVisible();
}
const nodeSelector = (title: string) => `[data-testid="mindmap-node"][data-node-label="${title}"]`;

async function openA(page: Page, request: APIRequestContext, filename: string) {
  const response = await request.post("/api/mindmaps", { headers: HEADERS, data: { filename, markdown: markdown("Alpha") } });
  expect(response.ok(), `create ${filename}: ${response.status()}`).toBe(true);
  await page.reload();
  await page.getByTitle(/Open file browser|Datei-Browser/).click();
  await page.locator(`[data-testid="file-drawer-open-file"][data-filename="${filename}"]`).press("Enter");
  await expect(node(page, "Alpha")).toBeVisible();
}

type Action = { id: string; run: (page: Page, importName: string) => Promise<void> };
const importFile = (extension: string, body: string) => async (page: Page, importName: string) => {
  await page.locator('[data-testid="toolbar"] input[type="file"]').setInputFiles({
    name: `${importName}${extension}`,
    mimeType: extension === ".md" ? "text/markdown" : "text/xml",
    buffer: Buffer.from(body),
  });
};
const ACTIONS: Action[] = [
  { id: "neu", run: (page) => page.getByTestId("toolbar-new").click() },
  { id: "md", run: importFile(".md", "# Importiert\n\n## Zweig\n") },
  { id: "opml", run: importFile(".opml", '<?xml version="1.0"?><opml version="2.0"><head><title>Gliederung</title></head><body><outline text="Aus OPML"/></body></opml>') },
  {
    id: "vorlage",
    run: async (page) => {
      await page.keyboard.press("ControlOrMeta+k");
      await page.getByTestId("command-palette-item-action").filter({ hasText: /Recherche|research/i }).first().click();
    },
  },
];

/** The map that is shown is no longer A. */
async function expectLeftA(page: Page) {
  await expect(node(page, "Alpha")).toHaveCount(0);
  await expect(page.locator('[data-testid="mindmap-node"]').first()).toBeVisible();
  // „Neue Mindmap“ selects the new root 100 ms after switching; typing earlier would lose the name field.
  await page.waitForTimeout(300);
}

/** Saved means: a successful PUT, or a connected sync room that persists without one. */
async function save(page: Page) {
  let written = false;
  const onResponse = (response: Response) => {
    if (response.request().method() === "PUT" && response.url().includes("/api/mindmaps/") && response.ok()) written = true;
  };
  page.on("response", onResponse);
  const synced = page.getByTestId("sync-status").filter({ hasText: /Synchronisiert|Synced/ });
  await page.getByTestId("toolbar-save").click();
  await expect.poll(async () => written || (await synced.count()) > 0).toBe(true);
  page.off("response", onResponse);
  // Without a PUT nothing tells when the sync server has written: give it time before files are compared.
  if (!written) await page.waitForTimeout(SYNC_SETTLE_MS);
}

/** What was typed is stored on the server and shown again after a reload. */
async function expectStoredAfterReload(page: Page, request: APIRequestContext, text: string, filename?: string) {
  await expect.poll(async () => (await namesContaining(request, text)).filter((name) => !filename || name.endsWith(filename)).length).toBeGreaterThan(0);
  const stored = filename ?? path.basename((await namesContaining(request, text))[0]);
  await page.reload();
  await page.getByTitle(/Open file browser|Datei-Browser/).click();
  await page.locator(`[data-testid="file-drawer-open-file"][data-filename="${stored}"]`).press("Enter");
  await expect(node(page, text)).toBeVisible();
}

test.describe("Speicherziel nach Neu, Import und Vorlage (#882)", () => {
  test.setTimeout(120_000);

  for (const action of ACTIONS) {
    test(`@t882 ${action.id}: speichern lässt A bytegleich`, async ({ page, request }) => {
      const a = `t882n-${action.id}-a-${runId}.md`;
      await prepare(page, request, `${action.id}-a`);
      await openA(page, request, a);
      const before = await fileNamed(request, a);
      expect(before).toContain("Inhalt von A");

      await action.run(page, `t882n-${action.id}-frisch-${runId}`);
      await expectLeftA(page);
      await save(page);

      expect(comparable(await fileNamed(request, a))).toBe(comparable(before));
    });

    test(`@t882 @t1488 ${action.id}: offene Änderung bleibt in A, Name schon vergeben`, async ({ page, request }) => {
      const stem = `t882n-${action.id}-b-${runId}`;
      const a = `${stem}.md`;
      await prepare(page, request, `${action.id}-b`);
      await openA(page, request, a);
      await addChild(page, nodeSelector("Plan"), UNSAVED);

      // Imports carry A's own file name.
      await action.run(page, stem);
      await expectLeftA(page);
      await expect(node(page, UNSAVED)).toHaveCount(0);
      await expect.poll(() => fileNamed(request, a)).toContain(UNSAVED);
      const settled = await fileNamed(request, a);
      expect(settled).toContain("Inhalt von A");

      const later = laterText();
      await addChild(page, '[data-testid="mindmap-node"]', later);
      await save(page);

      // A new file (with a suffix where the name was taken) holds what was typed afterwards; A stays as it was.
      await expectStoredAfterReload(page, request, later);
      expect(comparable(await fileNamed(request, a))).toBe(comparable(settled));
    });

    test(`@t882 ${action.id}: Anlegen schlägt fehl, A bleibt offen und unversehrt`, async ({ page, request }) => {
      const a = `t882n-${action.id}-f-${runId}.md`;
      await prepare(page, request, `${action.id}-f`);
      await openA(page, request, a);
      const before = await fileNamed(request, a);
      expect(before).toContain("Inhalt von A");
      await page.route(/\/api\/mindmaps(\?.*)?$/, (route) =>
        route.request().method() === "POST" ? route.fulfill({ status: 500, json: { error: "boom" } }) : route.fallback());

      await action.run(page, `t882n-${action.id}-frisch-f-${runId}`);
      await expect(page.getByText(FAILED).first()).toBeVisible();
      await expect(node(page, "Alpha")).toBeVisible();
      await save(page);

      expect(withoutUpdated(await fileNamed(request, a))).toBe(withoutUpdated(before));
    });
  }

  test("@t882 Datei aus dem lokalen Ordner offen, gleicher Name auf dem Server: beide bleiben erhalten", async ({ page, request }) => {
    const a = `t882n-ordner-${runId}.md`;
    const folder = { [a]: markdown("Alpha") };
    await prepare(page, request, "ordner", folder);
    const response = await request.post("/api/mindmaps", { headers: HEADERS, data: { filename: a, markdown: markdown("Server") } });
    expect(response.ok()).toBe(true);
    const before = await fileNamed(request, a);
    await page.reload();
    await page.getByTestId("open-browser-workspace").click();
    await expect(page.getByRole("combobox", { name: "Local workspace file" })).toBeVisible();
    await page.evaluate((file) => window.dispatchEvent(new CustomEvent("bloommd:open-resource", { detail: { kind: "portal", file } })), a);
    await expect(node(page, "Alpha")).toBeVisible();

    await page.getByTestId("toolbar-new").click();
    await expectLeftA(page);
    await save(page);

    expect(comparable(await fileNamed(request, a))).toBe(comparable(before));
    expect(await page.evaluate(() => (window as unknown as { __folder: Record<string, string> }).__folder)).toEqual(folder);
  });

  test("@t882 @t1488 Import mit dem Namen einer Datei im lokalen Ordner: die Ordner-Datei bleibt unberührt", async ({ page, request }) => {
    const stem = `t882n-import-ordner-${runId}`;
    const a = `${stem}.md`;
    const folder = { [a]: markdown("Alpha") };
    await prepare(page, request, "import-ordner", folder);
    await page.getByTestId("open-browser-workspace").click();
    await expect(page.getByRole("combobox", { name: "Local workspace file" })).toBeVisible();
    await page.evaluate((file) => window.dispatchEvent(new CustomEvent("bloommd:open-resource", { detail: { kind: "portal", file } })), a);
    await expect(node(page, "Alpha")).toBeVisible();

    await importFile(".md", markdown("Import"))(page, stem);
    await expect(node(page, "Alpha")).toHaveCount(0);
    const later = laterText();
    await addChild(page, '[data-testid="mindmap-node"]', later);
    await save(page);

    expect(await page.evaluate(() => (window as unknown as { __folder: Record<string, string> }).__folder)).toEqual(folder);
    await expectStoredAfterReload(page, request, later, a);
  });
});
