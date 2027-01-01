/**
 * Ticket #537 — `[[` in Inline-Code oder Code-Block löst kein `unsafe-resource` aus (`bloommd-wiki lint`). Alle Fälle tragen @t537.
 *
 * Nur CLI, keine Browser-Oberfläche: Jeder Fall legt ein frisches Bundle in einem eigenen Temp-Ordner an (`init`), schreibt
 * die Beispielseite, aktualisiert den Index (`index`, sonst meldet `lint` zusätzlich `unindexed-page`) und räumt danach
 * alles weg. Der Test läuft ohne Server und braucht kein `PLAYWRIGHT_BASE_URL`-Ziel (Muster `wiki-proposals-t533-cli.spec.ts`);
 * er läuft mit der Testsystem-Config (`--grep @t537`).
 *
 * K1 Inline-Code `[[` und danach im eigenen Absatz `[[Iota]]`: `lint` ohne `unsafe-resource`, 0 Befunde.
 * K2 Dieselbe Seite: `[[Iota]]` wird erkannt. Ohne `iota.md` meldet `export` (wiki.json) das Ziel `Iota` als `missing` /
 *    `page-not-found` (`unavailableCount` 1); mit `iota.md` gibt es keinen Befund (`unavailableCount` 0, `lint` 0 Befunde).
 *    `lint` selbst meldet für fehlende Wikilink-Ziele keinen Befund (`broken-link` gilt nur für Dateiressourcen).
 * K3 ```sh-Block mit `if [[ -n "$a" &&` und `-n "$b" ]]; then …` über zwei Zeilen: kein `unsafe-resource`.
 * K4 `[[a` + Zeilenumbruch + `b]]` außerhalb von Code: kein `unsafe-resource`, kein Wikilink (`export`: keine Ressource).
 * K5 Gegenprobe `[x](javascript:void)` außerhalb von Code: weiterhin `unsafe-resource`.
 */
import { expect, test } from "@playwright/test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { WIKI_CLI } from "./learnings-w0-paths";

type Cli = { code: number; stdout: string; stderr: string; out: string };

function cli(args: string[]): Cli {
  const result = spawnSync("bun", [WIKI_CLI, ...args], { encoding: "utf8", env: process.env, timeout: 60_000 });
  if (result.error) throw result.error;
  return { code: result.status ?? -1, stdout: result.stdout, stderr: result.stderr, out: result.stdout + result.stderr };
}

const page = (title: string, body: string) => `---\ntype: concept\ntitle: ${title}\n---\n\n${body}`;

/** Frisches Bundle mit den angegebenen Seiten (Pfad relativ zu `concepts/`), Index aktualisiert; `dir` räumt der Aufrufer weg. */
function bundle(pages: Record<string, string>): { dir: string; wiki: string } {
  const dir = mkdtempSync(path.join(tmpdir(), "bloommd-e2e-t537-"));
  const wiki = path.join(dir, "w");
  expect(cli(["init", wiki, "T"]).code).toBe(0);
  mkdirSync(path.join(wiki, "concepts"), { recursive: true });
  for (const [name, content] of Object.entries(pages)) writeFileSync(path.join(wiki, "concepts", name), content);
  const indexed = cli(["index", wiki]);
  expect(indexed.code, indexed.out).toBe(0);
  return { dir, wiki };
}

interface Preview { reference: { kind: string; target: string }; availability: string; reasonCode?: string }
interface ExportPage { path: string; resources: { kind: string; target: string }[]; previews: Preview[] }

/** `export` und `wiki.json`: Zusammenfassung des Aufrufs und die Seite `concepts/<name>`. */
function exportPage(wiki: string, dir: string, name: string): { unavailableCount: number; page: ExportPage } {
  const target = path.join(dir, "export");
  const result = cli(["export", wiki, target]);
  expect(result.code, result.out).toBe(0);
  const summary = JSON.parse(result.stdout.slice(result.stdout.indexOf("{"))) as { unavailableCount: number };
  const json = JSON.parse(readFileSync(path.join(target, "wiki.json"), "utf8")) as { pages: ExportPage[] };
  const found = json.pages.find((entry) => entry.path === `concepts/${name}`);
  expect(found, `Seite concepts/${name} fehlt im Export`).toBeDefined();
  return { unavailableCount: summary.unavailableCount, page: found as ExportPage };
}

const lintClean = (wiki: string) => {
  const result = cli(["lint", wiki]);
  expect(result.out).not.toContain("unsafe-resource");
  expect(result.out).toMatch(/^0 Befunde$/m);
  expect(result.code, result.out).toBe(0);
};

test.describe("@t537 bloommd-wiki lint: Code maskiert, keine Wikilinks über Zeilenumbrüche (CLI, ohne Server)", () => {
  test("@t537 K1 Inline-Code `[[` und danach [[Iota]] im eigenen Absatz: kein unsafe-resource", () => {
    const { dir, wiki } = bundle({
      "a.md": page("A", "Quote `[[` in YAML.\n\nSee [[Iota]].\n"),
      "iota.md": page("Iota", "Iota page.\n"),
    });
    try {
      lintClean(wiki);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("@t537 K2 [[Iota]] wird erkannt: ohne iota.md fehlendes Ziel (page-not-found), mit iota.md kein Befund", () => {
    const body = "Quote `[[` in YAML.\n\nSee [[Iota]].\n";
    const without = bundle({ "a.md": page("A", body) });
    try {
      const { unavailableCount, page: exported } = exportPage(without.wiki, without.dir, "a.md");
      expect(exported.resources).toEqual([expect.objectContaining({ kind: "wiki", target: "Iota" })]);
      expect(exported.previews).toEqual([
        expect.objectContaining({
          reference: expect.objectContaining({ kind: "wiki", target: "Iota" }),
          availability: "missing",
          reasonCode: "page-not-found",
        }),
      ]);
      expect(unavailableCount).toBe(1);
      expect(cli(["lint", without.wiki]).out).not.toContain("unsafe-resource");
    } finally {
      rmSync(without.dir, { recursive: true, force: true });
    }

    const withIota = bundle({ "a.md": page("A", body), "iota.md": page("Iota", "Iota page.\n") });
    try {
      const { unavailableCount, page: exported } = exportPage(withIota.wiki, withIota.dir, "a.md");
      expect(exported.resources).toEqual([expect.objectContaining({ kind: "wiki", target: "Iota" })]);
      expect(exported.previews.some((preview) => preview.availability === "missing")).toBe(false);
      expect(unavailableCount).toBe(0);
      lintClean(withIota.wiki);
    } finally {
      rmSync(withIota.dir, { recursive: true, force: true });
    }
  });

  test("@t537 K3 ```sh-Block mit [[ … ]] über zwei Zeilen: kein unsafe-resource", () => {
    const { dir, wiki } = bundle({
      "a.md": page("A", '```sh\nif [[ -n "$a" &&\n      -n "$b" ]]; then echo ok; fi\n```\n'),
    });
    try {
      lintClean(wiki);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("@t537 K4 [[a⏎b]] außerhalb von Code: kein Wikilink, kein unsafe-resource", () => {
    const { dir, wiki } = bundle({ "a.md": page("A", "Text [[a\nb]] mehr.\n") });
    try {
      lintClean(wiki);
      const { unavailableCount, page: exported } = exportPage(wiki, dir, "a.md");
      expect(exported.resources.filter((resource) => resource.kind === "wiki")).toEqual([]);
      expect(unavailableCount).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("@t537 K5 Gegenprobe [x](javascript:void) außerhalb von Code: weiterhin unsafe-resource", () => {
    const { dir, wiki } = bundle({ "a.md": page("A", "Link [x](javascript:void) hier.\n") });
    try {
      const result = cli(["lint", wiki]);
      expect(result.out).toMatch(/unsafe-resource\s+concepts\/a\.md — Unsafe resource target: javascript:void/);
      expect(result.code, result.out).toBe(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
