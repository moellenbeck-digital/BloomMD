/**
 * Ticket #1311 — Umzug einer geprüften Karte über die Oberfläche: Markdown-Export, dann Import mehrerer Dateien auf einmal.
 * Der Prüfvermerk (`verified`) kommt unverändert an; ist der Text geändert, gilt die Prüfung als überholt.
 * Zwei getrennte Workspaces und der Weg per Agent-Token: tests/integration/owner-import-verified-t1311-db.integration.test.ts.
 */
import { readFile } from "node:fs/promises";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { hashWikiBody, parseWikiPage } from "../../../packages/core/src/wiki";

const PASSWORD = "Testpass12345";
const API_ORIGIN = (process.env.PLAYWRIGHT_BASE_URL?.trim() || `http://localhost:${process.env.PLAYWRIGHT_PORT ?? "3211"}`).replace(/\/$/, "");
const HEADERS = { Origin: API_ORIGIN };
const run = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const name = (part: string) => `t1311-${part}-${run}.md`;
const FILES = ["quelle", "gleich", "geaendert", "ohne"].map(name);

const body = "# Preise\n\n## Stand\n\nDer Preis ist 10.\n";
const contentHash = hashWikiBody(parseWikiPage("a.md", `---\ntitle: Preise\n---\n${body}`).content);
const SIGNED = `---\ntitle: Preise\ntype: concept\nverified:\n  - by: Ada\n    at: "2026-12-01"\n    content_hash: "${contentHash}"\n---\n${body}`;

async function stored(request: APIRequestContext, filename: string) {
  const response = await request.get(`/api/mindmaps/${encodeURIComponent(filename)}?format=markdown`, { headers: HEADERS });
  return response.ok() ? parseWikiPage(filename, await response.text()) : null;
}

async function signIn(page: Page, request: APIRequestContext) {
  const email = `e2e-t1311-${run}@bloommd.local`;
  const signup = await request.post("/api/auth/signup", { headers: HEADERS, form: { name: "E2E Test", email, password: PASSWORD, acceptTerms: "1", next: "/app" }, maxRedirects: 0 });
  expect(signup.status()).toBe(303);
  await page.addInitScript(() => window.localStorage.setItem("bloommd_onboarding_seen", "1"));
  await page.goto("/login?next=/app", { waitUntil: "domcontentloaded" });
  await page.getByLabel("E-Mail", { exact: true }).fill(email);
  await page.getByLabel("Passwort").fill(PASSWORD);
  await page.locator('form[action="/api/auth/login"]').evaluate((form) => (form as HTMLFormElement).requestSubmit());
  await expect(page.locator("#mindmap-canvas")).toBeVisible();
}

// Same request context as the test: it carries the session.
test.afterEach(async ({ request }) => {
  for (const filename of FILES) await request.delete(`/api/mindmaps/${encodeURIComponent(filename)}`, { headers: HEADERS });
});

test("@t1311 Export und Import mehrerer Karten: Prüfvermerk bleibt gültig, geänderter Text ist überholt", async ({ page, request }) => {
  test.setTimeout(120_000);
  const [source, same, changed, plain] = FILES as [string, string, string, string];
  await signIn(page, request);
  const created = await request.post("/api/mindmaps", { headers: HEADERS, data: { filename: source, markdown: SIGNED } });
  expect(created.ok(), `create: ${created.status()}`).toBe(true);
  // Precondition: the source counts as verified, or the test would prove nothing.
  expect((await stored(request, source))?.trustTier).toBe("verified");

  await page.reload();
  await page.getByTitle(/Open file browser|Datei-Browser/).click();
  await page.locator(`[data-testid="file-drawer-open-file"][data-filename="${source}"]`).press("Enter");
  await expect(page.locator('[data-testid="mindmap-node"][data-node-label="Stand"]').first()).toBeVisible();
  const download = page.waitForEvent("download");
  await page.getByTestId("toolbar-export").click();
  await page.getByTestId("export-markdown").click();
  const exported = await readFile(await (await download).path(), "utf8");
  expect(parseWikiPage(source, exported).trustTier).toBe("verified");

  const file = (filename: string, text: string) => ({ name: filename, mimeType: "text/markdown", buffer: Buffer.from(text) });
  await page.locator('[data-testid="toolbar"] input[type="file"]').setInputFiles([
    file(same, exported),
    file(changed, exported.replace("ist 10.", "ist 12.")),
    file(plain, "# Ohne Vermerk\n\nText\n"),
  ]);

  await expect.poll(async () => (await stored(request, plain))?.trustTier).toBe("unattributed");
  const moved = await stored(request, same);
  expect(moved?.trustTier).toBe("verified");
  expect(moved?.verified).toEqual(parseWikiPage(source, SIGNED).verified);
  expect((await stored(request, changed))?.trustTier).toBe("outdated");
});
