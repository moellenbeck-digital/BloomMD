/**
 * Ticket #469 (Phase 1, PR 1) — Kommentare an Knoten einer Cloud-Map: anlegen und anzeigen. Alle Fälle tragen @t469.
 * Echte Konten, echte Datenbank, kein Anmelde-Bypass (`playwright.agent-gate-t599.config.ts`, CI-Job `full-e2e`);
 * am Testsystem (Dateimodus, keine Workspace-Rollen) nicht prüfbar.
 *
 * Aus Sicht der Benutzer prüfbar:
 *  - K1  Die Owner-Person kommentiert einen Knoten; der Kommentar erscheint sofort mit Name und Uhrzeit (Europe/Berlin).
 *  - K2  Nach dem Neuladen ist der Kommentar noch da.
 *  - K3  Ein zweites Konto (viewer) sieht ihn und kommentiert selbst; beide stehen in zeitlicher Reihenfolge.
 *  - K4  Der Kommentar hängt nur an diesem Knoten; ein anderer Knoten zeigt keine Kommentare.
 *  - K5  Das Markdown der Map enthält den Kommentartext nicht.
 *  - K6  Wer nicht Mitglied ist, kann Kommentare weder lesen noch anlegen (404).
 *  - K7  Ein leerer Kommentar lässt sich nicht absenden (Knopf gesperrt, die API lehnt mit 400 ab).
 *
 * Die drei Konten bleiben bestehen: Die Datenbank dieser Config ist ein Wegwerf-Stand, und Kontolöschungen sind je Stunde begrenzt.
 */
import { expect, test, type APIRequestContext, type BrowserContext, type Page } from "@playwright/test";
import { latestLink } from "./fixtures/mail-outbox";

const PASSWORD = "Testpass12345";
const BASE_URL = process.env.PLAYWRIGHT_BASE_URL ?? `http://localhost:${process.env.PLAYWRIGHT_AGENT_GATE_PORT ?? "3599"}`;
const SAME_ORIGIN = { Origin: BASE_URL };
const run = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const FILE = `e2e-t469-${run}.md`;
const GOAL = "T469 Ziel";
const RISK = "T469 Risiko";
const GOAL_ID = "ziel0469";
const RISK_ID = "risiko469";
const OWNER_TEXT = `Owner-Kommentar ${run}`;
const VIEWER_TEXT = `Viewer-Kommentar ${run}`;
const MARKDOWN = ["# T469 Plan", "", `## ${GOAL} <!-- bloommd:id=${GOAL_ID} -->`, "", "Ein Ziel.", "", `## ${RISK} <!-- bloommd:id=${RISK_ID} -->`, "", "Ein Risiko.", ""].join("\n");

async function signUp(request: APIRequestContext, name: string, email: string) {
  const signup = await request.post("/api/auth/signup", { headers: SAME_ORIGIN, form: { name, email, password: PASSWORD, acceptTerms: "1", next: "/app", website: "", formStartedAt: String(Date.now() - 2_000) }, maxRedirects: 0 });
  expect(signup.status()).toBe(303);
  await expect.poll(() => latestLink(email, "/api/auth/verify-email"), { message: `Bestätigungsmail an ${email}`, timeout: 15_000 }).not.toBeNull();
  expect((await request.get((await latestLink(email, "/api/auth/verify-email"))!)).ok()).toBe(true);
  const loggedIn = await request.post("/api/auth/login", { headers: SAME_ORIGIN, form: { email, password: PASSWORD, next: "/app" }, maxRedirects: 0 });
  expect(loggedIn.status()).toBe(303);
}

async function openAppAs(context: BrowserContext, workspaceId: string): Promise<Page> {
  await context.addCookies([{ name: "bloommd_workspace", value: workspaceId, url: BASE_URL }]);
  const page = await context.newPage();
  await page.addInitScript(() => window.localStorage.setItem("bloommd_onboarding_seen", "1"));
  await page.goto("/app", { waitUntil: "domcontentloaded" });
  await expect(page.locator("#mindmap-canvas")).toBeVisible();
  return page;
}

async function openNodeEditor(page: Page, title: string) {
  if ((await page.locator(`[data-testid="mindmap-tab"][data-filename="${FILE}"]`).count()) === 0) {
    await page.getByTitle(/Open file browser|Datei-Browser/).click();
    await page.locator(`[data-testid="file-drawer-open-file"][data-filename="${FILE}"]`).press("Enter");
    await expect(page.locator(`[data-testid="mindmap-tab"][data-filename="${FILE}"]`)).toBeVisible();
  }
  await page.locator(`[data-node-label="${title}"]`).first().click();
  await page.getByTestId("node-action-open-editor").click();
  await expect(page.getByTestId("node-editor")).toBeVisible();
  await expect(page.getByTestId("node-comments")).toBeVisible();
}

const berlinTime = (date: Date) =>
  new Intl.DateTimeFormat("de-DE", { timeZone: "Europe/Berlin", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" }).format(date);

async function comment(page: Page, text: string) {
  const input = page.getByTestId("node-comment-input");
  const submit = page.getByTestId("node-comment-submit");
  await expect(submit, "leer: gesperrt").toBeDisabled();
  await input.fill("   ");
  await expect(submit, "nur Leerzeichen: gesperrt").toBeDisabled();
  await input.fill(text);
  await expect(submit).toBeEnabled();
  await expect(submit).toHaveText("Kommentieren");
  await submit.click();
  await expect(input).toHaveValue("");
}

test("@t469 K1–K7: Kommentare an einem Knoten anlegen und anzeigen, mit Owner, Viewer und Fremdem", async ({ page, browser }) => {
  test.setTimeout(480_000);
  const ownerEmail = `e2e-t469-owner-${run}@bloommd.local`;
  const viewerEmail = `e2e-t469-viewer-${run}@bloommd.local`;
  const strangerEmail = `e2e-t469-fremd-${run}@bloommd.local`;
  const viewerContext = await browser.newContext();
  const strangerContext = await browser.newContext();
  try {
    // Konten und Workspace: Owner legt einen Team-Workspace mit einer Map an und lädt das Viewer-Konto als viewer ein.
    await signUp(page.request, "T469 Owner", ownerEmail);
    await signUp(viewerContext.request, "T469 Viewer", viewerEmail);
    await signUp(strangerContext.request, "T469 Fremd", strangerEmail);

    const created = await page.request.post("/api/workspaces", { headers: SAME_ORIGIN, data: { name: `T469 ${run}` } });
    expect(created.status(), await created.text()).toBe(201);
    const workspaceId = ((await created.json()) as { workspace: { id: string } }).workspace.id;
    const map = await page.request.post(`/api/mindmaps?workspace=${workspaceId}`, { headers: SAME_ORIGIN, data: { filename: FILE, markdown: MARKDOWN } });
    expect(map.status(), await map.text()).toBe(201);

    const invited = await page.request.post(`/api/workspaces/${workspaceId}/invitations`, { headers: SAME_ORIGIN, data: { email: viewerEmail, role: "viewer" } });
    expect(invited.status(), await invited.text()).toBe(201);
    await expect.poll(() => latestLink(viewerEmail, "/invite/"), { message: `Einladungsmail an ${viewerEmail}`, timeout: 15_000 }).not.toBeNull();
    const inviteToken = (await latestLink(viewerEmail, "/invite/"))!.split("?")[0]!.split("/invite/")[1]!;
    const accepted = await viewerContext.request.post(`/api/workspace-invitations/${inviteToken}/accept`, { headers: SAME_ORIGIN });
    expect(accepted.status(), await accepted.text()).toBe(200);

    const commentsApi = `/api/workspaces/${workspaceId}/node-comments`;
    const query = `?file=${encodeURIComponent(FILE)}&node=${GOAL_ID}`;

    // K1 + K2: der Owner kommentiert; der Kommentar steht sofort da und nach dem Neuladen noch.
    const ownerPage = await openAppAs(page.context(), workspaceId);
    await openNodeEditor(ownerPage, GOAL);
    await expect(ownerPage.getByTestId("node-comment-empty")).toBeVisible();
    const before = new Date();
    await comment(ownerPage, OWNER_TEXT);
    const items = ownerPage.getByTestId("node-comment-item");
    await expect(items).toHaveCount(1);
    await expect(items.first().getByTestId("node-comment-body")).toHaveText(OWNER_TEXT);
    await expect(items.first().getByTestId("node-comment-author")).toHaveText("T469 Owner");
    const shownTime = (await items.first().getByTestId("node-comment-time").textContent())!.trim();
    expect([berlinTime(before), berlinTime(new Date())], "Uhrzeit in Europe/Berlin").toContain(shownTime);

    await ownerPage.reload({ waitUntil: "domcontentloaded" });
    await expect(ownerPage.locator("#mindmap-canvas")).toBeVisible();
    await openNodeEditor(ownerPage, GOAL);
    await expect(ownerPage.getByTestId("node-comment-item")).toHaveCount(1);
    await expect(ownerPage.getByTestId("node-comment-body")).toHaveText(OWNER_TEXT);

    // K3: das viewer-Konto sieht den Kommentar und kommentiert selbst; beide in zeitlicher Reihenfolge.
    const viewerPage = await openAppAs(viewerContext, workspaceId);
    await openNodeEditor(viewerPage, GOAL);
    await expect(viewerPage.getByTestId("node-comment-item")).toHaveCount(1);
    await expect(viewerPage.getByTestId("node-comment-body").first()).toHaveText(OWNER_TEXT);
    await comment(viewerPage, VIEWER_TEXT);
    await expect(viewerPage.getByTestId("node-comment-item")).toHaveCount(2);
    await expect(viewerPage.getByTestId("node-comment-body")).toHaveText([OWNER_TEXT, VIEWER_TEXT]);
    await expect(viewerPage.getByTestId("node-comment-author")).toHaveText(["T469 Owner", "T469 Viewer"]);

    const listedByOwner = (await (await page.request.get(`${commentsApi}${query}`)).json()) as { comments: Array<{ body: string; createdAt: string }> };
    expect(listedByOwner.comments.map((item) => item.body)).toEqual([OWNER_TEXT, VIEWER_TEXT]);
    expect(Date.parse(listedByOwner.comments[0]!.createdAt)).toBeLessThanOrEqual(Date.parse(listedByOwner.comments[1]!.createdAt));

    // K4: der andere Knoten zeigt nichts davon.
    await openNodeEditor(viewerPage, RISK);
    await expect(viewerPage.getByTestId("node-comment-item")).toHaveCount(0);
    await expect(viewerPage.getByTestId("node-comment-empty")).toBeVisible();
    const otherNode = (await (await page.request.get(`${commentsApi}?file=${encodeURIComponent(FILE)}&node=${RISK_ID}`)).json()) as { comments: unknown[] };
    expect(otherNode.comments).toEqual([]);

    // K5: im Markdown der Map steht kein Kommentartext.
    const read = await page.request.get(`/api/mindmaps/${encodeURIComponent(FILE)}?workspace=${workspaceId}`);
    expect(read.ok(), await read.text()).toBe(true);
    const stored = await read.text();
    expect(stored).toContain(GOAL_ID);
    expect(stored).not.toContain(OWNER_TEXT);
    expect(stored).not.toContain(VIEWER_TEXT);

    // K6: wer nicht Mitglied ist, liest und schreibt nichts.
    const strangerRead = await strangerContext.request.get(`${commentsApi}${query}`);
    expect(strangerRead.status()).toBe(404);
    expect(await strangerRead.text()).not.toContain(OWNER_TEXT);
    const strangerWrite = await strangerContext.request.post(commentsApi, { headers: SAME_ORIGIN, data: { file: FILE, node: GOAL_ID, body: "Ich gehöre nicht dazu." } });
    expect(strangerWrite.status()).toBe(404);
    const afterStranger = (await (await page.request.get(`${commentsApi}${query}`)).json()) as { comments: unknown[] };
    expect(afterStranger.comments).toHaveLength(2);

    // K7: ein leerer Kommentar wird von der API abgelehnt (die Oberfläche sperrt den Knopf, siehe `comment`).
    const empty = await page.request.post(commentsApi, { headers: SAME_ORIGIN, data: { file: FILE, node: GOAL_ID, body: "   " } });
    expect(empty.status()).toBe(400);
    const stillTwo = (await (await page.request.get(`${commentsApi}${query}`)).json()) as { comments: unknown[] };
    expect(stillTwo.comments).toHaveLength(2);

    await page.request.delete(`/api/mindmaps/${encodeURIComponent(FILE)}?workspace=${workspaceId}`, { headers: SAME_ORIGIN, data: {} }).catch(() => undefined);
  } finally {
    await viewerContext.close();
    await strangerContext.close();
  }
});
