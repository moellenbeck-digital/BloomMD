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
import { abschnittVonZeile, aussenBlock, indexAbweichung, leseJunit, logEintraege, pruefeZitat, regressionsFaelle, schreibeLastbundle } from "./messlauf";

const SKRIPT = path.join(import.meta.dir, "messlauf.ts");
const tmp = mkdtempSync(path.join(tmpdir(), "wiki-abnahme-test-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

/**
 * Jeder Messlauf bekommt ein eigenes TMPDIR. `reste` enthält damit nur, was dieser Kindprozess liegen ließ, auch wenn
 * gleichzeitig ein zweiter Testlauf auf demselben Rechner läuft (#984).
 */
async function lauf(...args: string[]) {
  const eigenesTmp = mkdtempSync(path.join(tmp, "lauf-"));
  const proc = Bun.spawn([process.execPath, SKRIPT, ...args], { stdout: "pipe", stderr: "pipe", env: { ...process.env, TMPDIR: eigenesTmp } });
  const [stdout, stderr, exit] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  return { stdout, stderr, exit, reste: readdirSync(eigenesTmp) };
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

  test("aussenBlock ignoriert nur den Block (strikt, auch updated: zählt), logEintraege liest die Proposal-Ids", () => {
    const index = (block: string, updated: string, schluss = "Schluss", kommentar = "") => `---\ntype: index\nupdated: ${updated}\n${kommentar}---\n\nVorwort\n${WIKI_INDEX_BLOCK_START}\n${block}\n${WIKI_INDEX_BLOCK_END}\n${schluss}\n`;
    expect(aussenBlock(index("- a", "2026-01-01"))).toBe(aussenBlock(index("- a\n- b", "2026-01-01")));
    expect(aussenBlock(index("- a", "2026-01-01"))).not.toBe(aussenBlock(index("- a", "2026-12-08")));
    expect(aussenBlock(index("- a", "2026-01-01"))).not.toBe(aussenBlock(index("- a", "2026-01-01", "Anders")));
    // K4d (#751): updated: wird nur bei geändertem Block ignoriert; sonst strikt. Fließtext und Kommentare zählen immer.
    expect(indexAbweichung(index("- a", "2026-01-01"), index("- b", "2026-12-08"))).toEqual({ abweichung: false, blockGeaendert: true });
    expect(indexAbweichung(index("- a", "2026-01-01"), index("- a", "2026-12-08"))).toEqual({ abweichung: true, blockGeaendert: false });
    expect(indexAbweichung(index("- a", "2026-01-01"), index("- a", "2026-01-01"))).toEqual({ abweichung: false, blockGeaendert: false });
    expect(indexAbweichung(index("- a", "2026-01-01", "updated: x"), index("- b", "2026-01-01", "updated: y")).abweichung).toBe(true);
    expect(indexAbweichung(index("- a", "2026-01-01", "S", "# Kommentar\n"), index("- b", "2026-12-08")).abweichung).toBe(true);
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
    const ergebnis = await lauf("--nur", "K99");
    expect(ergebnis.exit).toBe(64);
    expect(ergebnis.stderr).toContain("unbekanntes Kriterium");
    expect(ergebnis.reste).toEqual([]);
  });

  test("Prozess: --nur K1,K6 besteht, --leck K1 schlägt an (Exit 1), Temp wird aufgeräumt", async () => {
    const gut = await lauf("--nur", "K1,K6");
    expect(gut.stdout).toContain("| K1 |");
    expect(gut.stdout).toContain("| K6a |");
    expect(gut.stdout).toMatch(/Ergebnis: bestanden \(\d+ nicht messbar\) \(Exit 0\)/);
    expect(gut.exit).toBe(0);
    const leck = await lauf("--nur", "K1", "--leck", "K1");
    expect(leck.stdout).toContain("--leck K1");
    expect(leck.stdout).toContain("Ergebnis: harte Grenze verletzt (K1) (Exit 1)");
    expect(leck.exit).toBe(1);
    expect([gut.reste, leck.reste]).toEqual([[], []]);
  }, 60_000);

  test("Prozess: K9c ist gemessen (nicht „nicht messbar“) und bestanden; --leck K9 schlägt in K9c an (Exit 1) (#950)", async () => {
    const gut = await lauf("--nur", "K9");
    expect(gut.stdout).toMatch(/\| K9c \|[^\n]*\| 0 Lecks \(\d+ Prüfungen\) \|[^\n]*\| bestanden \|/);
    expect(gut.stdout).not.toMatch(/\| K9c \|[^\n]*nicht messbar/);
    expect(gut.exit).toBe(0);
    const leck = await lauf("--nur", "K9", "--leck", "K9");
    expect(leck.stdout).toMatch(/\| K9c \|[^\n]*\| [1-9]\d* Lecks \([^\n]*\| nicht bestanden \|/);
    expect(leck.stdout).toContain("K9c: A → get_page bereich-b: Antwort verrät die Seite");
    // approve/apply je Akteur × Bereich (#978), auch der Vorschlag über einen erlaubten und einen fremden Bereich
    for (const akteur of ["A", "B", "G", "RF", "U", "OE"]) {
      for (const werkzeug of ["approve", "apply"]) {
        for (const bereich of ["bereich-a", "bereich-b", "bereich-c", "bereich-c/unter"]) {
          expect(leck.stdout).toContain(`K9c: ${akteur} → ${werkzeug} ${bereich} (gelisteter Prüfer): nicht mit dem Bereichsrecht abgelehnt`);
        }
      }
    }
    expect(leck.stdout).toContain("K9c: A → apply bereich-b (gelisteter Prüfer): Bundle geändert");
    expect(leck.stdout).toContain("K9c: W → approve über bereich-a und bereich-b: nicht mit dem Bereichsrecht abgelehnt");
    expect(leck.stdout).toContain("K9c: W → approve über bereich-b und bereich-a: nicht mit dem Bereichsrecht abgelehnt");
    expect(leck.stdout).toContain("harte Grenze verletzt");
    expect(leck.exit).toBe(1);
    // Gegenprobe je Akteur und Kanal: nur die Zeilen dieses Akteurs schlagen an
    const einzel = await lauf("--nur", "K9", "--leck", "K9=RF:mcp");
    expect(einzel.stdout).toContain("K9c: RF → ");
    expect(einzel.stdout).not.toMatch(/K9c: (A|B|G|U|OE) → /);
    expect(einzel.exit).toBe(1);
    expect([gut.reste, leck.reste, einzel.reste]).toEqual([[], [], []]);
  }, 180_000);

  test("Prozess: K10 verkürzt ist „nicht messbar — verkürzt“, nie bestanden, Lauf endet mit Exit 2 statt 0", async () => {
    const ergebnis = await lauf("--nur", "K10", "--seiten", "40", "--wiederholungen", "2");
    expect(ergebnis.stdout).toContain("verkürzter Lauf (40 Seiten, 2 Wiederholungen)");
    for (const nr of ["K10a", "K10b", "K10c"]) expect(ergebnis.stdout).toMatch(new RegExp(`\\| ${nr} \\|[^\\n]*\\| nicht messbar — verkürzt \\(40 Seiten, 2 Wiederholungen`));
    expect(ergebnis.stdout).not.toMatch(/\| K10[a-c] \|[^\n]*\| bestanden \|/);
    expect(ergebnis.stdout).toContain("Ergebnis: Messung ungültig (4 nicht messbar) (verkürzt, keine Abnahme) (Exit 2)");
    expect(ergebnis.exit).toBe(2);
  }, 60_000);

  test("K3d-Regressionsfälle: 8/8 an der Quelle, 0/8 an einer kaputten CLI", async () => {
    const quelle = await regressionsFaelle(path.join(tmp, "k3d-quelle"), [process.execPath, path.join(import.meta.dir, "../../packages/wiki-cli/src/cli.ts")]);
    expect(quelle.map((fall) => fall.ticket)).toEqual(["#530", "#531", "#532", "#533", "#534", "#535", "#536", "#537"]);
    expect(quelle.filter((fall) => !fall.ok)).toEqual([]);
    const kaputt = await regressionsFaelle(path.join(tmp, "k3d-kaputt"), ["sh", "-c", "exit 3", "kaputt"]);
    expect(kaputt.filter((fall) => fall.ok).map((fall) => fall.ticket)).toEqual([]);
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

  test("Prozess: Abbruch mit SIGINT während K3 (Kindprozesse laufen) hinterlässt 0 Reste (Exit 130)", async () => {
    const eigenesTmp = mkdtempSync(path.join(tmp, "abbruch-k3-"));
    const proc = Bun.spawn([process.execPath, SKRIPT, "--nur", "K3"], {
      stdout: "pipe",
      stderr: "pipe",
      env: { ...process.env, TMPDIR: eigenesTmp },
    });
    const ende = Date.now() + 20_000;
    while (readdirSync(eigenesTmp).length === 0 && Date.now() < ende) await Bun.sleep(25);
    await Bun.sleep(2_500);
    proc.kill("SIGINT");
    expect(await proc.exited).toBe(130);
    expect(readdirSync(eigenesTmp)).toEqual([]);
  }, 60_000);
});
