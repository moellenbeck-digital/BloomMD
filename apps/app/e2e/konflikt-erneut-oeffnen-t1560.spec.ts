import { test, type Page } from "@playwright/test";
import { alphaMarkdown, apiUrl, expect, expectQueued, finish, node, openDocument, rename, serverTitles, startRun, waitForEmptyRoom, type Client, type Run } from "./offline-helpers";

// @t1560 — a note that stands on "document-conflict" (the server refused the device's offline queue for good, #1378) is
// opened again from the file list in the same tab. Before the fix the app loaded it anew: the status and the button
// "Keep as copy" (#1558) vanished and what was typed afterwards was gone after a reload.
//
// Setup, with the real sync server and without faked sync content: device A goes offline and edits Alpha (queued on the
// device). Device B is gone, the room empty. The note is saved anew over the API with other headings (as a restore or an
// outside edit does; the node ids of a file note follow the headings), so the room starts a new history. When A comes
// back, the server refuses its queue with 4014: "File changed externally", and the button appears.
// Runs with `playwright.offline.config.ts` (`bun run --cwd apps/app test:e2e:offline`).

const STATUS = /File changed externally|Datei extern verändert/;

const status = (page: Page) => page.getByTestId("sync-status");
const keepCopy = (page: Page) => page.getByTestId("keep-copy-button");

/** Opens the run's note again through the file browser, like a click on its entry in the file list. */
async function openFromList(client: Client, run: Run) {
  await client.page.getByTitle(/Open file browser|Datei-Browser/).click();
  await client.page.getByTestId("file-browser-search").fill(run.rootTitle);
  await client.page.locator(`[data-testid="file-drawer-open-file"][data-filename="${run.alphaFile}"]`).click();
  if (await client.page.getByTestId("file-drawer").isVisible().catch(() => false)) await client.page.keyboard.press("Escape");
}

/** The note on "document-conflict": A has an unsent edit, the room was rebuilt from a file with other headings. */
async function startConflict(browser: Parameters<typeof startRun>[0], testInfo: Parameters<typeof startRun>[1]) {
  const { run, a, b } = await startRun(browser, testInfo);
  await b.close();
  await a.goOffline();
  await rename(a.page, "Alpha", "Alpha von A");
  await expectQueued(a.page);
  await waitForEmptyRoom(run);

  const changed = alphaMarkdown(run).replace("## Beta ", "## Beta extern ").replace("## Gamma ", "## Gamma extern ");
  const saved = await run.api.request.put(apiUrl(run.alphaFile), { headers: { Origin: run.origin }, data: { markdown: changed, overwrite: true } });
  expect(saved.ok(), `save ${run.alphaFile}: ${saved.status()} ${(await saved.text()).slice(0, 200)}`).toBe(true);

  await a.allowSync();
  await expect
    .poll(async () => {
      const retry = a.page.getByRole("button", { name: "Reconnect" });
      if (!(await status(a.page).innerText().then((text) => STATUS.test(text), () => false)) && (await retry.isVisible().catch(() => false))) await retry.click();
      return status(a.page).innerText();
    }, { message: "the server refuses the queue of device A (document-conflict)", timeout: 60_000, intervals: [500, 1_000] })
    .toMatch(STATUS);
  await expect(keepCopy(a.page)).toBeVisible();
  return { run, a };
}

test("@t1560 K1 opening the conflicted note again from the list keeps the status and the button", async ({ browser }, testInfo) => {
  let run: Run | undefined;
  try {
    const started = await startConflict(browser, testInfo);
    run = started.run;
    const { a } = started;

    await openFromList(a, run);
    await expect(node(a.page, run.rootTitle)).toBeVisible();
    // Give a reload that would (wrongly) happen time to show: it replaces the page state within a moment.
    await a.page.waitForTimeout(3_000);
    await expect(status(a.page)).toContainText(STATUS);
    await expect(keepCopy(a.page)).toBeVisible();
    await expect(node(a.page, "Alpha von A")).toBeVisible();
  } finally {
    await finish(run, testInfo);
  }
});

test("@t1560 K2 input after opening the note again is not lost silently after a reload", async ({ browser }, testInfo) => {
  let run: Run | undefined;
  try {
    const started = await startConflict(browser, testInfo);
    run = started.run;
    const { a } = started;

    await openFromList(a, run);
    await expect(node(a.page, run.rootTitle)).toBeVisible();
    await a.page.waitForTimeout(3_000);
    await expect(keepCopy(a.page)).toBeVisible();

    // Input of a person: the node is on the screen of a note that is still in conflict.
    await rename(a.page, "Alpha von A", "Danach getippt");
    await expectQueued(a.page);

    await a.page.reload();
    await expect(node(a.page, run.rootTitle)).toBeVisible({ timeout: 60_000 });
    await openDocument(a.page, run, { requireSync: false });

    // After the reload the input comes back from the device's queue at once; the sync server only refuses it (4014)
    // again when the new connection is up. So wait for the outcome itself: the note stands visibly in conflict (queue
    // kept, way out there) or the input is stored, with the input still on screen. Nothing is checked once afterwards.
    const reloaded = Date.now();
    let first = "";
    let last = "";
    await expect
      .poll(async () => {
        const text = (await status(a.page).innerText({ timeout: 1_000 }).catch(() => "")).trim();
        const conflict = STATUS.test(text) && (await keepCopy(a.page).isVisible().catch(() => false));
        const stored = (await serverTitles(run!)).includes("Danach getippt");
        const onScreen = await node(a.page, "Danach getippt").isVisible().catch(() => false);
        last = `status "${text}", conflict=${conflict}, stored=${stored}, onScreen=${onScreen}`;
        if (!first) first = `${Date.now() - reloaded} ms after the reload: ${last}`;
        return { ok: (conflict || stored) && onScreen, state: last };
      }, { message: "after the reload: still in conflict with the input on screen, or the input stored and on screen", timeout: 60_000, intervals: [500, 1_000, 2_000] })
      .toMatchObject({ ok: true });
    // Evidence for the run log: what the first look after the reload showed, and when the outcome was reached (#1560).
    console.log(`@t1560 K2 first look ${first}; outcome after ${Date.now() - reloaded} ms: ${last}`);
  } finally {
    await finish(run, testInfo);
  }
});
