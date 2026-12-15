/**
 * Ticket #535 — „ohne Quelle“ meint überall dasselbe: Die Seite nennt keine Quelle (`sources`). Alle Fälle tragen @t535.
 *
 * Kriterien des Tickets:
 *  K1 `bloommd-wiki status`: Eine Seite MIT Quelle (ohne `generated`/`verified`) zählt nicht als „ohne Quelle“.
 *  K2 `bloommd-wiki status`: Die Stufe ohne `generated`/`verified` heißt „ohne Herkunftsangabe“; die Zeile enthält nirgends
 *     mehr „ohne Quelle“; JSON `trustCounts.unattributed` bleibt.
 *  K3 Suchfilter „Nur Seiten mit Problemen“ (`searchWikiBundle` mit `onlyProblems`): eine Seite mit Quelle erscheint nicht
 *     allein wegen fehlendem `generated`; eine Seite ohne Quelle erscheint auch mit `generated`.
 *  K4 Doku (Marketing de/en) erklärt den Unterschied „ohne Herkunftsangabe“ / „ohne Quelle“.
 *  K5 Wiki-Ansicht `/wiki` am ausgerollten System (Mock-API, Muster `wiki-verification-t532.spec.ts`): „Nur Seiten mit Problemen“
 *     zeigt nur die Seite ohne Quelle (Gegenprobe; die Wiki-Ansicht war schon quellenbasiert).
 *
 * K1–K4 laufen ohne Server (CLI und Core-Suche aus dem Repo, je Fall ein Temp-Ordner, danach entfernt; Muster
 * `wiki-proposals-t533-cli.spec.ts`), K5 gegen `PLAYWRIGHT_BASE_URL`.
 *
 * Nicht geprüft: die Release-CLI `bloommd-wiki` (macOS-Binary) — geprüft wird der Quellstand im Repo (`packages/wiki-cli`),
 * der auch im Dev-Release steckt. Das Testsystem liefert nur die Web-App aus.
 */
import { expect, test, type Page } from "@playwright/test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { WIKI_CLI } from "./learnings-w0-paths";

const REPO_ROOT = path.resolve(path.dirname(WIKI_CLI), "../../..");
const CORE_DIR = path.join(REPO_ROOT, "packages/core/src");

// Beispieldaten wie im Ticket.
const WITH_SOURCE = "---\ntype: concept\nsources:\n  - id: spec\n    resource: https://example.com/spec\n---\n# With Source\n\nHat eine Quelle.\n";
const NO_SOURCE = "---\ntype: concept\ngenerated:\n  by: demo-agent\n  at: 2026-12-01T10:00:00Z\n---\n# No Source\n\nHat keine Quelle.\n";
const NO_SOURCE_NO_GENERATED = "---\ntype: concept\n---\n# Bare\n\nHat weder Quelle noch Herkunft.\n";

function cli(args: string[]): { code: number; stdout: string; stderr: string } {
  const result = spawnSync("bun", [WIKI_CLI, ...args], { encoding: "utf8", env: process.env, timeout: 60_000 });
  if (result.error) throw result.error;
  return { code: result.status ?? -1, stdout: result.stdout, stderr: result.stderr };
}

/** Frisches Bundle mit genau den angegebenen Seiten (Pfad → Inhalt) in eigenem Temp-Ordner; `dir` räumt der Aufrufer weg. */
function bundle(pages: Record<string, string>): { dir: string; wiki: string } {
  const dir = mkdtempSync(path.join(tmpdir(), "bloommd-e2e-t535-"));
  const wiki = path.join(dir, "w");
  expect(cli(["init", wiki, "T535"]).code).toBe(0);
  mkdirSync(path.join(wiki, "concepts"), { recursive: true });
  for (const [name, content] of Object.entries(pages)) writeFileSync(path.join(wiki, "concepts", name), content);
  return { dir, wiki };
}

// `status` endet mit Exit 1, solange `lint` Befunde meldet (hier: Seite nicht in index.md verlinkt); geprüft wird die Ausgabe.
function trustLine(stdout: string): string {
  const line = stdout.split("\n").find((entry) => entry.startsWith("Vertrauen:"));
  expect(line, `Zeile „Vertrauen:“ fehlt in:\n${stdout}`).toBeDefined();
  return line as string;
}

/** Seitenpfade, die der Suchfilter `onlyProblems` liefert (Core `searchWikiBundle`, aus dem Repo-Quelltext). */
function problemPages(wiki: string): string[] {
  const script = mkdtempSync(path.join(tmpdir(), "bloommd-e2e-t535-script-"));
  try {
    const file = path.join(script, "problems.ts");
    writeFileSync(
      file,
      [
        `import { readWikiBundle } from ${JSON.stringify(path.join(CORE_DIR, "wiki"))};`,
        `import { searchWikiBundle } from ${JSON.stringify(path.join(CORE_DIR, "wiki-search"))};`,
        `const bundle = await readWikiBundle(process.argv[2]);`,
        `const hits = searchWikiBundle(bundle, { onlyProblems: true });`,
        `console.log(JSON.stringify(hits.map((hit) => hit.page.path).filter((p) => p.startsWith("concepts/")).sort()));`,
      ].join("\n"),
    );
    const result = spawnSync("bun", [file, wiki], { encoding: "utf8", timeout: 60_000 });
    expect(result.status, result.stdout + result.stderr).toBe(0);
    return JSON.parse(result.stdout.trim().split("\n").pop() as string) as string[];
  } finally {
    rmSync(script, { recursive: true, force: true });
  }
}

test.describe("@t535 „ohne Quelle“ hängt an Quellen (CLI, Suche, Doku, Wiki-Ansicht)", () => {
  test("@t535 K1 status: Seite MIT Quelle (kein generated) zählt als „ohne Herkunftsangabe“, nicht als „ohne Quelle“", () => {
    const { dir, wiki } = bundle({ "with-source.md": WITH_SOURCE });
    try {
      const result = cli(["status", wiki]);
      expect(result.stdout).toMatch(/· 1 Quellen/);
      const line = trustLine(result.stdout);
      expect(line).toContain("1 ohne Herkunftsangabe");
      expect(line).not.toMatch(/ohne Quelle/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("@t535 K2 status: Seite ohne Quelle, aber mit generated, zählt „ungeprüft“; Zeile enthält nie „ohne Quelle“; JSON bleibt", () => {
    const { dir, wiki } = bundle({ "no-source.md": NO_SOURCE });
    try {
      const result = cli(["status", wiki]);
      expect(result.stdout).toMatch(/· 0 Quellen/);
      const line = trustLine(result.stdout);
      expect(line).toContain("1 ungeprüft");
      expect(line).toContain("0 ohne Herkunftsangabe");
      expect(line).not.toMatch(/ohne Quelle/);

      const json = cli(["status", wiki, "--format", "json"]);
      const parsed = JSON.parse(json.stdout) as { status: { trustCounts: Record<string, number>; sourceCount: number } };
      expect(parsed.status.sourceCount).toBe(0);
      expect(parsed.status.trustCounts).toMatchObject({ generated: 1, unattributed: 0 });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("@t535 K2 status: Stufe ohne generated/verified und ohne Quelle heißt „ohne Herkunftsangabe“; JSON zählt `unattributed`", () => {
    const { dir, wiki } = bundle({ "bare.md": NO_SOURCE_NO_GENERATED });
    try {
      const result = cli(["status", wiki]);
      const line = trustLine(result.stdout);
      expect(line).toContain("1 ohne Herkunftsangabe");
      expect(line).not.toMatch(/ohne Quelle/);

      const json = cli(["status", wiki, "--format", "json"]);
      const parsed = JSON.parse(json.stdout) as { status: { trustCounts: Record<string, number> } };
      expect(parsed.status.trustCounts.unattributed).toBe(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("@t535 K3 Suchfilter „Nur Seiten mit Problemen“: Seite mit Quelle fehlt, Seiten ohne Quelle (mit und ohne generated) erscheinen", () => {
    const { dir, wiki } = bundle({
      "with-source.md": WITH_SOURCE,
      "no-source.md": NO_SOURCE,
      "bare.md": NO_SOURCE_NO_GENERATED,
    });
    try {
      expect(problemPages(wiki)).toEqual(["concepts/bare.md", "concepts/no-source.md"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("@t535 K3 Gegenprobe: nur die Seite mit Quelle im Bundle → Problemfilter leer", () => {
    const { dir, wiki } = bundle({ "with-source.md": WITH_SOURCE });
    try {
      expect(problemPages(wiki)).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("@t535 K4 Doku (Marketing de/en) trennt „ohne Herkunftsangabe“ von „ohne Quelle“", () => {
    const docs = path.join(REPO_ROOT, "apps/marketing/content/docs");
    const de = readFileSync(path.join(docs, "okf-wiki.md"), "utf8").replace(/\s+/g, " ");
    expect(de).toContain("ohne `generated` und ohne `verified` gilt als ohne Herkunftsangabe");
    expect(de).toContain("„Ohne Quelle“ heißt dagegen: Die Seite nennt keine Quelle (`sources`)");
    expect(de).not.toContain("eine Seite ohne Quelle gilt als ohne Angabe");

    const en = readFileSync(path.join(docs, "okf-wiki-en.md"), "utf8").replace(/\s+/g, " ");
    expect(en).toContain("neither `generated` nor `verified` counts as unattributed");
    expect(en).toContain("\"No source\" is a different thing: the page cites no source (`sources`)");
    expect(en).not.toContain("a page without a source counts as unattributed");
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// K5 — Wiki-Ansicht am ausgerollten System, `GET /api/wiki` per Mock (Form wie `src/app/api/wiki/route.ts`).

const SOURCED_PATH = "wiki/with-source.md";
const UNSOURCED_PATH = "wiki/no-source.md";
const SOURCED_TITLE = "T535 Mit Quelle";
const UNSOURCED_TITLE = "T535 Ohne Quelle";

function wikiPage(pagePath: string, title: string, withSource: boolean) {
  return {
    path: pagePath,
    title,
    type: "concept",
    updated: "2026-12-03",
    content: `# ${title}\n\nBeispieltext.\n`,
    sources: withSource ? [{ id: "spec", resource: "https://example.com/spec" }] : [],
    lifecycle: "stable",
    trustTier: withSource ? "unattributed" : "generated",
    generated: withSource ? null : { by: "demo-agent", at: "2026-12-01T10:00:00Z" },
    verified: [],
    staleAfter: null,
    expired: false,
    resources: [],
    previews: [],
    citations: withSource ? [{ id: "spec", resource: "https://example.com/spec", availability: "external" }] : [],
    citationSummary: { total: withSource ? 1 : 0, drifted: 0, unknown: 0, withoutHash: withSource ? 1 : 0, changed: 0, missing: 0 },
    tags: ["t535"],
    issues: [],
  };
}

const WIKI_RESPONSE = {
  enabled: true,
  sourceVerification: "verified",
  sourceMode: "live",
  status: {
    okfVersion: "0.2",
    pageCount: 2,
    sourceCount: 1,
    staleSourceCount: 0,
    missingSourceFileCount: 0,
    unmonitoredSourceCount: 0,
    pendingPageCount: 0,
    expiredPageCount: 0,
    statusCounts: { stable: 2, draft: 0, deprecated: 0 },
    trustCounts: { verified: 0, outdated: 0, generated: 1, unattributed: 1 },
    issueCount: 0,
  },
  index: "# Wiki\n",
  log: "## 2026-12-03\n- Beispiel\n",
  graph: {
    nodes: [
      { id: SOURCED_PATH, path: SOURCED_PATH, title: SOURCED_TITLE, kind: "concept", status: "stable", trustTier: "unattributed", citationCount: 1, missingProvenance: false },
      { id: UNSOURCED_PATH, path: UNSOURCED_PATH, title: UNSOURCED_TITLE, kind: "concept", status: "stable", trustTier: "generated", citationCount: 0, missingProvenance: true },
    ],
    edges: [],
  },
  graphHealth: { brokenLinks: 0, pagesWithoutProvenance: 1, concepts: 2 },
  pages: [wikiPage(SOURCED_PATH, SOURCED_TITLE, true), wikiPage(UNSOURCED_PATH, UNSOURCED_TITLE, false)],
};

async function openWiki(page: Page) {
  await page.addInitScript(() => {
    window.localStorage.setItem("bloommd_onboarding_seen", "1");
    window.localStorage.setItem("bloommd-theme", "light");
  });
  await page.route("**/api/wiki", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(WIKI_RESPONSE) }));
  await page.goto("/wiki", { waitUntil: "domcontentloaded" });
  await expect(page.getByTestId("wiki-search")).toBeVisible({ timeout: 90_000 });
}

test.describe("@t535 Wiki-Ansicht „Nur Seiten mit Problemen“ (Mock-API)", () => {
  test("@t535 K5 Filter zeigt nur die Seite ohne Quelle, nicht die Seite mit Quelle ohne generated", async ({ page }) => {
    test.setTimeout(120_000);
    // Vorbedingung: Die Mock-Seite mit Quelle hat keine `generated`-Angabe (Stufe `unattributed`) — sonst prüft der Test nichts.
    expect(WIKI_RESPONSE.pages[0]).toMatchObject({ trustTier: "unattributed", generated: null });

    await openWiki(page);
    const nav = page.getByRole("navigation");
    await expect(nav.getByRole("button", { name: SOURCED_TITLE })).toBeVisible();
    await expect(nav.getByRole("button", { name: UNSOURCED_TITLE })).toBeVisible();

    await page.getByTestId("wiki-only-problems").check();
    await expect(nav.getByRole("button", { name: UNSOURCED_TITLE })).toBeVisible();
    await expect(nav.getByRole("button", { name: SOURCED_TITLE })).toHaveCount(0);

    await page.getByTestId("wiki-only-problems").uncheck();
    await expect(nav.getByRole("button", { name: SOURCED_TITLE })).toBeVisible();
  });
});
