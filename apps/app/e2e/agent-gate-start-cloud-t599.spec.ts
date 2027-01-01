/**
 * Ticket #599 (W9-5, K6) — `agent gate start` in the cloud. Alle Fälle tragen @t599.
 *
 * K6 Cloud, lokale App mit eingespielter Migration 019: Nach `gate start` mit einem Agent-Token (`read`) sieht der Besitzer im
 * Browser unter „Agenten verwalten“ → Protokoll den Eintrag „Start der Arbeit“. Bei `kein` steht dort „Start der Arbeit abgelehnt“.
 *
 * Läuft nicht gegen das Dateimodus-System (kein Workspace, kein Agent-Token), sondern mit eigener App und Postgres:
 * `bun run test:e2e:agent-gate` (`playwright.agent-gate-t599.config.ts`, braucht eine migrierte Wegwerf-Datenbank). Echtes Konto,
 * echter Workspace, echtes Agent-Token mit Rechten je Bereich; der Agent ruft die CLI (`agent gate start --cloud`) mit
 * `BLOOMMD_TOKEN` auf, der Besitzer sieht das Protokoll in der Oberfläche. Der Fall legt seine Daten selbst an und räumt sie weg
 * (Token widerrufen, Konto gelöscht).
 */
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { spawnSync } from "node:child_process";
import { latestLink } from "./fixtures/mail-outbox";
import { clientAddressHeaders } from "./fixtures/client-address";
import { WIKI_CLI } from "./learnings-w0-paths";

const PASSWORD = "Testpass12345";
const API_ORIGIN = process.env.PLAYWRIGHT_BASE_URL ?? `http://localhost:${process.env.PLAYWRIGHT_AGENT_GATE_PORT ?? "3599"}`;

interface Run {
  code: number;
  stdout: string;
  stderr: string;
}

function gateStart(token: string, workspaceId: string, task: string, area: string): Run {
  const env: NodeJS.ProcessEnv = { ...process.env, BLOOMMD_TOKEN: token };
  delete env.BLOOMMD_AGENT_KEY;
  const result = spawnSync("bun", [WIKI_CLI, "agent", "gate", "start", "--cloud", API_ORIGIN, "--workspace", workspaceId, "--task", task, "--area", area], { encoding: "utf8", env, timeout: 60_000 });
  if (result.error) throw result.error;
  return { code: result.status ?? -1, stdout: result.stdout, stderr: result.stderr };
}

async function login(page: Page, email: string) {
  // Login über den Formular-Endpunkt mit der Sitzung des Browsers (Cookies landen im Kontext der Seite).
  const response = await page.request.post("/api/auth/login", { headers: { Origin: API_ORIGIN, ...clientAddressHeaders() }, form: { email, password: PASSWORD, next: "/app" }, maxRedirects: 0 });
  expect(response.status(), "Login-Antwort").toBe(303);
  expect(decodeURIComponent(response.headers().location ?? ""), "Login-Weiterleitung").not.toContain("error");
  await page.goto("/app");
  await expect(page).toHaveURL((url) => url.pathname === "/app");
  await expect(page.locator("#mindmap-canvas")).toBeVisible();
}

const json = (_request: APIRequestContext) => ({ headers: { Origin: API_ORIGIN, "Content-Type": "application/json" } });

test.describe("agent gate start (Cloud)", () => {
  test("@t599 K6 Cloud: „Start der Arbeit“ bei read, „Start der Arbeit abgelehnt“ bei kein, sichtbar unter „Agenten verwalten“ → Protokoll", async ({ page, request }) => {
    const run = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    const email = `e2e-t599-${run}@bloommd.local`;
    const agentName = `coder-${run}`;
    const task = `T6-${run}`;
    const teamName = `Team T599 ${run}`;

    const from = clientAddressHeaders();
    const signup = await request.post("/api/auth/signup", { headers: { Origin: API_ORIGIN, ...from }, form: { name: "T599 Owner", email, password: PASSWORD, acceptTerms: "1", next: "/app", website: "", formStartedAt: String(Date.now() - 2_000) }, maxRedirects: 0 });
    expect(signup.status()).toBe(303);
    expect(signup.headers().location ?? "", "Signup-Weiterleitung").not.toContain("error");
    // Das Konto wird über den Link der Bestätigungsmail (Outbox-Datei) freigeschaltet.
    await expect.poll(() => latestLink(email, "/api/auth/verify-email"), { message: `Bestätigungsmail an ${email}`, timeout: 15_000 }).not.toBeNull();
    await page.route("**/api/auth/verify-email*", (route) => route.continue({ headers: { ...route.request().headers(), ...from } }));
    await page.goto((await latestLink(email, "/api/auth/verify-email"))!);

    await page.addInitScript(() => window.localStorage.setItem("bloommd_onboarding_seen", "1"));
    await login(page, email);
    // Ab hier ruft der Besitzer die API mit der Sitzung des Browsers auf.
    const owner = page.request;
    let tokenId = "";
    try {
      // Besitzer: Team-Workspace, Agent-Token (auf den Workspace begrenzt), Rechte: Standard kein, Learnings/dev-team read.
      const created = await owner.post("/api/workspaces", { ...json(request), data: { name: teamName } });
      expect(created.status(), await created.text()).toBe(201);
      const workspaceId = ((await created.json()) as { workspace: { id: string } }).workspace.id;
      const issued = await owner.post("/api/account/access-tokens", { ...json(request), data: { name: `T599 ${run}`, agentName, scope: "write", workspaceIds: [workspaceId], expiresInDays: 1 } });
      expect(issued.status(), await issued.text()).toBe(201);
      const issuedBody = (await issued.json()) as { id: string; token: string };
      tokenId = issuedBody.id;
      const rights = await owner.put(`/api/workspaces/${workspaceId}/agent-rights`, { ...json(request), data: { tokenId, access: "kein", areas: { "Learnings/dev-team": "read" } } });
      expect(rights.status(), await rights.text()).toBe(200);

      // Der Knopf „Agenten verwalten“ erscheint je gekoppeltem Workspace-Agenten: einen anlegen.
      const paired = await owner.post(`/api/workspaces/${workspaceId}/agents`, { ...json(request), data: { provider: "openclaw", displayName: `OpenClaw ${run}` } });
      expect(paired.status(), await paired.text()).toBe(201);

      // Agent: ein erlaubter Start und ein abgelehnter (Bereich ohne Recht).
      const allowed = gateStart(issuedBody.token, workspaceId, task, "Learnings/dev-team");
      expect(allowed.code, allowed.stdout + allowed.stderr).toBe(0);
      expect(JSON.parse(allowed.stdout)).toMatchObject({ gate: "start", agent: agentName, task, area: "Learnings/dev-team", access: "read" });
      const refused = gateStart(issuedBody.token, workspaceId, `${task}-kein`, "Privat");
      expect(refused.code, refused.stdout).not.toBe(0);
      expect(refused.stderr).toContain("kein Zugriff");
      expect(refused.stdout).toBe("");

      // Besitzer: Oberfläche.
      await page.reload();
      await expect(page.locator("#mindmap-canvas")).toBeVisible();
      await page.getByTestId("workspace-manager-toggle").click();
      await page.getByRole("button", { name: teamName }).first().click();
      // Nach der Auswahl schließt das Panel je nach Zustand von selbst: bei Bedarf wieder öffnen.
      const manage = page.getByRole("button", { name: "Agenten verwalten" });
      await manage.waitFor({ state: "visible", timeout: 5_000 }).catch(async () => {
        await page.getByTestId("workspace-manager-toggle").click();
      });
      await manage.click();
      const dialog = page.getByRole("dialog", { name: "Agenten verwalten" });
      await expect(dialog).toBeVisible();
      const log = dialog.getByTestId("agent-token-log");
      await expect(log).toBeVisible();
      const entries = log.getByRole("listitem");
      const started = entries.filter({ hasText: agentName }).filter({ hasText: "Start der Arbeit" }).filter({ hasNotText: "abgelehnt" });
      const denied = entries.filter({ hasText: agentName }).filter({ hasText: "Start der Arbeit abgelehnt" });
      await expect(started).toHaveCount(1);
      await expect(denied).toHaveCount(1);
    } finally {
      // Aufräumen mit eigener Frist, damit ein Fehler im Test nicht hinter dem Test-Timeout verschwindet.
      if (tokenId) await owner.delete("/api/account/access-tokens", { ...json(request), data: { tokenId }, timeout: 20_000 }).catch(() => undefined);
      const removed = await owner.post("/api/account/delete", { headers: { Origin: API_ORIGIN }, form: { confirmation: email, password: PASSWORD }, maxRedirects: 0, timeout: 20_000 }).catch(() => undefined);
      // Soft: a leftover account on the test system must be visible, without hiding the error of the case itself.
      expect.soft(decodeURIComponent(removed?.headers().location ?? ""), `Aufräumen: Konto gelöscht (Status ${removed?.status() ?? "keine Antwort"}; Limit: 5 Löschungen je Stunde und IP)`).toContain("account=deleted");
    }
  });
});
