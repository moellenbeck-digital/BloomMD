/**
 * Ticket #1297 — klare Meldung bei unbekanntem Bereich und Bereich vorschlagen. Alle Fälle tragen @t1297.
 *
 * Cloud, lokale App mit eingespielter Migration 027: Ein Agent ohne Regel für einen Bereich bekommt beim Anlegen einer Karte
 * 404 `AREA_UNKNOWN` mit `allowedAreas` (nur die eigenen Bereiche mit Recht ≠ kein), nach `bloommd_propose_area`
 * (`POST /api/mindmaps/agent-access/area-request`) sieht der Besitzer unter „Agenten verwalten“ die Anfrage mit Agent,
 * Bereich, Begründung und gewünschtem Recht, ohne dass sich Rechte ändern. „Annehmen“ (mit anderem Recht) öffnet den Bereich,
 * „Ablehnen“ lässt ihn unbekannt. Außerdem: kein doppeltes Bereichspräfix im Dateinamen.
 *
 * Läuft wie die anderen Cloud-Fälle lokal und in der CI mit eigener App und Postgres (`bun run test:e2e:agent-gate`,
 * `playwright.agent-gate-t599.config.ts`) und gegen die Auth-Instanz (`bun run test:e2e:testsystem-auth --grep @t1297`,
 * `playwright.testsystem-auth.config.ts`, Mail-Outbox per HTTP). Der Fall braucht ein echtes Konto: Am Testsystem mit Auth-Bypass
 * ist die Sitzungs-ID die E-Mail-Adresse, keine UUID, also gibt es dort keinen Workspace und kein Agent-Token.
 * Alle Testdaten entstehen über die API (Konto, Workspace, Token, Karten des Owners) und werden am Ende entfernt (Token widerrufen,
 * Konto gelöscht; Workspace und Karten gehen mit).
 */
import { expect, request as playwrightRequest, test, type APIRequestContext, type Page } from "@playwright/test";
import { latestLink } from "./fixtures/mail-outbox";
import { clientAddressHeaders } from "./fixtures/client-address";

const PASSWORD = "Testpass12345";
const API_ORIGIN = process.env.PLAYWRIGHT_BASE_URL ?? `http://localhost:${process.env.PLAYWRIGHT_AGENT_GATE_PORT ?? "3599"}`;
const json = { headers: { Origin: API_ORIGIN, "Content-Type": "application/json" } };

async function login(page: Page, email: string) {
  const response = await page.request.post("/api/auth/login", { headers: { Origin: API_ORIGIN, ...clientAddressHeaders() }, form: { email, password: PASSWORD, next: "/app" }, maxRedirects: 0 });
  expect(response.status(), "Login-Antwort").toBe(303);
  expect(decodeURIComponent(response.headers().location ?? ""), "Login-Weiterleitung").not.toContain("error");
  await page.goto("/app");
  await expect(page).toHaveURL((url) => url.pathname === "/app");
  await expect(page.locator("#mindmap-canvas")).toBeVisible();
}

async function openAgentDialog(page: Page, teamName: string) {
  await page.reload();
  await expect(page.locator("#mindmap-canvas")).toBeVisible();
  await page.getByTestId("workspace-manager-toggle").click();
  await page.getByRole("button", { name: teamName }).first().click();
  const manage = page.getByRole("button", { name: "Agenten verwalten" });
  await manage.waitFor({ state: "visible", timeout: 5_000 }).catch(async () => {
    await page.getByTestId("workspace-manager-toggle").click();
  });
  await manage.click();
  const dialog = page.getByRole("dialog", { name: "Agenten verwalten" });
  await expect(dialog).toBeVisible();
  return dialog;
}

test.describe("Bereich unbekannt und Bereich vorschlagen (Cloud)", () => {
  test("@t1297 unbekannter Bereich → 404 AREA_UNKNOWN mit allowedAreas; Anfrage beim Owner; Annehmen öffnet den Bereich, Ablehnen nicht; kein Doppelpräfix im Dateinamen", async ({ page, request }) => {
    const run = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    const email = `e2e-t1297-${run}@bloommd.local`;
    const agentName = `coder-${run}`;
    const teamName = `Team T1297 ${run}`;
    const wanted = "Recherche/Quellen";
    const reason = `Quellen sammeln ${run}`;

    const from = clientAddressHeaders();
    const signup = await request.post("/api/auth/signup", { headers: { Origin: API_ORIGIN, ...from }, form: { name: "T1297 Owner", email, password: PASSWORD, acceptTerms: "1", next: "/app", website: "", formStartedAt: String(Date.now() - 2_000) }, maxRedirects: 0 });
    expect(signup.status()).toBe(303);
    expect(signup.headers().location ?? "", "Signup-Weiterleitung").not.toContain("error");
    await expect.poll(() => latestLink(email, "/api/auth/verify-email"), { message: `Bestätigungsmail an ${email}`, timeout: 15_000 }).not.toBeNull();
    await page.route("**/api/auth/verify-email*", (route) => route.continue({ headers: { ...route.request().headers(), ...from } }));
    await page.goto((await latestLink(email, "/api/auth/verify-email"))!);

    await page.addInitScript(() => window.localStorage.setItem("bloommd_onboarding_seen", "1"));
    await login(page, email);
    const owner = page.request;
    const agentApi: APIRequestContext = await playwrightRequest.newContext({ baseURL: API_ORIGIN });
    let tokenId = "";
    try {
      const created = await owner.post("/api/workspaces", { ...json, data: { name: teamName } });
      expect(created.status(), await created.text()).toBe(201);
      const workspaceId = ((await created.json()) as { workspace: { id: string } }).workspace.id;
      const issued = await owner.post("/api/account/access-tokens", { ...json, data: { name: `T1297 ${run}`, agentName, scope: "write", workspaceIds: [workspaceId], expiresInDays: 1 } });
      expect(issued.status(), await issued.text()).toBe(201);
      const issuedBody = (await issued.json()) as { id: string; token: string };
      tokenId = issuedBody.id;
      // Eigene Regeln: Arbeit propose, Privat ausdrücklich kein; sonst der Standard kein.
      const rights = await owner.put(`/api/workspaces/${workspaceId}/agent-rights`, { ...json, data: { tokenId, access: "kein", areas: { Arbeit: "propose", Privat: "kein" } } });
      expect(rights.status(), await rights.text()).toBe(200);
      const paired = await owner.post(`/api/workspaces/${workspaceId}/agents`, { ...json, data: { provider: "openclaw", displayName: `OpenClaw ${run}` } });
      expect(paired.status(), await paired.text()).toBe(201);

      const agentHeaders = { Authorization: `Bearer ${issuedBody.token}`, "X-BloomMD-Workspace-ID": workspaceId, "Content-Type": "application/json" };
      const create = (filename: string) => agentApi.post("/api/mindmaps", { headers: agentHeaders, data: { filename, markdown: "# Idee\n\n## Punkt\n" } });
      const rightsOf = async () => ((await (await owner.get(`/api/workspaces/${workspaceId}/agent-rights`)).json()) as { tokens: Array<{ tokenId: string; rights: unknown }> }).tokens.find((token) => token.tokenId === tokenId)!.rights;

      // Der Owner legt Karten an: in „Privat“ (für den Agenten ausdrückliches kein) und in „Fremd“ (für ihn ohne Regel).
      const ownerHeaders = { ...json.headers, "X-BloomMD-Workspace-ID": workspaceId };
      const ownerCard = async (filename: string) => {
        const made = await owner.post("/api/mindmaps", { headers: ownerHeaders, data: { filename, markdown: "# Karte des Owners\n\n## Geheimes Detail\n" } });
        expect(made.status(), await made.text()).toBe(201);
      };
      const probe = async (filename: string) => {
        const answer = await create(filename);
        return { status: answer.status(), text: await answer.text() };
      };

      // K1: Unterbereich „Recherche/Quellen“ ohne eigene Regel: 404 AREA_UNKNOWN, Meldung nennt den Bereich, allowedAreas = genau die eigenen Bereiche ≠ kein.
      const unknown = await create(`${wanted}/Idee.md`);
      expect(unknown.status()).toBe(404);
      const unknownBody = (await unknown.json()) as { code: string; error: string; allowedAreas: unknown };
      expect(unknownBody.code).toBe("AREA_UNKNOWN");
      expect(unknownBody.error).toContain(wanted);
      expect(unknownBody.error).toContain("bloommd_propose_area");
      expect(unknownBody.allowedAreas).toEqual([{ area: "Arbeit", access: "propose" }]);

      // K2: ausdrückliches kein in „Privat“: 403 AGENT_NO_ACCESS, ohne den Bereich zu nennen, und gleich mit und ohne Karten des Owners dort.
      const deniedEmpty = await probe("Privat/Idee.md");
      expect(deniedEmpty.status).toBe(403);
      expect(JSON.parse(deniedEmpty.text)).toEqual({ error: `The agent "${agentName}" has no access to this area.`, code: "AGENT_NO_ACCESS", allowedAreas: [{ area: "Arbeit", access: "propose" }] });
      expect(deniedEmpty.text).not.toContain("Privat");
      await ownerCard("Privat/Geheime Karte.md");
      const deniedFree = await probe("Privat/Idee.md");
      const deniedTaken = await probe("Privat/Geheime Karte.md");
      expect(deniedFree, "K2: 403 mit Owner-Karten in Privat, freier Name").toEqual(deniedEmpty);
      expect(deniedTaken, "K2: 403 mit Owner-Karten in Privat, vergebener Name").toEqual(deniedEmpty);
      expect(deniedTaken.text).not.toContain("Geheime Karte");

      // K3: Bereich „Fremd“ ohne Regel, mit Karten des Owners: dieselbe 404 wie im leeren Bereich „Leer“, ohne Hinweis auf die Karten.
      const noRuleEmpty = await probe("Leer/Idee.md");
      await ownerCard("Fremd/Vorhandene Karte.md");
      const noRuleFree = await probe("Fremd/Idee.md");
      const noRuleTaken = await probe("Fremd/Vorhandene Karte.md");
      expect(noRuleEmpty.status, "K3: leerer Bereich").toBe(404);
      expect(noRuleFree.status, "K3: Bereich mit Owner-Karten, freier Name").toBe(404);
      expect(noRuleTaken.status, "K3: Bereich mit Owner-Karten, vergebener Name").toBe(404);
      // Gleich bis auf den Namen des Bereichs, den die Meldung nennt.
      const same = (answer: { text: string }, area: string) => answer.text.replaceAll(area, "<Bereich>");
      expect(same(noRuleFree, "Fremd"), "K3: gleiche Antwort wie im leeren Bereich").toBe(same(noRuleEmpty, "Leer"));
      expect(same(noRuleTaken, "Fremd"), "K3: gleiche Antwort bei vergebenem Namen").toBe(same(noRuleEmpty, "Leer"));
      expect(noRuleTaken.text).not.toContain("Vorhandene Karte");
      expect(JSON.parse(noRuleTaken.text)).toMatchObject({ code: "AREA_UNKNOWN", allowedAreas: [{ area: "Arbeit", access: "propose" }] });

      // K4: bloommd_propose_area: der Besitzer sieht die Anfrage mit Agent, Bereich, Begründung und Recht, die Rechte bleiben.
      const before = await rightsOf();
      for (const [area, access] of [[wanted, "propose"], ["Archiv", "read"]] as const) {
        const asked = await agentApi.post("/api/mindmaps/agent-access/area-request", { headers: agentHeaders, data: { area, reason: area === wanted ? reason : "Ablage", access } });
        expect(asked.status(), await asked.text()).toBe(201);
      }
      expect(await rightsOf()).toEqual(before);
      const dialog = await openAgentDialog(page, teamName);
      const requests = dialog.getByTestId("agent-area-request");
      await expect(requests).toHaveCount(2);
      const request1 = requests.filter({ hasText: wanted });
      await expect(request1.getByTestId("agent-proposal-agent")).toHaveText(agentName);
      await expect(request1).toContainText(reason);
      await expect(request1.getByTestId("agent-proposal-area")).toHaveText(wanted);
      await expect(request1.getByTestId("agent-proposal-requested")).toHaveText("Vorschlagen");
      expect((await create(`${wanted}/Idee.md`)).status(), "vor dem Annehmen weiter 404").toBe(404);

      // K5: Annehmen mit anderem Recht (write): der Agent kann dort anlegen; Dateiname ohne doppeltes Präfix.
      await request1.getByTestId("agent-area-request-access").selectOption("write");
      await request1.getByTestId("agent-proposal-approve").click();
      await expect(requests).toHaveCount(1);
      expect(await rightsOf()).toEqual({ access: "kein", areas: { Arbeit: "propose", Privat: "kein", [wanted]: "write" } });
      const written = await create(`${wanted}/Idee.md`);
      expect(written.status(), await written.text()).toBe(201);
      const prefixed = await create(`${wanted}/Recherche › Quellen – Plan.md`);
      expect(prefixed.status(), await prefixed.text()).toBe(201);
      expect(((await prefixed.json()) as { filePath: string }).filePath).toBe("Recherche › Quellen – Plan.md");

      // K5: Ablehnen: der Bereich bleibt unbekannt (404).
      const request2 = dialog.getByTestId("agent-area-request").filter({ hasText: "Archiv" });
      await request2.getByTestId("agent-proposal-reject").click();
      await request2.getByRole("button", { name: "Ablehnen bestätigen" }).click();
      await expect(dialog.getByTestId("agent-area-request")).toHaveCount(0);
      const archive = await create("Archiv/Idee.md");
      expect(archive.status()).toBe(404);
      expect(((await archive.json()) as { code: string }).code).toBe("AREA_UNKNOWN");
      expect((await rightsOf() as { areas: Record<string, string> }).areas).not.toHaveProperty("Archiv");
      // Aufräumen als Teil der Prüfung: Das widerrufene Token wird abgelehnt (401), danach wird das Konto samt Workspace und Karten gelöscht.
      const revoked = await owner.delete("/api/account/access-tokens", { ...json, data: { tokenId }, timeout: 20_000 });
      expect(revoked.status(), "Token widerrufen").toBeLessThan(300);
      tokenId = "";
      expect((await create("Arbeit/Nach dem Widerruf.md")).status(), "Token nach dem Widerruf").toBe(401);
    } finally {
      await agentApi.dispose().catch(() => undefined);
      if (tokenId) await owner.delete("/api/account/access-tokens", { ...json, data: { tokenId }, timeout: 20_000 }).catch(() => undefined);
      const removed = await owner.post("/api/account/delete", { headers: { Origin: API_ORIGIN }, form: { confirmation: email, password: PASSWORD }, maxRedirects: 0, timeout: 20_000 }).catch(() => undefined);
      expect.soft(decodeURIComponent(removed?.headers().location ?? ""), `Aufräumen: Konto gelöscht (Status ${removed?.status() ?? "keine Antwort"}; Limit: 5 Löschungen je Stunde und IP)`).toContain("account=deleted");
    }
  });
});
