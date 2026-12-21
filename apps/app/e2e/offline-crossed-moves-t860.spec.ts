import { test, type Page, type TestInfo, type Browser } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { addChild, expect, expectQueued, exportMarkdown, finish, localWorkspace, node, openDocument, startRun, type Client, type Run } from "./offline-helpers";

// @t860 — two devices move two branches against each other (Alpha under Beta, Beta under Alpha). Merged, the
// child lists form a circle that no list from the root reaches. Both maps and the saved file must still show
// every node, and all three must show the same tree. Real browsers, real sync server; the moves are made by
// dragging on the canvas. `routeWebSocket` only delays or cuts frames, it never changes them.

const TITLES = ["Alpha", "Alpha Kind", "Beta", "Beta Kind", "Gamma"];

/** Heading lines without id comments: level and order of the headings are the tree. */
const outline = (markdown: string) => markdown.split("\n").filter((line) => /^#{1,6} /.test(line)).map((line) => line.replace(/\s*<!--.*$/, "").trimEnd());

/** Uncaught page errors and failed layouts; a UI that cannot show a merged state lands here. */
function watchErrors(clients: Client[]): string[] {
  const errors: string[] = [];
  for (const client of clients) {
    client.page.on("pageerror", (error) => errors.push(`${client.label}: ${error.message}`));
    client.page.on("console", (message) => {
      if (message.type() === "error" && /layout|Maximum call stack/i.test(message.text())) errors.push(`${client.label}: ${message.text()}`);
    });
  }
  return errors;
}

async function start(browser: Browser, testInfo: TestInfo): Promise<{ run: Run; a: Client; b: Client; errors: string[] }> {
  const { run, a, b } = await startRun(browser, testInfo);
  // On top of the 240 s of the shared helpers: two children are added first, and the trees are checked twice.
  testInfo.setTimeout(420_000);
  const errors = watchErrors([a, b]);
  await addChild(a.page, "Alpha", "Alpha Kind");
  await addChild(a.page, "Beta", "Beta Kind");
  for (const title of TITLES) await expect(node(b.page, title)).toBeVisible();
  return { run, a, b, errors };
}

/** Drags `source` onto the middle of `target`, which makes it a child of `target`. */
async function dragOnto(page: Page, source: string, target: string) {
  const from = (await node(page, source).boundingBox())!;
  const to = (await node(page, target).boundingBox())!;
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 20 });
  await page.mouse.up();
  // The device's own map shows the move: the target's level plus one.
  await expect(async () => {
    const lines = outline(await exportMarkdown(page));
    const level = (title: string) => lines.find((line) => line.replace(/^#+ /, "") === title)?.indexOf(" ");
    expect(level(source), lines.join(" | ")).toBe(level(target)! + 1);
  }).toPass({ timeout: 15_000 });
}

/** The saved file has every node exactly once, both maps draw it, and both show the file's tree. */
async function expectSameCompleteTree(run: Run, a: Client, b: Client) {
  const expected = [run.rootTitle, ...TITLES].sort();
  const file = async () => outline(await readFile(resolve(localWorkspace, run.alphaFile), "utf8"));
  // The file first: what it lacks is lost for good, and the message names it.
  await expect(async () => {
    const lines = await file();
    expect(lines.map((line) => line.replace(/^#+ /, "")).sort(), `file: ${lines.join(" | ")}`).toEqual(expected);
  }).toPass({ timeout: 30_000 });
  for (const client of [a, b]) {
    for (const title of TITLES) await expect(node(client.page, title), `${client.label}: ${title} on the canvas`).toBeVisible();
  }
  await expect(async () => {
    const saved = await file();
    for (const client of [a, b]) expect(outline(await exportMarkdown(client.page)), `${client.label}: map = file`).toEqual(saved);
  }).toPass({ timeout: 30_000 });
}

/** The same again after both pages loaded anew. */
async function expectSameAfterReload(run: Run, a: Client, b: Client) {
  for (const client of [a, b]) {
    await client.page.reload();
    await openDocument(client.page, run);
  }
  await expectSameCompleteTree(run, a, b);
}

/** Puts a delay line in front of the client's outgoing sync frames (a slow network). */
async function delayLine(client: Client) {
  let held: (() => void)[] | null = null;
  let connections = 0;
  await client.page.routeWebSocket(/\/ws\//, (route) => {
    const server = route.connectToServer();
    connections += 1;
    route.onMessage((message) => {
      if (held) held.push(() => server.send(message));
      else server.send(message);
    });
  });
  // The open connection still runs without the delay line; the next one goes through it.
  await client.dropConnection();
  await expect.poll(() => connections, { timeout: 30_000 }).toBe(1);
  await expect(client.page.getByTestId("sync-status")).toContainText("Synced");
  return {
    hold: () => { held = []; },
    release: () => {
      const queued = held ?? [];
      held = null;
      for (const send of queued) send();
    },
  };
}

let current: Run | undefined;
test.afterEach(async ({}, testInfo) => {
  await finish(current, testInfo);
  current = undefined;
});

test("@t860 both online, moves cross in transit: both maps and the file keep every node", async ({ browser }, testInfo) => {
  const { run, a, b, errors } = await start(browser, testInfo);
  current = run;
  const lineA = await delayLine(a);
  const lineB = await delayLine(b);

  // Neither move leaves its device before both are made: neither side knows the other one.
  lineA.hold();
  lineB.hold();
  await dragOnto(a.page, "Alpha", "Beta");
  await dragOnto(b.page, "Beta", "Alpha");
  // The node B works on will be part of the circle.
  await node(b.page, "Beta Kind").click();
  lineA.release();
  // B has not sent its own move yet, so A's move merges with it into a circle that no server has repaired for B.
  // Its page has to stay usable with that map until the repair arrives.
  await expect(node(b.page, "Alpha"), "B: the circle arrived").toHaveCount(0, { timeout: 15_000 });
  lineB.release();

  await expectSameCompleteTree(run, a, b);
  await expectSameAfterReload(run, a, b);
  expect(errors).toEqual([]);
});

test("@t860 one device offline: its crossed move comes back without losing a node", async ({ browser }, testInfo) => {
  const { run, a, b, errors } = await start(browser, testInfo);
  current = run;

  await b.goOffline();
  await dragOnto(b.page, "Beta", "Alpha");
  await expectQueued(b.page);
  await dragOnto(a.page, "Alpha", "Beta");
  await expect.poll(async () => outline(await readFile(resolve(localWorkspace, run.alphaFile), "utf8")), { timeout: 15_000 }).toContain("### Alpha");
  await b.goOnline();

  await expectSameCompleteTree(run, a, b);
  await expectSameAfterReload(run, a, b);
  expect(errors).toEqual([]);
});

test("@t860 both devices offline: crossed moves merge into one complete tree", async ({ browser }, testInfo) => {
  const { run, a, b, errors } = await start(browser, testInfo);
  current = run;

  await a.goOffline();
  await b.goOffline();
  await dragOnto(a.page, "Alpha", "Beta");
  await dragOnto(b.page, "Beta", "Alpha");
  await expectQueued(a.page);
  await expectQueued(b.page);
  await a.goOnline();
  await expect.poll(async () => outline(await readFile(resolve(localWorkspace, run.alphaFile), "utf8")), { timeout: 15_000 }).toContain("### Alpha");
  await b.goOnline();

  await expectSameCompleteTree(run, a, b);
  await expectSameAfterReload(run, a, b);
  expect(errors).toEqual([]);
});
