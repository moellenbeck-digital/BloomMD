import { test, type Page } from "@playwright/test";
import {
  addChild,
  alphaMarkdown,
  apiUrl,
  expect,
  expectQueued,
  finish,
  node,
  openClient,
  openDocument,
  readHistory,
  rename,
  restoreViaDialog,
  serverTitles,
  unique,
  startRun,
  waitForEmptyRoom,
  type Run,
} from "./offline-helpers";

// @t1248 — input without a standing sync session (cloud storage). The ticket request fails (no network, or
// status 500), the user edits, the network comes back. The edit must reach the server without any action of the
// user, a change another device made meanwhile must survive, and until then a reload has to warn.
// Run: `bun run --cwd apps/app test:e2e:offline-cloud --grep @t1248` (`playwright.offline-cloud.config.ts`).

const TICKET = "**/api/sync-ticket";

/** True when the page asks before it is closed or reloaded. */
const warnsBeforeUnload = (page: Page) =>
  page.evaluate(() => {
    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  });

/** Opens the run's file again while every ticket request fails, so no sync session is ever set up. */
async function openWithoutSession(page: Page, run: Run, failure: "500" | "offline") {
  let failed = 0;
  await page.route(TICKET, (route) => {
    failed += 1;
    return failure === "500" ? route.fulfill({ status: 500, body: "ticket failed" }) : route.abort("internetdisconnected");
  });
  await page.reload();
  await openDocument(page, run, { requireSync: false });
  await expect(node(page, "Alpha")).toBeVisible();
  await expect.poll(() => failed, { message: "the ticket was requested and failed" }).toBeGreaterThan(0);
}

async function expectStoredTitles(run: Run, titles: string[]) {
  await expect.poll(() => serverTitles(run), { timeout: 45_000 }).toEqual(expect.arrayContaining(titles));
}

for (const failure of ["500", "offline"] as const) {
  test(`@t1248 an edit made while the sync ticket fails (${failure}) is saved once it works again`, async ({ browser }, testInfo) => {
    let run: Run | undefined;
    try {
      const started = await startRun(browser, testInfo);
      run = started.run;
      const { a, b } = started;
      await openWithoutSession(a.page, run, failure);
      expect(await warnsBeforeUnload(a.page), "nothing to warn about before an edit").toBe(false);

      await rename(a.page, "Alpha", "Alpha A");
      await expect.soft(a.page.getByTestId("unsaved-no-session"), "the app says that it cannot save").toContainText("not saved");
      expect.soft(await warnsBeforeUnload(a.page), "a reload would lose the edit").toBe(true);

      await a.page.getByTestId("toolbar-reload").click();
      await a.page.waitForTimeout(1_000);
      await expect(node(a.page, "Alpha A"), "the reload button keeps the unsaved edit").toBeVisible();

      // Another device changes the note meanwhile: that change must survive the late save.
      await rename(b.page, "Gamma", "Gamma B");
      await expectStoredTitles(run, ["Gamma B"]);

      await a.page.unroute(TICKET);
      await expectStoredTitles(run, ["Alpha A", "Beta", "Gamma B"]);
      await expect(node(a.page, "Gamma B")).toBeVisible();
      await expect(a.page.getByTestId("unsaved-no-session")).toHaveCount(0);
      expect(await warnsBeforeUnload(a.page), "saved: no warning").toBe(false);

      await a.page.reload();
      await openDocument(a.page, run, { requireSync: false });
      await expect(node(a.page, "Alpha A")).toBeVisible();
      await expect(node(a.page, "Gamma B")).toBeVisible();
    } finally {
      await finish(run, testInfo);
    }
  });
}

test("@t1248 an edit made before the sync server is reached survives the return of the network", async ({ browser }, testInfo) => {
  let run: Run | undefined;
  try {
    const started = await startRun(browser, testInfo);
    run = started.run;
    const { a } = started;
    await a.blockSyncOnly();
    await a.page.reload();
    await openDocument(a.page, run, { requireSync: false });
    await a.page.context().setOffline(true);
    await rename(a.page, "Alpha", "Alpha A");
    await a.goOnline();
    await expectStoredTitles(run, ["Alpha A", "Beta", "Gamma"]);
    await a.page.reload();
    await openDocument(a.page, run, { requireSync: false });
    await expect(node(a.page, "Alpha A")).toBeVisible();
  } finally {
    await finish(run, testInfo);
  }
});

test("@t1248 Save pressed without a session, then the session: the edit stays once, without a conflict copy", async ({ browser }, testInfo) => {
  let run: Run | undefined;
  try {
    const started = await startRun(browser, testInfo);
    run = started.run;
    const { a, b } = started;
    await b.close();
    await openWithoutSession(a.page, run, "500");
    await addChild(a.page, "Alpha", "Delta");
    await rename(a.page, "Beta", "Beta A");
    await a.page.keyboard.press("ControlOrMeta+s");
    await expectStoredTitles(run, ["Delta", "Beta A"]);
    // The same node again after the save: it must not be taken as a conflict with the saved state.
    await rename(a.page, "Beta A", "Beta B");
    await a.page.unroute(TICKET);
    await expect(a.page.getByTestId("sync-status")).toContainText("Synced", { timeout: 45_000 });
    await a.page.reload();
    await openDocument(a.page, run, { requireSync: true, titles: ["Delta", "Beta B"] });
    expect(await serverTitles(run)).toEqual([run.rootTitle, "Alpha", "Beta B", "Delta", "Gamma"].sort());
  } finally {
    await finish(run, testInfo);
  }
});

/** Removes query strings and token-like runs: the CI logs of this repository are public. */
const scrub = (text: string) =>
  text
    .replace(/\?[^\s'"<>)]*/g, "?…")
    .replace(/(bearer|basic|cookie|token|ticket|secret|password)(["']?\s*[=:]\s*["']?)[^\s"',;&}]+/gi, "$1$2<filtered>")
    .replace(/[A-Za-z0-9_+=.-]{24,}/g, "<filtered>")
    .slice(0, 300);

/**
 * Diagnosis for #1583, only read when the test has failed: listens to what the new page does about its sync
 * session. Ticket answers are reported by status only, WebSockets without path and query.
 */
function watchSync(page: Page) {
  const started = Date.now();
  const events: string[] = [];
  const log = (line: string) => events.push(`+${((Date.now() - started) / 1000).toFixed(1)}s ${line}`);
  const sockets: { origin: string; sent: number; received: number; state: string }[] = [];
  const isTicket = (url: string) => new URL(url).pathname === "/api/sync-ticket";

  page.on("request", (request) => { if (isTicket(request.url())) log("ticket requested"); });
  page.on("response", (response) => { if (isTicket(response.url())) log(`ticket answered ${response.status()}`); });
  page.on("requestfailed", (request) => { if (isTicket(request.url())) log(`ticket request failed: ${scrub(request.failure()?.errorText ?? "unknown")}`); });
  page.on("websocket", (ws) => {
    const url = new URL(ws.url());
    if (url.pathname.startsWith("/_next/")) return; // hot reload of the dev server
    const socket = { origin: url.origin, sent: 0, received: 0, state: "not closed" };
    const name = `ws#${sockets.push(socket)}`;
    log(`${name} created`);
    ws.on("framesent", () => { if ((socket.sent += 1) === 1) log(`${name} first frame sent (open)`); });
    ws.on("framereceived", () => { if ((socket.received += 1) === 1) log(`${name} first frame received`); });
    ws.on("socketerror", (error) => log(`${name} error: ${scrub(error)}`));
    ws.on("close", () => { socket.state = "closed"; log(`${name} closed`); });
  });
  page.on("console", (message) => log(`console.${message.type()}: ${scrub(message.text())}`));
  page.on("pageerror", (error) => log(`page error: ${scrub(`${error.name}: ${error.message}`)}`));

  const within = <T>(work: Promise<T>): Promise<T | string> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<string>((resolve) => (timer = setTimeout(() => resolve("no answer within 5 s"), 5_000)));
    return Promise.race([work.catch((error: unknown) => `failed: ${scrub(String(error))}`), late]).finally(() => clearTimeout(timer));
  };

  return {
    log,
    async report() {
      const status = await within(page.getByTestId("sync-status").allInnerTexts());
      const pending = await within(page.getByTestId("sync-offline-pending").count());
      const unsaved = await within(page.getByTestId("unsaved-no-session").count());
      // A fresh read of the offline queue and its Web Locks; counts only, no keys or names.
      const queue = await within(page.evaluate(() => new Promise<string>((resolve, reject) => {
        const opening = indexedDB.open("bloommd-offline");
        opening.onerror = () => reject(opening.error);
        opening.onblocked = () => resolve("open blocked");
        opening.onsuccess = () => {
          const database = opening.result;
          if (!database.objectStoreNames.contains("documents")) {
            database.close();
            return resolve("no store");
          }
          const counting = database.transaction("documents").objectStore("documents").count();
          counting.onerror = () => reject(counting.error);
          counting.onsuccess = () => {
            database.close();
            resolve(`${counting.result} entries`);
          };
        };
      })));
      const locks = await within(page.evaluate(async () => {
        const state = await navigator.locks?.query();
        return state ? `${state.held?.length ?? 0} held, ${state.pending?.length ?? 0} waiting` : "not available";
      }));
      return [
        "----- #1583 sync diagnosis (new page) -----",
        `sync-status: ${Array.isArray(status) ? (status.length ? scrub(status.join(" ").replace(/\s+/g, " ")) : "not shown (no session)") : status}`,
        `sync-offline-pending: ${pending}, unsaved-no-session: ${unsaved}`,
        `offline queue (IndexedDB): ${queue}; Web Locks: ${locks}`,
        `sync WebSockets: ${sockets.length ? sockets.map((s, i) => `#${i + 1} ${s.origin} sent ${s.sent}, received ${s.received}, ${s.state}`).join(" | ") : "none"}`,
        ...(events.length > 120 ? [`(${events.length - 120} earlier events left out)`] : []),
        ...events.slice(-120),
        "----- end of diagnosis -----",
      ].join("\n");
    },
  };
}

test("@t1248 an older offline queue and input typed before the ticket are both kept", async ({ browser }, testInfo) => {
  let run: Run | undefined;
  try {
    const started = await startRun(browser, testInfo);
    run = started.run;
    const { a, b } = started;
    await b.close();
    // An earlier visit: an edit made offline stays in the queue of this browser, the tab is closed.
    await a.goOffline();
    await rename(a.page, "Alpha", "Alpha Q");
    await expectQueued(a.page);
    const context = a.page.context();
    await a.page.close();
    await context.route(TICKET, (route) => route.fulfill({ status: 500, body: "ticket failed" }));
    await context.setOffline(false);

    const page = await context.newPage();
    const diagnosis = watchSync(page);
    await page.goto("/app?lang=en");
    await openDocument(page, run, { requireSync: false });
    await rename(page, "Beta", "Beta NEU");
    await addChild(page, "Gamma", "Kind NEU");
    diagnosis.log("ticket works again from here");
    await context.unroute(TICKET);

    await expectStoredTitles(run, ["Alpha Q", "Beta NEU", "Gamma", "Kind NEU"]).catch(async (error: unknown) => {
      console.log(await diagnosis.report().catch(() => "#1583 sync diagnosis failed"));
      throw error;
    });
    for (const title of ["Alpha Q", "Beta NEU", "Kind NEU"]) await expect(node(page, title)).toBeVisible();
    await page.reload();
    await openDocument(page, run, { requireSync: false });
    for (const title of ["Alpha Q", "Beta NEU", "Kind NEU"]) await expect(node(page, title)).toBeVisible();
  } finally {
    await finish(run, testInfo);
  }
});

for (const [status, hint] of [[401, "sign-in has expired"], [403, "do not have access"], [404, "was not found"]] as const) {
  test(`@t1248 a ticket refused with ${status} is not asked again and says why`, async ({ browser }, testInfo) => {
    let run: Run | undefined;
    try {
      const started = await startRun(browser, testInfo);
      run = started.run;
      const { a, b } = started;
      await b.close();
      let asked = 0;
      await a.page.route(TICKET, (route) => {
        asked += 1;
        return route.fulfill({ status, body: "refused" });
      });
      await a.page.reload();
      await openDocument(a.page, run, { requireSync: false });
      await expect.poll(() => asked).toBeGreaterThan(0);
      await rename(a.page, "Alpha", "Alpha A");
      await expect(a.page.getByTestId("unsaved-no-session")).toContainText(hint);
      const before = asked;
      // Longer than the first three waits of the retry loop (1, 2, 4 s).
      await a.page.waitForTimeout(8_000);
      expect(asked, "no further requests").toBe(before);
    } finally {
      await finish(run, testInfo);
    }
  });
}

test("@t1248 a rejoin that fails after a restore is retried", async ({ browser }, testInfo) => {
  let run: Run | undefined;
  try {
    const started = await startRun(browser, testInfo);
    run = started.run;
    await started.a.close();
    await started.b.close();
    await waitForEmptyRoom(run);
    const changed = alphaMarkdown(run).replace(/^## Alpha </m, "## Alpha-X <");
    const saved = await run.api.request.put(apiUrl(run.alphaFile), { headers: { Origin: run.origin }, data: { markdown: changed, overwrite: true } });
    expect(saved.ok(), `overwrite: ${saved.status()}`).toBe(true);
    const oldest = (await readHistory(run, run.alphaFile)).revisions.length - 1;
    const a = await openClient(browser, run, "A");
    await openDocument(a.page, run, { requireSync: true, titles: ["Alpha-X", "Beta", "Gamma"] });

    let failed = 0;
    await a.page.route(TICKET, (route) => {
      failed += 1;
      return route.fulfill({ status: 500, body: "ticket failed" });
    });
    await a.page.getByTestId("toolbar-history").click();
    await restoreViaDialog(a.page, oldest);
    await a.page.getByTestId("note-history-close").click();
    await expect(node(a.page, "Alpha")).toBeVisible();
    await expect.poll(() => failed, { message: "the rejoin is asked again" }).toBeGreaterThan(2);
    await rename(a.page, "Alpha", "Alpha R");
    await expect(a.page.getByTestId("unsaved-no-session")).toContainText("not saved");

    await a.page.unroute(TICKET);
    await expectStoredTitles(run, ["Alpha R", "Beta", "Gamma"]);
    await expect(a.page.getByTestId("sync-status")).toContainText("Synced", { timeout: 45_000 });
    await expect(a.page.getByTestId("unsaved-no-session")).toHaveCount(0);
  } finally {
    await finish(run, testInfo);
  }
});

test("@t1247 text typed in an open field survives a reload of the note that answers late", async ({ browser }, testInfo) => {
  let run: Run | undefined;
  try {
    const started = await startRun(browser, testInfo);
    run = started.run;
    const { a } = started;
    let release: () => void = () => undefined;
    const answer = new Promise<void>((resolve) => (release = resolve));
    let held = 0;
    await a.page.route(`**/api/mindmaps/${run.alphaFile}?*`, async (route) => {
      if (route.request().method() !== "GET") return route.fallback();
      held += 1;
      await answer;
      await route.fallback();
    });
    await a.page.getByTestId("toolbar-reload").click();
    await expect.poll(() => held, { message: "the reload is waiting for the server" }).toBe(1);

    await node(a.page, "Alpha").click();
    await node(a.page, "Alpha").press("r");
    const input = a.page.getByTestId("node-rename-input");
    await input.fill("Alpha typed");
    const answered = a.page.waitForResponse((response) => response.url().includes(run!.alphaFile) && response.request().method() === "GET");
    release();
    await (await answered).finished();
    await a.page.waitForTimeout(1_000);

    await expect(input, "the field stays open with its text").toHaveValue("Alpha typed");
    await input.press("Enter");
    await expectStoredTitles(run, ["Alpha typed", "Beta", "Gamma"]);
  } finally {
    await finish(run, testInfo);
  }
});

/** Leaves the edited note through the file browser and shows the comparison note. */
async function openCompareNote(page: Page, run: Run) {
  await page.getByTitle(/Open file browser|Datei-Browser/).click();
  await page.getByTestId("file-browser-search").fill(`Offline Vergleich ${run.tag}`);
  await page.locator(`[data-testid="file-drawer-open-file"][data-filename="${run.compareFile}"]`).click();
  await expect(node(page, `Offline Vergleich ${run.tag}`)).toBeVisible();
}

for (const saves of [1, 2] as const) {
test(`@t1248 ${saves === 1 ? "a save answer applies" : "a waiting save stays"} to its note only`, async ({ browser }, testInfo) => {
  let run: Run | undefined;
  try {
    const started = await startRun(browser, testInfo);
    run = started.run;
    const { a, b } = started;
    await b.close();
    // Two tabs, the edited one is the active one.
    await openCompareNote(a.page, run);
    await openDocument(a.page, run);
    await openWithoutSession(a.page, run, "500");
    await rename(a.page, "Alpha", "Alpha A");

    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    let writes = 0;
    await a.page.route(`**/api/mindmaps/${run.alphaFile}*`, async (route) => {
      if (route.request().method() !== "PUT") return route.continue();
      writes += 1;
      const response = await route.fetch();
      await held;
      await route.fulfill({ response });
    });
    for (let save = 0; save < saves; save += 1) await a.page.keyboard.press("ControlOrMeta+s");
    await expect.poll(() => writes).toBe(1);
    const before = await serverTitles(run, run.compareFile);
    await a.page.locator(`[data-testid="mindmap-tab-close"][data-filename="${run.alphaFile}"]`).click();
    await a.page.getByTestId("mindmap-tab-close-discard").click();
    await expect(node(a.page, `Offline Vergleich ${run.tag}`)).toBeVisible();
    const answered = a.page.waitForResponse((response) => response.request().method() === "PUT");
    release();
    await (await answered).finished();
    await a.page.waitForTimeout(1_000);
    expect(writes, "one write, for the note that was saved").toBe(1);
    expect(await serverTitles(run, run.compareFile)).toEqual(before);

    await rename(a.page, "Beta", "Beta neu");
    await a.page.keyboard.press("ControlOrMeta+s");
    await expect.poll(() => serverTitles(run!, run!.compareFile), { timeout: 20_000 }).toContain("Beta neu");
    await expect(a.page.getByTestId("conflict-dialog")).toHaveCount(0);
  } finally {
    await finish(run, testInfo);
  }
});
}

for (const [choice, method] of [["conflict-keep-mine", "PUT"], ["conflict-save-copy", "POST"]] as const) {
  test(`@t1248 ${choice} stays with the workspace of the note`, async ({ browser }, testInfo) => {
    let run: Run | undefined;
    try {
      const started = await startRun(browser, testInfo);
      run = started.run;
      const { a, b } = started;
      const stored = await run.api.request.get(apiUrl(run.alphaFile), { headers: { Origin: run.origin } });
      const { storage } = (await stored.json()) as { storage: { workspaceId: string } };
      await openWithoutSession(a.page, run, "500");
      await rename(b.page, "Beta", "Beta von B");
      await expectStoredTitles(run, ["Beta von B"]);
      await b.close();
      await rename(a.page, "Alpha", "Alpha von A");
      await a.page.keyboard.press("ControlOrMeta+s");
      await expect(a.page.getByTestId("conflict-dialog")).toBeVisible();

      const sent = a.page.waitForRequest((request) => request.method() === method && new URL(request.url()).pathname.startsWith("/api/mindmaps"));
      await a.page.getByTestId(choice).click();
      expect(new URL((await sent).url()).searchParams.get("workspace")).toBe(storage.workspaceId);
      await expect(a.page.getByTestId("conflict-dialog")).toHaveCount(0);
    } finally {
      await finish(run, testInfo);
    }
  });
}

// @t1419 — the answer to the conflict dialog leaves the note; the sync session has to come back.
for (const choice of ["conflict-keep-mine", "conflict-reload", "conflict-save-copy"] as const) {
  test(`@t1419 after ${choice} the note syncs again`, async ({ browser }, testInfo) => {
    let run: Run | undefined;
    try {
      const started = await startRun(browser, testInfo);
      run = started.run;
      const { a, b } = started;
      await a.blockSyncOnly();
      await a.dropConnection();
      await expect(a.page.getByTestId("sync-status")).not.toContainText("Synced");
      await rename(b.page, "Beta", "Beta von B");
      await expectStoredTitles(run, ["Beta von B"]);
      await b.close();
      await rename(a.page, "Alpha", "Alpha von A");
      await addChild(a.page, "Alpha von A", "Kind von A");
      await a.page.keyboard.press("ControlOrMeta+s");
      await expect(a.page.getByTestId("conflict-dialog")).toBeVisible();
      // Every answer of the dialog ends with the note being loaded again.
      const reloaded = a.page.waitForResponse((response) => response.request().method() === "GET" && new URL(response.url()).pathname === apiUrl(run!.alphaFile));
      let copy = "";
      a.page.on("request", (request) => {
        if (request.method() === "POST" && new URL(request.url()).pathname === "/api/mindmaps") copy = request.postDataJSON().filename;
      });
      await a.page.getByTestId(choice).click();
      await expect(a.page.getByTestId("conflict-dialog")).toHaveCount(0);
      await (await reloaded).finished();
      await a.page.waitForTimeout(1_000);
      // The sync server is still away: the app has to say so.
      await expect(a.page.getByTestId("sync-status")).toBeVisible();
      await expect(a.page.getByTestId("sync-status")).not.toContainText("Synced");

      await a.goOnline();
      await rename(a.page, "Gamma", "Gamma danach");
      await expectStoredTitles(run, ["Gamma danach"]);
      const titles = await serverTitles(run);
      expect(titles, "no node twice").toEqual(unique(titles));
      if (choice === "conflict-keep-mine") expect(titles).toEqual(expect.arrayContaining(["Alpha von A", "Kind von A"]));
      // "Load stored" and "save copy" leave the own edits out of the note.
      else expect(titles.filter((title) => title.startsWith("Alpha von A") || title.startsWith("Kind von A"))).toEqual([]);
      if (choice === "conflict-save-copy") {
        const copied = (await serverTitles(run, copy)).join(" | ");
        expect(copied, "the copy holds the own edits").toContain("Alpha von A");
        expect(copied).toContain("Kind von A");
      }
      console.log(`@t1419 ${choice}:`, titles.join(" | ").replaceAll(run.tag, ""));
      await a.page.reload();
      await openDocument(a.page, run, { requireSync: false });
      await expect(node(a.page, "Gamma danach")).toBeVisible();
    } finally {
      await finish(run, testInfo);
    }
  });
}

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
}, [filename, markdown] as const);

test("@t1248 choosing a folder saves the open note first", async ({ browser }, testInfo) => {
  let run: Run | undefined;
  try {
    const started = await startRun(browser, testInfo);
    run = started.run;
    const { a, b } = started;
    await b.close();
    await openWithoutSession(a.page, run, "500");
    await rename(a.page, "Alpha", "Alpha A");
    const title = `Ordner ${run.tag}`;
    await offerFolder(a.page, "ordner.md", `---\ntitle: ${title}\n---\n\n# ${title}\n`);
    await a.page.getByTestId("open-browser-workspace").click();
    await expect(a.page.getByRole("combobox", { name: "Local workspace file" })).toBeVisible();
    await expectStoredTitles(run, ["Alpha A"]);
  } finally {
    await finish(run, testInfo);
  }
});

test("@t1248 loading the saved version applies to its note only", async ({ browser }, testInfo) => {
  let run: Run | undefined;
  try {
    const started = await startRun(browser, testInfo);
    run = started.run;
    const { a, b } = started;
    await openCompareNote(a.page, run);
    await openDocument(a.page, run);
    await openWithoutSession(a.page, run, "500");
    await rename(b.page, "Beta", "Beta von B");
    await expectStoredTitles(run, ["Beta von B"]);
    await b.close();
    await rename(a.page, "Alpha", "Alpha von A");
    await a.page.keyboard.press("ControlOrMeta+s");
    await expect(a.page.getByTestId("conflict-dialog")).toBeVisible();

    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    let asked = 0;
    await a.page.route(`**/api/mindmaps/${run.alphaFile}*`, async (route) => {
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
