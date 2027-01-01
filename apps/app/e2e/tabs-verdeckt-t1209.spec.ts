/**
 * Ticket #1209 — Tab-Leiste bei geöffnetem lokalem Ordner nicht verdeckt, Kopfzeile nicht überbreit. Alle Fälle tragen @t1209.
 *
 * Aufbau wie im Ticket: Datenbank-Modus (Cloud-Workspace und Cloud-Dokument „Cloud Map“ aus einer Mock-API, wie in
 * sprachwahl-workspace-t1036.spec.ts) plus lokaler Ordner aus dem `showDirectoryPicker`-Mock (wie in document-tabs.spec.ts).
 * Auf dem Server wird nichts geschrieben; jeder Fall legt ein eigenes Konto an (Repo-Konvention).
 *
 * Geprüft wird die Geometrie in der Oberfläche: Tab-Leiste breiter als 0, aktiver Tab samt Schließen-Knopf ganz im sichtbaren
 * Teil des Tab-Scrollers und im Fenster, Kopfzeile nicht breiter als das Fenster, keine überlagerten Kopfzeilen-Elemente.
 * Der Klick geht über die Mitte des Tabs mit `page.mouse.click` und davor `elementFromPoint`; Playwright scrollt dabei nicht.
 */
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

const PASSWORD = "Testpass12345";
const API_ORIGIN = process.env.PLAYWRIGHT_BASE_URL ?? `http://localhost:${process.env.PLAYWRIGHT_PORT ?? "3211"}`;
const SAME_ORIGIN_HEADERS = { Origin: API_ORIGIN };

const WORKSPACE = { id: "11111111-1111-4111-8111-111111111209", name: "Mein Bereich", slug: "personal", kind: "personal" as const, role: "owner" as const };
const CLOUD_FILE = "welcome.md";
const CLOUD_TITLE = "Cloud Map";
const WIDTHS = [1024, 1280, 1366, 1440, 1920] as const;
const HEIGHT = 800;

function uniqueEmail(label: string) {
  return `e2e-t1209-${label}-${Date.now()}-${Math.random().toString(36).slice(2)}@bloommd.local`;
}

async function createAccount(request: APIRequestContext, email: string) {
  const response = await request.post("/api/auth/signup", {
    headers: SAME_ORIGIN_HEADERS,
    form: { name: "E2E T1209", email, password: PASSWORD, acceptTerms: "1", next: "/app" },
    maxRedirects: 0,
  });
  expect(response.status()).toBe(303);
}

async function login(page: Page, email: string, lang: "de" | "en") {
  // Die Anmeldeseite bleibt deutsch; die App-Sprache kommt über `?lang=` im Ziel.
  await page.goto(`/login?next=${encodeURIComponent(`/app?lang=${lang}`)}`, { waitUntil: "domcontentloaded" });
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
    window.localStorage.setItem("bloommd-theme", "light");
    window.localStorage.setItem("bloommd-locale", value);
    // Das Dev-System läuft über HTTP (kein sicherer Kontext): `crypto.randomUUID` fehlt dort.
    if (typeof window.crypto.randomUUID !== "function") {
      Object.defineProperty(window.crypto, "randomUUID", {
        configurable: true,
        value: () => {
          const bytes = window.crypto.getRandomValues(new Uint8Array(16));
          bytes[6] = (bytes[6]! & 0x0f) | 0x40;
          bytes[8] = (bytes[8]! & 0x3f) | 0x80;
          const hex = [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
          return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
        },
      });
    }
  }, locale);
}

/** Datenbank-Modus: ein Cloud-Workspace mit dem Dokument „Cloud Map“. Antworten sind gemockt. */
async function mockCloudWorkspace(page: Page) {
  await page.route("**/api/config", (route) => route.fulfill({ json: { syncUrl: "", ticketEndpoint: "" } }));
  const documentPayload = {
    filePath: CLOUD_FILE,
    frontmatter: { title: CLOUD_TITLE, id: "welcome" },
    nodes: { root: { id: "root", title: CLOUD_TITLE, level: 1, parentId: null, children: [], content: "" } },
    rootId: "root",
    storage: { mode: "database", documentId: "44444444-4444-4444-8444-444444444209", workspaceId: WORKSPACE.id, version: 1, permission: "write" },
  };
  await page.route("**/api/mindmaps**", async (route) => {
    const url = new URL(route.request().url());
    if (route.request().method() !== "GET") return route.fallback();
    if (url.pathname.endsWith("/api/mindmaps") || url.pathname.endsWith("/api/mindmaps/")) {
      await route.fulfill({
        contentType: "application/json",
        body: JSON.stringify({ files: [{ filename: CLOUD_FILE, frontmatter: documentPayload.frontmatter }], storageMode: "database", workspace: WORKSPACE }),
      });
      return;
    }
    if (url.pathname.endsWith(`/api/mindmaps/${CLOUD_FILE}`)) {
      await route.fulfill({ contentType: "application/json", body: JSON.stringify(documentPayload) });
      return;
    }
    await route.fallback();
  });
  await page.route("**/api/workspaces", async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    await route.fulfill({ contentType: "application/json", body: JSON.stringify({ workspace: WORKSPACE, workspaces: [WORKSPACE] }) });
  });
  await page.route(`**/api/workspaces/${WORKSPACE.id}/**`, async (route) => {
    await route.fulfill({ contentType: "application/json", body: JSON.stringify({ members: [], agents: [], tasks: [], events: [] }) });
  });
}

async function installBrowserWorkspaceMock(page: Page) {
  await page.addInitScript(() => {
    type Permission = "granted" | "denied";
    type TreeEntry = string | { [name: string]: TreeEntry };
    const files: Record<string, string> = {
      "overview.md": [
        "---",
        "title: Local Overview",
        "id: local-overview",
        "---",
        "",
        "# Local Overview <!-- bloommd:id=local-overview-root -->",
        "",
        "See [[chapters/intro.md]] and [[missing.md]].",
        "",
      ].join("\n"),
      "chapters/intro.md": [
        "---",
        "title: Local Intro",
        "id: local-intro",
        "---",
        "",
        "# Local Intro <!-- bloommd:id=local-intro-root -->",
        "",
        "Back to [[../overview.md]].",
        "",
      ].join("\n"),
    };
    const created: string[] = [];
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
        const direct = new Map<string, TreeEntry>();
        for (const path of Object.keys(files)) {
          if (this.prefix && !path.startsWith(`${this.prefix}/`)) continue;
          const relative = this.prefix ? path.slice(this.prefix.length + 1) : path;
          const [first, ...rest] = relative.split("/");
          if (!first) continue;
          direct.set(first, rest.length > 0 ? {} : files[path]!);
        }
        for (const [name, entry] of direct) {
          const path = this.childPath(name);
          yield [name, typeof entry === "string" ? new MockFileHandle(name, path) : new MockDirectoryHandle(name, path)];
        }
      }
      async getDirectoryHandle(name: string, options?: { create?: boolean }) {
        const path = this.childPath(name);
        if (!Object.keys(files).some((filePath) => filePath.startsWith(`${path}/`))) {
          if (!options?.create) throw new Error(`No such directory: ${path}`);
          created.push(path);
        }
        return new MockDirectoryHandle(name, path);
      }
      async getFileHandle(name: string, options?: { create?: boolean }) {
        const path = this.childPath(name);
        if (!files[path]) {
          if (!options?.create) throw new Error(`No such file: ${path}`);
          created.push(path);
          files[path] = "";
        }
        return new MockFileHandle(name, path);
      }
    }

    Object.defineProperty(window, "__bloommdWorkspaceMock", {
      value: { files, created, state },
      configurable: true,
    });
    Object.defineProperty(window, "showDirectoryPicker", {
      value: async () => new MockDirectoryHandle("Mock Workspace"),
      configurable: true,
    });
  });
}

const tabOf = (page: Page, filename: string) => page.locator(`[data-testid="mindmap-tab"][data-filename="${filename}"]`);

/** Legt `count` zusätzliche Dateien mit langen Titeln in den Ordner-Mock; vor dem Öffnen des Ordners aufrufen. */
async function seedExtraFiles(page: Page, count: number) {
  await page.evaluate((n) => {
    const mock = (window as unknown as { __bloommdWorkspaceMock: { files: Record<string, string> } }).__bloommdWorkspaceMock;
    for (let i = 1; i <= n; i += 1) {
      const slug = `extra-${i}`;
      mock.files[`${slug}.md`] = ["---", `title: Extra Notiz mit langem Titel ${i}`, `id: ${slug}`, "---", "", `# Extra Notiz mit langem Titel ${i} <!-- bloommd:id=${slug}-root -->`, ""].join("\n");
    }
  }, count);
}

async function openFolder(page: Page) {
  await page.getByTestId("open-browser-workspace").click();
  await expect(page.getByTestId("workspace-navigation-back")).toBeVisible();
}

async function openFileTab(page: Page, file: string) {
  await page.evaluate((f) => window.dispatchEvent(new CustomEvent("bloommd:open-resource", { detail: { kind: "file", file: f } })), file);
  await expect(tabOf(page, file)).toHaveAttribute("aria-selected", "true");
}

/** Cloud-Dokument, lokaler Ordner, `overview.md` über die Ansicht „Workspace“ (Karte) geöffnet. */
async function setup(page: Page, request: APIRequestContext, lang: "de" | "en", width: number, extraFiles = 0) {
  const email = uniqueEmail(`${lang}-${width}`);
  await createAccount(request, email);
  await page.setViewportSize({ width, height: HEIGHT });
  await prepare(page, lang);
  await installBrowserWorkspaceMock(page);
  await mockCloudWorkspace(page);
  await login(page, email, lang);
  await seedExtraFiles(page, extraFiles);
  await openFolder(page);
  await page.getByTestId("map-view-workspace").click();
  await expect(page.getByTestId("workspace-map")).toBeVisible();
  await page.locator(".react-flow__node").filter({ has: page.getByTestId("workspace-node-file"), hasText: "overview" }).first().dblclick({ delay: 80 });
  await expect(tabOf(page, "overview.md")).toHaveAttribute("aria-selected", "true");
  await expect(tabOf(page, CLOUD_FILE)).toHaveCount(1);
}

interface Geometry {
  windowWidth: number;
  headerScrollWidth: number;
  headerClientWidth: number;
  pageScrollWidth: number;
  tabsWidth: number;
  scroller: { left: number; right: number; scrollLeft: number; scrollWidth: number; clientWidth: number };
  tabs: Array<{ filename: string; active: boolean; left: number; right: number; closeRight: number; centerHit: boolean; closeHit: boolean }>;
  /** Paare direkt überlagerter Kopfzeilen-Elemente (data-testid oder Klassenanfang). */
  overlaps: string[];
  /** Kopfzeilen-Elemente, die rechts über das Fenster hinausragen. */
  outside: string[];
}

async function geometry(page: Page): Promise<Geometry> {
  return page.evaluate(() => {
    const header = document.querySelector("header")!;
    const tabsBox = document.querySelector('[data-testid="mindmap-tabs"]')!;
    const scroller = document.querySelector('[data-testid="mindmap-tab-scroller"]')!;
    const sr = scroller.getBoundingClientRect();
    const hit = (element: Element, x: number, y: number) => {
      const top = document.elementFromPoint(x, y);
      return Boolean(top && (top === element || element.contains(top)));
    };
    const tabs = [...document.querySelectorAll('[data-testid="mindmap-tab"]')].map((tab) => {
      const filename = (tab as HTMLElement).dataset.filename ?? "";
      const close = document.querySelector(`[data-testid="mindmap-tab-close"][data-filename="${filename}"]`)!;
      const r = tab.getBoundingClientRect();
      const c = close.getBoundingClientRect();
      return {
        filename,
        active: tab.getAttribute("aria-selected") === "true",
        left: r.left,
        right: r.right,
        closeRight: c.right,
        centerHit: hit(tab, r.left + r.width / 2, r.top + r.height / 2),
        closeHit: hit(close, c.left + c.width / 2, c.top + c.height / 2),
      };
    });
    const label = (element: Element) => (element as HTMLElement).dataset.testid ?? element.className.toString().slice(0, 40);
    const items = [...header.children]
      .map((element) => ({ element, rect: element.getBoundingClientRect(), style: getComputedStyle(element) }))
      .filter(({ rect, style }) => rect.width > 0 && rect.height > 0 && style.position !== "absolute" && style.display !== "none");
    const overlaps: string[] = [];
    for (let i = 0; i < items.length; i += 1) {
      for (let j = i + 1; j < items.length; j += 1) {
        const a = items[i]!.rect;
        const b = items[j]!.rect;
        if (a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5) overlaps.push(`${label(items[i]!.element)} × ${label(items[j]!.element)}`);
      }
    }
    return {
      windowWidth: window.innerWidth,
      headerScrollWidth: header.scrollWidth,
      headerClientWidth: header.clientWidth,
      pageScrollWidth: document.documentElement.scrollWidth,
      tabsWidth: tabsBox.getBoundingClientRect().width,
      scroller: { left: sr.left, right: sr.right, scrollLeft: scroller.scrollLeft, scrollWidth: scroller.scrollWidth, clientWidth: scroller.clientWidth },
      tabs,
      overlaps,
      outside: items.filter(({ rect }) => rect.right > window.innerWidth + 0.5).map(({ element }) => label(element)),
    };
  });
}

/** Aktiver Tab samt Schließen-Knopf ganz im sichtbaren Teil des Scrollers; Leiste nie 0 px; Kopfzeile passt ins Fenster. */
function expectHeaderFits(g: Geometry, context: string) {
  const note = `${context} ${JSON.stringify({ tabsWidth: g.tabsWidth, scroller: g.scroller, header: [g.headerScrollWidth, g.headerClientWidth, g.windowWidth] })}`;
  expect(g.tabsWidth, `Tab-Leiste breiter als 0 px: ${note}`).toBeGreaterThan(0);
  const active = g.tabs.find((tab) => tab.active);
  expect(active, `ein aktiver Tab: ${note}`).toBeDefined();
  expect(active!.left, `aktiver Tab links im Scroller: ${note}`).toBeGreaterThanOrEqual(g.scroller.left - 0.5);
  expect(active!.closeRight, `Schließen-Knopf des aktiven Tabs rechts im Scroller: ${note}`).toBeLessThanOrEqual(g.scroller.right + 0.5);
  expect(g.scroller.right, `Scroller im Fenster: ${note}`).toBeLessThanOrEqual(g.windowWidth + 0.5);
  expect(active!.centerHit, `Mitte des aktiven Tabs trifft den Tab: ${note}`).toBe(true);
  expect(active!.closeHit, `Mitte des Schließen-Knopfs trifft den Knopf: ${note}`).toBe(true);
  expect(g.headerScrollWidth, `Kopfzeile nicht breiter als das Fenster: ${note}`).toBeLessThanOrEqual(g.windowWidth);
  expect(g.pageScrollWidth, `Seite nicht breiter als das Fenster: ${note}`).toBeLessThanOrEqual(g.windowWidth);
  expect(g.outside, `Kopfzeilen-Elemente ragen nicht hinaus: ${note}`).toEqual([]);
  expect(g.overlaps, `Kopfzeilen-Elemente überlagern sich nicht: ${note}`).toEqual([]);
}

/** Klick über die Mitte des Tabs, ohne dass Playwright vorher scrollt; Prüfung wie `elementFromPoint`. */
async function clickTabCenter(page: Page, filename: string) {
  const g = await geometry(page);
  const target = g.tabs.find((tab) => tab.filename === filename);
  expect(target, `Tab ${filename} vorhanden`).toBeDefined();
  expect(target!.centerHit, `Mitte von ${filename} trifft den Tab (nicht verdeckt)`).toBe(true);
  const box = await tabOf(page, filename).boundingBox();
  await page.mouse.click(box!.x + box!.width / 2, box!.y + box!.height / 2);
}

/** Erreichbar heißt: sichtbar, ganz im Fenster und nicht von einem anderen Element verdeckt (Klick auf die Mitte trifft das Element). */
async function expectReachable(page: Page, testId: string, context: string) {
  const target = page.getByTestId(testId).first();
  await expect(target, `${testId} sichtbar (${context})`).toBeVisible();
  const box = (await target.boundingBox())!;
  const width = page.viewportSize()!.width;
  expect(box.x, `${testId} im Fenster (${context})`).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width, `${testId} im Fenster (${context})`).toBeLessThanOrEqual(width);
  const hit = await target.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    const top = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
    return Boolean(top && (top === element || element.contains(top)));
  });
  expect(hit, `${testId} nicht verdeckt (${context})`).toBe(true);
}

test.describe("Tab-Leiste mit lokalem Ordner im Datenbank-Modus @t1209", () => {
  test("K1/K2: 1280 px, Deutsch — Klick auf die Mitte wechselt die Tabs in beide Richtungen @t1209", async ({ page, request }) => {
    await setup(page, request, "de", 1280);
    await tabOf(page, CLOUD_FILE).click();
    await expect(tabOf(page, CLOUD_FILE)).toHaveAttribute("aria-selected", "true");
    expectHeaderFits(await geometry(page), "Cloud Map aktiv, 1280 de");
    const both = await geometry(page);
    expect(both.tabs.map((tab) => tab.filename).sort()).toEqual([CLOUD_FILE, "overview.md"].sort());
    for (const tab of both.tabs) expect(tab.centerHit, `${tab.filename} sichtbar und nicht verdeckt`).toBe(true);

    // K1: Klick auf die Mitte von overview.md (nicht aktiv) wechselt
    await clickTabCenter(page, "overview.md");
    await expect(tabOf(page, "overview.md")).toHaveAttribute("aria-selected", "true");

    // K2: overview.md aktiv → ganz sichtbar; Klick auf die Mitte von „Cloud Map“ wechselt zurück
    expectHeaderFits(await geometry(page), "overview.md aktiv, 1280 de");
    await clickTabCenter(page, CLOUD_FILE);
    await expect(tabOf(page, CLOUD_FILE)).toHaveAttribute("aria-selected", "true");
  });

  for (const lang of ["de", "en"] as const) {
    test(`K3/K4: aktiver Tab ganz sichtbar, Kopfzeile passt — alle Breiten, ${lang} @t1209`, async ({ page, request }) => {
      await setup(page, request, lang, WIDTHS[0]);
      for (const width of WIDTHS) {
        await page.setViewportSize({ width, height: HEIGHT });
        // overview.md aktiv
        await expect.poll(async () => (await geometry(page)).tabsWidth).toBeGreaterThan(0);
        expectHeaderFits(await geometry(page), `overview.md aktiv, ${width} ${lang}`);
        await clickTabCenter(page, CLOUD_FILE);
        await expect(tabOf(page, CLOUD_FILE)).toHaveAttribute("aria-selected", "true");
        expectHeaderFits(await geometry(page), `Cloud Map aktiv, ${width} ${lang}`);
        await clickTabCenter(page, "overview.md");
        await expect(tabOf(page, "overview.md")).toHaveAttribute("aria-selected", "true");
      }
    });
  }

  test("K5: viele Tabs — der aktive Tab wird hineingescrollt, jeder Tab ist durch Scrollen erreichbar @t1209", async ({ page, request }) => {
    await setup(page, request, "de", 1024, 6);
    for (let i = 1; i <= 6; i += 1) {
      await openFileTab(page, `extra-${i}.md`);
      expectHeaderFits(await geometry(page), `extra-${i}.md neu geöffnet, 1024`);
    }
    const crowded = await geometry(page);
    expect(crowded.scroller.scrollWidth, "die Tabs passen nicht mehr nebeneinander").toBeGreaterThan(crowded.scroller.clientWidth);
    expect(crowded.scroller.scrollLeft, "der letzte Tab wurde hineingescrollt").toBeGreaterThan(0);

    // Größenänderung: der aktive Tab bleibt sichtbar
    for (const width of [1280, 1024]) {
      await page.setViewportSize({ width, height: HEIGHT });
      await expect.poll(async () => {
        const g = await geometry(page);
        const active = g.tabs.find((tab) => tab.active)!;
        return active.left >= g.scroller.left - 0.5 && active.closeRight <= g.scroller.right + 0.5;
      }, { message: `aktiver Tab nach Größenänderung auf ${width} sichtbar` }).toBe(true);
      expectHeaderFits(await geometry(page), `nach Größenänderung auf ${width}`);
    }

    // Der erste Tab liegt links außerhalb und ist nach dem Scrollen der Leiste erreichbar
    await page.getByTestId("mindmap-tab-scroller").evaluate((element) => { element.scrollLeft = 0; });
    const first = (await geometry(page)).tabs.find((tab) => tab.filename === CLOUD_FILE)!;
    expect(first.centerHit, "Cloud Map nach dem Scrollen nach links erreichbar").toBe(true);
    await clickTabCenter(page, CLOUD_FILE);
    await expect(tabOf(page, CLOUD_FILE)).toHaveAttribute("aria-selected", "true");
    expectHeaderFits(await geometry(page), "Cloud Map nach dem Zurückscrollen aktiv");
  });

  test("K6: Neu, Export und Prüfen bleiben erreichbar — bei jeder Breite @t1209", async ({ page, request }) => {
    await setup(page, request, "de", WIDTHS[0]);
    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: HEIGHT });
      for (const testId of ["toolbar-new", "toolbar-export", "open-workspace-health"]) await expectReachable(page, testId, `${width}`);
    }
  });

  test("K7: nur der Cloud-Tab — Kopfzeile bei 1280 px passt und ist vollständig @t1209", async ({ page, request }) => {
    const email = uniqueEmail("cloud-only");
    await createAccount(request, email);
    await page.setViewportSize({ width: 1280, height: HEIGHT });
    await prepare(page, "de");
    await installBrowserWorkspaceMock(page);
    await mockCloudWorkspace(page);
    await login(page, email, "de");
    await expect(tabOf(page, CLOUD_FILE)).toHaveAttribute("aria-selected", "true");
    expectHeaderFits(await geometry(page), "nur Cloud-Tab, 1280 de");
    // Mit nur dem Cloud-Tab bleibt die Kopfzeile, wie sie war: eine Zeile von 52 px, Workspace-Chip und Werkzeugleiste ganz sichtbar
    await expect(page.getByTestId("cloud-workspace-chip")).toBeVisible();
    await expect(page.getByTestId("toolbar")).toBeVisible();
    expect((await page.getByTestId("app-header").boundingBox())!.height, "Kopfzeile bleibt einzeilig (52 px)").toBe(52);
    for (const testId of ["toolbar-new", "toolbar-export"]) await expect(page.getByTestId(testId)).toBeVisible();
  });
});
