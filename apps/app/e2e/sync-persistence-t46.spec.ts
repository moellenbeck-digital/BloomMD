import { expect, test, type Browser, type BrowserContext, type Page, type TestInfo, type WebSocketRoute } from "@playwright/test";

/**
 * @t46 — WebSocket changes must be persisted by the sync server (reload, reconnect, room teardown, tab close),
 * verified against a running test system (`playwright.testsystem.config.ts`, sync server reachable via /api/config).
 * Counterpart of the four `@t46` cases in `collaboration.spec.ts`, which need their own sync server and a local file.
 *
 * Only the UI and the sync server's /health are used. Test data: one throwaway account per client
 * (`e2e-t46-…@bloommd.local`; the test system answers POST /api/account/delete with 401, so they stay, deletion is
 * attempted anyway) and one node that is renamed to a unique `T46 …` label and renamed back afterwards (reset).
 * Before every case, leftover `T46 …` nodes of a former run are renamed back to "Overloads" (#1107).
 * Do not start this spec while a second @t46 run uses the same test system: both runs rename nodes in the one shared
 * workspace, and the reset before each case would rename the other run's `T46 …` node back (Refs #1107, #1150).
 * Not checkable here: the persisted file/database content itself and the error path of a failing save (unit-tested in
 * packages/sync).
 */

const PASSWORD = "Testpass12345";
const ORIGINAL_LABEL = "Overloads";

type Client = { context: BrowserContext; page: Page; email: string; closeSyncConnection: () => Promise<void> };

function uniqueEmail(label: string) {
  return `e2e-t46-${label}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@bloommd.local`;
}

function t46Label(tag: string) {
  return `T46 ${tag} ${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

function nodeByLabel(page: Page, label: string) {
  return page.locator(`[data-node-label="${label}"]`).first();
}

async function signUpAndOpenApp(browser: Browser, label: string): Promise<Client> {
  const context = await browser.newContext();
  const page = await context.newPage();
  let syncRoute: WebSocketRoute | null = null;
  await page.routeWebSocket(/\/ws\/|:\d+\/?$/, (route) => {
    syncRoute = route;
    route.connectToServer();
    route.onClose(() => {
      if (syncRoute === route) syncRoute = null;
    });
  });
  await page.addInitScript(() => {
    window.localStorage.setItem("bloommd-theme", "light");
    window.localStorage.setItem("bloommd_onboarding_seen", "1");
  });
  const email = uniqueEmail(label);
  await page.goto("/signup?next=%2Fapp%3Flang%3Den&lang=en");
  await page.getByLabel("Name").fill(`T46 ${label}`);
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByTestId("signup-consent").check();
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page).toHaveURL((url) => url.pathname === "/app");
  await expect(page.getByTestId("mindmap-canvas")).toBeVisible();
  await expect(page.getByTestId("sync-status")).toContainText("Synced");
  return {
    context,
    page,
    email,
    closeSyncConnection: async () => {
      if (!syncRoute) throw new Error("No active sync WebSocket route found.");
      await syncRoute.close({ code: 1000, reason: "test interruption" });
    },
  };
}

/** Closes the client and tries to delete its throwaway account (best effort, see file header). */
async function dispose(browser: Browser, client: Client) {
  const origin = new URL(client.page.url() === "about:blank" ? "http://localhost" : client.page.url()).origin;
  const response = await client.context.request
    .post("/api/account/delete", {
      headers: { Origin: origin },
      form: { confirmation: client.email, password: PASSWORD },
      maxRedirects: 0,
    })
    .catch(() => null);
  void browser;
  await client.context.close().catch(() => undefined);
  return response?.status();
}

async function renameNode(page: Page, from: string, to: string) {
  const node = nodeByLabel(page, from);
  await expect(node).toBeVisible();
  // On a freshly opened canvas the viewport is sometimes not fitted yet (empty canvas, node outside of it, #562):
  // fit the view first, then wait until the node is really inside the viewport.
  if (!(await node.evaluate((el) => { const r = el.getBoundingClientRect(); return r.top >= 0 && r.left >= 0 && r.bottom <= window.innerHeight && r.right <= window.innerWidth; }))) {
    await page.locator(".react-flow__controls-fitview").click();
    await expect(node).toBeInViewport();
  }
  await node.click();
  await node.press("r");
  const renameInput = page.getByTestId("node-rename-input");
  await expect(renameInput).toBeVisible();
  await renameInput.fill(to);
  await renameInput.press("Enter");
  await expect(nodeByLabel(page, to)).toBeVisible();
}

async function reloadSynced(page: Page) {
  await page.reload();
  await expect(page.getByTestId("mindmap-canvas")).toBeVisible();
  await expect(page.getByTestId("sync-status")).toContainText("Synced");
}

async function syncHealth(browser: Browser) {
  const context = await browser.newContext();
  try {
    const config = (await (await context.request.get("/api/config")).json()) as { syncUrl: string };
    const url = new URL(config.syncUrl);
    url.protocol = url.protocol === "wss:" ? "https:" : "http:";
    url.pathname = "/health";
    const response = await context.request.get(url.toString());
    return (await response.json()) as { status: string; rooms: number; clients: number; persistenceFailures: number; pendingPersistenceRooms: number };
  } finally {
    await context.close();
  }
}

/**
 * Expects the sync server to drop all rooms within 60 s (expectation unchanged). On failure the /health state is reported
 * twice, right before waiting ("vorDemAbbau") and after the 60 s ("nach60s": `rooms`, `clients`, `persistenceFailures`, …),
 * in the error message and as attachment `sync-health-raumabbau.json` — it tells apart rooms kept by other clients on the
 * shared test system (`clients` > 0) from rooms kept by failed persistence (`persistenceFailures` > 0, #760/#783).
 */
async function expectRoomsTornDown(browser: Browser, testInfo: TestInfo) {
  const started = Date.now();
  const before = await syncHealth(browser).catch((error: unknown) => ({ fehler: String(error) }));
  try {
    await expect.poll(async () => (await syncHealth(browser)).rooms, { timeout: 60_000, intervals: [1000] }).toBe(0);
  } catch (error) {
    const after = await syncHealth(browser).catch((failure: unknown) => ({ fehler: String(failure) }));
    const report = JSON.stringify({ vorDemAbbau: before, nach60s: after, gewartetMs: Date.now() - started }, null, 2);
    await testInfo.attach("sync-health-raumabbau.json", { body: report, contentType: "application/json" });
    throw new Error(`Sync-Räume nicht abgebaut. /health:\n${report}\n\n${error instanceof Error ? error.message : String(error)}`);
  }
}

/** Reset: whatever `T46 …` label is left in the shared workspace goes back to the original title and stays there. */
async function resetNode(browser: Browser, leftover: string[]) {
  const client = await signUpAndOpenApp(browser, "reset");
  try {
    for (const label of leftover) {
      if ((await nodeByLabel(client.page, label).count()) > 0) await renameNode(client.page, label, ORIGINAL_LABEL);
    }
    await reloadSynced(client.page);
    await expect(nodeByLabel(client.page, ORIGINAL_LABEL)).toBeVisible();
  } finally {
    await dispose(browser, client);
  }
}

/** Labels of all `T46 …` nodes in the workspace the client has open (prefix search, #1107). */
async function leftoverLabels(page: Page): Promise<string[]> {
  return page.locator('[data-node-label^="T46 "]').evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-node-label") ?? ""));
}

/**
 * What the client sees when "Overloads" is missing after the rename back and the reload (#798): all `T46 …` nodes of its
 * workspace (a `T46 …` label that is not ours points to a second @t46 run on the same test system), whether "Overloads"
 * is there, the sync status and /health. Every part is collected on its own, so one failing lookup hides none of the others.
 */
async function describeClientView(browser: Browser, page: Page, expected: string) {
  const attempt = async <T>(read: () => Promise<T>) => read().catch((failure: unknown) => ({ fehler: String(failure) }));
  return {
    zeit: new Date().toLocaleString("de-DE", { timeZone: "Europe/Berlin" }),
    erwartet: expected,
    url: await attempt(async () => page.url()),
    syncStatus: await attempt(() => page.getByTestId("sync-status").innerText({ timeout: 2000 })),
    overloadsVorhanden: await attempt(async () => (await nodeByLabel(page, ORIGINAL_LABEL).count()) > 0),
    knotentitelT46: await attempt(() => leftoverLabels(page)),
    knotentitel: await attempt(() => page.locator("[data-node-label]").evaluateAll((nodes) => nodes.slice(0, 60).map((node) => node.getAttribute("data-node-label") ?? ""))),
    health: await attempt(() => syncHealth(browser)),
  };
}

/**
 * Last step of the teardown cases: "Overloads" is visible after the reload (expectation and timeout unchanged). If it is
 * not, the message of the failed expectation stays first, followed by what the client sees, and the same report is attached
 * as `overloads-fehlt-nach-neuladen.json` (#798).
 */
async function expectOriginalVisibleAfterReload(browser: Browser, testInfo: TestInfo, page: Page) {
  try {
    await expect(nodeByLabel(page, ORIGINAL_LABEL)).toBeVisible();
  } catch (error) {
    const report = JSON.stringify(await describeClientView(browser, page, ORIGINAL_LABEL), null, 2);
    await testInfo.attach("overloads-fehlt-nach-neuladen.json", { body: report, contentType: "application/json" }).catch(() => undefined);
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`${message}\n\nSicht des Clients nach Zurückbenennen und Neuladen:\n${report}`, { cause: error });
  }
}

/**
 * Before every case (#1107): all `T46 …` nodes a former run left in the shared workspace go back to "Overloads". Without
 * this, one failed reset (a run aborted by timeout, a lost connection) makes every following run fail at its precondition
 * ("Overloads" missing) and the failure keeps itself alive. The flow of the cases itself is unchanged.
 */
async function resetLeftovers(browser: Browser) {
  const client = await signUpAndOpenApp(browser, "reset-pre");
  try {
    for (let attempt = 0; attempt < 10; attempt++) {
      const [label] = await leftoverLabels(client.page);
      if (!label) break;
      await renameNode(client.page, label, ORIGINAL_LABEL);
    }
    await reloadSynced(client.page);
    expect(await leftoverLabels(client.page)).toEqual([]);
    await expect(nodeByLabel(client.page, ORIGINAL_LABEL)).toBeVisible();
  } finally {
    await dispose(browser, client);
  }
}

/**
 * After a failed test only: rename the leftover back. A failing reset is recorded and must not replace the error of the
 * test itself — in the finally block it would hide which step failed (#798).
 */
async function restoreAfterFailure(browser: Browser, testInfo: TestInfo, leftover: string) {
  await resetNode(browser, [leftover]).catch(async (error: unknown) => {
    console.warn(`Reset of "${leftover}" failed: ${String(error)}`);
    await testInfo.attach("reset-failed.txt", { body: String(error), contentType: "text/plain" });
  });
}

test.describe.configure({ mode: "serial" });
test.setTimeout(150_000);
// Playwright has no action limit by default: a click that never succeeds then only ends with the 150 s test timeout,
// which does not name the step (#798). The test timeout stays unchanged.
test.use({ actionTimeout: 30_000, navigationTimeout: 45_000 });

test.beforeEach(async ({ browser }) => {
  await resetLeftovers(browser);
});

test("@t46 rename at client A is persisted: reload at A and B shows it, editing continues afterwards", async ({ browser }, testInfo) => {
  const clientA = await signUpAndOpenApp(browser, "reload-a");
  const clientB = await signUpAndOpenApp(browser, "reload-b");
  const first = t46Label("reload-1");
  const second = t46Label("reload-2");
  let current = ORIGINAL_LABEL;
  try {
    await expect(nodeByLabel(clientA.page, ORIGINAL_LABEL)).toBeVisible();
    await renameNode(clientA.page, ORIGINAL_LABEL, first);
    current = first;
    await expect(nodeByLabel(clientB.page, first)).toBeVisible();

    await reloadSynced(clientA.page);
    await expect(nodeByLabel(clientA.page, first)).toBeVisible();
    await reloadSynced(clientB.page);
    await expect(nodeByLabel(clientB.page, first)).toBeVisible();

    await renameNode(clientA.page, first, second);
    current = second;
    await expect(nodeByLabel(clientB.page, second)).toBeVisible();
    await expect(clientA.page.getByTestId("sync-status")).not.toContainText(/fail|conflict|error|offline/i);
    await reloadSynced(clientA.page);
    await expect(nodeByLabel(clientA.page, second)).toBeVisible();
    await expect(nodeByLabel(clientA.page, first)).toHaveCount(0);
    await reloadSynced(clientB.page);
    await expect(nodeByLabel(clientB.page, second)).toBeVisible();

    await renameNode(clientA.page, second, ORIGINAL_LABEL);
    current = ORIGINAL_LABEL;
  } finally {
    await dispose(browser, clientA);
    await dispose(browser, clientB);
    if (current !== ORIGINAL_LABEL) await restoreAfterFailure(browser, testInfo, current);
  }
});

test("@t46 change survives a dropped sync connection: reconnect keeps it, reload shows it", async ({ browser }, testInfo) => {
  const clientA = await signUpAndOpenApp(browser, "reconnect-a");
  const clientB = await signUpAndOpenApp(browser, "reconnect-b");
  const label = t46Label("reconnect");
  let current = ORIGINAL_LABEL;
  try {
    await renameNode(clientA.page, ORIGINAL_LABEL, label);
    current = label;
    await expect(nodeByLabel(clientB.page, label)).toBeVisible();

    await clientB.closeSyncConnection();
    await expect(clientB.page.getByTestId("sync-status")).toContainText("Reconnecting...", { timeout: 12_000 });
    await expect(clientB.page.getByTestId("sync-status")).toContainText("Synced", { timeout: 20_000 });
    await expect(nodeByLabel(clientB.page, label)).toBeVisible();

    await reloadSynced(clientB.page);
    await expect(nodeByLabel(clientB.page, label)).toBeVisible();
    await reloadSynced(clientA.page);
    await expect(nodeByLabel(clientA.page, label)).toBeVisible();

    await renameNode(clientA.page, label, ORIGINAL_LABEL);
    current = ORIGINAL_LABEL;
  } finally {
    await dispose(browser, clientA);
    await dispose(browser, clientB);
    if (current !== ORIGINAL_LABEL) await restoreAfterFailure(browser, testInfo, current);
  }
});

test("@t46 @t760 state survives room teardown after all clients left", async ({ browser }, testInfo) => {
  const clientA = await signUpAndOpenApp(browser, "teardown-a");
  const clientB = await signUpAndOpenApp(browser, "teardown-b");
  const label = t46Label("teardown");
  let current = ORIGINAL_LABEL;
  try {
    await renameNode(clientA.page, ORIGINAL_LABEL, label);
    current = label;
    await expect(nodeByLabel(clientB.page, label)).toBeVisible();
  } finally {
    await dispose(browser, clientA);
    await dispose(browser, clientB);
  }

  await expectRoomsTornDown(browser, testInfo);
  expect((await syncHealth(browser)).persistenceFailures).toBe(0);

  const clientC = await signUpAndOpenApp(browser, "teardown-c");
  try {
    await expect(nodeByLabel(clientC.page, label)).toBeVisible();
    await renameNode(clientC.page, label, ORIGINAL_LABEL);
    current = ORIGINAL_LABEL;
    await reloadSynced(clientC.page);
    await expectOriginalVisibleAfterReload(browser, testInfo, clientC.page);
  } finally {
    await dispose(browser, clientC);
    if (current !== ORIGINAL_LABEL) await restoreAfterFailure(browser, testInfo, current);
  }
});

test("@t46 @t760 change right before closing the tab is persisted", async ({ browser }, testInfo) => {
  const clientA = await signUpAndOpenApp(browser, "close-a");
  const label = t46Label("close");
  let current = ORIGINAL_LABEL;
  try {
    await renameNode(clientA.page, ORIGINAL_LABEL, label);
    current = label;
    // No wait for sync: the tab closes inside the persist debounce window.
    await clientA.page.close();
  } finally {
    await dispose(browser, clientA);
  }

  await expectRoomsTornDown(browser, testInfo);
  expect((await syncHealth(browser)).persistenceFailures).toBe(0);

  const clientD = await signUpAndOpenApp(browser, "close-d");
  try {
    await expect(nodeByLabel(clientD.page, label)).toBeVisible();
    await renameNode(clientD.page, label, ORIGINAL_LABEL);
    current = ORIGINAL_LABEL;
    await reloadSynced(clientD.page);
    await expectOriginalVisibleAfterReload(browser, testInfo, clientD.page);
  } finally {
    await dispose(browser, clientD);
    if (current !== ORIGINAL_LABEL) await restoreAfterFailure(browser, testInfo, current);
  }
});
