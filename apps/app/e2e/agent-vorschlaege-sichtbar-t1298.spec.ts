/**
 * Ticket #1298 — eigene offene Vorschläge für den Agenten sichtbar, Owner-Badge und Sammelfreigabe. Alle Fälle tragen @t1298.
 *
 * Kriterien des Tickets und wo sie hier belegt sind (ein Fall, eine Cloud-Sitzung, Schritte K1 bis K8):
 *  K1 Agent A schlägt eine Karte vor (202); die Suche (`bloommd_search`, MCP gegen die Cloud) findet sie sofort, markiert „nicht freigegeben“.
 *  K2 Agent A sieht den Vorschlag in der Liste (REST und `bloommd_overview`) und kann ihn lesen (REST und `bloommd_get_map`), mit derselben Marke.
 *  K3 Agent A legt eine zweite Karte mit Verweis (Relation) auf den offenen Vorschlag an; das wird angenommen, ein Verweis ins Leere nicht.
 *  K4 Agent A listet seine eigenen offenen Vorschläge (`bloommd_my_proposals`, `GET /api/mindmaps/agent-access/proposals`).
 *  K5 Agent B (anderes Token, gleicher Bereich, Leserecht) findet den Vorschlag von A weder in Suche noch Liste, liest ihn nicht (404) und listet nichts.
 *  K6 Der Owner sieht das Badge mit der richtigen Zahl am Bot-Button und bei „Agenten verwalten“ im Team-Panel (Agent dafür gekoppelt); nach Freigabe oder Ablehnung sinkt sie, bei 0 gibt es kein Badge.
 *  K7 Der Owner wählt mehrere Vorschläge aus, sieht die Vorschau (mit Outline) und gibt gesammelt frei; danach sind sie für A normal sichtbar, ohne Marke.
 *  K8 Gesammeltes Ablehnen genauso; abgelehnte Vorschläge sieht auch A nicht mehr als offen.
 *
 * Läuft wie die anderen Cloud-Fälle mit eigener App und Postgres (`bun run test:e2e:agent-gate`, `playwright.agent-gate-t599.config.ts`).
 * Alle Testdaten entstehen über die API und werden am Ende entfernt (Tokens widerrufen, Konto gelöscht; Workspace und Karten gehen mit).
 */
import { expect, request as playwrightRequest, test, type APIRequestContext, type Page } from "@playwright/test";
import { spawnSync } from "node:child_process";
import { latestLink } from "./fixtures/mail-outbox";
import { clientAddressHeaders } from "./fixtures/client-address";
import { WIKI_CLI } from "./learnings-w0-paths";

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

async function selectTeam(page: Page, teamName: string) {
  await page.reload();
  await expect(page.locator("#mindmap-canvas")).toBeVisible();
  await page.getByTestId("workspace-manager-toggle").click();
  await page.getByRole("button", { name: teamName }).first().click();
  await expect(page.getByTestId("open-workspace-agent")).toBeVisible();
}

/**
 * Das Badge bei „Agenten verwalten“ im Team-Panel: Zahl der offenen Vorschläge, bei 0 keins.
 * Öffnet das Panel, falls es zu ist, prüft und schließt es wieder.
 */
async function expectManageBadge(page: Page, expected: string | null) {
  const row = page.getByTestId("workspace-agent-member").first();
  if (!(await row.isVisible())) await page.getByTestId("workspace-manager-toggle").click();
  await expect(row).toBeVisible();
  await expect(row.getByText("Agenten verwalten")).toBeVisible();
  const badge = row.getByTestId("manage-agents-proposals-badge");
  if (expected === null) await expect(badge).toHaveCount(0);
  else await expect(badge).toHaveText(expected);
  await page.getByTestId("workspace-manager-toggle").click();
  await expect(row).toBeHidden();
}

/** Schließt das Agenten-Panel (nicht den Tab einer Karte: dessen Knopf heißt „Tab schließen“). */
async function closePanel(page: Page) {
  const dialog = page.getByRole("dialog", { name: "Agenten verwalten" });
  await dialog.getByRole("button", { name: "Schließen", exact: true }).click();
  await expect(dialog).toBeHidden();
}

/** Ein Werkzeug des MCP-Servers gegen die Cloud, mit dem Token des Agenten. */
function mcp(token: string, workspaceId: string, name: string, args: Record<string, unknown> = {}): { isError: boolean; text: string } {
  const lines = [
    { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "t1298", version: "1" } } },
    { jsonrpc: "2.0", method: "notifications/initialized" },
    { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name, arguments: { ...args, target: "cloud" } } },
  ].map((line) => JSON.stringify(line)).join("\n");
  const run = spawnSync("bun", [WIKI_CLI, "agent", "mcp", "--cloud", API_ORIGIN, "--workspace", workspaceId, "--name", "T1298"], { encoding: "utf8", input: `${lines}\n`, timeout: 60_000, env: { ...process.env, BLOOMMD_TOKEN: token } });
  const answer = run.stdout.split("\n").filter(Boolean).map((line) => JSON.parse(line) as { id?: number; result?: { isError?: boolean; content: Array<{ text: string }> } }).find((message) => message.id === 2);
  expect(answer, run.stdout + run.stderr).toBeDefined();
  return { isError: answer!.result!.isError ?? false, text: answer!.result!.content[0]?.text ?? "" };
}

const card = (word: string, section: string) => `# ${word} Quelle\n\n## ${section}\n\nText zur ${word}-Quelle\n`;

test.describe("Eigene offene Vorschläge sichtbar, Badge, Sammelfreigabe (Cloud)", () => {
  test("@t1298 A findet, liest, verlinkt und listet eigene Vorschläge; B sieht sie nicht; Owner: Badge, Vorschau, Sammelfreigabe und -ablehnung", async ({ page, request }) => {
    const run = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    const email = `e2e-t1298-${run}@bloommd.local`;
    const teamName = `Team T1298 ${run}`;
    const word = `Quarkstrudel${run}`;

    const from = clientAddressHeaders();
    const signup = await request.post("/api/auth/signup", { headers: { Origin: API_ORIGIN, ...from }, form: { name: "T1298 Owner", email, password: PASSWORD, acceptTerms: "1", next: "/app", website: "", formStartedAt: String(Date.now() - 2_000) }, maxRedirects: 0 });
    expect(signup.status()).toBe(303);
    expect(signup.headers().location ?? "", "Signup-Weiterleitung").not.toContain("error");
    await expect.poll(() => latestLink(email, "/api/auth/verify-email"), { message: `Bestätigungsmail an ${email}`, timeout: 15_000 }).not.toBeNull();
    await page.route("**/api/auth/verify-email*", (route) => route.continue({ headers: { ...route.request().headers(), ...from } }));
    await page.goto((await latestLink(email, "/api/auth/verify-email"))!);

    await page.addInitScript(() => window.localStorage.setItem("bloommd_onboarding_seen", "1"));
    await login(page, email);
    const owner = page.request;
    const agentApi: APIRequestContext = await playwrightRequest.newContext({ baseURL: API_ORIGIN });
    const tokenIds: string[] = [];
    try {
      const created = await owner.post("/api/workspaces", { ...json, data: { name: teamName } });
      expect(created.status(), await created.text()).toBe(201);
      const workspaceId = ((await created.json()) as { workspace: { id: string } }).workspace.id;
      // „Agenten verwalten“ im Team-Panel gibt es erst, wenn ein Agent im Team gekoppelt ist.
      const paired = await owner.post(`/api/workspaces/${workspaceId}/agents`, { headers: { ...json.headers, ...from }, data: { provider: "openclaw", displayName: `OpenClaw ${run}` } });
      expect(paired.status(), await paired.text()).toBe(201);
      const issue = async (label: string, areas: Record<string, "read" | "propose" | "write">) => {
        // Eigene Client-Adresse je Token: Der Zähler von access-token-create (10 je Stunde und IP) wird sonst mit allen Specs des Jobs auf localhost geteilt (429 bei @t743).
        const issued = await owner.post("/api/account/access-tokens", { headers: { ...json.headers, ...clientAddressHeaders() }, data: { name: `T1298 ${label} ${run}`, agentName: `agent-${label}-${run}`, scope: "write", workspaceIds: [workspaceId], expiresInDays: 1 } });
        expect(issued.status(), await issued.text()).toBe(201);
        const body = (await issued.json()) as { id: string; token: string };
        tokenIds.push(body.id);
        const rights = await owner.put(`/api/workspaces/${workspaceId}/agent-rights`, { ...json, data: { tokenId: body.id, access: "kein", areas } });
        expect(rights.status(), await rights.text()).toBe(200);
        return body.token;
      };
      const tokenA = await issue("a", { Wiki: "propose" });
      // B hat im selben Bereich das Leserecht: Es darf Freigegebenes lesen, aber nie die Vorschläge von A.
      const tokenB = await issue("b", { Wiki: "read" });
      const headers = (token: string) => ({ Authorization: `Bearer ${token}`, "X-BloomMD-Workspace-ID": workspaceId, "Content-Type": "application/json" });
      const ownerHeaders = { ...json.headers, "X-BloomMD-Workspace-ID": workspaceId };
      const propose = async (filename: string, markdown: string) => {
        const answer = await agentApi.post("/api/mindmaps", { headers: headers(tokenA), data: { filename, markdown } });
        expect(answer.status(), await answer.text()).toBe(202);
        const body = (await answer.json()) as { mode: string; proposalId: string; filename: string };
        expect(body.mode).toBe("proposed");
        return body;
      };
      const list = async (token: string) => ((await (await agentApi.get("/api/mindmaps", { headers: headers(token) })).json()) as { files: Array<{ filename: string; proposed?: boolean }> }).files;
      const own = async (token: string) => ((await (await agentApi.get("/api/mindmaps/agent-access/proposals", { headers: headers(token) })).json()) as { proposals: Array<{ id: string; filename: string; proposed: boolean }> }).proposals;

      // Der Owner hat eine freigegebene Karte im Bereich; sie trägt nie eine Marke.
      const released = await owner.post("/api/mindmaps", { headers: ownerHeaders, data: { filename: "Wiki/Alt.md", markdown: "# Alt\n\n## Altes Wissen\n" } });
      expect(released.status(), await released.text()).toBe(201);

      // K1: A schlägt vor (202), die Suche findet es sofort, markiert.
      const first = await propose("Wiki/Quelle.md", card(word, "Abschnitt Eins"));
      const search = mcp(tokenA, workspaceId, "bloommd_search", { query: word });
      expect(search.isError, search.text).toBe(false);
      const hits = (JSON.parse(search.text) as { hits: Array<{ path: string; proposed?: boolean; notice?: string }> }).hits;
      expect(hits.length, "K1: Treffer für das Wort aus dem Vorschlag").toBeGreaterThan(0);
      expect(hits.every((hit) => hit.path === first.filename && hit.proposed === true && /nicht freigegeben/.test(hit.notice ?? ""))).toBe(true);

      // K2: Liste und Lesen, jeweils mit derselben Marke; die freigegebene Karte hat keine.
      const files = await list(tokenA);
      expect(files.find((file) => file.filename === first.filename), "K2: Liste (REST)").toMatchObject({ proposed: true });
      expect(files.find((file) => file.filename.includes("Alt"))).not.toHaveProperty("proposed");
      const overview = mcp(tokenA, workspaceId, "bloommd_overview");
      expect(JSON.stringify((JSON.parse(overview.text) as { maps: unknown[] }).maps)).toContain(first.filename);
      const read = await agentApi.get(`/api/mindmaps/${encodeURIComponent(first.filename)}`, { headers: headers(tokenA) });
      expect(read.status(), "K2: Lesen (REST)").toBe(200);
      expect(await read.json()).toMatchObject({ proposed: true, proposalId: first.proposalId });
      const getMap = mcp(tokenA, workspaceId, "bloommd_get_map", { path: first.filename });
      expect(JSON.parse(getMap.text)).toMatchObject({ path: first.filename, proposed: true });

      // K3: zweite Karte mit Verweis auf den offenen Vorschlag wird angenommen (als Vorschlag, 202 → proposalId); ein Verweis ins Leere nicht.
      const sectionId = (JSON.parse(getMap.text) as { nodes: Array<{ id: string; title: string }> }).nodes.find((node) => node.title === "Abschnitt Eins")!.id;
      const linked = mcp(tokenA, workspaceId, "bloommd_create_map", { area: "Wiki", title: `Karte mit Verweis ${run}`, nodes: [{ title: "Aussage", relations: [{ target: `${first.filename}#${sectionId}` }] }] });
      expect(linked.isError, linked.text).toBe(false);
      expect(JSON.parse(linked.text)).toMatchObject({ proposalId: expect.any(String) });
      const broken = mcp(tokenA, workspaceId, "bloommd_create_map", { area: "Wiki", title: `Karte ins Leere ${run}`, nodes: [{ title: "Aussage", relations: [{ target: "Wiki – Gibt es nicht.md#abc123" }] }] });
      expect(broken.isError, "K3: Verweis ins Leere bleibt abgelehnt").toBe(true);

      // K4: A listet die eigenen offenen Vorschläge.
      const mine = mcp(tokenA, workspaceId, "bloommd_my_proposals");
      expect(mine.isError, mine.text).toBe(false);
      expect(mine.text).toContain(first.filename);
      expect((await own(tokenA)).map((entry) => entry.filename)).toEqual(expect.arrayContaining([first.filename]));
      expect((await own(tokenA)).every((entry) => entry.proposed === true)).toBe(true);
      const ownerList = await owner.get(`/api/workspaces/${workspaceId}/agent-token-proposals?status=pending`, { headers: ownerHeaders });
      expect(ownerList.status(), "Liste des Owners bleibt").toBe(200);
      expect((await agentApi.get(`/api/workspaces/${workspaceId}/agent-token-proposals?status=pending`, { headers: headers(tokenA) })).status(), "Owner-Liste ist für Agenten gesperrt (wie jede Owner-Route: 401)").toBe(401);

      // K5: B (anderes Token, gleicher Bereich) sieht nichts von A.
      expect((await list(tokenB)).map((file) => file.filename), "K5: Liste von B").toEqual([expect.stringContaining("Alt")]);
      const foreign = await agentApi.get(`/api/mindmaps/${encodeURIComponent(first.filename)}`, { headers: headers(tokenB) });
      expect(foreign.status(), "K5: Lesen durch B").toBe(404);
      const foreignSearch = mcp(tokenB, workspaceId, "bloommd_search", { query: word });
      expect((JSON.parse(foreignSearch.text) as { hits: unknown[] }).hits, "K5: Suche von B").toEqual([]);
      expect(mcp(tokenB, workspaceId, "bloommd_get_map", { path: first.filename }).isError, "K5: get_map von B").toBe(true);
      expect(await own(tokenB), "K5: eigene Liste von B").toEqual([]);

      // Weitere Vorschläge für die Sammelaktionen: insgesamt 5 offene (Quelle, Karte mit Verweis, drei weitere).
      const extra = [await propose("Wiki/Sammel Eins.md", card(word, "Eins")), await propose("Wiki/Sammel Zwei.md", card(word, "Zwei")), await propose("Wiki/Sammel Drei.md", card(word, "Drei"))];
      expect((await own(tokenA)).length).toBe(5);

      // K6: Badge mit der richtigen Zahl; Einzelfreigabe senkt sie.
      await selectTeam(page, teamName);
      const badge = page.getByTestId("open-proposals-badge");
      await expect(badge).toHaveText("5");
      await expectManageBadge(page, "5");
      await page.getByTestId("open-workspace-agent").click();
      const access = page.getByTestId("agent-token-access");
      await expect(access).toBeVisible();
      const proposalRow = (filename: string) => access.getByTestId("agent-token-proposal").filter({ hasText: filename });
      await expect(access.getByTestId("agent-token-proposal")).toHaveCount(5);
      await proposalRow(first.filename).getByTestId("agent-proposal-approve").click();
      await expect(access.getByTestId("agent-token-proposal")).toHaveCount(4);
      await closePanel(page);
      await expect(badge).toHaveText("4");
      await expectManageBadge(page, "4");

      // K7: mehrere auswählen → Vorschau mit Outline → gesammelt freigeben. Danach normal sichtbar, ohne Marke.
      await page.getByTestId("open-workspace-agent").click();
      await expect(access).toBeVisible();
      await proposalRow(extra[0]!.filename).getByTestId("agent-proposal-select").check();
      await proposalRow(extra[1]!.filename).getByTestId("agent-proposal-select").check();
      await expect(access.getByTestId("agent-batch-count")).toHaveText("2 ausgewählt");
      await access.getByTestId("agent-batch-approve").click();
      const preview = access.getByTestId("agent-batch-preview");
      await expect(preview).toBeVisible();
      await expect(preview.getByTestId("agent-batch-preview-item")).toHaveCount(2);
      // Die Vorschau zeigt je Vorschlag die Outline aus der Liste des Owners (die Reihenfolge ist die der Liste).
      await expect(preview.getByTestId("agent-batch-preview-outline")).toHaveCount(2);
      await expect(preview).toContainText("Eins");
      await expect(preview).toContainText("Zwei");
      // Vor der Bestätigung ist nichts passiert: beide sind weiter offen und für A markiert.
      expect((await own(tokenA)).length).toBe(4);
      await preview.getByTestId("agent-batch-confirm").click();
      await expect(access.getByTestId("agent-batch-result")).toContainText("2 erledigt");
      await expect(access.getByTestId("agent-token-proposal")).toHaveCount(2);
      const afterApprove = await list(tokenA);
      for (const entry of [extra[0]!, extra[1]!]) {
        expect(afterApprove.find((file) => file.filename === entry.filename), `K7: ${entry.filename} frei`).toBeDefined();
        expect(afterApprove.find((file) => file.filename === entry.filename)).not.toHaveProperty("proposed");
        const normal = await agentApi.get(`/api/mindmaps/${encodeURIComponent(entry.filename)}`, { headers: headers(tokenA) });
        expect(normal.status()).toBe(200);
        expect(await normal.json()).not.toHaveProperty("proposed");
      }
      // Auch B (Leserecht) sieht die freigegebenen Karten jetzt.
      expect((await list(tokenB)).map((file) => file.filename)).toEqual(expect.arrayContaining([extra[0]!.filename, extra[1]!.filename]));

      // K8: alle auswählen → Vorschau → gesammelt ablehnen; A sieht die abgelehnten nicht mehr als offen, das Badge verschwindet bei 0.
      await access.getByTestId("agent-proposal-select-all").check();
      await expect(access.getByTestId("agent-batch-count")).toHaveText("2 ausgewählt");
      await access.getByTestId("agent-batch-reject").click();
      await expect(access.getByTestId("agent-batch-preview")).toBeVisible();
      await expect(access.getByTestId("agent-batch-preview-item")).toHaveCount(2);
      await access.getByTestId("agent-batch-confirm").click();
      await expect(access.getByTestId("agent-batch-result")).toContainText("2 erledigt");
      await expect(access.getByTestId("agent-token-proposal")).toHaveCount(0);
      expect(await own(tokenA), "K8: A hat keine offenen Vorschläge mehr").toEqual([]);
      const names = (await list(tokenA)).map((file) => file.filename);
      expect(names).not.toContain(extra[2]!.filename);
      expect((await agentApi.get(`/api/mindmaps/${encodeURIComponent(extra[2]!.filename)}`, { headers: headers(tokenA) })).status(), "K8: abgelehnte Karte nicht lesbar").toBe(404);
      await closePanel(page);
      await expect(badge).toHaveCount(0);
      await expectManageBadge(page, null);

      // Aufräumen als Teil der Prüfung.
      for (const tokenId of tokenIds.splice(0)) {
        const revoked = await owner.delete("/api/account/access-tokens", { ...json, data: { tokenId }, timeout: 20_000 });
        expect(revoked.status(), "Token widerrufen").toBeLessThan(300);
      }
    } finally {
      await agentApi.dispose().catch(() => undefined);
      for (const tokenId of tokenIds) await owner.delete("/api/account/access-tokens", { ...json, data: { tokenId }, timeout: 20_000 }).catch(() => undefined);
      // Mit der eigenen Client-Adresse des Kontos: Die Löschung ist je Stunde und Adresse begrenzt (5), und die Spec-Gruppe löscht schon viele Konten von localhost aus.
      const removed = await owner.post("/api/account/delete", { headers: { Origin: API_ORIGIN, ...from }, form: { confirmation: email, password: PASSWORD }, maxRedirects: 0, timeout: 20_000 }).catch(() => undefined);
      expect.soft(decodeURIComponent(removed?.headers().location ?? ""), `Aufräumen: Konto gelöscht (Status ${removed?.status() ?? "keine Antwort"}; Limit: 5 Löschungen je Stunde und IP)`).toContain("account=deleted");
    }
  });
});
