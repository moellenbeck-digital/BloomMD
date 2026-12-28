import { test, type Page } from "@playwright/test";
import { expect, finish, node, openDocument, serverTitles, startRun, type Run } from "./offline-helpers";

// @t1305 — a reload while an input field of a node is still open. The typed text is taken over; where it cannot
// reach the server, the page asks before it goes. File mode (`playwright.offline.config.ts`).

/** True when the page asks before it is closed or reloaded. */
const warnsBeforeUnload = (page: Page) =>
  page.evaluate(() => {
    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  });

/** Opens the rename field of a node and types, without confirming. */
async function typeIntoRename(page: Page, from: string, text: string) {
  await node(page, from).click();
  await node(page, from).press("r");
  const input = page.getByTestId("node-rename-input");
  await expect(input).toBeFocused();
  await input.fill(text);
}

test("@t1305 a reload takes over the text of an open rename field", async ({ browser }, testInfo) => {
  let run: Run | undefined;
  try {
    const started = await startRun(browser, testInfo);
    run = started.run;
    const { a } = started;
    const asked: string[] = [];
    a.page.on("dialog", (dialog) => {
      asked.push(dialog.type());
      void dialog.accept();
    });

    await typeIntoRename(a.page, "Alpha", "Alpha neu");
    await a.page.reload();
    await openDocument(a.page, run, { requireSync: false });
    await expect(node(a.page, "Alpha neu")).toBeVisible();
    await expect.poll(() => serverTitles(run!), { timeout: 45_000 }).toContain("Alpha neu");
    expect(asked, "nothing is lost, so nothing to ask").toEqual([]);
  } finally {
    await finish(run, testInfo);
  }
});

test("@t1305 a reload asks when the text of an open field cannot reach the server", async ({ browser }, testInfo) => {
  let run: Run | undefined;
  try {
    const started = await startRun(browser, testInfo);
    run = started.run;
    const { a } = started;

    await node(a.page, "Beta").click();
    await node(a.page, "Beta").press("r");
    await expect(a.page.getByTestId("node-rename-input")).toBeFocused();
    await a.blockSyncOnly();
    await a.dropConnection();
    await expect(a.page.getByTestId("sync-status")).not.toContainText("Synced");
    expect(await warnsBeforeUnload(a.page), "an untouched field holds nothing").toBe(false);

    await a.page.getByTestId("node-rename-input").fill("Beta neu");
    expect(await warnsBeforeUnload(a.page), "a reload could lose the text").toBe(true);
    await expect(node(a.page, "Beta neu"), "the text is taken over").toBeVisible();
  } finally {
    await finish(run, testInfo);
  }
});
