/**
 * Ticket #812 — Beim Öffnen einer Map wird die ganze Map einmal in die Ansicht eingepasst; spätere Änderungen an der
 * Map verschieben oder zoomen die Ansicht nicht (Testmarke @t812). Die Komponentenebene deckt
 * `packages/ui/src/hooks/useInitialCanvasViewport.test.tsx` ab.
 *
 * Aus Sicht des Benutzers prüfbar:
 * - K1: Nach dem Öffnen einer Map mit mehreren Knoten liegen alle Knoten im sichtbaren Canvas-Bereich.
 * - K2: Wird danach ein Knoten hinzugefügt oder umbenannt, bleibt das Viewport-Transform unverändert (kein erneutes Einpassen).
 *
 * Die Fälle warten nur auf Bedingungen (`expect.poll`, `toBeVisible`, `toHaveCount`): kein festes Warten, kein Retry.
 * „Es bewegt sich nichts mehr" prüft ein `MutationObserver` am Viewport-Element; er läuft über Animationsframes der
 * Seite (kein Zeitlimit), und der Test liest sein Protokoll erst nach zwei gerenderten Frames nach der Änderung.
 * Die Testkarte `e2e-t812-*` wird am Ende wieder gelöscht.
 */
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

const PASSWORD = "Testpass12345";
const API_ORIGIN = (process.env.PLAYWRIGHT_BASE_URL?.trim() || `http://localhost:${process.env.PLAYWRIGHT_PORT ?? "3211"}`).replace(/\/$/, "");
const SAME_ORIGIN_HEADERS = { Origin: API_ORIGIN };

const runId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

/** Wurzel, drei Kinder, je zwei Enkel: breit und tief genug, dass eine Einpassung den Zoom sichtbar ändert. */
const BRANCHES = ["Alpha", "Beta", "Gamma"];
const LEAVES = ["Eins", "Zwei"];
const NODE_COUNT = 1 + BRANCHES.length + BRANCHES.length * LEAVES.length;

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

async function createMindmap(request: APIRequestContext, filename: string, title: string) {
  const now = new Date().toISOString();
  const lines = ["---", `title: ${title}`, `id: ${filename.replace(/[^a-z0-9]/gi, "-")}`, `created: "${now}"`, `updated: "${now}"`, "---", "", `# ${title}`, ""];
  for (const branch of BRANCHES) {
    lines.push(`## ${branch} ${runId}`, "");
    for (const leaf of LEAVES) lines.push(`### ${branch} ${leaf} ${runId}`, "");
  }
  const response = await request.post("/api/mindmaps", { headers: SAME_ORIGIN_HEADERS, data: { filename, markdown: lines.join("\n") } });
  expect(response.ok()).toBe(true);
}

/** Viewport-Transform von React Flow, z. B. `translate(12px, 34px) scale(0.8)`. */
async function readTransform(page: Page): Promise<string> {
  return page.locator(".react-flow__viewport").evaluate((element) => (element as HTMLElement).style.transform);
}

function parseTransform(transform: string) {
  const match = /translate\((-?[\d.]+)px,\s*(-?[\d.]+)px\)\s*scale\(([\d.]+)\)/.exec(transform);
  expect(match, `Transform lesbar: "${transform}"`).not.toBeNull();
  return { x: Number(match![1]), y: Number(match![2]), scale: Number(match![3]) };
}

/** Knoten, die ganz im sichtbaren Canvas-Bereich liegen, und alle gerenderten Knoten. */
async function nodesInCanvas(page: Page): Promise<{ inside: number; total: number; outside: string[] }> {
  return page.evaluate(() => {
    const canvas = document.querySelector("#mindmap-canvas")!.getBoundingClientRect();
    let inside = 0;
    const outside: string[] = [];
    const nodes = document.querySelectorAll<HTMLElement>('[data-testid="mindmap-node"]');
    for (const node of nodes) {
      const rect = node.getBoundingClientRect();
      const within = rect.width > 0 && rect.height > 0 && rect.left >= canvas.left - 0.5 && rect.top >= canvas.top - 0.5
        && rect.right <= canvas.right + 0.5 && rect.bottom <= canvas.bottom + 0.5;
      if (within) inside += 1;
      else outside.push(`${node.dataset.nodeLabel ?? "?"} (${rect.left.toFixed(0)},${rect.top.toFixed(0)} ${rect.width.toFixed(0)}x${rect.height.toFixed(0)})`);
    }
    return { inside, total: nodes.length, outside };
  });
}

/** Protokolliert jede Änderung des Viewport-Transforms, bis `stop` aufgerufen wird. */
async function startViewportRecorder(page: Page) {
  await page.locator(".react-flow__viewport").evaluate((element) => {
    const win = window as unknown as { __t812?: { seen: string[]; observer: MutationObserver } };
    win.__t812?.observer.disconnect();
    const seen: string[] = [];
    const observer = new MutationObserver(() => seen.push((element as HTMLElement).style.transform));
    observer.observe(element, { attributes: true, attributeFilter: ["style"] });
    win.__t812 = { seen, observer };
  });
}

/** Wartet zwei gerenderte Frames ab (Bedingung der Seite, keine Zeit) und liefert alle Transforms seit dem Start. */
async function stopViewportRecorder(page: Page): Promise<string[]> {
  return page.evaluate(async () => {
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    const win = window as unknown as { __t812: { seen: string[]; observer: MutationObserver } };
    win.__t812.seen.push(...win.__t812.observer.takeRecords().map(() => document.querySelector<HTMLElement>(".react-flow__viewport")!.style.transform));
    win.__t812.observer.disconnect();
    return win.__t812.seen;
  });
}

test.describe("Erstes Einpassen der Map (#812)", () => {
  test("@t812 K1/K2: die ganze Map ist nach dem Öffnen im Bild, Hinzufügen und Bearbeiten verschieben die Ansicht nicht", async ({ page, request }) => {
    const filename = `e2e-t812-${runId}.md`;
    const title = `T812 Einpassen ${runId}`;
    const email = `e2e-t812-${runId}@bloommd.local`;
    await createAccount(request, email);
    await createMindmap(request, filename, title);
    try {
      await page.addInitScript(() => window.localStorage.setItem("bloommd_onboarding_seen", "1"));
      await login(page, email);

      await page.getByTitle(/Open file browser|Datei-Browser/).click();
      await page.locator(`[data-testid="file-drawer-open-file"][data-filename="${filename}"]`).press("Enter");
      await expect(page.locator(`[data-testid="mindmap-tab"][data-filename="${filename}"]`)).toBeVisible();
      await expect(page.locator(`[data-node-label="${title}"]`).first()).toBeVisible();

      // K1: Das Einpassen ist asynchron (Layout, Messung, dann `fitView`): warten, bis alle Knoten im Bild sind.
      await expect
        .poll(async () => {
          const { inside, total } = await nodesInCanvas(page);
          return { inside, total };
        }, { message: "alle Knoten der Map im sichtbaren Canvas-Bereich" })
        .toEqual({ inside: NODE_COUNT, total: NODE_COUNT });
      const fitted = await readTransform(page);
      const fittedView = parseTransform(fitted);
      expect(fittedView.scale, "die Map ist eingepasst, nicht im Standardzoom 1").not.toBe(1);

      // K2: Knoten hinzufügen und bearbeiten. Der Recorder sieht jede Transform-Änderung ab jetzt.
      await startViewportRecorder(page);

      const rootNode = page.locator(`[data-node-label="${title}"]`).first();
      await rootNode.click();
      await page.getByTestId("node-action-add-child").click();
      const input = page.locator('[data-testid="mindmap-node"] input').first();
      await expect(input).toBeFocused();
      const added = `Neu ${runId}`;
      await input.fill(added);
      await input.press("Enter");
      await expect(page.locator(`[data-node-label="${added}"]`).first()).toBeVisible();
      await expect(page.locator('[data-testid="mindmap-node"]')).toHaveCount(NODE_COUNT + 1);

      const renamed = `Umbenannt ${runId}`;
      const leaf = page.locator(`[data-node-label="${BRANCHES[0]} ${LEAVES[0]} ${runId}"]`).first();
      await leaf.click();
      await page.keyboard.press("R");
      await expect(leaf.locator("input")).toBeVisible();
      await leaf.locator("input").fill(renamed);
      await leaf.locator("input").press("Enter");
      await expect(page.locator(`[data-node-label="${renamed}"]`).first()).toBeVisible();

      const changes = await stopViewportRecorder(page);
      expect(changes, "das Viewport-Transform wurde beim Hinzufügen und Bearbeiten nicht angefasst").toEqual([]);
      expect(await readTransform(page)).toBe(fitted);
    } finally {
      await request.delete(`/api/mindmaps/${encodeURIComponent(filename)}`, { headers: SAME_ORIGIN_HEADERS });
    }
  });
});
