import { test } from "@playwright/test";
import { expect, expectQueued, finish, node, openDocument, openTab, rename, serverTitles, startRun, type Client, type Run, type Tab } from "./offline-helpers";

// @t1580 — two or three tabs of one browser profile share the offline queue of a note. Before #1580 the queue of the
// tab that wrote last won: with a conflict the input of the tab that typed after the other one closed was dropped
// (with a warning), without one it depended on the timing which of two inputs stayed, without a message. Now the
// queues of tabs with the same history are put together (`mergeRecords`, packages/ui/src/sync/offline-queue.ts), so
// every input is delivered; where they cannot be (another history) the tab says so and offers to keep a copy.
//
// Tab "B" is the page of the client (`a.page`), tab "A" (and "C") are further pages of the same profile (`openTab`).
// A tab's input counts as delivered when the note, reloaded after the connection is back, shows it and the stored
// note has it. The case "cannot be put together" is covered by unit tests ("another history" in
// offline-queue-close.test.ts and offline-queue-merge.test.ts): it needs two room histories, which a run here
// does not have.
//
// Locally with `playwright.offline.config.ts` (`bun run --cwd apps/app test:e2e:offline`), against a test system
// with `playwright.testsystem.config.ts --grep @t1580`.

const KEEP_COPY = "keep-copy-banner";

/** Goes offline with every tab of the profile: the network of the profile and the sync connection of each tab. */
async function allOffline(client: Client, tabs: Tab[]) {
  await client.goOffline();
  for (const tab of tabs) await tab.goOffline();
}

/**
 * The connection is back and the note was opened anew in the tab that is left (the queue is delivered when a tab
 * opens the note, a reload shows what the note holds): every title is on the screen and in the stored note.
 */
async function expectDelivered(run: Run, client: Client, titles: string[], gone: string[]) {
  await client.goOnline();
  await client.page.reload();
  await openDocument(client.page, run, { requireSync: true, titles });
  for (const title of titles) await expect(node(client.page, title), `${title} after the reload`).toBeVisible();
  await expect
    .poll(async () => {
      const stored = await serverTitles(run);
      return { present: titles.filter((title) => stored.includes(title)), missing: gone.filter((title) => stored.includes(title)) };
    }, { timeout: 45_000, intervals: [1_000, 2_000, 3_000] })
    .toEqual({ present: titles, missing: [] });
  await expect(client.page.getByTestId(KEEP_COPY)).toHaveCount(0);
}

test("@t1580 K1 two tabs offline, A closes, then B types on: the note holds the input of A and of B", async ({ browser }, testInfo) => {
  let run: Run | undefined;
  try {
    const started = await startRun(browser, testInfo);
    run = started.run;
    const { a } = started;
    const tabA = await openTab(a, run);
    await allOffline(a, [tabA]);

    await rename(tabA.page, "Alpha", "Alpha von Tab A");
    await expectQueued(tabA.page);
    await rename(a.page, "Beta", "Beta von Tab B");
    await expectQueued(a.page);
    await tabA.close();
    // Typed after A is gone: this is what was lost before.
    await rename(a.page, "Gamma", "Gamma von Tab B");
    await expectQueued(a.page);

    await expectDelivered(run, a, ["Alpha von Tab A", "Beta von Tab B", "Gamma von Tab B"], ["Alpha", "Beta", "Gamma"]);
    // The other client of the account gets all three as well.
    for (const title of ["Alpha von Tab A", "Beta von Tab B", "Gamma von Tab B"]) await expect(node(started.b.page, title)).toBeVisible({ timeout: 30_000 });
  } finally {
    await finish(run, testInfo);
  }
});

test("@t1580 K2 A types, then B, A closes without further input: both inputs are in the note", async ({ browser }, testInfo) => {
  let run: Run | undefined;
  try {
    const started = await startRun(browser, testInfo);
    run = started.run;
    const { a } = started;
    const tabA = await openTab(a, run);
    await allOffline(a, [tabA]);

    await rename(tabA.page, "Alpha", "Alpha von Tab A");
    await expectQueued(tabA.page);
    await rename(a.page, "Beta", "Beta von Tab B");
    await expectQueued(a.page);
    // No further input in A: what was in the queue before is all there is when the tab closes.
    await tabA.close();

    await expectDelivered(run, a, ["Alpha von Tab A", "Beta von Tab B"], ["Alpha", "Beta"]);
  } finally {
    await finish(run, testInfo);
  }
});

test("@t1580 K3 three tabs offline type, the tabs close one after the other: all three inputs are in the note", async ({ browser }, testInfo) => {
  let run: Run | undefined;
  try {
    const started = await startRun(browser, testInfo);
    run = started.run;
    const { a } = started;
    const tabA = await openTab(a, run);
    const tabC = await openTab(a, run);
    await allOffline(a, [tabA, tabC]);

    await rename(tabA.page, "Alpha", "Alpha von Tab A");
    await expectQueued(tabA.page);
    await rename(a.page, "Beta", "Beta von Tab B");
    await expectQueued(a.page);
    await rename(tabC.page, "Gamma", "Gamma von Tab C");
    await expectQueued(tabC.page);
    await tabA.close();
    await tabC.close();

    await expectDelivered(run, a, ["Alpha von Tab A", "Beta von Tab B", "Gamma von Tab C"], ["Alpha", "Beta", "Gamma"]);
  } finally {
    await finish(run, testInfo);
  }
});

test("@t1580 K4 one tab alone: offline input stays over a lost and regained connection, without a conflict message", async ({ browser }, testInfo) => {
  let run: Run | undefined;
  try {
    const started = await startRun(browser, testInfo);
    run = started.run;
    const { a } = started;
    await a.goOffline();
    await rename(a.page, "Alpha", "Alpha allein");
    await expectQueued(a.page);
    await expect(a.page.getByTestId(KEEP_COPY)).toHaveCount(0);

    await a.goOnline();
    await expect(a.page.getByTestId(KEEP_COPY)).toHaveCount(0);
    await expect(node(a.page, "Alpha allein")).toBeVisible();
    await expect.poll(async () => (await serverTitles(run!)).includes("Alpha allein"), { timeout: 45_000 }).toBe(true);
  } finally {
    await finish(run, testInfo);
  }
});
