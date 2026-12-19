import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { knowledgeSearchTerms } from "../../packages/core/src/knowledge";
import { bewerte, bisZumErstenTreffer, bisZumZitat, cloudMerkmale, run, summiere, type GanzeFrage, type Suche, type Treffer } from "./ganze-fragen";
import { findeLecks } from "./leck";
import { MAX_SUCHEN, inhaltswoerter, sucheOhneFuellwoerter, sucheOhneFuellwoerterEinzeln } from "./ganze-fragen-regeln";
import { akteur, darfLesen, quelle } from "./referenzsatz";
import { cloudName } from "./seed-workspace";

const fragen = JSON.parse(readFileSync(path.join(import.meta.dir, "ganze-fragen", "fragen.json"), "utf8")) as GanzeFrage[];
const hit = (quelleId: Treffer["quelle"], abschnitt: string): Treffer => ({ pfad: `p/${quelleId}`, quelle: quelleId, abschnitt, snippet: "", auszug: "" });
const suche = (...treffer: Treffer[]): Suche => ({ anfrage: "x", treffer, lecks: 0 });
const frage: GanzeFrage = { id: "T", art: "beleg", stil: "wortnah", akteur: "P-B", frage: "?", beleg: { quelle: "B-2", abschnitt: "Kündigungsfrist" } };

describe("rules (b), (b2)", () => {
  test("drop punctuation and function words, keep the rest in order", () => {
    expect(inhaltswoerter("Welche Kündigungsfrist hat der Lieferantenvertrag?")).toEqual(["Kündigungsfrist", "Lieferantenvertrag"]);
    expect(sucheOhneFuellwoerter("Wer hat was?")).toEqual([]);
  });
  test("(b2) adds single words, longest first, at most three searches without duplicates", () => {
    expect(sucheOhneFuellwoerterEinzeln("Welche Frist nennt der Liefervertrag zur Kündigung?")).toEqual(["Frist nennt Liefervertrag Kündigung", "Liefervertrag", "Kündigung"]);
    expect(sucheOhneFuellwoerterEinzeln("Wo ist das Glossar?")).toEqual(["Glossar"]);
    for (const entry of fragen) expect(sucheOhneFuellwoerterEinzeln(entry.frage).length).toBeLessThanOrEqual(MAX_SUCHEN);
    expect(knowledgeSearchTerms(sucheOhneFuellwoerter(fragen[0]!.frage)[0] ?? "")).not.toContain("?");
  });
});

describe("scoring", () => {
  test("section, card only, other card, nothing", () => {
    expect(bewerte(frage, [hit("B-2", "Kündigungsfrist")])).toBe("richtig");
    expect(bewerte(frage, [hit("B-2", "Lieferantenvertrag")])).toBe("nur-karte");
    expect(bewerte(frage, [hit("G-4", "Glossar")])).toBe("falsch");
    expect(bewerte(frage, [])).toBe("nichts");
    expect(bewerte({ ...frage, art: "gesperrt" }, [hit("B-2", "Kündigungsfrist")])).toBe("falsch");
  });
  test("request counts: until the first hit, until the cited hit", () => {
    const list = [suche(), suche(hit("G-4", "Glossar")), suche(hit("B-2", "Kündigungsfrist"))];
    expect(bisZumErstenTreffer(list)).toHaveLength(2);
    expect(bisZumZitat(list, "p/B-2#Kündigungsfrist")).toHaveLength(3);
    expect(bisZumZitat(list, null)).toHaveLength(3);
    expect(() => bisZumZitat(list, "p/A-1#x")).toThrow();
  });
  test("sums count each class once", () => {
    const sum = summiere([
      { frage, ergebnis: "richtig", anfragen: 1 },
      { frage: { ...frage, art: "ohne", stil: null }, ergebnis: "nichts", anfragen: 3 },
      { frage: { ...frage, art: "gesperrt", stil: null }, ergebnis: "falsch", anfragen: 2 },
    ]);
    expect(sum).toMatchObject({ richtig: 1, wortnah: 1, ohneKorrekt: 1, gesperrtKorrekt: 0, anfragenMittel: 2, anfragenMax: 3 });
  });
});

describe("question set", () => {
  test("quotas of the protocol", () => {
    const zahl = (filter: (entry: GanzeFrage) => boolean) => fragen.filter(filter).length;
    expect(fragen).toHaveLength(60);
    expect(new Set(fragen.map((entry) => entry.frage)).size).toBe(60);
    expect([zahl((f) => f.art === "beleg"), zahl((f) => f.stil === "wortnah"), zahl((f) => f.stil === "umschrieben"), zahl((f) => f.art === "ohne"), zahl((f) => f.art === "gesperrt")]).toEqual([32, 16, 16, 14, 14]);
  });
  test("evidence exists, is current, and is readable exactly for `beleg`", () => {
    for (const entry of fragen) {
      if (entry.art === "ohne") {
        expect(entry.beleg).toBeNull();
        continue;
      }
      const source = quelle(entry.beleg!.quelle);
      expect(source.veraltet ?? false).toBe(false);
      expect(source.abschnitte.map((s) => s.titel)).toContain(entry.beleg!.abschnitt);
      expect(darfLesen(akteur(entry.akteur), source.bereich)).toBe(entry.art === "beleg");
    }
  });
});

test("leak check sees a forbidden cloud map and accepts a readable one", () => {
  const antwort = (id: "A-1" | "G-4") => JSON.stringify({ hits: [{ path: cloudName(quelle(id)) }] });
  expect(findeLecks(antwort("A-1"), cloudMerkmale("P-B")).length).toBeGreaterThan(0);
  expect(findeLecks(antwort("G-4"), cloudMerkmale("P-B"))).toHaveLength(0);
});

test("refuses anything but a local instance", async () => {
  const env = Object.fromEntries(["P_A", "P_B", "P_V", "AG_A", "AG_B", "DI"].map((id) => [`BLOOMMD_TOKEN_${id}`, "x"]));
  expect(await run(["w"], { ...env, BLOOMMD_BASE_URL: "https://example.org" })).toBe(2);
});
