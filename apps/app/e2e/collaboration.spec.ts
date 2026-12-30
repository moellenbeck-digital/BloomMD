import { expect, test, type Browser, type BrowserContext, type Locator, type Page, type WebSocketRoute } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

const PASSWORD = "Testpass12345";
const workspaceFile = resolve(process.cwd(), "../../.qa/playwright-collaboration-workspace/shared.md");

function uniqueEmail(label: string) {
  return `collab-${label}-${Date.now()}-${Math.random().toString(36).slice(2)}@bloommd.local`;
}

async function preparePage(page: Page) {
  await page.addInitScript(() => {
    window.localStorage.setItem("bloommd-theme", "light");
    window.localStorage.setItem("bloommd_onboarding_seen", "1");
    (window as unknown as { __bloommdSyncEvents: unknown[] }).__bloommdSyncEvents = [];
    window.addEventListener("bloommd:sync:connect", (event) => {
      (window as unknown as { __bloommdSyncEvents: unknown[] }).__bloommdSyncEvents.push({ type: "connect", detail: (event as CustomEvent).detail });
    });
    window.addEventListener("bloommd:sync:status", (event) => {
      (window as unknown as { __bloommdSyncEvents: unknown[] }).__bloommdSyncEvents.push({ type: "status", detail: (event as CustomEvent).detail });
    });
  });
}

async function syncEvents(page: Page) {
  return page.evaluate(() => (window as unknown as { __bloommdSyncEvents?: unknown[] }).__bloommdSyncEvents ?? []);
}

async function signUpAndOpenApp(browser: Browser, label: string, expectTimeout?: number) {
  const context = await browser.newContext();
  try {
    return await signUpInContext(context, label, expectTimeout);
  } catch (error) {
    // A failed start must not leave a connected page behind: in a retry it would count as a ghost user (#1146).
    await context.close().catch(() => undefined);
    throw error;
  }
}

async function signUpAndOpenPair(browser: Browser, labelA: string, labelB: string) {
  const clientA = await signUpAndOpenApp(browser, labelA);
  try {
    const clientB = await signUpAndOpenApp(browser, labelB);
    return { clientA, clientB };
  } catch (error) {
    // Client A must not stay connected when B fails to start: it would be a ghost user in the next attempt.
    await clientA.context.close().catch(() => undefined);
    throw error;
  }
}

/** Sync frames of one client that wait while `on` is set, so that two clients can write without knowing each other. */
type Hold = { on: boolean; queue: Array<() => void>; last?: number };

async function signUpInContext(context: BrowserContext, label: string, expectTimeout?: number, hold?: Hold) {
  const wait = expectTimeout === undefined ? undefined : { timeout: expectTimeout };
  const page = await context.newPage();
  let syncRoute: WebSocketRoute | null = null;
  await page.routeWebSocket(/\/ws\//, (route) => {
    syncRoute = route;
    const server = route.connectToServer();
    if (hold) {
      const pass = (send: () => void) => { hold.last = Date.now(); if (hold.on) hold.queue.push(send); else send(); };
      route.onMessage((message) => pass(() => server.send(message)));
      server.onMessage((message) => pass(() => route.send(message)));
    }
    route.onClose(() => {
      if (syncRoute === route) syncRoute = null;
    });
  });
  await preparePage(page);
  const configResponse = await page.request.get("/api/config");
  expect(configResponse.ok()).toBe(true);
  const config = await configResponse.json() as { syncUrl?: string };
  expect(config.syncUrl ?? "").toContain(process.env.PLAYWRIGHT_COLLAB_SYNC_PORT ?? "4611");
  await page.goto("/signup?next=%2Fapp%3Flang%3Den&lang=en");
  await page.getByLabel("Name").fill(`Collab ${label}`);
  await page.getByLabel("Email").fill(uniqueEmail(label));
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByTestId("signup-consent").check();
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page).toHaveURL((url) => url.pathname === "/app", wait);
  await expect(page.getByTestId("mindmap-canvas")).toBeVisible(wait);
  await expect(page.locator('[data-node-label="Collaboration Shared"]').first()).toBeVisible(wait);
  await expect(page.getByTestId("sync-status"), `Sync events: ${JSON.stringify(await syncEvents(page))}`).toContainText("Synced", wait);
  return {
    context,
    page,
    closeSyncConnection: async () => {
      if (!syncRoute) throw new Error("No active sync WebSocket route found.");
      await syncRoute.close({ code: 1000, reason: "test interruption" });
    },
  };
}

// Cold start (#1146): on a fresh CI runner `next dev` compiles /signup and /app on the first visit,
// which can take longer than the 12 s expect timeout. One full sign-up before the first test compiles
// those routes and the auth path, so the tests below measure sync and not compilation.
test.beforeAll(async ({ browser }) => {
  test.setTimeout(400_000); // covers four expectations of 90 s each plus sign-up
  try {
    const warmup = await signUpAndOpenApp(browser, "warmup", 90_000);
    // The node editor is loaded on demand; without this, `next dev` compiles it in the middle of a @t1306 test.
    await warmup.page.locator('[data-node-label="Collaboration Shared"]').first().click();
    await warmup.page.keyboard.press("Alt+Enter");
    await expect(warmup.page.getByTestId("node-editor")).toBeVisible({ timeout: 90_000 });
    await warmup.context.close();
  } catch (error) {
    // Only the compilation matters here. A broken app fails the tests below with their own messages;
    // a failure in this hook would only move the cold-start flake from the first test into the hook.
    console.warn("[collaboration warm-up] did not finish:", error instanceof Error ? error.message : error);
  }
});

test("two clients exchange awareness, sync edits and persist Markdown", async ({ browser }) => {
  // Retry #1 of this test once saw a third user in the room ("Synced(3)"). The cause is not proven. The server
  // removes a user on close, so a leftover count falls to 2 within a few seconds; this window waits for that.
  test.setTimeout(90_000);
  const { clientA, clientB } = await signUpAndOpenPair(browser, "a", "b");

  try {
    await expect(clientA.page.getByTestId("sync-status")).toContainText("(2)", { timeout: 30_000 });
    await expect(clientB.page.getByTestId("sync-status")).toContainText("(2)", { timeout: 30_000 });

    await clientA.page.locator('[data-node-label="Branch A"]').first().click();
    await expect(
      clientB.page.locator('[data-node-label="Branch A"]').first().getByTestId("remote-user-presence"),
    ).toBeVisible();
    await expect(clientB.page.getByTestId("sync-presence-user").first()).toHaveText(/^[A-Z0-9?]{1,2}$/);
    await expect(clientB.page.getByTestId("sync-presence-user").first()).toHaveAttribute("title", /\S+/);
    await expect(
      clientB.page.locator('[data-node-label="Branch A"]').first().getByTestId("remote-user-presence-badge"),
    ).toHaveText(/^[A-Z0-9?]{1,2}$/);

    const branchB = clientA.page.locator('[data-node-label="Branch B"]').first();
    await branchB.click();
    await branchB.press("r");
    const renameInput = clientA.page.getByTestId("node-rename-input");
    await expect(renameInput).toBeVisible();
    await renameInput.fill("Branch B synced");
    await renameInput.press("Enter");

    await expect(clientB.page.locator('[data-node-label="Branch B synced"]').first()).toBeVisible();

    await expect
      .poll(async () => readFile(workspaceFile, "utf8"), { timeout: 5000 })
      .toContain("## Branch B synced");

    await clientB.context.close();
    const clientC = await signUpAndOpenApp(browser, "c");
    try {
      await expect(clientC.page.locator('[data-node-label="Branch B synced"]').first()).toBeVisible();
      await expect(clientC.page.getByTestId("sync-status")).toContainText("Synced");
    } finally {
      await clientC.context.close();
    }
  } finally {
    await clientA.context.close();
    await clientB.context.close().catch(() => undefined);
  }
});

test("recovers one remote client after a browser network interruption", async ({ browser }) => {
  const client = await signUpAndOpenApp(browser, "reconnect");

  try {
    await client.closeSyncConnection();

    await expect(client.page.getByTestId("sync-status")).toContainText("Reconnecting...", { timeout: 12_000 });

    await expect(client.page.getByTestId("sync-status")).toContainText("Synced", { timeout: 12_000 });

    const statuses = (await syncEvents(client.page))
      .filter((event): event is { type: string; detail: { status?: string } } => {
        if (!event || typeof event !== "object") return false;
        const candidate = event as { type?: unknown; detail?: unknown };
        return candidate.type === "status" && Boolean(candidate.detail) && typeof candidate.detail === "object";
      })
      .map((event) => event.detail.status)
      .filter((status): status is string => Boolean(status));
    expect(statuses.filter((status) => status === "reconnecting")).toHaveLength(1);
    expect(statuses.at(-1)).toBe("connected");
  } finally {
    await client.context.close();
  }
});

// @t46 — Änderungen per WebSocket müssen im Sync-Server persistiert werden (Reload, Raumabbau, Tab-Schluss).
// Der Test-Sync-Server läuft mit SYNC_PERSIST_DEBOUNCE=250 und SYNC_DESTROY_DELAY=1000 (playwright.collaboration.config.ts).
// Alle Clients teilen shared.md, und der Server bleibt über die Tests hinweg an. Deshalb benennen diese Tests Knoten
// `collab-a` per Id um (nie über den Titel) und vergeben je Aufruf einen eigenen Titel: wiederholbar mit Retries.
const T46_NODE_ID = "collab-a";
const SYNC_HEALTH_URL = `http://localhost:${process.env.PLAYWRIGHT_COLLAB_SYNC_PORT ?? "4611"}/health`;

function t46Label(tag: string) {
  return `T46 ${tag} ${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

function nodeByLabel(page: Page, label: string) {
  return page.locator(`[data-node-label="${label}"]`).first();
}

async function renameT46Node(page: Page, label: string) {
  const node = page.locator(`[data-node-id="${T46_NODE_ID}"]`).first();
  await node.click();
  await node.press("r");
  const renameInput = page.getByTestId("node-rename-input");
  await expect(renameInput).toBeVisible();
  await renameInput.fill(label);
  await renameInput.press("Enter");
  await expect(nodeByLabel(page, label)).toBeVisible();
}

async function reloadSynced(page: Page) {
  await page.reload();
  await expect(page.getByTestId("mindmap-canvas")).toBeVisible();
  await expect(page.getByTestId("sync-status")).toContainText("Synced");
}

async function syncHealth() {
  const response = await fetch(SYNC_HEALTH_URL);
  return await response.json() as { status: string; rooms: number; clients: number; persistenceFailures: number };
}

async function expectPersistedInFile(label: string) {
  await expect.poll(async () => readFile(workspaceFile, "utf8"), { timeout: 10_000 }).toContain(`## ${label}`);
}

async function expectRoomsTornDown() {
  // SYNC_DESTROY_DELAY=1000: Raum ist erst weg, wenn /health keinen Raum und keinen Client mehr meldet.
  await expect.poll(async () => (await syncHealth()).rooms, { timeout: 15_000 }).toBe(0);
}

test("@t46 rename at client A is persisted: reload at A and at B shows the new state", async ({ browser }) => {
  const { clientA, clientB } = await signUpAndOpenPair(browser, "t46-reload-a", "t46-reload-b");

  try {
    const label = t46Label("reload");
    await renameT46Node(clientA.page, label);
    await expect(nodeByLabel(clientB.page, label)).toBeVisible();
    await expectPersistedInFile(label);

    await reloadSynced(clientA.page);
    await expect(nodeByLabel(clientA.page, label)).toBeVisible();

    await reloadSynced(clientB.page);
    await expect(nodeByLabel(clientB.page, label)).toBeVisible();
  } finally {
    await clientA.context.close();
    await clientB.context.close();
  }
});

test("@t46 state survives room teardown after all clients left", async ({ browser }) => {
  const { clientA, clientB } = await signUpAndOpenPair(browser, "t46-teardown-a", "t46-teardown-b");
  const label = t46Label("teardown");

  try {
    await renameT46Node(clientA.page, label);
    await expect(nodeByLabel(clientB.page, label)).toBeVisible();
    await expectPersistedInFile(label);
  } finally {
    await clientA.context.close();
    await clientB.context.close();
  }

  await expectRoomsTornDown();
  expect((await syncHealth()).persistenceFailures).toBe(0);

  const clientC = await signUpAndOpenApp(browser, "t46-teardown-c");
  try {
    await expect(nodeByLabel(clientC.page, label)).toBeVisible();
    await expect(clientC.page.getByTestId("sync-status")).toContainText("Synced");
    expect(await readFile(workspaceFile, "utf8")).toContain(`## ${label}`);
  } finally {
    await clientC.context.close();
  }
});

test("@t46 change right before closing the tab is persisted", async ({ browser }) => {
  const clientA = await signUpAndOpenApp(browser, "t46-close-a");
  const label = t46Label("close");

  try {
    await renameT46Node(clientA.page, label);
    // Kein Warten auf Sync oder Datei: Tab schließt innerhalb des Debounce-Fensters (250 ms).
    await clientA.page.close();
  } finally {
    await clientA.context.close();
  }

  await expectRoomsTornDown();
  await expectPersistedInFile(label);

  const clientD = await signUpAndOpenApp(browser, "t46-close-d");
  try {
    await expect(nodeByLabel(clientD.page, label)).toBeVisible();
  } finally {
    await clientD.context.close();
  }
});

test("@t46 editing continues after reload without error and the next reload shows the newest state", async ({ browser }) => {
  const { clientA, clientB } = await signUpAndOpenPair(browser, "t46-edit-a", "t46-edit-b");

  try {
    const first = t46Label("edit-1");
    await renameT46Node(clientA.page, first);
    await expect(nodeByLabel(clientB.page, first)).toBeVisible();
    await expectPersistedInFile(first);

    await reloadSynced(clientA.page);
    await expect(nodeByLabel(clientA.page, first)).toBeVisible();

    const second = t46Label("edit-2");
    await renameT46Node(clientA.page, second);
    await expect(nodeByLabel(clientB.page, second)).toBeVisible();
    await expectPersistedInFile(second);
    expect(await readFile(workspaceFile, "utf8")).not.toContain(`## ${first}`);

    // Weder Fehler- noch Konfliktzustand: Sync-Status bleibt "Synced", der Server meldet keinen Speicherfehler.
    await expect(clientA.page.getByTestId("sync-status")).toContainText("Synced");
    await expect(clientA.page.getByTestId("sync-status")).not.toContainText(/fail|conflict|error|offline/i);
    expect(await syncHealth()).toMatchObject({ status: "ok", persistenceFailures: 0 });

    await reloadSynced(clientA.page);
    await expect(nodeByLabel(clientA.page, second)).toBeVisible();
    await expect(nodeByLabel(clientA.page, first)).toHaveCount(0);

    await reloadSynced(clientB.page);
    await expect(nodeByLabel(clientB.page, second)).toBeVisible();
    await expect(nodeByLabel(clientB.page, first)).toHaveCount(0);
  } finally {
    await clientA.context.close();
    await clientB.context.close();
  }
});

// #1306 — the notice after a concurrent rename: in the narrow and in the low layout every control stays reachable.
async function openTouchClient(browser: Browser, label: string) {
  const context = await browser.newContext({ viewport: { width: 900, height: 800 }, hasTouch: true, isMobile: true });
  const hold: Hold = { on: false, queue: [] };
  try {
    await context.addInitScript(() => window.localStorage.setItem("bloommd:analytics-consent:v1", "rejected"));
    const client = await signUpInContext(context, label, undefined, hold);
    // The Next.js development badge is not part of the app.
    await client.page.addStyleTag({ content: "nextjs-portal { display: none !important }" });
    return { ...client, hold };
  } catch (error) {
    await context.close().catch(() => undefined);
    throw error;
  }
}

type TouchClient = Awaited<ReturnType<typeof openTouchClient>>;

/** Both rename the same node unaware of each other; returns the one whose title was replaced. */
async function concurrentRename(a: TouchClient, b: TouchClient) {
  const titles = [t46Label("notice-a"), t46Label("notice-b")] as const;
  // "Synced" comes before the handshake has ended. Holding frames during it would turn the renames into an offline
  // reconcile (conflict copy or refusal) instead of two concurrent writes, so wait until both connections are quiet.
  await expect.poll(() => Date.now() - Math.max(a.hold.last ?? 0, b.hold.last ?? 0), { intervals: [250] }).toBeGreaterThan(1_000);
  a.hold.on = b.hold.on = true;
  await renameT46Node(a.page, titles[0]);
  await renameT46Node(b.page, titles[1]);
  for (const { hold } of [a, b]) {
    hold.on = false;
    for (const send of hold.queue.splice(0)) send();
  }
  await expect.poll(async () => await a.page.getByTestId("replaced-title-notice").count() + await b.page.getByTestId("replaced-title-notice").count()).toBe(1);
  const aLost = await a.page.getByTestId("replaced-title-notice").count() === 1;
  return aLost
    ? { loser: a, winner: b, lost: titles[0], kept: titles[1] }
    : { loser: b, winner: a, lost: titles[1], kept: titles[0] };
}

/** Whether the element is what a tap on its centre and near its corners would hit. */
async function reachable(locator: Locator) {
  return locator.evaluate((element) => {
    const box = element.getBoundingClientRect();
    return [[0.5, 0.5], [0.2, 0.2], [0.8, 0.2], [0.2, 0.8], [0.8, 0.8]].every(([x, y]) =>
      element.contains(document.elementFromPoint(box.left + box.width * x!, box.top + box.height * y!)));
  });
}

async function expectControlsReachable(page: Page) {
  await expect(page.getByTestId("replaced-title-notice")).toBeInViewport({ ratio: 1 });
  for (const id of ["replaced-title-restore", "replaced-title-dismiss"]) {
    await expect.poll(() => reachable(page.getByTestId(id)), { message: id }).toBe(true);
  }
  const zoom = page.locator(".react-flow__controls button");
  expect(await zoom.count()).toBeGreaterThanOrEqual(3);
  for (let index = 0; index < await zoom.count(); index += 1) {
    await expect.poll(() => reachable(zoom.nth(index)), { message: `zoom button ${index}` }).toBe(true);
  }
  // At least one row of touch buttons of the toolbar stays.
  const toolbar = await page.getByTestId("view-mode-toggle").boundingBox();
  expect(toolbar!.height).toBeGreaterThanOrEqual(54);
}

for (const layout of [
  { name: "900 px wide with the editor", size: { width: 900, height: 800 }, editor: true },
  { name: "low (740x360) with the editor", size: { width: 740, height: 360 }, editor: true },
]) {
  test(`@t1306 replaced-title notice, touch, ${layout.name}`, async ({ browser }) => {
    test.setTimeout(120_000);
    const a = await openTouchClient(browser, "t1306-a");
    let b: TouchClient | undefined;
    try {
      b = await openTouchClient(browser, "t1306-b");
      const { loser, winner, lost, kept } = await concurrentRename(a, b);
      const page = loser.page;
      await page.setViewportSize(layout.size);
      if (layout.editor) {
        await page.locator(`[data-node-id="${T46_NODE_ID}"]`).first().dispatchEvent("click");
        await page.keyboard.press("Alt+Enter");
        await expect(page.getByTestId("node-editor")).toBeVisible();
        // Opening the editor moves the focus into it; wait for that before moving it on.
        await expect.poll(() => page.evaluate(() => Boolean(document.activeElement?.closest('[data-testid="node-editor"]')))).toBe(true);
      }
      await expectControlsReachable(page);
      await expect(nodeByLabel(page, kept)).toBeVisible();

      const nodes = page.locator(".react-flow__node");
      const count = await nodes.count();
      const restore = page.getByTestId("replaced-title-restore");
      await restore.focus();
      await restore.press("Enter");
      await expect(nodeByLabel(page, lost)).toBeVisible();
      await expect(nodeByLabel(winner.page, lost)).toBeVisible();
      await expect(page.getByTestId("replaced-title-notice")).toHaveCount(0);
      // The focus stays in the app: the next Tab and Enter add nothing to the shared map.
      await expect(page.getByTestId("view-mode-map")).toBeFocused();
      await page.keyboard.press("Enter");
      await page.keyboard.press("Tab");
      await expect(nodes).toHaveCount(count);
    } finally {
      // A failing close must not replace the error of the step that hung until the test timeout.
      await a.context.close().catch(() => undefined);
      await b?.context.close().catch(() => undefined);
    }
  });
}
