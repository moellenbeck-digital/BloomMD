/**
 * Ticket #598 — Lesegrenze für Agent-Tokens in der App-API. Alle Fälle tragen @t598.
 *
 * Kriterien des Tickets und wie sie hier belegt sind:
 *  K1 Agentenrechte (Workspace → „Agenten verwalten“): Bereichszeile und Standardrecht lassen sich auf „Kein Zugriff“ setzen und
 *     speichern; der Wert steht nach dem Neuladen noch da. → Fall K1 (Klickoberfläche, Komponente `AgentTokenAccess`).
 *  K7 Vault (CLI, `kein` für einen Bereich): Abruf und Liste verhalten sich wie in der Cloud. → Fall K7 (Agenten-CLI, Temp-Vault).
 *
 * Nicht an einem System mit Dateispeicher prüfbar (K2–K6): Die Antworten der App-API für ein Token mit `kein` (Direktabruf,
 * Liste, Knoten, Weitergabelink, Historie, `read`/`propose`/`write`, Mensch sieht beide Karten) hängen am Datenbankmodus mit
 * Workspace und Agent-Token. Das Testsystem läuft im Dateimodus (`/api/mindmaps` → `storageMode: "filesystem"`, `/api/workspaces` →
 * „A cloud session is required.“). Diese Kriterien belegt `tests/integration/agent-token-read-limit-db.integration.test.ts`
 * (echte Route-Handler gegen Postgres, in der CI) — kein Oberflächentest.
 *
 * K1 mockt den Server der Agentenrechte (`/api/workspaces/<id>/agent-rights` u. a.) mit einem Zustand im Test: Die Spec belegt
 * die Oberfläche (Option „Kein Zugriff“ in beiden Auswahlfeldern, Speichern sendet `kein`, nach dem Neuladen steht der Wert
 * wieder da), nicht die Datenbank; die Speicherung selbst belegt der Integrationstest („kein can be saved per area and as default
 * through the rights API and is read back“). Jeder Fall legt seine Daten selbst an und räumt sie weg.
 */
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { WIKI_CLI } from "./learnings-w0-paths";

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

function uniqueEmail() {
  return `e2e-t598-${Date.now()}-${Math.random().toString(36).slice(2)}@bloommd.local`;
}

async function createAccount(request: APIRequestContext, email: string) {
  const response = await request.post("/api/auth/signup", {
    headers: { Origin: API_ORIGIN },
    form: { name: "T598 Owner", email, password: PASSWORD, acceptTerms: "1", next: "/app" },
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

type Access = "kein" | "read" | "propose" | "write";

test.describe("Lesegrenze für Agent-Tokens (#598)", () => {
  test("@t598 K1 Agentenrechte: „Kein Zugriff“ für Bereich und Standardrecht speichern, nach dem Neuladen noch da", async ({ page, request }) => {
    const email = uniqueEmail();
    await createAccount(request, email);
    await page.addInitScript(() => window.localStorage.setItem("bloommd_onboarding_seen", "1"));

    // Zustand des (gemockten) Servers: ein Agent-Token ohne gesetzte Rechte.
    let rights: { access: Access; areas: Record<string, Access> } = { access: "propose", areas: {} };
    let configured = false;
    const puts: Array<Record<string, unknown>> = [];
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
    await page.route(`**/api/workspaces/${workspace.id}/members`, (route) => route.fulfill(json({ members: [{ userId: "22222222-2222-4222-8222-222222222222", email, name: "T598 Owner", role: "owner", createdAt: "2026-08-20T10:00:00.000Z" }] })));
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
        configured = true;
        await route.fulfill(json({ rights }));
        return;
      }
      await route.fulfill(json({ tokens: [{ tokenId, tokenName: "t598 Token", agentName: "Agent T598", userEmail: email, scope: "write", rights, configured }] }));
    });

    await login(page, email);

    const openAgents = async () => {
      await page.getByTestId("workspace-manager-toggle").click();
      await page.getByRole("button", { name: "Agenten verwalten" }).click();
      const dialog = page.getByRole("dialog", { name: "Agenten verwalten" });
      await expect(dialog).toBeVisible();
      const section = dialog.getByTestId("agent-token-rights");
      await expect(section).toBeVisible();
      return section;
    };

    let section = await openAgents();
    // „Kein Zugriff“ steht zur Wahl, für das Standardrecht und für eine Bereichszeile.
    const defaultSelect = section.getByLabel("Standardrecht");
    await expect(defaultSelect.locator("option")).toContainText(["Kein Zugriff", "Nur lesen", "Vorschlagen", "Direkt schreiben"]);
    await defaultSelect.selectOption({ label: "Kein Zugriff" });
    await section.getByRole("button", { name: "Bereich hinzufügen" }).click();
    await section.getByRole("textbox", { name: "Bereich", exact: true }).fill("Privat");
    const areaSelect = section.getByLabel("Bereich Privat");
    await areaSelect.selectOption({ label: "Kein Zugriff" });
    await section.getByRole("button", { name: "Rechte speichern" }).click();
    await expect(page.getByRole("status")).toContainText("Gespeichert.");
    expect(puts).toHaveLength(1);
    expect(puts[0]).toMatchObject({ tokenId, access: "kein", areas: { Privat: "kein" } });

    // Neu laden: Der Wert kommt vom Server und steht wieder in beiden Feldern.
    await page.reload();
    await expect(page.locator("#mindmap-canvas")).toBeVisible();
    section = await openAgents();
    await expect(section.getByLabel("Standardrecht")).toHaveValue("kein");
    await expect(section.getByRole("textbox", { name: "Bereich", exact: true })).toHaveValue("Privat");
    await expect(section.getByLabel("Bereich Privat")).toHaveValue("kein");
    await expect(section.getByLabel("Standardrecht").locator("option:checked")).toHaveText("Kein Zugriff");
  });

  test("@t598 K7 Vault (CLI): ein Bereich mit kein verhält sich bei Abruf und Liste wie ein erfundener Name", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "bloommd-e2e-t598-"));
    const v = path.join(dir, "vault");
    const SECRET = "Quarkstrudel";
    const PRIVATE = "Privat/Team A – X.md";
    const OPEN = "Offen/Karte.md";
    const map = (title: string, text: string) => `# ${title} <!-- bloommd:id=root01 -->\n\n## ${text} <!-- bloommd:id=n01 -->\n\nText ${text}\n`;
    const env = (key: string): NodeJS.ProcessEnv => {
      const e: NodeJS.ProcessEnv = { ...process.env };
      e.BLOOMMD_AGENT_KEY = key;
      return e;
    };
    try {
      for (const folder of ["Privat", "Offen"]) mkdirSync(path.join(v, folder), { recursive: true });
      writeFileSync(path.join(v, PRIVATE), map("Team A – X", SECRET));
      writeFileSync(path.join(v, OPEN), map("Karte", "Offenwort"));
      const setup = spawnSync("bun", [WIKI_CLI, "agent", "setup", v, "--agent", "T598", "--access", "read", "--area", "Privat=kein"], { encoding: "utf8", timeout: 60_000 });
      expect(setup.status, setup.stdout + setup.stderr).toBe(0);
      const key = (JSON.parse(setup.stdout) as { schluessel: string }).schluessel;

      const mcp = (name: string, args: Record<string, unknown>): { isError: boolean; text: string } => {
        const lines = [
          { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "t598", version: "1" } } },
          { jsonrpc: "2.0", method: "notifications/initialized" },
          { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name, arguments: { ...args, target: "vault" } } },
        ].map((line) => JSON.stringify(line)).join("\n");
        const run = spawnSync("bun", [WIKI_CLI, "agent", "mcp", "--vault", v, "--name", "T598"], { encoding: "utf8", input: `${lines}\n`, timeout: 30_000, env: env(key) });
        const answer = run.stdout.split("\n").filter(Boolean).map((l) => JSON.parse(l) as { id?: number; result?: { isError?: boolean; content: { text: string }[] } }).find((m) => m.id === 2);
        expect(answer, run.stdout + run.stderr).toBeDefined();
        return { isError: answer!.result!.isError ?? false, text: answer!.result!.content[0]?.text ?? "" };
      };

      // Abruf: dieselbe Antwort wie für einen erfundenen Namen, kein Inhalt.
      const read = mcp("bloommd_get_map", { path: PRIVATE });
      expect(read.isError).toBe(true);
      expect(read.text).not.toContain(SECRET);
      const invented = mcp("bloommd_get_map", { path: "Privat/Team A – Y.md" });
      expect(invented.text.replace("Team A – Y", "Team A – X")).toBe(read.text);

      // Liste: weder die Karte noch der Bereichsname; die offene Karte steht darin.
      const overview = mcp("bloommd_overview", {});
      expect(overview.text).not.toContain("Team A");
      expect(overview.text).not.toContain("Privat");
      expect(overview.text).toContain("Karte");
      const search = mcp("bloommd_search", { query: SECRET });
      expect(JSON.parse(search.text).hits).toEqual([]);
      const files = spawnSync("bun", [WIKI_CLI, "agent", "search", SECRET, "--vault", v], { encoding: "utf8", timeout: 30_000, env: env(key) });
      expect(files.status, files.stdout + files.stderr).toBe(0);
      expect(JSON.parse(files.stdout).anzahl).toBe(0);
      expect(files.stdout).not.toContain("Team A");

      // Gegenprobe: der offene Bereich bleibt les- und findbar.
      const open = mcp("bloommd_get_map", { path: OPEN });
      expect(open.isError, open.text).toBe(false);
      expect(open.text).toContain("Offenwort");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
