import { test, type Page } from "@playwright/test";
import { expect, finish, openClient, openDocument, readServerDocument, startRun, type Run } from "./offline-helpers";

// @t1249 — renaming the root of a cloud note (database mode): the title of the note follows the root, also when the
// sync server answers slowly. Before the fix the title often stayed old (8 of 15 runs): with the socket open but the
// handshake answer of the sync server still outstanding, the app took the room for responsible and did not save the
// title itself, so it never reached the database. The case holds the handshake answer back (WebSocket route,
// `holdServerFrames`, as @t1060), renames the root meanwhile and checks title and root in the stored file, in the tab
// and after a reload. Only meaningful in database mode: `playwright.offline-cloud.config.ts` (CI, own database) or a test
// system (`playwright.testsystem.config.ts --grep @t1249`). In file mode the case passes without the fix as well.
// Renamed twice in a row and the repeated runs with random delays are covered by the integration test
// `tests/integration/root-rename-title-t1249.integration.test.ts` (store + sync server) and `run-in-order.test.ts`.
// The account and files are created by the case itself and removed in `finish`. `routeWebSocket` only delays what the
// real sync server answers; nothing is faked.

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
