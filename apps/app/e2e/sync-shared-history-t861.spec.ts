import { test, type Browser, type Page } from "@playwright/test";
import {
  addChild,
  createFile,
  deleteFile,
  expectQueued,
  expect,
  finish,
  node,
  openClient,
  openDocument,
  readServerDocument,
  serverTitles,
  startRun,
  type Client,
  type Run,
} from "./offline-helpers";

// @t861 — UI evidence for the sync work of ticket 861 (shared history of room and devices; parts 1–4, #1099 and
// #1117–#1120), which so far only integration and unit tests covered. Four cases:
//  1. Input before the first server answer: the answer of the sync server to the handshake is held back (WebSocket
//     route), the person renames a node and adds a new one meanwhile, then the answer arrives. Both edits are in the map
//     after a reload and in the stored file.
//  2. The connection is cut after typing, before the server has answered; the provider reconnects by itself. The input
//     is in the map after the reconnect and after a reload, and in the stored file.
//  3. Two devices edit different nodes of the same note, one of them offline. Afterwards both devices and the stored
//     file have both changes, without a conflict copy and without the notice "File changed externally".
//  4. A large note (several hundred nodes): input before the first answer and after reconnecting is kept; the
//     connection stays stable (no loop of aborted connections).
// Not covered here: which frame the device sends for the large note (no frame capture; see the case), the known limit "same field, connection lost" (PR 5), foreign node IDs of old clients, file mode
// of a folder / Obsidian.
//
// Pattern of @t1060 (`sync-first-edits-t1060.spec.ts`): locally with `playwright.offline.config.ts`
// (`bun run --cwd apps/app test:e2e:offline`), on a test system with `playwright.testsystem.config.ts --grep @t861`.
// Each case creates its account and files itself and removes them in `finish`. `routeWebSocket` only delays frames of
// the real sync server or closes the connection; it fakes nothing.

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

/** The stored file has (persisted after a short delay) a node with exactly this title. */
async function expectStoredTitle(run: Run, title: string) {
  await expect.poll(async () => (await serverTitles(run)).includes(title), { message: `"${title}" in the stored file`, timeout: 30_000 }).toBe(true);
}

/** The synced state without the marker "Saved locally": everything reached the server. */
async function expectSynced(client: Client) {
  await expect(client.page.getByTestId("sync-status")).toContainText("Synced", { timeout: 30_000 });
  await expect(client.page.getByTestId("sync-offline-pending")).toHaveCount(0);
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

/** Every title exactly once in the stored file (a doubled node would show a different history for room and device). */
async function expectStoredOnce(run: Run, titles: string[]) {
  const stored = await serverTitles(run);
  for (const title of titles) expect(stored.filter((entry) => entry === title), `"${title}" stored once`).toHaveLength(1);
}

/**
 * Starts the run, closes both start clients and opens one device whose server answers can be held back. The device has
 * synced the file once (own browser storage, so it has a base) and every later connection of it can be held back.
 */
async function openHoldingDevice(run: Run, client: Client, browser: Browser, titles?: string[]) {
  await client.close();
  const device = await openClient(browser, run, "A", undefined, { holdServerFrames: true });
  await openDocument(device.page, run, { requireSync: true, titles });
  return device;
}

/** Reloads the device with the answers of the server held back: connection open, handshake not finished. */
async function reloadHeld(device: Client, run: Run) {
  device.holdServerFrames();
  await device.page.reload();
  await openDocument(device.page, run, { requireSync: false });
  await expect.poll(() => device.heldServerFrames(), { message: "the first answer of the server is held back", timeout: 30_000 }).toBeGreaterThan(0);
}

/**
 * A large note, large in bytes (not in nodes): the three known nodes of the run plus `groups` branches, each with
 * `branches` sub-branches of four nodes in a row (headings of level 3 to 6). Every sub-branch node carries a body of
 * about `BODY_BYTES`. The map stays small (a few dozen nodes, so Alpha, Beta and Gamma stay in the viewport that is
 * fitted once when the map opens), but the note is about 600 KB: the whole reconcile frame (base and local state, both in
 * full, measured about 1.2 MB) is over the message limit of the sync server (1 MiB, as in production), the note alone is not.
 * The case does not capture frames, so it does not prove which frame the device sent; it proves input, nodes, text and a
 * stable connection for a note of this size (before this size was handled, the server closed the connection with 1009).
 */
const LARGE_GROUPS = 3;
const LARGE_BRANCHES = 3;
const BODY_BYTES = 16_000;
/** Smallest size of the stored note in bytes and the message limit of the sync server (default of SYNC_MAX_MESSAGE_BYTES). */
const LARGE_MIN_BYTES = 500_000;
const MESSAGE_LIMIT_BYTES = 1024 * 1024;
/** How long the connection count must stay the same after the reconnect (a loop of aborted connections would show within this time). */
const IDLE_CHECK_MS = 8_000;

/** A body of about `bytes` characters in paragraphs; `seed` makes every body different. */
function bodyText(seed: string, bytes: number): string {
  const sentence = `Absatz ${seed} mit Text für eine große Notiz im Test von Ticket 861. `;
  const paragraph = sentence.repeat(6).trim();
  const paragraphs: string[] = [];
  let size = 0;
  while (size < bytes) {
    paragraphs.push(paragraph);
    size += paragraph.length + 2;
  }
  return paragraphs.join("\n\n");
}

function largeMarkdown(run: Pick<Run, "tag" | "rootTitle">, groups: number, branches: number): string {
  const lines = [
    "---",
    `title: ${run.rootTitle}`,
    `id: offline-gross-${run.tag}`,
    "layout:",
    "  direction: LR",
    "---",
    "",
    `# ${run.rootTitle} <!-- bloommd:id=off-root -->`,
    "",
    "Große Notiz für #861: viele Bytes, wenige Knoten.",
    "",
    "## Alpha <!-- bloommd:id=off-alpha -->",
    "",
    "## Beta <!-- bloommd:id=off-beta -->",
    "",
    "## Gamma <!-- bloommd:id=off-gamma -->",
    "",
  ];
  for (let group = 1; group <= groups; group += 1) {
    const g = String(group).padStart(2, "0");
    lines.push(`## Sammlung ${g} <!-- bloommd:id=big-g${g} -->`, "");
    for (let branch = 1; branch <= branches; branch += 1) {
      const b = String(branch).padStart(2, "0");
      lines.push(`### Zweig ${g}-${b} <!-- bloommd:id=big-g${g}-b${b} -->`, "", bodyText(`${g}-${b}`, BODY_BYTES), "");
      for (let level = 1; level <= 3; level += 1) {
        lines.push(`${"#".repeat(3 + level)} Blatt ${g}-${b}-${level} <!-- bloommd:id=big-g${g}-b${b}-l${level} -->`, "", bodyText(`${g}-${b}-${level}`, BODY_BYTES), "");
      }
    }
  }
  return lines.join("\n");
}

/**
 * Every non-empty body text of the stored file, sorted. Not by node id: the ids of text nodes follow the path of the
 * node (`node-identity.ts`), so they change with a rename. The list shows a lost, doubled or changed body.
 */
async function storedBodies(run: Run, filename: string): Promise<string[]> {
  const doc = await readServerDocument(run, filename);
  return Object.values(doc.nodes).map((entry) => entry.content ?? "").filter((body) => body !== "").sort();
}

const bodyBytes = (bodies: string[]) => bodies.reduce((sum, body) => sum + Buffer.byteLength(body), 0);

/** Root, Alpha, Beta, Gamma, the branches and their sub-branches of four nodes. */
function largeMarkdownNodeCount(groups: number, branches: number): number {
  return 4 + groups + groups * branches * 4;
}

test("@t861 input before the first server answer: rename and new node are kept, also after a reload", async ({ browser }, testInfo) => {
  let run: Run | undefined;
  try {
    const started = await startRun(browser, testInfo);
    run = started.run;
    await started.b.close();
    const device = await openHoldingDevice(run, started.a, browser);

    // Reload with the server's answers held back, then edit while the answer is outstanding.
    await reloadHeld(device, run);
    const renamed = "Alpha-t861-umbenannt";
    const created = "Neu-t861-ohne-antwort";
    await typeTitle(device.page, "Alpha", renamed);
    await addChild(device.page, "Beta", created);
    expect(device.heldServerFrames(), "still no answer of the server").toBeGreaterThan(0);
    expect(await serverTitles(run), "the server has neither edit yet").not.toContain(renamed);
    await expectQueued(device.page);

    // The answer arrives; both edits go out and reach the server.
    device.releaseServerFrames();
    await expectSynced(device);
    await expectStoredTitle(run, renamed);
    await expectStoredTitle(run, created);

    // After the reload the map shows the renamed node and the new node; the old title did not come back.
    await device.page.reload();
    await openDocument(device.page, run, { requireSync: true, titles: [renamed, "Beta", "Gamma", created] });
    await expect(node(device.page, renamed), "renamed node after the reload").toBeVisible();
    await expect(node(device.page, created), "new node after the reload").toBeVisible();
    await expect(node(device.page, "Alpha"), "old title after the reload").toHaveCount(0);
    await expectStoredOnce(run, [renamed, created]);
    await expectNoConflict(run, [device]);
  } finally {
    await finish(run, testInfo);
  }
});

test("@t861 connection lost after typing, before the server answered: input is kept after reconnecting and reloading", async ({ browser }, testInfo) => {
  let run: Run | undefined;
  try {
    const started = await startRun(browser, testInfo);
    run = started.run;
    await started.b.close();
    const device = await openHoldingDevice(run, started.a, browser);

    await reloadHeld(device, run);
    const typed = "Beta-t861-getippt";
    await typeTitle(device.page, "Beta", typed);
    await expectQueued(device.page);
    expect(await serverTitles(run), "the server does not have the text yet").not.toContain(typed);

    // The connection breaks before the server has answered. The provider opens a new connection by itself; the
    // held frames of the dead connection are dropped, the ones of the new connection pass after the release.
    const connections = device.syncConnections();
    await device.dropConnection();
    await expect.poll(() => device.syncConnections(), { message: "the provider reconnects by itself", timeout: 60_000 }).toBeGreaterThan(connections);
    device.releaseServerFrames();

    // After the reconnect the input is still in the map, synced, and in the stored file.
    await expectSynced(device);
    await expect(node(device.page, typed), "typed text after the reconnect").toBeVisible();
    await expectStoredTitle(run, typed);

    // After a reload it is still there and the old title did not come back.
    await device.page.reload();
    await openDocument(device.page, run, { requireSync: true, titles: ["Alpha", typed, "Gamma"] });
    await expect(node(device.page, typed), "typed text after the reload").toBeVisible();
    await expect(node(device.page, "Beta"), "old title after the reload").toHaveCount(0);
    await expectStoredOnce(run, [typed]);
    await expectNoConflict(run, [device]);
  } finally {
    await finish(run, testInfo);
  }
});

test("@t861 two devices edit different nodes of the same note, one offline: both have both changes, no conflict copy", async ({ browser }, testInfo) => {
  let run: Run | undefined;
  try {
    const started = await startRun(browser, testInfo);
    run = started.run;
    const { a, b } = started;

    // A is offline and renames one node and adds another below a second one.
    const renamedByA = "Alpha-t861-von-A";
    const createdByA = "Kind-t861-von-A";
    await a.goOffline();
    await typeTitle(a.page, "Alpha", renamedByA);
    await addChild(a.page, "Beta", createdByA);
    await expectQueued(a.page);

    // B is online and renames a third node; the stored file has it before A comes back.
    const renamedByB = "Gamma-t861-von-B";
    await typeTitle(b.page, "Gamma", renamedByB);
    await expectStoredTitle(run, renamedByB);

    await a.goOnline();
    await expect(a.page.getByTestId("sync-offline-pending")).toHaveCount(0);

    // Both devices show all three changes and none of the old titles; the stored file agrees.
    for (const client of [a, b]) {
      for (const title of [renamedByA, createdByA, renamedByB]) {
        await expect(node(client.page, title), `"${title}" at ${client.label}`).toBeVisible();
      }
      for (const old of ["Alpha", "Gamma"]) await expect(node(client.page, old), `old title "${old}" at ${client.label}`).toHaveCount(0);
    }
    await expectStoredTitle(run, renamedByA);
    await expectStoredTitle(run, createdByA);
    await expectStoredOnce(run, [renamedByA, createdByA, renamedByB]);
    await expectNoConflict(run, [a, b]);

    // After a reload both devices still agree.
    for (const client of [a, b]) {
      await client.page.reload();
      await openDocument(client.page, run, { requireSync: true, titles: [renamedByA, "Beta", renamedByB, createdByA] });
    }
    await expectNoConflict(run, [a, b]);
  } finally {
    await finish(run, testInfo);
  }
});

test("@t861 large note: input before the first answer and after reconnecting is kept, the connection stays stable", async ({ browser }, testInfo) => {
  let run: Run | undefined;
  let large: Run | undefined;
  try {
    const started = await startRun(browser, testInfo);
    run = started.run;
    testInfo.setTimeout(420_000);
    // The large note is its own file (own room, no state of the small starting file): 43 nodes, about 600 KB of Markdown, more than half of the message limit.
    await started.a.close();
    await started.b.close();
    large = { ...run, alphaFile: `offline-gross-${run.tag}.md`, rootTitle: `Offline Gross ${run.tag}` };
    await createFile(large, large.alphaFile, largeMarkdown(large, LARGE_GROUPS, LARGE_BRANCHES));
    const device = await openClient(browser, large, "A", undefined, { holdServerFrames: true });
    await openDocument(device.page, large, { requireSync: true });
    const bodiesBefore = await storedBodies(large, large.alphaFile);
    const bytes = bodyBytes(bodiesBefore);
    expect(bytes, "the stored note is large in bytes").toBeGreaterThan(LARGE_MIN_BYTES);
    expect(bytes, "and below the message limit of one sync message").toBeLessThan(MESSAGE_LIMIT_BYTES);
    expect((await serverTitles(large, large.alphaFile)).length, "the stored note has all nodes").toBe(largeMarkdownNodeCount(LARGE_GROUPS, LARGE_BRANCHES));

    // First input: before the first answer of the server after a reload.
    await reloadHeld(device, large);
    const first = "Alpha-t861-gross";
    await typeTitle(device.page, "Alpha", first);
    expect(await serverTitles(large, large.alphaFile), "the server does not have the first input yet").not.toContain(first);
    device.releaseServerFrames();
    await expectSynced(device);
    await expectStoredTitle(large, first);

    // Second input: the connection is lost, the person types offline, and the device connects again.
    const second = "Beta-t861-gross-offline";
    await device.goOffline();
    await typeTitle(device.page, "Beta", second);
    await expectQueued(device.page);
    await device.goOnline();
    await expectSynced(device);
    await expectStoredTitle(large, second);

    // No loop of aborted connections: after the reconnect the number of connections stays the same for a while.
    const connections = device.syncConnections();
    await device.page.waitForTimeout(IDLE_CHECK_MS);
    expect(device.syncConnections(), "no new connection while idle (no abort loop)").toBe(connections);
    await expect(device.page.getByTestId("sync-status")).toContainText("Synced");

    // After a reload both inputs are in the large note, and nothing of it is lost or doubled.
    await device.page.reload();
    await openDocument(device.page, large, { requireSync: true, titles: [first, second, "Gamma"] });
    await expect(node(device.page, first), "first input after the reload").toBeVisible();
    await expect(node(device.page, second), "second input after the reload").toBeVisible();
    await expect(node(device.page, "Alpha"), "old title after the reload").toHaveCount(0);
    const stored = await serverTitles(large, large.alphaFile);
    expect(stored, "last node of the large note is kept").toContain("Blatt 03-03-3");
    // The inputs only changed titles: every body is still there, unchanged, and none appears twice.
    const bodiesAfter = await storedBodies(large, large.alphaFile);
    expect(bodiesAfter.length, "number of bodies as before the inputs").toBe(bodiesBefore.length);
    expect(bodiesAfter.filter((body, index) => body !== bodiesBefore[index]).length, "bodies that differ from before the inputs").toBe(0);
    expect(bodyBytes(bodiesAfter), "same amount of text as before the inputs").toBe(bytes);
    expect(stored.length, "no node lost or doubled").toBe(largeMarkdownNodeCount(LARGE_GROUPS, LARGE_BRANCHES));
    await expectStoredOnce(large, [first, second]);
    await expect(device.page.getByTestId("sync-status")).toContainText("Synced");
    await expectNoConflict(large, [device]);
  } finally {
    // The large file is removed here (finish only knows the files of the start run); its room needs no client left.
    if (run && large) {
      for (const context of run.contexts) await context.close().catch(() => undefined);
      await deleteFile(run, large.alphaFile).catch(() => undefined);
    }
    await finish(run, testInfo);
  }
});
