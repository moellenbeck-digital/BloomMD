import { test, type Page } from "@playwright/test";
import { expect, expectQueued, finish, node, rename, serverTitles, startRun, type Run } from "./offline-helpers";

// @t1307 — changes of another note that never reached the server are named without opening that note.
// Run: `bun run --cwd apps/app test:e2e:offline-cloud --grep @t1307` (`playwright.offline-cloud.config.ts`).

/** Pictures for a review; only with `T1307_SHOTS` set. */
async function shot(page: Page, name: string) {
  if (process.env.T1307_SHOTS) await page.screenshot({ path: `${process.env.T1307_SHOTS}/t1307-${name}.png` });
}

async function openFile(page: Page, filename: string, rootTitle: string) {
  await page.getByTitle(/Open file browser|Datei-Browser/).click();
  await page.locator(`[data-testid="file-drawer-open-file"][data-filename="${filename}"]`).click();
  await expect(node(page, rootTitle)).toBeVisible();
}

test("@t1307 another note names the note with unsent changes", async ({ browser }, testInfo) => {
  let run: Run | undefined;
  try {
    const started = await startRun(browser, testInfo);
    run = started.run;
    const { a } = started;
    const compareTitle = `Offline Vergleich ${run.tag}`;
    const notice = a.page.getByTestId("unsent-notes-banner");

    // A delivered change raises no notice after leaving its note.
    await rename(a.page, "Alpha", "Alpha gesendet");
    await expect.poll(() => serverTitles(run!)).toContain("Alpha gesendet");
    await openFile(a.page, run.compareFile, compareTitle);
    await a.page.waitForTimeout(2_000);
    await expect(notice).toHaveCount(0);

    await openFile(a.page, run.alphaFile, run.rootTitle);
    await expect(a.page.getByTestId("sync-status")).toContainText("Synced");
    await a.blockSyncOnly();
    await a.dropConnection();
    await rename(a.page, "Beta", "Beta lokal");
    await expectQueued(a.page);
    await a.page.reload();
    await openFile(a.page, run.compareFile, compareTitle);
    await a.page.waitForTimeout(2_000);
    await shot(a.page, "hinweis-en");

    await expect(notice).toContainText("Unsent changes in other notes");
    await expect(notice.getByRole("button")).toHaveText([run.rootTitle]);

    await a.page.setViewportSize({ width: 390, height: 844 });
    await shot(a.page, "hinweis-mobil-en");
    await a.page.setViewportSize({ width: 1600, height: 900 });
    await a.page.goto("/app?lang=de");
    await openFile(a.page, run.compareFile, compareTitle);
    await expect(notice).toContainText("Ungesendete Änderungen in anderen Notizen");
    await shot(a.page, "hinweis-de");

    await notice.getByRole("button", { name: run.rootTitle }).click();
    await expect(node(a.page, "Beta lokal")).toBeVisible();
    await expect(notice).toHaveCount(0);
    // The helpers read the English status: back to English and into the note before reconnecting.
    await a.page.goto("/app?lang=en");
    await openFile(a.page, run.alphaFile, run.rootTitle);
    await a.goOnline();
    await expect.poll(() => serverTitles(run!), { timeout: 45_000 }).toContain("Beta lokal");
  } finally {
    await finish(run, testInfo);
  }
});
