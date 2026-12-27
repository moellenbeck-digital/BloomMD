import { test, type Page, type Route } from "@playwright/test";
import {
  addChild, expect, finish, LOCAL_PROJECT, node, serverTitles, startRun, type Client, type Run,
} from "./offline-helpers";

// @t1220 — a change of the open document ends in exactly one sync session, and loading the open note
// again (#1213) neither overrides a later note switch nor leaves the old session behind.
// Runs in file mode (`playwright.offline.config.ts`) and database mode (`playwright.offline-cloud.config.ts`).

/** Collects the directory of the open document's path at every attempt to connect by file name. */
const recordConnectDirs = (page: Page) => page.evaluate(() => {
  const dirs: string[] = [];
  (window as unknown as { connectDirs: string[] }).connectDirs = dirs;
  window.addEventListener("bloommd:sync:connect", (event) => {
    dirs.push((event as CustomEvent<{ filePath: string }>).detail.filePath.replace(/[^/\\]*$/, ""));
  });
});
const connectDirs = (page: Page) => page.evaluate(() => (window as unknown as { connectDirs: string[] }).connectDirs);

/** Holds the requests that match, so a test decides when the answer arrives. */
async function hold(page: Page, url: RegExp, method: string) {
  const held: Route[] = [];
  await page.route(url, async (route) => {
    if (route.request().method() === method) held.push(route);
    else await route.fallback();
  });
  return {
    count: () => held.length,
    /** Lets the held requests go one after the other, far enough apart that each answer is handled alone. */
    async release() {
      for (const route of held.splice(0)) {
        const answered = page.waitForEvent("requestfinished", (request) => request === route.request());
        await route.continue();
        await answered;
        await page.waitForTimeout(1_000);
      }
      await page.unroute(url);
    },
  };
}

const fileRequest = (filename: string) => new RegExp(`/api/mindmaps/${filename.replace(/\./g, "\\.")}(\\?.*)?$`);

async function openFromFileList(page: Page, filename: string, search: string) {
  await page.getByTitle(/Open file browser|Datei-Browser/).click();
  await page.getByTestId("file-browser-search").fill(search);
  await page.locator(`[data-testid="file-drawer-open-file"][data-filename="${filename}"]`).click();
  if (await page.getByTestId("file-drawer").isVisible().catch(() => false)) await page.keyboard.press("Escape");
}

async function renameFromFileList(run: Run, page: Page, title: string) {
  await page.getByTitle(/Open file browser|Datei-Browser/).click();
  await page.getByTestId("file-browser-search").fill(run.rootTitle);
  await page.locator(`[data-testid="file-drawer-item"][data-filename="${run.alphaFile}"]`)
    .click({ button: "right", position: { x: 24, y: 18 } });
  await page.getByTestId("file-context-rename").click();
  await page.getByTestId("rename-mindmap-input").fill(title);
  await page.getByTestId("rename-mindmap-submit").click();
}

const synced = (client: Client) => expect(client.page.getByTestId("sync-status")).toContainText("Synced", { timeout: 30_000 });

test("@t1220 renaming the open note ends in exactly one session", async ({ browser }, testInfo) => {
  let run: Run | undefined;
  try {
    const started = await startRun(browser, testInfo);
    run = started.run;
    const { a, b } = started;
    await b.close();
    await synced(a);
    // `run.local` is true for both local stacks; only the project tells folder from database.
    const fileMode = testInfo.project.name === LOCAL_PROJECT;

    // File mode: the path keeps its notation through the rename (#1205). Loading the note again shows
    // the notation the server sent. Database mode connects by ticket and records nothing here.
    await recordConnectDirs(a.page);
    let loadedDirs: string[] = [];
    if (fileMode) {
      await a.page.getByTestId("toolbar-reload").click();
      await expect.poll(async () => (await connectDirs(a.page)).length).toBeGreaterThan(0);
      await synced(a);
      await a.page.waitForTimeout(1_000);
      loadedDirs = await connectDirs(a.page);
      await recordConnectDirs(a.page);
    }

    // Database mode asks for a ticket per connection. Holding the tickets makes every attempt to
    // connect overlap, so two attempts cannot hide behind a lucky timing.
    const tickets = await hold(a.page, /\/api\/sync-ticket$/, "POST");
    const before = a.syncConnections();
    const title = `Umbenannt ${run.tag}`;
    await renameFromFileList(run, a.page, title);
    await expect(node(a.page, title)).toBeVisible();
    if (!fileMode) {
      await expect.poll(() => tickets.count()).toBeGreaterThan(0);
      await a.page.waitForTimeout(1_000);
    }
    await tickets.release();
    if (await a.page.getByTestId("file-drawer").isVisible().catch(() => false)) await a.page.keyboard.press("Escape");
    await synced(a);
    // A second connection would have been opened by now.
    await a.page.waitForTimeout(2_000);
    expect(a.syncConnections() - before, "connections after the rename").toBe(1);
    if (fileMode) {
      const renamedDirs = await connectDirs(a.page);
      expect(renamedDirs.length, "the rename connected").toBeGreaterThan(0);
      expect(new Set(renamedDirs), "path notation after the rename").toEqual(new Set(loadedDirs.slice(-1)));
    }
  } finally {
    await finish(run, testInfo);
  }
});

test("@t1220 a note switch while the open note is loading again wins", async ({ browser }, testInfo) => {
  let run: Run | undefined;
  try {
    const started = await startRun(browser, testInfo);
    run = started.run;
    const { a, b } = started;
    await b.close();
    await synced(a);

    const other = `Offline Vergleich ${run.tag}`;
    // A freshly loaded note: a count of earlier inputs must not be what tells the two notes apart.
    await a.page.getByTestId("toolbar-reload").click();
    await synced(a);
    await a.page.waitForTimeout(1_000);
    const load = await hold(a.page, fileRequest(run.alphaFile), "GET");
    await a.page.getByTestId("toolbar-reload").click();
    await expect.poll(() => load.count()).toBeGreaterThan(0);
    await openFromFileList(a.page, run.compareFile, other);
    await expect(node(a.page, other)).toBeVisible();
    await load.release();

    await expect(node(a.page, other), "the chosen note stays").toBeVisible();
    await expect(node(a.page, run.rootTitle)).toHaveCount(0);
    await synced(a);
    await addChild(a.page, other, "Nach-Wechsel");
    const chosen = { ...run, alphaFile: run.compareFile };
    await expect.poll(async () => (await serverTitles(chosen)).includes("Nach-Wechsel"), { timeout: 20_000 }).toBe(true);
    expect(await serverTitles(run), "the first note is untouched").not.toContain("Nach-Wechsel");
  } finally {
    await finish(run, testInfo);
  }
});

test("@t1220 input while the open note is loading again is kept", async ({ browser }, testInfo) => {
  let run: Run | undefined;
  try {
    const started = await startRun(browser, testInfo);
    run = started.run;
    const { a, b } = started;
    await synced(a);

    const load = await hold(a.page, fileRequest(run.alphaFile), "GET");
    await a.page.getByTestId("toolbar-reload").click();
    await expect.poll(() => load.count()).toBeGreaterThan(0);
    await addChild(a.page, run.rootTitle, "Beim-Laden");
    await load.release();

    await expect(node(a.page, "Beim-Laden")).toBeVisible();
    await synced(a);
    await expect(node(b.page, "Beim-Laden"), "second device").toBeVisible();
    await expect.poll(async () => (await serverTitles(run!)).includes("Beim-Laden"), { timeout: 20_000 }).toBe(true);
  } finally {
    await finish(run, testInfo);
  }
});

test("@t1220 a note switch right after typing while the note loads again is not a conflict @cloud-only", async ({ browser }, testInfo) => {
  let run: Run | undefined;
  try {
    const started = await startRun(browser, testInfo);
    run = started.run;
    const { a, b } = started;
    await b.close();
    await synced(a);
    const other = `Offline Vergleich ${run.tag}`;

    // The input just made is written while the session is being left, so the loaded note moves on.
    await addChild(a.page, run.rootTitle, "Vorher");
    const load = await hold(a.page, fileRequest(run.alphaFile), "GET");
    await a.page.getByTestId("toolbar-reload").click();
    await expect.poll(() => load.count()).toBeGreaterThan(0);
    await expect.poll(async () => (await serverTitles(run!)).includes("Vorher"), { timeout: 20_000 }).toBe(true);
    await addChild(a.page, run.rootTitle, "Beim-Laden");
    await openFromFileList(a.page, run.compareFile, other);
    await expect(node(a.page, other), "the switch is not refused").toBeVisible();
    await load.release();

    await expect(node(a.page, other), "the chosen note stays").toBeVisible();
    await expect.poll(async () => (await serverTitles(run!)).includes("Beim-Laden"), { timeout: 20_000 }).toBe(true);
    await expect(a.page.getByText("This file changed while you were working")).toHaveCount(0);
  } finally {
    await finish(run, testInfo);
  }
});

/** When each entry of the offline queue was last written. */
const queueWrites = (page: Page) => page.evaluate(() => new Promise<Record<string, number>>((resolve, reject) => {
  const opening = indexedDB.open("bloommd-offline");
  opening.onerror = () => reject(opening.error);
  opening.onsuccess = () => {
    const writes: Record<string, number> = {};
    const cursor = opening.result.transaction("documents").objectStore("documents").openCursor();
    cursor.onerror = () => reject(cursor.error);
    cursor.onsuccess = () => {
      const entry = cursor.result;
      if (!entry) {
        opening.result.close();
        resolve(writes);
        return;
      }
      writes[String(entry.key)] = (entry.value as { savedAt: number }).savedAt;
      entry.continue();
    };
  };
}));

test("@t1220 loading the open note again ends the old session completely", async ({ browser }, testInfo) => {
  let run: Run | undefined;
  try {
    const started = await startRun(browser, testInfo);
    run = started.run;
    const { a, b } = started;
    await b.close();
    await synced(a);
    await addChild(a.page, run.rootTitle, "Eins");
    await a.page.getByTestId("toolbar-reload").click();
    await synced(a);
    await expect(node(a.page, "Eins")).toBeVisible();

    await expect.poll(async () => Object.keys(await queueWrites(a.page)).length).toBeGreaterThan(0);
    const firstNote = Object.keys(await queueWrites(a.page));
    await openFromFileList(a.page, run.compareFile, `Offline Vergleich ${run.tag}`);
    await expect(node(a.page, `Offline Vergleich ${run.tag}`)).toBeVisible();
    await synced(a);
    await a.page.waitForTimeout(2_000);
    const before = await queueWrites(a.page);

    // What a session left behind would do when the page goes away: write its old state again.
    await a.page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
    await a.page.waitForTimeout(1_000);
    const after = await queueWrites(a.page);
    for (const key of firstNote) expect(after[key], "the first note's queue is not written again").toBe(before[key]);
  } finally {
    await finish(run, testInfo);
  }
});

/** A folder with one note in place of the directory picker. */
const offerFolder = (page: Page, filename: string, markdown: string) => page.evaluate(([name, content]) => {
  const file = {
    kind: "file",
    name,
    getFile: async () => ({ text: async () => content, lastModified: 1, size: content!.length }),
    queryPermission: async () => "granted",
    requestPermission: async () => "granted",
  };
  const directory = {
    kind: "directory",
    name: "Mock Workspace",
    queryPermission: async () => "granted",
    requestPermission: async () => "granted",
    async *entries() { yield [name, file]; },
    getFileHandle: async () => file,
  };
  Object.defineProperty(window, "showDirectoryPicker", { value: async () => directory, configurable: true });
}, [filename, markdown]);

test("@t1220 connect only the note the ticket was requested for @cloud-only", async ({ browser }, testInfo) => {
  test.skip(testInfo.project.name === LOCAL_PROJECT, "only database mode connects by ticket");
  let run: Run | undefined;
  try {
    const started = await startRun(browser, testInfo);
    run = started.run;
    const { a, b } = started;
    await b.close();
    await synced(a);
    const filename = `ordner-${run.tag}.md`;
    const title = `Ordner ${run.tag}`;
    await offerFolder(a.page, filename, `---\ntitle: ${title}\nid: ordner-${run.tag}\n---\n\n# ${title}\n`);

    // The folder is already open, so the local file is one choice away while the ticket is on its way.
    const folder = a.page.getByRole("combobox", { name: "Local workspace file" });
    await a.page.getByTestId("open-browser-workspace").click();
    await expect(folder).toBeVisible();
    await openFromFileList(a.page, run.alphaFile, run.rootTitle);
    await synced(a);

    // Input while the note loads again: it connects afterwards without loading another document.
    const load = await hold(a.page, fileRequest(run.alphaFile), "GET");
    await a.page.getByTestId("toolbar-reload").click();
    await expect.poll(() => load.count()).toBeGreaterThan(0);
    await addChild(a.page, run.rootTitle, "Beim-Laden");
    const tickets = await hold(a.page, /\/api\/sync-ticket$/, "POST");
    await load.release();
    await expect.poll(() => tickets.count()).toBeGreaterThan(0);

    await folder.selectOption(filename);
    await expect(node(a.page, title)).toBeVisible();
    const before = a.syncConnections();
    await tickets.release();
    await a.page.waitForTimeout(2_000);
    expect(a.syncConnections() - before, "connections after the ticket arrived").toBe(0);
  } finally {
    await finish(run, testInfo);
  }
});
