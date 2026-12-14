import { test, type Browser, type TestInfo } from "@playwright/test";
import {
  conflictCopy, expectQueued, expect, finish, node, openClient, openDocument, rename, serverTitles, startRun, type Run,
} from "./offline-helpers";

// @t529 — W1: first sync of a device that edited offline before it ever reached the sync server.
// Gerät 1 (never synced, own browser storage) opens the file while the sync server is unreachable and changes
// node A. Meanwhile Gerät 2 (connected) changes node B. When Gerät 1 connects for the first time, B has to show
// the state of Gerät 2 — a node Gerät 1 did not change must never fall back to Gerät 1's older state without a
// conflict copy. If both devices changed the same node, the conflict copy with the device name stays (#261).
// Cause and fix: planOfflineMerge in packages/core/src/offline-conflict.ts (PR #539). Before the fix the node fell
// back in roughly every second run, so the first case runs three times.
//
// Runs like @t261: locally with `playwright.offline.config.ts` (`bun run --cwd apps/app test:e2e:offline`) or on a
// test system with `playwright.testsystem.config.ts --grep @t529`. Both devices use the same account.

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

for (const round of [1, 2, 3]) {
  test(`@t529 first sync: a node Gerät 1 did not change shows the state of Gerät 2, no conflict copy (run ${round})`, async ({ browser }, testInfo) => {
    let run: Run | undefined;
    try {
      const started = await startFirstSync(browser, testInfo);
      run = started.run;
      const { device1, device2 } = started;

      // Gerät 1 changes only Alpha (A) and has not reached the room yet.
      await rename(device1.page, "Alpha", "Alpha-1");
      await expectQueued(device1.page);

      // Gerät 2 changes only Beta (B); the room and the stored file have it before Gerät 1 connects.
      await rename(device2.page, "Beta", "Beta-2");
      await expect.poll(async () => (await serverTitles(run!)).includes("Beta-2"), { timeout: 20_000 }).toBe(true);
      expect(await serverTitles(run)).not.toContain("Alpha-1");

      // Gerät 1 connects for the first time.
      await device1.goOnline();
      await expect(device1.page.getByTestId("sync-offline-pending")).toHaveCount(0);

      for (const client of [device1, device2]) {
        await expect(node(client.page, "Alpha-1"), `Alpha-1 at ${client.label}`).toBeVisible();
        await expect(node(client.page, "Beta-2"), `Beta-2 at ${client.label}`).toBeVisible();
        await expect(node(client.page, "Gamma"), `Gamma at ${client.label}`).toBeVisible();
      }
      // B shows the other side's state, the old title is gone, and nothing was turned into a conflict.
      await expect(node(device1.page, "Beta")).toHaveCount(0);
      await expect(node(device2.page, "Beta")).toHaveCount(0);
      for (const client of [device1, device2]) {
        await expect(client.page.locator('[data-node-label^="Konflikt:"]'), `no conflict copy at ${client.label}`).toHaveCount(0);
        await expect(client.page.getByTestId("sync-conflicts")).toHaveCount(0);
      }

      // The stored file follows (persisted after a short delay) and keeps Gerät 2's state of B.
      await expect
        .poll(async () => {
          const titles = await serverTitles(run!);
          return titles.includes("Alpha-1") && titles.includes("Beta-2") && !titles.includes("Beta") && !titles.some((title) => title.startsWith("Konflikt"));
        }, { timeout: 20_000 })
        .toBe(true);

      // A reconnect later does not bring the old state of B back.
      await device1.dropConnection();
      await expect(device1.page.getByTestId("sync-status")).toContainText("Synced", { timeout: 30_000 });
      await expect(node(device1.page, "Beta-2")).toBeVisible();
      await expect(node(device1.page, "Beta")).toHaveCount(0);
      await expect(device1.page.locator('[data-node-label^="Konflikt:"]')).toHaveCount(0);
    } finally {
      await finish(run, testInfo);
    }
  });
}

test("@t529 first sync: both devices changed the same node, the conflict copy with the device name stays", async ({ browser }, testInfo) => {
  let run: Run | undefined;
  try {
    const started = await startFirstSync(browser, testInfo);
    run = started.run;
    const { device1, device2 } = started;

    await rename(device1.page, "Beta", "Beta-1");
    await expectQueued(device1.page);
    await rename(device2.page, "Beta", "Beta-2");
    await expect.poll(async () => (await serverTitles(run!)).includes("Beta-2"), { timeout: 20_000 }).toBe(true);

    // Gerät 1 arrives last: its state stays in the node, the state of Gerät 2 becomes the copy.
    await device1.goOnline();
    for (const client of [device1, device2]) {
      await expect(node(client.page, "Beta-1"), `Beta-1 at ${client.label}`).toBeVisible();
      await expect(conflictCopy(client.page, "Beta-2", "Gerät B"), `copy at ${client.label}`).toBeVisible();
      await expect(client.page.getByTestId("sync-conflicts-toggle"), `conflict list at ${client.label}`).toBeVisible();
      await expect(node(client.page, "Alpha"), `Alpha at ${client.label}`).toBeVisible();
      await expect(node(client.page, "Gamma"), `Gamma at ${client.label}`).toBeVisible();
    }
    const copyTitle = (await conflictCopy(device1.page, "Beta-2", "Gerät B").getAttribute("data-node-label"))!;
    expect(copyTitle).toMatch(/^Konflikt: Beta-2 \(Gerät B, \d{4}-\d{2}-\d{2} \d{2}:\d{2}\)$/);

    // The stored file has the conflict result.
    await expect
      .poll(async () => {
        const titles = await serverTitles(run!);
        return titles.includes("Beta-1") && titles.some((title) => title.startsWith("Konflikt: Beta-2 (Gerät B, "));
      }, { timeout: 20_000 })
      .toBe(true);
  } finally {
    await finish(run, testInfo);
  }
});
