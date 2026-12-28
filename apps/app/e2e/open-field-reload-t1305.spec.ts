import { test, type Locator, type Page } from "@playwright/test";
import { expect, finish, node, openDocument, readServerDocument, serverTitles, startRun, type Run } from "./offline-helpers";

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

test("@t1305 a reload with an emptied or half edited metadata field keeps the stored value and asks", async ({ browser }, testInfo) => {
  let run: Run | undefined;
  try {
    const started = await startRun(browser, testInfo);
    run = started.run;
    const { a } = started;
    const page = a.page;
    const asked: string[] = [];
    page.on("dialog", (dialog) => {
      asked.push(dialog.type());
      void dialog.accept();
    });
    const stored = async (title: string) => {
      const nodes = Object.values((await readServerDocument(run!, run!.alphaFile)).nodes) as { title: string; metadata?: Record<string, string> }[];
      return nodes.find((entry) => entry.title === title)?.metadata ?? {};
    };
    const openEditor = async (title: string) => {
      // The toolbar of the selected node may lie over its neighbour, so the click is sent to the node itself.
      await node(page, title).dispatchEvent("click");
      if (!(await page.getByTestId("node-editor").isVisible())) await page.getByTestId("node-action-open-editor").click();
      await expect(page.getByTestId("node-editor")).toBeVisible();
    };
    const fill = async (field: Locator, value: string) => {
      await field.fill(value);
      await field.blur();
    };
    const panel = page.getByTestId("node-metadata-editor");
    const due = panel.getByTestId("node-task-due");
    const assignee = panel.getByTestId("node-task-assignee");
    const blockedBy = panel.getByTestId("node-task-blocked-by");
    const url = panel.getByTestId("node-url-input");
    const citation = panel.locator('input[data-commit-on-leave]:not([type="url"])');

    await openEditor("Alpha");
    await page.getByTestId("node-kind-select").selectOption("task");
    await page.getByTestId("node-task-status").selectOption("blocked");
    await fill(blockedBy, "Unterschrift");
    await fill(due, "2026-10-03");
    await fill(assignee, "Ida");
    await openEditor("Beta");
    await page.getByTestId("node-kind-select").selectOption("source");
    await fill(url, "https://example.com/a");
    await fill(citation, "Seite 4");
    const alpha = { kind: "task", status: "blocked", blockedBy: "Unterschrift", due: "2026-10-03", assignee: "Ida" };
    const beta = { kind: "source", url: "https://example.com/a", citation: "Seite 4" };
    await expect.poll(() => stored("Alpha"), { timeout: 45_000 }).toMatchObject(alpha);
    await expect.poll(() => stored("Beta"), { timeout: 45_000 }).toMatchObject(beta);

    const cases = [
      // One segment of the date cleared, as with the keyboard.
      { title: "Alpha", field: due, edit: () => due.press("Backspace"), value: "2026-10-03" },
      { title: "Alpha", field: assignee, edit: () => assignee.fill(""), value: "Ida" },
      { title: "Alpha", field: blockedBy, edit: () => blockedBy.fill(""), value: "Unterschrift" },
      { title: "Beta", field: url, edit: () => url.fill(""), value: "https://example.com/a" },
      { title: "Beta", field: url, edit: () => url.fill("htt"), value: "https://example.com/a" },
      { title: "Beta", field: citation, edit: () => citation.fill(""), value: "Seite 4" },
    ];
    for (const [index, entry] of cases.entries()) {
      await openEditor(entry.title);
      await entry.field.focus();
      await entry.edit();
      await page.reload();
      await openDocument(page, run);
      expect(asked, `case ${index}: the page asks`).toHaveLength(index + 1);
      await openEditor(entry.title);
      await expect(entry.field, `case ${index}: the stored value is still there`).toHaveValue(entry.value);
    }
    expect(await stored("Alpha")).toMatchObject(alpha);
    expect(await stored("Beta")).toMatchObject(beta);
  } finally {
    await finish(run, testInfo);
  }
});
