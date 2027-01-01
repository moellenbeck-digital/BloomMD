/**
 * Tests der Referenzdaten des Messlaufs `wiki:abnahme` (#698): Soll-Tabelle, W1–W20 und Fehlerbundle passen zum Bundle und
 * zum Code. Die Messwerte selbst prüft der Messlauf, nicht dieser Test.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { readWikiBundle } from "../../packages/core/src/wiki";
import { abschnittVonZeile } from "./messlauf";
import { REFERENZ_BUNDLE, REPO, SOLL_SEITEN, UEBERHOLT_SEITE, W_FRAGEN, leseBefundArten, schreibeFehlerbundle, vergleicheBefunde } from "./referenz";

const tmp = mkdtempSync(path.join(tmpdir(), "wiki-abnahme-test-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const ueberschriften = (markdown: string): string[] =>
  markdown.split("\n").map((_zeile, nr) => abschnittVonZeile(markdown, nr + 1)).filter((titel, nr, alle) => titel && alle.indexOf(titel) === nr);

describe("wiki:abnahme Referenz (#698)", () => {
  test("Befundarten kommen aus dem Code (WikiIssueCode), ohne Doppelte", () => {
    const arten = leseBefundArten(readFileSync(path.join(REPO, "packages/core/src/wiki.ts"), "utf8"));
    expect(arten.length).toBeGreaterThanOrEqual(13);
    expect(new Set(arten).size).toBe(arten.length);
    expect(arten).toContain("broken-link");
    expect(arten).toContain("invalid-frontmatter");
  });

  test("Soll-Tabelle K5 nennt genau die Seiten des Referenzbundles", async () => {
    const bundle = await readWikiBundle(REFERENZ_BUNDLE);
    expect(bundle.pages.map((seite) => seite.path).sort()).toEqual(SOLL_SEITEN.map((seite) => seite.path).sort());
    expect(SOLL_SEITEN.find((seite) => seite.path === UEBERHOLT_SEITE)?.stufe).toBe("verified");
    // Jede Vertrauensstufe außer „Prüfung überholt“ (die entsteht im Lauf) und „ohne Quelle“ kommt vor.
    expect(new Set(SOLL_SEITEN.map((seite) => seite.stufe))).toEqual(new Set(["verified", "generated", "unattributed"]));
    expect(SOLL_SEITEN.some((seite) => seite.quellen === 0)).toBe(true);
  });

  test("W1–W20: jede erwartete Seite und jeder Abschnitt steht im Bundle, der Begriff im Abschnitt", () => {
    expect(W_FRAGEN.map((frage): string => frage.id)).toEqual(Array.from({ length: 20 }, (_, i) => `W${i + 1}`));
    for (const frage of W_FRAGEN) {
      const datei = path.join(REFERENZ_BUNDLE, frage.seite);
      expect(existsSync(datei)).toBe(true);
      const markdown = readFileSync(datei, "utf8");
      expect(ueberschriften(markdown)).toContain(frage.abschnitt);
      const zeilen = markdown.split("\n");
      const imAbschnitt = zeilen.some((zeile, nr) => zeile.toLowerCase().includes(frage.begriff.toLowerCase()) && abschnittVonZeile(markdown, nr + 1) === frage.abschnitt);
      expect({ frage: frage.id, imAbschnitt }).toEqual({ frage: frage.id, imAbschnitt: true });
    }
  });

  test("Fehlerbundle deckt jede Befundart genau einmal ab", () => {
    const arten = leseBefundArten(readFileSync(path.join(REPO, "packages/core/src/wiki.ts"), "utf8"));
    const fehler = schreibeFehlerbundle(path.join(tmp, "fehler"));
    const codes = [...fehler.erwartet.map((befund) => befund.code), fehler.kaputtErwartet.code];
    expect(codes.sort()).toEqual([...arten].sort());
    expect(fehler.negativ.length).toBeGreaterThanOrEqual(3);
    for (const fall of fehler.negativ) expect(existsSync(path.join(fehler.bundle, fall.path))).toBe(true);
    expect(fehler.negativ.map((fall) => fall.fall).join(" ")).toMatch(/Code-Block/);
    expect(fehler.negativ.map((fall) => fall.fall).join(" ")).toMatch(/#537/);
    expect(fehler.negativ.map((fall) => fall.fall).join(" ")).toMatch(/#536/);
  });

  test("vergleicheBefunde trennt erkannt, fehlt und falsch", () => {
    const ergebnis = vergleicheBefunde(
      [{ code: "broken-link", path: "a.md" }, { code: "missing-type", path: "b.md" }],
      [{ code: "broken-link", path: "a.md" }, { code: "broken-link", path: "c.md" }],
    );
    expect(ergebnis.erkannt).toEqual([{ code: "broken-link", path: "a.md" }]);
    expect(ergebnis.fehlt).toEqual([{ code: "missing-type", path: "b.md" }]);
    expect(ergebnis.falsch).toEqual([{ code: "broken-link", path: "c.md" }]);
  });
});
