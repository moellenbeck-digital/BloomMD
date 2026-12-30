import { test, type Page } from "@playwright/test";
import { addChild, alphaMarkdown, apiUrl, expect, finish, node, openDocument, serverTitles, startRun, type Client, type Run } from "./offline-helpers";

// @t1213 — opening the note that is already on screen must not end its sync session:
// input typed afterwards reaches the server and the second device, and survives a page reload.
// Without a session (no ticket, or the connection failed for good) the same click saves and loads the note.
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

/** Changes the stored note from outside the two clients, as another device or an agent would. */
async function addHeadingThroughApi(run: Run, title: string) {
  const url = apiUrl(run.alphaFile);
  const headers = { Origin: run.origin };
  const stored = (await (await run.api.request.get(url, { headers })).json()) as { storage?: { version?: number } };
  const response = await run.api.request.put(url, {
    headers,
    data: { markdown: `${alphaMarkdown(run)}\n## ${title}\n`, expectedVersion: stored.storage?.version },
  });
  expect(response.ok(), `write ${run.alphaFile}: ${response.status()}`).toBe(true);
}

/** Types on A while it has no session and proves that the click on the open note stores the input. */
async function clickStoresInput(run: Run, page: Page, title: string) {
  await addChild(page, run.rootTitle, title);
  expect(await serverTitles(run), "without a session the input stays on the device").not.toContain(title);
  await clickInFileList(run, page);
  await expect.poll(async () => (await serverTitles(run)).includes(title), { message: `server has ${title}`, timeout: 20_000 }).toBe(true);
}

// Tickets only exist with the database storage.
test("@t1213 @cloud-only ticket 500: clicking the open note again saves and loads", async ({ browser }, testInfo) => {
  let run: Run | undefined;
  try {
    const started = await startRun(browser, testInfo);
    run = started.run;
    const { a, b } = started;
    await b.close();
    await a.page.route("**/api/sync-ticket", (route) => route.fulfill({ status: 500, body: "test: no ticket" }));
    await a.page.reload();
    await openDocument(a.page, run, { requireSync: false });
    await expect(node(a.page, "Alpha")).toBeVisible();

    await clickStoresInput(run, a.page, "Eins");

    await addHeadingThroughApi(run, "Von außen");
    await clickInFileList(run, a.page);
    await expect(node(a.page, "Von außen")).toBeVisible();
  } finally {
    await finish(run, testInfo);
  }
});

test("@t1213 @cloud-only failed connection: clicking the open note again saves it", async ({ browser }, testInfo) => {
  let run: Run | undefined;
  try {
    const started = await startRun(browser, testInfo);
    run = started.run;
    const { a, b } = started;
    await b.close();
    // 4004 is final for the provider: it stops reconnecting, but stays in the store.
    await a.dropConnection(4004);
    await expect(a.page.getByRole("button", { name: "Reconnect" })).toBeVisible();

    await clickStoresInput(run, a.page, "Eins");
    await a.page.reload();
    await openDocument(a.page, run, { requireSync: true, titles: ["Eins"] });
  } finally {
    await finish(run, testInfo);
  }
});
