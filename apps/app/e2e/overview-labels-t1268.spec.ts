/**
 * Ticket #1268 — large maps stay readable in the overview (@t1268). The choice of labels is covered by
 * `packages/ui/src/utils/overview-labels.test.ts`; here: what a user sees and can do in the real canvas.
 *
 * - K1: after "Fit view" on a map with 460 nodes the root and level 1 titles are written in at least 11 px on screen.
 * - K2: a click on a node, or on its label, goes to that node at a readable zoom (at least 0.8).
 * - K3: from the readable zoom on there are no labels.
 * - K4: a double click in the overview still renames, without jumping.
 * - K5: the same on a phone (390 px, touch).
 * - K6: a drag or a zoom button right after a click drops the pending jump; the dragged node keeps its parent.
 * - K7: a slow double click (400 ms between the clicks) still renames, without jumping.
 * - K8: a double click on a label zooms to its node, without renaming.
 * - K9: the same for a double tap on a phone.
 *
 * The test map `e2e-t1268-*` is deleted at the end.
 */
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

const PASSWORD = "Testpass12345";
const API_ORIGIN = (process.env.PLAYWRIGHT_BASE_URL?.trim() || `http://localhost:${process.env.PLAYWRIGHT_PORT ?? "3211"}`).replace(/\/$/, "");
const SAME_ORIGIN_HEADERS = { Origin: API_ORIGIN };
const BRANCHES = 17;
const LEAVES = 26;
const NODE_COUNT = 1 + BRANCHES + BRANCHES * LEAVES;

interface Fixture { filename: string; title: string; email: string }

async function createFixture(request: APIRequestContext): Promise<Fixture> {
  const runId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const fixture = { filename: `e2e-t1268-${runId}.md`, title: `T1268 ${runId.slice(-6)}`, email: `e2e-t1268-${runId}@bloommd.local` };
  const signup = await request.post("/api/auth/signup", {
    headers: SAME_ORIGIN_HEADERS,
    form: { name: "E2E Test", email: fixture.email, password: PASSWORD, acceptTerms: "1", next: "/app" },
    maxRedirects: 0,
  });
  expect(signup.status()).toBe(303);
  const now = new Date().toISOString();
  const lines = ["---", `title: ${fixture.title}`, `id: e2e-t1268-${runId}`, `created: "${now}"`, `updated: "${now}"`, "---", "", `# ${fixture.title}`, ""];
  for (let branch = 1; branch <= BRANCHES; branch++) {
    lines.push(`## Thema ${branch}`, "");
    for (let leaf = 1; leaf <= LEAVES; leaf++) lines.push(`### Punkt ${branch}.${leaf}`, "");
  }
  const created = await request.post("/api/mindmaps", { headers: SAME_ORIGIN_HEADERS, data: { filename: fixture.filename, markdown: lines.join("\n") } });
  expect(created.ok()).toBe(true);
  return fixture;
}

async function openFittedMap(page: Page, fixture: Fixture) {
  await page.addInitScript(() => {
    window.localStorage.setItem("bloommd_onboarding_seen", "1");
    window.localStorage.setItem("bloommd-locale", "de");
  });
  await page.goto("/login?next=/app", { waitUntil: "domcontentloaded" });
  await page.getByLabel("E-Mail", { exact: true }).fill(fixture.email);
  await page.getByLabel("Passwort").fill(PASSWORD);
  await page.locator('form[action="/api/auth/login"]').evaluate((form) => (form as HTMLFormElement).requestSubmit());
  await expect(page.locator("#mindmap-canvas")).toBeVisible();
  await page.getByTestId("open-file-browser").click();
  await page.locator(`[data-testid="file-drawer-open-file"][data-filename="${fixture.filename}"]`).press("Enter");
  await expect(page.locator('[data-testid="mindmap-node"]')).toHaveCount(NODE_COUNT, { timeout: 30_000 });
  await expect(page.locator("#mindmap-canvas")).toHaveAttribute("data-viewport-fitted", "true", { timeout: 30_000 });
  await fitView(page);
}

async function readTransform(page: Page): Promise<string> {
  return page.locator(".react-flow__viewport").evaluate((element) => (element as HTMLElement).style.transform);
}

async function readZoom(page: Page): Promise<number> {
  return Number(/scale\(([\d.]+)\)/.exec(await readTransform(page))![1]);
}

/** Waits until the viewport stops moving. */
async function settle(page: Page) {
  let previous = "";
  await expect.poll(async () => {
    const current = await readTransform(page);
    const same = current === previous;
    previous = current;
    return same;
  }, { intervals: [150] }).toBe(true);
}

async function fitView(page: Page) {
  await page.locator(".react-flow__controls-fitview").click();
  await settle(page);
}

/** The largest size in screen px in which this title is written anywhere on the map and is inside the canvas. */
async function screenFontPx(page: Page, title: string): Promise<number> {
  return page.evaluate((text) => {
    const canvas = document.querySelector("#mindmap-canvas .react-flow")!.getBoundingClientRect();
    let largest = 0;
    for (const element of document.querySelectorAll<HTMLElement>("#mindmap-canvas .react-flow__viewport *")) {
      if (element.children.length > 0 || element.textContent !== text || element.offsetHeight === 0) continue;
      const rect = element.getBoundingClientRect();
      if (rect.right < canvas.left || rect.left > canvas.right || rect.bottom < canvas.top || rect.top > canvas.bottom) continue;
      largest = Math.max(largest, (parseFloat(getComputedStyle(element).fontSize) * rect.height) / element.offsetHeight);
    }
    return largest;
  }, title);
}

const node = (page: Page, label: string) => page.locator(`[data-testid="mindmap-node"][data-node-label="${label}"]`);

/** A title under the root that is written well inside the canvas, level 1 before level 2. */
async function visibleBranch(page: Page): Promise<string> {
  const canvas = (await page.locator("#mindmap-canvas .react-flow").boundingBox())!;
  for (const depth of [1, 2]) {
    for (const label of await page.locator(`[data-testid="overview-label"][data-depth="${depth}"]`).all()) {
      const box = await label.boundingBox();
      if (box && box.y > canvas.y + 60 && box.y < canvas.y + canvas.height - 60) return (await label.textContent())!;
    }
  }
  throw new Error("no title under the root inside the canvas");
}

async function expectAtNode(page: Page, label: string) {
  await expect.poll(() => readZoom(page), { message: "readable zoom" }).toBeGreaterThanOrEqual(0.8);
  await settle(page);
  await expect(node(page, label)).toHaveAttribute("data-selected", "true");
  await expect(node(page, label)).toBeInViewport();
  const canvas = (await page.locator("#mindmap-canvas .react-flow").boundingBox())!;
  const box = (await node(page, label).boundingBox())!;
  expect(Math.abs(box.x + box.width / 2 - (canvas.x + canvas.width / 2)), "node centered sideways").toBeLessThan(8);
  expect(Math.abs(box.y + box.height / 2 - (canvas.y + canvas.height / 2)), "node centered up and down").toBeLessThan(8);
}

async function labelCenter(page: Page, title: string) {
  const box = await page.getByTestId("overview-label").filter({ hasText: new RegExp(`^${title}$`) }).boundingBox();
  expect(box, `label ${title}`).not.toBeNull();
  return { x: box!.x + box!.width / 2, y: box!.y + box!.height / 2 };
}

let fixture: Fixture;
test.beforeEach(async ({ request }) => {
  test.slow();
  fixture = await createFixture(request);
});
test.afterEach(async ({ request }) => {
  await request.delete(`/api/mindmaps/${encodeURIComponent(fixture.filename)}`, { headers: SAME_ORIGIN_HEADERS });
});

test.describe("overview of a large map (#1268)", () => {
  test("@t1268 K1-K3: readable titles, a click zooms in, no labels at a readable zoom", async ({ page }) => {
    await openFittedMap(page, fixture);
    const fitted = await readZoom(page);
    expect(fitted).toBeLessThan(0.55);
    const branch = await visibleBranch(page);

    expect(await screenFontPx(page, fixture.title), "root title in px on screen").toBeGreaterThanOrEqual(11);
    const first = (await page.locator('[data-testid="overview-label"][data-depth="1"]').first().textContent())!;
    expect(first, "a level 1 title is written").toMatch(/^Thema \d+$/);
    await expect(page.getByTestId("overview-labels")).toHaveAttribute("aria-hidden", "true");
    await expect(page.getByTestId("overview-labels")).toHaveCSS("pointer-events", "none");

    await node(page, branch).click();
    await expectAtNode(page, branch);
    await expect(page.getByTestId("overview-label")).toHaveCount(0);

    // The label covers smaller nodes: a click on it goes to the node it names.
    await fitView(page);
    expect(await readZoom(page), "fit view still shows the overview").toBeCloseTo(fitted, 2);
    const other = await visibleBranch(page);
    const point = await labelCenter(page, other);
    await page.mouse.click(point.x, point.y);
    await expectAtNode(page, other);
  });

  test("@t1268 K4: a double click in the overview renames and does not jump", async ({ page }) => {
    await openFittedMap(page, fixture);
    const branch = await visibleBranch(page);
    const before = await readTransform(page);
    await node(page, branch).dblclick();
    await expect(page.getByTestId("node-rename-input")).toBeVisible();
    // Longer than the delay of the jump: it was cancelled, not just late.
    await page.waitForTimeout(800);
    expect(await readTransform(page)).toBe(before);
  });

  test("@t1268 K8: a double click on a label zooms to its node", async ({ page }) => {
    await openFittedMap(page, fixture);
    const branch = await visibleBranch(page);
    const point = await labelCenter(page, branch);
    await page.mouse.dblclick(point.x, point.y);
    await expectAtNode(page, branch);
    await expect(page.getByTestId("node-rename-input")).toHaveCount(0);
  });
});

test.describe("the pending jump of a click (#1268)", () => {
  async function centerOf(page: Page, label: string) {
    const box = (await node(page, label).boundingBox())!;
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  }

  const nodeId = (page: Page, label: string) =>
    page.locator(".react-flow__node").filter({ has: node(page, label) }).getAttribute("data-id");

  test("@t1268 K6: a drag or a zoom button right after a click keeps the user's view", async ({ page }) => {
    await openFittedMap(page, fixture);
    const fitted = await readZoom(page);
    const branch = await visibleBranch(page);
    const parentEdge = page.locator(`.react-flow__edge[aria-label="Edge from ${await nodeId(page, fixture.title)} to ${await nodeId(page, branch)}"]`);
    await expect(parentEdge).toHaveCount(1);
    const point = await centerOf(page, branch);

    await page.mouse.click(point.x, point.y);
    await page.mouse.down();
    // A few px sideways: between the columns of the map, so there is no drop target.
    await page.mouse.move(point.x + 6, point.y, { steps: 3 });
    await page.waitForTimeout(800);
    expect(await readZoom(page), "no jump while dragging").toBeCloseTo(fitted, 3);
    await page.mouse.up();
    await settle(page);
    expect(await readZoom(page)).toBeCloseTo(fitted, 3);
    await expect(parentEdge, "parent unchanged").toHaveCount(1);

    // The zoom button, pressed with the pointer and with the keyboard.
    const zoomIn = page.locator(".react-flow__controls-zoomin");
    for (const press of [() => zoomIn.click(), () => zoomIn.press("Enter")]) {
      await fitView(page);
      const center = await centerOf(page, branch);
      await page.mouse.click(center.x, center.y);
      await press();
      await page.waitForTimeout(800);
      await settle(page);
      expect(await readZoom(page), "one zoom step, no jump").toBeLessThan(0.55);
    }
  });

  test("@t1268 K7: a double click with 400 ms between the clicks renames", async ({ page }) => {
    // The page clock stands still between the clicks, so the 400 ms are exact on a slow runner too.
    await page.clock.install();
    await openFittedMap(page, fixture);
    const point = await centerOf(page, await visibleBranch(page));
    const before = await readTransform(page);
    await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1000));
    await page.mouse.move(point.x, point.y);
    await page.mouse.down({ clickCount: 1 });
    await page.mouse.up({ clickCount: 1 });
    await page.clock.runFor(400);
    await page.mouse.down({ clickCount: 2 });
    await page.mouse.up({ clickCount: 2 });
    await page.clock.runFor(700);
    await expect(page.getByTestId("node-rename-input")).toBeVisible();
    expect(await readTransform(page)).toBe(before);
  });
});

test.describe("overview on a phone (#1268)", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test("@t1268 K5: titles readable at 390 px, a tap on a label zooms to its node", async ({ page }) => {
    await openFittedMap(page, fixture);
    expect(await screenFontPx(page, fixture.title)).toBeGreaterThanOrEqual(11);
    const branch = await visibleBranch(page);
    const point = await labelCenter(page, branch);
    await page.touchscreen.tap(point.x, point.y);
    await expectAtNode(page, branch);
  });

  test("@t1268 K9: a double tap on a label zooms to its node", async ({ page }) => {
    // The page clock stands still between the taps, as in K7: the jump of the first tap cannot run before the second.
    await page.clock.install();
    await openFittedMap(page, fixture);
    const branch = await visibleBranch(page);
    const point = await labelCenter(page, branch);
    await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1000));
    await page.touchscreen.tap(point.x, point.y);
    await page.clock.runFor(200);
    await page.touchscreen.tap(point.x, point.y);
    await page.clock.runFor(700);
    await page.clock.resume();
    await expectAtNode(page, branch);
    await expect(page.getByTestId("node-rename-input")).toHaveCount(0);
  });
});
