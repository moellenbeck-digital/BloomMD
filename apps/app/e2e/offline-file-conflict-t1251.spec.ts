import { test, type Browser, type TestInfo } from "@playwright/test";
import { addChild, apiUrl, expect, expectQueued, finish, node, openDocument, rename, serverTitles, startRun, type Client, type Run } from "./offline-helpers";

// @t1251 — file mode: a save over a note that someone else changed shows the conflict dialog. A file note has
// no version counter, so the save used to replace the other change without a word. Device A loses only the
// sync connection (the app's API stays reachable) and saves by switching to another note.
// Runs with `playwright.offline.config.ts` (`bun run --cwd apps/app test:e2e:offline`).

const titles = async (run: Run) => (await serverTitles(run)).join("|");

/** Leaves the edited note through the file browser, which saves its pending edits first. */
async function openCompareNote(client: Client, run: Run) {
  await client.page.getByTitle(/Open file browser|Datei-Browser/).click();
  await client.page.getByTestId("file-browser-search").fill(`Offline Vergleich ${run.tag}`);
  await client.page.locator(`[data-testid="file-drawer-open-file"][data-filename="${run.compareFile}"]`).click();
}

async function cutSync(client: Client) {
  await client.blockSyncOnly();
  await client.dropConnection();
  await expect(client.page.getByTestId("sync-status")).not.toContainText("Synced");
}

/** A is without sync, B changes the stored note and leaves, A changes its old state and switches notes. */
async function startConflict(browser: Browser, testInfo: TestInfo) {
  const { run, a, b } = await startRun(browser, testInfo);
  await cutSync(a);
  await rename(b.page, "Beta", "Beta von B");
  await expect.poll(() => titles(run), { timeout: 20_000 }).toContain("Beta von B");
  await b.close();
  await rename(a.page, "Alpha", "Alpha von A");
  await openCompareNote(a, run);
  await expect(a.page.getByTestId("conflict-dialog")).toBeVisible();
  expect(await titles(run)).toContain("Beta von B");
  expect(await titles(run)).not.toContain("Alpha von A");
  return { run, a };
}

for (const [choice, kept, dropped] of [
  ["conflict-reload", "Beta von B", "Alpha von A"],
  ["conflict-keep-mine", "Alpha von A", "Beta von B"],
] as const) {
  test(`@t1251 file mode: ${choice} shows and keeps the chosen version, also after further edits`, async ({ browser }, testInfo) => {
    let run: Run | undefined;
    try {
      const started = await startConflict(browser, testInfo);
      run = started.run;
      const { a } = started;

      await a.page.getByTestId(choice).click();
      await expect(a.page.getByTestId("conflict-dialog")).toHaveCount(0);
      await expect(node(a.page, kept)).toBeVisible();
      await expect(node(a.page, dropped)).toHaveCount(0);

      await a.goOnline();
      await rename(a.page, "Gamma", "Gamma danach");
      await expect.poll(() => titles(run!), { timeout: 20_000 }).toContain("Gamma danach");
      expect(await titles(run)).toContain(kept);
      expect(await titles(run)).not.toContain(dropped);

      await a.page.reload();
      await expect(node(a.page, "Gamma danach")).toBeVisible({ timeout: 60_000 });
      await expect(node(a.page, kept)).toBeVisible();
      await expect(node(a.page, dropped)).toHaveCount(0);
      expect(await titles(run)).not.toContain(dropped);
    } finally {
      await finish(run, testInfo);
    }
  });
}

test("@t1251 file mode: no conflict when only the sync server wrote the file since this device read it", async ({ browser }, testInfo) => {
  let run: Run | undefined;
  try {
    const started = await startRun(browser, testInfo);
    run = started.run;
    const { a, b } = started;
    await rename(b.page, "Beta", "Beta von B");
    await expect(node(a.page, "Beta von B")).toBeVisible();
    await expect.poll(() => titles(run!), { timeout: 20_000 }).toContain("Beta von B");
    await b.close();

    await cutSync(a);
    await rename(a.page, "Alpha", "Alpha von A");
    await openCompareNote(a, run);
    await expect(node(a.page, `Offline Vergleich ${run.tag}`)).toBeVisible();
    await expect(a.page.getByTestId("conflict-dialog")).toHaveCount(0);
    expect(await titles(run)).toContain("Alpha von A");
    expect(await titles(run)).toContain("Beta von B");
  } finally {
    await finish(run, testInfo);
  }
});

test("@t1251 file mode: edits queued before a page reload do not replace a change made meanwhile", async ({ browser }, testInfo) => {
  let run: Run | undefined;
  try {
    const started = await startRun(browser, testInfo);
    run = started.run;
    const { a, b } = started;
    await cutSync(a);
    await rename(a.page, "Alpha", "Alpha von A");
    await expectQueued(a.page);
    await rename(b.page, "Beta", "Beta von B");
    await expect.poll(() => titles(run!), { timeout: 20_000 }).toContain("Beta von B");
    await b.close();

    // The reload reads B's file, then the queued edits of A replace it.
    await a.page.reload();
    await openDocument(a.page, run, { requireSync: false });
    await expect(node(a.page, "Alpha von A")).toBeVisible();
    // Restored edits alone are not saved on leaving; the next input is, together with the old state under it.
    await rename(a.page, "Gamma", "Gamma von A");
    await openCompareNote(a, run);
    await expect(a.page.getByTestId("conflict-dialog")).toBeVisible();
    expect(await titles(run)).toContain("Beta von B");
    expect(await titles(run)).not.toContain("Alpha von A");
  } finally {
    await finish(run, testInfo);
  }
});

const alphaUrl = (run: Run) => (url: URL) => url.pathname === apiUrl(run.alphaFile);

/** How often each of these titles is stored. */
const stored = async (run: Run, ...wanted: string[]) => {
  const all = await serverTitles(run);
  return wanted.map((title) => all.filter((entry) => entry === title).length);
};

test("@t1251 file mode: own saves without sync cause no conflict after reopening and no double nodes", async ({ browser }, testInfo) => {
  let run: Run | undefined;
  try {
    const started = await startRun(browser, testInfo);
    run = started.run;
    const { a, b } = started;
    await b.close();
    await cutSync(a);

    // Saved while staying in the note: the new node must not arrive a second time later.
    await addChild(a.page, "Alpha", "Neu ohne Sync");
    await a.page.getByTestId("toolbar-save").click();
    await expect.poll(() => stored(run!, "Neu ohne Sync"), { timeout: 20_000 }).toEqual([1]);

    // Saved by leaving, then opened again and saved once more.
    await rename(a.page, "Beta", "Beta eins");
    await openCompareNote(a, run);
    await expect(node(a.page, `Offline Vergleich ${run.tag}`)).toBeVisible();
    await openDocument(a.page, run, { requireSync: false });
    await rename(a.page, "Gamma", "Gamma zwei");
    await openCompareNote(a, run);
    await expect(node(a.page, `Offline Vergleich ${run.tag}`)).toBeVisible();
    await expect(a.page.getByTestId("conflict-dialog")).toHaveCount(0);

    await openDocument(a.page, run, { requireSync: false });
    await a.goOnline();
    await rename(a.page, "Alpha", "Alpha verbunden");
    await expect.poll(() => titles(run!), { timeout: 20_000 }).toContain("Alpha verbunden");
    expect(await stored(run, "Neu ohne Sync", "Beta eins", "Gamma zwei")).toEqual([1, 1, 1]);
    await expect(a.page.locator('[data-node-label="Neu ohne Sync"]')).toHaveCount(1);
  } finally {
    await finish(run, testInfo);
  }
});

test("@t1251 file mode: a second save before the first answer does not conflict with itself", async ({ browser }, testInfo) => {
  let run: Run | undefined;
  try {
    const started = await startRun(browser, testInfo);
    run = started.run;
    const { a, b } = started;
    await b.close();
    await cutSync(a);
    await rename(a.page, "Alpha", "Alpha eins");

    // The first answer arrives late: the server has written, the page does not know yet.
    let writes = 0;
    await a.page.route(alphaUrl(run), async (route) => {
      if (route.request().method() !== "PUT") return route.continue();
      writes += 1;
      const response = await route.fetch();
      if (writes === 1) await new Promise((resolve) => setTimeout(resolve, 6_000));
      await route.fulfill({ response });
    });
    await a.page.keyboard.press("ControlOrMeta+s");
    await expect.poll(() => titles(run!), { timeout: 20_000 }).toContain("Alpha eins");
    await rename(a.page, "Beta", "Beta zwei");
    await a.page.keyboard.press("ControlOrMeta+s");
    await expect.poll(() => titles(run!), { timeout: 30_000 }).toContain("Beta zwei");
    await expect(a.page.getByTestId("conflict-dialog")).toHaveCount(0);
  } finally {
    await finish(run, testInfo);
  }
});

test("@t1251 file mode: renaming the title while a save is under way renames the file", async ({ browser }, testInfo) => {
  let run: Run | undefined;
  try {
    const started = await startRun(browser, testInfo);
    run = started.run;
    const { a, b } = started;
    await b.close();
    await cutSync(a);
    await addChild(a.page, "Alpha", "Kind vor Umbenennen");

    let writes = 0;
    await a.page.route(alphaUrl(run), async (route) => {
      if (route.request().method() !== "PUT") return route.continue();
      writes += 1;
      const response = await route.fetch();
      if (writes === 1) await new Promise((resolve) => setTimeout(resolve, 8_000));
      await route.fulfill({ response });
    });
    await a.page.keyboard.press("ControlOrMeta+s");
    await expect.poll(() => titles(run!), { timeout: 20_000 }).toContain("Kind vor Umbenennen");

    const renamed = a.page.waitForResponse((response) => response.request().method() === "PATCH", { timeout: 30_000 });
    // As the other cases do: a click would open the note's menu instead of selecting the root.
    const root = node(a.page, run.rootTitle);
    await root.dispatchEvent("click");
    await root.press("r");
    const input = a.page.getByTestId("node-rename-input");
    await input.fill(`Umbenannt ${run.tag}`);
    await input.press("Enter");
    expect((await renamed).status()).toBe(200);
    await expect(a.page.getByTestId("conflict-dialog")).toHaveCount(0);
    await a.page.unrouteAll({ behavior: "wait" });
  } finally {
    await finish(run, testInfo);
  }
});

test("@t1251 file mode: a failed reload of the saved version keeps the queued edits", async ({ browser }, testInfo) => {
  let run: Run | undefined;
  try {
    const started = await startConflict(browser, testInfo);
    run = started.run;
    const { a } = started;

    await a.page.route(alphaUrl(run), (route) => (route.request().method() === "GET" ? route.abort() : route.continue()));
    await a.page.getByTestId("conflict-reload").click();
    // The choice could not be carried out: it is asked again, and nothing was dropped.
    await expect(a.page.getByTestId("conflict-dialog")).toBeVisible();
    await expectQueued(a.page);
    await a.page.unrouteAll({ behavior: "wait" });
    await a.page.getByTestId("conflict-reload").click();
    await expect(a.page.getByTestId("conflict-dialog")).toHaveCount(0);
    await expect(node(a.page, "Beta von B")).toBeVisible();
    await expect(node(a.page, "Alpha von A")).toHaveCount(0);
  } finally {
    await finish(run, testInfo);
  }
});
