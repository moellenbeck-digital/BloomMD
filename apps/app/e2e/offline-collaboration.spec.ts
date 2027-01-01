import { test } from "@playwright/test";
import {
  addChild, conflictCopy, countOf, expectQueued, expectReconnected, exportMarkdown, exportedHeadings, expect, fingerprint, finish, labels, LOCAL_PROJECT, node,
  openClient, openDocument, readHistory, readLocalSnapshots, rename, restartSyncServer, restoreAllVersions, restoreVersion, serverTitles,
  restoreViaDialog, startRun, unique, waitForEmptyRoom, type Client, type Run,
} from "./offline-helpers";

// @t261 — W1: two clients edit the same Markdown file separately offline, reconnect, and nothing is
// lost. A real content conflict becomes visible and is resolved by rule A (the server room leads,
// the state that reached the server last stays in the node, the other one becomes a
// "Konflikt: …" sibling with device and time). Reset procedure: docs/offline-konflikt.md.
//
// Two modes, one spec:
// - local (`playwright.offline.config.ts`, project `chromium-offline`): own sync server and workspace
//   folder; the pre-merge snapshots are read from that folder.
// - local cloud (`playwright.offline-cloud.config.ts`, project `chromium-offline-cloud`, #492): own sync
//   server and app on a real database; the snapshots are written to the same local folder.
// - test system (`playwright.testsystem.config.ts`): an already running system, nothing on its disk is
//   reachable. The test creates its starting files itself (unique names per run) and checks content,
//   comparison file, export and restore only through the UI and the app API (version history).
// In both modes both clients use the same account, so they share the cloud document there.

test("@t261 two clients edit offline, conflict is visible and resolvable, nothing is lost", async ({ browser }, testInfo) => {
  let run: Run | undefined;
  try {
    const started = await startRun(browser, testInfo);
    run = started.run;
    const { a, b } = started;
    const compareBefore = await fingerprint(run, run.compareFile);

    // Starting point: both see Alpha, Beta, Gamma (openDocument checked it). The stored file has them, too.
    expect(await serverTitles(run)).toEqual([run.rootTitle, "Alpha", "Beta", "Gamma"].sort());

    // Both lose the connection and edit separately.
    await a.goOffline();
    await b.goOffline();
    await rename(a.page, "Alpha", "Alpha-A");
    await addChild(a.page, run.rootTitle, "Delta");
    await rename(b.page, "Alpha", "Alpha-B");
    await expectQueued(a.page);
    await expectQueued(b.page);

    // A reloads without a connection to the sync server: the local edits stay visible.
    await a.blockSyncOnly();
    await a.page.reload();
    await openDocument(a.page, run, { requireSync: false });
    await expect(node(a.page, "Alpha-A")).toBeVisible();
    await expect(node(a.page, "Delta")).toBeVisible();
    await expect(a.page.getByTestId("sync-offline-pending")).toBeVisible();
    // The room has not seen any of it yet.
    expect(await serverTitles(run)).not.toContain("Alpha-A");

    // A reconnects first and delivers its edits; they are merged without any notice.
    await a.goOnline();
    await expect(node(a.page, "Alpha-A")).toBeVisible();
    await expect(a.page.getByTestId("sync-conflicts")).toHaveCount(0);
    await expect.poll(async () => (await serverTitles(run!)).includes("Alpha-A"), { timeout: 20_000 }).toBe(true);
    await expect(a.page.getByTestId("sync-offline-pending")).toHaveCount(0);
    // History entries before the conflict: A's merge is stored, B has not delivered anything yet.
    const historyBeforeConflict = (await readHistory(run, run.alphaFile)).revisions.length;

    // B reconnects second: its state stays in the node, A's becomes the conflict copy.
    await b.goOnline();
    for (const client of [a, b]) {
      await expect(node(client.page, "Delta"), `Delta at ${client.label}`).toBeVisible();
      await expect(node(client.page, "Alpha-B"), `Alpha-B at ${client.label}`).toBeVisible();
      await expect(conflictCopy(client.page, "Alpha-A", "Gerät A"), `copy at ${client.label}`).toBeVisible();
      await expect(client.page.getByTestId("sync-conflicts-toggle"), `conflict at ${client.label}`).toBeVisible();
    }
    await expect(node(b.page, "Alpha-A")).toHaveCount(0);

    // The copy names device and time; the conflict list offers both resolutions.
    const copyTitle = (await conflictCopy(a.page, "Alpha-A", "Gerät A").getAttribute("data-node-label"))!;
    expect(copyTitle).toMatch(/^Konflikt: Alpha-A \(Gerät A, \d{4}-\d{2}-\d{2} \d{2}:\d{2}\)$/);
    await b.page.getByTestId("sync-conflicts-toggle").click();
    await expect(b.page.getByTestId("sync-conflict")).toHaveCount(1);
    await expect(b.page.getByTestId("sync-conflict-adopt")).toBeVisible();
    await expect(b.page.getByTestId("sync-conflict-discard")).toBeVisible();
    await b.page.getByTestId("sync-conflicts-toggle").click();

    // The stored file has the conflict result (persisted after a short delay).
    await expect
      .poll(async () => {
        const titles = await serverTitles(run!);
        return titles.includes("Alpha-B") && titles.includes("Delta") && titles.some((title) => title.startsWith("Konflikt: Alpha-A (Gerät A, "));
      }, { timeout: 20_000 })
      .toBe(true);

    // Both starting versions are in the file's version history (the list the UI shows): the server's
    // version and the device's. The conflict adds exactly these two entries, in a folder and in the cloud
    // (#492; there the server's version is the entry the merge's save stores). The comparison file has none.
    await expect.poll(async () => (await readHistory(run!, run!.alphaFile)).revisions.length, { timeout: 20_000 }).toBe(historyBeforeConflict + 2);
    const historyAfterMerge = (await readHistory(run, run.alphaFile)).revisions.map((revision) => revision.id);
    const folderHistory = (await readHistory(run, run.alphaFile)).source === "local";
    if (folderHistory) expect(historyAfterMerge).toHaveLength(2);
    expect((await readHistory(run, run.compareFile)).revisions).toHaveLength(0);

    // Local mode: both starting versions are in a snapshot of the sync server taken before the merge.
    if (run.local) {
      await expect.poll(async () => (await readLocalSnapshots(run!)).length, { timeout: 10_000 }).toBe(2);
      const snapshots = await readLocalSnapshots(run);
      const conflictSnapshot = snapshots.find((snapshot) => snapshot.meta.conflictNodeIds.length > 0)!;
      expect(conflictSnapshot.meta.device).toBe("Gerät B");
      expect(conflictSnapshot.server).toContain("## Alpha-A");
      expect(conflictSnapshot.server).toContain("## Delta");
      expect(conflictSnapshot.client).toContain("## Alpha-B");
      // The heading line exactly: "## Alpha" without a suffix (not "## Alpha-A").
      expect(snapshots[0]!.server).toMatch(/^## Alpha$/m);
      expect(snapshots[0]!.client).toContain("## Alpha-A");
    }

    // Repeated connection and re-delivery create neither duplicate nodes nor another copy/snapshot.
    const before = await labels(a.page);
    await b.dropConnection();
    await expect(b.page.getByTestId("sync-status")).toContainText("Synced", { timeout: 30_000 });
    await b.dropConnection();
    await expect(b.page.getByTestId("sync-status")).toContainText("Synced", { timeout: 30_000 });
    await a.dropConnection();
    await expect(a.page.getByTestId("sync-status")).toContainText("Synced", { timeout: 30_000 });
    expect(await labels(a.page)).toEqual(before);
    expect(await labels(b.page)).toEqual(before);
    if (run.local) expect((await readLocalSnapshots(run)).length).toBe(2);
    expect((await readHistory(run, run.alphaFile)).revisions.map((revision) => revision.id)).toEqual(historyAfterMerge);
    const afterRetries = await serverTitles(run);
    expect(countOf(afterRetries, (title) => title === "Delta")).toBe(1);
    expect(countOf(afterRetries, (title) => title.startsWith("Konflikt: Alpha-A"))).toBe(1);

    // A adopts the copied version: both show the same result and the copy is gone.
    await a.page.getByTestId("sync-conflicts-toggle").click();
    await a.page.getByTestId("sync-conflict-adopt").click();
    for (const client of [a, b]) {
      await expect(node(client.page, "Alpha-A"), `adopted at ${client.label}`).toBeVisible();
      await expect(node(client.page, "Alpha-B")).toHaveCount(0);
      await expect(client.page.locator('[data-node-label^="Konflikt:"]')).toHaveCount(0);
      await expect(client.page.getByTestId("sync-conflicts")).toHaveCount(0);
    }
    expect(await labels(a.page)).toEqual(await labels(b.page));

    // Reloading and reopening keeps the result.
    await a.page.reload();
    await b.page.reload();
    for (const client of [a, b]) {
      await openDocument(client.page, run, { requireSync: true, titles: ["Alpha-A", "Beta", "Gamma"] });
      await expect(node(client.page, "Alpha-A")).toBeVisible();
      await expect(node(client.page, "Delta")).toBeVisible();
      await expect(client.page.locator('[data-node-label^="Konflikt:"]')).toHaveCount(0);
      await expect(client.page.getByTestId("sync-status")).toContainText("Synced");
    }
    const shown = await labels(a.page);
    expect(shown).toEqual([run.rootTitle, "Alpha-A", "Beta", "Gamma", "Delta"].sort());

    // The stored file matches what is shown, and so does the Markdown export.
    await expect
      .poll(async () => {
        const titles = await serverTitles(run!);
        return !titles.includes("Alpha-B") && !titles.some((title) => title.includes("Konflikt")) && titles.includes("Alpha-A");
      }, { timeout: 20_000 })
      .toBe(true);
    expect(unique(await serverTitles(run))).toEqual(shown);
    const exported = await exportMarkdown(a.page);
    expect(exportedHeadings(exported)).toEqual(shown);
    expect(exported).not.toContain("Konflikt");

    // The comparison file was never touched.
    expect(await fingerprint(run, run.compareFile)).toBe(compareBefore);

    // Restore through the version history: both starting versions can be brought back.
    await a.close();
    await b.close();
    const source = (await readHistory(run, run.alphaFile)).source;
    await waitForEmptyRoom(run);
    const versions = await restoreAllVersions(run, run.alphaFile);
    const hasConflictCopy = (titles: string[]) => titles.some((title) => title.startsWith("Konflikt"));
    // The state the server had before B's edits arrived (A's version, no copy) ...
    expect(
      versions.some((titles) => titles.includes("Alpha-A") && titles.includes("Delta") && !titles.includes("Alpha-B") && !hasConflictCopy(titles)),
      `server version in ${JSON.stringify(versions)}`,
    ).toBe(true);
    // ... and the state the reconnecting device (B) brought: its own edit only (in the cloud, too: #492).
    const deviceVersion = versions.find((titles) => titles.includes("Alpha-B") && !titles.includes("Alpha-A") && !titles.includes("Delta") && !hasConflictCopy(titles));
    expect(deviceVersion, `device version in ${JSON.stringify(versions)}`).toBeDefined();
    if (source === "cloud") {
      // ... and the merged state with B's version in the node and A's version kept as the conflict copy.
      expect(
        versions.some((titles) => titles.includes("Alpha-B") && titles.some((title) => title.startsWith("Konflikt: Alpha-A (Gerät A, "))),
        `client version in ${JSON.stringify(versions)}`,
      ).toBe(true);
    } else {
      // Every restore put the version it replaced into the history: 2 + 2 entries now. The newest one is
      // the state the last restore replaced, the device's version; restoring it brings that state back.
      const history = await readHistory(run, run.alphaFile);
      expect(history.revisions).toHaveLength(4);
      expect(await restoreVersion(run, run.alphaFile, history.revisions[0]!.id)).toEqual(deviceVersion);
      expect((await readHistory(run, run.alphaFile)).revisions).toHaveLength(5);
      // Both clients, opened anew, show exactly that content.
      await waitForEmptyRoom(run);
      for (const label of ["A", "B"] as const) {
        const client = await openClient(browser, run, label);
        await openDocument(client.page, run, { requireSync: true, titles: ["Alpha-B", "Beta", "Gamma"] });
        expect(await labels(client.page), `restored content at ${label}`).toEqual(unique(deviceVersion!));
        await expect(client.page.locator('[data-node-label^="Konflikt:"]')).toHaveCount(0);
      }
      // The comparison file still has no history and is unchanged.
      expect((await readHistory(run, run.compareFile)).revisions).toHaveLength(0);
      expect(await fingerprint(run, run.compareFile)).toBe(compareBefore);
    }
  } finally {
    await finish(run, testInfo);
  }
});

// Cloud mode (#492): the two versions of a conflict are restored the way a user does it, by clicks in the
// version-history dialog. The file-mode config leaves this case out (`@cloud-only`).
test("@t261 @cloud-only both conflict versions can be restored in the version dialog", async ({ browser }, testInfo) => {
  let run: Run | undefined;
  try {
    const started = await startRun(browser, testInfo);
    run = started.run;
    const { a, b } = started;
    await a.goOffline();
    await b.goOffline();
    await rename(a.page, "Alpha", "Alpha-A");
    await addChild(a.page, run.rootTitle, "Delta");
    await rename(b.page, "Alpha", "Alpha-B");
    await expectQueued(a.page);
    await expectQueued(b.page);
    await a.goOnline();
    await expect.poll(async () => (await serverTitles(run!)).includes("Alpha-A"), { timeout: 20_000 }).toBe(true);
    await expect(a.page.getByTestId("sync-offline-pending")).toHaveCount(0);
    const before = (await readHistory(run, run.alphaFile)).revisions.map((revision) => revision.id);
    await b.goOnline();
    await expect(conflictCopy(b.page, "Alpha-A", "Gerät A")).toBeVisible();
    // The conflict adds two entries: the server's version and the device's.
    await expect.poll(async () => (await readHistory(run!, run!.alphaFile)).revisions.length, { timeout: 20_000 }).toBe(before.length + 2);
    const conflictEntries = (await readHistory(run, run.alphaFile)).revisions.map((revision) => revision.id).filter((id) => !before.includes(id));
    expect(conflictEntries).toHaveLength(2);

    // One tab stays open for the dialog; a second open device would make the restore be refused.
    await a.close();
    await b.close();
    await waitForEmptyRoom(run);
    const tab = await openClient(browser, run, "A");
    await openDocument(tab.page, run, { requireSync: true, titles: ["Alpha-B", "Beta", "Gamma"] });

    const serverVersion = [run.rootTitle, "Alpha-A", "Beta", "Gamma", "Delta"].sort();
    const deviceVersion = [run.rootTitle, "Alpha-B", "Beta", "Gamma"].sort();
    const restored: string[] = [];
    for (const id of conflictEntries) {
      // Every restore adds an entry, so the position is read again each time.
      const revisions = (await readHistory(run, run.alphaFile)).revisions;
      const index = revisions.findIndex((revision) => revision.id === id);
      expect(index, `entry ${id} in the history`).toBeGreaterThanOrEqual(0);
      await tab.page.getByTestId("toolbar-history").click();
      await expect(tab.page.getByTestId("note-history-entry")).toHaveCount(revisions.length);
      await restoreViaDialog(tab.page, index);
      await tab.page.getByTestId("note-history-close").click();
      await expect
        .poll(async () => [serverVersion, deviceVersion].map((version) => version.join("|")).includes((await labels(tab.page)).join("|")) && !restored.includes((await labels(tab.page)).join("|")), { message: "restored content in the open tab" })
        .toBe(true);
      const shown = await labels(tab.page);
      await expect.poll(async () => unique(await serverTitles(run!)), { message: "stored file after the restore", timeout: 20_000 }).toEqual(shown);
      restored.push(shown.join("|"));
    }
    expect(restored.sort()).toEqual([serverVersion.join("|"), deviceVersion.join("|")].sort());
  } finally {
    await finish(run, testInfo);
  }
});

test("@t261 a conflict copy can be deleted instead: the node keeps its version", async ({ browser }, testInfo) => {
  let run: Run | undefined;
  try {
    const started = await startRun(browser, testInfo);
    run = started.run;
    const { a, b } = started;
    await a.goOffline();
    await b.goOffline();
    await rename(a.page, "Beta", "Beta-A");
    await rename(b.page, "Beta", "Beta-B");
    await expectQueued(a.page);
    await expectQueued(b.page);
    await a.goOnline();
    await b.goOnline();
    for (const client of [a, b]) await expect(conflictCopy(client.page, "Beta-A", "Gerät A")).toBeVisible();
    await b.page.getByTestId("sync-conflicts-toggle").click();
    await b.page.getByTestId("sync-conflict-discard").click();
    for (const client of [a, b]) {
      await expect(node(client.page, "Beta-B")).toBeVisible();
      await expect(client.page.locator('[data-node-label^="Konflikt:"]')).toHaveCount(0);
      await expect(node(client.page, "Beta-A")).toHaveCount(0);
    }
    // The stored file follows the shown state once the debounced persistence has run.
    await expect
      .poll(async () => {
        const titles = await serverTitles(run!);
        return titles.includes("Beta-B") && !titles.some((title) => title.includes("Konflikt")) && !titles.includes("Beta-A");
      }, { timeout: 20_000 })
      .toBe(true);
    const exported = await exportMarkdown(b.page);
    expect(exportedHeadings(exported)).toEqual(await labels(b.page));
  } finally {
    await finish(run, testInfo);
  }
});

// @t493 — the same offline conflict as @t261, but the sync server process is restarted while the
// clients are offline (SIGTERM, new process, see e2e/sync-restart-server.ts). The new process only has
// what the old one left on disk. Rule A must still apply: a detected conflict, nothing dropped, both
// versions in the history. Needs a sync server of its own, so it only runs in the local mode.

/** Both clients see B's state in the node, Delta and A's state as the copy; nobody got "changed externally". */
async function expectRuleAAfterRestart(run: Run, a: Client, b: Client) {
  for (const client of [a, b]) {
    await expect(node(client.page, "Delta"), `Delta at ${client.label}`).toBeVisible();
    await expect(node(client.page, "Alpha-B"), `Alpha-B at ${client.label}`).toBeVisible();
    await expect(conflictCopy(client.page, "Alpha-A", "Gerät A"), `copy at ${client.label}`).toBeVisible();
    await expect(client.page.getByTestId("sync-conflicts-toggle"), `conflict at ${client.label}`).toBeVisible();
    await expect(client.page.getByText(/File changed externally/), `no refusal at ${client.label}`).toHaveCount(0);
  }
  await expect(node(b.page, "Alpha-A")).toHaveCount(0);
  await expect
    .poll(async () => {
      const titles = await serverTitles(run);
      return titles.includes("Alpha-B") && countOf(titles, (title) => title === "Delta") === 1
        && countOf(titles, (title) => title.startsWith("Konflikt: Alpha-A (Gerät A, ")) === 1 && !titles.includes("Alpha-A");
    }, { timeout: 20_000 })
    .toBe(true);
  // Both starting versions are in the history of the file: the server's (A's) and the device's (B's).
  await expect.poll(async () => (await readHistory(run, run.alphaFile)).revisions.length, { timeout: 20_000 }).toBe(2);
}

test("@t493 sync server restarts between the reconnects: conflict detected, nothing lost, both versions restorable", async ({ browser }, testInfo) => {
  test.skip(testInfo.project.name !== LOCAL_PROJECT, "needs a local sync server to restart");
  let run: Run | undefined;
  try {
    const started = await startRun(browser, testInfo);
    run = started.run;
    const { a, b } = started;

    await a.goOffline();
    await b.goOffline();
    await rename(a.page, "Alpha", "Alpha-A");
    await addChild(a.page, run.rootTitle, "Delta");
    await rename(b.page, "Alpha", "Alpha-B");
    await expectQueued(a.page);
    await expectQueued(b.page);

    // A reconnects first; its edits reach the stored file.
    await a.goOnline();
    await expect.poll(async () => (await serverTitles(run!)).includes("Alpha-A"), { timeout: 20_000 }).toBe(true);
    await expect(a.page.getByTestId("sync-offline-pending")).toHaveCount(0);

    // The sync server process stops gracefully and a new one starts. A was connected and reconnects by itself.
    const restarted = await restartSyncServer();
    expect(restarted.exitCode).toBe(0);
    await a.goOnline();
    await expectReconnected(a);
    await expect(node(a.page, "Alpha-A")).toBeVisible();
    await expect(a.page.getByTestId("sync-conflicts")).toHaveCount(0);

    // B reconnects to the new process: its state stays in the node, A's becomes the conflict copy.
    await b.goOnline();
    await expectRuleAAfterRestart(run, a, b);
    const snapshots = await readLocalSnapshots(run);
    const conflictSnapshot = snapshots.find((snapshot) => snapshot.meta.conflictNodeIds.length > 0);
    expect(conflictSnapshot?.meta.device).toBe("Gerät B");
    expect(conflictSnapshot?.server).toContain("## Alpha-A");
    expect(conflictSnapshot?.client).toContain("## Alpha-B");

    // Both starting versions can be restored: A's (with Delta, no copy) and B's (its own edit only).
    await a.close();
    await b.close();
    await waitForEmptyRoom(run);
    const versions = await restoreAllVersions(run, run.alphaFile);
    const hasConflictCopy = (titles: string[]) => titles.some((title) => title.startsWith("Konflikt"));
    expect(
      versions.some((titles) => titles.includes("Alpha-A") && titles.includes("Delta") && !titles.includes("Alpha-B") && !hasConflictCopy(titles)),
      `server version in ${JSON.stringify(versions)}`,
    ).toBe(true);
    expect(
      versions.some((titles) => titles.includes("Alpha-B") && !titles.includes("Alpha-A") && !titles.includes("Delta") && !hasConflictCopy(titles)),
      `device version in ${JSON.stringify(versions)}`,
    ).toBe(true);
  } finally {
    await finish(run, testInfo);
  }
});

test("@t493 sync server restarts before any reconnect: both clients merge by rule A", async ({ browser }, testInfo) => {
  test.skip(testInfo.project.name !== LOCAL_PROJECT, "needs a local sync server to restart");
  let run: Run | undefined;
  try {
    const started = await startRun(browser, testInfo);
    run = started.run;
    const { a, b } = started;

    await a.goOffline();
    await b.goOffline();
    await rename(a.page, "Alpha", "Alpha-A");
    await addChild(a.page, run.rootTitle, "Delta");
    await rename(b.page, "Alpha", "Alpha-B");
    await expectQueued(a.page);
    await expectQueued(b.page);

    // Both are offline while the process stops and a new one starts.
    expect((await restartSyncServer()).exitCode).toBe(0);

    // The reconnect to the new process is awaited (connected, queue delivered), not a fixed time.
    await a.goOnline();
    await expectReconnected(a);
    await expect.poll(async () => (await serverTitles(run!)).includes("Alpha-A"), { timeout: 20_000 }).toBe(true);
    await b.goOnline();
    await expectRuleAAfterRestart(run, a, b);
  } finally {
    await finish(run, testInfo);
  }
});
