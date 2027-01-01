/**
 * Ticket #743 (Punkt 4, aus #596) — `agent team init` gegen eine echte Cloud-Instanz. Alle Fälle tragen @t743.
 *
 * Bisher war der Cloud-Weg von `team init` nur mit einem Fake-Store belegt (`packages/wiki-cli/src/team-bereich.test.ts`); der Kopfkommentar von
 * `team-bereich-t596.spec.ts` nannte das „nicht prüfbar“. Hier läuft die echte CLI gegen die echte App mit echtem Auth, echter Datenbank und
 * einem echten Token (CI-Job `full-e2e`, Config `playwright.agent-gate-t599.config.ts`):
 *  - Besitzer-Token: legt Übersicht, vier Vorlagen und `index.md` an (`angelegt`), setzt `owner` und `type`; der zweite Aufruf überspringt alle sechs
 *    (`übersprungen`), es entstehen keine Doppelten.
 *  - Agent-Token mit `propose` im Bereich Team: nichts landet in der Karte, es entstehen Vorschläge (`vorgeschlagen`, mit `proposalId`).
 *  - Ungültiger Teamname: Exitcode 2 (Bedienfehler), nichts angelegt.
 *
 * Der Fall legt seine Daten selbst an und räumt sie weg (Token widerrufen, Konto gelöscht). Er läuft nicht gegen das Testsystem
 * (dort gibt es kein Konto und keinen Workspace): `bun run test:e2e:agent-gate`, braucht eine migrierte Wegwerf-Datenbank.
 */
import { expect, test, type APIRequestContext } from "@playwright/test";
import { spawnSync } from "node:child_process";
import { latestLink } from "./fixtures/mail-outbox";
import { clientAddressHeaders } from "./fixtures/client-address";
import { WIKI_CLI } from "./learnings-w0-paths";

const PASSWORD = "Testpass12345";
const API_ORIGIN = process.env.PLAYWRIGHT_BASE_URL ?? `http://localhost:${process.env.PLAYWRIGHT_AGENT_GATE_PORT ?? "3599"}`;
const AREAS = ["Übersicht", "Entscheidung", "Runbook", "Learning", "Protokoll", "index"];

interface Run {
  code: number;
  stdout: string;
  stderr: string;
}

interface TeamInitOutput {
  ok: boolean;
  team: string;
  area: string;
  owner: string;
  maps: Array<{ title: string; path: string; status: string; proposalId?: string }>;
  angelegt: string[];
  vorgeschlagen: string[];
  uebersprungen: string[];
}

/** `agent team init <team>` gegen die Cloud mit dem Token des Aufrufers. */
function teamInit(token: string, workspaceId: string, team: string, ...extra: string[]): Run {
  const env: NodeJS.ProcessEnv = { ...process.env, BLOOMMD_TOKEN: token };
  delete env.BLOOMMD_AGENT_KEY;
  const result = spawnSync("bun", [WIKI_CLI, "agent", "team", "init", team, ...extra, "--cloud", API_ORIGIN, "--workspace", workspaceId], { encoding: "utf8", env, timeout: 90_000 });
  if (result.error) throw result.error;
  return { code: result.status ?? -1, stdout: result.stdout, stderr: result.stderr };
}

const json = () => ({ headers: { Origin: API_ORIGIN, "Content-Type": "application/json" } });

/** Dateinamen aller Karten des Workspaces, wie die Cloud sie führt („Team › ops – Übersicht.md“). */
async function filenames(owner: APIRequestContext, workspaceId: string): Promise<string[]> {
  const response = await owner.get("/api/mindmaps", { headers: { Origin: API_ORIGIN, "X-BloomMD-Workspace-ID": workspaceId } });
  expect(response.status(), await response.text()).toBe(200);
  return ((await response.json()) as { files?: Array<{ filename: string }> }).files?.map((file) => file.filename) ?? [];
}

test.describe("team init (Cloud)", () => {
  test("@t743 team init in der Cloud: Besitzer legt an und überspringt beim zweiten Aufruf, Agent mit propose erzeugt nur Vorschläge, ungültiger Name legt nichts an", async ({ page, request }) => {
    const run = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    const email = `e2e-t743-${run}@bloommd.local`;
    const team = `ops-${run}`;
    const proposedTeam = `agent-${run}`;

    const from = clientAddressHeaders();
    const signup = await request.post("/api/auth/signup", { headers: { Origin: API_ORIGIN, ...from }, form: { name: "T743 Owner", email, password: PASSWORD, acceptTerms: "1", next: "/app", website: "", formStartedAt: String(Date.now() - 2_000) }, maxRedirects: 0 });
    expect(signup.status()).toBe(303);
    expect(signup.headers().location ?? "", "Signup-Weiterleitung").not.toContain("error");
    await expect.poll(() => latestLink(email, "/api/auth/verify-email"), { message: `Bestätigungsmail an ${email}`, timeout: 15_000 }).not.toBeNull();
    await page.route("**/api/auth/verify-email*", (route) => route.continue({ headers: { ...route.request().headers(), ...from } }));
    await page.goto((await latestLink(email, "/api/auth/verify-email"))!);

    await page.addInitScript(() => window.localStorage.setItem("bloommd_onboarding_seen", "1"));
    const loggedIn = await page.request.post("/api/auth/login", { headers: { Origin: API_ORIGIN, ...from }, form: { email, password: PASSWORD, next: "/app" }, maxRedirects: 0 });
    expect(loggedIn.status(), "Login-Antwort").toBe(303);
    expect(decodeURIComponent(loggedIn.headers().location ?? ""), "Login-Weiterleitung").not.toContain("error");
    // Ab hier ruft der Besitzer die API mit der Sitzung des Browsers auf.
    const owner = page.request;
    const tokenIds: string[] = [];
    try {
      const created = await owner.post("/api/workspaces", { ...json(), data: { name: `Team T743 ${run}` } });
      expect(created.status(), await created.text()).toBe(201);
      const workspaceId = ((await created.json()) as { workspace: { id: string } }).workspace.id;

      // Besitzer-Token (ohne Agent-Namen) und Agent-Token mit propose im Bereich Team.
      const ownerIssued = await owner.post("/api/account/access-tokens", { ...json(), data: { name: `T743 Besitzer ${run}`, scope: "write", workspaceIds: [workspaceId], expiresInDays: 1 } });
      expect(ownerIssued.status(), await ownerIssued.text()).toBe(201);
      const ownerToken = (await ownerIssued.json()) as { id: string; token: string };
      tokenIds.push(ownerToken.id);
      const agentIssued = await owner.post("/api/account/access-tokens", { ...json(), data: { name: `T743 Agent ${run}`, agentName: `ops-agent-${run}`, scope: "write", workspaceIds: [workspaceId], expiresInDays: 1 } });
      expect(agentIssued.status(), await agentIssued.text()).toBe(201);
      const agentToken = (await agentIssued.json()) as { id: string; token: string };
      tokenIds.push(agentToken.id);
      const rights = await owner.put(`/api/workspaces/${workspaceId}/agent-rights`, { ...json(), data: { tokenId: agentToken.id, access: "kein", areas: { Team: "propose" } } });
      expect(rights.status(), await rights.text()).toBe(200);

      // 1. Besitzer: sechs Karten angelegt, owner und type stehen in der Karte der Cloud.
      expect(await filenames(owner, workspaceId), "Workspace vor team init").toEqual([]);
      const first = teamInit(ownerToken.token, workspaceId, team, "--owner", "ops-lead");
      expect(first.code, first.stdout + first.stderr).toBe(0);
      const firstBody = JSON.parse(first.stdout) as TeamInitOutput;
      expect(firstBody).toMatchObject({ ok: true, team, area: `Team/${team}`, owner: "ops-lead", vorgeschlagen: [], uebersprungen: [] });
      expect(firstBody.angelegt, "angelegte Karten").toHaveLength(AREAS.length);
      expect(firstBody.maps.map((entry) => entry.status)).toEqual(AREAS.map(() => "angelegt"));
      const stored = await filenames(owner, workspaceId);
      expect([...stored].sort(), "Karten in der Cloud").toEqual([...firstBody.angelegt].sort());
      for (const name of AREAS) expect(stored.filter((file) => file.includes(team) && file.includes(name)), `Karte „${name}“`).toHaveLength(1);
      const overviewFile = firstBody.maps[0]!.path;
      const overview = await owner.get(`/api/mindmaps/${encodeURIComponent(overviewFile)}`, { headers: { Origin: API_ORIGIN, "X-BloomMD-Workspace-ID": workspaceId } });
      expect(overview.status(), await overview.text()).toBe(200);
      expect(((await overview.json()) as { frontmatter: Record<string, unknown> }).frontmatter).toMatchObject({ type: "team-bereich", owner: "ops-lead" });

      // 2. Zweiter Aufruf: alles übersprungen, keine Doppelten.
      const again = teamInit(ownerToken.token, workspaceId, team, "--owner", "ops-lead");
      expect(again.code, again.stdout + again.stderr).toBe(0);
      const againBody = JSON.parse(again.stdout) as TeamInitOutput;
      expect(againBody.angelegt).toEqual([]);
      expect(againBody.uebersprungen, "übersprungene Karten").toHaveLength(AREAS.length);
      expect([...(await filenames(owner, workspaceId))].sort(), "Karten nach dem zweiten Aufruf").toEqual([...stored].sort());

      // 3. Agent mit propose: Vorschläge statt Karten.
      const proposed = teamInit(agentToken.token, workspaceId, proposedTeam);
      expect(proposed.code, proposed.stdout + proposed.stderr).toBe(0);
      const proposedBody = JSON.parse(proposed.stdout) as TeamInitOutput;
      expect(proposedBody.angelegt).toEqual([]);
      expect(proposedBody.vorgeschlagen, "vorgeschlagene Karten").toHaveLength(AREAS.length);
      expect(proposedBody.maps.every((entry) => entry.status === "vorgeschlagen" && Boolean(entry.proposalId))).toBe(true);
      expect([...(await filenames(owner, workspaceId))].sort(), "Karten nach dem Vorschlag").toEqual([...stored].sort());

      // 4. Ungültiger Name: Exitcode 2 (Bedienfehler der CLI), nichts angelegt.
      const invalid = teamInit(ownerToken.token, workspaceId, "Ungültig Name");
      expect(invalid.code, invalid.stdout + invalid.stderr).toBe(2);
      expect(invalid.stderr).toContain("nicht erlaubt");
      expect([...(await filenames(owner, workspaceId))].sort(), "Karten nach ungültigem Namen").toEqual([...stored].sort());
    } finally {
      // Aufräumen mit eigener Frist, damit ein Fehler im Test nicht hinter dem Test-Timeout verschwindet.
      for (const tokenId of tokenIds) await owner.delete("/api/account/access-tokens", { ...json(), data: { tokenId }, timeout: 20_000 }).catch(() => undefined);
      const removed = await owner.post("/api/account/delete", { headers: { Origin: API_ORIGIN }, form: { confirmation: email, password: PASSWORD }, maxRedirects: 0, timeout: 20_000 }).catch(() => undefined);
      // Soft: a leftover account on the test system must be visible, without hiding the error of the case itself.
      expect.soft(decodeURIComponent(removed?.headers().location ?? ""), `Aufräumen: Konto gelöscht (Status ${removed?.status() ?? "keine Antwort"}; Limit: 5 Löschungen je Stunde und IP)`).toContain("account=deleted");
    }
  });
});
