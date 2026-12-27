import { test, type Browser, type TestInfo } from "@playwright/test";
import { expect, expectQueued, finish, node, openDocument, rename, serverTitles, startRun, type Client, type Run } from "./offline-helpers";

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
