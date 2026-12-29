/**
 * Ticket #600 (W9-6) — `agent gate finish` in der Cloud. Alle Fälle tragen @t600.
 *
 * K8 Cloud, lokale App mit eingespielter Migration 020: Der Agent ruft `gate start` und `gate finish` mit einem Agent-Token auf
 * (`propose` im Bereich Learnings). Der Besitzer sieht im Browser unter „Agenten verwalten“ → Protokoll für die Aufgabe den
 * Abschlussvermerk „Abschluss der Arbeit“ mit Ergebnis (rot/grün); das Gate urteilt auf dem Server mit dem Stand des Tokens:
 *  - ohne geänderte Map und ohne Grund: Exitcode 1 und `kein_wissen`,
 *  - nach einem Vorschlag mit owner, review_by und source (`agent create`): Exitcode 0, geprüft wird der vorgeschlagene Stand,
 *  - mit `--nichts-neues "<Grund>"`: Exitcode 0, der Grund steht im Vermerk,
 *  - ohne Startvermerk für die Aufgabe: Exitcode 1 und `kein_startvermerk`.
 *
 * Läuft nicht gegen das Dateimodus-System (kein Workspace, kein Agent-Token), sondern mit eigener App und Postgres:
 * `bun run test:e2e:agent-gate` (`playwright.agent-gate-t599.config.ts`, braucht eine migrierte Wegwerf-Datenbank). Echtes Konto,
 * echter Workspace, echtes Agent-Token mit Rechten je Bereich; der Agent ruft die CLI (`agent gate … --cloud`) mit `BLOOMMD_TOKEN`
 * auf, der Besitzer sieht das Protokoll in der Oberfläche. Der Fall legt seine Daten selbst an und räumt sie weg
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

/** Ein Aufruf der Agenten-CLI gegen die Cloud mit dem Token des Agenten. */
function agent(token: string, workspaceId: string, args: string[]): Run {
  const env: NodeJS.ProcessEnv = { ...process.env, BLOOMMD_TOKEN: token };
  delete env.BLOOMMD_AGENT_KEY;
  const result = spawnSync("bun", [WIKI_CLI, "agent", ...args, "--cloud", API_ORIGIN, "--workspace", workspaceId], { encoding: "utf8", env, timeout: 90_000 });
  if (result.error) throw result.error;
  return { code: result.status ?? -1, stdout: result.stdout, stderr: result.stderr };
}

const gateStart = (token: string, workspaceId: string, task: string) => agent(token, workspaceId, ["gate", "start", "--task", task, "--area", "Learnings"]);
const gateFinish = (token: string, workspaceId: string, task: string, ...extra: string[]) => agent(token, workspaceId, ["gate", "finish", "--task", task, ...extra]);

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

test.describe("agent gate finish (Cloud)", () => {
  test("@t600 K8 Cloud: Abschlussvermerk mit Ergebnis unter „Agenten verwalten“ → Protokoll; rot ohne Wissen, grün nach Vorschlag und mit Grund, rot ohne Startvermerk", async ({ page, request }) => {
    const run = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    const email = `e2e-t600-${run}@bloommd.local`;
    const agentName = `coder-${run}`;
    const taskA = `T6a-${run}`;
    const taskB = `T6b-${run}`;
    const taskC = `T6c-${run}`;
    const teamName = `Team T600 ${run}`;

    const from = clientAddressHeaders();
    const signup = await request.post("/api/auth/signup", { headers: { Origin: API_ORIGIN, ...from }, form: { name: "T600 Owner", email, password: PASSWORD, acceptTerms: "1", next: "/app", website: "", formStartedAt: String(Date.now() - 2_000) }, maxRedirects: 0 });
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
      // Besitzer: Team-Workspace, Agent-Token (auf den Workspace begrenzt), Rechte: Standard kein, Learnings propose.
      const created = await owner.post("/api/workspaces", { ...json(request), data: { name: teamName } });
      expect(created.status(), await created.text()).toBe(201);
      const workspaceId = ((await created.json()) as { workspace: { id: string } }).workspace.id;
      const issued = await owner.post("/api/account/access-tokens", { ...json(request), data: { name: `T600 ${run}`, agentName, scope: "write", workspaceIds: [workspaceId], expiresInDays: 1 } });
      expect(issued.status(), await issued.text()).toBe(201);
      const issuedBody = (await issued.json()) as { id: string; token: string };
      tokenId = issuedBody.id;
      const rights = await owner.put(`/api/workspaces/${workspaceId}/agent-rights`, { ...json(request), data: { tokenId, access: "kein", areas: { Learnings: "propose" } } });
      expect(rights.status(), await rights.text()).toBe(200);
      // Der Knopf „Agenten verwalten“ erscheint je gekoppeltem Workspace-Agenten: einen anlegen.
      const paired = await owner.post(`/api/workspaces/${workspaceId}/agents`, { ...json(request), data: { provider: "openclaw", displayName: `OpenClaw ${run}` } });
      expect(paired.status(), await paired.text()).toBe(201);

      // Aufgabe A: Start, Abschluss ohne Wissen (rot), Vorschlag mit owner/review_by/source, Abschluss (grün, vorgeschlagener Stand).
      const started = gateStart(issuedBody.token, workspaceId, taskA);
      expect(started.code, started.stdout + started.stderr).toBe(0);
      const red = gateFinish(issuedBody.token, workspaceId, taskA);
      expect(red.code, red.stdout + red.stderr).toBe(1);
      expect(JSON.parse(red.stdout)).toMatchObject({ gate: "finish", ok: false, agent: agentName, task: taskA, maps: [], findings: [{ code: "kein_wissen" }] });
      const proposed = agent(issuedBody.token, workspaceId, ["create", "--titel", `Gate Abschluss ${run}`, "--rolle", "coder", "--beleg", "https://example.test/ticket/600", "--inhalt", "Regel: erst Start, dann Abschluss.", "--ticket", "600", "--name", "coder", "--owner", "coder"]);
      expect(proposed.code, proposed.stdout + proposed.stderr).toBe(0);
      const green = gateFinish(issuedBody.token, workspaceId, taskA);
      expect(green.code, green.stdout + green.stderr).toBe(0);
      const greenBody = JSON.parse(green.stdout) as { ok: boolean; maps: Array<{ via: string; wissen: boolean }>; findings: unknown[] };
      expect(greenBody).toMatchObject({ ok: true, findings: [] });
      expect(greenBody.maps).toHaveLength(1);
      expect(greenBody.maps[0]).toMatchObject({ via: "proposed", wissen: true });

      // Aufgabe B: nichts Neues mit Grund (grün). Aufgabe C: Abschluss ohne Startvermerk (rot).
      expect(gateStart(issuedBody.token, workspaceId, taskB).code).toBe(0);
      const nothing = gateFinish(issuedBody.token, workspaceId, taskB, "--nichts-neues", "Nur eine Konfiguration geändert");
      expect(nothing.code, nothing.stdout + nothing.stderr).toBe(0);
      expect(JSON.parse(nothing.stdout)).toMatchObject({ ok: true, nothingNew: "Nur eine Konfiguration geändert" });
      const noStart = gateFinish(issuedBody.token, workspaceId, taskC);
      expect(noStart.code, noStart.stdout + noStart.stderr).toBe(1);
      expect(JSON.parse(noStart.stdout)).toMatchObject({ ok: false, startId: null, findings: [{ code: "kein_startvermerk" }] });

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
      const finished = log.getByRole("listitem").filter({ hasText: agentName }).filter({ hasText: "Abschluss der Arbeit" });
      await expect(finished).toHaveCount(4);
      // Je Aufgabe der Abschlussvermerk mit Ergebnis (die Aufgabe A hat einen roten und einen grünen).
      await expect(finished.filter({ hasText: `${taskA}: rot (kein_wissen)` })).toHaveCount(1);
      await expect(finished.filter({ hasText: `${taskA}: grün, 1 Map(s) geprüft` })).toHaveCount(1);
      await expect(finished.filter({ hasText: `${taskB}: grün` }).filter({ hasText: "nichts Neues: Nur eine Konfiguration geändert" })).toHaveCount(1);
      await expect(finished.filter({ hasText: `${taskC}: rot (kein_startvermerk)` })).toHaveCount(1);
      // Der Startvermerk der Aufgabe steht daneben.
      await expect(log.getByRole("listitem").filter({ hasText: agentName }).filter({ hasText: "Start der Arbeit" }).filter({ hasNotText: "abgelehnt" })).toHaveCount(2);
    } finally {
      // Aufräumen mit eigener Frist, damit ein Fehler im Test nicht hinter dem Test-Timeout verschwindet.
      if (tokenId) await owner.delete("/api/account/access-tokens", { ...json(request), data: { tokenId }, timeout: 20_000 }).catch(() => undefined);
      const removed = await owner.post("/api/account/delete", { headers: { Origin: API_ORIGIN }, form: { confirmation: email, password: PASSWORD }, maxRedirects: 0, timeout: 20_000 }).catch(() => undefined);
      // Soft: a leftover account on the test system must be visible, without hiding the error of the case itself.
      expect.soft(decodeURIComponent(removed?.headers().location ?? ""), `Aufräumen: Konto gelöscht (Status ${removed?.status() ?? "keine Antwort"}; Limit: 5 Löschungen je Stunde und IP)`).toContain("account=deleted");
    }
  });
});
