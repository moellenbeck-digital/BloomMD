import { test, type Page } from "@playwright/test";
import { addChild, expect, finish, node, openDocument, rename, serverTitles, startRun, type Run } from "./offline-helpers";

// @t1248 — input without a standing sync session (cloud storage). The ticket request fails (no network, or
// status 500), the user edits, the network comes back. The edit must reach the server without any action of the
// user, a change another device made meanwhile must survive, and until then a reload has to warn.
// Run: `bun run --cwd apps/app test:e2e:offline-cloud --grep @t1248` (`playwright.offline-cloud.config.ts`).

const TICKET = "**/api/sync-ticket";

/** True when the page asks before it is closed or reloaded. */
const warnsBeforeUnload = (page: Page) =>
  page.evaluate(() => {
    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  });

/** Opens the run's file again while every ticket request fails, so no sync session is ever set up. */
async function openWithoutSession(page: Page, run: Run, failure: "500" | "offline") {
  let failed = 0;
  await page.route(TICKET, (route) => {
    failed += 1;
    return failure === "500" ? route.fulfill({ status: 500, body: "ticket failed" }) : route.abort("internetdisconnected");
  });
  await page.reload();
  await openDocument(page, run, { requireSync: false });
  await expect(node(page, "Alpha")).toBeVisible();
  await expect.poll(() => failed, { message: "the ticket was requested and failed" }).toBeGreaterThan(0);
}

async function expectStoredTitles(run: Run, titles: string[]) {
  await expect.poll(() => serverTitles(run), { timeout: 45_000 }).toEqual(expect.arrayContaining(titles));
}

for (const failure of ["500", "offline"] as const) {
  test(`@t1248 an edit made while the sync ticket fails (${failure}) is saved once it works again`, async ({ browser }, testInfo) => {
    let run: Run | undefined;
    try {
      const started = await startRun(browser, testInfo);
      run = started.run;
      const { a, b } = started;
      await openWithoutSession(a.page, run, failure);
      expect(await warnsBeforeUnload(a.page), "nothing to warn about before an edit").toBe(false);

      await rename(a.page, "Alpha", "Alpha A");
      await expect.soft(a.page.getByTestId("unsaved-no-session"), "the app says that it cannot save").toContainText("not saved");
      expect.soft(await warnsBeforeUnload(a.page), "a reload would lose the edit").toBe(true);

      await a.page.getByTestId("toolbar-reload").click();
      await a.page.waitForTimeout(1_000);
      await expect(node(a.page, "Alpha A"), "the reload button keeps the unsaved edit").toBeVisible();

      // Another device changes the note meanwhile: that change must survive the late save.
      await rename(b.page, "Gamma", "Gamma B");
      await expectStoredTitles(run, ["Gamma B"]);

      await a.page.unroute(TICKET);
      await expectStoredTitles(run, ["Alpha A", "Beta", "Gamma B"]);
      await expect(node(a.page, "Gamma B")).toBeVisible();
      await expect(a.page.getByTestId("unsaved-no-session")).toHaveCount(0);
      expect(await warnsBeforeUnload(a.page), "saved: no warning").toBe(false);

      await a.page.reload();
      await openDocument(a.page, run, { requireSync: false });
      await expect(node(a.page, "Alpha A")).toBeVisible();
      await expect(node(a.page, "Gamma B")).toBeVisible();
    } finally {
      await finish(run, testInfo);
    }
  });
}

test("@t1248 an edit made before the sync server is reached survives the return of the network", async ({ browser }, testInfo) => {
  let run: Run | undefined;
  try {
    const started = await startRun(browser, testInfo);
    run = started.run;
    const { a } = started;
    await a.blockSyncOnly();
    await a.page.reload();
    await openDocument(a.page, run, { requireSync: false });
    await a.page.context().setOffline(true);
    await rename(a.page, "Alpha", "Alpha A");
    await a.goOnline();
    await expectStoredTitles(run, ["Alpha A", "Beta", "Gamma"]);
    await a.page.reload();
    await openDocument(a.page, run, { requireSync: false });
    await expect(node(a.page, "Alpha A")).toBeVisible();
  } finally {
    await finish(run, testInfo);
  }
});

test("@t1248 Save pressed without a session, then the session: the edit stays once, without a conflict copy", async ({ browser }, testInfo) => {
  let run: Run | undefined;
  try {
    const started = await startRun(browser, testInfo);
    run = started.run;
    const { a, b } = started;
    await b.close();
    await openWithoutSession(a.page, run, "500");
    await addChild(a.page, "Alpha", "Delta");
    await rename(a.page, "Beta", "Beta A");
    await a.page.keyboard.press("ControlOrMeta+s");
    await expectStoredTitles(run, ["Delta", "Beta A"]);
    // The same node again after the save: it must not be taken as a conflict with the saved state.
    await rename(a.page, "Beta A", "Beta B");
    await a.page.unroute(TICKET);
    await expect(a.page.getByTestId("sync-status")).toContainText("Synced", { timeout: 45_000 });
    await a.page.reload();
    await openDocument(a.page, run, { requireSync: true, titles: ["Delta", "Beta B"] });
    expect(await serverTitles(run)).toEqual([run.rootTitle, "Alpha", "Beta B", "Delta", "Gamma"].sort());
  } finally {
    await finish(run, testInfo);
  }
});

test("@t1247 text typed in an open field survives a reload of the note that answers late", async ({ browser }, testInfo) => {
  let run: Run | undefined;
  try {
    const started = await startRun(browser, testInfo);
    run = started.run;
    const { a } = started;
    let release: () => void = () => undefined;
    const answer = new Promise<void>((resolve) => (release = resolve));
    let held = 0;
    await a.page.route(`**/api/mindmaps/${run.alphaFile}?*`, async (route) => {
      if (route.request().method() !== "GET") return route.fallback();
      held += 1;
      await answer;
      await route.fallback();
    });
    await a.page.getByTestId("toolbar-reload").click();
    await expect.poll(() => held, { message: "the reload is waiting for the server" }).toBe(1);

    await node(a.page, "Alpha").click();
    await node(a.page, "Alpha").press("r");
    const input = a.page.getByTestId("node-rename-input");
    await input.fill("Alpha typed");
    const answered = a.page.waitForResponse((response) => response.url().includes(run!.alphaFile) && response.request().method() === "GET");
    release();
    await (await answered).finished();
    await a.page.waitForTimeout(1_000);

    await expect(input, "the field stays open with its text").toHaveValue("Alpha typed");
    await input.press("Enter");
    await expectStoredTitles(run, ["Alpha typed", "Beta", "Gamma"]);
  } finally {
    await finish(run, testInfo);
  }
});
