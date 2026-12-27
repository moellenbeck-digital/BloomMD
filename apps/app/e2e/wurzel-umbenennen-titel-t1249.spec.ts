import { test, type Page, type Route } from "@playwright/test";
import { expect, finish, openClient, openDocument, readServerDocument, startRun, type Run } from "./offline-helpers";

// @t1249 — renaming the root of a cloud note (database mode): the title of the note follows the root, also when the
// sync server and the app API answer slowly. Before the fix the title often stayed old (8 of 15 runs): with the socket
// open but the server's handshake answer still outstanding, the app took the room for responsible and did not save
// the title itself, so it never reached the database. Cases:
//  1. The handshake answer of the sync server is held back (WebSocket route, `holdServerFrames`), the root is renamed
//     meanwhile. Title and root carry the new name, in the stored file, in the tab and after a reload.
//  2. Every call of the app API and every sync ticket is delayed (random 0.4-1.6 s), five renames in a row.
//  3. Renamed twice in a row while the first rename still waits for the server: the title is the last name given.
//
// Pattern of @t1060: locally with `playwright.offline.config.ts` (`bun run --cwd apps/app test:e2e:offline`), on a test
// system with `playwright.testsystem.config.ts --grep @t1249`. Each case creates its account and files itself and
// removes them in `finish`. `routeWebSocket` and `page.route` only delay what the real servers answer; nothing is faked.
// Needs the cloud stack (database + sync server), not the file mode.

const rootNode = (page: Page, title: string) => page.locator(`[data-node-label="${title}"]`).first();

/** Renames the root node like a person: select it, press "r", type, Enter. */
async function renameRoot(page: Page, from: string, to: string) {
  const target = rootNode(page, from);
  await target.click();
  await target.press("r");
  const input = page.getByTestId("node-rename-input");
  await expect(input).toBeVisible();
  await input.fill(to);
  await input.press("Enter");
  await expect(rootNode(page, to)).toBeVisible();
}

/** The stored note whose title is `title` (the filename follows the title), read through the app API. */
async function storedNote(run: Run, title: string) {
  const response = await run.api.request.get("/api/mindmaps", { headers: { Origin: run.origin } });
  expect(response.ok(), `list: ${response.status()}`).toBe(true);
  const { files } = (await response.json()) as { files: Array<{ filename: string; frontmatter: { title?: string } }> };
  const entry = files.find((file) => file.frontmatter.title === title);
  if (!entry) return null;
  const doc = await readServerDocument(run, entry.filename);
  return { filename: entry.filename, title: (doc.frontmatter as { title?: string }).title, root: doc.nodes[doc.rootId]?.title };
}

/** Title and root of the note are `name` in the stored file; the tab carries it as well. */
async function expectRenamed(run: Run, page: Page, name: string, label: string) {
  await expect
    .poll(async () => (await storedNote(run, name))?.root === name, { message: `${label}: stored title and root`, timeout: 30_000 })
    .toBe(true);
  expect(await storedNote(run, name), `${label}: stored note`).toMatchObject({ title: name, root: name });
  await expect(page.getByTestId("mindmap-tab").filter({ hasText: name }), `${label}: tab title`).toHaveCount(1);
}

/** Delays the app API and the sync tickets of this page; the delay differs from call to call. */
async function delayServerAnswers(page: Page) {
  const slow = async (route: Route) => {
    await new Promise((done) => setTimeout(done, 400 + Math.floor(Math.random() * 1_200)));
    await route.continue().catch(() => undefined);
  };
  await page.route("**/api/mindmaps**", slow);
  await page.route("**/api/sync-ticket", slow);
}

test("@t1249 root renamed while the handshake answer of the sync server is outstanding: the title follows, also after a reload", async ({ browser }, testInfo) => {
  let run: Run | undefined;
  try {
    const started = await startRun(browser, testInfo);
    run = started.run;
    // Only the device under test stays: its connection can be held back.
    await started.a.close();
    await started.b.close();
    const device = await openClient(browser, run, "A", undefined, { holdServerFrames: true });
    await openDocument(device.page, run);

    // Reload with the server's answers held back: the connection is open, the handshake does not finish.
    device.holdServerFrames();
    await device.page.reload();
    await openDocument(device.page, run, { requireSync: false });
    await expect.poll(() => device.heldServerFrames(), { message: "the first answer of the server is held back", timeout: 30_000 }).toBeGreaterThan(0);

    const renamed = `Neue Wurzel ${run.tag}`;
    await renameRoot(device.page, run.rootTitle, renamed);

    // The answers arrive; whatever was held back goes through in order.
    device.releaseServerFrames();
    await expect(device.page.getByTestId("sync-status")).toContainText("Synced", { timeout: 30_000 });
    await expectRenamed(run, device.page, renamed, "after the rename");

    // The app restores the open tab itself; `openDocument` would look for the old name.
    await device.page.reload();
    await expect(device.page.getByTestId("mindmap-canvas")).toBeVisible({ timeout: 90_000 });
    await expect(rootNode(device.page, renamed), "root after the reload").toBeVisible();
    await expect(rootNode(device.page, run.rootTitle), "old root after the reload").toHaveCount(0);
    await expectRenamed(run, device.page, renamed, "after the reload");
  } finally {
    await finish(run, testInfo);
  }
});

test("@t1249 root renamed with slow server answers, repeated: the title is the new name every time", async ({ browser }, testInfo) => {
  let run: Run | undefined;
  try {
    const started = await startRun(browser, testInfo);
    run = started.run;
    await started.b.close();
    const { page } = started.a;
    await delayServerAnswers(page);

    let current = run.rootTitle;
    for (let attempt = 1; attempt <= 5; attempt += 1) {
      const renamed = `Wurzel ${run.tag} ${attempt}`;
      await renameRoot(page, current, renamed);
      await expectRenamed(run, page, renamed, `run ${attempt}`);
      current = renamed;
    }
    await page.reload();
    await expect(page.getByTestId("mindmap-canvas")).toBeVisible({ timeout: 90_000 });
    await expect(rootNode(page, current), "root after the reload").toBeVisible();
    await expectRenamed(run, page, current, "after the reload");
  } finally {
    await finish(run, testInfo);
  }
});

test("@t1249 root renamed twice in a row while the first rename waits for the server: the title is the last name", async ({ browser }, testInfo) => {
  let run: Run | undefined;
  try {
    const started = await startRun(browser, testInfo);
    run = started.run;
    await started.b.close();
    const { page } = started.a;

    // The first rename stays at the server for a while: the second one is made meanwhile.
    let patches = 0;
    await page.route("**/api/mindmaps/**", async (route) => {
      if (route.request().method() === "PATCH" && (patches += 1) === 1) await new Promise((done) => setTimeout(done, 2_500));
      await route.continue().catch(() => undefined);
    });

    const first = `Erster Name ${run.tag}`;
    const second = `Zweiter Name ${run.tag}`;
    await renameRoot(page, run.rootTitle, first);
    await expect.poll(() => patches, { message: "the first rename reached the server", timeout: 30_000 }).toBeGreaterThan(0);
    await renameRoot(page, first, second);

    await expectRenamed(run, page, second, "second name");
    expect(await storedNote(run, first), "the first name is gone").toBeNull();
    await page.reload();
    await expect(page.getByTestId("mindmap-canvas")).toBeVisible({ timeout: 90_000 });
    await expect(rootNode(page, second), "root after the reload").toBeVisible();
    await expectRenamed(run, page, second, "after the reload");
  } finally {
    await finish(run, testInfo);
  }
});
