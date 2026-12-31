import { test, type Locator, type Page, type TestInfo } from "@playwright/test";
import { expect, finish, node, openDocument, readServerDocument, startRun, type Run } from "./offline-helpers";

// @t1462 — leaving an untouched metadata field of the node editor saves nothing, so it cannot overwrite a change
// of someone else that has not arrived yet. Changed and emptied fields are still saved. File mode
// (`playwright.offline.config.ts`).

type Stored = Record<string, string>;

const storedMetadata = async (run: Run, title: string): Promise<Stored> => {
  const nodes = Object.values((await readServerDocument(run, run.alphaFile)).nodes) as { title: string; metadata?: Stored }[];
  const stored = nodes.find((entry) => entry.title === title);
  expect(stored, "the server must still hold the edited node").toBeDefined();
  return stored!.metadata ?? {};
};

/** Opens the node editor of a node (the toolbar of the selected node may lie over its neighbour, so the click goes to the node). */
async function openEditor(page: Page, title: string) {
  await node(page, title).dispatchEvent("click");
  await expect(node(page, title)).toHaveAttribute("data-selected", "true");
  if (!(await page.getByTestId("node-editor").isVisible())) await page.getByTestId("node-action-open-editor").click();
  await expect(page.getByTestId("node-editor").locator("h2")).toHaveText(title);
}

const fields = (page: Page) => {
  const panel = page.getByTestId("node-metadata-editor");
  return { due: panel.getByTestId("node-task-due"), assignee: panel.getByTestId("node-task-assignee") };
};

const fillAndLeave = async (field: Locator, value: string) => {
  await field.fill(value);
  await field.blur();
};

/** What the server holds for "Alpha"; a missing node and a missing assignee are told apart (#1485). */
const serverAlpha = async (run: Run) => {
  const nodes = Object.values((await readServerDocument(run, run.alphaFile)).nodes) as { title: string; metadata?: Stored }[];
  const alpha = nodes.find((entry) => entry.title === "Alpha");
  return { exists: Boolean(alpha), kind: alpha?.metadata?.kind ?? null, assignee: alpha?.metadata?.assignee ?? null };
};

/** Selection, editor, nodes and kind as the page and the server have them, for the failure message (#1485). */
async function diagnosis(page: Page, run: Run) {
  const screen = await page
    .evaluate(() => {
      const text = (selector: string) => document.querySelector(selector)?.textContent?.trim() ?? null;
      const value = (testId: string) => document.querySelector<HTMLInputElement>(`[data-testid="node-editor"] [data-testid="${testId}"]`)?.value ?? null;
      return {
        editorHeading: text('[data-testid="node-editor"] h2'),
        editorKind: value("node-kind-select"),
        editorAssignee: value("node-task-assignee"),
        syncStatus: text('[data-testid="sync-status"]'),
        savedLocally: Boolean(document.querySelector('[data-testid="sync-offline-pending"]')),
        nodes: [...document.querySelectorAll<HTMLElement>('[data-testid="mindmap-node"]')].map((element) => ({
          id: element.dataset.nodeId,
          label: element.dataset.nodeLabel,
          kind: element.dataset.nodeKind,
          selected: element.dataset.selected,
        })),
      };
    })
    .catch((error: unknown) => `page not readable: ${String(error)}`);
  const server = await serverAlpha(run).catch((error: unknown) => `server not readable: ${String(error)}`);
  return JSON.stringify({ serverAlpha: server, screen }, null, 2);
}

/** Runs a step once; on failure the state at that moment goes into the message and the attachments. Nothing is retried. */
async function diagnosed(page: Page, run: Run, testInfo: TestInfo, stage: string, step: () => Promise<void>) {
  try {
    await step();
  } catch (error) {
    const report = await diagnosis(page, run);
    await testInfo.attach(`diagnosis ${stage}`, { body: report, contentType: "application/json" });
    throw new Error(`${stage}: ${error instanceof Error ? error.message : String(error)}\n--- diagnosis ---\n${report}`, { cause: error });
  }
}

/**
 * "Alpha" is a task with this assignee (`null`: none) on the server and on screen, it is the selected node
 * and the open editor is its editor. It never clicks, so a lost selection stays visible (#1485).
 */
async function expectAlpha(page: Page, run: Run, testInfo: TestInfo, stage: string, assignee: string | null) {
  await diagnosed(page, run, testInfo, stage, async () => {
    expect(await serverAlpha(run), "Alpha on the server").toEqual({ exists: true, kind: "task", assignee });
    await expect(node(page, "Alpha"), "Alpha is the selected node").toHaveAttribute("data-selected", "true");
    await expect(node(page, "Alpha"), "Alpha is a task").toHaveAttribute("data-node-kind", "task");
    await expect(page.getByTestId("node-editor").locator("h2"), "the editor is Alpha's").toHaveText("Alpha");
    await expect(page.getByTestId("node-kind-select")).toHaveValue("task");
    await expect(fields(page).assignee, "assignee of Alpha").toHaveValue(assignee ?? "");
  });
}

/** Reloads and opens the editor of "Alpha" again, with "Alpha" checked before and after. */
async function reloadAlpha(page: Page, run: Run, testInfo: TestInfo, stage: string, assignee: string | null) {
  await expectAlpha(page, run, testInfo, `${stage}, before the reload`, assignee);
  await diagnosed(page, run, testInfo, `${stage}, reload`, async () => {
    await page.reload();
    await openDocument(page, run);
    await openEditor(page, "Alpha");
  });
  await expectAlpha(page, run, testInfo, `${stage}, after the reload`, assignee);
}

/** Makes "Alpha" a task with an assignee and waits until the server has it. */
async function prepareAlpha(page: Page, run: Run, assignee: string) {
  await openEditor(page, "Alpha");
  await page.getByTestId("node-kind-select").selectOption("task");
  await fillAndLeave(fields(page).assignee, assignee);
  await expect.poll(() => storedMetadata(run, "Alpha"), { timeout: 45_000 }).toMatchObject({ kind: "task", assignee });
}

test("@t1462 leaving an untouched field saves nothing; changed and emptied fields are still saved", async ({ browser }, testInfo) => {
  let run: Run | undefined;
  try {
    const started = await startRun(browser, testInfo);
    run = started.run;
    const page = started.a.page;
    await prepareAlpha(page, run, "Ida");

    // A reload starts with an empty undo history, so a write on leaving shows up as an enabled undo button.
    await reloadAlpha(page, run, testInfo, "K1", "Ida");
    const { due, assignee } = fields(page);
    await expect(page.getByTestId("canvas-undo"), "nothing was edited since the reload").toBeDisabled();
    const before = await storedMetadata(run, "Alpha");

    // K1: a field with a value, clicked and left without input.
    await assignee.focus();
    await assignee.blur();
    await expect(assignee).toHaveValue("Ida");
    await expect(page.getByTestId("canvas-undo"), "K1: leaving did not save").toBeDisabled();

    // K3: the same for a field without a value.
    await expect(due).toHaveValue("");
    await due.focus();
    await due.blur();
    await expect(page.getByTestId("canvas-undo"), "K3: leaving the empty field did not save").toBeDisabled();
    expect(await storedMetadata(run, "Alpha")).toEqual(before);

    // K4: a changed value is saved on leaving and is there after a reload.
    await fillAndLeave(assignee, "Ole");
    await expect(page.getByTestId("canvas-undo")).toBeEnabled();
    await expect.poll(() => storedMetadata(run!, "Alpha"), { timeout: 45_000 }).toMatchObject({ assignee: "Ole" });
    // K4: the value survives the reload.
    await reloadAlpha(page, run, testInfo, "K4", "Ole");

    // K5: an emptied field is removed on leaving and stays empty after a reload.
    await fillAndLeave(fields(page).assignee, "");
    await expect.poll(async () => {
      const metadata = await storedMetadata(run!, "Alpha");
      return { kind: metadata.kind, hasAssignee: "assignee" in metadata };
    }, { timeout: 45_000 }).toEqual({ kind: "task", hasAssignee: false });
    // K5: the field stays empty after the reload, while Alpha and its kind are still there.
    await reloadAlpha(page, run, testInfo, "K5", null);
  } finally {
    await finish(run, testInfo);
  }
});

test("@t1462 a change of a second client survives leaving an untouched field", async ({ browser }, testInfo) => {
  let run: Run | undefined;
  try {
    const started = await startRun(browser, testInfo);
    run = started.run;
    const { a, b } = started;
    await prepareAlpha(a.page, run, "Ida");

    // A has the field open and untouched; B changes the same field meanwhile.
    await openEditor(b.page, "Alpha");
    await expect(fields(b.page).assignee).toHaveValue("Ida", { timeout: 30_000 });
    await reloadAlpha(a.page, run, testInfo, "K2 start", "Ida");
    const first = fields(a.page).assignee;
    await first.focus();
    await expect(first).toBeFocused();

    await fillAndLeave(fields(b.page).assignee, "Jan");
    await expect.poll(() => storedMetadata(run!, "Alpha"), { timeout: 45_000 }).toMatchObject({ assignee: "Jan" });
    // The untouched draft follows the other client even while focused (#1422).
    await expect(first, "A received B's edit before blur").toHaveValue("Jan");
    await expect(first).toBeFocused();

    // K2: A leaves the field without input; the value of B stays everywhere.
    await first.blur();
    await expect(first, "A shows the stored value").toHaveValue("Jan");
    await expect(a.page.getByTestId("canvas-undo"), "A wrote nothing").toBeDisabled();
    await expect(a.page.getByTestId("sync-offline-pending")).toHaveCount(0);
    expect(await storedMetadata(run, "Alpha")).toMatchObject({ assignee: "Jan" });
    await openEditor(b.page, "Alpha");
    await expect(fields(b.page).assignee).toHaveValue("Jan");
    await reloadAlpha(a.page, run, testInfo, "K2 end", "Jan");
  } finally {
    await finish(run, testInfo);
  }
});
