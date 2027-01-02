import { test, type Page } from "@playwright/test";
import {
  apiUrl, conflictCopy, expect, expectQueued, finish, labels, node, openDocument, readServerDocument, startRun, waitForEmptyRoom, type Run,
} from "./offline-helpers";

// @t1567 — a device deletes only text in a node while offline; meanwhile the whole note is saved anew (a save over the
// API, as a restore does: every entry of the room is built again). Before #1571 the deletion was lost without a trace
// and the deleted text stayed. Now (a) the room did not touch the text: the node shows the shortened text, no conflict
// copy; (b) the room changed the text itself: the node keeps the room's text and a conflict copy holds the device's
// shortened text. Beta and Gamma, untouched on the device, stay as they are and get no copy.
// Cause and rule: `unseen` in planOfflineMerge, packages/core/src/offline-conflict.ts; unit tests "#1567" there.
//
// Locally with `playwright.offline.config.ts` (`bun run --cwd apps/app test:e2e:offline`), at a test system with
// `playwright.testsystem.config.ts --grep @t1567`. The room must be empty while the note is saved (file mode writes the
// file; a living room would keep the old state), so device B is closed first, like in @t346 for a restore.

const KEPT = "Der erste Satz bleibt.";
const CUT_OFF = " Der zweite Satz wird auf dem Gerät gelöscht.";
const ROOM_TEXT = "Der Raum hat diesen Text selbst geändert.";
const BETA = "Text von Beta, unverändert.";
const GAMMA = "Text von Gamma, unverändert.";

/** The starting note of the run with a text below every node; the ids are those of `alphaMarkdown`. */
function noteMarkdown(run: Pick<Run, "tag" | "rootTitle">, alpha: string): string {
  return [
    "---",
    `title: ${run.rootTitle}`,
    `id: offline-alpha-${run.tag}`,
    "layout:",
    "  direction: LR",
    "---",
    "",
    `# ${run.rootTitle} <!-- bloommd:id=off-root -->`,
    "",
    "## Alpha <!-- bloommd:id=off-alpha -->",
    "",
    alpha,
    "",
    "## Beta <!-- bloommd:id=off-beta -->",
    "",
    BETA,
    "",
    "## Gamma <!-- bloommd:id=off-gamma -->",
    "",
    GAMMA,
    "",
  ].join("\n");
}

const startNote = (run: Run) => noteMarkdown(run, KEPT + CUT_OFF);

/** The text field of the node editor. */
const textField = (page: Page) => page.locator('[data-testid="node-content-panel"] [contenteditable="true"]').first();

async function openEditor(page: Page, title: string) {
  await node(page, title).click();
  await page.getByTestId("node-action-open-editor").click();
  await expect(page.getByTestId("node-editor")).toBeVisible();
}

async function closeEditor(page: Page) {
  await page.keyboard.press("Control+Enter");
  await expect(page.getByTestId("node-editor")).toHaveCount(0);
}

/** What the editor of a node shows as text. */
async function expectText(page: Page, title: string, text: string, label: string) {
  await openEditor(page, title);
  await expect(textField(page), `text of ${title} at ${label}`).toHaveText(text);
  await closeEditor(page);
}

/**
 * Deletes the end of the text of a node in the editor; nothing is typed. `fill` replaces the text in one step, the
 * way the other editor specs set text (auth-shortcuts). 45 single Backspace presses did not reliably end in the
 * shortened text in CI (first CI run of #1607: timeout at the check below).
 */
async function deleteTail(page: Page, title: string, tail: string) {
  await openEditor(page, title);
  const field = textField(page);
  await expect(field).toHaveText(KEPT + tail);
  await field.fill(KEPT);
  await expect(field).toHaveText(KEPT);
  await closeEditor(page);
}

/** Saves the whole note over the API (as a restore does): every entry of the room is written anew. */
async function saveWholeNote(run: Run, markdown: string) {
  const response = await run.api.request.put(apiUrl(run.alphaFile), { headers: { Origin: run.origin }, data: { markdown, overwrite: true } });
  expect(response.ok(), `save ${run.alphaFile}: ${response.status()} ${(await response.text()).slice(0, 200)}`).toBe(true);
}

/** Device A offline with the text cut in Alpha; device B gone; the room empty, ready for the save. */
async function cutOffline(browser: Parameters<typeof startRun>[0], testInfo: Parameters<typeof startRun>[1]) {
  const started = await startRun(browser, testInfo, { alphaMarkdown: startNote });
  const { run, a, b } = started;
  for (const client of [a, b]) {
    await expect(node(client.page, "Alpha"), `Alpha at ${client.label}`).toBeVisible();
    await expectText(client.page, "Alpha", KEPT + CUT_OFF, client.label);
  }
  await b.close();
  await a.goOffline();
  await deleteTail(a.page, "Alpha", CUT_OFF);
  await expectQueued(a.page);
  await waitForEmptyRoom(run);
  return { run, a };
}

/** The stored note (after a short delay) has these texts. */
async function expectStored(run: Run, expected: Record<string, string>) {
  await expect
    .poll(async () => {
      const { nodes } = await readServerDocument(run, run.alphaFile);
      return Object.fromEntries(Object.keys(expected).map((id) => [id, nodes[id]?.content?.trim()]));
    }, { timeout: 30_000 })
    .toEqual(expected);
}

const conflictLabels = async (page: Page) => (await labels(page)).filter((label) => label.startsWith("Konflikt:"));

test("@t1567 K1 the whole note is saved unchanged: the node shows the shortened text, no conflict copy", async ({ browser }, testInfo) => {
  let run: Run | undefined;
  try {
    const started = await cutOffline(browser, testInfo);
    run = started.run;
    const { a } = started;

    await saveWholeNote(run, startNote(run));
    await a.goOnline();
    await expect(a.page.getByTestId("sync-offline-pending")).toHaveCount(0);
    await expect(a.page.getByTestId("sync-status")).toContainText(/Synced|Synchronisiert/, { timeout: 30_000 });

    await expectText(a.page, "Alpha", KEPT, "A");
    await expectText(a.page, "Beta", BETA, "A");
    await expectText(a.page, "Gamma", GAMMA, "A");
    expect(await conflictLabels(a.page), "no conflict copy").toEqual([]);
    await expect(a.page.getByTestId("sync-conflicts")).toHaveCount(0);
    await expectStored(run, { "off-alpha": KEPT, "off-beta": BETA, "off-gamma": GAMMA });
    expect(Object.keys((await readServerDocument(run, run.alphaFile)).nodes).sort(), "no node added").toEqual(["off-alpha", "off-beta", "off-gamma", "off-root"]);
  } finally {
    await finish(run, testInfo);
  }
});

test("@t1567 K2 the room changed the text of the node itself: both versions stay, the device's shortened one as a copy", async ({ browser }, testInfo) => {
  let run: Run | undefined;
  try {
    const started = await cutOffline(browser, testInfo);
    run = started.run;
    const { a } = started;

    await saveWholeNote(run, noteMarkdown(run, ROOM_TEXT));
    await a.goOnline();
    await expect(a.page.getByTestId("sync-offline-pending")).toHaveCount(0);

    // The node shows the room's text, the copy the shortened text of the device.
    await expect(conflictCopy(a.page, "Alpha", "Gerät A")).toBeVisible();
    await expectText(a.page, "Alpha", ROOM_TEXT, "A");
    const copy = (await conflictLabels(a.page))[0]!;
    await openEditor(a.page, copy);
    await expect(textField(a.page), "text of the copy").toHaveText(KEPT);
    await closeEditor(a.page);

    // Beta and Gamma stay as they are, without a copy.
    await expectText(a.page, "Beta", BETA, "A");
    await expectText(a.page, "Gamma", GAMMA, "A");
    expect(await conflictLabels(a.page), "one conflict copy, for Alpha").toHaveLength(1);
    await expectStored(run, { "off-alpha": ROOM_TEXT, "off-beta": BETA, "off-gamma": GAMMA });
  } finally {
    await finish(run, testInfo);
  }
});
