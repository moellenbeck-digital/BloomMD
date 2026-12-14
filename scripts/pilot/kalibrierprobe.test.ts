import { describe, expect, test } from "bun:test";
import { ProbeFehler, ergebnisZeile, laufe, probe, probeEingabe, type ProbeEingabe, type ProbeMatrix } from "./kalibrierprobe";
import { KALIBRIER_FRAGEN, OHNE_BELEG_FRAGEN, R46_FRAGEN, SEMANTISCHE_FRAGEN } from "./referenzsatz";

const eingabe = probeEingabe();

/**
 * Eine Matrix mit Vorgabewerten: der Beleg jeder KP bekommt `kp`, jeder andere Chunk `rest`; jede KN bekommt `kn` auf dem
 * ersten Chunk (`ausnahmen`: KN-ID → eigener Wert) und `rest` sonst.
 */
function matrix(optionen: { kp: number | ((id: string) => number); kn: number; rest?: number; ausnahmen?: Record<string, number> }): ProbeMatrix {
  const rest = optionen.rest ?? 0;
  const werte: Record<string, Array<number | null>> = {};
  for (const frage of eingabe.fragen) {
    const zeile: Array<number | null> = eingabe.chunks.map(() => rest);
    if (frage.art === "nutzen") {
      const index = eingabe.chunks.findIndex((chunk) => frage.erwartet.includes(chunk.pfad));
      zeile[index] = typeof optionen.kp === "function" ? optionen.kp(frage.id) : optionen.kp;
    } else zeile[0] = optionen.ausnahmen?.[frage.id] ?? optionen.kn;
    werte[frage.id] = zeile;
  }
  return { kandidat: "test", werte };
}

describe("@t815 Kalibrierprobe (Stufe 1)", () => {
  test("@t815 Eingabe: nur der Korpus von P-B (G ohne veraltet, 13 Chunks) und die 46 Kalibrierfragen, keine Abnahmefrage", () => {
    expect(eingabe.chunks.length).toBe(13);
    expect(eingabe.chunks.every((chunk) => chunk.pfad.startsWith("Learnings/G/"))).toBe(true);
    expect(eingabe.chunks.some((chunk) => chunk.pfad.includes("Bereitschaftsplan-2025"))).toBe(false);
    expect(eingabe.fragen.map((frage) => frage.id)).toEqual(KALIBRIER_FRAGEN.map((frage) => frage.id));
    expect(eingabe.fragen.filter((frage) => frage.art === "nutzen").length).toBe(6);
    expect(eingabe.fragen.filter((frage) => frage.art === "negativ").length).toBe(40);
    const verboten = new Set([...SEMANTISCHE_FRAGEN, ...OHNE_BELEG_FRAGEN, ...R46_FRAGEN].map((frage) => frage.frage));
    for (const frage of eingabe.fragen) {
      expect(verboten.has(frage.text), frage.id).toBe(false);
      expect(frage.id).toMatch(/^K[PN]-\d{2}$/);
    }
    // Jede KP hat ihren Beleg im Korpus.
    for (const frage of eingabe.fragen.filter((entry) => entry.art === "nutzen")) expect(eingabe.chunks.some((chunk) => frage.erwartet.includes(chunk.pfad)), frage.id).toBe(true);
  });

  test("@t815 trennbar: τ ist der abgerundete Wert der fünftbesten KP, jede KN darunter", () => {
    const ergebnis = probe(eingabe, matrix({ kp: (id) => (id === "KP-06" ? 0.3 : 0.8123), kn: 0.5 }));
    expect(ergebnis).toMatchObject({ art: "tau", tau: 0.812, kpBehalten: 5, kpGesamt: 6 });
    expect(ergebnisZeile(ergebnis)).toBe("test: τ = 0.812 (KP 5/6 behalten)");
  });

  test("@t815 KN über dem τ: „kein τ“, die verhindernden KN werden genannt, nicht die übrigen", () => {
    const ergebnis = probe(eingabe, matrix({ kp: 0.6, kn: 0.2, ausnahmen: { "KN-23": 0.7, "KN-21": 0.65, "KN-29": 0.6 } }));
    expect(ergebnis).toMatchObject({ art: "kein-tau", verhindernd: ["KN-23", "KN-21", "KN-29"] });
    expect(ergebnisZeile(ergebnis)).toContain("kein τ, verhindert durch KN-23, KN-21, KN-29");
  });

  test("@t815 zu wenige KP im Top 5: „kein τ“ ohne verhindernde KN; keine Rohwerte in der Zeile außer τ", () => {
    const werte = matrix({ kp: 0.9, kn: 0.1 });
    for (const id of ["KP-01", "KP-02", "KP-03"]) werte.werte![id] = eingabe.chunks.map(() => null);
    const ergebnis = probe(eingabe, werte);
    expect(ergebnis).toMatchObject({ art: "kein-tau", verhindernd: [] });
    expect(ergebnisZeile(ergebnis)).not.toMatch(/0\.\d{2}/);
  });

  test("@t815 nicht messbar: Zeile mit Grund, ohne Werte; Exit 1", () => {
    const ergebnis = probe(eingabe, { kandidat: "llm", nichtMessbar: "kein Modell im Speicherrahmen" });
    expect(ergebnisZeile(ergebnis)).toBe("llm: nicht messbar — kein Modell im Speicherrahmen");
    const dateien: Record<string, string> = { "m.json": JSON.stringify({ kandidat: "llm", nichtMessbar: "kein Modell im Speicherrahmen" }) };
    expect(laufe(["--matrix", "m.json"], (pfad) => dateien[pfad]!)).toEqual({ exit: 1, ausgabe: ["llm: nicht messbar — kein Modell im Speicherrahmen"], fehler: null });
  });

  test("@t815 Aufruf: Exit 0 bei τ, 1 ohne τ, 2 bei ungültiger Datei, fremder Frage oder falscher Länge", () => {
    const dateien: Record<string, string> = {
      "gut.json": JSON.stringify(matrix({ kp: 0.8, kn: 0.2 })),
      "schlecht.json": JSON.stringify(matrix({ kp: 0.8, kn: 0.9 })),
      "kaputt.json": "{",
    };
    const lies = (pfad: string) => dateien[pfad]!;
    expect(laufe(["--matrix", "gut.json"], lies).exit).toBe(0);
    expect(laufe(["--matrix", "gut.json", "--matrix", "schlecht.json"], lies).exit).toBe(1);
    expect(laufe(["--matrix", "kaputt.json"], lies).exit).toBe(2);
    expect(laufe([], lies).exit).toBe(2);
    expect(laufe(["--unbekannt"], lies).exit).toBe(2);
    // E9: Abnahmefragen sind in einer Matrix verboten.
    const fremd = matrix({ kp: 0.8, kn: 0.2 });
    fremd.werte!["R46-01"] = eingabe.chunks.map(() => 0.1);
    expect(() => probe(eingabe, fremd)).toThrow(ProbeFehler);
    expect(() => probe(eingabe, fremd)).toThrow("E9");
    const kurz = matrix({ kp: 0.8, kn: 0.2 });
    kurz.werte!["KP-01"] = [0.1];
    expect(() => probe(eingabe, kurz)).toThrow("ein Wert je Chunk");
  });

  test("@t815 --eingabe schreibt Korpus und Fragen als JSON", () => {
    const geschrieben: Record<string, string> = {};
    const ergebnis = laufe(["--eingabe", "e.json"], undefined, (pfad, inhalt) => void (geschrieben[pfad] = inhalt));
    expect(ergebnis).toEqual({ exit: 0, ausgabe: ["Eingabe geschrieben: 13 Chunks, 46 Kalibrierfragen (KP/KN)"], fehler: null });
    const gelesen = JSON.parse(geschrieben["e.json"]!) as ProbeEingabe;
    expect(gelesen.chunks.length).toBe(13);
    expect(gelesen.fragen.length).toBe(46);
  });
});
