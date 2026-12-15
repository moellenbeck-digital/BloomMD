/**
 * Ticket #533 — Quellenpflicht für Wiki-Vorschläge, Fälle ohne Server (`propose`, `apply`, Doku). Alle Fälle tragen @t533.
 *
 * Nur CLI und Doku, keine Browser-Oberfläche: Jeder Fall legt ein frisches Bundle in einem eigenen Temp-Ordner an
 * (`init`) und räumt es danach weg. Der Test läuft ohne Server und braucht kein `PLAYWRIGHT_BASE_URL`; er steht deshalb
 * nicht in `testIgnore` von `playwright.testsystem.config.ts` und läuft auf dem Testsystem
 * (Muster `wiki-reviewers-t531.spec.ts`). Die Review-Ansicht (K1–K3) braucht dagegen `BLOOMMD_WIKI_PROPOSALS_DIR`/
 * `BLOOMMD_WIKI_DIR` und bleibt in `wiki-proposals-t533.spec.ts` mit eigener Config.
 *
 * K4 Hilfe „OKF und LLM-Wiki“ (App-Hilfe `apps/app/content/docs/okf-wiki.md`, Marketing-Doku de/en), Abschnitt „KI-Vorschläge“:
 *    Vorschläge ohne Quelle werden abgelehnt; kein Satz sagt, die Quelle werde nicht erzwungen.
 * K5 CLI `bloommd-wiki propose` mit der Seite ohne Quelle: Exit ≠ 0, Meldung nennt den Pfad, keine proposal.json.
 * K6 CLI `bloommd-wiki apply` mit einer quellenlosen Seite im Vorschlag (von Hand gebaut und freigegeben): Exit ≠ 0, Pfad genannt,
 *    Seite nicht geschrieben.
 * K7 Vorschlag mit `sources:` läuft durch `propose`, `approve` und `apply`; die Seite wird geschrieben.
 *
 * Nicht geprüft: die gerenderte Hilfe-Seite (sie wird von der Marketing-App unter /docs ausgeliefert); K4 prüft die
 * Markdown-Quellen, aus denen sie gerendert wird.
 */
import { expect, test } from "@playwright/test";
import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { WIKI_CLI } from "./learnings-w0-paths";

const REPO_ROOT = path.resolve(path.dirname(WIKI_CLI), "../../..");
const BARE = "---\ntype: concept\n---\n# Bare\n";
const SOURCED = "---\ntype: concept\nsources:\n  - id: docs:t533\n---\n# Sourced\n\nMit Quelle.\n";
const NO_SOURCE_ERROR = "No source cited for concepts/bare.md";

const hash = (content: string) => `sha256:${createHash("sha256").update(content, "utf8").digest("hex")}`;

function cli(args: string[]): { code: number; stdout: string; stderr: string } {
  const result = spawnSync("bun", [WIKI_CLI, ...args], { encoding: "utf8", env: process.env, timeout: 60_000 });
  if (result.error) throw result.error;
  return { code: result.status ?? -1, stdout: result.stdout, stderr: result.stderr };
}

const read = (file: string): string => readFileSync(file, "utf8");

/** Frisches Bundle in eigenem Temp-Ordner; `dir` räumt der Aufrufer weg. */
function bundle(): { dir: string; wiki: string; changes: string; proposal: string } {
  const dir = mkdtempSync(path.join(tmpdir(), "bloommd-e2e-t533-cli-"));
  const wiki = path.join(dir, "w");
  expect(cli(["init", wiki, "T"]).code).toBe(0);
  return { dir, wiki, changes: path.join(dir, "changes.json"), proposal: path.join(dir, "proposal.json") };
}

/** Text des Abschnitts „## KI-Vorschläge“ / „## AI proposals“ bis zur nächsten Überschrift gleicher Ebene. */
function section(markdown: string, heading: RegExp): string {
  const lines = markdown.split("\n");
  const start = lines.findIndex((line) => /^##\s/.test(line) && heading.test(line));
  expect(start, `Abschnitt ${heading} fehlt`).toBeGreaterThanOrEqual(0);
  const end = lines.findIndex((line, index) => index > start && /^##\s/.test(line));
  return lines.slice(start + 1, end === -1 ? undefined : end).join("\n");
}

test.describe("@t533 Quellenpflicht für Wiki-Vorschläge (CLI und Doku, ohne Server)", () => {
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
    const { dir, wiki, changes, proposal } = bundle();
    try {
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

  test("@t533 K6 CLI apply mit quellenloser Seite im Vorschlag: Exit ≠ 0, Pfad genannt, Seite nicht geschrieben", () => {
    const { dir, wiki, proposal } = bundle();
    try {
      // `propose` lehnt die Seite ab; ein von Hand gebauter und freigegebener Vorschlag darf `apply` nicht umgehen.
      const forged = {
        version: 1,
        id: randomUUID(),
        createdAt: "2026-12-03T10:00:00.000Z",
        changes: [{ path: "concepts/bare.md", content: BARE, reason: "t533", beforeHash: null, afterHash: hash(BARE) }],
      };
      writeFileSync(proposal, JSON.stringify(forged));
      const approved = cli(["approve", proposal, "max"]);
      expect(approved.code, approved.stdout + approved.stderr).toBe(0);

      const result = cli(["apply", wiki, proposal]);
      expect(result.code, result.stdout + result.stderr).not.toBe(0);
      expect(result.stdout + result.stderr).toContain(NO_SOURCE_ERROR);
      expect(existsSync(path.join(wiki, "concepts", "bare.md"))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("@t533 K7 Vorschlag mit sources: propose, approve und apply laufen durch, die Seite wird geschrieben", () => {
    const { dir, wiki, changes, proposal } = bundle();
    try {
      writeFileSync(changes, JSON.stringify([{ path: "concepts/sourced.md", content: SOURCED, reason: "t533", sourceIds: ["docs:t533"] }]));
      const proposed = cli(["propose", wiki, changes, proposal]);
      expect(proposed.code, proposed.stdout + proposed.stderr).toBe(0);
      expect(existsSync(proposal)).toBe(true);
      const approved = cli(["approve", proposal, "max"]);
      expect(approved.code, approved.stdout + approved.stderr).toBe(0);
      const applied = cli(["apply", wiki, proposal]);
      expect(applied.code, applied.stdout + applied.stderr).toBe(0);
      expect(read(path.join(wiki, "concepts", "sourced.md"))).toContain("Mit Quelle.");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
