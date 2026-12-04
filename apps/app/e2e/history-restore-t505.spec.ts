import { test, type Page } from "@playwright/test";
import { alphaMarkdown, apiUrl, expect, finish, labels, openClient, openDocument, readHistory, serverTitles, startRun, unique, waitForEmptyRoom, type Run } from "./offline-helpers";

// @t505 — restore from the version-history dialog while the tab stays open (found by #346, fixed by #505, #506, #507).
// Own spec so that it runs on the test system too (`playwright.testsystem.config.ts`, `--grep @t505`): it starts no server and
// needs no port of its own. It creates its account and files through the app (sign-up, API) and removes them in `finish`.
// Locally it runs in `playwright.offline-t346.config.ts` (and the video config) next to @t346, with the tags @t346 and
// @t346-befund kept, so the former @t346 runs lose no coverage. On the test system the sync server needs `SYNC_INTERNAL_KEY`
// (internal restore call between app and sync server, #505). Case and former defect: docs/nachweise/t346.md, "Abweichungen".

// The sync status is only shown from the 2xl breakpoint (1536px).
const VIEWPORT = { width: 1600, height: 820 } as const;

/** Restores the n-th entry of the open version-history dialog (newest first); retries while the sync room is still occupied. */
async function restoreViaUi(page: Page, index: number): Promise<void> {
  const success = page.getByTestId("note-history-success");
  const failure = page.getByTestId("note-history-error");
  await expect
    .poll(
      async () => {
        await page.getByTestId("note-history-restore").nth(index).click();
        await page.getByTestId("note-history-confirm-restore").click();
        await expect(success.or(failure)).toBeVisible();
        return success.isVisible();
      },
      { timeout: 60_000, intervals: [1_500, 2_500, 3_500] },
    )
    .toBe(true);
}

// Restoring a version through the history dialog while the tab stays open (#505, found by #346): the open sync room takes the
// restored version, so neither the stored file nor a second connected device falls back to the replaced state. The main test of
// offline-t346.spec.ts restores with the room empty; this test takes the way a user takes.
// Description and former evidence of the defect: docs/nachweise/t346.md, section "Abweichungen".
test("@t346 @t346-befund @t505 restore from the history dialog with the tab open", async ({ browser }, testInfo) => {
  let run: Run | undefined;
  try {
    const started = await startRun(browser, testInfo, { viewport: VIEWPORT });
    run = started.run;
    await started.a.close();
    await started.b.close();
    await waitForEmptyRoom(run);

    // Setup (a failure here is a real failure of the test, not the defect): overwrite the file through the API so that the
    // original becomes an entry of the history, then open the changed file on A, which stays connected from here on.
    const changed = alphaMarkdown(run).replace(/^## Alpha </m, "## Alpha-X <");
    expect(changed).not.toBe(alphaMarkdown(run));
    const saved = await run.api.request.put(apiUrl(run.alphaFile), { headers: { Origin: run.origin }, data: { markdown: changed, overwrite: true } });
    expect(saved.ok(), `overwrite ${run.alphaFile}: ${saved.status()}`).toBe(true);
    const history = await readHistory(run, run.alphaFile);
    expect(history.revisions.length, "the overwrite created a history entry").toBeGreaterThanOrEqual(1);
    const oldest = history.revisions.length - 1;
    const original = [run.rootTitle, "Alpha", "Beta", "Gamma"].sort();
    const a = await openClient(browser, run, "A", VIEWPORT);
    await openDocument(a.page, run, { requireSync: true, titles: ["Alpha-X", "Beta", "Gamma"] });
    // A second device with the same file stays connected during the restore (#505).
    const b = await openClient(browser, run, "B", VIEWPORT);
    await openDocument(b.page, run, { requireSync: true, titles: ["Alpha-X", "Beta", "Gamma"] });

    // Steps: open the history in the open tab, restore the oldest entry (the original) through the dialog.
    const apiCalls: Array<{ method: string; path: string; status: number; body: string }> = [];
    const consoleMessages: string[] = [];
    a.page.on("console", (message) => { if (["error", "warning"].includes(message.type())) consoleMessages.push(`${message.type()}: ${message.text().slice(0, 200)}`); });
    a.page.on("response", async (response) => {
      const url = new URL(response.url());
      if (!url.pathname.startsWith("/api/")) return;
      apiCalls.push({ method: response.request().method(), path: url.pathname, status: response.status(), body: (await response.text().catch(() => "")).slice(0, 200) });
    });
    await a.page.getByTestId("toolbar-history").click();
    await expect(a.page.getByTestId("note-history-entry")).toHaveCount(history.revisions.length);
    await restoreViaUi(a.page, oldest);
    const dialogMessage = (await a.page.getByTestId("note-history-success").innerText().catch(() => "")).trim();
    await a.page.getByTestId("note-history-close").click();

    // Observation (attached as evidence): what the dialog said, what the node shows, what the stored file contains.
    await new Promise((done) => setTimeout(done, 8_000));
    const observed = {
      secondDevice: await labels(b.page),
      expected: original,
      dialogMessage,
      apiCallsDuringRestore: apiCalls,
      consoleMessages,
      historyEntriesBefore: history.revisions.length,
      historyEntriesAfter: (await readHistory(run, run.alphaFile)).revisions.length,
      nodeLabels: await labels(a.page),
      storedFile: unique(await serverTitles(run)),
    };
    console.log(`T346-BEFUND ${JSON.stringify(observed)}`);
    await testInfo.attach("befund-wiederherstellen-offener-tab.json", { body: JSON.stringify(observed, null, 2), contentType: "application/json" });

    // Expected behaviour: the stored file, the open node and the second device show the restored original, also after a reload.
    expect(observed.storedFile, "stored file after the restore").toEqual(original);
    expect(observed.nodeLabels, "open node after the restore").toEqual(original);
    expect(observed.secondDevice, "second device after the restore").toEqual(original);
    await a.page.reload();
    await openDocument(a.page, run, { requireSync: true, titles: ["Alpha", "Beta", "Gamma"] });
    expect(await labels(a.page), "open node after the reload").toEqual(original);
    expect(unique(await serverTitles(run)), "stored file after the reload").toEqual(original);
  } finally {
    await finish(run, testInfo);
  }
});
