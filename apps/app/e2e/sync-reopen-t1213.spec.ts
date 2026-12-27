import { test, type Page } from "@playwright/test";
import {
  addChild, alphaMarkdown, apiUrl, expect, expectQueued, finish, node, openClient, openDocument, readServerDocument, restoreViaDialog, serverTitles, startRun,
  waitForEmptyRoom, type Client, type Run,
} from "./offline-helpers";

// @t1213 — opening the note that is already on screen, or loading it again, must not end its sync session:
// input typed afterwards reaches the server and the second device, and survives a page reload.
// Runs in file mode (`playwright.offline.config.ts`) and database mode (`playwright.offline-cloud.config.ts`).

/** Types a node on A right away and proves that it left the device: B shows it live and the app has stored it. */
async function typedInputArrives(run: Run, a: Client, b: Client, title: string) {
  await addChild(a.page, run.rootTitle, title);
  await expect(node(b.page, title), `second device shows ${title}`).toBeVisible();
  await expect.poll(async () => (await serverTitles(run)).includes(title), { message: `server has ${title}`, timeout: 20_000 }).toBe(true);
}

/** Reloads the page and expects every title to still be there. */
async function survivesPageReload(run: Run, page: Page, titles: string[]) {
  await page.reload();
  await openDocument(page, run, { requireSync: true, titles });
}

async function clickInFileList(run: Run, page: Page) {
  await page.getByTitle(/Open file browser|Datei-Browser/).click();
  await page.getByTestId("file-browser-search").fill(run.rootTitle);
  await page.locator(`[data-testid="file-drawer-open-file"][data-filename="${run.alphaFile}"]`).click();
  if (await page.getByTestId("file-drawer").isVisible().catch(() => false)) await page.keyboard.press("Escape");
}

async function pickInCommandPalette(run: Run, page: Page) {
  await node(page, run.rootTitle).click();
  await page.keyboard.press("ControlOrMeta+k");
  await page.getByTestId("command-palette-input").fill(run.alphaFile);
  await page.getByTestId("command-palette-item-mindmap").first().click();
  await expect(page.getByTestId("command-palette")).toBeHidden();
}

test("@t1213 clicking the open note again keeps the session", async ({ browser }, testInfo) => {
  let run: Run | undefined;
  try {
    const started = await startRun(browser, testInfo);
    run = started.run;
    const { a, b } = started;

    await addChild(a.page, run.rootTitle, "Eins");
    await clickInFileList(run, a.page);
    await expect(node(a.page, "Eins")).toBeVisible();
    await typedInputArrives(run, a, b, "Zwei");

    await pickInCommandPalette(run, a.page);
    await typedInputArrives(run, a, b, "Drei");

    await expect(a.page.getByTestId("sync-status")).toContainText("Synced");
    await survivesPageReload(run, a.page, ["Eins", "Zwei", "Drei"]);
  } finally {
    await finish(run, testInfo);
  }
});

test("@t1213 loading the open note again joins the session again", async ({ browser }, testInfo) => {
  let run: Run | undefined;
  try {
    const started = await startRun(browser, testInfo);
    run = started.run;
    const { a, b } = started;

    await addChild(a.page, run.rootTitle, "Eins");
    await a.page.getByTestId("toolbar-reload").click();
    await expect(a.page.getByTestId("sync-status")).toContainText("Synced", { timeout: 30_000 });
    await expect(node(a.page, "Eins")).toBeVisible();
    await typedInputArrives(run, a, b, "Zwei");

    // The other direction: what the second device types arrives here.
    await addChild(b.page, run.rootTitle, "Von-B");
    await expect(node(a.page, "Von-B")).toBeVisible();

    await survivesPageReload(run, a.page, ["Eins", "Zwei", "Von-B"]);
  } finally {
    await finish(run, testInfo);
  }
});

test("@t1213 loading the open note again without a network keeps the session", async ({ browser }, testInfo) => {
  let run: Run | undefined;
  try {
    const started = await startRun(browser, testInfo);
    run = started.run;
    const { a, b } = started;

    await typedInputArrives(run, a, b, "Eins");
    await a.goOffline();
    const failed = a.page.waitForEvent("requestfailed", (request) => request.url().includes(run!.alphaFile));
    await a.page.getByTestId("toolbar-reload").click();
    await failed;
    await addChild(a.page, run.rootTitle, "Zwei");
    await expectQueued(a.page);

    await a.goOnline();
    await expect.poll(async () => (await serverTitles(run!)).includes("Zwei"), { message: "server has Zwei", timeout: 20_000 }).toBe(true);
    await expect(node(b.page, "Zwei"), "second device").toBeVisible();
    await typedInputArrives(run, a, b, "Drei");
    await survivesPageReload(run, a.page, ["Eins", "Zwei", "Drei"]);
  } finally {
    await finish(run, testInfo);
  }
});

test("@t1213 input after restoring a version reaches the server", async ({ browser }, testInfo) => {
  let run: Run | undefined;
  try {
    const started = await startRun(browser, testInfo);
    run = started.run;
    // One earlier version in the history: a save through the API while nobody has the note open.
    await started.a.close();
    await started.b.close();
    await waitForEmptyRoom(run);
    const version = (await readServerDocument(run, run.alphaFile)).storage?.version;
    const saved = await run.api.request.put(apiUrl(run.alphaFile), {
      headers: { Origin: run.origin },
      data: { markdown: `${alphaMarkdown(run)}\n## Später <!-- bloommd:id=off-later -->\n`, expectedVersion: version },
    });
    expect(saved.ok(), `save: ${saved.status()} ${await saved.text()}`).toBe(true);

    const a = await openClient(browser, run, "A");
    await openDocument(a.page, run, { requireSync: true, titles: ["Später"] });
    await a.page.getByTestId("toolbar-history").click();
    await expect(a.page.getByTestId("note-history-entry").first()).toBeVisible();
    await restoreViaDialog(a.page, 0);
    await a.page.getByTestId("note-history-close").click();
    await expect(node(a.page, "Später")).toHaveCount(0);
    await expect(a.page.getByTestId("sync-status")).toContainText("Synced", { timeout: 30_000 });

    const b = await openClient(browser, run, "B");
    await openDocument(b.page, run);
    await typedInputArrives(run, a, b, "Danach");
    await survivesPageReload(run, a.page, ["Danach"]);
  } finally {
    await finish(run, testInfo);
  }
});
