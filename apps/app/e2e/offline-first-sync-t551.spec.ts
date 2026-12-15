import { test, type Browser, type Page, type TestInfo } from "@playwright/test";
import {
  expectQueued, expect, finish, node, openClient, openDocument, readServerDocument, rename, startRun, type Run,
} from "./offline-helpers";

// @t551 — W1: first sync of a device that edited offline before it ever reached the sync server, here with the
// metadata of a node (status incl. „Blockiert“, due date). Gerät 1 (never synced, own browser storage) opens the
// file while the sync server is unreachable. Gerät 2 (connected) changes the metadata of a node. When Gerät 1
// connects for the first time, the node has to show Gerät 2's metadata on both devices, without a conflict copy;
// a metadata change only Gerät 1 made stays. Before the fix the node entry Gerät 1 built independently could win the
// CRDT merge, so „blockiert“ fell back to „offen“ depending on the client id (roughly every second run).
// Cause and fix: planOfflineMerge in packages/core/src/offline-conflict.ts.
//
// Pattern of @t529: locally with `playwright.offline.config.ts` (`bun run --cwd apps/app test:e2e:offline`) or on a
// test system with `playwright.testsystem.config.ts --grep @t551`. Both devices use the same account.

/** Starting point: Gerät 2 is connected and synced; Gerät 1 opens the file without a connection to the sync server. */
async function startFirstSync(browser: Browser, testInfo: TestInfo) {
  const started = await startRun(browser, testInfo);
  const run: Run = started.run;
  const device2 = started.b;
  // The client that startRun opened first is not needed; Gerät 1 must come with an empty browser storage.
  await started.a.close();
  // The sync server is unreachable from the first request on. The app opens the first file and connects at
  // once, so blocking only after the page has loaded would let Gerät 1 reach the room before the test starts.
  const device1 = await openClient(browser, run, "A", undefined, { syncBlocked: true });
  await openDocument(device1.page, run, { requireSync: false });
  for (const title of ["Alpha", "Beta", "Gamma"]) await expect(node(device1.page, title), `${title} at Gerät 1`).toBeVisible();
  expect(device1.syncConnections(), "Gerät 1 has not reached the sync server").toBe(0);
  return { run, device1, device2 };
}

/** Opens the editor of a node (select it, „Editor öffnen“). */
async function openEditor(page: Page, title: string) {
  await node(page, title).click();
  await page.getByTestId("node-action-open-editor").click();
  await expect(page.getByTestId("node-editor")).toBeVisible();
}

async function closeEditor(page: Page) {
  await page.keyboard.press("Control+Enter");
  await expect(page.getByTestId("node-editor")).toHaveCount(0);
}

/** Makes the node a task and sets its status and/or due date through the editor, like a person would. */
async function setTask(page: Page, title: string, values: { status?: "in_progress" | "blocked" | "done"; due?: string }) {
  await openEditor(page, title);
  await page.getByTestId("node-kind-select").selectOption("task");
  if (values.status) await page.getByTestId("node-task-status").selectOption(values.status);
  if (values.due) {
    await page.getByTestId("node-task-due").fill(values.due);
    await page.getByTestId("node-task-due").blur();
  }
  await closeEditor(page);
}

/** What the editor of a node shows as status and due date. */
async function expectTask(page: Page, title: string, expected: { status: string; due?: string }, label: string) {
  await openEditor(page, title);
  await expect(page.getByTestId("node-task-status"), `status of ${title} at ${label}`).toHaveValue(expected.status);
  if (expected.due) await expect(page.getByTestId("node-task-due"), `due date of ${title} at ${label}`).toHaveValue(expected.due);
  await closeEditor(page);
}

/** The stored file has (persisted after a short delay) the given text in its node data. */
async function expectStored(run: Run, text: string) {
  await expect
    .poll(async () => JSON.stringify(await readServerDocument(run, run.alphaFile)).includes(text), { timeout: 20_000 })
    .toBe(true);
}

async function expectNoConflict(clients: Array<{ page: Page; label: string }>) {
  for (const client of clients) {
    await expect(client.page.locator('[data-node-label^="Konflikt:"]'), `no conflict copy at ${client.label}`).toHaveCount(0);
    await expect(client.page.getByTestId("sync-conflicts")).toHaveCount(0);
  }
}

for (const round of [1, 2, 3]) {
  test(`@t551 first sync: Gerät 2 blocks a node Gerät 1 did not touch, both show „Blockiert“, no conflict copy (run ${round})`, async ({ browser }, testInfo) => {
    let run: Run | undefined;
    try {
      const started = await startFirstSync(browser, testInfo);
      run = started.run;
      const { device1, device2 } = started;

      // Gerät 1 changes only Alpha (A); Beta (B) stays as it is.
      await rename(device1.page, "Alpha", "Alpha-1");
      await expectQueued(device1.page);

      // Gerät 2 sets B to „blockiert“; the room has it before Gerät 1 connects.
      await setTask(device2.page, "Beta", { status: "blocked" });
      await expect(node(device2.page, "Beta").getByTestId("node-task-blocked")).toBeVisible();
      await expectStored(run, '"blocked"');

      // Gerät 1 connects for the first time.
      await device1.goOnline();
      await expect(device1.page.getByTestId("sync-offline-pending")).toHaveCount(0);

      for (const client of [device1, device2]) {
        await expect(node(client.page, "Alpha-1"), `Alpha-1 at ${client.label}`).toBeVisible();
        await expect(node(client.page, "Beta").getByTestId("node-task-blocked"), `B blocked at ${client.label}`).toBeVisible();
      }
      await expectNoConflict([device1, device2]);
      await expectTask(device1.page, "Beta", { status: "blocked" }, device1.label);
      await expectTask(device2.page, "Beta", { status: "blocked" }, device2.label);

      // A reconnect later does not bring „offen“ back.
      await device1.dropConnection();
      await expect(device1.page.getByTestId("sync-status")).toContainText("Synced", { timeout: 30_000 });
      await expect(node(device1.page, "Beta").getByTestId("node-task-blocked")).toBeVisible();
      await expectNoConflict([device1]);
    } finally {
      await finish(run, testInfo);
    }
  });
}

test("@t551 first sync: Gerät 2 sets a due date on A, Gerät 1 renames A, A shows the title of Gerät 1 and the due date of Gerät 2", async ({ browser }, testInfo) => {
  let run: Run | undefined;
  try {
    const started = await startFirstSync(browser, testInfo);
    run = started.run;
    const { device1, device2 } = started;

    await rename(device1.page, "Alpha", "Alpha-1");
    await expectQueued(device1.page);
    await setTask(device2.page, "Alpha", { due: "2026-12-24" });
    await expectStored(run, "2026-12-24");

    await device1.goOnline();
    await expect(device1.page.getByTestId("sync-offline-pending")).toHaveCount(0);

    for (const client of [device1, device2]) {
      await expect(node(client.page, "Alpha-1"), `Alpha-1 at ${client.label}`).toBeVisible();
      await expect(node(client.page, "Alpha"), `old title gone at ${client.label}`).toHaveCount(0);
      await expectTask(client.page, "Alpha-1", { status: "open", due: "2026-12-24" }, client.label);
    }
    await expectNoConflict([device1, device2]);
  } finally {
    await finish(run, testInfo);
  }
});

test("@t551 first sync: Gerät 1 changes only the status of a node, Gerät 2 leaves it, the node shows the status of Gerät 1", async ({ browser }, testInfo) => {
  let run: Run | undefined;
  try {
    const started = await startFirstSync(browser, testInfo);
    run = started.run;
    const { device1, device2 } = started;

    await setTask(device1.page, "Beta", { status: "in_progress" });
    await expectQueued(device1.page);
    // Gerät 2 changes another node, so the room has news of its own before Gerät 1 connects.
    await rename(device2.page, "Gamma", "Gamma-2");
    await expect.poll(async () => JSON.stringify(await readServerDocument(run!, run!.alphaFile)).includes("Gamma-2"), { timeout: 20_000 }).toBe(true);

    await device1.goOnline();
    await expect(device1.page.getByTestId("sync-offline-pending")).toHaveCount(0);

    for (const client of [device1, device2]) {
      await expect(node(client.page, "Gamma-2"), `Gamma-2 at ${client.label}`).toBeVisible();
      await expectTask(client.page, "Beta", { status: "in_progress" }, client.label);
    }
    await expectNoConflict([device1, device2]);
  } finally {
    await finish(run, testInfo);
  }
});
