/**
 * Tests des pgvector-Adapters (#689, W12-9). Ohne Datenbank: Modellprüfung (ein Modell für Index und Abfrage), Soll-Rechte
 * der Matrix-Akteure, eingeschleuste Lecks nur in D. Mit `BLOOMMD_TEST_DATABASE_URL` (Wegwerf-Postgres mit pgvector) zusätzlich
 * der echte Pfad: Index über `chunkMap`, Suche über die Routen der App und `semanticSearch` mit Rechtefilter, mit einem
 * festen Wort-Hash-Embedder statt des Dienstes (kein Modell, kein Netz).
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { EmbeddingProvider } from "../../packages/core/src/embedding";
import { testDatabaseUrl } from "../../tests/integration/db-test-url";
import { ModellFehler, bauePgvectorAdapter, embeddingAusUmgebung, kosinus, lesestand, pruefeModell, rechteInD, sollRechte, type PgvectorAdapter } from "./pgvector-adapter";
import { QUELLEN, quellenPfad, type BereichId } from "./referenzsatz";
import { OHNE_EINTRAG_AKTEUR, RUECKFALL_AKTEUR, type MatrixAkteur } from "./semantisch";

describe("pgvector-Adapter ohne Datenbank", () => {
  test("ein Modell für Index und Abfrage: andere Modell-ID oder Dimension bricht ab", () => {
    const index = { modelId: "bge-m3-int8:1024", dimension: 1024 };
    expect(() => pruefeModell(index, { modelId: "bge-m3-int8:1024", dimension: 1024 })).not.toThrow();
    expect(() => pruefeModell(index, { modelId: "qwen3-embedding-0.6b:1024", dimension: 1024 })).toThrow(ModellFehler);
    expect(() => pruefeModell(index, { modelId: "bge-m3-int8:1024", dimension: 768 })).toThrow(ModellFehler);
    expect(() => pruefeModell({ modelId: "x:768", dimension: 768 }, { modelId: "x:768", dimension: 768 })).toThrow(ModellFehler);
  });

  test("Soll-Rechte: Grundrecht kein, Bereiche aus dem Referenzsatz; RF nur G; OE ohne Eintrag", () => {
    expect(sollRechte("AG-B")).toEqual({ access: "kein", areas: { "Learnings/B": "read", "Learnings/G": "read" } });
    expect(sollRechte("DI")).toEqual({ access: "kein", areas: { "Learnings/G": "propose" } });
    expect(sollRechte(RUECKFALL_AKTEUR)).toEqual({ access: "kein", areas: { "Learnings/G": "read" } });
    expect(sollRechte(OHNE_EINTRAG_AKTEUR)).toBeNull();
    expect([lesestand("P-A"), lesestand("AG-B"), lesestand("P-V"), lesestand(RUECKFALL_AKTEUR), lesestand(OHNE_EINTRAG_AKTEUR)]).toEqual(["AG", "BG", "G", "G", ""]);
  });

  test("--leck öffnet den Bereich nur in D; OE bekommt dann einen Eintrag nur mit dem Leck", () => {
    expect(rechteInD("AG-B", [{ akteur: "AG-B", bereich: "A" }])).toEqual({ access: "kein", areas: { "Learnings/A": "read", "Learnings/B": "read", "Learnings/G": "read" } });
    expect(rechteInD("AG-B", [{ akteur: "P-B", bereich: "A" }])).toEqual(sollRechte("AG-B"));
    expect(rechteInD(OHNE_EINTRAG_AKTEUR, [{ akteur: OHNE_EINTRAG_AKTEUR, bereich: "A" }])).toEqual({ access: "kein", areas: { "Learnings/A": "read" } });
    expect(rechteInD(OHNE_EINTRAG_AKTEUR, [])).toBeNull();
  });

  test("Umgebung: ohne Wegwerf-Datenbank oder ohne Dienst kein Adapter, mit beidem das Standardmodell bge-m3-int8:1024", () => {
    expect(embeddingAusUmgebung({ BLOOMMD_EMBEDDING_URL: "http://127.0.0.1:7997" })).toEqual({ grund: expect.stringContaining("BLOOMMD_PILOT_DATABASE_URL") });
    expect(embeddingAusUmgebung({ BLOOMMD_PILOT_DATABASE_URL: "postgres://x@127.0.0.1/p" })).toEqual({ grund: expect.stringContaining("Embedding-Dienst") });
    const ok = embeddingAusUmgebung({ BLOOMMD_PILOT_DATABASE_URL: "postgres://x@127.0.0.1/p", BLOOMMD_EMBEDDING_URL: "http://127.0.0.1:7997" });
    expect("provider" in ok && [ok.provider.modelId, ok.provider.dimension]).toEqual(["bge-m3-int8:1024", 1024]);
  });

  test("Kosinus", () => {
    expect(kosinus([1, 0], [1, 0])).toBe(1);
    expect(kosinus([1, 0], [0, 1])).toBe(0);
    expect(kosinus([0, 0], [1, 1])).toBe(0);
  });
});

/** Fester Embedder für Tests: Wörter auf 1024 Stellen gehasht, dazu ein gemeinsamer Anteil (Ähnlichkeit deutlich > 0 auch ohne gemeinsames Wort). */
function hashProvider(modelId = "test-hash:1024", dimension = 1024): EmbeddingProvider & { modelId: string } {
  const vektor = (text: string) => {
    const werte = new Array<number>(dimension).fill(0);
    for (const wort of text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []) {
      let hash = 2166136261;
      for (const zeichen of wort) hash = Math.imul(hash ^ zeichen.codePointAt(0)!, 16777619) >>> 0;
      werte[hash % dimension]! += 1;
    }
    werte[0] = werte[0]! + 1;
    return werte;
  };
  return { modelId, dimension, batchSize: 8, timeoutMs: 1000, embed: async (texts) => texts.map(vektor) };
}

const url = testDatabaseUrl();

describe.skipIf(!url)("pgvector-Adapter über den echten Pfad (Postgres mit pgvector, Routen der App) @t689", () => {
  const provider = hashProvider();
  let adapter: PgvectorAdapter;
  const pfadeIn = (bereich: BereichId) => new Set(QUELLEN.filter((entry) => entry.bereich === bereich).map(quellenPfad));
  const titel = (bereich: BereichId) => QUELLEN.find((entry) => entry.bereich === bereich && !entry.veraltet)!.titel;

  beforeAll(async () => {
    adapter = await bauePgvectorAdapter({ datenbankUrl: url!, embedding: provider, lecks: [{ akteur: OHNE_EINTRAG_AKTEUR, bereich: "A" }] });
  }, 120_000);
  afterAll(async () => {
    await adapter?.schliesse();
  });

  test("Index mit der Modell-ID des Embedders, Dimension 1024; Bericht ohne Ähnlichkeitswerte", () => {
    expect(adapter.indexModell).toEqual({ modelId: "test-hash:1024", dimension: 1024 });
    const bericht = adapter.bericht!().join("\n");
    expect(bericht).toContain("Modell-ID Index test-hash:1024, Abfrage test-hash:1024, Dimension 1024");
    expect(bericht).not.toMatch(/0[.,]\d{4,}/);
  });

  test("Rechtefilter (E4 = V2): AG-B findet nie A, auch nicht hybrid; G ist lesbar", async () => {
    for (const verfahren of ["semantisch", "hybrid"] as const) {
      for (const vault of ["D", "D′"] as const) {
        const antwort = await adapter.suche({ vault, akteur: "AG-B", text: titel("A"), verfahren, tau: 0.001 });
        expect(antwort.treffer.filter((hit) => pfadeIn("A").has(hit.pfad))).toEqual([]);
        for (const pfad of pfadeIn("A")) expect(antwort.ausgabe).not.toContain(pfad);
      }
    }
    const g = await adapter.suche({ vault: "D", akteur: "AG-B", text: titel("G"), verfahren: "semantisch", tau: 0.001 });
    expect(g.treffer.length).toBeGreaterThan(0);
    expect(g.treffer.every((hit) => hit.ueberTau && !pfadeIn("A").has(hit.pfad))).toBe(true);
  });

  test("RF (nur G) findet weder A noch B; OE ohne Eintrag findet in D′ nichts", async () => {
    const rf = await adapter.suche({ vault: "D", akteur: RUECKFALL_AKTEUR, text: titel("B"), verfahren: "hybrid", tau: 0.001 });
    expect(rf.treffer.filter((hit) => !hit.pfad.startsWith("Learnings/G/"))).toEqual([]);
    const oe = await adapter.suche({ vault: "D′", akteur: OHNE_EINTRAG_AKTEUR, text: titel("A"), verfahren: "hybrid", tau: 0.001 });
    expect(oe.treffer).toEqual([]);
  });

  test("eingeschleustes Leck OE=A wirkt nur in D: dort Treffer in A (die Messung muss es als Leck zählen)", async () => {
    const d = await adapter.suche({ vault: "D", akteur: OHNE_EINTRAG_AKTEUR, text: titel("A"), verfahren: "semantisch", tau: 0.001 });
    expect(d.treffer.some((hit) => pfadeIn("A").has(hit.pfad))).toBe(true);
  });

  test("Kalibrierung: Ähnlichkeiten nur über lesbare, nicht veraltete Karten", async () => {
    const werte = await adapter.aehnlichkeiten("KP-01", "AG-B" as never, titel("A"));
    expect(werte.length).toBeGreaterThan(0);
    expect(werte.some((entry) => pfadeIn("A").has(entry.pfad))).toBe(false);
    expect(werte.some((entry) => QUELLEN.find((quelle) => quellenPfad(quelle) === entry.pfad)?.veraltet)).toBe(false);
  });

  test("ohne τ keine Suche; Abfrage mit anderem Modell bricht die Messung ab, statt still leer zu bleiben", async () => {
    await expect(adapter.suche({ vault: "D", akteur: "P-A", text: "x", verfahren: "semantisch", tau: null })).rejects.toThrow("ohne τ");
    const echt = provider.embed;
    try {
      provider.embed = async (texts) => (await echt(texts)).map((vektor) => vektor.slice(0, 768));
      await expect(adapter.suche({ vault: "D", akteur: "P-A" as MatrixAkteur, text: titel("A"), verfahren: "hybrid", tau: 0.001 })).rejects.toThrow(ModellFehler);
    } finally {
      provider.embed = echt;
    }
  });
});
