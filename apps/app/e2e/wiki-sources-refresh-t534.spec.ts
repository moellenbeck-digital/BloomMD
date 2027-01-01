/**
 * Ticket #534 — `bloommd-wiki sources refresh` legt `contentHash` an und frischt ihn auf. Alle Fälle tragen @t534.
 *
 * Nur CLI, keine Browser-Oberfläche: Jeder Fall legt ein frisches Bundle samt Quellordner in einem eigenen Temp-Ordner an
 * und räumt es danach weg. Der Test läuft ohne Server und braucht kein `PLAYWRIGHT_BASE_URL`; er steht deshalb nicht in
 * `testIgnore` von `playwright.testsystem.config.ts` (Muster `wiki-proposals-t533-cli.spec.ts`). Die CLI läuft aus dem
 * Quellcode des Repos (`packages/wiki-cli/src/cli.ts`), nicht als Release-CLI.
 *
 * Aufbau: Seite A (`contentHash: sha256:0000`), Seite B (ohne `contentHash`), beide zitieren `a.md` im Quellordner `src/`;
 * Seite C zitiert eine Datei, die im Quellordner fehlt.
 *
 * K1 `--help` listet `sources refresh` mit Kurzbeschreibung.
 * K2 Vorschau: A `geändert` (alt → neu), B `hinzugefügt`, Zähler und „mit --write übernehmen“; Seitendateien byte-gleich.
 * K3 `--write` setzt die Hashes; `lint --sources` meldet für A und B weder `missing-source-hash` noch `stale-source`;
 *    der Diff zu vorher ist nur `contentHash`.
 * K4 Zweiter Lauf mit `--write`: „Nichts zu ändern.“, Dateien unverändert (Inhalt und Änderungszeit).
 * K5 Nach Änderung an `src/a.md` zeigt die Vorschau A und B wieder als `geändert`.
 * K6 C wird als `übersprungen` mit Grund gemeldet; ihr Hash wird weder gesetzt noch gelöscht (mit und ohne vorhandenen Hash).
 * K7 `--hashes-out` (außerhalb von Bundle und Quellordner) erzeugt eine Datei, mit der `lint <wiki> <datei>` ohne
 *    `--sources` für A und B kein `missing-source-hash` mehr meldet.
 * K8 `--version` zeigt die Version aus der `package.json` der Wiki-CLI, nicht `0.4.4`.
 */
import { expect, test } from "@playwright/test";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { WIKI_CLI } from "./learnings-w0-paths";

const SOURCE_V1 = "Quelle A, erste Fassung.\n";
const SOURCE_V2 = "Quelle A, zweite Fassung — geändert.\n";
const OLD_HASH = "sha256:0000";
const C_HASH = "sha256:1111";

const PAGE_A = `---\ntype: concept\ntitle: Seite A\nsources:\n  - id: a\n    resource: a.md\n    contentHash: ${OLD_HASH}\ntags: [x, y]\n# Kommentar bleibt\nupdated: 2026-01-01\n---\n# Seite A\n\nText A.\n`;
const PAGE_B = `---\ntype: concept\ntitle: Seite B\nsources:\n  - id: a\n    resource: a.md\n---\n# Seite B\n\nText B.\n`;
const PAGE_C = `---\ntype: concept\ntitle: Seite C\nsources:\n  - id: fehlt\n    resource: fehlt.md\n    contentHash: ${C_HASH}\n---\n# Seite C\n\nText C.\n`;
const PAGE_D = `---\ntype: concept\ntitle: Seite D\nsources:\n  - id: fehlt\n    resource: fehlt.md\n---\n# Seite D\n\nText D.\n`;

const sha = (content: string | Buffer) => `sha256:${createHash("sha256").update(content).digest("hex")}`;
const HASH_V1 = sha(SOURCE_V1);
const HASH_V2 = sha(SOURCE_V2);

function cli(args: string[], cwd?: string): { code: number; stdout: string; stderr: string } {
  const result = spawnSync("bun", [WIKI_CLI, ...args], { encoding: "utf8", env: process.env, timeout: 60_000, cwd });
  if (result.error) throw result.error;
  return { code: result.status ?? -1, stdout: result.stdout, stderr: result.stderr };
}

const read = (file: string): string => readFileSync(file, "utf8");
const out = (result: { stdout: string; stderr: string }): string => result.stdout + result.stderr;

type Fixture = { dir: string; wiki: string; src: string; page: (name: string) => string };

/** Frisches Bundle (Seiten A, B, C) mit Quellordner `src/` in eigenem Temp-Ordner; `dir` räumt der Aufrufer weg. */
function fixture(extraPages: Record<string, string> = {}): Fixture {
  const dir = mkdtempSync(path.join(tmpdir(), "bloommd-e2e-t534-"));
  const wiki = path.join(dir, "wiki");
  const src = path.join(dir, "src");
  expect(cli(["init", wiki, "T534"]).code).toBe(0);
  mkdirSync(src);
  writeFileSync(path.join(src, "a.md"), SOURCE_V1);
  const pages: Record<string, string> = { "seite-a": PAGE_A, "seite-b": PAGE_B, "seite-c": PAGE_C, ...extraPages };
  for (const [name, content] of Object.entries(pages)) writeFileSync(path.join(wiki, "concepts", `${name}.md`), content);
  return { dir, wiki, src, page: (name) => path.join(wiki, "concepts", `${name}.md`) };
}

/** Alle Dateien des Bundles mit Inhalt, zum Byte-Vergleich vorher/nachher. */
function snapshot(root: string): Record<string, string> {
  const result: Record<string, string> = {};
  const walk = (current: string) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) walk(full);
      else result[path.relative(root, full)] = readFileSync(full).toString("base64");
    }
  };
  walk(root);
  return result;
}

/** Zeile der Ausgabe zu Seite und Art, z. B. `lineFor(text, "geändert", "seite-a")`. */
function lineFor(text: string, kind: string, page: string): string | undefined {
  return text.split("\n").find((line) => line.startsWith(kind) && line.includes(`concepts/${page}.md`));
}

/** Befunde von `lint` zu den Seiten A und B (Codes missing-source-hash / stale-source). */
function sourceFindings(text: string, pages: string[] = ["seite-a", "seite-b"]): string[] {
  return text
    .split("\n")
    .filter((line) => /^(missing-source-hash|stale-source)\b/.test(line) && pages.some((page) => line.includes(`concepts/${page}.md`)));
}

test.describe("@t534 sources refresh: contentHash anlegen und auffrischen (CLI, ohne Server)", () => {
  test("@t534 K1 --help listet sources refresh mit Kurzbeschreibung", () => {
    const help = cli(["--help"]);
    expect(help.code, out(help)).toBe(0);
    const lines = help.stdout.split("\n");
    const index = lines.findIndex((line) => line.includes("sources refresh <pfad> --sources <ordner> [--write] [--hashes-out <datei>]"));
    expect(index, "Zeile „sources refresh“ fehlt in --help").toBeGreaterThanOrEqual(0);
    // Kurzbeschreibung: die folgenden Zeilen bis zum nächsten Befehl.
    const description = lines.slice(index + 1, index + 7).join(" ");
    expect(description).toContain("contentHash");
    expect(description).toContain("Vorschau");
    expect(description).toContain("--write");
  });

  test("@t534 K2 Vorschau: A geändert (alt → neu), B hinzugefügt, Zähler und „mit --write übernehmen“, Dateien byte-gleich", () => {
    const { dir, wiki, src } = fixture();
    try {
      const before = snapshot(wiki);
      const result = cli(["sources", "refresh", wiki, "--sources", src]);
      expect(result.code, out(result)).toBe(0);
      const text = result.stdout;

      const changed = lineFor(text, "geändert", "seite-a");
      expect(changed, text).toBeDefined();
      expect(changed).toContain(`${OLD_HASH} → ${HASH_V1}`);
      const added = lineFor(text, "hinzugefügt", "seite-b");
      expect(added, text).toBeDefined();
      expect(added).toContain(HASH_V1);
      expect(text).toContain("1 hinzugefügt · 1 geändert · 1 übersprungen");
      expect(text).toContain("mit --write übernehmen");
      expect(text).not.toContain("(geschrieben)");

      expect(snapshot(wiki)).toEqual(before);
      expect(read(path.join(wiki, "concepts", "seite-a.md"))).toBe(PAGE_A);
      expect(read(path.join(wiki, "concepts", "seite-b.md"))).toBe(PAGE_B);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("@t534 K3 --write setzt die Hashes; lint --sources meldet für A und B nichts; Diff nur contentHash", () => {
    const { dir, wiki, src, page } = fixture();
    try {
      // Ausgangslage: lint --sources erkennt den veralteten Hash von A (Gegenprobe, dass die Prüfung etwas findet).
      const lintBefore = cli(["lint", wiki, "--sources", src]);
      expect(sourceFindings(out(lintBefore)).join("\n")).toMatch(/stale-source\s+concepts\/seite-a\.md/);

      const result = cli(["sources", "refresh", wiki, "--sources", src, "--write"]);
      expect(result.code, out(result)).toBe(0);
      expect(lineFor(result.stdout, "geändert", "seite-a")).toContain("(geschrieben)");
      expect(lineFor(result.stdout, "hinzugefügt", "seite-b")).toContain("(geschrieben)");

      // Diff zeigt nur contentHash: A bekommt den neuen Wert in derselben Zeile, B genau eine neue Zeile.
      const afterA = read(page("seite-a"));
      const afterB = read(page("seite-b"));
      expect(afterA).toBe(PAGE_A.replace(OLD_HASH, HASH_V1));
      expect(afterB).toBe(PAGE_B.replace("    resource: a.md\n", `    resource: a.md\n    contentHash: ${HASH_V1}\n`));
      const diffLines = (a: string, b: string) => {
        const left = a.split("\n");
        const right = b.split("\n");
        return { removed: left.filter((line) => !right.includes(line)), added: right.filter((line) => !left.includes(line)) };
      };
      expect(diffLines(PAGE_A, afterA)).toEqual({ removed: [`    contentHash: ${OLD_HASH}`], added: [`    contentHash: ${HASH_V1}`] });
      expect(diffLines(PAGE_B, afterB)).toEqual({ removed: [], added: [`    contentHash: ${HASH_V1}`] });

      const lintAfter = cli(["lint", wiki, "--sources", src]);
      expect(sourceFindings(out(lintAfter)), out(lintAfter)).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("@t534 K4 zweiter Lauf mit --write: „Nichts zu ändern.“, Dateien unverändert", () => {
    const { dir, wiki, src, page } = fixture();
    try {
      expect(cli(["sources", "refresh", wiki, "--sources", src, "--write"]).code).toBe(0);
      const before = snapshot(wiki);
      const mtimes = ["seite-a", "seite-b", "seite-c"].map((name) => statSync(page(name)).mtimeMs);

      const second = cli(["sources", "refresh", wiki, "--sources", src, "--write"]);
      expect(second.code, out(second)).toBe(0);
      expect(second.stdout).toContain("Nichts zu ändern.");
      expect(second.stdout).toContain("0 hinzugefügt · 0 geändert");
      expect(second.stdout).not.toContain("(geschrieben)");

      expect(snapshot(wiki)).toEqual(before);
      expect(["seite-a", "seite-b", "seite-c"].map((name) => statSync(page(name)).mtimeMs)).toEqual(mtimes);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("@t534 K5 nach Änderung an src/a.md zeigt sources refresh A und B wieder als geändert", () => {
    const { dir, wiki, src, page } = fixture();
    try {
      expect(cli(["sources", "refresh", wiki, "--sources", src, "--write"]).code).toBe(0);
      expect(read(page("seite-a"))).toContain(HASH_V1);

      writeFileSync(path.join(src, "a.md"), SOURCE_V2);
      const before = snapshot(wiki);
      const result = cli(["sources", "refresh", wiki, "--sources", src]);
      expect(result.code, out(result)).toBe(0);
      for (const name of ["seite-a", "seite-b"]) {
        const line = lineFor(result.stdout, "geändert", name);
        expect(line, `${name} nicht als geändert gemeldet:\n${result.stdout}`).toBeDefined();
        expect(line).toContain(`${HASH_V1} → ${HASH_V2}`);
        expect(lineFor(result.stdout, "hinzugefügt", name)).toBeUndefined();
      }
      expect(result.stdout).toContain("0 hinzugefügt · 2 geändert");
      expect(snapshot(wiki)).toEqual(before);

      // lint --sources sieht dieselbe Abweichung; nach --write ist sie behoben.
      expect(sourceFindings(out(cli(["lint", wiki, "--sources", src]))).length).toBe(2);
      expect(cli(["sources", "refresh", wiki, "--sources", src, "--write"]).code).toBe(0);
      expect(read(page("seite-a"))).toBe(PAGE_A.replace(OLD_HASH, HASH_V2));
      expect(sourceFindings(out(cli(["lint", wiki, "--sources", src])))).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("@t534 K6 Seite mit fehlender Quelldatei wird übersprungen (mit Grund), ihr Hash weder gesetzt noch gelöscht", () => {
    const { dir, wiki, src, page } = fixture({ "seite-d": PAGE_D });
    try {
      for (const args of [[], ["--write"]]) {
        const result = cli(["sources", "refresh", wiki, "--sources", src, ...args]);
        expect(result.code, out(result)).toBe(0);
        for (const name of ["seite-c", "seite-d"]) {
          const line = lineFor(result.stdout, "übersprungen", name);
          expect(line, `${name} nicht als übersprungen gemeldet:\n${result.stdout}`).toBeDefined();
          expect(line).toContain("Quelldatei fehlt im Quellordner");
          expect(lineFor(result.stdout, "geändert", name)).toBeUndefined();
          expect(lineFor(result.stdout, "hinzugefügt", name)).toBeUndefined();
        }
        expect(result.stdout).toContain("2 übersprungen");
        // C behält den vorhandenen Hash, D bekommt keinen.
        expect(read(page("seite-c"))).toBe(PAGE_C);
        expect(read(page("seite-c"))).toContain(`contentHash: ${C_HASH}`);
        expect(read(page("seite-d"))).toBe(PAGE_D);
        expect(read(page("seite-d"))).not.toContain("contentHash");
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("@t534 K7 --hashes-out erzeugt eine Hash-Datei, mit der lint ohne --sources für A und B kein missing-source-hash meldet", () => {
    const { dir, wiki, src } = fixture();
    const hashes = path.join(dir, "h.json");
    try {
      // Vorschau mit --hashes-out: Datei entsteht, Seiten bleiben unverändert.
      const before = snapshot(wiki);
      const preview = cli(["sources", "refresh", wiki, "--sources", src, "--hashes-out", hashes]);
      expect(preview.code, out(preview)).toBe(0);
      expect(existsSync(hashes)).toBe(true);
      expect(snapshot(wiki)).toEqual(before);

      // Mit --write: Seiten tragen den Hash, die Datei die aktuellen Hashes der zitierten lokalen Quellen.
      const written = cli(["sources", "refresh", wiki, "--sources", src, "--write", "--hashes-out", hashes]);
      expect(written.code, out(written)).toBe(0);
      expect(JSON.parse(read(hashes))).toEqual({ "a.md": HASH_V1 });

      // Gegenprobe: ohne Hash-Datei und ohne --sources fehlt der aktuelle Hash.
      const without = cli(["lint", wiki]);
      expect(sourceFindings(out(without)).join("\n")).toMatch(/missing-source-hash\s+concepts\/seite-a\.md/);
      expect(sourceFindings(out(without)).join("\n")).toMatch(/missing-source-hash\s+concepts\/seite-b\.md/);

      const withFile = cli(["lint", wiki, hashes]);
      expect(sourceFindings(out(withFile)), out(withFile)).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("@t534 K8 --version zeigt die Version aus der package.json, nicht 0.4.4", () => {
    const pkg = JSON.parse(read(path.resolve(path.dirname(WIKI_CLI), "../package.json"))) as { version: string };
    expect(pkg.version).toMatch(/^\d+\.\d+\.\d+/);
    expect(pkg.version).not.toBe("0.4.4");
    for (const flag of ["--version", "-v"]) {
      const result = cli([flag]);
      expect(result.code, out(result)).toBe(0);
      expect(result.stdout.trim()).toBe(pkg.version);
      expect(result.stdout).not.toContain("0.4.4");
    }
  });
});
