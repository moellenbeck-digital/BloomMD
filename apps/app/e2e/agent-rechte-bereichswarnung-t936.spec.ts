/**
 * Ticket #936 — Rechteprüfung für Agent-Zugänge vereinheitlichen (PR #933): Warnungen und Speicherfehler bei den Bereichsrechten
 * unter „Agenten verwalten“. Alle Fälle tragen @t936.
 *
 * Kriterien des Tickets und wie sie hier belegt sind:
 *  K1 Bereich `Learnings ›` mit „Vorschlagen“: `agent-area-warning` zeigt „Der Bereichsname ist unvollständig …“. → Fall K1.
 *  K2 Speichern mit diesem Eintrag zeigt „Unvollständiger Bereichsname, nichts gespeichert: Learnings ›“; es geht kein PUT an
 *     `agent-rights` hinaus. → Fall K1 (gleicher Ablauf: erst Warnung, dann Speichern).
 *  K3 Bereich `Gibtsnicht` zeigt „Diese Regel trifft derzeit keine Karte …“. → Fall K3.
 *  K4 Bereich `Learnings › dev-team` zeigt keine Warnung und geht beim Speichern als `Learnings/dev-team` im PUT hinaus. → Fall K4.
 *  K5 Ein leerer Bereich zeigt keine Warnung. → Fall K5.
 *
 * Wie die Fälle laufen: Der Owner-Workspace, die Karten, die Mitglieder und die Agent-Rechte-API sind im Browser gemockt
 * (`page.route`), der Zustand der Rechte liegt im Test (wie bei `agent-rechte-ohne-eintrag-kein-t705.spec.ts`). Das GET liefert
 * `areas: ["Learnings/dev-team"]` (die bekannten Bereiche mit Karten); die Warnung „trifft keine Karte“ hängt daran. Nur Registrierung
 * und Anmeldung gehen gegen den echten Server; deshalb läuft die Spec auch gegen das Testsystem (Dateimodus,
 * `PLAYWRIGHT_BASE_URL`): Workspace, Datenbankmodus und Agent-Token liefert der Mock, nicht das System.
 *
 * Nicht Teil dieser Spec: Die Server- und Sync-Logik aus PR #933 (PUT lehnt unvollständige Bereichsnamen mit `INVALID_RIGHTS` ab,
 * GET liefert `areas` aus den Cloud-Karten). Sie ist durch Unit- und Integrationstests abgedeckt; ein Dateimodus-System kann sie
 * nicht prüfen, weil es dort keinen Workspace mit Agent-Token gibt. Der Server wird hier nicht getestet, nur die Oberfläche.
 */
import { expect, test, type APIRequestContext, type Locator, type Page } from "@playwright/test";

const PASSWORD = "Testpass12345";
const API_ORIGIN = process.env.PLAYWRIGHT_BASE_URL ?? `http://localhost:${process.env.PLAYWRIGHT_PORT ?? "3211"}`;

const workspace = {
  id: "11111111-1111-4111-8111-111111111111",
  name: "Research Team",
  slug: "team-research",
  kind: "team" as const,
  role: "owner" as const,
};
const agentId = "33333333-3333-4333-8333-333333333333";
const tokenId = "66666666-6666-4666-8666-666666666666";
const KNOWN_AREAS = ["Learnings/dev-team"];

type Access = "kein" | "read" | "propose" | "write";

function uniqueEmail() {
  return `e2e-t936-${Date.now()}-${Math.random().toString(36).slice(2)}@bloommd.local`;
}

async function createAccount(request: APIRequestContext, email: string) {
  const response = await request.post("/api/auth/signup", {
    headers: { Origin: API_ORIGIN },
    form: { name: "T936 Owner", email, password: PASSWORD, acceptTerms: "1", next: "/app" },
    maxRedirects: 0,
  });
  expect(response.status()).toBe(303);
}

async function login(page: Page, email: string) {
  await page.goto("/login?next=/app");
  await page.getByLabel("E-Mail", { exact: true }).fill(email);
  await page.getByLabel("Passwort").fill(PASSWORD);
  await page.locator('form[action="/api/auth/login"]').evaluate((form) => (form as HTMLFormElement).requestSubmit());
  await expect(page).toHaveURL((url) => url.pathname === "/app");
  await expect(page.locator("#mindmap-canvas")).toBeVisible();
}

/** Registriert einen Owner, mockt Workspace und Agent-Rechte-API (Zustand im Test) und öffnet „Agenten verwalten“. */
async function openAgentRights(page: Page, request: APIRequestContext) {
  const email = uniqueEmail();
  await createAccount(request, email);
  await page.addInitScript(() => window.localStorage.setItem("bloommd_onboarding_seen", "1"));

  // Zustand des (gemockten) Servers: ein eingerichtetes Token, das überall „Nur lesen“ darf; noch keine Bereichsregel.
  let rights: { access: Access; areas: Record<string, Access> } = { access: "read", areas: {} };
  const puts: Array<{ tokenId: string; access: Access; areas: Record<string, Access> }> = [];
  const json = (body: unknown, status = 200) => ({ status, contentType: "application/json", body: JSON.stringify(body) });

  await page.route("**/api/mindmaps**", async (route) => {
    if (route.request().method() === "GET" && route.request().url().endsWith("/api/mindmaps")) {
      await route.fulfill(json({ files: [{ filename: "welcome.md", frontmatter: { title: "Welcome", id: "welcome" } }], storageMode: "database", workspace }));
      return;
    }
    if (route.request().method() === "GET") {
      await route.fulfill(json({ filePath: "welcome.md", frontmatter: { title: "Welcome", id: "welcome" }, nodes: { root: { id: "root", title: "Welcome", level: 1, parentId: null, children: [], content: "" } }, rootId: "root", storage: { mode: "database", documentId: "44444444-4444-4444-8444-444444444444", workspaceId: workspace.id, version: 1, permission: "write" } }));
      return;
    }
    await route.fallback();
  });
  await page.route("**/api/workspaces", async (route) => {
    if (route.request().method() === "GET") {
      await route.fulfill(json({ workspace, workspaces: [workspace] }));
      return;
    }
    await route.fallback();
  });
  await page.route(`**/api/workspaces/${workspace.id}/members`, (route) => route.fulfill(json({ members: [{ userId: "22222222-2222-4222-8222-222222222222", email, name: "T936 Owner", role: "owner", createdAt: "2026-08-20T10:00:00.000Z" }] })));
  await page.route(`**/api/workspaces/${workspace.id}/invitations`, (route) => route.fulfill(json({ invitations: [] })));
  await page.route(`**/api/workspaces/${workspace.id}/agents`, (route) => route.fulfill(json({ agents: [{ id: agentId, provider: "openclaw", displayName: "OpenClaw", status: "active", pairedAt: "2026-09-09T20:00:00.000Z" }] })));
  await page.route(`**/api/workspaces/${workspace.id}/agent-tasks`, (route) => route.fulfill(json({ tasks: [] })));
  await page.route(`**/api/workspaces/${workspace.id}/agent-token-proposals**`, (route) => route.fulfill(json({ proposals: [] })));
  await page.route(`**/api/workspaces/${workspace.id}/agent-log**`, (route) => route.fulfill(json({ changes: [] })));
  await page.route(`**/api/workspaces/${workspace.id}/agent-rights`, async (route) => {
    if (route.request().method() === "PUT") {
      const body = route.request().postDataJSON() as { tokenId: string; access: Access; areas: Record<string, Access> };
      puts.push(body);
      rights = { access: body.access, areas: body.areas };
      await route.fulfill(json({ rights }));
      return;
    }
    await route.fulfill(json({ workspaceId: workspace.id, areas: KNOWN_AREAS, tokens: [{ tokenId, tokenName: "t936 Token", agentName: "Agent T936", userEmail: email, scope: "write", rights, configured: true }] }));
  });

  await login(page, email);
  await page.getByTestId("workspace-manager-toggle").click();
  await page.getByRole("button", { name: "Agenten verwalten" }).click();
  const dialog = page.getByRole("dialog", { name: "Agenten verwalten" });
  await expect(dialog).toBeVisible();
  const section = dialog.getByTestId("agent-token-rights");
  await expect(section).toContainText("Agent T936");
  return { section, puts };
}

/** Fügt eine Bereichsregel mit „Vorschlagen“ (Vorgabe der Zeile) hinzu und trägt den Namen ein. */
async function addArea(section: Locator, name: string) {
  await section.getByRole("button", { name: "Bereich hinzufügen" }).click();
  const input = section.getByPlaceholder("Bereich, z. B. Learnings/dev-team").last();
  await input.fill(name);
  return input;
}

test.describe("Bereichsrechte: Warnungen und Speicherfehler (#936)", () => {
  test("@t936 K1 `Learnings ›` ist unvollständig: Warnung am Eintrag, Speichern meldet den Fehler und sendet kein PUT", async ({ page, request }) => {
    const { section, puts } = await openAgentRights(page, request);
    await addArea(section, "Learnings ›");

    // Die Zeile steht auf „Vorschlagen“ (Vorgabe) und zeigt die Warnung zum unvollständigen Namen.
    await expect(section.getByRole("combobox", { name: "Bereich Learnings ›" })).toHaveValue("propose");
    const warning = section.getByTestId("agent-area-warning");
    await expect(warning).toHaveCount(1);
    await expect(warning).toContainText("Der Bereichsname ist unvollständig");

    // Speichern wird abgelehnt: Fehlermeldung mit dem Eintrag, nichts geht an den Server.
    await section.getByRole("button", { name: "Rechte speichern" }).click();
    await expect(page.getByRole("alert").filter({ hasText: "Unvollständiger Bereichsname, nichts gespeichert" })).toContainText("Unvollständiger Bereichsname, nichts gespeichert: Learnings ›");
    expect(puts).toHaveLength(0);
  });

  test("@t936 K3 `Gibtsnicht` trifft keine Karte: Warnung „Diese Regel trifft derzeit keine Karte“", async ({ page, request }) => {
    const { section, puts } = await openAgentRights(page, request);
    await addArea(section, "Gibtsnicht");

    const warning = section.getByTestId("agent-area-warning");
    await expect(warning).toHaveCount(1);
    await expect(warning).toContainText("Diese Regel trifft derzeit keine Karte");
    // Die Warnung ist ein Hinweis, kein Unvollständig-Fehler.
    await expect(warning).not.toContainText("unvollständig");
    expect(puts).toHaveLength(0);
  });

  test("@t936 K4 `Learnings › dev-team` ist bekannt: keine Warnung, gesendet wird `Learnings/dev-team`", async ({ page, request }) => {
    const { section, puts } = await openAgentRights(page, request);
    await addArea(section, "Learnings › dev-team");

    await expect(section.getByTestId("agent-area-warning")).toHaveCount(0);

    await section.getByRole("button", { name: "Rechte speichern" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Gespeichert." })).toBeVisible();
    expect(puts).toHaveLength(1);
    expect(puts[0]).toMatchObject({ tokenId, access: "read", areas: { "Learnings/dev-team": "propose" } });
    expect(Object.keys(puts[0]!.areas)).toEqual(["Learnings/dev-team"]);
    // Nach dem Neuladen vom Server steht der Eintrag in der gespeicherten Schreibweise, weiterhin ohne Warnung.
    await expect(section.getByPlaceholder("Bereich, z. B. Learnings/dev-team")).toHaveValue("Learnings/dev-team");
    await expect(section.getByTestId("agent-area-warning")).toHaveCount(0);
  });

  test("@t936 K5 ein leerer Bereich zeigt keine Warnung", async ({ page, request }) => {
    const { section, puts } = await openAgentRights(page, request);
    await section.getByRole("button", { name: "Bereich hinzufügen" }).click();

    await expect(section.getByPlaceholder("Bereich, z. B. Learnings/dev-team")).toHaveValue("");
    await expect(section.getByTestId("agent-area-warning")).toHaveCount(0);
    // Wird danach etwas eingetragen und wieder geleert, bleibt es ohne Warnung.
    const input = await addArea(section, "Gibtsnicht");
    await expect(section.getByTestId("agent-area-warning")).toHaveCount(1);
    await input.fill("");
    await expect(section.getByTestId("agent-area-warning")).toHaveCount(0);
    expect(puts).toHaveLength(0);
  });
});
