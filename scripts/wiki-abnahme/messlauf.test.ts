/**
 * Tests des Messlaufs `wiki:abnahme` (#698): Hilfsfunktionen und ein echter Prozess für schnelle Kriterien. Der volle Lauf
 * (K1–K10, 1.000 Seiten) läuft mit `bun run wiki:abnahme`, nicht hier.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { knowledgeVersion } from "../../packages/core/src/agent-ledger";
import { WIKI_INDEX_BLOCK_END, WIKI_INDEX_BLOCK_START } from "../../packages/core/src/wiki";
import { abschnittVonZeile, aussenBlock, leseJunit, logEintraege, pruefeZitat, schreibeLastbundle } from "./messlauf";

const SKRIPT = path.join(import.meta.dir, "messlauf.ts");
const tmp = mkdtempSync(path.join(tmpdir(), "wiki-abnahme-test-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const tempReste = () => readdirSync(tmpdir()).filter((name) => /^wiki-abnahme-[A-Za-z0-9]{6}$/.test(name)).sort();

async function lauf(...args: string[]) {
  const proc = Bun.spawn([process.execPath, SKRIPT, ...args], { stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr, exit] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  return { stdout, stderr, exit };
}

describe("wiki:abnahme Messlauf (#698)", () => {
  test("abschnittVonZeile: nächste Überschrift oberhalb, ohne Frontmatter und Code-Blöcke", () => {
    const md = ["---", "title: # kein Titel", "---", "Vorspann", "# Eins", "Text", "```", "# im Code", "```", "## Zwei", "Text"].join("\n");
    expect(abschnittVonZeile(md, 2)).toBe("");
    expect(abschnittVonZeile(md, 4)).toBe("");
    expect(abschnittVonZeile(md, 6)).toBe("Eins");
    expect(abschnittVonZeile(md, 9)).toBe("Eins");
    expect(abschnittVonZeile(md, 10)).toBe("Zwei");
    expect(abschnittVonZeile(md, 11)).toBe("Zwei");
  });

  test("pruefeZitat findet geänderten Auszug, falschen Abschnitt und falsche Version", () => {
    const bundle = path.join(tmp, "zitat");
    const md = "---\ntype: concept\n---\n\n# Titel\n\n## Teil\n\nEin wörtlicher Satz.\n";
    mkdirSync(bundle, { recursive: true });
    writeFileSync(path.join(bundle, "a.md"), md);
    const gut = { source: "a.md", section: { heading: "Teil", nodeId: "n" }, version: knowledgeVersion(md), excerpt: "wörtlicher Satz", line: 9 };
    expect(pruefeZitat(bundle, gut)).toEqual([]);
    expect(pruefeZitat(bundle, { ...gut, excerpt: "anderer Satz" })).toHaveLength(1);
    expect(pruefeZitat(bundle, { ...gut, section: { heading: "Titel", nodeId: "n" } })).toHaveLength(1);
    expect(pruefeZitat(bundle, { ...gut, version: "0000" })).toHaveLength(1);
    expect(pruefeZitat(bundle, { ...gut, source: "fehlt.md" })).toHaveLength(1);
  });

  test("aussenBlock ignoriert Block und updated:, logEintraege liest die Proposal-Ids", () => {
    const index = (block: string, updated: string, schluss = "Schluss") => `---\ntype: index\nupdated: ${updated}\n---\n\nVorwort\n${WIKI_INDEX_BLOCK_START}\n${block}\n${WIKI_INDEX_BLOCK_END}\n${schluss}\n`;
    expect(aussenBlock(index("- a", "2026-01-01"))).toBe(aussenBlock(index("- a\n- b", "2026-12-08")));
    expect(aussenBlock(index("- a", "2026-01-01"))).not.toBe(aussenBlock(index("- a", "2026-01-01", "Anders")));
    expect(logEintraege("- Applied … [proposal: p-1]\n- x\n- Applied … [proposal: p-2]")).toEqual(["p-1", "p-2"]);
  });

  test("leseJunit liest Status je Testfall", () => {
    const xml = `<testsuite><testcase name="a &amp; b (#530)" classname="wiki" /><testcase name="c" classname="k"><failure message="x" /></testcase><testcase name="d" classname="k"><skipped /></testcase></testsuite>`;
    expect(leseJunit(xml)).toEqual([
      { name: "wiki a & b (#530)", status: "pass" },
      { name: "k c", status: "fail" },
      { name: "k d", status: "skip" },
    ]);
  });

  test("Lastbundle hat die verlangte Seitenzahl in 10 Ordnern", () => {
    const { bundle, quellen } = schreibeLastbundle(path.join(tmp, "last"), 30);
    expect(readdirSync(bundle).filter((name) => name.startsWith("bereich-"))).toHaveLength(10);
    expect(readdirSync(quellen)).toHaveLength(30);
    expect(readFileSync(path.join(bundle, "index.md"), "utf8").match(/^- \[/gm)).toHaveLength(30);
  });

  test("Prozess: falsches Argument → Exit 64 ohne Temp-Verzeichnis", async () => {
    const vorher = tempReste();
    const ergebnis = await lauf("--nur", "K99");
    expect(ergebnis.exit).toBe(64);
    expect(ergebnis.stderr).toContain("unbekanntes Kriterium");
    expect(tempReste()).toEqual(vorher);
  });

  test("Prozess: --nur K1,K6 besteht, --leck K1 schlägt an (Exit 1), Temp wird aufgeräumt", async () => {
    const vorher = tempReste();
    const gut = await lauf("--nur", "K1,K6");
    expect(gut.stdout).toContain("| K1 |");
    expect(gut.stdout).toContain("| K6a |");
    expect(gut.stdout).toContain("Ergebnis: bestanden (Exit 0)");
    expect(gut.exit).toBe(0);
    const leck = await lauf("--nur", "K1", "--leck", "K1");
    expect(leck.stdout).toContain("--leck K1");
    expect(leck.stdout).toContain("Ergebnis: harte Grenze verletzt (K1) (Exit 1)");
    expect(leck.exit).toBe(1);
    expect(tempReste()).toEqual(vorher);
  }, 60_000);

  test("Prozess: K10 verkürzt meldet den verkürzten Lauf als Fund", async () => {
    const ergebnis = await lauf("--nur", "K10", "--seiten", "40", "--wiederholungen", "2");
    expect(ergebnis.stdout).toContain("verkürzter Lauf (40 Seiten, 2 Wiederholungen)");
    expect(ergebnis.stdout).toContain("| K10d |");
    expect(ergebnis.exit).toBe(0);
  }, 60_000);

  test("Prozess: Abbruch mit SIGTERM räumt das Temp-Verzeichnis auf (Exit 143)", async () => {
    const eigenesTmp = mkdtempSync(path.join(tmp, "abbruch-"));
    const proc = Bun.spawn([process.execPath, SKRIPT, "--nur", "K10", "--wiederholungen", "20"], {
      stdout: "pipe",
      stderr: "pipe",
      env: { ...process.env, TMPDIR: eigenesTmp },
    });
    const ende = Date.now() + 20_000;
    while (readdirSync(eigenesTmp).length === 0 && Date.now() < ende) await Bun.sleep(25);
    expect(readdirSync(eigenesTmp).length).toBe(1);
    proc.kill("SIGTERM");
    expect(await proc.exited).toBe(143);
    expect(readdirSync(eigenesTmp)).toEqual([]);
  }, 60_000);
});
