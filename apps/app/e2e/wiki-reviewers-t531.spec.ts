/**
 * Ticket #531 — `bloommd-wiki approve` kennt eine Prüferliste (`reviewers` in index.md). Alle Fälle tragen @t531.
 *
 * Nur CLI und Doku, keine Browser-Oberfläche: Jeder Fall legt ein frisches Bundle samt Proposal in einem eigenen
 * Temp-Ordner an (`init`, `reviewers` in index.md einfügen, `propose`) und räumt es danach wieder weg.
 * Der Test läuft ohne Server; er braucht weder `PLAYWRIGHT_BASE_URL` noch ein Testsystem.
 */
import { expect, test } from "@playwright/test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { WIKI_CLI } from "./learnings-w0-paths";

const REPO_ROOT = path.resolve(path.dirname(WIKI_CLI), "../../..");
const PAGE = "---\ntype: concept\nsources:\n  - id: docs:pruefung\n---\n# Pruefung\n\nGeprueft durch eine gelistete Person.\n";

function cli(args: string[]): { code: number; stdout: string; stderr: string } {
  const result = spawnSync("bun", [WIKI_CLI, ...args], { encoding: "utf8", env: process.env, timeout: 60_000 });
  if (result.error) throw result.error;
  return { code: result.status ?? -1, stdout: result.stdout, stderr: result.stderr };
}

/** Frisches Bundle mit offenem Proposal; `reviewers` ist der YAML-Wert für index.md oder null (keine Liste). */
function bundle(reviewers: string | null): { dir: string; wiki: string; proposal: string } {
  const dir = mkdtempSync(path.join(tmpdir(), "bloommd-e2e-t531-"));
  const wiki = path.join(dir, "w");
  const proposal = path.join(dir, "p.json");
  const changes = path.join(dir, "changes.json");
  expect(cli(["init", wiki, "T"]).code).toBe(0);
  if (reviewers !== null) {
    const index = readFileSync(path.join(wiki, "index.md"), "utf8");
    writeFileSync(path.join(wiki, "index.md"), index.replace(/^---\n/, `---\nreviewers: ${reviewers}\n`));
  }
  writeFileSync(changes, JSON.stringify([{ path: "concepts/pruefung.md", content: PAGE, reason: "t531" }]));
  const proposed = cli(["propose", wiki, changes, proposal]);
  expect(proposed.code, proposed.stdout + proposed.stderr).toBe(0);
  return { dir, wiki, proposal };
}

const read = (file: string): string => readFileSync(file, "utf8");

test.describe("@t531 approve/apply mit Prüferliste", () => {
  test("@t531 K1 nicht gelisteter Name mit --wiki: Exit ≠ 0, Fehler nennt Name und index.md, Proposal unverändert", () => {
    const { dir, wiki, proposal } = bundle("[ada]");
    try {
      const before = read(proposal);
      const result = cli(["approve", proposal, "nobody", "--wiki", wiki]);
      expect(result.code, result.stdout + result.stderr).not.toBe(0);
      expect(result.stderr).toContain("nobody");
      expect(result.stderr).toContain("index.md");
      expect(read(proposal)).toBe(before);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("@t531 K2 gelisteter Name mit --wiki: ok, reviewerChecked true, apply schreibt die Seite, log.md hat actor: ada", () => {
    const { dir, wiki, proposal } = bundle("[ada]");
    try {
      const approved = cli(["approve", proposal, "ada", "--wiki", wiki]);
      expect(approved.code, approved.stdout + approved.stderr).toBe(0);
      expect(JSON.parse(approved.stdout)).toMatchObject({ ok: true, approvedBy: "ada", reviewerChecked: true });
      const applied = cli(["apply", wiki, proposal]);
      expect(applied.code, applied.stdout + applied.stderr).toBe(0);
      expect(read(path.join(wiki, "concepts", "pruefung.md"))).toContain("Geprueft durch eine gelistete Person.");
      expect(read(path.join(wiki, "log.md"))).toContain("actor: ada");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("@t531 K2b Liste als einzelner String (reviewers: ada) wirkt wie die Liste", () => {
    const { dir, wiki, proposal } = bundle("ada");
    try {
      expect(cli(["approve", proposal, "nobody", "--wiki", wiki]).code).not.toBe(0);
      expect(JSON.parse(cli(["approve", proposal, "ada", "--wiki", wiki]).stdout)).toMatchObject({ ok: true, reviewerChecked: true });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("@t531 K3 fremder Name ohne --wiki freigegeben: apply Exit ≠ 0, Seite nicht geschrieben, log.md unverändert", () => {
    const { dir, wiki, proposal } = bundle("[ada]");
    try {
      const approved = cli(["approve", proposal, "nobody"]);
      expect(approved.code, approved.stdout + approved.stderr).toBe(0);
      expect(JSON.parse(approved.stdout)).toMatchObject({ ok: true, reviewerChecked: false });
      const logBefore = read(path.join(wiki, "log.md"));
      const applied = cli(["apply", wiki, proposal]);
      expect(applied.code, applied.stdout + applied.stderr).not.toBe(0);
      expect(existsSync(path.join(wiki, "concepts", "pruefung.md"))).toBe(false);
      expect(read(path.join(wiki, "log.md"))).toBe(logBefore);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("@t531 K4 Bundle ohne reviewers: reviewerChecked false mit Hinweis, apply schreibt die Seite wie bisher", () => {
    const { dir, wiki, proposal } = bundle(null);
    try {
      const approved = cli(["approve", proposal, "max", "--wiki", wiki]);
      expect(approved.code, approved.stdout + approved.stderr).toBe(0);
      const out = JSON.parse(approved.stdout) as { ok: boolean; reviewerChecked: boolean; hinweis?: string };
      expect(out).toMatchObject({ ok: true, reviewerChecked: false });
      expect(out.hinweis ?? "").not.toBe("");
      const applied = cli(["apply", wiki, proposal]);
      expect(applied.code, applied.stdout + applied.stderr).toBe(0);
      expect(read(path.join(wiki, "concepts", "pruefung.md"))).toContain("Geprueft durch eine gelistete Person.");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("@t531 K5 --help zeigt bei approve die Option --wiki und den Hinweis zur Prüferliste", () => {
    const help = cli(["--help"]);
    expect(help.code).toBe(0);
    expect(help.stdout).toContain("approve <proposal.json> <reviewer> [--wiki <pfad>]");
    expect(help.stdout).toContain("reviewers: [name");
    expect(help.stdout).toContain("index.md");
  });

  test("@t531 K6 README und okf-wiki(-en) erklären die Prüferliste und dass apply kein verified schreibt", () => {
    const readme = read(path.join(REPO_ROOT, "packages/wiki-cli/README.md"));
    expect(readme).toContain("reviewers");
    expect(readme).toContain("approve <proposal.json> <reviewer> --wiki");
    expect(readme).toMatch(/`apply` does not write `verified`/);

    const docs = path.join(REPO_ROOT, "apps/marketing/content/docs");
    const de = read(path.join(docs, "okf-wiki.md"));
    expect(de).toContain("reviewers: [ada, grace]");
    expect(de).toContain("`apply` schreibt kein `verified`");
    const en = read(path.join(docs, "okf-wiki-en.md"));
    expect(en).toContain("reviewers: [ada, grace]");
    expect(en).toContain("`apply` does not write `verified`");
  });
});
