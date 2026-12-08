/**
 * Ticket #636 (W9-8) — die Liste „wartet auf Freigabe“ in der App (`/freigabe`): ein Mensch gibt eine Map frei oder lehnt sie ab.
 * Alle Fälle tragen @t636. Die Agentenwege (Vault-CLI, MCP, Prüferliste, Selbstfreigabe, Reset) prüft `freigabe-vault-t636.spec.ts`.
 *
 *  K8  Ein Mensch gibt in der App über die Liste frei; danach steht die Map mit `freigabe: freigegeben`, `freigegeben_von`, `freigegeben_am`
 *      im Dokument und verschwindet aus der Liste.
 *  K9  Ablehnen setzt `freigabe: abgelehnt`; die Map verschwindet aus der Liste.
 *  Z5  Der Autor einer Map (`autor` = angemeldeter Mensch) kann sie nicht freigeben: Knopf gesperrt mit Grund, die API lehnt mit `selbstfreigabe` ab.
 *  Z6  Nur Menschen: ein Aufruf ohne Sitzung wird nicht bedient.
 *
 * Der Dateimodus des Testsystems kennt keine Bereichsordner (ein `/` im Namen wird zu `-`); die Liste zeigt dort alle Bereiche. Die Bereichsfilter
 * und die Prüferlisten (`reviewers` im index.md, Vererbung) belegen die Bun-Tests (`knowledge-release.test.ts`) und der Vault-Lauf.
 * Die Fälle legen Karten `e2e-t636-*` an und löschen sie wieder.
 */
import { expect, test, type APIRequestContext } from "@playwright/test";

const ORIGIN = (process.env.PLAYWRIGHT_BASE_URL?.trim() || `http://localhost:${process.env.PLAYWRIGHT_PORT ?? "3211"}`).replace(/\/$/, "");
const HEADERS = { origin: ORIGIN };
const runId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const EMAIL = `e2e-t636-${runId}@example.com`;

async function login(request: APIRequestContext) {
  const response = await request.post("/api/auth/login", { headers: HEADERS, form: { email: EMAIL, password: "E2E-Freigabe-t636-Passwort!", next: "/app" }, maxRedirects: 0 });
  expect(response.status(), "Anmeldung über den E2E-Bypass").toBe(303);
}

const nameOf = (filePath: string) => filePath.split(/[\\/]/).pop() ?? filePath;

function wissen(title: string, extra: string[] = []): string {
  return ["---", `title: ${title}`, "status: neu", "owner: team", "review_by: 2099-01-01", "source: Ticket 636", 'freigabe: "zur-freigabe"', ...extra, "---", `# ${title}`, "", "## Regel", "", `Text ${title}`, ""].join("\n");
}

async function create(request: APIRequestContext, title: string, extra: string[] = []): Promise<string> {
  const response = await request.post("/api/mindmaps", { headers: HEADERS, data: { filename: `${title}.md`, markdown: wissen(title, extra) } });
  expect(response.status(), await response.text()).toBe(201);
  return nameOf(((await response.json()) as { filePath: string }).filePath);
}

async function frontmatterOf(request: APIRequestContext, file: string): Promise<string> {
  const response = await request.get(`/api/mindmaps?file=${encodeURIComponent(file)}`);
  expect(response.ok()).toBe(true);
  return JSON.stringify(((await response.json()) as { frontmatter: unknown }).frontmatter);
}

async function remove(request: APIRequestContext, files: string[]) {
  for (const file of files) await request.delete(`/api/mindmaps/${encodeURIComponent(file)}`, { headers: HEADERS, data: {}, timeout: 20_000 }).catch(() => undefined);
}

test.describe("Freigabe in der App (#636)", () => {
  // The first visit compiles the page under `next dev`: a cold start needs more than the default 30 s.
  test.setTimeout(120_000);

  test("@t636 K8 ein Mensch gibt über die Liste frei; danach verschwindet die Map aus der Liste", async ({ page }) => {
    const request = page.request;
    await login(request);
    const title = `e2e-t636-frei-${runId}`;
    const file = await create(request, title);
    try {
      await page.goto("/freigabe");
      const item = page.getByTestId("release-item").filter({ hasText: title });
      await expect(item).toHaveCount(1, { timeout: 90_000 });
      await expect(item.getByTestId("release-approve")).toBeEnabled();
      await item.getByTestId("release-approve").click();
      await expect(page.getByTestId("release-notice")).toBeVisible();
      await expect(page.getByTestId("release-item").filter({ hasText: title })).toHaveCount(0);
      const written = await frontmatterOf(request, file);
      expect(written).toContain("freigegeben");
      expect(written).toContain(EMAIL);
      expect(written).toMatch(/freigegeben_am[^0-9]+\d{4}-\d{2}-\d{2}/);
      expect(written).not.toContain("zur-freigabe");
    } finally {
      await remove(request, [file]);
    }
  });

  test("@t636 K9 ablehnen setzt abgelehnt; die Map verschwindet aus der Liste", async ({ page }) => {
    const request = page.request;
    await login(request);
    const title = `e2e-t636-abgelehnt-${runId}`;
    const file = await create(request, title);
    try {
      await page.goto("/freigabe");
      const item = page.getByTestId("release-item").filter({ hasText: title });
      await expect(item).toHaveCount(1, { timeout: 90_000 });
      await item.getByTestId("release-reject").click();
      await expect(page.getByTestId("release-notice")).toBeVisible();
      await expect(page.getByTestId("release-item").filter({ hasText: title })).toHaveCount(0);
      expect(await frontmatterOf(request, file)).toContain("abgelehnt");
    } finally {
      await remove(request, [file]);
    }
  });

  test("@t636 Z5 der Autor einer Map gibt sie nicht frei: Knopf gesperrt mit Grund, die API lehnt mit selbstfreigabe ab", async ({ page }) => {
    const request = page.request;
    await login(request);
    const title = `e2e-t636-eigen-${runId}`;
    const file = await create(request, title, [`autor: "${EMAIL}"`]);
    try {
      await page.goto("/freigabe");
      const item = page.getByTestId("release-item").filter({ hasText: title });
      await expect(item).toHaveCount(1, { timeout: 90_000 });
      await expect(item.getByTestId("release-approve")).toBeDisabled();
      await expect(item.getByTestId("release-reason")).toBeVisible();
      const refused = await request.post("/api/knowledge-release", { headers: HEADERS, data: { filename: file, action: "freigeben" } });
      expect(refused.status()).toBe(403);
      expect(await refused.json()).toMatchObject({ ok: false, code: "selbstfreigabe" });
      expect(await frontmatterOf(request, file)).toContain("zur-freigabe");
    } finally {
      await remove(request, [file]);
    }
  });

  test("@t636 Z6 ohne Anmeldung wird die Liste nicht geliefert", async ({ playwright }) => {
    const anonymous = await playwright.request.newContext({ baseURL: ORIGIN });
    try {
      const response = await anonymous.get("/api/knowledge-release");
      expect([401, 403]).toContain(response.status());
    } finally {
      await anonymous.dispose();
    }
  });
});
