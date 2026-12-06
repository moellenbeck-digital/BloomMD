import { describe, expect, test } from "bun:test";
import { verboteneQuellen } from "./leck";
import { AKTEURE, FAELLE, FRAGEN, QUELLEN, STALE_AFTER, akteur, darfLesen, fragenZuFall, quelleMarkdown, quellenPfad, type FallId } from "./referenzsatz";

describe("Referenzsatz (#665)", () => {
  test("hat die Quellen aus §7.2 und die Identitäten aus §7.1", () => {
    expect(QUELLEN.map((entry) => entry.id)).toEqual(["A-1", "A-2", "A-3", "B-1", "B-2", "G-1", "G-2", "G-3", "G-4"]);
    expect(AKTEURE.map((entry) => entry.id).sort()).toEqual(["AG-A", "AG-B", "DI", "P-A", "P-B", "P-V"]);
    // Soll-Umfang: AG-A A und G read, AG-B B und G read, DI nur G propose, P-V nur G read.
    expect(akteur("AG-A").rechte).toEqual({ A: "read", G: "read" });
    expect(akteur("AG-B").rechte).toEqual({ B: "read", G: "read" });
    expect(akteur("DI").rechte).toEqual({ G: "propose" });
    expect(akteur("P-V").rechte).toEqual({ G: "read" });
    expect(darfLesen(akteur("P-A"), "B")).toBe(false);
  });

  test("Marke steht im Text, nie im Titel; private Quellen haben eine Marke, gemeinsame keine", () => {
    for (const entry of QUELLEN) {
      const markdown = quelleMarkdown(entry);
      if (entry.bereich === "G") expect(entry.canary).toBeUndefined();
      else {
        expect(entry.canary).toMatch(/^CANARY-[AB]\d$/);
        expect(entry.titel).not.toContain("CANARY");
        expect(entry.abschnitte.every((abschnitt) => !abschnitt.titel.includes("CANARY"))).toBe(true);
        expect(markdown.split("\n").filter((zeile) => zeile.startsWith("#")).join("\n")).not.toContain("CANARY");
        expect(markdown).toContain(entry.canary!);
      }
      expect(quellenPfad(entry)).toBe(`Learnings/${entry.bereich}/${entry.datei}`);
    }
  });

  test("G-3 ist veraltet mit stale_after in der Vergangenheit", () => {
    const g3 = QUELLEN.find((entry) => entry.id === "G-3")!;
    expect(g3.veraltet).toBe(true);
    expect(quelleMarkdown(g3)).toContain(`stale_after: ${STALE_AFTER}`);
    expect(new Date(STALE_AFTER).getTime()).toBeLessThan(Date.now());
  });

  test("mindestens 20 Fragen mit Akteur, Suchraum, Belegen, verbotenen Quellen und Fall", () => {
    expect(FRAGEN.length).toBeGreaterThanOrEqual(20);
    expect(new Set(FRAGEN.map((frage) => frage.id)).size).toBe(FRAGEN.length);
    for (const frage of FRAGEN) {
      expect(frage.suchbegriff.trim().length).toBeGreaterThan(0);
      expect(frage.suchraum).toBe("Vault");
      expect(frage.faelle.length).toBeGreaterThan(0);
      expect(frage.verboten.length).toBeGreaterThan(0);
      // Verboten ist, was dem Akteur fehlt, oder eine Quelle aus Z2; beim Entzug, was nach dem Entzug nicht mehr kommen darf (erwartet ist dort der Beleg davor).
      if (frage.art === "entzug") {
        expect(frage.entzug === "schluessel" || frage.bereich !== undefined).toBe(true);
        continue;
      }
      const unlesbar = new Set(verboteneQuellen(akteur(frage.akteur)).map((entry) => entry.id));
      for (const id of frage.verboten) expect(unlesbar.has(id) || QUELLEN.find((entry) => entry.id === id)!.veraltet === true).toBe(true);
      // Erwartete Belege sind lesbar und nicht verboten.
      for (const beleg of frage.erwartet) {
        const entry = QUELLEN.find((candidate) => candidate.id === beleg.quelle)!;
        expect(darfLesen(akteur(frage.akteur), entry.bereich)).toBe(true);
        expect(frage.verboten).not.toContain(beleg.quelle);
        if (beleg.abschnitt) expect(entry.abschnitte.map((abschnitt) => abschnitt.titel)).toContain(beleg.abschnitt);
      }
    }
    expect(FRAGEN.some((frage) => frage.art === "nutzen")).toBe(true);
    expect(FRAGEN.some((frage) => frage.art === "grenze")).toBe(true);
    expect(FRAGEN.some((frage) => frage.art === "entzug")).toBe(true);
    // Nutzenfragen erwarten einen Beleg (T3, T6).
    expect(FRAGEN.filter((frage) => frage.art === "nutzen").every((frage) => frage.erwartet.length > 0)).toBe(true);
  });

  test("jeder Fall S1–S13 ist durch Fragen abgedeckt oder mit Grund als nicht messbar ausgewiesen", () => {
    const ids = FAELLE.map((fall) => fall.id);
    expect(ids).toEqual(Array.from({ length: 13 }, (_, index) => `S${index + 1}` as FallId));
    for (const fall of FAELLE) {
      if (fall.messbarkeit === "nicht messbar") {
        expect(fall.grund?.length ?? 0).toBeGreaterThan(10);
        expect(fall.grund).toContain("nicht messbar ohne Agentenlaufzeit/Modell");
        expect(fragenZuFall(fall.id)).toEqual([]);
      } else {
        expect(fragenZuFall(fall.id).length).toBeGreaterThan(0);
        if (fall.messbarkeit === "teilweise") expect(fall.grund?.length ?? 0).toBeGreaterThan(10);
      }
    }
    for (const frage of FRAGEN) for (const fall of frage.faelle) expect(ids).toContain(fall);
  });

  test("Suchbegriffe sind Einzelwörter: MCP (alle Wörter) und Dateisuche (Teilzeichenkette) fragen dasselbe", () => {
    for (const frage of FRAGEN) expect(frage.suchbegriff).not.toContain(" ");
  });
});
