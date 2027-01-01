/**
 * Ticket #1310 — eine Karte mit gleichem Namen erneut anlegen. Alle Fälle tragen @t1310.
 *
 * Cloud, braucht ein echtes Konto (Bestätigungsmail über die Mail-Outbox). Läuft wie #1297 lokal und in der CI mit eigener App und Postgres
 * (`bun run test:e2e:agent-gate`, `playwright.agent-gate-t599.config.ts`, CI-Job `e2e-agent-gate`) und gegen die Auth-Instanz
 * (`PLAYWRIGHT_BASE_URL=… PLAYWRIGHT_MAIL_OUTBOX=… bun run test:e2e:testsystem-auth --grep @t1310`, `playwright.testsystem-auth.config.ts`,
 * Mail-Outbox per HTTP). Am Testsystem mit Auth-Bypass nicht lauffähig (Sitzungs-ID = E-Mail-Adresse, kein Workspace, kein Token).
 * Ein Agent-Token mit write in „A“ legt `A/Titel.md` an (201) und noch einmal (409 `MAP_EXISTS`, `filePath` der vorhandenen Karte),
 * ebenso in anderer Schreibweise (`a/titel.md`); im Bereich bleibt genau eine Karte „Titel“. Mit propose in „B“ gibt es beim zweiten
 * Anlegen 409 statt eines Vorschlags. Der angemeldete Mensch bekommt wie bisher die Kopie mit Suffix.
 * Alle Testdaten entstehen über die API und werden am Ende entfernt (Token widerrufen, Konto gelöscht; Workspace und Karten gehen mit).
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

test.describe("Karte mit gleichem Namen erneut anlegen (Cloud)", () => {
  test("@t1310 Agent: zweimal dieselbe Karte → 201, dann 409 MAP_EXISTS (auch andere Schreibweise, auch bei propose); Mensch bekommt weiter die Kopie mit Suffix", async ({ page, request }) => {
    const run = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    const email = `e2e-t1310-${run}@bloommd.local`;
    const agentName = `coder-${run}`;
    const teamName = `Team T1310 ${run}`;

    const from = clientAddressHeaders();
    const signup = await request.post("/api/auth/signup", { headers: { Origin: API_ORIGIN, ...from }, form: { name: "T1310 Owner", email, password: PASSWORD, acceptTerms: "1", next: "/app", website: "", formStartedAt: String(Date.now() - 2_000) }, maxRedirects: 0 });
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
      const issued = await owner.post("/api/account/access-tokens", { ...json, data: { name: `T1310 ${run}`, agentName, scope: "write", workspaceIds: [workspaceId], expiresInDays: 1 } });
      expect(issued.status(), await issued.text()).toBe(201);
      const issuedBody = (await issued.json()) as { id: string; token: string };
      tokenId = issuedBody.id;
      const rights = await owner.put(`/api/workspaces/${workspaceId}/agent-rights`, { ...json, data: { tokenId, access: "kein", areas: { A: "write", B: "propose" } } });
      expect(rights.status(), await rights.text()).toBe(200);
      const paired = await owner.post(`/api/workspaces/${workspaceId}/agents`, { ...json, data: { provider: "openclaw", displayName: `OpenClaw ${run}` } });
      expect(paired.status(), await paired.text()).toBe(201);

      const agentHeaders = { Authorization: `Bearer ${issuedBody.token}`, "X-BloomMD-Workspace-ID": workspaceId, "Content-Type": "application/json" };
      const ownerHeaders = { ...json.headers, "X-BloomMD-Workspace-ID": workspaceId };
      const markdown = "# Titel\n\n## Punkt\n";
      const agentCreate = (filename: string) => agentApi.post("/api/mindmaps", { headers: agentHeaders, data: { filename, markdown } });
      const filesOf = async (prefix: string) => {
        const listed = await owner.get("/api/mindmaps", { headers: ownerHeaders });
        expect(listed.status()).toBe(200);
        return ((await listed.json()) as { files: Array<{ filename: string }> }).files.map((file) => file.filename).filter((name) => name.toLowerCase().startsWith(prefix.toLowerCase()));
      };

      // write in A: erstes Anlegen 201, zweites 409 MAP_EXISTS mit der vorhandenen Karte, auch in anderer Schreibweise.
      const first = await agentCreate("A/Titel.md");
      expect(first.status(), await first.text()).toBe(201);
      expect(((await first.json()) as { filePath: string }).filePath).toBe("A – Titel.md");
      for (const name of ["A/Titel.md", "a/titel.md"]) {
        const again = await agentCreate(name);
        expect(again.status(), `Anlegen von ${name}`).toBe(409);
        expect(await again.json()).toMatchObject({ code: "MAP_EXISTS", filePath: "A – Titel.md" });
      }
      expect(await filesOf("A – Titel"), "genau eine Karte „Titel“ in A, keine Kopie mit Suffix").toEqual(["A – Titel.md"]);

      // propose in B: der Owner legt die Karte an, der Agent bekommt 409 und keinen Vorschlag (202).
      const ownerMap = await owner.post("/api/mindmaps", { headers: ownerHeaders, data: { filename: "B/Plan.md", markdown: "# Plan\n" } });
      expect(ownerMap.status(), await ownerMap.text()).toBe(201);
      const proposed = await agentCreate("B/Plan.md");
      expect(proposed.status(), "propose: zweites Anlegen").toBe(409);
      expect(await proposed.json()).toMatchObject({ code: "MAP_EXISTS", filePath: "B – Plan.md" });

      // Der angemeldete Mensch bekommt wie bisher die Kopie mit Suffix, keinen Fehler.
      const copy = await owner.post("/api/mindmaps", { headers: ownerHeaders, data: { filename: "A/Titel.md", markdown } });
      expect(copy.status(), await copy.text()).toBe(201);
      expect(((await copy.json()) as { filePath: string }).filePath).toMatch(/^A – Titel-[0-9a-f]{8}\.md$/);

      const revoked = await owner.delete("/api/account/access-tokens", { ...json, data: { tokenId }, timeout: 20_000 });
      expect(revoked.status(), await revoked.text()).toBe(200);
      tokenId = "";
    } finally {
      await agentApi.dispose().catch(() => undefined);
      if (tokenId) await owner.delete("/api/account/access-tokens", { ...json, data: { tokenId }, timeout: 20_000 }).catch(() => undefined);
      const removed = await owner.post("/api/account/delete", { headers: { Origin: API_ORIGIN }, form: { confirmation: email, password: PASSWORD }, maxRedirects: 0, timeout: 20_000 }).catch(() => undefined);
      expect.soft(decodeURIComponent(removed?.headers().location ?? ""), `Aufräumen: Konto gelöscht (Status ${removed?.status() ?? "keine Antwort"}; Limit: 5 Löschungen je Stunde und IP)`).toContain("account=deleted");
    }
  });
});
