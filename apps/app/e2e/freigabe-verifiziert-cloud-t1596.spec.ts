/**
 * Ticket #1596 — der Owner gibt Karten in der Cloud frei und markiert sie damit als geprüft: `agent context` lädt sie danach.
 * Alle Fälle tragen @t1596.
 *
 *  K1 Ein Agent (Recht `write` im Bereich Team/ops) legt die Startseite (Wissens-Frontmatter, `freigabe: zur-freigabe`), eine Skill-Karte
 *     ganz ohne Wissens-Frontmatter und eine Karte an, auf der er sich selbst verifiziert hat. Die Startseite verlinkt beide Karten.
 *     `agent context` liefert noch nichts: `startseite_nicht_freigegeben (nicht_verifiziert)`.
 *  K2 Der Agent kann weder freigeben (`POST /api/knowledge-release` mit Token: 401 oder 403; danach weder `verified` noch `freigabe: freigegeben`) noch sich selbst verifizieren
 *     (`freigabe: freigegeben` im eigenen Text bleibt `zur-freigabe`).
 *  K3 Der Owner gibt die Startseite in `/freigabe` frei; `agent context` liefert sie, die Skill-Karte und die selbst verifizierte Karte
 *     nur als Hinweis.
 *  K4 Der Owner öffnet die Skill-Karte (ohne Wissens-Frontmatter) in der Map-Ansicht, klickt „Freigeben“ und sieht den Stand „freigegeben“,
 *     ohne Fehlermeldung „keine Wissens-Map“. Im Dokument stehen `status: stable`, ein `verified`-Eintrag mit dem Namen des Owners und die Freigabe.
 *  K5 `agent context` liefert Startseite und Skill-Karte als `karten`; die selbst verifizierte Karte bleibt ein Hinweis und wird nicht geladen.
 *
 *  K6 Ändert der Agent die freigegebene Skill-Karte danach im Text, steht sie in `agent context` nur noch unter `hinweise`, nicht mehr in `karten`
 *     (die Startseite bleibt geladen).
 *  K7 Hat der Owner kein Freigaberecht (eigene Karte: `autor` ist der Owner, Regel `selbstfreigabe`), sagt der Status `darfFreigeben: false`,
 *     in der Karte erscheinen weder Banner noch Button, und `agent context` lädt sie nicht.
 *
 * Läuft wie die anderen Cloud-Fälle mit eigener App und Postgres (`bun run test:e2e:agent-gate`, `playwright.agent-gate-t599.config.ts`).
 * Alle Testdaten entstehen über die API; `afterEach` räumt sie immer weg, auch nach einem Fehler oder einer Zeitüberschreitung (Token widerrufen, Konto gelöscht;
 * Workspace und Karten gehen mit).
 *
 * Läuft auch an einer fremden Instanz mit echter Anmeldung (`playwright.testsystem-auth.config.ts`, `PLAYWRIGHT_BASE_URL`, `PLAYWRIGHT_MAIL_OUTBOX` als HTTP-URL):
 * die Bestätigungsmail kommt über die Outbox-URL, kein Zugriff auf Dateien oder die DB der App, die Sync-URL des CLI ist `PLAYWRIGHT_BASE_URL`.
 * Kriterium „/freigabe wirkt wie der Button“: K3 (Eintrag verschwindet, Karte wird geladen) gegen K4 (Button an der Karte, Karte wird geladen).
 */
import { expect, request as playwrightRequest, test, type APIRequestContext, type BrowserContext } from "@playwright/test";
import { spawnSync } from "node:child_process";
import { latestLink } from "./fixtures/mail-outbox";
import { clientAddressHeaders } from "./fixtures/client-address";
import { WIKI_CLI } from "./learnings-w0-paths";

const PASSWORD = "Testpass12345";
const API_ORIGIN = process.env.PLAYWRIGHT_BASE_URL ?? `http://localhost:${process.env.PLAYWRIGHT_AGENT_GATE_PORT ?? "3599"}`;
const json = { headers: { Origin: API_ORIGIN, "Content-Type": "application/json" } };

// Was der Fall angelegt hat; `afterEach` räumt es weg, auch wenn der Test abbricht oder die Zeit überschreitet.
const angelegt: { email: string; from: Record<string, string>; tokenId: string; storageState: Awaited<ReturnType<BrowserContext["storageState"]>> | null } = { email: "", from: {}, tokenId: "", storageState: null };

const START_FILE = "Team › ops – Übersicht.md";
const SKILL_FILE = "Team › ops – Skill.md";
const SELF_FILE = "Team › ops – Selbst.md";

const START = [
  "---",
  "title: Übersicht",
  "type: team-bereich",
  "owner: chief-of-staff",
  "review_by: 2099-01-01",
  "source: E2E Ticket 1596",
  'freigabe: "zur-freigabe"',
  "---",
  "# Übersicht",
  "",
  "## Startwissen",
  "",
  "Vor jeder Arbeit die Skill-Karte lesen: [[Team › ops – Skill]]",
  "",
  "Nicht laden, vom Agenten selbst geprüft: [[Team › ops – Selbst]]",
  "",
].join("\n");

/** Ganz ohne Frontmatter: keine Wissens-Map. */
const SKILL = ["# Skill", "", "## Regel", "", "Erst lesen, dann handeln.", ""].join("\n");

const selfVerified = (agentName: string) =>
  [
    "---",
    "title: Selbst",
    "type: skill",
    "status: bestätigt",
    "owner: chief-of-staff",
    "review_by: 2099-01-01",
    "source: E2E Ticket 1596",
    "verified:",
    `  - by: ${agentName}`,
    '    at: "2026-12-01"',
    '    content_hash: "sha256:0000000000000000000000000000000000000000000000000000000000000000"',
    'freigabe: "freigegeben"',
    "---",
    "# Selbst",
    "",
    "## Regel",
    "",
    "Ich habe mich selbst geprüft.",
    "",
  ].join("\n");

interface Run {
  code: number;
  stdout: string;
  stderr: string;
  json: Record<string, any>;
}

/** `agent context` gegen die Cloud mit dem Token des Agenten. */
function agentContext(token: string, workspaceId: string): Run {
  const env: NodeJS.ProcessEnv = { ...process.env, BLOOMMD_TOKEN: token };
  delete env.BLOOMMD_AGENT_KEY;
  const result = spawnSync("bun", [WIKI_CLI, "agent", "context", "--bereich", "Team/ops", "--cloud", API_ORIGIN, "--workspace", workspaceId], { encoding: "utf8", env, timeout: 90_000 });
  if (result.error) throw result.error;
  let parsed: Record<string, any> = {};
  try {
    parsed = JSON.parse(result.stdout) as Record<string, any>;
  } catch {
    // Ausgaben ohne JSON bleiben in stdout.
  }
  return { code: result.status ?? -1, stdout: result.stdout, stderr: result.stderr, json: parsed };
}

const paths = (list: Array<{ pfad: string }> | undefined) => (list ?? []).map((entry) => entry.pfad);

test.afterEach(async () => {
  if (!angelegt.email) return;
  const { email, from, tokenId, storageState } = angelegt;
  angelegt.email = "";
  angelegt.tokenId = "";
  angelegt.storageState = null;
  const api = await playwrightRequest.newContext({ baseURL: API_ORIGIN, ...(storageState ? { storageState } : {}) });
  try {
    // Die Anmeldung des Tests ist nie gelungen: noch einmal versuchen. Gibt es das Konto nicht (Registrierung abgebrochen), ist nichts wegzuräumen.
    let signedIn = Boolean(storageState);
    if (!signedIn) {
      const again = await api.post("/api/auth/login", { headers: { Origin: API_ORIGIN, ...from }, form: { email, password: PASSWORD, next: "/app" }, maxRedirects: 0, timeout: 20_000 }).catch(() => undefined);
      signedIn = again?.status() === 303 && !decodeURIComponent(again.headers().location ?? "").includes("error");
    }
    if (!signedIn) return;
    if (tokenId) await api.delete("/api/account/access-tokens", { ...json, data: { tokenId }, timeout: 20_000 }).catch(() => undefined);
    // Workspace, Karten und Token gehen mit dem Konto.
    const removed = await api.post("/api/account/delete", { headers: { Origin: API_ORIGIN, ...from }, form: { confirmation: email, password: PASSWORD }, maxRedirects: 0, timeout: 20_000 }).catch(() => undefined);
    // Soft: a leftover account on the test system must be visible, without hiding the error of the case itself.
    expect.soft(decodeURIComponent(removed?.headers().location ?? ""), `Aufräumen: Konto ${email} gelöscht (Status ${removed?.status() ?? "keine Antwort"}; Limit: 5 Löschungen je Stunde und IP)`).toContain("account=deleted");
  } finally {
    await api.dispose().catch(() => undefined);
  }
});

test.describe("Freigabe durch den Owner macht Karten für agent context ladbar (Cloud)", () => {
  // The first visit of a page compiles it under `next dev`.
  test.setTimeout(300_000);

  test("@t1596 K1–K7 Agent schlägt vor, Owner gibt in /freigabe und an der Karte frei, agent context liefert beide; der Agent verifiziert sich nicht selbst", async ({ page, request }) => {
    const run = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    const email = `e2e-t1596-${run}@bloommd.local`;
    const agentName = `chief-of-staff-${run}`;

    const from = clientAddressHeaders();
    // Sofort merken, bevor das Konto entsteht: bricht schon die Registrierung oder die Anmeldung ab, räumt `afterEach` trotzdem auf.
    angelegt.email = email;
    angelegt.from = from;
    const signup = await request.post("/api/auth/signup", { headers: { Origin: API_ORIGIN, ...from }, form: { name: "T1596 Owner", email, password: PASSWORD, acceptTerms: "1", next: "/app", website: "", formStartedAt: String(Date.now() - 2_000) }, maxRedirects: 0 });
    expect(signup.status()).toBe(303);
    expect(signup.headers().location ?? "", "Signup-Weiterleitung").not.toContain("error");
    await expect.poll(() => latestLink(email, "/api/auth/verify-email"), { message: `Bestätigungsmail an ${email}`, timeout: 15_000 }).not.toBeNull();
    await page.route("**/api/auth/verify-email*", (route) => route.continue({ headers: { ...route.request().headers(), ...from } }));
    await page.goto((await latestLink(email, "/api/auth/verify-email"))!);

    await page.addInitScript(() => window.localStorage.setItem("bloommd_onboarding_seen", "1"));
    const loggedIn = await page.request.post("/api/auth/login", { headers: { Origin: API_ORIGIN, ...from }, form: { email, password: PASSWORD, next: "/app" }, maxRedirects: 0 });
    expect(loggedIn.status(), "Login-Antwort").toBe(303);
    angelegt.storageState = await page.context().storageState();
    const owner = page.request;
    const agentApi: APIRequestContext = await playwrightRequest.newContext({ baseURL: API_ORIGIN });
    try {
      // Der persönliche Workspace des neuen Kontos: kein zusätzlicher Aufruf von workspace-create (das Limit von 10 je Stunde teilen sich alle Specs des Jobs).
      // Es entsteht beim ersten Zugriff des Kontos auf seine Karten; die Liste der Karten löst das aus.
      expect((await owner.get("/api/mindmaps")).status()).toBe(200);
      const own = await owner.get("/api/workspaces");
      expect(own.status(), await own.text()).toBe(200);
      const workspace = ((await own.json()) as { workspace: { id: string } | null }).workspace;
      expect(workspace, "persönlicher Workspace des neuen Kontos").not.toBeNull();
      const workspaceId = workspace!.id;
      const issued = await owner.post("/api/account/access-tokens", { headers: { ...json.headers, ...clientAddressHeaders() }, data: { name: `T1596 ${run}`, agentName, scope: "write", workspaceIds: [workspaceId], expiresInDays: 1 } });
      expect(issued.status(), await issued.text()).toBe(201);
      const issuedBody = (await issued.json()) as { id: string; token: string };
      const tokenId = issuedBody.id;
      angelegt.tokenId = tokenId;
      const rights = await owner.put(`/api/workspaces/${workspaceId}/agent-rights`, { ...json, data: { tokenId, access: "kein", areas: { "Team/ops": "write" } } });
      expect(rights.status(), await rights.text()).toBe(200);
      const agentHeaders = { Authorization: `Bearer ${issuedBody.token}`, "X-BloomMD-Workspace-ID": workspaceId, "Content-Type": "application/json" };

      // K1: der Agent legt Startseite, Skill-Karte und die selbst verifizierte Karte an.
      const put = async (filename: string, markdown: string) => {
        const answer = await agentApi.post("/api/mindmaps", { headers: agentHeaders, data: { filename, markdown } });
        expect(answer.status(), await answer.text()).toBe(201);
        return ((await answer.json()) as { filePath: string }).filePath.split(/[\\/]/).pop();
      };
      expect(await put("Team/ops/Übersicht.md", START)).toBe(START_FILE);
      expect(await put("Team/ops/Skill.md", SKILL)).toBe(SKILL_FILE);
      expect(await put("Team/ops/Selbst.md", selfVerified(agentName))).toBe(SELF_FILE);
      const before = agentContext(issuedBody.token, workspaceId);
      expect(before.code, before.stdout + before.stderr).toBe(1);
      expect(before.json).toMatchObject({ ok: false, code: "startseite_nicht_freigegeben", grund: "nicht_verifiziert" });

      // K2: der Agent gibt nicht frei und verifiziert sich nicht selbst.
      const byToken = await agentApi.post("/api/knowledge-release", { headers: { ...agentHeaders, Origin: API_ORIGIN }, data: { filename: START_FILE, action: "freigeben" } });
      // Entscheidend: Die Anfrage mit Agent-Token wird abgelehnt (401 oder 403), und die Karte hat danach weder `verified` noch `freigabe: freigegeben`.
      expect([401, 403], "Token gibt nicht frei").toContain(byToken.status());
      const startRead = await agentApi.get(`/api/mindmaps/${encodeURIComponent(START_FILE)}`, { headers: agentHeaders });
      expect(startRead.status()).toBe(200);
      const startFrontmatter = ((await startRead.json()) as { frontmatter: Record<string, unknown> }).frontmatter;
      expect(startFrontmatter.verified, "kein verified nach der Anfrage des Tokens").toBeUndefined();
      expect(startFrontmatter.freigabe).toBe("zur-freigabe");
      const selfRead = await agentApi.get(`/api/mindmaps/${encodeURIComponent(SELF_FILE)}`, { headers: agentHeaders });
      expect(selfRead.status()).toBe(200);
      const selfFrontmatter = JSON.stringify(((await selfRead.json()) as { frontmatter: unknown }).frontmatter);
      expect(selfFrontmatter, "die eigene Freigabe des Agenten wird zur Anfrage").toContain("zur-freigabe");
      expect(selfFrontmatter).not.toContain('"freigegeben"');

      // K3: der Owner gibt die Startseite in /freigabe frei.
      await page.context().addCookies([{ name: "bloommd_workspace", value: workspaceId, url: API_ORIGIN }]);
      await page.goto("/freigabe");
      const item = page.getByTestId("release-item").filter({ hasText: "Übersicht" });
      await expect(item).toHaveCount(1, { timeout: 120_000 });
      await expect(item.getByTestId("release-approve")).toBeEnabled();
      await item.getByTestId("release-approve").click();
      await expect(page.getByTestId("release-notice")).toBeVisible();
      await expect(page.getByTestId("release-item").filter({ hasText: "Übersicht" })).toHaveCount(0);
      const half = agentContext(issuedBody.token, workspaceId);
      expect(half.code, half.stdout + half.stderr).toBe(0);
      expect(paths(half.json.karten), "nur die freigegebene Startseite wird geladen").toEqual([START_FILE]);
      expect(paths(half.json.hinweise)).toEqual(expect.arrayContaining([SKILL_FILE, SELF_FILE]));

      // K4: der Owner gibt die Skill-Karte ohne Wissens-Frontmatter an der Karte frei.
      await page.goto("/app");
      await expect(page.locator("#mindmap-canvas")).toBeVisible();
      await page.getByTitle(/Open file browser|Datei-Browser/).click();
      await page.locator(`[data-testid="file-drawer-open-file"][data-filename="${SKILL_FILE}"]`).press("Enter");
      await expect(page.locator(`[data-testid="mindmap-tab"][data-filename="${SKILL_FILE}"]`)).toBeVisible();
      const banner = page.getByTestId("knowledge-release-banner");
      await expect(banner).toBeVisible({ timeout: 60_000 });
      await banner.getByTestId("knowledge-release-approve").click();
      await expect(page.getByTestId("knowledge-release-state")).toContainText("Stand: freigegeben");
      await expect(page.getByTestId("knowledge-release-error")).toHaveCount(0);
      await expect(page.getByText("keine Wissens-Map")).toHaveCount(0);
      const stored = await owner.get(`/api/mindmaps/${encodeURIComponent(SKILL_FILE)}?workspace=${workspaceId}`);
      expect(stored.status()).toBe(200);
      const written = JSON.stringify(((await stored.json()) as { frontmatter: unknown }).frontmatter);
      expect(written).toContain("stable");
      expect(written).toContain("verified");
      expect(written).toContain("T1596 Owner");
      expect(written).toContain("freigegeben");

      // K5: agent context liefert beide Karten; die selbst verifizierte bleibt Hinweis.
      const after = agentContext(issuedBody.token, workspaceId);
      expect(after.code, after.stdout + after.stderr).toBe(0);
      expect(paths(after.json.karten)).toEqual([START_FILE, SKILL_FILE]);
      expect(paths(after.json.hinweise)).toEqual([SELF_FILE]);

      // K6: der Agent ändert die freigegebene Skill-Karte im Text; sie ist danach nur noch Hinweis.
      const current = await agentApi.get(`/api/mindmaps/${encodeURIComponent(SKILL_FILE)}?format=markdown`, { headers: agentHeaders });
      expect(current.status()).toBe(200);
      const changedText = `${(await current.text()).trimEnd()}\n\nNachträglich geändert ${run}.\n`;
      // Der Owner hat die Karte noch im Browser offen: der Sync-Server speichert keine Karte, die in einer Sitzung offen ist (503 SYNC_ROOM_ACTIVE).
      // Erst die Sitzung verlassen, dann schreiben; solange der Raum noch schließt, erneut versuchen.
      await page.goto("about:blank");
      let lastAnswer = "";
      await expect
        .poll(
          async () => {
            const changed = await agentApi.put(`/api/mindmaps/${encodeURIComponent(SKILL_FILE)}`, { headers: agentHeaders, data: { markdown: changedText, overwrite: true } });
            lastAnswer = await changed.text();
            return changed.status();
          },
          { message: () => `Agent ändert die freigegebene Karte: ${lastAnswer}`, timeout: 60_000, intervals: [1_000, 2_000, 5_000] },
        )
        .toBe(200);
      const afterChange = agentContext(issuedBody.token, workspaceId);
      expect(afterChange.code, afterChange.stdout + afterChange.stderr).toBe(0);
      expect(paths(afterChange.json.karten), "die geänderte Karte steht nicht mehr unter karten").toEqual([START_FILE]);
      expect(paths(afterChange.json.hinweise), "die geänderte Karte steht unter hinweise").toEqual(expect.arrayContaining([SKILL_FILE, SELF_FILE]));

      // K7: eine Karte, die der Owner selbst geschrieben hat (`autor` = Owner), darf er nicht freigeben: kein Banner, kein Button.
      const OWN_FILE = "Team › ops – Eigene.md";
      const ownMarkdown = ["---", "title: Eigene", "type: skill", "owner: chief-of-staff", "review_by: 2099-01-01", "source: E2E Ticket 1596", 'autor: "T1596 Owner"', 'freigabe: "zur-freigabe"', "---", "# Eigene", "", "## Regel", "", "Vom Owner selbst geschrieben.", ""].join("\n");
      const created = await owner.post(`/api/mindmaps?workspace=${workspaceId}`, { ...json, data: { filename: "Team/ops/Eigene.md", markdown: ownMarkdown } });
      expect(created.status(), await created.text()).toBe(201);
      const status = await owner.get(`/api/knowledge-release?filename=${encodeURIComponent(OWN_FILE)}&workspace=${workspaceId}`);
      expect(status.status(), await status.text()).toBe(200);
      expect(await status.json(), "Status der eigenen Karte").toMatchObject({ darfFreigeben: false, grund: "selbstfreigabe" });
      await page.goto("/app");
      await expect(page.locator("#mindmap-canvas")).toBeVisible();
      const openFromDrawer = async (file: string) => {
        const entry = page.locator(`[data-testid="file-drawer-open-file"][data-filename="${file}"]`);
        if (!(await entry.isVisible())) await page.getByTitle(/Open file browser|Datei-Browser/).click();
        await entry.press("Enter");
        await expect(page.locator(`[data-testid="mindmap-tab"][data-filename="${file}"]`)).toHaveAttribute("aria-selected", "true");
      };
      const releaseBanner = page.getByTestId("knowledge-release-banner");
      // Gegenprobe im selben Fenster: die durch den Agenten geänderte Skill-Karte wartet wieder auf eine Freigabe, der Owner darf sie freigeben, das Banner erscheint.
      await openFromDrawer(SKILL_FILE);
      await expect(releaseBanner).toBeVisible({ timeout: 60_000 });
      // Danach die eigene Karte: kein Banner, kein Button (der Status ist geladen, sobald die Karte im Tab offen ist; nach kurzer Pause noch einmal prüfen).
      await openFromDrawer(OWN_FILE);
      await expect(releaseBanner).toHaveCount(0);
      await page.waitForTimeout(2_000);
      await expect(releaseBanner).toHaveCount(0);
      await expect(page.getByTestId("knowledge-release-approve")).toHaveCount(0);
      const ownContext = agentContext(issuedBody.token, workspaceId);
      expect(paths(ownContext.json.karten), "die eigene, nicht freigegebene Karte wird nicht geladen").not.toContain(OWN_FILE);
    } finally {
      await agentApi.dispose().catch(() => undefined);
    }
  });
});
