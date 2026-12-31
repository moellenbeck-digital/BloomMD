import { test, type Page } from "@playwright/test";
import { addChild, apiUrl, expect, finish, node, openDocument, serverTitles, startRun, type Run } from "./offline-helpers";

// @t1221 — renaming an open mind map (cloud storage): switching back while the rename is still under way, and
// a second device that keeps the note open.
// Run: `bun run --cwd apps/app test:e2e:offline-cloud --grep @t1221` (`playwright.offline-cloud.config.ts`).

async function startRename(page: Page, filename: string, title: string) {
  await page.getByTitle(/Open file browser|Datei-Browser/).click();
  await page.locator(`[data-testid="file-drawer-item"][data-filename="${filename}"]`).click({ button: "right", position: { x: 24, y: 18 } });
  await page.getByTestId("file-context-rename").click();
  await page.getByTestId("rename-mindmap-input").fill(title);
  await page.getByTestId("rename-mindmap-submit").click();
}

const cloudFiles = async (run: Run) => {
  const response = await run.api.request.get("/api/mindmaps");
  return ((await response.json()) as { files: Array<{ filename: string }> }).files.map((file) => file.filename);
};

test("@t1221 switching back to the note while its rename is under way keeps the new name and later input", async ({ browser }, testInfo) => {
  let run: Run | undefined;
  try {
    const started = await startRun(browser, testInfo);
    run = started.run;
    const { a, b } = started;
    await b.close();
    const title = `Neu ${run.tag}`;
    let release = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    let held = false;
    await a.page.route(`**/api/mindmaps/${run.alphaFile}*`, async (route) => {
      if (route.request().method() !== "PATCH") return route.fallback();
      held = true;
      await gate;
      await route.fallback();
    });
    const answered = a.page.waitForResponse((response) => response.request().method() === "PATCH" && response.url().includes(run!.alphaFile));

    // Rename at the root node: the sidebar dialog is modal and would not let the user switch notes.
    const root = node(a.page, run.rootTitle);
    await root.dispatchEvent("click");
    await root.press("r");
    const input = a.page.getByTestId("node-rename-input");
    await input.fill(title);
    await input.press("Enter");
    await expect.poll(() => held, { message: "the rename is under way" }).toBe(true);
    // Away to the other note and back again, while the server has not answered the rename.
    await openDocument(a.page, { ...run, alphaFile: run.compareFile, rootTitle: `Offline Vergleich ${run.tag}` }, { requireSync: true, titles: ["Alpha", "Beta"] });
    await a.page.getByTitle(/Open file browser|Datei-Browser/).click();
    await a.page.locator(`[data-testid="file-drawer-open-file"][data-filename="${run.alphaFile}"]`).press("Enter");
    await a.page.waitForTimeout(3_000);
    release();

    expect((await answered).status(), "the rename is not refused because of the own reopened note").toBe(200);
    await expect(node(a.page, title), "the reopened note shows the new title").toBeVisible();
    const files = await cloudFiles(run);
    const renamed = files.find((file) => file.includes(run!.tag) && file !== run!.compareFile)!;
    expect(renamed, "the file has the new name").not.toBe(run.alphaFile);
    await expect(a.page.getByTestId("sync-status")).toContainText(/Synced|Synchronisiert/);
    await addChild(a.page, "Alpha", "Danach getippt");
    await expect
      .poll(() => serverTitles({ ...run!, alphaFile: renamed }), { message: "input after the switch reaches the server" })
      .toEqual(expect.arrayContaining([title, "Danach getippt"]));
  } finally {
    await finish(run, testInfo);
  }
});

test("@t1221 a rename refused because another device has the note open says so", async ({ browser }, testInfo) => {
  let run: Run | undefined;
  try {
    const started = await startRun(browser, testInfo);
    run = started.run;
    const { a } = started;
    const answered = a.page.waitForResponse((response) => response.request().method() === "PATCH" && response.url().includes(run!.alphaFile));
    await startRename(a.page, run.alphaFile, `Neu ${run.tag}`);
    expect(await (await answered).json()).toMatchObject({ code: "SYNC_ROOM_ACTIVE" });
    await expect(a.page.getByTestId("rename-mindmap-dialog")).toContainText(/another device|anderen Gerät/);
    await a.page.screenshot({ path: testInfo.outputPath("rename-refused.png") });
    await expect.poll(() => serverTitles(run!)).toContain(run.rootTitle);
  } finally {
    await finish(run, testInfo);
  }
});

/** Renames the open note at its root node (no dialog, so the user can go on working). */
async function renameAtRoot(page: Page, rootTitle: string, title: string) {
  const root = node(page, rootTitle);
  await root.dispatchEvent("click");
  await root.press("r");
  const input = page.getByTestId("node-rename-input");
  await input.fill(title);
  await input.press("Enter");
}

async function openOtherNote(page: Page, run: Run) {
  await openDocument(page, { ...run, alphaFile: run.compareFile, rootTitle: `Offline Vergleich ${run.tag}` }, { requireSync: false });
}

test("@t1221 a delete refused because another device has the note open says so", async ({ browser }, testInfo) => {
  let run: Run | undefined;
  try {
    const started = await startRun(browser, testInfo);
    run = started.run;
    const { a } = started;
    const answered = a.page.waitForResponse((response) => response.request().method() === "DELETE" && response.url().includes(run!.alphaFile));
    await a.page.getByTitle(/Open file browser|Datei-Browser/).click();
    await a.page.locator(`[data-testid="file-drawer-item"][data-filename="${run.alphaFile}"]`).click({ button: "right", position: { x: 24, y: 18 } });
    await a.page.getByTestId("file-context-delete").click();
    await a.page.getByTestId("file-context-confirm-delete").click();
    expect(await (await answered).json()).toMatchObject({ code: "SYNC_ROOM_ACTIVE" });
    await expect(a.page.getByTestId("app-notice")).toContainText(/another device|anderen Gerät/);
    expect(await cloudFiles(run)).toContain(run.alphaFile);
  } finally {
    await finish(run, testInfo);
  }
});

test("@t1221 a failed second connect after a rename is tried again", async ({ browser }, testInfo) => {
  let run: Run | undefined;
  try {
    const started = await startRun(browser, testInfo);
    run = started.run;
    const { a, b } = started;
    await b.close();
    let failed = 0;
    await a.page.route("**/api/sync-ticket", (route) => {
      if (failed > 0) return route.fallback();
      failed += 1;
      return route.fulfill({ status: 500, body: "test: no ticket" });
    });
    const title = `Neu ${run.tag}`;
    await renameAtRoot(a.page, run.rootTitle, title);
    await expect.poll(() => failed, { message: "the connect after the rename failed" }).toBe(1);
    await expect(a.page.getByTestId("sync-status")).toContainText(/Synced|Synchronisiert/, { timeout: 30_000 });
    await addChild(a.page, "Alpha", "Nach zweitem Versuch");
    const renamed = (await cloudFiles(run)).find((file) => file.includes(run!.tag) && file !== run!.compareFile)!;
    await expect.poll(() => serverTitles({ ...run!, alphaFile: renamed })).toEqual(expect.arrayContaining([title, "Nach zweitem Versuch"]));
  } finally {
    await finish(run, testInfo);
  }
});

test("@t1221 switching notes while the rename still saves does not make two saves collide", async ({ browser }, testInfo) => {
  let run: Run | undefined;
  try {
    const started = await startRun(browser, testInfo);
    run = started.run;
    const { a, b } = started;
    await b.close();
    // No sync session from here on: the app saves the note itself.
    await a.page.route("**/api/sync-ticket", (route) => route.fulfill({ status: 500, body: "test: no ticket" }));
    await a.page.reload();
    await openDocument(a.page, run, { requireSync: false });
    await addChild(a.page, "Alpha", "Vor Umbenennen");
    let release = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    let writes = 0;
    await a.page.route(`**/api/mindmaps/${run.alphaFile}*`, async (route) => {
      if (route.request().method() !== "PUT") return route.fallback();
      writes += 1;
      if (writes === 1) await gate;
      await route.fallback();
    });
    const answered = a.page.waitForResponse((response) => response.request().method() === "PATCH" && response.url().includes(run!.alphaFile));
    const title = `Neu ${run.tag}`;
    await renameAtRoot(a.page, run.rootTitle, title);
    await expect.poll(() => writes, { message: "the rename saves the note" }).toBeGreaterThan(0);
    // The click only: the other note appears once the held save is answered (saves run one after the other).
    await a.page.getByTitle(/Open file browser|Datei-Browser/).click();
    await a.page.getByTestId("file-browser-search").fill(`Offline Vergleich ${run.tag}`);
    await a.page.locator(`[data-testid="file-drawer-open-file"][data-filename="${run.compareFile}"]`).click();
    await a.page.waitForTimeout(3_000);
    release();
    expect((await answered).status()).toBe(200);
    await expect(node(a.page, `Offline Vergleich ${run.tag}`)).toBeVisible();
    await expect(a.page.getByTestId("conflict-dialog")).toHaveCount(0);
    const renamed = (await cloudFiles(run)).find((file) => file.includes(run!.tag) && file !== run!.compareFile)!;
    await expect.poll(() => serverTitles({ ...run!, alphaFile: renamed })).toEqual(expect.arrayContaining([title, "Vor Umbenennen"]));
  } finally {
    await finish(run, testInfo);
  }
});

test("@t1221 a rename that fails after switching notes takes the title back", async ({ browser }, testInfo) => {
  let run: Run | undefined;
  try {
    const started = await startRun(browser, testInfo);
    run = started.run;
    const { a, b } = started;
    await b.close();
    let release = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    let held = false;
    await a.page.route(`**/api/mindmaps/${run.alphaFile}*`, async (route) => {
      if (route.request().method() !== "PATCH") return route.fallback();
      held = true;
      await gate;
      await route.fulfill({ status: 500, json: { error: "test: rename failed" } });
    });
    await renameAtRoot(a.page, run.rootTitle, `Neu ${run.tag}`);
    await expect.poll(() => held, { message: "the rename is under way" }).toBe(true);
    await openOtherNote(a.page, run);
    release();
    await expect(a.page.getByTestId("app-notice")).toContainText(/Could not rename|nicht umbenannt/);
    await expect.poll(() => serverTitles(run!), { timeout: 30_000 }).toContain(run.rootTitle);
    expect(await serverTitles(run)).not.toContain(`Neu ${run.tag}`);
  } finally {
    await finish(run, testInfo);
  }
});

/** Holds the rename, goes to the other note and clicks the renamed one again, so that its opening waits. */
async function openWhileRenameIsHeld(a: { page: Page }, run: Run, answer?: { status: number; json: object }) {
  let release = () => {};
  const gate = new Promise<void>((resolve) => (release = resolve));
  let held = false;
  await a.page.route(`**/api/mindmaps/${run.alphaFile}*`, async (route) => {
    if (route.request().method() !== "PATCH") return route.fallback();
    held = true;
    await gate;
    if (answer) await route.fulfill(answer);
    else await route.fallback();
  });
  const answered = a.page.waitForResponse((response) => response.request().method() === "PATCH" && response.url().includes(run.alphaFile));
  await renameAtRoot(a.page, run.rootTitle, `Neu ${run.tag}`);
  await expect.poll(() => held, { message: "the rename is under way" }).toBe(true);
  await openDocument(a.page, { ...run, alphaFile: run.compareFile, rootTitle: `Offline Vergleich ${run.tag}` }, { requireSync: true, titles: ["Alpha", "Beta"] });
  await a.page.getByTitle(/Open file browser|Datei-Browser/).click();
  await a.page.locator(`[data-testid="file-drawer-open-file"][data-filename="${run.alphaFile}"]`).press("Enter");
  return { release: () => release(), answered };
}

test("@t1221 a later choice wins over the note that waits for its rename", async ({ browser }, testInfo) => {
  let run: Run | undefined;
  try {
    const started = await startRun(browser, testInfo);
    run = started.run;
    const { a, b } = started;
    await b.close();
    const { release, answered } = await openWhileRenameIsHeld(a, run);
    // The note still on screen, chosen again at its tab.
    const tab = a.page.locator(`[data-testid="mindmap-tab"][data-filename="${run.compareFile}"]`);
    await tab.click();
    release();
    expect((await answered).status()).toBe(200);
    await a.page.waitForTimeout(3_000);
    await expect(tab).toHaveAttribute("aria-selected", "true");
    await expect(node(a.page, `Offline Vergleich ${run.tag}`)).toBeVisible();
  } finally {
    await finish(run, testInfo);
  }
});

test("@t1221 switching back to a note whose rename fails opens it under the old name", async ({ browser }, testInfo) => {
  let run: Run | undefined;
  try {
    const started = await startRun(browser, testInfo);
    run = started.run;
    const { a, b } = started;
    await b.close();
    const { release } = await openWhileRenameIsHeld(a, run, { status: 500, json: { error: "test: rename failed" } });
    release();
    await expect(node(a.page, run.rootTitle), "the note opens with its old title").toBeVisible({ timeout: 30_000 });
    await expect(a.page.locator(`[data-testid="mindmap-tab"][data-filename="${run.alphaFile}"]`)).toHaveAttribute("aria-selected", "true");
    expect(await cloudFiles(run)).toContain(run.alphaFile);
  } finally {
    await finish(run, testInfo);
  }
});

test("@t1221 a rename refused while the note is still being saved says so", async ({ browser }, testInfo) => {
  let run: Run | undefined;
  try {
    const started = await startRun(browser, testInfo);
    run = started.run;
    const { a, b } = started;
    await b.close();
    await a.page.route(`**/api/mindmaps/${run.alphaFile}*`, async (route) => {
      if (route.request().method() !== "PATCH") return route.fallback();
      await route.fulfill({ status: 409, json: { code: "SYNC_ROOM_PENDING" } });
    });
    await startRename(a.page, run.alphaFile, `Neu ${run.tag}`);
    await expect(a.page.getByTestId("rename-mindmap-dialog")).toContainText(/still being saved|noch gespeichert/);
  } finally {
    await finish(run, testInfo);
  }
});

// @t1223 — the name is taken: the unique index of the database refuses the rename, not a mock.
for (const [locale, message] of [
  ["de", "Eine Notiz mit diesem Namen gibt es schon."],
  ["en", "A note with this name already exists."],
] as const) {
  test(`@t1223 renaming to the name of another note says so and keeps the old title (${locale})`, async ({ browser }, testInfo) => {
    let run: Run | undefined;
    try {
      const started = await startRun(browser, testInfo);
      run = started.run;
      const { a, b } = started;
      await b.close();
      // /app takes its language from `?lang=`.
      await a.page.goto(`/app?lang=${locale}`);
      await openDocument(a.page, run);
      const answered = a.page.waitForResponse((response) => response.request().method() === "PATCH" && response.url().includes(run!.alphaFile));

      await startRename(a.page, run.alphaFile, `Offline Vergleich ${run.tag}`);

      const answer = await answered;
      expect(answer.status()).toBe(409);
      expect(await answer.json()).toMatchObject({ code: "DOCUMENT_FILENAME_CONFLICT" });
      await expect(a.page.getByTestId("rename-mindmap-dialog")).toContainText(message);
      await a.page.screenshot({ path: testInfo.outputPath(`rename-taken-${locale}.png`) });
      await expect(node(a.page, run.rootTitle), "the canvas shows the old title").toBeVisible();
      await expect
        .poll(async () => {
          const stored = await run!.api.request.get(apiUrl(run!.alphaFile));
          return ((await stored.json()) as { frontmatter?: { title?: string } }).frontmatter?.title;
        }, { message: "the server keeps the old title" })
        .toBe(run.rootTitle);
      expect(await serverTitles(run)).toContain(run.rootTitle);
      expect(await cloudFiles(run)).toEqual(expect.arrayContaining([run.alphaFile, run.compareFile]));
    } finally {
      await finish(run, testInfo);
    }
  });
}
