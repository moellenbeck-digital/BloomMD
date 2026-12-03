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
 * K4 Hilfe „OKF und LLM-Wiki“ (App-Hilfe `apps/app/content/docs/okf-wiki.md`, Marketing-Doku de/en), Abschnitt „KI-Vorschläge“:
 *    Vorschläge ohne Quelle werden abgelehnt; kein Satz sagt, die Quelle werde nicht erzwungen.
 * K5 CLI `bloommd-wiki propose` mit der Seite ohne Quelle: Exit ≠ 0, Meldung nennt den Pfad, keine proposal.json.
 *
 * Nicht geprüft: die gerenderte Hilfe-Seite (sie wird von der Marketing-App unter /docs ausgeliefert, diese Config startet nur
 * die App); K4 prüft deshalb die Markdown-Quellen, aus denen sie gerendert wird.
 */
import { expect, test, type Page } from "@playwright/test";
import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { WIKI_CLI } from "./learnings-w0-paths";
import { prepareT533, removeT533, T533_PROPOSALS_DIR, T533_WIKI_DIR } from "./wiki-proposals-t533-paths";

const REPO_ROOT = path.resolve(path.dirname(WIKI_CLI), "../../..");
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

function cli(args: string[]): { code: number; stdout: string; stderr: string } {
  const result = spawnSync("bun", [WIKI_CLI, ...args], { encoding: "utf8", env: process.env, timeout: 60_000 });
  if (result.error) throw result.error;
  return { code: result.status ?? -1, stdout: result.stdout, stderr: result.stderr };
}

const read = (file: string): string => readFileSync(file, "utf8");

/** Text des Abschnitts „## KI-Vorschläge“ / „## AI proposals“ bis zur nächsten Überschrift gleicher Ebene. */
function section(markdown: string, heading: RegExp): string {
  const lines = markdown.split("\n");
  const start = lines.findIndex((line) => /^##\s/.test(line) && heading.test(line));
  expect(start, `Abschnitt ${heading} fehlt`).toBeGreaterThanOrEqual(0);
  const end = lines.findIndex((line, index) => index > start && /^##\s/.test(line));
  return lines.slice(start + 1, end === -1 ? undefined : end).join("\n");
}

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

  test("@t533 K4 Hilfe „OKF und LLM-Wiki“, Abschnitt KI-Vorschläge: Ablehnung ohne Quelle, nirgends „nicht erzwungen“", () => {
    const appHelp = read(path.join(REPO_ROOT, "apps/app/content/docs/okf-wiki.md"));
    expect(appHelp).toMatch(/^title: OKF und LLM-Wiki$/m);
    const proposals = section(appHelp, /KI-Vorschläge/);
    expect(proposals).toMatch(/Quellenpflicht/);
    expect(proposals).toMatch(/Fehlt sie, wird der Vorschlag\s+mit dem Seitenpfad abgelehnt/);
    expect(proposals).toContain("„Freigeben“ ist nicht möglich");

    const docs = path.join(REPO_ROOT, "apps/marketing/content/docs");
    const marketingDe = read(path.join(docs, "okf-wiki.md"));
    expect(marketingDe).toMatch(/lehnen `propose` und `apply` mit dem Seitenpfad ab/);
    const marketingEn = read(path.join(docs, "okf-wiki-en.md"));
    expect(marketingEn).toMatch(/Without one, `propose`\s+and `apply` refuse with the page path/);

    // Kein Satz sagt das Gegenteil, weder in der App-Hilfe noch in der Marketing-Doku (de/en).
    const contrary = [
      /nicht erzwungen/i,
      /nicht durchgesetzt/i,
      /erzwingen diese Befehle nicht/i,
      /nicht verlangt/i,
      /do not require\s+a\s+source/i,
      /does not require a source/i,
      /not enforced/i,
    ];
    for (const [name, text] of [["App-Hilfe", appHelp], ["Marketing de", marketingDe], ["Marketing en", marketingEn]] as const) {
      for (const pattern of contrary) expect(text, `${name}: ${pattern}`).not.toMatch(pattern);
    }
  });

  test("@t533 K5 CLI propose mit Seite ohne Quelle: Exit ≠ 0, Meldung nennt den Pfad, keine proposal.json", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "bloommd-e2e-t533-cli-"));
    try {
      const wiki = path.join(dir, "w");
      const changes = path.join(dir, "changes.json");
      const proposal = path.join(dir, "proposal.json");
      expect(cli(["init", wiki, "T"]).code).toBe(0);
      writeFileSync(changes, JSON.stringify([{ path: "concepts/bare.md", content: BARE, reason: "t533" }]));

      const result = cli(["propose", wiki, changes, proposal]);
      expect(result.code, result.stdout + result.stderr).not.toBe(0);
      expect(result.stdout + result.stderr).toContain(NO_SOURCE_ERROR);
      expect(existsSync(proposal)).toBe(false);
      expect(readdirSync(dir).filter((name) => name.endsWith(".json")).sort()).toEqual(["changes.json"]);
      expect(existsSync(path.join(wiki, "concepts", "bare.md"))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
