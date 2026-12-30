/**
 * Ticket #1507 — Deklariert die index.md `okf_version: "0.3"`, ist eine .md-Datei ohne `type` (README.md) keine Wiki-Seite:
 * nicht in Liste, Suche, Seitenzahl und Lint. In 0.2 bleibt sie Seite; Lint meldet `missing-type` mit dem Hinweis
 * „wird in v0.3 keine Seite“. Alle Fälle tragen @t1507.
 *
 * Eigener Server (`playwright.wiki-typlos-t1507.config.ts`, `bun run test:e2e:wiki-typlos-t1507`), echte API auf echten Dateien,
 * kein `page.route`. Jeder Fall schreibt das Bündel neu (`prepareT1507`): einmal als 0.3-, einmal als 0.2-Bündel.
 *
 * K1 0.3: Liste ohne README, Suche nach dem Wort aus der README ohne Treffer, typisierte Seite in Liste und Suche, Zähler „1 von 1“.
 * K2 0.3: `/api/wiki` (pageCount 1, README nicht in pages) und `bloommd-wiki lint` ohne `missing-type`.
 * K3 0.2: README in Liste und Suche, Zähler „2 von 2“; `/api/wiki` führt `missing-type` für README.md.
 * K4 0.2: `bloommd-wiki lint` nennt `missing-type` für README.md mit „wird in v0.3 keine Seite“.
 */
import { expect, test, type Page } from "@playwright/test";
import { spawnSync } from "node:child_process";
import { WIKI_CLI } from "./learnings-w0-paths";
import {
  prepareT1507,
  removeT1507,
  T1507_PAGE_TITLE,
  T1507_PAGE_WORD,
  T1507_README_TITLE,
  T1507_README_WORD,
  T1507_WIKI_DIR,
} from "./wiki-typlos-t1507-paths";

interface ApiWiki {
  status: { pageCount: number; okfVersion: string | null };
  pages: Array<{ path: string; issues: string[] }>;
}

async function openWiki(page: Page) {
  await page.goto("/wiki");
  await expect(page.getByTestId("wiki-search")).toBeVisible({ timeout: 60_000 });
}

const listButton = (page: Page, title: string) => page.getByRole("navigation").getByRole("button", { name: title });

async function search(page: Page, text: string) {
  await page.getByTestId("wiki-search").fill(text);
}

function lint(): string {
  const result = spawnSync("bun", [WIKI_CLI, "lint", T1507_WIKI_DIR], { encoding: "utf8", env: process.env, timeout: 60_000 });
  if (result.error) throw result.error;
  return result.stdout + result.stderr;
}

async function api(request: Parameters<Parameters<typeof test>[2]>[0]["request"]): Promise<ApiWiki> {
  const response = await request.get("/api/wiki");
  expect(response.ok()).toBe(true);
  return (await response.json()) as ApiWiki;
}

test.describe("@t1507 .md-Datei ohne type: in v0.3-Bündeln keine Seite", () => {
  test.afterAll(() => removeT1507());

  test("@t1507 K1 0.3: README fehlt in Liste und Suche, die typisierte Seite bleibt, Zähler zählt sie nicht", async ({ page }) => {
    prepareT1507("0.3");
    await openWiki(page);
    await expect(listButton(page, T1507_PAGE_TITLE)).toHaveCount(1);
    await expect(listButton(page, T1507_README_TITLE)).toHaveCount(0);
    await expect(page.getByText(/^1 von 1 seiten$/i)).toBeVisible();

    await search(page, T1507_README_WORD);
    await expect(listButton(page, T1507_README_TITLE)).toHaveCount(0);
    await expect(listButton(page, T1507_PAGE_TITLE)).toHaveCount(0);
    await expect(page.getByText(/^0 von 1 seiten$/i)).toBeVisible();

    await search(page, T1507_PAGE_WORD);
    await expect(listButton(page, T1507_PAGE_TITLE)).toHaveCount(1);
  });

  test("@t1507 K2 0.3: API zählt die README nicht, Lint meldet kein missing-type", async ({ request }) => {
    prepareT1507("0.3");
    const body = await api(request);
    expect(body.status).toMatchObject({ okfVersion: "0.3", pageCount: 1 });
    expect(body.pages.map((entry) => entry.path)).toEqual(["concepts/alpha.md"]);
    expect(body.pages.flatMap((entry) => entry.issues)).not.toContain("missing-type");
    const out = lint();
    expect(out).not.toContain("missing-type");
    expect(out).not.toContain("README.md");
  });

  test("@t1507 K3 0.2: README bleibt in Liste und Suche, Zähler 2 von 2, API führt missing-type", async ({ page, request }) => {
    prepareT1507("0.2");
    await openWiki(page);
    await expect(listButton(page, T1507_PAGE_TITLE)).toHaveCount(1);
    await expect(listButton(page, T1507_README_TITLE)).toHaveCount(1);
    await expect(page.getByText(/^2 von 2 seiten$/i)).toBeVisible();

    await search(page, T1507_README_WORD);
    await expect(listButton(page, T1507_README_TITLE)).toHaveCount(1);
    await expect(listButton(page, T1507_PAGE_TITLE)).toHaveCount(0);

    const body = await api(request);
    expect(body.status).toMatchObject({ okfVersion: "0.2", pageCount: 2 });
    expect(body.pages.find((entry) => entry.path === "README.md")?.issues).toContain("missing-type");
  });

  test("@t1507 K4 0.2: Lint nennt missing-type für README.md mit dem Hinweis „wird in v0.3 keine Seite“", () => {
    prepareT1507("0.2");
    const out = lint();
    expect(out).toContain("missing-type");
    expect(out).toContain("README.md");
    expect(out).toContain("wird in v0.3 keine Seite");
  });
});
