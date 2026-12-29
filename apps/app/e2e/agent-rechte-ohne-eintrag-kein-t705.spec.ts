/**
 * Ticket #705 — E4 = V2 durchsetzen: Ohne eigenes Recht gilt „kein“ (Cloud und Vault). Alle Fälle tragen @t705.
 *
 * Kriterien des Tickets und wie sie hier belegt sind:
 *  K2 Cloud: „Agenten verwalten“ zeigt ein neues Token ohne gesetzte Rechte mit „Kein Zugriff“ (Hinweis „Noch nichts gesetzt: kein
 *     Zugriff“); ein ausdrücklich gesetztes „Vorschlagen“ lässt sich speichern und wird als `propose` gesendet. → Fall K2 (Klickoberfläche).
 *  K2 Cloud: `agent rights --cloud` zeigt ein Token ohne Eintrag mit „kein (kein Eintrag)“, ein Token mit Eintrag unverändert. → Fall K2b
 *     (Agenten-CLI gegen einen kleinen Stand-in-Server der Besitzer-Routen).
 *  K3 Cloud: Ein Token mit ausdrücklich gesetztem „propose“ verhält sich unverändert. → Fall K2b (zweites Token, kein Hinweis) und K2
 *     (Speichern von „Vorschlagen“); das Verhalten selbst belegt der Integrationstest.
 *  V2 Vault: `agent setup` ohne `--access` setzt `kein`; eine kaputte `agent.json` gibt `kein` mit Meldung auf stderr. → Fälle V2, V3.
 *
 * Nicht an einem System mit Dateispeicher prüfbar (K1: Karten in keinem Bereich finden, 403 `AGENT_NO_ACCESS` beim Anlegen oder
 * Vorschlagen): Das hängt am Datenbankmodus mit Workspace und Agent-Token (das Testsystem läuft im Dateimodus). Diese Kriterien
 * belegt `tests/integration/agent-token-rights-db.integration.test.ts` (echte Route-Handler gegen Postgres, in der CI); kein
 * Oberflächentest. K2 mockt den Server der Agentenrechte mit einem Zustand im Test: die Spec belegt die Oberfläche, nicht die Datenbank.
 */
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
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

type Access = "kein" | "read" | "propose" | "write";

function uniqueEmail() {
  return `e2e-t705-${Date.now()}-${Math.random().toString(36).slice(2)}@bloommd.local`;
}

async function createAccount(request: APIRequestContext, email: string) {
  const response = await request.post("/api/auth/signup", {
    headers: { Origin: API_ORIGIN },
    form: { name: "T705 Owner", email, password: PASSWORD, acceptTerms: "1", next: "/app" },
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

test.describe("Ohne eigenes Recht gilt kein (#705)", () => {
  test("@t705 K2 Agenten verwalten: ein neues Token zeigt „Kein Zugriff“; „Vorschlagen“ lässt sich ausdrücklich setzen", async ({ page, request }) => {
    const email = uniqueEmail();
    await createAccount(request, email);
    await page.addInitScript(() => window.localStorage.setItem("bloommd_onboarding_seen", "1"));

    // Zustand des (gemockten) Servers: ein neues Agent-Token ohne Zeile; der Server meldet „kein“ und nicht eingerichtet.
    let rights: { access: Access; areas: Record<string, Access> } = { access: "kein", areas: {} };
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
    await page.route(`**/api/workspaces/${workspace.id}/members`, (route) => route.fulfill(json({ members: [{ userId: "22222222-2222-4222-8222-222222222222", email, name: "T705 Owner", role: "owner", createdAt: "2026-08-20T10:00:00.000Z" }] })));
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
      await route.fulfill(json({ tokens: [{ tokenId, tokenName: "t705 Token", agentName: "Agent T705", userEmail: email, scope: "write", rights, configured }] }));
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
    // Das neue Token steht auf „Kein Zugriff“, mit Hinweis; nichts ist gespeichert.
    await expect(section).toContainText("Agent T705");
    await expect(section).toContainText("Noch nichts gesetzt: kein Zugriff");
    await expect(section.getByLabel("Standardrecht")).toHaveValue("kein");
    await expect(section.getByLabel("Standardrecht").locator("option:checked")).toHaveText("Kein Zugriff");
    expect(puts).toHaveLength(0);

    // Ausdrücklich „Vorschlagen“ setzen (altes Verhalten bewusst wieder herstellen): gesendet wird `propose`.
    await section.getByLabel("Standardrecht").selectOption({ label: "Vorschlagen" });
    await section.getByRole("button", { name: "Rechte speichern" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Gespeichert." })).toBeVisible();
    expect(puts).toHaveLength(1);
    expect(puts[0]).toMatchObject({ tokenId, access: "propose", areas: {} });

    // Neu laden: der gesetzte Wert kommt vom Server, der Hinweis „Noch nichts gesetzt“ ist weg.
    await page.reload();
    await expect(page.locator("#mindmap-canvas")).toBeVisible();
    section = await openAgents();
    await expect(section.getByLabel("Standardrecht")).toHaveValue("propose");
    await expect(section).not.toContainText("Noch nichts gesetzt");
  });

  test("@t705 K2b agent rights --cloud: ein Token ohne Eintrag erscheint als „kein (kein Eintrag)“, ein Token mit propose unverändert", async () => {
    const tokens = [
      { tokenId: "t-neu", tokenName: "Neu Token", agentName: "Neu", scope: "write", configured: false, rights: { access: "kein", areas: {} } },
      { tokenId: "t-alt", tokenName: "Alt Token", agentName: "Alt", scope: "write", configured: true, rights: { access: "propose", areas: {} } },
    ];
    const server = createServer((req, res) => {
      res.setHeader("content-type", "application/json");
      if (req.method === "GET" && req.url?.endsWith("/agent-rights") && req.headers.authorization === "Bearer owner-token") {
        res.end(JSON.stringify({ tokens }));
        return;
      }
      res.statusCode = 404;
      res.end("{}");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const home = mkdtempSync(path.join(tmpdir(), "bloommd-e2e-t705-home-"));
    try {
      const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      // Asynchron: spawnSync würde den Stand-in-Server im selben Prozess blockieren.
      const run = await new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve, reject) => {
        const child = spawn("bun", [WIKI_CLI, "agent", "rights", "--cloud", url, "--workspace", workspace.id], { env: { ...process.env, HOME: home, BLOOMMD_TOKEN: "owner-token" } });
        let stdout = "";
        let stderr = "";
        const timer = setTimeout(() => child.kill("SIGKILL"), 60_000);
        child.stdout.on("data", (chunk) => (stdout += chunk));
        child.stderr.on("data", (chunk) => (stderr += chunk));
        child.on("error", reject);
        child.on("close", (status) => {
          clearTimeout(timer);
          resolve({ status, stdout, stderr });
        });
      });
      expect(run.status, run.stdout + run.stderr).toBe(0);
      const list = JSON.parse(run.stdout) as Array<{ agent: string; configured: boolean; rights: { access: string }; recht?: string }>;
      expect(list.find((entry) => entry.agent === "Neu")).toMatchObject({ configured: false, rights: { access: "kein" }, recht: "kein (kein Eintrag)" });
      const old = list.find((entry) => entry.agent === "Alt")!;
      expect(old).toMatchObject({ configured: true, rights: { access: "propose" } });
      expect(old.recht).toBeUndefined();
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("@t705 V2 Vault (CLI): agent setup ohne --access gibt kein; --area öffnet nur diesen Bereich", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "bloommd-e2e-t705-"));
    const v = path.join(dir, "vault");
    const SECRET = "Quarkstrudel";
    const map = (title: string, text: string) => `# ${title} <!-- bloommd:id=root01 -->\n\n## ${text} <!-- bloommd:id=n01 -->\n\nText ${text}\n`;
    try {
      for (const folder of ["Privat", "Offen"]) mkdirSync(path.join(v, folder), { recursive: true });
      writeFileSync(path.join(v, "Privat/Geheim.md"), map("Geheim", SECRET));
      writeFileSync(path.join(v, "Offen/Karte.md"), map("Karte", "Offenwort"));
      const setup = spawnSync("bun", [WIKI_CLI, "agent", "setup", v, "--agent", "T705", "--area", "Offen=read"], { encoding: "utf8", timeout: 60_000 });
      expect(setup.status, setup.stdout + setup.stderr).toBe(0);
      const parsed = JSON.parse(setup.stdout) as { schluessel: string; rights: { access: string; areas: Record<string, string> } };
      expect(parsed.rights).toEqual({ access: "kein", areas: { Offen: "read" } });

      const mcp = (name: string, args: Record<string, unknown>): { isError: boolean; text: string } => {
        const lines = [
          { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "t705", version: "1" } } },
          { jsonrpc: "2.0", method: "notifications/initialized" },
          { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name, arguments: { ...args, target: "vault" } } },
        ].map((line) => JSON.stringify(line)).join("\n");
        const run = spawnSync("bun", [WIKI_CLI, "agent", "mcp", "--vault", v, "--name", "T705"], { encoding: "utf8", input: `${lines}\n`, timeout: 30_000, env: { ...process.env, BLOOMMD_AGENT_KEY: parsed.schluessel } });
        const answer = run.stdout.split("\n").filter(Boolean).map((l) => JSON.parse(l) as { id?: number; result?: { isError?: boolean; content: { text: string }[] } }).find((m) => m.id === 2);
        expect(answer, run.stdout + run.stderr).toBeDefined();
        return { isError: answer!.result!.isError ?? false, text: answer!.result!.content[0]?.text ?? "" };
      };

      // Ohne eigenes Recht (Bereich Privat): wie eine Karte, die es nicht gibt; keine Treffer.
      const hidden = mcp("bloommd_get_map", { path: "Privat/Geheim.md" });
      expect(hidden.isError).toBe(true);
      expect(hidden.text).not.toContain(SECRET);
      expect(JSON.parse(mcp("bloommd_search", { query: SECRET }).text).hits).toEqual([]);
      // Der Bereich mit eigenem Recht bleibt lesbar.
      const open = mcp("bloommd_get_map", { path: "Offen/Karte.md" });
      expect(open.isError, open.text).toBe(false);
      expect(open.text).toContain("Offenwort");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("@t705 V3 Vault (CLI): eine kaputte agent.json gibt kein und die Meldung „agent.json ungültig – kein Zugriff“ auf stderr", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "bloommd-e2e-t705-"));
    const v = path.join(dir, "vault");
    try {
      mkdirSync(path.join(v, "Offen"), { recursive: true });
      mkdirSync(path.join(v, ".bloommd"), { recursive: true });
      writeFileSync(path.join(v, "Offen/Karte.md"), `# Karte <!-- bloommd:id=root01 -->\n\n## Offenwort <!-- bloommd:id=n01 -->\n\nText\n`);
      // Eine alte Datei ohne gültigen Wert und eine kaputte Datei: beide geben kein, nichts ist lesbar.
      for (const content of ["{kaputt", JSON.stringify({ areas: { Offen: "write" } })]) {
        writeFileSync(path.join(v, ".bloommd", "agent.json"), content);
        const run = spawnSync("bun", [WIKI_CLI, "agent", "search", "Offenwort", "--vault", v], { encoding: "utf8", timeout: 30_000, env: { ...process.env, BLOOMMD_AGENT_KEY: "" } });
        // Ohne Schlüssel gelten die Altrechte der agent.json: hier ungültig, also kein.
        expect(run.stderr + run.stdout).toContain("agent.json ungültig – kein Zugriff, neu einrichten mit `agent setup`");
        expect(run.stdout).not.toContain("Karte.md");
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
