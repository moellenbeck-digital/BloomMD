/**
 * Ticket #595 — W9-1 Pflichtfelder `owner` und `review_by` für Wissens-Maps: Lint im Team-Bereich. Alle Fälle tragen @t595.
 *
 * Die Funktion steht auf main. Die Spec `apps/marketing/e2e/knowledge-owner-review-by-t595.spec.ts` prüft nur die Doku-Seite;
 * hier läuft `workspace lint` gegen `Team/dev-team` (Beispielbereich mit Übersicht `type: team-bereich`), und zwar ohne
 * `--team-bereich`:
 *  K1 Wissens-Map ohne `owner` in `Team/dev-team/` → `knowledge-missing-owner`, Schwere Fehler, Exit ≠ 0.
 *  K2 Gleiche Map mit `owner`, aber `review_by: 2027-02-30` (kein echtes Datum) → `knowledge-invalid-review-by`, Fehler.
 *  K3 Dieselbe Map in `Team/x/` (Ordner ohne `Übersicht.md`) → nur ein Hinweis (info), kein Fehler.
 *  K4 Gegenprobe mit gültigem `owner` in `Team/dev-team/` → kein Befund für die Map.
 *
 * Keine Klickoberfläche, kein Server: CLI-E2E (Muster `team-bereich-t596.spec.ts`). Jeder Fall arbeitet auf einer Kopie von
 * `test-wiki` in einem Temp-Verzeichnis (das Original bleibt unverändert) und räumt sie danach weg.
 */
import { expect, test } from "@playwright/test";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { WIKI_CLI } from "./learnings-w0-paths";

const TEST_WIKI = path.resolve(path.dirname(WIKI_CLI), "../../../test-wiki");
const MAP = "Wissen ohne owner.md";

interface Finding {
  code: string;
  severity: string;
  path: string;
}

function lint(dir: string): { code: number; findings: Finding[] } {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.BLOOMMD_AGENT_KEY;
  const run = spawnSync("bun", [WIKI_CLI, "workspace", "lint", dir, "--format", "json"], { encoding: "utf8", env, timeout: 60_000 });
  if (run.error) throw run.error;
  const parsed = JSON.parse(run.stdout) as { findings: Finding[] };
  return { code: run.status ?? -1, findings: parsed.findings };
}

/** Datum in `days` Tagen (UTC, YYYY-MM-DD): eine Frist, die sicher in der Zukunft liegt. */
function inDays(days: number): string {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/** Wissens-Map aus der Vorlage Runbook: alle Pflichtangaben außer den übergebenen Abweichungen sind gültig. */
function knowledgeMap(fields: { owner?: string; reviewBy?: string }): string {
  const head = ["---", 'title: "Wissen ohne owner"', 'type: "runbook"', 'template: "runbook"'];
  if (fields.owner !== undefined) head.push(`owner: "${fields.owner}"`);
  head.push(`review_by: "${fields.reviewBy ?? inDays(180)}"`, "---");
  return `${head.join("\n")}\n\n# Wissen ohne owner\n\nText.\n`;
}

/** Kopie von `test-wiki` in einem Temp-Verzeichnis; legt `rel` (relativ zur Kopie) mit `markdown` an und räumt am Ende weg. */
function withCopy(rel: string, markdown: string, body: (copy: string) => void) {
  const dir = mkdtempSync(path.join(tmpdir(), "bloommd-e2e-t595-"));
  try {
    const copy = path.join(dir, "test-wiki");
    cpSync(TEST_WIKI, copy, { recursive: true });
    const file = path.join(copy, rel);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, markdown, "utf8");
    body(copy);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const findingsOf = (findings: Finding[], file: string) => findings.filter((finding) => finding.path === file);
/** knowledge-* Befunde im Team-Bereich (außerhalb davon hat `test-wiki` eigene Hinweise für Maps ohne owner/review_by). */
const knowledge = (findings: Finding[]) => findings.filter((finding) => finding.code.startsWith("knowledge-") && finding.path.startsWith("Team/dev-team/"));

test.describe("Wissens-Maps: owner und review_by im Lint von Team/dev-team", () => {
  test("@t595 Ausgangslage: test-wiki hat den Beispielbereich Team/dev-team mit Übersicht und hat dort keinen knowledge-* Befund", () => {
    expect(existsSync(path.join(TEST_WIKI, "Team", "dev-team", "Übersicht.md"))).toBe(true);
    expect(knowledge(lint(TEST_WIKI).findings)).toEqual([]);
  });

  test("@t595 K1 Map ohne owner in Team/dev-team: knowledge-missing-owner als Fehler, ohne Schalter, Exit ≠ 0", () => {
    const file = `Team/dev-team/${MAP}`;
    withCopy(file, knowledgeMap({}), (copy) => {
      const result = lint(copy);
      expect(result.code, JSON.stringify(result.findings)).not.toBe(0);
      // nur dieser eine Befund für die Map: alle anderen Pflichtangaben sind erfüllt
      expect(findingsOf(result.findings, file).map((finding) => [finding.code, finding.severity])).toEqual([["knowledge-missing-owner", "error"]]);
    });
  });

  test("@t595 K2 ungültiges review_by (2027-02-30) in Team/dev-team: knowledge-invalid-review-by als Fehler, ohne Schalter", () => {
    const file = `Team/dev-team/${MAP}`;
    withCopy(file, knowledgeMap({ owner: "dev-team", reviewBy: "2027-02-30" }), (copy) => {
      const result = lint(copy);
      expect(result.code, JSON.stringify(result.findings)).not.toBe(0);
      expect(findingsOf(result.findings, file).map((finding) => [finding.code, finding.severity])).toEqual([["knowledge-invalid-review-by", "error"]]);
    });
  });

  test("@t595 K3 dieselbe Map ohne owner in Team/x (kein Team-Bereich): nur ein Hinweis, kein Fehler", () => {
    const file = `Team/x/${MAP}`;
    withCopy(file, knowledgeMap({}), (copy) => {
      expect(existsSync(path.join(copy, "Team", "x", "Übersicht.md"))).toBe(false);
      const result = lint(copy);
      const own = findingsOf(result.findings, file);
      expect(own.map((finding) => [finding.code, finding.severity])).toEqual([["knowledge-missing-owner", "info"]]);
      expect(own.some((finding) => finding.severity === "error")).toBe(false);
    });
  });

  test("@t595 K4 Gegenprobe mit gültigem owner in Team/dev-team: kein Befund für die Map", () => {
    const file = `Team/dev-team/${MAP}`;
    withCopy(file, knowledgeMap({ owner: "dev-team" }), (copy) => {
      const result = lint(copy);
      expect(findingsOf(result.findings, file)).toEqual([]);
      expect(knowledge(result.findings)).toEqual([]);
    });
  });
});
