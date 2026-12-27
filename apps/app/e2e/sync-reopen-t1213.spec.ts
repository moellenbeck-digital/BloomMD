import { test, type Page } from "@playwright/test";
import { addChild, expect, finish, node, openDocument, serverTitles, startRun, type Client, type Run } from "./offline-helpers";

// @t1213 — opening the note that is already on screen must not end its sync session:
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
