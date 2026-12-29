import { test, type Browser, type Page, type TestInfo } from "@playwright/test";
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

const checkmark = (page: Page) => page.getByTestId("toolbar-save").locator("svg.lucide-check");

/** Remembers whether the save button showed its checkmark at any time from now on. */
async function watchCheckmark(page: Page) {
  await page.evaluate(() => {
    const observer = new MutationObserver(() => {
      if (!document.querySelector('[data-testid="toolbar-save"] svg.lucide-check')) return;
      observer.disconnect();
      document.body.dataset.checkmark = "seen";
    });
    observer.observe(document.body, { subtree: true, childList: true, attributes: true });
  });
  return () => page.evaluate(() => document.body.dataset.checkmark === "seen");
}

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
    await expect(checkmark(a.page)).toBeVisible();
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

/** A holds a save of the edited note and moves on to the comparison note. */
async function switchWhileSaving(browser: Browser, testInfo: TestInfo, saves: 1 | 2) {
  const { run, a, b } = await startRun(browser, testInfo);
  await b.close();
  await openCompareNote(a, run);
  await expect(node(a.page, `Offline Vergleich ${run.tag}`)).toBeVisible();
  await openDocument(a.page, run);
  await cutSync(a);
  await rename(a.page, "Alpha", "Alpha von A");

  const written: string[] = [];
  let release: () => void = () => undefined;
  const held = new Promise<void>((resolve) => (release = resolve));
  await a.page.route("**/api/mindmaps/**", async (route) => {
    if (route.request().method() !== "PUT") return route.continue();
    written.push(decodeURIComponent(new URL(route.request().url()).pathname.split("/").pop() ?? ""));
    if (written.length > 1) return route.continue();
    const response = await route.fetch();
    await held;
    await route.fulfill({ response });
  });
  for (let save = 0; save < saves; save += 1) await a.page.keyboard.press("ControlOrMeta+s");
  await expect.poll(() => written.length).toBe(1);
  await a.page.locator(`[data-testid="mindmap-tab-close"][data-filename="${run.alphaFile}"]`).click();
  await a.page.getByTestId("mindmap-tab-close-discard").click();
  await expect(node(a.page, `Offline Vergleich ${run.tag}`)).toBeVisible();
  return { run, a, written, release: () => release() };
}

test("@t1251 file mode: a waiting save stays with its note", async ({ browser }, testInfo) => {
  let run: Run | undefined;
  try {
    const started = await switchWhileSaving(browser, testInfo, 2);
    run = started.run;
    const { a, written, release } = started;
    const before = await serverTitles(run, run.compareFile);
    const checked = await watchCheckmark(a.page);
    release();
    await a.page.waitForTimeout(3_000);
    expect(await serverTitles(run, run.compareFile), "the other note is unchanged").toEqual(before);
    expect(written, "no write to the other note").toEqual([run.alphaFile]);
    await expect(node(a.page, `Offline Vergleich ${run.tag}`)).toBeVisible();
    await expect(a.page.getByTestId("conflict-dialog")).toHaveCount(0);
    expect(await checked(), "no checkmark on the other note").toBe(false);
  } finally {
    await finish(run, testInfo);
  }
});

test("@t1251 file mode: a save answer applies to its note only", async ({ browser }, testInfo) => {
  let run: Run | undefined;
  try {
    const started = await switchWhileSaving(browser, testInfo, 1);
    run = started.run;
    const { a, release } = started;
    await rename(a.page, "Beta", "Beta neu");
    await expect(a.page.getByTestId("mindmap-tab-unsaved")).toBeVisible();
    const answered = a.page.waitForResponse((response) => response.request().method() === "PUT");
    const checked = await watchCheckmark(a.page);
    release();
    await (await answered).finished();
    await a.page.waitForTimeout(1_000);
    await expect(a.page.getByTestId("mindmap-tab-unsaved"), "the edit is still unsaved").toBeVisible();
    expect(await checked(), "no checkmark on the other note").toBe(false);
  } finally {
    await finish(run, testInfo);
  }
});

test("@t1251 file mode: loading the saved version applies to its note only", async ({ browser }, testInfo) => {
  let run: Run | undefined;
  try {
    const started = await startRun(browser, testInfo);
    run = started.run;
    const { a, b } = started;
    await openCompareNote(a, run);
    await expect(node(a.page, `Offline Vergleich ${run.tag}`)).toBeVisible();
    await openDocument(a.page, run);
    await cutSync(a);
    await rename(b.page, "Beta", "Beta von B");
    await expect.poll(() => titles(run!), { timeout: 20_000 }).toContain("Beta von B");
    await b.close();
    await rename(a.page, "Alpha", "Alpha von A");
    await a.page.keyboard.press("ControlOrMeta+s");
    await expect(a.page.getByTestId("conflict-dialog")).toBeVisible();

    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    let asked = 0;
    await a.page.route(alphaUrl(run), async (route) => {
      if (route.request().method() !== "GET") return route.fallback();
      asked += 1;
      await held;
      await route.fallback();
    });
    await a.page.getByTestId("conflict-reload").click();
    await expect.poll(() => asked).toBeGreaterThan(0);
    await a.page.locator(`[data-testid="mindmap-tab-close"][data-filename="${run.alphaFile}"]`).click();
    const discard = a.page.getByTestId("mindmap-tab-close-discard");
    if (await discard.isVisible().catch(() => false)) await discard.click();
    await expect(node(a.page, `Offline Vergleich ${run.tag}`)).toBeVisible();
    release();
    await a.page.waitForTimeout(2_000);
    await expect(node(a.page, `Offline Vergleich ${run.tag}`), "the other note stays").toBeVisible();
    await expect(node(a.page, "Beta von B")).toHaveCount(0);
  } finally {
    await finish(run, testInfo);
  }
});

for (const [during, method] of [["the save on leaving", "PUT"], ["the next note loads", "GET"]] as const) {
  test(`@t1251 file mode: input during ${during} is stored in its note`, async ({ browser }, testInfo) => {
    let run: Run | undefined;
    try {
      const started = await startRun(browser, testInfo);
      run = started.run;
      const { a, b } = started;
      await b.close();
      await cutSync(a);
      await rename(a.page, "Alpha", "Alpha eins");

      let release: () => void = () => undefined;
      const held = new Promise<void>((resolve) => (release = resolve));
      let asked = 0;
      const target = method === "PUT" ? run.alphaFile : run.compareFile;
      await a.page.route((url) => url.pathname === apiUrl(target), async (route) => {
        if (route.request().method() !== method) return route.fallback();
        asked += 1;
        if (asked > 1) return route.fallback();
        const response = await route.fetch();
        await held;
        await route.fulfill({ response });
      });
      await openCompareNote(a, run);
      await expect.poll(() => asked).toBeGreaterThan(0);
      await rename(a.page, "Beta", "Beta zwei");
      release();
      await expect(node(a.page, `Offline Vergleich ${run.tag}`)).toBeVisible();
      await expect.poll(() => titles(run!), { timeout: 20_000 }).toContain("Beta zwei");
      expect(await titles(run)).toContain("Alpha eins");
      expect(await serverTitles(run, run.compareFile)).not.toContain("Beta zwei");
    } finally {
      await finish(run, testInfo);
    }
  });
}
