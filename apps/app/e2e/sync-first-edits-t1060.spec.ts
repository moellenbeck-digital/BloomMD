import { test, type Page } from "@playwright/test";
import { expectQueued, expect, finish, node, openClient, openDocument, readServerDocument, serverTitles, startRun, type Client, type Run } from "./offline-helpers";

// @t1060 — UI evidence for PR #1056 (Refs #861, `SyncProvider.ts`, `offline-conflict.ts`), which so far only integration
// and unit tests covered. Two cases:
//  1. Input before the first server answer: the sync server's answer to the handshake is held back (WebSocket route),
//     the user types into a node meanwhile, then the answer arrives. After a reload the text is still in the node.
//  2. Offline merge of node metadata: A is offline and changes the status of a node, B changes the due date of the same
//     node online. When A is back online, both show the status of A and the due date of B, without a conflict copy
//     and without the notice "File changed externally".
// Not covered here (stays with the integration tests): other node IDs in file mode.
//
// Pattern of @t529 / @t551: locally with `playwright.offline.config.ts` (`bun run --cwd apps/app test:e2e:offline`),
// on a test system with `playwright.testsystem.config.ts --grep @t1060`. Each case creates its account and files
// itself and removes them in `finish`. `routeWebSocket` only delays frames of the real sync server; it fakes nothing.

/** Opens the editor of a node (select it, "Editor öffnen"). */
async function openEditor(page: Page, title: string) {
  await node(page, title).click();
  await page.getByTestId("node-action-open-editor").click();
  await expect(page.getByTestId("node-editor")).toBeVisible();
}

async function closeEditor(page: Page) {
  await page.keyboard.press("Control+Enter");
  await expect(page.getByTestId("node-editor")).toHaveCount(0);
}

/** Makes the node a task (status "open") through the editor, like a person would. */
async function makeTask(page: Page, title: string) {
  await openEditor(page, title);
  await page.getByTestId("node-kind-select").selectOption("task");
  await closeEditor(page);
}

/** Changes status and/or due date of a node that already is a task. */
async function editTask(page: Page, title: string, values: { status?: "in_progress" | "blocked" | "done"; due?: string }) {
  await openEditor(page, title);
  if (values.status) await page.getByTestId("node-task-status").selectOption(values.status);
  if (values.due) {
    await page.getByTestId("node-task-due").fill(values.due);
    await page.getByTestId("node-task-due").blur();
  }
  await closeEditor(page);
}

/** What the editor of a node shows as status and due date (due "" = no due date). */
async function expectTask(page: Page, title: string, expected: { status: string; due: string }, label: string) {
  await openEditor(page, title);
  await expect(page.getByTestId("node-task-status"), `status of ${title} at ${label}`).toHaveValue(expected.status);
  await expect(page.getByTestId("node-task-due"), `due date of ${title} at ${label}`).toHaveValue(expected.due);
  await closeEditor(page);
}

/** The stored file has (persisted after a short delay) the given text in its node data. */
async function expectStored(run: Run, text: string) {
  await expect
    .poll(async () => JSON.stringify(await readServerDocument(run, run.alphaFile)).includes(text), { timeout: 20_000 })
    .toBe(true);
}

/** No conflict copy, no conflict list and no refusal "File changed externally" at the client, nor in the stored file. */
async function expectNoConflict(run: Run, clients: Client[]) {
  for (const client of clients) {
    await expect(client.page.locator('[data-node-label^="Konflikt:"]'), `no conflict copy at ${client.label}`).toHaveCount(0);
    await expect(client.page.getByTestId("sync-conflicts"), `no conflict list at ${client.label}`).toHaveCount(0);
    await expect(client.page.getByText(/File changed externally/), `no "changed externally" notice at ${client.label}`).toHaveCount(0);
  }
  expect((await serverTitles(run)).filter((title) => title.startsWith("Konflikt")), "no conflict copy in the stored file").toEqual([]);
}

/** Types the new title key by key into the rename input of a node. */
async function typeTitle(page: Page, from: string, to: string) {
  const target = node(page, from);
  await target.click();
  await target.press("r");
  const input = page.getByTestId("node-rename-input");
  await expect(input).toBeVisible();
  await input.fill("");
  await input.pressSequentially(to, { delay: 40 });
  await input.press("Enter");
  await expect(node(page, to)).toBeVisible();
}

test("@t1060 text typed before the first server answer is still in the node after a reload", async ({ browser }, testInfo) => {
  let run: Run | undefined;
  try {
    const started = await startRun(browser, testInfo);
    run = started.run;
    // Only the device under test stays: it has synced the file once (own browser storage, so it has a base),
    // and every later connection of it can be held back.
    await started.a.close();
    await started.b.close();
    const device = await openClient(browser, run, "A", undefined, { holdServerFrames: true });
    await openDocument(device.page, run);

    // Reload with the server's answers held back: the connection is open, but the handshake does not finish.
    device.holdServerFrames();
    await device.page.reload();
    await openDocument(device.page, run, { requireSync: false });
    await expect.poll(() => device.heldServerFrames(), { message: "the first answer of the server is held back", timeout: 30_000 }).toBeGreaterThan(0);

    // The person types while the answer is outstanding.
    const typed = "Alpha-t1060-getippt";
    await typeTitle(device.page, "Alpha", typed);
    expect(device.heldServerFrames(), "still no answer of the server").toBeGreaterThan(0);
    expect(await serverTitles(run), "the server does not have the text yet").not.toContain(typed);

    // The answer arrives; the text goes out as an edit of its own and reaches the server.
    device.releaseServerFrames();
    await expect(device.page.getByTestId("sync-status")).toContainText("Synced", { timeout: 30_000 });
    await expect(device.page.getByTestId("sync-offline-pending")).toHaveCount(0);
    await expect.poll(async () => (await serverTitles(run!)).includes(typed), { timeout: 20_000 }).toBe(true);
    await expect(node(device.page, typed)).toBeVisible();

    // After the reload the text is still in the node, and the old title did not come back.
    await device.page.reload();
    await openDocument(device.page, run, { requireSync: true, titles: [typed, "Beta", "Gamma"] });
    await expect(node(device.page, typed), "typed text after the reload").toBeVisible();
    await expect(node(device.page, "Alpha"), "old title after the reload").toHaveCount(0);
    expect((await serverTitles(run)).filter((title) => title === typed), "stored once").toHaveLength(1);
    await expectNoConflict(run, [device]);
  } finally {
    await finish(run, testInfo);
  }
});

test("@t1060 offline merge: A changes the status, B the due date of the same node, both show both, no conflict copy", async ({ browser }, testInfo) => {
  let run: Run | undefined;
  try {
    const started = await startRun(browser, testInfo);
    run = started.run;
    const { a, b } = started;

    // Starting point: Alpha is a task without due date at both devices.
    await makeTask(a.page, "Alpha");
    await expectTask(b.page, "Alpha", { status: "open", due: "" }, b.label);

    // A is offline and changes only the status.
    await a.goOffline();
    await editTask(a.page, "Alpha", { status: "in_progress" });
    await expectQueued(a.page);

    // B is online and changes only the due date of the same node; the room has it before A comes back.
    await editTask(b.page, "Alpha", { due: "2026-12-24" });
    await expectStored(run, "2026-12-24");

    await a.goOnline();
    await expect(a.page.getByTestId("sync-offline-pending")).toHaveCount(0);

    // Both show the status of A and the due date of B.
    for (const client of [a, b]) {
      await expectTask(client.page, "Alpha", { status: "in_progress", due: "2026-12-24" }, client.label);
    }
    await expectNoConflict(run, [a, b]);
    // The stored file agrees (persisted after a short delay).
    await expectStored(run, "in_progress");
    await expectStored(run, "2026-12-24");
  } finally {
    await finish(run, testInfo);
  }
});
