/**
 * Ticket #533 — Quellenpflicht für Wiki-Vorschläge (`propose`, `apply`, MCP, App). Alle Fälle tragen @t533.
 *
 * Läuft mit eigenem Server (`playwright.wiki-proposals-t533.config.ts`, `bun run --cwd apps/app test:e2e:wiki-proposals-t533`):
 * `BLOOMMD_WIKI_PROPOSALS_DIR` und `BLOOMMD_WIKI_DIR` zeigen auf Temp-Ordner (`wiki-proposals-t533-paths.ts`); die Review-Ansicht
 * Wiki → Vorschläge gibt es nur mit diesen Variablen, deshalb nicht gegen ein fremdes System per `PLAYWRIGHT_BASE_URL`.
 * Echte Dateien, echte API, kein `page.route`.
 *
 * K1 Vorschlag ohne Quelle zeigt „No source cited for concepts/bare.md“.
 * K2 „Freigeben“ ist deaktiviert, auch die API lehnt ab, `concepts/bare.md` wird nicht geschrieben.
 * K3 Vorschlag mit `sources:` zeigt keinen Fehler und lässt sich freigeben (Seite geschrieben).
 *
 * K4–K7 (Doku, CLI `propose`/`apply`, Durchlauf mit `sources:`) laufen ohne Server in `wiki-proposals-t533-cli.spec.ts`
 * und damit auch auf dem Testsystem (`playwright.testsystem.config.ts`).
 */
import { expect, test, type Page } from "@playwright/test";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { prepareT533, removeT533, T533_PROPOSALS_DIR, T533_WIKI_DIR } from "./wiki-proposals-t533-paths";

const BARE = "---\ntype: concept\n---\n# Bare\n";
const SOURCED = "---\ntype: concept\nsources:\n  - id: docs:t533\n---\n# Sourced\n\nMit Quelle.\n";
const NO_SOURCE_ERROR = "No source cited for concepts/bare.md";

const runId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const hash = (content: string) => `sha256:${createHash("sha256").update(content, "utf8").digest("hex")}`;

/** Legt eine offene Proposal-Datei an, wie sie `createWikiProposal` schreibt (beforeHash null: neue Seite). */
function seedProposal(pagePath: string, content: string): string {
  const id = randomUUID();
  const proposal = {
    version: 1,
    id,
    createdAt: "2026-12-03T10:00:00.000Z",
    status: "open",
    changes: [{ path: pagePath, content, reason: "t533", beforeHash: null, afterHash: hash(content) }],
  };
  writeFileSync(path.join(T533_PROPOSALS_DIR, `${id}.json`), JSON.stringify(proposal), "utf8");
  return id;
}

// Die Review-Ansicht lädt `/api/wiki/proposals`, das nur mit Sitzung antwortet (sonst 401, dann fehlt der Knopf „Vorschläge“).
// Anmeldung über den E2E-Bypass (BLOOMMD_E2E_AUTH_BYPASS=1, Konto nur als Sitzung); der Kontext von `page` teilt das Cookie.
async function login(page: Page) {
  const origin = `http://localhost:${process.env.PLAYWRIGHT_WIKI_PROPOSALS_PORT ?? "3313"}`;
  const response = await page.request.post("/api/auth/login", {
    headers: { origin },
    form: { email: `e2e-wiki-proposals-t533-${runId}@example.com`, password: "E2E-Wiki-t533-Passwort!", next: "/wiki" },
    maxRedirects: 0,
  });
  expect(response.status(), "Anmeldung über den E2E-Bypass").toBe(303);
}

async function openProposals(page: Page, id: string) {
  await login(page);
  await page.goto("/wiki");
  await page.getByRole("button", { name: /Vorschläge|Proposals/ }).first().click();
  await expect(page.getByTestId("wiki-proposals")).toBeVisible({ timeout: 60_000 });
  await page.locator(`[data-testid="wiki-proposal-item"][data-proposal-id="${id}"]`).click();
  await expect(page.locator(`[data-testid="wiki-proposal-detail"][data-proposal-id="${id}"]`)).toBeVisible();
}

const read = (file: string): string => readFileSync(file, "utf8");

test.describe("@t533 Quellenpflicht für Wiki-Vorschläge", () => {
  test.beforeEach(() => prepareT533());
  test.afterAll(() => removeT533());

  test("@t533 K1+K2 Vorschlag ohne Quelle: Fehlertext mit Pfad, Freigeben nicht möglich, Seite nicht geschrieben", async ({ page, request }) => {
    const id = seedProposal("concepts/bare.md", BARE);
    await openProposals(page, id);

    const invalid = page.getByTestId("wiki-proposal-invalid");
    await expect(invalid).toBeVisible();
    await expect(invalid).toContainText(NO_SOURCE_ERROR);

    await expect(page.getByTestId("wiki-proposal-approve")).toBeDisabled();

    // Auch ohne Oberfläche: Die API lehnt die Freigabe ab; die Seite entsteht nicht, der Vorschlag bleibt offen.
    const response = await request.post(`/api/wiki/proposals/${id}/approve`, { data: {}, headers: { Origin: new URL(page.url()).origin } });
    expect(response.ok(), `approve antwortete ${response.status()}`).toBe(false);
    expect(existsSync(path.join(T533_WIKI_DIR, "concepts", "bare.md"))).toBe(false);
    expect(JSON.parse(read(path.join(T533_PROPOSALS_DIR, `${id}.json`))).status).toBe("open");
  });

  test("@t533 K3 Vorschlag mit sources: kein Quellenfehler, Freigeben schreibt die Seite", async ({ page }) => {
    const id = seedProposal("concepts/sourced.md", SOURCED);
    await openProposals(page, id);

    await expect(page.getByTestId("wiki-proposal-invalid")).toHaveCount(0);
    await expect(page.getByTestId("wiki-proposal-no-sources")).toHaveCount(0);
    await expect(page.getByTestId("wiki-proposal-source")).toContainText("docs:t533");

    const approve = page.getByTestId("wiki-proposal-approve");
    await expect(approve).toBeEnabled();
    await approve.click();

    await expect(page.getByTestId("wiki-proposal-result")).toContainText(/Freigegeben und angewendet|Approved and applied/);
    expect(read(path.join(T533_WIKI_DIR, "concepts", "sourced.md"))).toContain("Mit Quelle.");
  });
});
