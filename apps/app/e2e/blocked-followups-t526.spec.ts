/**
 * Ticket #526 — Blockiert-Status: Folgebefunde, Oberfläche (Testmarke @t526).
 *
 * Kriterien (je ein Fall):
 * - K1 Touch-Emulation (Pixel 5, `pointer: coarse`): Ein Tipp auf den Haken einer blockierten Aufgabe ohne Zusatzzeile
 *   schaltet sie um, auch am unteren Rand des Hakens, wo die Marke liegt (die Marke lässt Tipps durch).
 * - K2 Maus: Die Marke fängt den Zeiger (Hover klappt), der Tooltip (`title`) lautet mit Grund „Blockiert durch: …“,
 *   ohne Grund „Blockiert“; die offene Vergleichsaufgabe hat keine Marke.
 * - K3 Ziehen auf eine blockierte Aufgabe mit Position „danach“: Die orange Linie `drop-after` ist sichtbar, liegt
 *   über der Marke (z-Index und Pixelprobe: im Bereich der Marke ist die Linienfarbe zu sehen, nicht die der Marke).
 * - K4 Bei ausgewählter blockierter Aufgabe überlappt die Aktionsleiste die Marke nicht.
 *
 * Nicht prüfbar: Presence-Punkte (`remote-user-presence`) bei blockierten Knoten. Sie brauchen einen Sync-Server und einen
 * zweiten Client (`playwright.collaboration.config.ts`); die Testsystem-Config hat beides nicht. Der Abstand (-bottom-7)
 * steht in `TaskBlocked.test.tsx`. Mirror (U+2028/U+2029) und CLI (`agent tasks`) sind laut Ticket per Test belegt.
 * Der Grund bei schmalen Knoten auf Touch („…“) gehört nicht zum Ticket und wird nicht geprüft.
 *
 * Die Fälle warten nur auf sichtbare Wirkung, kein festes Warten. Die Testkarte `e2e-t526-*` wird am Ende gelöscht; das
 * Testkonto bleibt (Löschen liefert am Testsystem 401). Die Testdaten (blockiert ohne Zusatz, blockiert mit `blockedBy`,
 * offen) legt jeder Fall selbst an.
 */
import { inflateSync } from "node:zlib";
import { devices, expect, test, type APIRequestContext, type Locator, type Page } from "@playwright/test";

const PASSWORD = "Testpass12345";
const API_ORIGIN = (process.env.PLAYWRIGHT_BASE_URL?.trim() || `http://localhost:${process.env.PLAYWRIGHT_PORT ?? "3211"}`).replace(/\/$/, "");
const SAME_ORIGIN_HEADERS = { Origin: API_ORIGIN };

const PLAIN = "T526 Blockiert";
const WITH_REASON = "T526 Mit Grund";
const OPEN = "T526 Offen";
const REASON = "Freigabe von Ida";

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

function task(title: string, id: string, meta: Record<string, string>) {
  return [`## ${title} <!-- bloommd:id=${id} --> <!-- bloommd:meta=${JSON.stringify({ kind: "task", ...meta })} -->`, ""];
}

/** One map: a blocked task without date/person/reason, a blocked one with `blockedBy`, an open one (all below the root). */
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
    `# ${title} <!-- bloommd:id=t526-root -->`,
    "",
    ...task(PLAIN, "t526-plain", { status: "blocked" }),
    ...task(WITH_REASON, "t526-reason", { status: "blocked", blockedBy: REASON }),
    ...task(OPEN, "t526-open", { status: "open" }),
  ].join("\n");
  const response = await request.post("/api/mindmaps", { headers: SAME_ORIGIN_HEADERS, data: { filename, markdown } });
  expect(response.ok()).toBe(true);
}

async function withMap(
  page: Page,
  request: APIRequestContext,
  caseId: string,
  body: (nodes: { plain: Locator; reason: Locator; open: Locator }) => Promise<void>,
) {
  const filename = `e2e-t526-${caseId}-${runId}.md`;
  const title = `T526 Karte ${caseId} ${runId}`;
  const email = `e2e-t526-${caseId}-${runId}@bloommd.local`;
  await createAccount(request, email);
  await createMindmap(request, filename, title);
  try {
    await page.addInitScript(() => window.localStorage.setItem("bloommd_onboarding_seen", "1"));
    await login(page, email);
    await page.getByTitle(/Open file browser|Datei-Browser/).click();
    await page.locator(`[data-testid="file-drawer-open-file"][data-filename="${filename}"]`).press("Enter");
    await expect(page.locator(`[data-testid="mindmap-tab"][data-filename="${filename}"]`)).toBeVisible();
    const plain = page.locator(`[data-node-label="${PLAIN}"]`).first();
    const reason = page.locator(`[data-node-label="${WITH_REASON}"]`).first();
    const open = page.locator(`[data-node-label="${OPEN}"]`).first();
    await expect(plain).toBeVisible();
    await expect(reason).toBeVisible();
    await expect(open).toBeVisible();
    await body({ plain, reason, open });
  } finally {
    await request.delete(`/api/mindmaps/${encodeURIComponent(filename)}`, { headers: SAME_ORIGIN_HEADERS });
  }
}

async function box(locator: Locator) {
  const result = await locator.boundingBox();
  expect(result, "element has a bounding box").not.toBeNull();
  return result!;
}

type Box = { x: number; y: number; width: number; height: number };

function intersection(a: Box, b: Box): Box | null {
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  const right = Math.min(a.x + a.width, b.x + b.width);
  const bottom = Math.min(a.y + a.height, b.y + b.height);
  return right > x && bottom > y ? { x, y, width: right - x, height: bottom - y } : null;
}

/**
 * RGB of one screen pixel (CSS px), read from a 1x1 page screenshot and decoded in Node (the page's CSP blocks `data:` fetches).
 * Bei einem 1x1-Bild ist jede PNG-Filterart gleich dem Rohwert, die Bytes nach dem Filterbyte sind r, g, b (, a).
 */
async function pixelAt(page: Page, x: number, y: number): Promise<[number, number, number]> {
  const png = await page.screenshot({ clip: { x: Math.floor(x), y: Math.floor(y), width: 1, height: 1 }, scale: "css" });
  const idat: Buffer[] = [];
  for (let offset = 8; offset < png.length; ) {
    const length = png.readUInt32BE(offset);
    const type = png.toString("ascii", offset + 4, offset + 8);
    if (type === "IDAT") idat.push(png.subarray(offset + 8, offset + 8 + length));
    offset += 12 + length;
  }
  const raw = inflateSync(Buffer.concat(idat));
  return [raw[1], raw[2], raw[3]];
}

test.describe("Blockiert-Status: Folgebefunde, Touch (#526)", () => {
  // `defaultBrowserType` darf nicht in einer describe-Gruppe stehen (erzwingt einen neuen Worker).
  const { defaultBrowserType: _ignored, ...pixel5 } = devices["Pixel 5"];
  test.use(pixel5);

  test("@t526 K1 Tipp auf den Haken einer blockierten Aufgabe schaltet sie um, auch am unteren Rand", async ({ page, request }) => {
    await withMap(page, request, "k1", async ({ plain }) => {
      expect(await page.evaluate(() => window.matchMedia("(pointer: coarse)").matches), "Touch-Emulation: pointer coarse").toBe(true);
      const badge = plain.getByTestId("node-task-blocked");
      await expect(badge).toBeVisible();
      // Die Marke fängt auf Touch keine Tipps ab.
      await expect(badge).toHaveCSS("pointer-events", "none");
      const toggle = plain.getByRole("button", { name: /Aufgabe umschalten|Toggle task/ });
      await expect(toggle).toBeVisible();
      const toggleBox = await box(toggle);
      const badgeBox = await box(badge);
      // Die Tipp-Fläche des Hakens (mit Rand) reicht in den Bereich der Marke.
      const overlap = intersection(toggleBox, badgeBox);
      expect(overlap, `Haken ${JSON.stringify(toggleBox)} und Marke ${JSON.stringify(badgeBox)} überlappen sich`).not.toBeNull();
      // Tipp genau dort, wo beide liegen: unterer Rand des Hakens, mitten in der Marke.
      await page.touchscreen.tap(overlap!.x + overlap!.width / 2, overlap!.y + overlap!.height / 2);
      // Umgeschaltet (blockiert → erledigt): die Marke verschwindet.
      await expect(plain.getByTestId("node-task-blocked")).toHaveCount(0);
    });
  });
});

test.describe("Blockiert-Status: Folgebefunde, Maus (#526)", () => {
  test("@t526 K2 Hover über der Marke: Tooltip mit Grund „Blockiert durch: …“, ohne Grund „Blockiert“", async ({ page, request }) => {
    await withMap(page, request, "k2", async ({ plain, reason, open }) => {
      expect(await page.evaluate(() => window.matchMedia("(pointer: coarse)").matches), "Maus: pointer fine").toBe(false);
      const badgePlain = plain.getByTestId("node-task-blocked");
      const badgeReason = reason.getByTestId("node-task-blocked");
      await expect(badgePlain).toBeVisible();
      await expect(badgeReason).toBeVisible();
      // Die Marke fängt den Zeiger: hover() prüft, dass sie die Ereignisse bekommt.
      await expect(badgePlain).toHaveCSS("pointer-events", "auto");
      await badgePlain.hover();
      await expect(badgePlain).toHaveAttribute("title", "Blockiert");
      await badgeReason.hover();
      await expect(badgeReason).toHaveAttribute("title", `Blockiert durch: ${REASON}`);
      // Vergleich: die offene Aufgabe hat keine Marke.
      await expect(open.getByTestId("node-task-blocked")).toHaveCount(0);
    });
  });

  test("@t526 K3 Ablage-Linie „danach“ liegt über der Marke und ist vollständig sichtbar", async ({ page, request }) => {
    await withMap(page, request, "k3", async ({ plain, open }) => {
      const badge = plain.getByTestId("node-task-blocked");
      await expect(badge).toBeVisible();
      const targetBox = await box(plain);
      const sourceBox = await box(open);
      // Offene Aufgabe am Titel greifen (nicht am Haken) und so ablegen, dass ihre Mitte im unteren Drittel der Zielaufgabe
      // liegt (> 0,28 × Höhe unter deren Mitte) → Position „danach“.
      const startX = sourceBox.x + sourceBox.width / 2;
      const startY = sourceBox.y + sourceBox.height / 2;
      const endX = targetBox.x + targetBox.width / 2;
      const endY = targetBox.y + targetBox.height / 2 + targetBox.height * 0.42;
      await page.mouse.move(startX, startY);
      await page.mouse.down();
      try {
        await page.mouse.move(startX + 4, startY + 4, { steps: 2 });
        await page.mouse.move(endX, endY, { steps: 12 });
        const line = plain.getByTestId("drop-after");
        await expect(line).toBeVisible();
        const lineBox = await box(line);
        const badgeBox = await box(badge);
        const overlap = intersection(lineBox, badgeBox);
        expect(overlap, `Linie ${JSON.stringify(lineBox)} und Marke ${JSON.stringify(badgeBox)} überlappen sich`).not.toBeNull();
        // Die Linie liegt im Stapel über der Marke …
        const stacking = await line.evaluate((el) => {
          const z = (node: Element | null) => {
            for (let current = node; current && current !== el.parentElement; current = current.parentElement) {
              const value = getComputedStyle(current).zIndex;
              if (value !== "auto") return Number(value);
            }
            return 0;
          };
          const badgeEl = el.parentElement!.querySelector('[data-testid="node-task-blocked"]');
          return { line: z(el), badge: z(badgeEl) };
        });
        expect(stacking.line, `z-Index Linie ${stacking.line} > Marke ${stacking.badge}`).toBeGreaterThan(stacking.badge);
        // … und im Bild: dort, wo sie die Marke überdeckt, ist die Linienfarbe zu sehen, über die ganze Breite der Überlappung.
        // Der gezogene Knoten hängt am Zeiger und deckt beim Ablegen „danach“ genau diese Stelle ab: nur für die Messung
        // unsichtbar schalten (`visibility` ändert weder Layout noch Ziehen), die Linie selbst bleibt unverändert.
        await open.evaluate((el) => { el.style.visibility = "hidden"; });
        const y = overlap!.y + overlap!.height / 2;
        // Referenz: die Linie dort, wo keine Marke unter ihr liegt (linker Rand der Linie). Gemessen wird die gerenderte Farbe
        // (nicht ein fester Wert), denn die Anzeige kann Farben ändern; über der Marke muss exakt diese Farbe zu sehen sein.
        expect(lineBox.x + 6, "Referenzpunkt der Linie liegt links der Marke").toBeLessThan(badgeBox.x);
        const reference = await pixelAt(page, lineBox.x + 6, y);
        const badgePixel = await pixelAt(page, badgeBox.x + badgeBox.width / 2, badgeBox.y + 4);
        expect(reference, "Referenzpixel der Linie unterscheidet sich vom Marken-Hintergrund").not.toEqual(badgePixel);
        for (const x of [overlap!.x + 1, overlap!.x + overlap!.width / 2, overlap!.x + overlap!.width - 2]) {
          const pixel = await pixelAt(page, x, y);
          const same = pixel.every((value, index) => Math.abs(value - reference[index]) <= 12);
          expect(same, `Pixel (${Math.round(x)}, ${Math.round(y)}) = rgb(${pixel.join(", ")}), erwartet Linienfarbe rgb(${reference.join(", ")})`).toBe(true);
        }
      } finally {
        await open.evaluate((el) => { el.style.visibility = ""; }).catch(() => {});
        await page.keyboard.press("Escape");
        await page.mouse.up();
      }
    });
  });

  test("@t526 K4 Ausgewählte blockierte Aufgabe: Aktionsleiste überlappt die Marke nicht", async ({ page, request }) => {
    await withMap(page, request, "k4", async ({ plain, reason }) => {
      for (const node of [plain, reason]) {
        const badge = node.getByTestId("node-task-blocked");
        await expect(badge).toBeVisible();
        await node.click();
        const toolbar = node.getByTestId("node-action-toolbar");
        await expect(toolbar).toBeVisible();
        const toolbarBox = await box(toolbar);
        const badgeBox = await box(badge);
        expect(intersection(toolbarBox, badgeBox), `Aktionsleiste ${JSON.stringify(toolbarBox)} überlappt Marke ${JSON.stringify(badgeBox)}`).toBeNull();
        // Die Leiste liegt unterhalb der Marke.
        expect(toolbarBox.y).toBeGreaterThanOrEqual(badgeBox.y + badgeBox.height - 0.5);
      }
    });
  });
});
