import { expect, test, type Page } from "@playwright/test";

/**
 * Ticket #328 — Akzent und Minimap unter eigenen Farbthemen (Nebenbefund aus #74; alle Fälle tragen @t328).
 *
 * Je Vorlage (Ocean, Forest, Sepia, Midnight, Graphite): Zweigknoten (Ebene 2) in der Akzentfarbe mit Schrift
 * ≥ 4,5:1 (auch im Bearbeitungsmodus), Auswahlring in der Akzentfarbe, aktiver Knopf im Perspektiven-Umschalter
 * der Karte in der Akzentfarbe mit lesbarer Schrift, Minimap-Hintergrund aus `--color-surface-raised` und
 * Minimap-Knoten in der Akzentfarbe. Ohne eigenes Thema (Standard hell und dunkel) bleibt alles wie bisher.
 *
 * Das Thema wird wie nach dem Speichern im Dialog über `bloommd-theme-custom` gesetzt (der Dialog selbst gehört zu @t74);
 * das Startskript wendet es vor dem ersten Frame an.
 *
 * Testdaten: ein Konto `e2e-t328-…@bloommd.local`; Karten werden nicht angelegt, die Knotenprüfung nutzt die vorhandene
 * Beispielkarte „TypeScript Basics“ (Ebene 2 = erster Knoten mit aria-level 2), der Umschalter den Browser-Arbeitsbereich
 * mit einer Dateiattrappe (nur lesend).
 */

const PASSWORD = "Testpass12345";
const BASE_URL = process.env.PLAYWRIGHT_BASE_URL ?? `http://localhost:${process.env.PLAYWRIGHT_PORT ?? "3211"}`;
const SAME_ORIGIN_HEADERS = { Origin: BASE_URL };
const STORAGE_KEY = "bloommd-theme-custom";
const RUN_ID = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const EMAIL = `e2e-t328-${RUN_ID}@bloommd.local`;

const PRESETS = {
  ocean: { name: "Ocean", base: "light", accent: "#0B5FA5", surface: "#F4F8FB", ink: "#12202B" },
  forest: { name: "Forest", base: "light", accent: "#2E6B34", surface: "#F5F8F3", ink: "#1B261C" },
  sepia: { name: "Sepia", base: "light", accent: "#9A3F12", surface: "#F6EFE3", ink: "#2B2118" },
  midnight: { name: "Midnight", base: "dark", accent: "#7AB2FF", surface: "#0F1626", ink: "#E6ECF7" },
  graphite: { name: "Graphite", base: "dark", accent: "#FF9F6B", surface: "#1C1C1E", ink: "#F2F2F2" },
} as const;
type PresetId = keyof typeof PRESETS;

const DEFAULT_ORANGE = "#FF6B35";
const LEVEL_2 = '[data-testid="mindmap-node"][aria-level="2"]';

test.use({ locale: "de-DE" });
test.describe.configure({ mode: "serial" });

test.beforeAll(async ({ playwright }) => {
  const api = await playwright.request.newContext({ baseURL: BASE_URL });
  const signup = await api.post("/api/auth/signup", {
    headers: SAME_ORIGIN_HEADERS,
    form: { name: "E2E T328", email: EMAIL, password: PASSWORD, acceptTerms: "1", next: "/app" },
    maxRedirects: 0,
  });
  expect(signup.status()).toBe(303);
  await api.dispose();
});

function rgb(hex: string) {
  const value = parseInt(hex.slice(1), 16);
  return `rgb(${(value >> 16) & 255}, ${(value >> 8) & 255}, ${value & 255})`;
}

function channels(color: string): [number, number, number] {
  const match = color.match(/rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)/);
  if (!match) throw new Error(`Not an rgb() colour: ${color}`);
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function luminance(color: string) {
  const [r, g, b] = channels(color).map((channel) => {
    const s = channel / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string) {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

async function login(page: Page, options: { preset?: PresetId; dark?: boolean } = {}) {
  await page.addInitScript(
    ({ key, theme, dark }) => {
      window.localStorage.setItem("bloommd_onboarding_seen", "1");
      if (theme) window.localStorage.setItem(key, JSON.stringify({ v: 1, ...theme }));
      if (dark) window.localStorage.setItem("bloommd-theme", "dark");
    },
    { key: STORAGE_KEY, theme: options.preset ? PRESETS[options.preset] : null, dark: options.dark ?? false },
  );
  await page.goto("/login?next=/app", { waitUntil: "domcontentloaded" });
  const loginForm = page.locator('form[action="/api/auth/login"]');
  await expect(loginForm).toBeVisible();
  await page.getByLabel("E-Mail", { exact: true }).fill(EMAIL);
  await page.getByLabel("Passwort").fill(PASSWORD);
  await loginForm.evaluate((form) => (form as HTMLFormElement).requestSubmit());
  await expect(page).toHaveURL((url) => url.pathname === "/app");
  await expect(page.locator("#mindmap-canvas")).toBeVisible();
}

const style = (locator: ReturnType<Page["locator"]>, props: string[]) =>
  locator.evaluate((element, names) => {
    const computed = getComputedStyle(element);
    return Object.fromEntries(names.map((name) => [name, computed.getPropertyValue(name)]));
  }, props);

async function levelTwoNode(page: Page) {
  const node = page.locator(LEVEL_2).first();
  await expect(node).toBeVisible();
  return node;
}

async function minimapColors(page: Page) {
  const minimap = page.locator(".react-flow__minimap").first();
  await expect(minimap).toBeVisible();
  const background = (await style(minimap, ["background-color"]))["background-color"] ?? "";
  const nodes = page.locator(".react-flow__minimap-node");
  await expect(nodes.first()).toBeAttached();
  const fills = await nodes.evaluateAll((elements) => elements.map((element) => getComputedStyle(element).fill));
  return { background, fills };
}

async function surfaceRaised(page: Page) {
  return page.evaluate(() => {
    const probe = document.createElement("span");
    probe.style.backgroundColor = "var(--color-surface-raised)";
    document.body.appendChild(probe);
    const value = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return value;
  });
}

for (const id of Object.keys(PRESETS) as PresetId[]) {
  const preset = PRESETS[id];

  test(`Zweigknoten, Schrift, Bearbeitung und Auswahlring folgen der Vorlage ${preset.name} @t328`, async ({ page }) => {
    await login(page, { preset: id });
    const node = await levelTwoNode(page);

    // Zweigknoten: Hintergrund = Akzent, Schrift ≥ 4,5:1.
    const resting = await style(node, ["background-color", "color", "border-top-color"]);
    expect(resting["background-color"]).toBe(rgb(preset.accent));
    expect(resting["border-top-color"]).toBe(rgb(preset.accent));
    expect(contrast(resting.color ?? "", resting["background-color"] ?? "")).toBeGreaterThanOrEqual(4.5);

    // Auswahlring (Ebene 2 und Wurzel) in der Akzentfarbe.
    await node.click();
    await expect(node).toHaveAttribute("data-selected", "true");
    expect((await style(node, ["box-shadow"]))["box-shadow"]).toContain(rgb(preset.accent));
    const root = page.locator('[data-testid="mindmap-node"][aria-level="1"]').first();
    await root.click();
    await expect(root).toHaveAttribute("data-selected", "true");
    expect((await style(root, ["box-shadow"]))["box-shadow"]).toContain(rgb(preset.accent));

    // Bearbeitungsmodus: Eingabefeld ≥ 4,5:1.
    await node.click();
    await page.keyboard.press("R");
    const input = node.locator("input");
    await expect(input).toBeVisible();
    const editing = await style(input, ["background-color", "color"]);
    expect(editing["background-color"]).not.toBe("rgba(0, 0, 0, 0)");
    expect(contrast(editing.color ?? "", editing["background-color"] ?? "")).toBeGreaterThanOrEqual(4.5);
    await input.press("Escape");
  });

  test(`Minimap folgt der Vorlage ${preset.name}: Hintergrund aus der Oberfläche, Knoten im Akzent @t328`, async ({ page }) => {
    await login(page, { preset: id });
    await levelTwoNode(page);

    const { background, fills } = await minimapColors(page);
    expect(background).toBe(await surfaceRaised(page));
    if (preset.base === "light") expect(background).not.toBe("rgb(255, 255, 255)");
    else expect(luminance(background)).toBeLessThan(0.18);
    expect(fills.length).toBeGreaterThan(0);
    for (const fill of fills) expect(fill).toBe(rgb(preset.accent));
  });
}

test("Ohne eigenes Thema (hell) bleiben Zweigknoten, Ring und Minimap wie bisher @t328", async ({ page }) => {
  await login(page);
  const node = await levelTwoNode(page);
  const resting = await style(node, ["background-color", "color"]);
  expect(resting["background-color"]).toBe(rgb(DEFAULT_ORANGE));
  expect(resting.color).toBe("rgb(255, 255, 255)");
  await node.click();
  await expect(node).toHaveAttribute("data-selected", "true");
  expect((await style(node, ["box-shadow"]))["box-shadow"]).toContain(rgb(DEFAULT_ORANGE));

  const { background, fills } = await minimapColors(page);
  expect(background).toBe("rgb(255, 255, 255)");
  for (const fill of fills) expect(fill).toBe(rgb(DEFAULT_ORANGE));
});

test("Ohne eigenes Thema (dunkel) bleiben Zweigknoten und Minimap wie bisher @t328", async ({ page }) => {
  await login(page, { dark: true });
  expect(await page.evaluate(() => document.documentElement.classList.contains("dark"))).toBe(true);
  const node = await levelTwoNode(page);
  expect((await style(node, ["background-color"]))["background-color"]).toBe(rgb(DEFAULT_ORANGE));

  const { background, fills } = await minimapColors(page);
  expect(background).toBe("rgb(26, 26, 26)");
  for (const fill of fills) expect(fill).toBe(rgb(DEFAULT_ORANGE));
});

/** Kleine Dateiattrappe für „Browser-Arbeitsbereich öffnen“ (nur lesend), damit die Arbeitsbereichskarte mit Umschalter erscheint. */
async function installWorkspaceMock(page: Page) {
  await page.addInitScript(() => {
    const files: Record<string, string> = {
      "overview.md": "---\ntitle: Local Overview\nid: local-overview\n---\n\n# Local Overview <!-- bloommd:id=local-overview-root -->\n\nSee [[chapters/intro.md]].\n",
      "chapters/intro.md": "---\ntitle: Local Intro\nid: local-intro\n---\n\n# Local Intro <!-- bloommd:id=local-intro-root -->\n\nBack to [[../overview.md]].\n",
    };
    const state = { readwrite: "denied" };
    class FileHandle {
      readonly kind = "file";
      constructor(readonly name: string, private readonly path: string) {}
      async getFile() {
        const path = this.path;
        return { arrayBuffer: async () => new TextEncoder().encode(files[path] ?? "").buffer, text: async () => files[path] ?? "" };
      }
      async queryPermission(options?: { mode?: string }) {
        return options?.mode === "readwrite" ? state.readwrite : "granted";
      }
      async requestPermission(options?: { mode?: string }) {
        if (options?.mode === "readwrite") state.readwrite = "granted";
        return options?.mode === "readwrite" ? state.readwrite : "granted";
      }
    }
    class DirectoryHandle {
      readonly kind = "directory";
      constructor(readonly name: string, private readonly prefix = "") {}
      async queryPermission(options?: { mode?: string }) {
        return options?.mode === "readwrite" ? state.readwrite : "granted";
      }
      async requestPermission(options?: { mode?: string }) {
        if (options?.mode === "readwrite") state.readwrite = "granted";
        return options?.mode === "readwrite" ? state.readwrite : "granted";
      }
      async *entries(): AsyncIterable<[string, DirectoryHandle | FileHandle]> {
        const direct = new Map<string, boolean>();
        for (const path of Object.keys(files)) {
          if (this.prefix && !path.startsWith(`${this.prefix}/`)) continue;
          const relative = this.prefix ? path.slice(this.prefix.length + 1) : path;
          const [first, ...rest] = relative.split("/");
          if (first) direct.set(first, rest.length > 0);
        }
        for (const [name, isDirectory] of direct) {
          const path = this.prefix ? `${this.prefix}/${name}` : name;
          yield [name, isDirectory ? new DirectoryHandle(name, path) : new FileHandle(name, path)];
        }
      }
      async getDirectoryHandle(name: string) {
        return new DirectoryHandle(name, this.prefix ? `${this.prefix}/${name}` : name);
      }
      async getFileHandle(name: string) {
        const path = this.prefix ? `${this.prefix}/${name}` : name;
        if (!(path in files)) throw new Error(`No such file: ${path}`);
        return new FileHandle(name, path);
      }
    }
    Object.defineProperty(window, "showDirectoryPicker", { value: async () => new DirectoryHandle("Mock Workspace"), configurable: true });
  });
}

async function openWorkspaceMap(page: Page) {
  await page.getByTestId("open-browser-workspace").click();
  await expect(page.getByTestId("workspace-readonly")).toBeVisible();
  await page.getByTestId("map-view-workspace").click();
  await expect(page.getByTestId("workspace-map")).toBeVisible();
  await expect(page.getByTestId("graph-preset-knowledge")).toBeVisible();
  await page.getByTestId("graph-preset-knowledge").click();
  await expect(page.getByTestId("graph-preset-knowledge")).toHaveAttribute("aria-pressed", "true");
}

for (const id of Object.keys(PRESETS) as PresetId[]) {
  const preset = PRESETS[id];
  test(`Perspektiven-Umschalter: aktiver Knopf trägt die Akzentfarbe der Vorlage ${preset.name}, Schrift lesbar @t328`, async ({ page }) => {
    await installWorkspaceMock(page);
    await login(page, { preset: id });
    await openWorkspaceMap(page);

    // Der Knopf hat eine CSS-Transition: erst abwarten, bis der Hintergrund den Endwert erreicht hat.
    await expect
      .poll(async () => (await style(page.getByTestId("graph-preset-knowledge"), ["background-color"]))["background-color"])
      .toBe(rgb(preset.accent));
    const active = await style(page.getByTestId("graph-preset-knowledge"), ["background-color", "color"]);
    expect(contrast(active.color ?? "", active["background-color"] ?? "")).toBeGreaterThanOrEqual(4.5);
    // Inaktive Knöpfe bleiben ungefüllt.
    const inactive = await style(page.getByTestId("graph-preset-structure"), ["background-color"]);
    expect(inactive["background-color"]).not.toBe(rgb(preset.accent));
  });
}

test("Perspektiven-Umschalter ohne eigenes Thema: aktiver Knopf bleibt Orange mit weißer Schrift @t328", async ({ page }) => {
  await installWorkspaceMock(page);
  await login(page);
  await openWorkspaceMap(page);
  await expect
    .poll(async () => (await style(page.getByTestId("graph-preset-knowledge"), ["background-color"]))["background-color"])
    .toBe(rgb(DEFAULT_ORANGE));
  await expect.poll(async () => (await style(page.getByTestId("graph-preset-knowledge"), ["color"])).color).toBe("rgb(255, 255, 255)");
});
