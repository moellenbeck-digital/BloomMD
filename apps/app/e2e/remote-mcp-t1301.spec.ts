/**
 * Ticket #1301 — Remote-MCP: die Wissens-Werkzeuge als MCP-Server der Cloud (`POST <app>/mcp`, Streamable HTTP, zustandslos,
 * Agent-Token). Alle Fälle tragen @t1301.
 *
 * Läuft nicht gegen das Testsystem mit Auth-Bypass (kein Workspace, kein Agent-Token, keine Mail-Outbox), sondern
 * - mit eigener App und Postgres in der Suite `bun run test:e2e:agent-gate` (`playwright.agent-gate-t599.config.ts`, braucht eine migrierte
 *   Wegwerf-Datenbank und den Sync-Server; CI-Job `e2e-agent-gate`). Die Config setzt die Grenzwerte niedrig: `BLOOMMD_MCP_RATE_LIMIT=12`
 *   (Anfragen je Minute und Token) und `BLOOMMD_MCP_MAX_RESPONSE_BYTES=8000`; `BLOOMMD_MCP_SELF_URL` zeigt auf die App selbst.
 * - gegen die Auth-Instanz (`PLAYWRIGHT_BASE_URL=… PLAYWRIGHT_MAIL_OUTBOX=… bun run test:e2e:testsystem-auth --grep @t1301`,
 *   `playwright.testsystem-auth.config.ts`, Mail-Outbox per HTTP wie bei @t1297). Die Grenzwerte einer fremden Instanz kann der Test nicht
 *   lesen: Er nimmt sie aus `BLOOMMD_MCP_RATE_LIMIT` und `BLOOMMD_MCP_MAX_RESPONSE_BYTES` der Umgebung des Testlaufs (dieselben Werte, mit
 *   denen die Instanz gestartet wurde). Fehlt ein Wert, wird der Schritt, der ihn braucht (K6: 429, K7: Größenlimit), mit Begründung
 *   übersprungen (Schritt „… — übersprungen: …“ und Annotation im Bericht); alle anderen Schritte laufen.
 *
 * Konto, Workspaces und Tokens räumt `afterEach` immer weg, auch nach einem Fehler oder Zeitüberschreitung (eigener Kontext mit der
 * gespeicherten Sitzung, nicht die Fixtures des Tests).
 *
 * Ein Konto, ein Team-Workspace (und ein zweiter), vier Agent-Tokens mit Rechten je Bereich. Die Kriterien des Tickets stehen als
 * Schritte (`K1` … `K8`) in einem Fall, damit nur ein Konto angelegt und gelöscht wird (Limit: 5 Löschungen je Stunde und IP).
 * Der Agent ruft nur `POST /mcp` auf, kein Browser, keine Sitzung. Die Oberfläche prüft der tester.
 *
 * Ticket #1587 (@t1587 K1–K5, zweiter Fall in dieser Datei, eigenes Konto): `bloommd_update_map` mit `markdown` ersetzt die ganze Karte
 * (write), legt einen Vorschlag an (propose), meldet VERSION_CONFLICT bei veralteter `version` und lehnt `markdown` mit `nodes`,
 * Trust-Feldern oder ohne `version` ab. Gleicher Lauf wie @t1301 (`--grep @t1587`).
 *
 * Dritter Fall (@t1587 U1–U3, eigenes Konto): Oberfläche des Besitzers. U1 der propose-Vorschlag steht in „Agenten verwalten“ (Badge, Datei, Zusammenfassung
 * „Map replaced", Begründung, Gliederung), die Karte bleibt; U2 die Freigabe (API-Anfrage des Knopfs, nachdem die Seite verlassen ist: eine in der App offene Karte verweigert sie mit 409 SYNC_ROOM_ACTIVE) wendet ihn an; U3 write ersetzt sofort, nichts bleibt offen. Nicht geprüft:
 * die Karte als Zeichnung im Canvas (kein stabiler Selektor für Cloud-Karten in der Suite); ihren Inhalt liefert die API, aus der die App sie lädt.
 */
import { expect, request as playwrightRequest, test, type APIRequestContext, type APIResponse, type BrowserContext, type Page } from "@playwright/test";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { clientAddressHeaders } from "./fixtures/client-address";
import { latestLink } from "./fixtures/mail-outbox";
import { WIKI_CLI } from "./learnings-w0-paths";

const PASSWORD = "Testpass12345";
const API_ORIGIN = process.env.PLAYWRIGHT_BASE_URL ?? `http://localhost:${process.env.PLAYWRIGHT_AGENT_GATE_PORT ?? "3599"}`;

/** A limit of the instance under test from the environment of the run; null = unknown (unset or not a positive integer). */
function instanceLimit(name: string): number | null {
  const value = Number(process.env[name]?.trim());
  return Number.isInteger(value) && value >= 1 ? value : null;
}
const RATE_LIMIT = instanceLimit("BLOOMMD_MCP_RATE_LIMIT");
const MAX_RESPONSE_BYTES = instanceLimit("BLOOMMD_MCP_MAX_RESPONSE_BYTES");
// Bounds in which the steps can be driven: K6 sends up to 2 × limit + 1 calls; K7 seeds a map larger than the limit (and the small map must fit under it).
const RATE_LIMIT_MAX = 300;
const RESPONSE_BYTES_RANGE = { min: 2_000, max: 100_000 };
const DOC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../docs/REMOTE-MCP.md");

// Anmeldung und Registrierung zählen je Client-Adresse (Login: 10 je 15 Minuten). Die Suite teilt sich eine Adresse; weitere
// Konten dieser Suite stoßen sonst an die Grenze und lassen fremde Fälle scheitern. Der Testserver (`next dev`) wertet
// `X-Forwarded-For` aus, dieser Fall bekommt damit eine eigene Adresse (eine Produktionsinstanz ignoriert den Header).
const OWN_SOURCE = clientAddressHeaders();

// Was der Fall angelegt hat; `afterEach` räumt es weg, auch wenn der Test abbricht oder die Zeit überschreitet.
const created: { email: string; tokenIds: string[]; storageState: Awaited<ReturnType<BrowserContext["storageState"]>> | null } = { email: "", tokenIds: [], storageState: null };

const json = () => ({ headers: { Origin: API_ORIGIN, "Content-Type": "application/json" } });

async function login(page: Page, email: string) {
  const response = await page.request.post("/api/auth/login", { headers: { Origin: API_ORIGIN, ...OWN_SOURCE }, form: { email, password: PASSWORD, next: "/app" }, maxRedirects: 0 });
  expect(response.status(), "Login-Antwort").toBe(303);
  expect(decodeURIComponent(response.headers().location ?? ""), "Login-Weiterleitung").not.toContain("error");
}

async function selectTeam(page: Page, teamName: string) {
  await page.reload();
  await expect(page.locator("#mindmap-canvas")).toBeVisible();
  await page.getByTestId("workspace-manager-toggle").click();
  await page.getByRole("button", { name: teamName }).first().click();
  await expect(page.getByTestId("open-workspace-agent")).toBeVisible();
}

type Rpc = { jsonrpc: "2.0"; id?: number; method: string; params?: Record<string, unknown> };
const rpc = (method: string, params?: Record<string, unknown>, id = 1): Rpc => ({ jsonrpc: "2.0", id, method, ...(params ? { params } : {}) });
const call = (name: string, args: Record<string, unknown>, id = 1): Rpc => rpc("tools/call", { name, arguments: args }, id);

/** Ein Aufruf von `POST /mcp` ohne Sitzung des Browsers; `workspaceId` null = ohne Header. */
function mcp(request: APIRequestContext, token: string | null, workspaceId: string | null, body: Rpc | Rpc[] | string): Promise<APIResponse> {
  return request.post("/mcp", {
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(workspaceId ? { "X-BloomMD-Workspace-ID": workspaceId } : {}),
    },
    data: typeof body === "string" ? body : JSON.stringify(body),
  });
}

interface ToolAnswer {
  isError: boolean;
  text: string;
  value: Record<string, unknown> | undefined;
}

async function tool(request: APIRequestContext, token: string, workspaceId: string, name: string, args: Record<string, unknown> = {}): Promise<ToolAnswer> {
  const response = await mcp(request, token, workspaceId, call(name, args));
  expect(response.status(), await response.text()).toBe(200);
  expect(response.headers()["content-type"] ?? "").toContain("application/json");
  const body = (await response.json()) as { result?: { isError?: boolean; content: Array<{ text: string }>; structuredContent?: Record<string, unknown> } };
  return { isError: body.result?.isError ?? false, text: body.result?.content[0]?.text ?? "", value: body.result?.structuredContent };
}

/** Werkzeugnamen des CLI-MCP im Cloud-Modus (`agent mcp --cloud`), mit demselben Token und Workspace. */
function cliToolNames(token: string, workspaceId: string): string[] {
  const env: NodeJS.ProcessEnv = { ...process.env, BLOOMMD_TOKEN: token };
  delete env.BLOOMMD_AGENT_KEY;
  const lines = [
    rpc("initialize", { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "t1301", version: "1" } }, 1),
    { jsonrpc: "2.0", method: "notifications/initialized" },
    rpc("tools/list", undefined, 2),
  ].map((line) => JSON.stringify(line)).join("\n");
  const run = spawnSync("bun", [WIKI_CLI, "agent", "mcp", "--cloud", API_ORIGIN, "--workspace", workspaceId, "--name", "T1301-CLI"], { encoding: "utf8", input: `${lines}\n`, timeout: 60_000, env });
  const answer = run.stdout.split("\n").filter(Boolean).map((line) => JSON.parse(line) as { id?: number; result?: { tools?: Array<{ name: string }> } }).find((message) => message.id === 2);
  expect(answer, run.stdout + run.stderr).toBeDefined();
  return answer!.result!.tools!.map((entry) => entry.name);
}

/** Ein Schritt, der mit Begründung übersprungen wird: steht in der Schrittliste und als Annotation im Bericht. */
function skippedStep(title: string, reason: string): Promise<void> {
  test.info().annotations.push({ type: "übersprungen", description: `${title}: ${reason}` });
  return test.step(`${title} — übersprungen: ${reason}`, async () => undefined);
}

const map = (title: string, ...children: string[]) => `# ${title}\n\n${children.map((child) => `## ${child}\n`).join("\n")}`;

test.afterEach(async () => {
  if (!created.email) return;
  const { email, tokenIds, storageState } = created;
  created.email = "";
  const api = await playwrightRequest.newContext({ baseURL: API_ORIGIN, ...(storageState ? { storageState } : {}) });
  try {
    // Die Anmeldung des Tests ist nie gelungen: noch einmal versuchen, damit das Konto nicht liegen bleibt.
    if (!storageState) await api.post("/api/auth/login", { headers: { Origin: API_ORIGIN, ...OWN_SOURCE }, form: { email, password: PASSWORD, next: "/app" }, maxRedirects: 0, timeout: 20_000 }).catch(() => undefined);
    for (const tokenId of tokenIds) await api.delete("/api/account/access-tokens", { ...json(), data: { tokenId }, timeout: 20_000 }).catch(() => undefined);
    // Workspaces, Karten und Tokens gehen mit dem Konto.
    const removed = await api.post("/api/account/delete", { headers: { Origin: API_ORIGIN, ...OWN_SOURCE }, form: { confirmation: email, password: PASSWORD }, maxRedirects: 0, timeout: 20_000 }).catch(() => undefined);
    expect.soft(decodeURIComponent(removed?.headers().location ?? ""), `Aufräumen: Konto ${email} gelöscht (Status ${removed?.status() ?? "keine Antwort"}; Limit: 5 Löschungen je Stunde und IP)`).toContain("account=deleted");
  } finally {
    await api.dispose().catch(() => undefined);
  }
});

test.describe("Remote-MCP (Cloud)", () => {
  test("@t1301 K1–K8 Remote-MCP: Werkzeuge wie der CLI-MCP, Rechte wie bei REST, 401/403/429, Größenlimit, Doku", async ({ page, request }) => {
    const run = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    const email = `e2e-t1301-${run}@bloommd.local`;
    const teamName = `Team T1301 ${run}`;
    const note = "Team – Notiz.md";
    const big = "Team – Gross.md";
    const addition = `Ergänzung ${run}`;

    const signup = await request.post("/api/auth/signup", { headers: { Origin: API_ORIGIN, ...OWN_SOURCE }, form: { name: "T1301 Owner", email, password: PASSWORD, acceptTerms: "1", next: "/app", website: "", formStartedAt: String(Date.now() - 2_000) }, maxRedirects: 0 });
    expect(signup.status()).toBe(303);
    expect(signup.headers().location ?? "", "Signup-Weiterleitung").not.toContain("error");
    created.email = email;
    created.tokenIds = [];
    created.storageState = null;
    await expect.poll(() => latestLink(email, "/api/auth/verify-email"), { message: `Bestätigungsmail an ${email}`, timeout: 15_000 }).not.toBeNull();
    await page.route("**/api/auth/verify-email*", (route) => route.continue({ headers: { ...route.request().headers(), ...OWN_SOURCE } }));
    await page.goto((await latestLink(email, "/api/auth/verify-email"))!);
    await login(page, email);
    created.storageState = await page.context().storageState();
    // Besitzer: Sitzung des Browsers. Agent: nur `request` ohne Cookies, nur das Token.
    const owner = page.request;
    const tokenIds = created.tokenIds;
    {
      const workspace = async (name: string) => {
        const created = await owner.post("/api/workspaces", { ...json(), data: { name } });
        expect(created.status(), await created.text()).toBe(201);
        return ((await created.json()) as { workspace: { id: string } }).workspace.id;
      };
      const workspaceId = await workspace(teamName);
      const otherWorkspaceId = await workspace(`${teamName} zwei`);

      const issue = async (label: string, rights: { access: "kein" | "read" | "propose" | "write"; areas: Record<string, string> }) => {
        const issued = await owner.post("/api/account/access-tokens", { ...json(), data: { name: `T1301 ${label} ${run}`, agentName: `${label}-${run}`, scope: "write", workspaceIds: [workspaceId], expiresInDays: 1 } });
        expect(issued.status(), await issued.text()).toBe(201);
        const body = (await issued.json()) as { id: string; token: string };
        tokenIds.push(body.id);
        const saved = await owner.put(`/api/workspaces/${workspaceId}/agent-rights`, { ...json(), data: { tokenId: body.id, ...rights } });
        expect(saved.status(), await saved.text()).toBe(200);
        return { token: body.token, id: body.id, agent: `${label}-${run}` };
      };
      const proposer = await issue("propose", { access: "kein", areas: { Team: "propose" } });
      const reader = await issue("read", { access: "kein", areas: { Team: "read" } });
      const nobody = await issue("kein", { access: "kein", areas: {} });
      const limited = await issue("limit", { access: "kein", areas: { Team: "propose" } });

      // Daten des Besitzers: eine kleine Karte und eine, deren Antwort über dem Größenlimit liegt.
      const seed = async (filename: string, markdown: string) => {
        const created = await owner.post("/api/mindmaps", { headers: { Origin: API_ORIGIN, "Content-Type": "application/json", "X-BloomMD-Workspace-ID": workspaceId }, data: { filename, markdown } });
        expect(created.ok(), await created.text()).toBe(true);
      };
      await seed(note, map("Notiz", "Zahlenwort", "Zweiter Punkt"));
      // Größenlimit bekannt: die große Karte so wählen, dass ihre Antwort sicher darüber liegt (je Knoten rund 160 Zeichen).
      const sizeLimit = MAX_RESPONSE_BYTES !== null && MAX_RESPONSE_BYTES >= RESPONSE_BYTES_RANGE.min && MAX_RESPONSE_BYTES <= RESPONSE_BYTES_RANGE.max ? MAX_RESPONSE_BYTES : null;
      if (sizeLimit !== null) await seed(big, map("Gross", ...Array.from({ length: Math.ceil((sizeLimit * 1.5) / 160) }, (_, index) => `Fuellwort ${index} ${"lang ".repeat(30)}`.trim())));
      const ownerMap = async (filename: string) => {
        const response = await owner.get(`/api/mindmaps/${encodeURIComponent(filename)}`, { headers: { Origin: API_ORIGIN, "X-BloomMD-Workspace-ID": workspaceId } });
        expect(response.status(), await response.text()).toBe(200);
        return response.text();
      };
      const proposals = async () => {
        const response = await owner.get(`/api/workspaces/${workspaceId}/agent-token-proposals?status=pending`, { headers: { Origin: API_ORIGIN } });
        expect(response.status(), await response.text()).toBe(200);
        return ((await response.json()) as { proposals: Array<{ id: string; tokenId: string; filename: string }> }).proposals;
      };

      await test.step("K1 initialize und tools/list liefern dieselben Werkzeugnamen wie der CLI-MCP im Cloud-Modus", async () => {
        const init = await mcp(request, proposer.token, workspaceId, rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t1301", version: "1" } }));
        expect(init.status(), await init.text()).toBe(200);
        expect(init.headers()["content-type"] ?? "").toContain("application/json");
        expect(((await init.json()) as { result: { capabilities: { tools: unknown } } }).result.capabilities.tools).toBeDefined();
        const list = await mcp(request, proposer.token, workspaceId, rpc("tools/list", undefined, 2));
        expect(list.status()).toBe(200);
        const names = ((await list.json()) as { result: { tools: Array<{ name: string }> } }).result.tools.map((entry) => entry.name);
        expect(names).toContain("bloommd_search");
        expect(names).toEqual(cliToolNames(proposer.token, workspaceId));
        // Ohne Sitzungen und ohne Stream: GET und DELETE gibt es nicht.
        for (const method of ["get", "delete"] as const) {
          const refused = await request[method]("/mcp", { headers: { Authorization: `Bearer ${proposer.token}` } });
          expect(refused.status(), method).toBe(405);
        }
      });

      await test.step("K2 propose: Suchen und Lesen gehen, bloommd_update_map legt einen Vorschlag an, den der Owner sieht", async () => {
        const found = await tool(request, proposer.token, workspaceId, "bloommd_search", { query: "Zahlenwort" });
        expect(found.isError, found.text).toBe(false);
        expect(found.text).toContain(note);
        const read = await tool(request, proposer.token, workspaceId, "bloommd_get_map", { path: note });
        expect(read.isError, read.text).toBe(false);
        expect(read.text).toContain("Zahlenwort");

        const before = await proposals();
        const written = await tool(request, proposer.token, workspaceId, "bloommd_update_map", { path: note, nodes: [{ title: addition }], reason: "T1301" });
        expect(written.isError, written.text).toBe(false);
        expect(written.value).toMatchObject({ status: "proposed" });
        const proposalId = String(written.value?.proposalId ?? "");
        expect(proposalId).not.toBe("");
        const after = await proposals();
        expect(after.length).toBe(before.length + 1);
        expect(after.find((entry) => entry.id === proposalId)).toMatchObject({ tokenId: proposer.id, filename: note });
        // Nichts ist angewendet, bis der Owner freigibt.
        expect(await ownerMap(note)).not.toContain(addition);
      });

      await test.step("K3 read: Der Schreibversuch wird abgelehnt und schreibt nichts; kein überall ist 403", async () => {
        const before = await proposals();
        const refused = await tool(request, reader.token, workspaceId, "bloommd_update_map", { path: note, nodes: [{ title: `${addition} read` }] });
        expect(refused.isError, refused.text).toBe(true);
        expect(await proposals()).toHaveLength(before.length);
        expect(await ownerMap(note)).not.toContain(`${addition} read`);
        // Lesen geht mit read weiterhin.
        expect((await tool(request, reader.token, workspaceId, "bloommd_get_map", { path: note })).text).toContain("Zahlenwort");

        const none = await mcp(request, nobody.token, workspaceId, rpc("tools/list"));
        expect(none.status(), await none.text()).toBe(403);
      });

      await test.step("K4 fremder Workspace im Header ist 403", async () => {
        const foreign = await mcp(request, proposer.token, otherWorkspaceId, rpc("tools/list"));
        expect(foreign.status(), await foreign.text()).toBe(403);
        // Ohne Header gilt der Workspace des Tokens.
        expect((await mcp(request, proposer.token, null, rpc("tools/list"))).status()).toBe(200);
      });

      await test.step("K5 ohne Token und mit ungültigem Token ist 401 mit WWW-Authenticate: Bearer", async () => {
        for (const token of [null, "bloom_pat_ungueltig0123456789"]) {
          const refused = await mcp(request, token, workspaceId, rpc("tools/list"));
          expect(refused.status(), String(token)).toBe(401);
          expect(refused.headers()["www-authenticate"] ?? "").toMatch(/^Bearer/);
        }
      });

      const k6 = "K6 über der Aufrufbegrenzung kommt 429 mit Retry-After";
      const rateLimit = RATE_LIMIT !== null && RATE_LIMIT <= RATE_LIMIT_MAX ? RATE_LIMIT : null;
      if (rateLimit === null) {
        await skippedStep(k6, RATE_LIMIT === null ? "Aufrufgrenze der Instanz unbekannt (BLOOMMD_MCP_RATE_LIMIT nicht gesetzt); sie lässt sich gegen ein fremdes System nicht steuern" : `Aufrufgrenze ${RATE_LIMIT} über ${RATE_LIMIT_MAX}: zu viele Anfragen für einen Testlauf`);
      } else await test.step(k6, async () => {
        // Das Zeitfenster ist eine feste Minute: mit 2 × Limit + 1 Anfragen liegt in einem Fenster sicher eine über dem Limit.
        const statuses: number[] = [];
        let retryAfter: string | undefined;
        for (let index = 0; index < rateLimit * 2 + 1; index += 1) {
          const response = await mcp(request, limited.token, workspaceId, rpc("ping", undefined, index + 1));
          statuses.push(response.status());
          if (response.status() === 429) {
            retryAfter = response.headers()["retry-after"];
            break;
          }
        }
        expect(statuses, `Statuscodes ${statuses.join(",")}`).toContain(429);
        expect(statuses.filter((status) => status !== 429 && status !== 200)).toEqual([]);
        expect(Number(retryAfter)).toBeGreaterThanOrEqual(1);
        // Die Grenze gilt je Token: ein anderes Token ist nicht betroffen.
        expect((await mcp(request, reader.token, workspaceId, rpc("ping"))).status()).toBe(200);
      });

      const k7 = "K7 eine zu große Antwort wird ein Werkzeugfehler mit Hinweis statt der Daten";
      if (sizeLimit === null) {
        await skippedStep(k7, MAX_RESPONSE_BYTES === null ? "Größenlimit der Instanz unbekannt (BLOOMMD_MCP_MAX_RESPONSE_BYTES nicht gesetzt); es lässt sich gegen ein fremdes System nicht steuern" : `Größenlimit ${MAX_RESPONSE_BYTES} Byte außerhalb von ${RESPONSE_BYTES_RANGE.min}–${RESPONSE_BYTES_RANGE.max}: die Karte dafür wäre zu klein oder zu groß für den Test`);
      } else await test.step(k7, async () => {
        const large = await tool(request, proposer.token, workspaceId, "bloommd_get_map", { path: big });
        expect(large.isError, large.text.slice(0, 300)).toBe(true);
        expect(large.text).toContain("bloommd_get_node");
        expect(large.text).not.toContain("Fuellwort 5");
        expect(large.value).toBeUndefined();
        // Enger lesen geht (Schritt unter dem Limit).
        const narrow = await tool(request, proposer.token, workspaceId, "bloommd_get_map", { path: note });
        expect(narrow.isError, narrow.text).toBe(false);
      });

      await test.step("K8 die Doku hat die Einrichtung für Claude, Cursor und eigene Agenten in je höchstens 5 Zeilen", () => {
        const lines = readFileSync(DOC, "utf8").split("\n");
        const section = (title: string) => {
          const start = lines.findIndex((line) => line.trim() === `### ${title}`);
          expect(start, `Abschnitt „${title}“`).toBeGreaterThanOrEqual(0);
          const rest = lines.slice(start + 1);
          const end = rest.findIndex((line) => /^#{1,3} /.test(line));
          return (end < 0 ? rest : rest.slice(0, end)).filter((line) => line.trim() !== "");
        };
        for (const title of ["Claude (Claude Code)", "Cursor", "Eigene Agenten"]) {
          const body = section(title);
          expect(body.length, `${title}: ${body.length} Zeilen`).toBeLessThanOrEqual(5);
          expect(body.join("\n"), title).toContain("/mcp");
          expect(body.join("\n"), title).toContain("Bearer");
          expect(body.join("\n"), title).toContain("X-BloomMD-Workspace-ID");
        }
        expect(readFileSync(path.resolve(path.dirname(DOC), "OPENCLAW-WORKSPACE-AGENT.md"), "utf8")).toContain("REMOTE-MCP.md");
      });
    }
  });

  // #1587: `bloommd_update_map` mit `markdown` ersetzt die ganze Karte wie REST `PUT /api/mindmaps/[filename]`.
  test("@t1587 K1–K5 Remote-MCP: bloommd_update_map ersetzt die Karte mit markdown (write), Vorschlag (propose), Konflikt bei veralteter version, Ablehnungen, nodes-Aufrufe unverändert", async ({ page, request }) => {
    const run = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    const email = `e2e-t1587-${run}@bloommd.local`;
    const teamName = `Team T1587 ${run}`;
    const file = "Team – Ersetzen.md";
    const oldPoint = `Alter Punkt ${run}`;
    const newTitle = `Neue Karte ${run}`;
    const newPoint = `Neuer Punkt ${run}`;
    const proposedPoint = `Vorgeschlagener Punkt ${run}`;
    const replacement = (title: string, point: string) => `# ${title}\n\n## ${point}\n\nInhalt ${point}\n`;

    const signup = await request.post("/api/auth/signup", { headers: { Origin: API_ORIGIN, ...OWN_SOURCE }, form: { name: "T1587 Owner", email, password: PASSWORD, acceptTerms: "1", next: "/app", website: "", formStartedAt: String(Date.now() - 2_000) }, maxRedirects: 0 });
    expect(signup.status()).toBe(303);
    expect(signup.headers().location ?? "", "Signup-Weiterleitung").not.toContain("error");
    created.email = email;
    created.tokenIds = [];
    created.storageState = null;
    await expect.poll(() => latestLink(email, "/api/auth/verify-email"), { message: `Bestätigungsmail an ${email}`, timeout: 15_000 }).not.toBeNull();
    await page.route("**/api/auth/verify-email*", (route) => route.continue({ headers: { ...route.request().headers(), ...OWN_SOURCE } }));
    await page.goto((await latestLink(email, "/api/auth/verify-email"))!);
    await login(page, email);
    created.storageState = await page.context().storageState();
    const owner = page.request;
    const tokenIds = created.tokenIds;

    // Workspace und Token anlegen zählen je Client-Adresse (10 je Stunde); die Suite teilt sich eine. Dieser Fall nimmt eine eigene,
    // sonst bringt er mit seinen Tokens und Workspaces fremde Fälle (@t743 …) an die Grenze.
    const ownCreate = { headers: { ...json().headers, ...clientAddressHeaders() } };
    const workspaceResponse = await owner.post("/api/workspaces", { ...ownCreate, data: { name: teamName } });
    expect(workspaceResponse.status(), await workspaceResponse.text()).toBe(201);
    const workspaceId = ((await workspaceResponse.json()) as { workspace: { id: string } }).workspace.id;
    const issue = async (label: string, access: "read" | "propose" | "write") => {
      const issued = await owner.post("/api/account/access-tokens", { ...ownCreate, data: { name: `T1587 ${label} ${run}`, agentName: `${label}-${run}`, scope: "write", workspaceIds: [workspaceId], expiresInDays: 1 } });
      expect(issued.status(), await issued.text()).toBe(201);
      const body = (await issued.json()) as { id: string; token: string };
      tokenIds.push(body.id);
      const saved = await owner.put(`/api/workspaces/${workspaceId}/agent-rights`, { ...json(), data: { tokenId: body.id, access: "kein", areas: { Team: access } } });
      expect(saved.status(), await saved.text()).toBe(200);
      return { token: body.token, id: body.id };
    };
    const writer = await issue("write", "write");
    const proposer = await issue("propose", "propose");
    const reader = await issue("read", "read");

    const seeded = await owner.post("/api/mindmaps", { headers: { Origin: API_ORIGIN, "Content-Type": "application/json", "X-BloomMD-Workspace-ID": workspaceId }, data: { filename: file, markdown: map("Ausgangskarte", oldPoint) } });
    expect(seeded.ok(), await seeded.text()).toBe(true);
    const ownerMap = async () => {
      const response = await owner.get(`/api/mindmaps/${encodeURIComponent(file)}`, { headers: { Origin: API_ORIGIN, "X-BloomMD-Workspace-ID": workspaceId } });
      expect(response.status(), await response.text()).toBe(200);
      return response.text();
    };
    const proposals = async () => {
      const response = await owner.get(`/api/workspaces/${workspaceId}/agent-token-proposals?status=pending`, { headers: { Origin: API_ORIGIN } });
      expect(response.status(), await response.text()).toBe(200);
      return ((await response.json()) as { proposals: Array<{ id: string; tokenId: string; filename: string }> }).proposals;
    };
    const versionOf = async (token: string) => {
      const read = await tool(request, token, workspaceId, "bloommd_get_map", { path: file });
      expect(read.isError, read.text).toBe(false);
      return String(read.value?.version ?? "");
    };

    const staleVersion = await versionOf(writer.token);
    expect(staleVersion).not.toBe("");

    await test.step("K1 tools/list: bloommd_update_map bietet markdown neben nodes an", async () => {
      const list = await mcp(request, writer.token, workspaceId, rpc("tools/list", undefined, 2));
      expect(list.status()).toBe(200);
      const found = ((await list.json()) as { result: { tools: Array<{ name: string; inputSchema: { properties: Record<string, unknown> } }> } }).result.tools.find((entry) => entry.name === "bloommd_update_map");
      expect(Object.keys(found?.inputSchema.properties ?? {})).toEqual(expect.arrayContaining(["markdown", "nodes", "version"]));
    });

    await test.step("K2 write: markdown mit aktueller version ersetzt die Karte; get_map und die Karte des Besitzers zeigen den neuen Inhalt", async () => {
      const replaced = await tool(request, writer.token, workspaceId, "bloommd_update_map", { path: file, version: staleVersion, markdown: replacement(newTitle, newPoint), reason: "T1587" });
      expect(replaced.isError, replaced.text).toBe(false);
      expect(replaced.value).toMatchObject({ status: "applied", mode: "written" });
      const newVersion = String(replaced.value?.version ?? "");
      expect(newVersion).not.toBe("");
      expect(newVersion).not.toBe(staleVersion);
      const read = await tool(request, writer.token, workspaceId, "bloommd_get_map", { path: file });
      expect(read.text).toContain(newTitle);
      expect(read.text).toContain(newPoint);
      expect(read.text).not.toContain(oldPoint);
      const shown = await ownerMap();
      expect(shown).toContain(newTitle);
      expect(shown).toContain(newPoint);
      expect(shown).not.toContain(oldPoint);
    });

    await test.step("K3 veraltete version: VERSION_CONFLICT mit der aktuellen Version, die Karte bleibt unverändert", async () => {
      const current = await versionOf(writer.token);
      const before = await ownerMap();
      const conflict = await tool(request, writer.token, workspaceId, "bloommd_update_map", { path: file, version: staleVersion, markdown: replacement(`Konflikt ${run}`, `Konfliktpunkt ${run}`) });
      expect(conflict.isError, conflict.text).toBe(true);
      expect(conflict.text).toContain("VERSION_CONFLICT");
      expect(conflict.text).toContain(current);
      expect(await ownerMap()).toBe(before);
    });

    await test.step("K4 propose: die Karte bleibt unverändert, die Antwort meldet proposed, der Besitzer sieht den Vorschlag", async () => {
      const version = await versionOf(proposer.token);
      const before = await ownerMap();
      const proposalsBefore = await proposals();
      const proposed = await tool(request, proposer.token, workspaceId, "bloommd_update_map", { path: file, version, markdown: replacement(`Vorschlag ${run}`, proposedPoint), reason: "T1587" });
      expect(proposed.isError, proposed.text).toBe(false);
      expect(proposed.value).toMatchObject({ status: "proposed" });
      const proposalId = String(proposed.value?.proposalId ?? "");
      expect(proposalId).not.toBe("");
      const after = await proposals();
      expect(after.length).toBe(proposalsBefore.length + 1);
      expect(after.find((entry) => entry.id === proposalId)).toMatchObject({ tokenId: proposer.id, filename: file });
      expect(await ownerMap()).toBe(before);
      expect(before).not.toContain(proposedPoint);
    });

    await test.step("K5 Ablehnungen schreiben nichts: read, markdown mit nodes, mit Trust-Feld, ohne version; nodes- und Trust-Aufrufe gehen wie bisher", async () => {
      const version = await versionOf(writer.token);
      const before = await ownerMap();
      const proposalsBefore = await proposals();
      const refused = async (token: string, args: Record<string, unknown>, expected: RegExp) => {
        const answer = await tool(request, token, workspaceId, "bloommd_update_map", { path: file, ...args });
        expect(answer.isError, answer.text).toBe(true);
        expect(answer.text).toMatch(expected);
      };
      await refused(reader.token, { version, markdown: replacement("Lesen", "Lesepunkt") }, /./);
      await refused(writer.token, { version, markdown: replacement("Beides", "Beidespunkt"), nodes: [{ title: "Beides" }] }, /markdown/);
      await refused(writer.token, { version, markdown: replacement("Trust", "Trustpunkt"), status: "bestätigt" }, /status.*markdown|markdown.*status/);
      await refused(writer.token, { markdown: replacement("Ohne", "Ohnepunkt") }, /version/);
      expect(await ownerMap()).toBe(before);
      expect(await proposals()).toHaveLength(proposalsBefore.length);

      const added = await tool(request, writer.token, workspaceId, "bloommd_update_map", { path: file, version, nodes: [{ title: `Ergänzung ${run}` }] });
      expect(added.isError, added.text).toBe(false);
      expect(added.value).toMatchObject({ status: "applied" });
      const trust = await tool(request, writer.token, workspaceId, "bloommd_update_map", { path: file, status: "bestätigt" });
      expect(trust.isError, trust.text).toBe(false);
      expect(trust.value).toMatchObject({ status: "applied" });
      expect(await ownerMap()).toContain(`Ergänzung ${run}`);
    });
  });

  // #1587: Oberfläche des Besitzers (Vorschlag in „Agenten verwalten“, Freigabe, write). Eigenes Konto, räumt selbst auf.
  test("@t1587 U1–U3 Besitzer sieht den Vorschlag (propose) in der App und gibt ihn frei; write ersetzt die Karte sofort", async ({ page, request }) => {
    const run = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    const email = `e2e-t1587ui-${run}@bloommd.local`;
    const teamName = `Team T1587UI ${run}`;
    const file = "Team – Ersetzen.md";
    const oldPoint = `Alter Punkt ${run}`;
    const proposedTitle = `Vorschlag ${run}`;
    const proposedPoint = `Vorgeschlagener Punkt ${run}`;
    const writtenTitle = `Geschrieben ${run}`;
    const writtenPoint = `Geschriebener Punkt ${run}`;
    const replacement = (title: string, point: string) => `# ${title}\n\n## ${point}\n\nInhalt ${point}\n`;

    const from = OWN_SOURCE;
    const signup = await request.post("/api/auth/signup", { headers: { Origin: API_ORIGIN, ...from }, form: { name: "T1587 UI Owner", email, password: PASSWORD, acceptTerms: "1", next: "/app", website: "", formStartedAt: String(Date.now() - 2_000) }, maxRedirects: 0 });
    expect(signup.status()).toBe(303);
    expect(signup.headers().location ?? "", "Signup-Weiterleitung").not.toContain("error");
    await expect.poll(() => latestLink(email, "/api/auth/verify-email"), { message: `Bestätigungsmail an ${email}`, timeout: 15_000 }).not.toBeNull();
    await page.route("**/api/auth/verify-email*", (route) => route.continue({ headers: { ...route.request().headers(), ...from } }));
    await page.goto((await latestLink(email, "/api/auth/verify-email"))!);

    await page.addInitScript(() => window.localStorage.setItem("bloommd_onboarding_seen", "1"));
    await login(page, email);
    await page.goto("/app");
    const owner = page.request;
    const agent = request;
    const tokenIds: string[] = [];
    try {
      const created = await owner.post("/api/workspaces", { headers: { ...json().headers, ...from }, data: { name: teamName } });
      expect(created.status(), await created.text()).toBe(201);
      const workspaceId = ((await created.json()) as { workspace: { id: string } }).workspace.id;
      // „Agenten verwalten“ im Team-Panel gibt es erst, wenn ein Agent im Team gekoppelt ist.
      const paired = await owner.post(`/api/workspaces/${workspaceId}/agents`, { headers: { ...json().headers, ...from }, data: { provider: "openclaw", displayName: `OpenClaw ${run}` } });
      expect(paired.status(), await paired.text()).toBe(201);
      const issue = async (label: string, access: "propose" | "write") => {
        const issued = await owner.post("/api/account/access-tokens", { headers: { ...json().headers, ...clientAddressHeaders() }, data: { name: `T1587UI ${label} ${run}`, agentName: `agent-${label}-${run}`, scope: "write", workspaceIds: [workspaceId], expiresInDays: 1 } });
        expect(issued.status(), await issued.text()).toBe(201);
        const body = (await issued.json()) as { id: string; token: string };
        tokenIds.push(body.id);
        const rights = await owner.put(`/api/workspaces/${workspaceId}/agent-rights`, { ...json(), data: { tokenId: body.id, access: "kein", areas: { Team: access } } });
        expect(rights.status(), await rights.text()).toBe(200);
        return body.token;
      };
      const proposer = await issue("propose", "propose");
      const writer = await issue("write", "write");

      const ownerHeaders = { Origin: API_ORIGIN, "X-BloomMD-Workspace-ID": workspaceId };
      const seeded = await owner.post("/api/mindmaps", { headers: { ...ownerHeaders, "Content-Type": "application/json" }, data: { filename: file, markdown: `# Ausgangskarte\n\n## ${oldPoint}\n` } });
      expect(seeded.ok(), await seeded.text()).toBe(true);
      const ownerMap = async () => {
        const response = await owner.get(`/api/mindmaps/${encodeURIComponent(file)}`, { headers: ownerHeaders });
        expect(response.status(), await response.text()).toBe(200);
        return response.text();
      };
      const versionOf = async (token: string) => {
        const read = await tool(agent, token, workspaceId, "bloommd_get_map", { path: file });
        expect(read.isError, read.text).toBe(false);
        return String(read.value?.version ?? "");
      };
      const before = await ownerMap();
      expect(before).toContain(oldPoint);

      // U1: propose → proposed, die Karte bleibt; Badge und Vorschlag in der App.
      const proposed = await tool(agent, proposer, workspaceId, "bloommd_update_map", { path: file, version: await versionOf(proposer), markdown: replacement(proposedTitle, proposedPoint), reason: "Begründung T1587" });
      expect(proposed.isError, proposed.text).toBe(false);
      expect(proposed.value).toMatchObject({ status: "proposed" });
      expect(await ownerMap(), "U1: Karte bleibt unverändert").toBe(before);

      await selectTeam(page, teamName);
      const badge = page.getByTestId("open-proposals-badge");
      await expect(badge, "U1: Badge am Bot-Button").toHaveText("1");
      await page.getByTestId("open-workspace-agent").click();
      const access = page.getByTestId("agent-token-access");
      await expect(access).toBeVisible();
      await expect(access.getByTestId("agent-token-proposal")).toHaveCount(1);
      const row = access.getByTestId("agent-token-proposal").filter({ hasText: file });
      await expect(row, "U1: Vorschlag zur Datei in der Liste").toBeVisible();
      await expect(row.getByTestId("agent-proposal-agent")).toHaveText(`agent-propose-${run}`);
      await expect(row, "U1: Zusammenfassung der Ersetzung").toContainText("Map replaced");
      await expect(row, "U1: Begründung des Agenten").toContainText("Begründung T1587");
      await expect(row, "U1: Gliederung zeigt den neuen Titel").toContainText(proposedTitle);
      await expect(row, "U1: Gliederung zeigt den neuen Punkt").toContainText(proposedPoint);
      await expect(row.getByTestId("agent-proposal-approve")).toBeEnabled();
      expect(await ownerMap(), "U1: noch nichts angewendet").toBe(before);

      // U2: Freigabe durch den Besitzer wendet die ersetzte Karte an. Solange die Karte in der App offen ist (Sync-Raum), verweigert der Server die
      // Freigabe mit 409 `SYNC_ROOM_ACTIVE` (Verhalten für jeden Vorschlag zu einer vorhandenen Karte, nicht erst seit #1587): Die Seite wird verlassen
      // und die Freigabe (dieselbe Anfrage wie der Knopf „Freigeben“, dessen Klick @t1298 belegt) wiederholt, bis der Raum zu ist.
      const proposalId = String(proposed.value?.proposalId ?? "");
      expect(proposalId).not.toBe("");
      await page.goto("about:blank");
      let lastApproval = "";
      await expect
        .poll(
          async () => {
            const answer = await owner.post(`/api/workspaces/${workspaceId}/agent-token-proposals/${proposalId}`, { ...json(), data: { action: "approve" } });
            lastApproval = `${answer.status()} ${(await answer.text()).slice(0, 300)}`;
            return answer.status();
          },
          { message: () => `U2: Freigabe durch den Besitzer (letzte Antwort: ${lastApproval})`, timeout: 90_000, intervals: [3_000] },
        )
        .toBeLessThan(300);
      await expect.poll(ownerMap, { message: "U2: Karte hat den vorgeschlagenen Inhalt" }).toContain(proposedPoint);
      const approved = await ownerMap();
      expect(approved).toContain(proposedTitle);
      expect(approved).not.toContain(oldPoint);

      // U3: write mit aktueller version ersetzt sofort; nichts bleibt offen.
      const written = await tool(agent, writer, workspaceId, "bloommd_update_map", { path: file, version: await versionOf(writer), markdown: replacement(writtenTitle, writtenPoint), reason: "T1587" });
      expect(written.isError, written.text).toBe(false);
      expect(written.value).toMatchObject({ status: "applied", mode: "written" });
      // Erst jetzt die App laden (eine offene Karte hielte den Sync-Raum): Nach Freigabe und write steht kein Vorschlag mehr offen.
      await page.goto("/app");
      await selectTeam(page, teamName);
      await expect(page.getByTestId("open-proposals-badge"), "U2/U3: kein Vorschlag offen, kein Badge").toHaveCount(0);
      const shown = await ownerMap();
      expect(shown, "U3: neuer Titel").toContain(writtenTitle);
      expect(shown, "U3: neuer Punkt").toContain(writtenPoint);
      expect(shown, "U3: nichts vom Vorherigen").not.toContain(proposedPoint);
      expect(shown).not.toContain(oldPoint);

      // Aufräumen als Teil der Prüfung.
      for (const tokenId of tokenIds.splice(0)) {
        const revoked = await owner.delete("/api/account/access-tokens", { ...json(), data: { tokenId }, timeout: 20_000 });
        expect(revoked.status(), "Token widerrufen").toBeLessThan(300);
      }
    } finally {
      for (const tokenId of tokenIds) await owner.delete("/api/account/access-tokens", { ...json(), data: { tokenId }, timeout: 20_000 }).catch(() => undefined);
      // Eigene Client-Adresse des Kontos: Die Löschung ist je Stunde und Adresse begrenzt (5).
      const removed = await owner.post("/api/account/delete", { headers: { Origin: API_ORIGIN, ...from }, form: { confirmation: email, password: PASSWORD }, maxRedirects: 0, timeout: 20_000 }).catch(() => undefined);
      expect.soft(decodeURIComponent(removed?.headers().location ?? ""), `Aufräumen: Konto gelöscht (Status ${removed?.status() ?? "keine Antwort"}; Limit: 5 Löschungen je Stunde und IP)`).toContain("account=deleted");
    }
  });
});
