/**
 * Ticket #439 — Fokus und initialer Bildausschnitt nach Dateiwechsel und Knotenerstellung (Testmarke @t439).
 * Prüft den Stand von `main` (Owner-Fix `255c646`, `useInitialCanvasViewport`) an der Oberfläche der Web-App;
 * die Komponentenebene deckt `packages/ui/src/hooks/useInitialCanvasViewport.test.tsx` ab.
 *
 * Abgrenzung zu `initial-fit-t812.spec.ts`: #812 prüft eine Map aus dem Dateibrowser (alle Knoten im Bild, Hinzufügen
 * und Umbenennen verschieben nichts). Hier geht es um den Wechsel aus der Ordnerübersicht in eine Datei, die Lage der
 * Karte unter der Toolbar, den Tastaturfokus des Rename-Felds und die Rückkehr zur Übersicht.
 *
 * Kriterien (je ein eigener Fall, im Titel genannt):
 * - K1: Datei aus der Ordnerübersicht öffnen → Karte vollständig und ungefähr mittig im sichtbaren Canvas unter der
 *   Toolbar, ohne großen Leerraum darüber.
 * - K2: Neu angelegte Datei ist nach dem Öffnen ebenso ausgerichtet; das Titel-/Rename-Feld hat sofort den Fokus.
 * - K3: Tab (Kind), tippen, Enter (Name fertig), Enter (Geschwister): das Rename-Feld jedes neuen Knotens hat sofort den
 *   Fokus, getippter Text landet im neuen Knoten. Tab und Enter im selben Browser-Task: genau ein neuer Knoten, kein
 *   Feld — Enter schließt dann den Namen des neuen Knotens ab (#1262, #1410).
 * - K4: Titel ändern, Inhalt per Alt+Enter und zurück: der Ausschnitt wird nicht neu ausgerichtet, die Pfeilnavigation
 *   funktioniert danach sofort.
 * - K5: Zurück zur Ordnerübersicht stellt deren vorherigen Ausschnitt wieder her; Zurück/Vorwärts erhält die Auswahl.
 *
 * Web-Verhalten, das die Fälle voraussetzen: „Zurück“ aus einer Datei führt im Web zur Workspace-Karte (Graph der
 * Ordner und Dateien, `workspace-map`), nicht zur Übersicht mit Banner; „Vorwärts“ öffnet die Datei erneut. K2 und K5
 * sind je in zwei Fälle geteilt (Ausrichtung/Fokus, Ausschnitt/Auswahl), damit jedes Teilergebnis einzeln sichtbar ist.
 *
 * Nicht prüfbar in diesem Lauf: Desktop-App und Mobile/Obsidian — der Auftrag nennt nur die Web-App.
 *
 * Testdaten: Jeder Fall legt ein eigenes Konto an (Repo-Konvention) und öffnet einen Ordner-Mock im Browser
 * (`showDirectoryPicker`); der Ordner lebt nur im Speicher der Seite, auf dem Server entsteht nichts.
 *
 *   alpha/lang.md  (Titel „Lange Karte“, 4 Abschnitte mit je 2 Unterabschnitten, 13 Knoten)
 *   beta/kurz.md   (Titel „Kurze Karte“, 2 Abschnitte)
 *
 * Die Fälle warten nur auf Bedingungen (`expect.poll`, `toBeVisible`): kein festes Warten.
 */
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

const PASSWORD = "Testpass12345";
const API_ORIGIN = (process.env.PLAYWRIGHT_BASE_URL?.trim() || `http://localhost:${process.env.PLAYWRIGHT_PORT ?? "3211"}`).replace(/\/$/, "");
const SAME_ORIGIN_HEADERS = { Origin: API_ORIGIN };

const LANG_TITLE = "Lange Karte";
const LANG_NODE_COUNT = 1 + 4 + 4 * 2;
const KURZ_TITLE = "Kurze Karte";

/** Wie nah die Karte an der Mitte liegen muss und wie viel mehr Leerraum oben als unten noch „ungefähr mittig“ ist. */
const CENTER_TOLERANCE = 0.15;

function uniqueEmail(label: string) {
  return `e2e-t439-${label}-${Date.now()}-${Math.random().toString(36).slice(2)}@bloommd.local`;
}

let addressCounter = 0;
function uniqueAddress() {
  addressCounter += 1;
  return `10.${Math.floor(Math.random() * 250) + 1}.${Math.floor(addressCounter / 250) % 250}.${(addressCounter % 250) + 1}`;
}

async function createAccount(request: APIRequestContext, email: string) {
  const response = await request.post("/api/auth/signup", {
    // Eigene Absenderadresse je Konto: Wiederholungsläufe (`--repeat-each`) laufen sonst in das Anmelde-Limit je Adresse.
    headers: { ...SAME_ORIGIN_HEADERS, "X-Forwarded-For": uniqueAddress() },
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

async function prepare(page: Page) {
  await page.addInitScript(() => {
    window.localStorage.setItem("bloommd_onboarding_seen", "1");
    window.localStorage.setItem("bloommd-locale", "de");
  });
  // Kein Sync-Raum: Speichern geht dann nur in den lokalen Ordner.
  await page.route("**/api/config", (route) => route.fulfill({ json: { syncUrl: "", ticketEndpoint: "" } }));
  await page.addInitScript(
    ({ langTitle, kurzTitle }) => {
      type Permission = "granted" | "denied";
      const doc = (title: string, sections: Array<[string, string[]]>) =>
        [
          "---",
          `title: ${title}`,
          "---",
          "",
          `# ${title}`,
          "",
          ...sections.flatMap(([heading, subs]) => [`## ${heading}`, "", ...subs.flatMap((sub) => [`### ${sub}`, ""])]),
        ].join("\n");
      const files: Record<string, string> = {
        "alpha/lang.md": doc(langTitle, [
          ["Eins", ["Eins A", "Eins B"]],
          ["Zwei", ["Zwei A", "Zwei B"]],
          ["Drei", ["Drei A", "Drei B"]],
          ["Vier", ["Vier A", "Vier B"]],
        ]),
        "beta/kurz.md": doc(kurzTitle, [["Links", []], ["Rechts", []]]),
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

      Object.defineProperty(window, "__t439Folder", { value: { files, state }, configurable: true });
      Object.defineProperty(window, "showDirectoryPicker", {
        value: async () => new MockDirectoryHandle("Mock Ordner"),
        configurable: true,
      });
    },
    { langTitle: LANG_TITLE, kurzTitle: KURZ_TITLE },
  );
}

const nodeOf = (page: Page, kind: "folder" | "file" | "heading", label: string) =>
  page.locator(`[data-testid="mindmap-node"][data-workspace-kind="${kind}"][data-node-label="${label}"]`).first();

/** Knoten der geöffneten Datei (in der Dateiansicht tragen sie keine `data-workspace-kind`). */
const mapNode = (page: Page, label: string) => page.locator(`[data-testid="mindmap-node"][data-node-label="${label}"]`).first();

/** Das Rename-Feld eines Knotens: das einzige `input` innerhalb der Knoten. */
const renameInput = (page: Page) => page.locator('[data-testid="mindmap-node"] input');

async function startOverview(page: Page, request: APIRequestContext) {
  const email = uniqueEmail("start");
  await createAccount(request, email);
  await prepare(page);
  await login(page, email);
  await page.getByTestId("open-browser-workspace").click();
  await expect(page.getByTestId("workspace-readonly")).toBeVisible();
  await page.getByTestId("workspace-readonly").click();
  await expect(page.getByTestId("workspace-readonly")).toHaveCount(0);
  await expect(page.getByTestId("workspace-overview-banner")).toBeVisible();
  await expect(nodeOf(page, "file", LANG_TITLE)).toBeVisible();
}

async function openLang(page: Page) {
  await nodeOf(page, "file", LANG_TITLE).getByTestId("workspace-open-file").click();
  await expect(page.getByRole("tab", { name: LANG_TITLE })).toHaveAttribute("aria-selected", "true");
  await expect(mapNode(page, LANG_TITLE)).toBeVisible();
}

/** Viewport-Transform von React Flow, z. B. `translate(12px, 34px) scale(0.8)`. */
async function readViewport(page: Page) {
  const transform = await page.locator(".react-flow__viewport").evaluate((element) => (element as HTMLElement).style.transform);
  const match = /translate\((-?[\d.]+)px,\s*(-?[\d.]+)px\)\s*scale\(([\d.]+)\)/.exec(transform);
  expect(match, `Transform lesbar: "${transform}"`).not.toBeNull();
  return { transform, x: Number(match![1]), y: Number(match![2]), scale: Number(match![3]) };
}

type Rect = { left: number; top: number; right: number; bottom: number };

interface Layout {
  pane: Rect;
  toolbarBottom: number;
  total: number;
  bounds: Rect | null;
  outside: string[];
}

/** Lage aller gerenderten Knoten relativ zum sichtbaren Canvas-Bereich (React-Flow-Fläche unter Banner und Toolbar). */
async function readLayout(page: Page): Promise<Layout> {
  return page.evaluate(() => {
    const pane = document.querySelector("#mindmap-canvas .react-flow")!.getBoundingClientRect();
    const toolbar = document.querySelector('[data-testid="view-mode-toggle"]')?.getBoundingClientRect();
    const outside: string[] = [];
    let bounds: Rect | null = null;
    const nodes = document.querySelectorAll<HTMLElement>('[data-testid="mindmap-node"]');
    for (const node of nodes) {
      const rect = node.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) continue;
      const within = rect.left >= pane.left - 0.5 && rect.top >= pane.top - 0.5 && rect.right <= pane.right + 0.5 && rect.bottom <= pane.bottom + 0.5;
      if (!within) outside.push(`${node.dataset.nodeLabel ?? "?"} (${rect.left.toFixed(0)},${rect.top.toFixed(0)} ${rect.width.toFixed(0)}x${rect.height.toFixed(0)})`);
      bounds = bounds
        ? { left: Math.min(bounds.left, rect.left), top: Math.min(bounds.top, rect.top), right: Math.max(bounds.right, rect.right), bottom: Math.max(bounds.bottom, rect.bottom) }
        : { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom };
    }
    return {
      pane: { left: pane.left, top: pane.top, right: pane.right, bottom: pane.bottom },
      toolbarBottom: toolbar?.bottom ?? pane.top,
      total: nodes.length,
      bounds,
      outside,
    };
  });
}

/**
 * Liefert „stable“, wenn Viewport-Transform und Knotenlage über zwei aufeinanderfolgende Frames unverändert sind
 * (Bedingung der Seite, keine Zeit); sonst „moving“.
 */
async function sampleSettled(page: Page, scope: string): Promise<"stable" | "moving"> {
  return page.evaluate(
    (selector) =>
      new Promise<"stable" | "moving">((resolve) => {
        const read = () => {
          const viewport = document.querySelector<HTMLElement>(`${selector} .react-flow__viewport`)?.style.transform ?? "";
          const nodes = Array.from(document.querySelectorAll<HTMLElement>(`${selector} [data-testid="mindmap-node"], ${selector} .react-flow__node`))
            .map((node) => {
              const rect = node.getBoundingClientRect();
              return [rect.left, rect.top, rect.right, rect.bottom].map((value) => value.toFixed(1)).join(",");
            })
            .join(";");
          return `${viewport}|${nodes}`;
        };
        const before = read();
        requestAnimationFrame(() => requestAnimationFrame(() => resolve(read() === before ? "stable" : "moving")));
      }),
    scope,
  );
}

/**
 * Wartet, bis das erste Einpassen der geöffneten Datei angewendet ist und sich danach nichts mehr bewegt.
 *
 * Ohne diese Bedingung genügt „alle Knoten im Bild“ schon, solange noch der Ausschnitt der vorherigen Ansicht
 * steht (Messung: ca. 140 ms lang, Karte dann um bis zu 0,166 der Breite aus der Mitte). Das Produkt meldet das
 * angewendete Einpassen am Canvas (`data-viewport-fitted`); der Rest ist das Nachwachsen von Knoten (Rename-Feld).
 */
async function waitForInitialFit(page: Page) {
  await expect(page.locator("#mindmap-canvas"), "erstes Einpassen der Datei angewendet").toHaveAttribute("data-viewport-fitted", "true");
  await expect.poll(() => sampleSettled(page, "#mindmap-canvas"), { message: "Ausschnitt und Knotenlage ruhen" }).toBe("stable");
}

/**
 * Wartet, bis das erste Einpassen abgeschlossen ist (asynchron: Layout, Messung, `fitView`), und prüft dann die Lage:
 * alle Knoten ganz im Bild, unter der Toolbar, ungefähr mittig, kein großer Leerraum oberhalb.
 */
async function expectFittedBelowToolbar(page: Page, expectedNodes: number) {
  await waitForInitialFit(page);
  await expect
    .poll(
      async () => {
        const layout = await readLayout(page);
        return { total: layout.total, outside: layout.outside.length };
      },
      { message: `alle ${expectedNodes} Knoten vollständig im sichtbaren Canvas` },
    )
    .toEqual({ total: expectedNodes, outside: 0 });

  const layout = await readLayout(page);
  expect(layout.bounds, "Karte hat sichtbare Knoten").not.toBeNull();
  const { pane, bounds, toolbarBottom } = layout;
  const box = bounds!;
  const width = pane.right - pane.left;
  const height = pane.bottom - pane.top;

  expect(box.top, "Karte beginnt unterhalb der Toolbar").toBeGreaterThanOrEqual(toolbarBottom - 0.5);
  const centerX = (box.left + box.right) / 2;
  const centerY = (box.top + box.bottom) / 2;
  expect(Math.abs(centerX - (pane.left + width / 2)) / width, "Karte horizontal ungefähr mittig").toBeLessThanOrEqual(CENTER_TOLERANCE);
  expect(Math.abs(centerY - (pane.top + height / 2)) / height, "Karte vertikal ungefähr mittig").toBeLessThanOrEqual(CENTER_TOLERANCE);
  const gapTop = box.top - pane.top;
  const gapBottom = pane.bottom - box.bottom;
  expect(gapTop - gapBottom, "kein großer Leerraum über der Karte (oben nicht deutlich mehr Platz als unten)").toBeLessThanOrEqual(height * CENTER_TOLERANCE);
}

/** Protokolliert jede Änderung des Viewport-Transforms, bis `stopViewportRecorder` aufgerufen wird. */
async function startViewportRecorder(page: Page) {
  await page.locator(".react-flow__viewport").evaluate((element) => {
    const win = window as unknown as { __t439?: { seen: string[]; observer: MutationObserver } };
    win.__t439?.observer.disconnect();
    const seen: string[] = [];
    const observer = new MutationObserver(() => seen.push((element as HTMLElement).style.transform));
    observer.observe(element, { attributes: true, attributeFilter: ["style"] });
    win.__t439 = { seen, observer };
  });
}

/** Wartet zwei gerenderte Frames ab (Bedingung der Seite, keine Zeit) und liefert alle Transforms seit dem Start. */
async function stopViewportRecorder(page: Page): Promise<string[]> {
  return page.evaluate(async () => {
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    const win = window as unknown as { __t439: { seen: string[]; observer: MutationObserver } };
    win.__t439.seen.push(...win.__t439.observer.takeRecords().map(() => document.querySelector<HTMLElement>(".react-flow__viewport")!.style.transform));
    win.__t439.observer.disconnect();
    return win.__t439.seen;
  });
}

const isSelected = (page: Page, label: string) => mapNode(page, label).getAttribute("data-selected");

test.describe("Fokus und initialer Bildausschnitt @t439", () => {
  test("K1: Datei aus der Ordnerübersicht öffnen — Karte vollständig und ungefähr mittig unter der Toolbar @t439", async ({ page, request }) => {
    await startOverview(page, request);
    await openLang(page);
    await expectFittedBelowToolbar(page, LANG_NODE_COUNT);
  });

  test("K1 (zweite Datei): Kurze Karte aus der Ordnerübersicht öffnen — ebenso ausgerichtet @t439", async ({ page, request }) => {
    await startOverview(page, request);
    await nodeOf(page, "file", KURZ_TITLE).getByTestId("workspace-open-file").click();
    await expect(page.getByRole("tab", { name: KURZ_TITLE })).toHaveAttribute("aria-selected", "true");
    await expectFittedBelowToolbar(page, 1 + 2);
  });

  async function createFreshFile(page: Page, request: APIRequestContext) {
    await startOverview(page, request);
    await nodeOf(page, "folder", "beta").click();
    await page.getByTestId("create-file").click();
    await expect(page.getByTestId("create-entry-parent")).toHaveValue("beta");
    await page.getByTestId("create-entry-name").fill("frisch");
    await page.getByTestId("create-entry-submit").click();
    await expect(page.getByRole("tab", { name: "frisch" })).toHaveAttribute("aria-selected", "true");
    await expect(mapNode(page, "frisch")).toBeVisible();
  }

  test("K2 (Ausrichtung): Neu angelegte Datei ist nach dem Öffnen vollständig und ungefähr mittig unter der Toolbar @t439", async ({ page, request }) => {
    await createFreshFile(page, request);
    await expectFittedBelowToolbar(page, 1);
  });

  test("K2 (Fokus): Das Titel-/Rename-Feld der neuen Datei hat sofort den Tastaturfokus @t439", async ({ page, request }) => {
    await createFreshFile(page, request);
    // Das Rename-Feld des Titelknotens ist sofort da und hat den Fokus; getippter Text ändert den Titel.
    await expect(renameInput(page), "Titel-/Rename-Feld hat den Tastaturfokus").toBeFocused({ timeout: 2_000 });
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.type("Frischer Titel");
    await page.keyboard.press("Enter");
    await expect(mapNode(page, "Frischer Titel")).toBeVisible();
  });

  /** React-Flow-ID eines Knotens; die Kanten nennen Eltern und Kind über diese IDs. */
  const flowNodeId = async (page: Page, label: string) =>
    (await page.locator(".react-flow__node", { has: mapNode(page, label) }).getAttribute("data-id"))!;
  const flowNodeIds = (page: Page) => page.locator(".react-flow__node").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-id")!));
  const edge = (page: Page, parentId: string, childId: string) => page.locator(`.react-flow__edge[aria-label="Edge from ${parentId} to ${childId}"]`);

  async function openLangAndSelectEins(page: Page, request: APIRequestContext) {
    await startOverview(page, request);
    await openLang(page);
    await expectFittedBelowToolbar(page, LANG_NODE_COUNT);
    await mapNode(page, "Eins").click();
    await expect(mapNode(page, "Eins")).toHaveAttribute("data-selected", "true");
  }

  test("K3: Tab (Kind), Enter, Enter (Geschwister) — Rename-Feld jedes neuen Knotens hat sofort den Fokus @t439", async ({ page, request }) => {
    await openLangAndSelectEins(page, request);
    const typed: string[] = [];
    let parentId = await flowNodeId(page, "Eins");

    /** Öffnet mit `key` das Feld eines neuen Knotens, tippt den Namen und bestätigt ihn. */
    const createNode = async (key: "Tab" | "Enter", text: string) => {
      await page.keyboard.press(key);
      await expect(renameInput(page), `${text}: genau ein Rename-Feld`).toHaveCount(1);
      await expect(renameInput(page), `${text}: Rename-Feld hat den Fokus`).toBeFocused({ timeout: 2_000 });
      await page.keyboard.press("ControlOrMeta+a");
      await page.keyboard.type(text);
      await page.keyboard.press("Enter");
      await expect(renameInput(page)).toHaveCount(0);
      // Der getippte Text steht vollständig in genau einem neuen Knoten (nicht im Elternknoten, nicht verteilt).
      await expect(page.locator(`[data-testid="mindmap-node"][data-node-label="${text}"]`)).toHaveCount(1);
      await expect(mapNode(page, text), `${text}: der neue Knoten ist ausgewählt`).toHaveAttribute("data-selected", "true");
      typed.push(text);
      return flowNodeId(page, text);
    };

    for (const round of ["a", "b", "c"]) {
      const stamp = Date.now().toString(36);
      const childId = await createNode("Tab", `Kind ${round} ${stamp}`);
      await expect(edge(page, parentId, childId), `Runde ${round}: Tab legt ein Kind an`).toHaveCount(1);
      const siblingId = await createNode("Enter", `Geschwister ${round} ${stamp}`);
      await expect(edge(page, parentId, siblingId), `Runde ${round}: Enter legt ein Geschwister an`).toHaveCount(1);
      // Die nächste Runde beginnt am ausgewählten Geschwister.
      parentId = siblingId;
    }
    for (const text of typed) {
      await expect(page.locator(`[data-testid="mindmap-node"][data-node-label="${text}"]`)).toHaveCount(1);
    }
    // Die vorhandenen Knoten sind unverändert.
    await expect(mapNode(page, "Eins")).toBeVisible();
    await expect(mapNode(page, LANG_TITLE)).toBeVisible();
  });

  test("K3 (schnell): Tab und Enter im selben Browser-Task — genau ein neuer Knoten, kein Feld @t439", async ({ page, request }) => {
    await openLangAndSelectEins(page, request);
    const einsId = await flowNodeId(page, "Eins");
    const before = await flowNodeIds(page);

    // Schneller, als React rendern kann: Enter trifft ein, bevor das Namensfeld des neuen Knotens offen ist.
    await page.evaluate(() => {
      const target = document.activeElement ?? document.body;
      for (const key of ["Tab", "Enter"]) {
        target.dispatchEvent(new KeyboardEvent("keydown", { key, code: key, bubbles: true, cancelable: true }));
      }
    });

    await expect.poll(async () => (await flowNodeIds(page)).length, { message: "genau ein neuer Knoten" }).toBe(before.length + 1);
    const newId = (await flowNodeIds(page)).find((id) => !before.includes(id))!;
    const created = page.locator(`.react-flow__node[data-id="${newId}"] [data-testid="mindmap-node"]`);
    await expect(edge(page, einsId, newId), "der neue Knoten ist ein Kind von „Eins“").toHaveCount(1);
    await expect(created).toHaveAttribute("data-selected", "true");
    await expect.poll(() => sampleSettled(page, "#mindmap-canvas"), { message: "Ausschnitt und Knotenlage ruhen" }).toBe("stable");
    await expect(renameInput(page), "Enter hat den Namen abgeschlossen: kein Feld").toHaveCount(0);
    expect((await flowNodeIds(page)).length, "kein Geschwister zusätzlich").toBe(before.length + 1);
    await expect(mapNode(page, "Eins")).toBeVisible();

    // Die Tastatur gehört danach dem neuen Knoten: Enter legt sein Geschwister an, das Feld hat den Fokus.
    await page.keyboard.press("Enter");
    await expect(renameInput(page)).toBeFocused({ timeout: 2_000 });
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.type("Danach getippt");
    await page.keyboard.press("Enter");
    await expect(mapNode(page, "Danach getippt")).toHaveAttribute("data-selected", "true");
    await expect(edge(page, einsId, await flowNodeId(page, "Danach getippt"))).toHaveCount(1);
  });

  test("K4: Titel ändern und Inhalt per Alt+Enter und zurück — Ausschnitt bleibt, Pfeilnavigation sofort @t439", async ({ page, request }) => {
    await startOverview(page, request);
    await openLang(page);
    await expectFittedBelowToolbar(page, LANG_NODE_COUNT);
    const fitted = await readViewport(page);

    await startViewportRecorder(page);

    // Titel ändern.
    await mapNode(page, "Eins").click();
    await page.keyboard.press("R");
    await expect(renameInput(page)).toBeFocused();
    await page.keyboard.press("End");
    await page.keyboard.type(" geändert");
    await page.keyboard.press("Enter");
    await expect(mapNode(page, "Eins geändert")).toBeVisible();

    // Inhalt per Alt+Enter öffnen und per Alt+Enter wieder zur Karte.
    await mapNode(page, "Eins geändert").click();
    await page.keyboard.press("Alt+Enter");
    const editor = page.locator(".mdxeditor [contenteditable]").first();
    await expect(editor).toBeVisible();
    await editor.click();
    await page.keyboard.type("Notiz zu Eins");
    await page.keyboard.press("Alt+Enter");
    await expect(page.locator(".mdxeditor")).toHaveCount(0);

    // Pfeilnavigation sofort danach: ohne zwischenzeitlichen Klick auf die nächste Geschwisterkarte.
    await page.keyboard.press("ArrowDown");
    await expect(mapNode(page, "Zwei")).toHaveAttribute("data-selected", "true", { timeout: 2_000 });
    await page.keyboard.press("ArrowRight");
    await expect(mapNode(page, "Zwei A")).toHaveAttribute("data-selected", "true", { timeout: 2_000 });

    const changes = await stopViewportRecorder(page);
    expect(changes, "Titeländerung, Alt+Enter-Rundweg und Pfeilnavigation haben den Ausschnitt nicht neu ausgerichtet").toEqual([]);
    expect((await readViewport(page)).transform).toBe(fitted.transform);
  });

  /** Datei öffnen, „Drei“ auswählen, per „Zurück“ zur Ordnerübersicht (im Web: Workspace-Karte). */
  async function openSelectAndGoBack(page: Page, request: APIRequestContext) {
    await startOverview(page, request);
    await openLang(page);
    await expectFittedBelowToolbar(page, LANG_NODE_COUNT);
    await mapNode(page, "Drei").click();
    await expect(mapNode(page, "Drei")).toHaveAttribute("data-selected", "true");
    await page.getByTestId("workspace-navigation-back").click();
    await expect(page.getByTestId("workspace-map")).toBeVisible();
    await expect(page.getByTestId("workspace-node-file").filter({ hasText: "lang" }).first()).toBeVisible();
  }

  test("K5 (Ausschnitt): Zurück zur Ordnerübersicht stellt deren vorherigen Ausschnitt wieder her @t439", async ({ page, request }) => {
    await openSelectAndGoBack(page, request);
    // Warten, bis das erste Einpassen der Karte durch ist: Transform ist nicht mehr der Anfangswert und ruht.
    await expect
      .poll(async () => (await readViewport(page)).transform, { message: "Workspace-Karte wurde eingepasst" })
      .not.toBe("translate(0px, 0px) scale(1)");
    await expect.poll(() => sampleSettled(page, '[data-testid="workspace-map"]'), { message: "Ausschnitt und Knotenlage ruhen" }).toBe("stable");
    const fittedMap = await readViewport(page);

    // Ausschnitt der Karte ändern: herauszoomen und verschieben.
    await page.getByRole("button", { name: "Zoom Out" }).click();
    const pane = page.locator('[data-testid="workspace-map"] .react-flow__pane');
    const box = (await pane.boundingBox())!;
    await page.mouse.move(box.x + 40, box.y + box.height - 40);
    await page.mouse.down();
    await page.mouse.move(box.x + 140, box.y + box.height - 90, { steps: 5 });
    await page.mouse.up();
    await expect.poll(async () => (await readViewport(page)).transform).not.toBe(fittedMap.transform);
    const custom = await readViewport(page);

    // Vorwärts zur Datei, wieder zurück: die Karte zeigt ihren vorherigen Ausschnitt.
    await page.getByTestId("workspace-navigation-forward").click();
    await expect(page.getByRole("tab", { name: LANG_TITLE })).toHaveAttribute("aria-selected", "true");
    await expect(mapNode(page, LANG_TITLE)).toBeVisible();
    await page.getByTestId("workspace-navigation-back").click();
    await expect(page.getByTestId("workspace-map")).toBeVisible();
    await expect
      .poll(async () => {
        const now = await readViewport(page);
        return { x: Math.round(now.x), y: Math.round(now.y), scale: Number(now.scale.toFixed(3)) };
      }, { message: "Workspace-Karte zeigt wieder ihren vorherigen Ausschnitt" })
      .toEqual({ x: Math.round(custom.x), y: Math.round(custom.y), scale: Number(custom.scale.toFixed(3)) });
  });

  test("K5 (Auswahl): Zurück/Vorwärts erhält die Auswahl in der Datei @t439", async ({ page, request }) => {
    await openSelectAndGoBack(page, request);
    await page.getByTestId("workspace-navigation-forward").click();
    await expect(page.getByRole("tab", { name: LANG_TITLE })).toHaveAttribute("aria-selected", "true");
    await expect(mapNode(page, LANG_TITLE)).toBeVisible();
    await expect(mapNode(page, "Drei"), "zuvor gewählter Knoten ist wieder ausgewählt").toHaveAttribute("data-selected", "true");
    expect(await isSelected(page, "Eins")).not.toBe("true");
  });
});
