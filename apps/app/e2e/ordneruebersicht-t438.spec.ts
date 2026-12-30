/**
 * Ticket #438 — Ordnerübersicht als Navigation erkennbar machen und zur Dateibearbeitung führen.
 * Alle Fälle tragen @t438; die Kriterien K1–K8 stehen je im Testtitel.
 *
 * Testdaten: Jeder Fall legt ein eigenes Konto an (Repo-Konvention, Konten werden nicht gelöscht) und öffnet einen
 * Ordner-Mock im Browser (`showDirectoryPicker`). Der Ordner lebt nur im Speicher der Seite und verschwindet mit ihr;
 * auf dem Server entsteht nichts. Er enthält zwei Dateien mit derselben Überschrift „Gemeinsam“:
 *
 *   alpha/notiz.md  (Titel „Alpha Notiz“)  →  ## Gemeinsam
 *   beta/notiz.md   (Titel „Beta Notiz“)   →  ## Gemeinsam
 *
 * Sprache: de, außer in dem Fall, der die englischen Texte prüft (`bloommd-locale` = en).
 */
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

const PASSWORD = "Testpass12345";
const API_ORIGIN = process.env.PLAYWRIGHT_BASE_URL ?? `http://localhost:${process.env.PLAYWRIGHT_PORT ?? "3211"}`;
const SAME_ORIGIN_HEADERS = { Origin: API_ORIGIN };

/** `headingNodeId` kodiert den Dateipfad als Segment: `alpha/notiz.md` → `alpha_2Fnotiz.md`. */
const ALPHA_ID = "alpha_2Fnotiz.md";
const BETA_ID = "beta_2Fnotiz.md";

function uniqueEmail(label: string) {
  return `e2e-t438-${label}-${Date.now()}-${Math.random().toString(36).slice(2)}@bloommd.local`;
}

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

async function prepare(page: Page, locale: "de" | "en") {
  await page.addInitScript((value) => {
    window.localStorage.setItem("bloommd_onboarding_seen", "1");
    window.localStorage.setItem("bloommd-locale", value);
  }, locale);
  // Kein Sync-Raum: Speichern geht dann nur in den lokalen Ordner.
  await page.route("**/api/config", (route) => route.fulfill({ json: { syncUrl: "", ticketEndpoint: "" } }));
  await page.addInitScript(() => {
    type Permission = "granted" | "denied";
    const doc = (title: string, text: string) =>
      ["---", `title: ${title}`, "---", "", `# ${title}`, "", "## Gemeinsam", "", text, ""].join("\n");
    const files: Record<string, string> = {
      "alpha/notiz.md": doc("Alpha Notiz", "Inhalt Alpha"),
      "beta/notiz.md": doc("Beta Notiz", "Inhalt Beta"),
    };
    const state = { readwrite: "denied" as Permission, read: "granted" as Permission };

    class MockFileHandle {
      readonly kind = "file";
      constructor(readonly name: string, private readonly path: string) {}
      async getFile() {
        const path = this.path;
        return { arrayBuffer: async () => new TextEncoder().encode(files[path] ?? "").buffer, text: async () => files[path] ?? "" };
      }
      async queryPermission(options?: { mode?: string }) {
        return options?.mode === "readwrite" ? state.readwrite : state.read;
      }
      async requestPermission(options?: { mode?: string }) {
        if (options?.mode === "readwrite") state.readwrite = "granted";
        return options?.mode === "readwrite" ? state.readwrite : state.read;
      }
      async createWritable() {
        const path = this.path;
        return {
          async write(value: string) {
            files[path] = value;
          },
          async close() {},
          async abort() {},
        };
      }
    }

    class MockDirectoryHandle {
      readonly kind = "directory";
      constructor(readonly name: string, private readonly prefix = "") {}
      async queryPermission(options?: { mode?: string }) {
        return options?.mode === "readwrite" ? state.readwrite : state.read;
      }
      async requestPermission(options?: { mode?: string }) {
        if (options?.mode === "readwrite") state.readwrite = "granted";
        return options?.mode === "readwrite" ? state.readwrite : state.read;
      }
      private childPath(name: string) {
        return this.prefix ? `${this.prefix}/${name}` : name;
      }
      async *entries(): AsyncIterable<[string, MockDirectoryHandle | MockFileHandle]> {
        const direct = new Map<string, boolean>();
        for (const path of Object.keys(files)) {
          if (this.prefix && !path.startsWith(`${this.prefix}/`)) continue;
          const relative = this.prefix ? path.slice(this.prefix.length + 1) : path;
          const [first, ...rest] = relative.split("/");
          if (first) direct.set(first, rest.length > 0);
        }
        for (const [name, isDirectory] of direct) {
          const path = this.childPath(name);
          yield [name, isDirectory ? new MockDirectoryHandle(name, path) : new MockFileHandle(name, path)];
        }
      }
      async getDirectoryHandle(name: string, options?: { create?: boolean }) {
        const path = this.childPath(name);
        if (!Object.keys(files).some((filePath) => filePath.startsWith(`${path}/`)) && !options?.create) {
          throw new Error(`No such directory: ${path}`);
        }
        return new MockDirectoryHandle(name, path);
      }
      async getFileHandle(name: string, options?: { create?: boolean }) {
        const path = this.childPath(name);
        if (files[path] === undefined) {
          if (!options?.create) throw new Error(`No such file: ${path}`);
          files[path] = "";
        }
        return new MockFileHandle(name, path);
      }
    }

    Object.defineProperty(window, "__t438Folder", { value: { files, state }, configurable: true });
    Object.defineProperty(window, "showDirectoryPicker", {
      value: async () => new MockDirectoryHandle("Mock Ordner"),
      configurable: true,
    });
  });
}

/** Inhalte des Ordner-Mocks, wie sie nach dem Speichern „auf der Platte“ stehen. */
function folderFiles(page: Page) {
  return page.evaluate(() => (window as unknown as { __t438Folder: { files: Record<string, string> } }).__t438Folder.files);
}

const nodeOf = (page: Page, kind: "folder" | "file" | "heading", label: string) =>
  page.locator(`[data-testid="mindmap-node"][data-workspace-kind="${kind}"][data-node-label="${label}"]`).first();

const headingOf = (page: Page, fileId: string) =>
  page.locator(`[data-testid="mindmap-node"][data-workspace-kind="heading"][data-node-label="Gemeinsam"][data-node-id*="${fileId}"]`);

async function startOverview(page: Page, request: APIRequestContext, locale: "de" | "en" = "de") {
  const email = uniqueEmail("start");
  await createAccount(request, email);
  await prepare(page, locale);
  await login(page, email);
  await page.getByTestId("open-browser-workspace").click();
  await expect(page.getByTestId("workspace-readonly")).toBeVisible();
  await page.getByTestId("workspace-readonly").click();
  await expect(page.getByTestId("workspace-readonly")).toHaveCount(0);
  await expect(page.getByTestId("workspace-overview-banner")).toBeVisible();
  await expect(nodeOf(page, "file", "Alpha Notiz")).toBeVisible();
}

test.describe("Ordnerübersicht als Navigation @t438", () => {
  test("K1: Modusbezeichnung und Hinweis, deutsch und englisch @t438", async ({ page, request }) => {
    await startOverview(page, request, "de");
    const banner = page.getByTestId("workspace-overview-banner");
    await expect(banner).toContainText("Ordnerübersicht");
    await expect(banner).toContainText("Öffne eine Datei, um Inhalte zu bearbeiten.");

    await page.getByTestId("toolbar-help-menu").click();
    await page.getByTestId("toolbar-locale").click();
    await expect.poll(() => page.evaluate(() => localStorage.getItem("bloommd-locale"))).toBe("en");
    await expect(banner).toContainText("Folder overview");
    await expect(banner).toContainText("Open a file to edit its contents.");
  });

  test("K2–K4: Typen unterscheidbar, Dateikarte mit Pfad und „Öffnen“ (Maus und Tastatur), kein Stift und kein Anlegen @t438", async ({ page, request }) => {
    await startOverview(page, request);

    // K2: Ordner und Markdown-Datei tragen verschiedene Typbezeichnungen; die Dateikarte nennt ihren Pfad.
    const folder = nodeOf(page, "folder", "alpha");
    const file = nodeOf(page, "file", "Alpha Notiz");
    await expect(folder).toBeVisible();
    await expect(folder.locator(".bloommd-workspace-type")).toHaveText("Ordner");
    await expect(file.locator(".bloommd-workspace-type")).toHaveText("Markdown-Datei");
    await expect(file).toContainText("alpha/notiz.md");
    await expect(folder).not.toContainText("Markdown-Datei");
    await expect(file).not.toContainText("Ordner");
    await expect(headingOf(page, ALPHA_ID)).toBeVisible();

    // K3: sichtbare Aktion „Öffnen“, sie nennt die Datei auch für Hilfstechnik.
    const open = file.getByTestId("workspace-open-file");
    await expect(open).toBeVisible();
    await expect(open).toHaveText("Öffnen");
    await expect(open).toHaveAttribute("aria-label", "Datei öffnen: alpha/notiz.md");

    // K4: Auf keinem Knoten der Übersicht gibt es einen Stift oder eine Aktion zum Anlegen von Knoten.
    const nodes = page.locator('[data-testid="mindmap-node"]');
    const count = await nodes.count();
    expect(count).toBeGreaterThanOrEqual(5);
    for (let index = 0; index < count; index++) {
      await nodes.nth(index).click();
      await expect(page.getByTestId("node-action-toolbar")).toBeVisible();
      await expect(page.getByTestId("node-action-add-child")).toHaveCount(0);
      await expect(page.getByTestId("node-action-add-sibling")).toHaveCount(0);
      // Ein Knoten der Übersicht darf höchstens eine Vorschau anbieten, keinen Stift („Node-Inhalt bearbeiten“).
      await expect(page.getByRole("button", { name: /Inhalt bearbeiten|Edit node content/i })).toHaveCount(0);
    }

    // K3 per Tastatur: Fokus auf die Karte, Enter öffnet genau diese Datei.
    await file.focus();
    await expect(file).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("map-view-document")).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("workspace-navigation-back")).toBeEnabled();
    await expect(page.getByTestId("workspace-map")).toHaveCount(0);
    await expect(page.getByRole("tab", { name: "Alpha Notiz" })).toHaveAttribute("aria-selected", "true");
    await expect(page.getByRole("tab", { name: "Beta Notiz" })).toHaveCount(0);
    await expect(page.locator('[data-testid="mindmap-node"][data-node-label="Alpha Notiz"]').first()).toBeVisible();
  });

  test("K3: „Öffnen“ per Maus öffnet genau diese Datei @t438", async ({ page, request }) => {
    await startOverview(page, request);
    await nodeOf(page, "file", "Beta Notiz").getByTestId("workspace-open-file").click();
    await expect(page.getByRole("tab", { name: "Beta Notiz" })).toHaveAttribute("aria-selected", "true");
    await expect(page.getByRole("tab", { name: "Alpha Notiz" })).toHaveCount(0);
    await expect(page.locator('[data-testid="mindmap-node"][data-node-label="Beta Notiz"]').first()).toBeVisible();
  });

  test("K5–K6: „Abschnitt bearbeiten“ öffnet die richtige Datei und den richtigen Abschnitt, Änderung nur dort @t438", async ({ page, request }) => {
    await startOverview(page, request);

    // K5: Die Überschrift „Gemeinsam“ gibt es in beiden Dateien; gewählt wird die in beta/notiz.md.
    const heading = headingOf(page, BETA_ID);
    await expect(heading).toHaveCount(1);
    await expect(headingOf(page, ALPHA_ID)).toHaveCount(1);
    await heading.click();
    const action = page.getByTestId("node-action-open-source");
    await expect(action).toHaveText("Abschnitt bearbeiten");
    await action.click();
    await expect(page.getByRole("tab", { name: "Beta Notiz" })).toHaveAttribute("aria-selected", "true");
    await expect(page.getByRole("tab", { name: "Alpha Notiz" })).toHaveCount(0);
    const section = page.locator('[data-testid="mindmap-node"][data-node-label="Gemeinsam"]').first();
    await expect(section).toBeVisible();
    await expect(section).toHaveAttribute("data-selected", "true");

    // K6: Inhalt ändern und einen Kindknoten anlegen; gespeichert wird nur beta/notiz.md.
    await section.click();
    await page.getByTestId("node-action-open-editor").click();
    const field = page.locator('.mdxeditor [contenteditable]').first();
    await expect(field).toBeVisible();
    await field.click();
    await page.keyboard.press("End");
    await page.keyboard.type(" geändert");
    await section.click();
    await page.getByTestId("node-action-add-child").click();
    const input = page.locator('[data-testid="mindmap-node"] input').first();
    await expect(input).toBeFocused();
    await input.fill("Neuer Abschnitt");
    await input.press("Enter");
    await expect(page.locator('[data-testid="mindmap-node"][data-node-label="Neuer Abschnitt"]')).toBeVisible();
    await page.getByTestId("toolbar-save").click();
    await expect.poll(async () => (await folderFiles(page))["beta/notiz.md"]).toContain("Neuer Abschnitt");
    const saved = await folderFiles(page);
    expect(saved["beta/notiz.md"]).toContain("Inhalt Beta geändert");
    expect(saved["alpha/notiz.md"]).toContain("Inhalt Alpha");
    expect(saved["alpha/notiz.md"]).not.toContain("geändert");
    expect(saved["alpha/notiz.md"]).not.toContain("Neuer Abschnitt");
  });

  test("K8: Ist ein Ordner ausgewählt, entsteht die neue Datei in genau diesem Ordner @t438", async ({ page, request }) => {
    await startOverview(page, request);
    await nodeOf(page, "folder", "beta").click();
    await expect(nodeOf(page, "folder", "beta")).toHaveAttribute("data-selected", "true");
    // Der Host der Web-App bietet das Anlegen über die Werkzeugleiste an; der Dialog beginnt im gewählten Ordner.
    await page.getByTestId("create-file").click();
    await expect(page.getByTestId("create-entry-parent")).toHaveValue("beta");
    await page.getByTestId("create-entry-name").fill("neu");
    await page.getByTestId("create-entry-submit").click();
    await expect.poll(async () => Object.keys(await folderFiles(page)).sort()).toEqual(["alpha/notiz.md", "beta/neu.md", "beta/notiz.md"]);
  });
});
