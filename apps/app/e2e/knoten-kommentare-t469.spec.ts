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
 * PR 2 — auf einen Kommentar antworten (zweiter Test in dieser Datei):
 *  - R1  Konto A kommentiert, Konto B (zweites Konto im selben Workspace) antwortet; die Antwort steht sofort eingerückt unter dem Kommentar, mit Verfasser und Zeit.
 *  - R2  Nach dem Neuladen ist die Antwort noch da, bei B und bei A; beide sehen den Verlauf.
 *  - R3  Eine leere Antwort lässt sich nicht absenden (Knopf gesperrt, die API lehnt mit 400 ab).
 *  - R4  Das Markdown der Map enthält weder Kommentar noch Antwort.
 *  - R5  Eine Antwort auf eine Antwort oder auf einen fremden Kommentar lehnt die API ab (404).
 *  - R6  (im ersten Test, K8) Ein viewer antwortet auf einen Kommentar, ändert den Knoten aber nicht (PUT 403, Markdown unverändert).
 *
 * Die Konten bleiben bestehen: Die Datenbank dieser Config ist ein Wegwerf-Stand, und Kontolöschungen sind je Stunde begrenzt.
 */
import { expect, test, type APIRequestContext, type BrowserContext, type Page } from "@playwright/test";
import { latestLink } from "./fixtures/mail-outbox";
import { clientAddressHeaders } from "./fixtures/client-address";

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
  const headers = { ...SAME_ORIGIN, ...clientAddressHeaders() };
  const signup = await request.post("/api/auth/signup", { headers, form: { name, email, password: PASSWORD, acceptTerms: "1", next: "/app", website: "", formStartedAt: String(Date.now() - 2_000) }, maxRedirects: 0 });
  expect(signup.status()).toBe(303);
  await expect.poll(() => latestLink(email, "/api/auth/verify-email"), { message: `Bestätigungsmail an ${email}`, timeout: 15_000 }).not.toBeNull();
  expect((await request.get((await latestLink(email, "/api/auth/verify-email"))!, { headers })).ok()).toBe(true);
  const loggedIn = await request.post("/api/auth/login", { headers, form: { email, password: PASSWORD, next: "/app" }, maxRedirects: 0 });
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

    // K8 (PR 2): das viewer-Konto antwortet auf den Kommentar des Owners, ändert den Knoten aber weiterhin nicht.
    const VIEWER_REPLY = `Viewer-Antwort ${run}`;
    await openNodeEditor(viewerPage, GOAL);
    const ownerItem = viewerPage.getByTestId("node-comment-item").filter({ hasText: OWNER_TEXT });
    await ownerItem.getByTestId("node-comment-reply-open").click();
    await ownerItem.getByTestId("node-comment-reply-input").fill(VIEWER_REPLY);
    await ownerItem.getByTestId("node-comment-reply-submit").click();
    await expect(ownerItem.getByTestId("node-comment-reply-body")).toHaveText(VIEWER_REPLY);
    await expect(ownerItem.getByTestId("node-comment-reply-author")).toHaveText("T469 Viewer");
    await expect(viewerPage.getByTestId("node-comment-item"), "die Antwort ist kein weiterer Kommentar auf oberster Ebene").toHaveCount(2);
    const changed = await viewerContext.request.put(`/api/mindmaps/${encodeURIComponent(FILE)}?workspace=${workspaceId}`, {
      headers: SAME_ORIGIN,
      data: { markdown: `${MARKDOWN}\nVom Viewer geändert.\n` },
    });
    expect(changed.status(), "ein viewer ändert den Knoten nicht").toBe(403);
    const afterViewer = await (await page.request.get(`/api/mindmaps/${encodeURIComponent(FILE)}?workspace=${workspaceId}`)).text();
    expect(afterViewer).not.toContain("Vom Viewer geändert.");
    expect(afterViewer).not.toContain(VIEWER_REPLY);

    await page.request.delete(`/api/mindmaps/${encodeURIComponent(FILE)}?workspace=${workspaceId}`, { headers: SAME_ORIGIN, data: {} }).catch(() => undefined);
  } finally {
    await viewerContext.close();
    await strangerContext.close();
  }
});

test("@t469 R1–R5: Konto A kommentiert, Konto B antwortet, beide sehen den Verlauf", async ({ page, browser }) => {
  test.setTimeout(480_000);
  const ownerEmail = `e2e-t469-a-${run}@bloommd.local`;
  const replierEmail = `e2e-t469-b-${run}@bloommd.local`;
  const COMMENT_TEXT = `Frage von A ${run}`;
  const REPLY_TEXT = `Antwort von B ${run}`;
  const replierContext = await browser.newContext();
  try {
    await signUp(page.request, "T469 Anna", ownerEmail);
    await signUp(replierContext.request, "T469 Ben", replierEmail);
    const created = await page.request.post("/api/workspaces", { headers: SAME_ORIGIN, data: { name: `T469 Antworten ${run}` } });
    expect(created.status(), await created.text()).toBe(201);
    const workspaceId = ((await created.json()) as { workspace: { id: string } }).workspace.id;
    const map = await page.request.post(`/api/mindmaps?workspace=${workspaceId}`, { headers: SAME_ORIGIN, data: { filename: FILE, markdown: MARKDOWN } });
    expect(map.status(), await map.text()).toBe(201);
    const invited = await page.request.post(`/api/workspaces/${workspaceId}/invitations`, { headers: SAME_ORIGIN, data: { email: replierEmail, role: "editor" } });
    expect(invited.status(), await invited.text()).toBe(201);
    await expect.poll(() => latestLink(replierEmail, "/invite/"), { message: `Einladungsmail an ${replierEmail}`, timeout: 15_000 }).not.toBeNull();
    const inviteToken = (await latestLink(replierEmail, "/invite/"))!.split("?")[0]!.split("/invite/")[1]!;
    const accepted = await replierContext.request.post(`/api/workspace-invitations/${inviteToken}/accept`, { headers: SAME_ORIGIN });
    expect(accepted.status(), await accepted.text()).toBe(200);

    const commentsApi = `/api/workspaces/${workspaceId}/node-comments`;
    const query = `?file=${encodeURIComponent(FILE)}&node=${GOAL_ID}`;

    // A kommentiert.
    const ownerPage = await openAppAs(page.context(), workspaceId);
    await openNodeEditor(ownerPage, GOAL);
    await comment(ownerPage, COMMENT_TEXT);
    await expect(ownerPage.getByTestId("node-comment-item")).toHaveCount(1);
    await expect(ownerPage.getByTestId("node-comment-reply")).toHaveCount(0);

    // R1: B sieht den Kommentar, antwortet; die Antwort steht eingerückt darunter, mit Verfasser und Zeit.
    const replierPage = await openAppAs(replierContext, workspaceId);
    await openNodeEditor(replierPage, GOAL);
    const item = replierPage.getByTestId("node-comment-item");
    await expect(item).toHaveCount(1);
    await expect(item.getByTestId("node-comment-body").first()).toHaveText(COMMENT_TEXT);
    await expect(item.getByTestId("node-comment-reply-open")).toHaveText("Antworten");
    await item.getByTestId("node-comment-reply-open").click();
    const replyInput = item.getByTestId("node-comment-reply-input");
    const replySubmit = item.getByTestId("node-comment-reply-submit");
    // R3 (Oberfläche): leer und nur Leerzeichen sind gesperrt.
    await expect(replySubmit, "leer: gesperrt").toBeDisabled();
    await replyInput.fill("   ");
    await expect(replySubmit, "nur Leerzeichen: gesperrt").toBeDisabled();
    await replyInput.fill(REPLY_TEXT);
    await expect(replySubmit).toBeEnabled();
    const before = new Date();
    await replySubmit.click();
    await expect(item, "Antwort ist kein weiterer Kommentar auf oberster Ebene").toHaveCount(1);
    const reply = item.getByTestId("node-comment-replies").getByTestId("node-comment-reply");
    await expect(reply).toHaveCount(1);
    await expect(reply.getByTestId("node-comment-reply-body")).toHaveText(REPLY_TEXT);
    await expect(reply.getByTestId("node-comment-reply-author")).toHaveText("T469 Ben");
    const shownTime = (await reply.getByTestId("node-comment-reply-time").textContent())!.trim();
    expect([berlinTime(before), berlinTime(new Date())], "Uhrzeit in Europe/Berlin").toContain(shownTime);
    await expect(replyInput, "das Antwortfeld schließt nach dem Senden").toHaveCount(0);

    // R2: nach dem Neuladen noch da, bei B und bei A.
    await replierPage.reload({ waitUntil: "domcontentloaded" });
    await expect(replierPage.locator("#mindmap-canvas")).toBeVisible();
    await openNodeEditor(replierPage, GOAL);
    await expect(replierPage.getByTestId("node-comment-item")).toHaveCount(1);
    await expect(replierPage.getByTestId("node-comment-reply-body")).toHaveText(REPLY_TEXT);

    await ownerPage.reload({ waitUntil: "domcontentloaded" });
    await expect(ownerPage.locator("#mindmap-canvas")).toBeVisible();
    await openNodeEditor(ownerPage, GOAL);
    await expect(ownerPage.getByTestId("node-comment-item")).toHaveCount(1);
    await expect(ownerPage.getByTestId("node-comment-body").first()).toHaveText(COMMENT_TEXT);
    await expect(ownerPage.getByTestId("node-comment-reply-body")).toHaveText(REPLY_TEXT);
    await expect(ownerPage.getByTestId("node-comment-reply-author")).toHaveText("T469 Ben");

    // R3 (API) und R5: leere Antwort 400; Antwort auf eine Antwort und auf einen Kommentar eines anderen Knotens 404; nichts wird gespeichert.
    const listed = (await (await page.request.get(`${commentsApi}${query}`)).json()) as { comments: Array<{ id: string; body: string; parentId: string | null }> };
    expect(listed.comments.map((c) => [c.body, c.parentId === null])).toEqual([[COMMENT_TEXT, true], [REPLY_TEXT, false]]);
    const parent = listed.comments[0]!;
    const replyRecord = listed.comments[1]!;
    expect(replyRecord.parentId).toBe(parent.id);
    const emptyReply = await page.request.post(commentsApi, { headers: SAME_ORIGIN, data: { file: FILE, node: GOAL_ID, body: "   ", parent: parent.id } });
    expect(emptyReply.status()).toBe(400);
    const replyToReply = await page.request.post(commentsApi, { headers: SAME_ORIGIN, data: { file: FILE, node: GOAL_ID, body: "Antwort auf Antwort", parent: replyRecord.id } });
    expect(replyToReply.status()).toBe(404);
    const wrongNode = await page.request.post(commentsApi, { headers: SAME_ORIGIN, data: { file: FILE, node: RISK_ID, body: "Falscher Knoten", parent: parent.id } });
    expect(wrongNode.status()).toBe(404);
    const stillTwo = (await (await page.request.get(`${commentsApi}${query}`)).json()) as { comments: unknown[] };
    expect(stillTwo.comments).toHaveLength(2);

    // R4: im Markdown steht weder Kommentar noch Antwort.
    const read = await page.request.get(`/api/mindmaps/${encodeURIComponent(FILE)}?workspace=${workspaceId}`);
    expect(read.ok(), await read.text()).toBe(true);
    const stored = await read.text();
    expect(stored).toContain(GOAL_ID);
    expect(stored).not.toContain(COMMENT_TEXT);
    expect(stored).not.toContain(REPLY_TEXT);

    await page.request.delete(`/api/mindmaps/${encodeURIComponent(FILE)}?workspace=${workspaceId}`, { headers: SAME_ORIGIN, data: {} }).catch(() => undefined);
  } finally {
    await replierContext.close();
  }
});
