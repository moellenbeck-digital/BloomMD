import { describe, expect, test } from "bun:test";
import {
  DEFAULT_EMBEDDING_MODEL_ID,
  EMBEDDING_COLUMN_DIMENSION,
  EMBEDDING_NOT_CONFIGURED,
  EmbeddingError,
  createHttpEmbeddingProvider,
  embeddingConfigFromEnv,
  embeddingProviderFromEnv,
  type EmbeddingFetch,
  type HttpEmbeddingConfig,
} from "./embedding";

const CONFIG: HttpEmbeddingConfig = {
  baseUrl: "http://embedding.test:8080",
  modelId: DEFAULT_EMBEDDING_MODEL_ID,
  dimension: EMBEDDING_COLUMN_DIMENSION,
  timeoutMs: 50,
  batchSize: 2,
  requestModel: "BAAI/bge-m3",
};

/** Fester Stub: Vektor i hat in Stelle 0 den Wert (Index + 1), sonst 0; so ist die Reihenfolge prüfbar. */
function vektor(nr: number, dimension = EMBEDDING_COLUMN_DIMENSION): number[] {
  const werte = new Array<number>(dimension).fill(0);
  werte[0] = nr;
  return werte;
}

interface Aufruf {
  url: string;
  body: { model: string; input: string[]; encoding_format: string };
}

function stub(antwort: (aufruf: Aufruf, nr: number) => unknown | Promise<unknown>, aufrufe: Aufruf[] = []): { fetch: EmbeddingFetch; aufrufe: Aufruf[] } {
  const fetchStub: EmbeddingFetch = async (url, init) => {
    const aufruf: Aufruf = { url, body: JSON.parse(init.body) };
    aufrufe.push(aufruf);
    const ergebnis = await antwort(aufruf, aufrufe.length);
    if (ergebnis instanceof Response) return ergebnis;
    return new Response(JSON.stringify(ergebnis), { status: 200 });
  };
  return { fetch: fetchStub, aufrufe };
}

const okAntwort = (aufruf: Aufruf) => ({ data: aufruf.body.input.map((text, index) => ({ index, embedding: vektor(text.length) })) });

async function fehlerVon(lauf: Promise<unknown>): Promise<EmbeddingError> {
  try {
    await lauf;
  } catch (error) {
    if (error instanceof EmbeddingError) return error;
    throw error;
  }
  throw new Error("kein Fehler");
}

describe("HTTP-Adapter für /v1/embeddings", () => {
  test("Erfolg: ein Aufruf, Vektoren in Eingabereihenfolge, Modell-ID und Dimension am Provider", async () => {
    const { fetch, aufrufe } = stub(okAntwort);
    const provider = createHttpEmbeddingProvider(CONFIG, fetch);
    expect(provider.modelId).toBe("bge-m3-int8:1024");
    expect(provider.dimension).toBe(1024);
    const vektoren = await provider.embed(["ab", "abc"]);
    expect(vektoren.map((v) => [v.length, v[0]])).toEqual([[1024, 2], [1024, 3]]);
    expect(aufrufe).toHaveLength(1);
    expect(aufrufe[0]!.url).toBe("http://embedding.test:8080/v1/embeddings");
    expect(aufrufe[0]!.body).toEqual({ model: "BAAI/bge-m3", input: ["ab", "abc"], encoding_format: "float" });
  });

  test("Stapel: 5 Texte bei Stapelgröße 2 ergeben 3 Aufrufe, Reihenfolge bleibt", async () => {
    const { fetch, aufrufe } = stub(okAntwort);
    const provider = createHttpEmbeddingProvider(CONFIG, fetch);
    const vektoren = await provider.embed(["a", "bb", "ccc", "dddd", "eeeee"]);
    expect(aufrufe.map((a) => a.body.input.length)).toEqual([2, 2, 1]);
    expect(vektoren.map((v) => v[0])).toEqual([1, 2, 3, 4, 5]);
  });

  test("Antwort mit vertauschtem index wird nach index geordnet", async () => {
    const { fetch } = stub((aufruf) => ({ data: aufruf.body.input.map((text, index) => ({ index, embedding: vektor(text.length) })).reverse() }));
    const vektoren = await createHttpEmbeddingProvider(CONFIG, fetch).embed(["a", "bb"]);
    expect(vektoren.map((v) => v[0])).toEqual([1, 2]);
  });

  test("leere Liste: kein Aufruf", async () => {
    const { fetch, aufrufe } = stub(okAntwort);
    expect(await createHttpEmbeddingProvider(CONFIG, fetch).embed([])).toEqual([]);
    expect(aufrufe).toEqual([]);
  });

  test("Zeitlimit: ein hängender Dienst endet mit timeout", async () => {
    const hängt: EmbeddingFetch = (_url, init) =>
      new Promise((_resolve, reject) => init.signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError"))));
    const fehler = await fehlerVon(createHttpEmbeddingProvider(CONFIG, hängt).embed(["a"]));
    expect(fehler.code).toBe("timeout");
    expect(fehler.message).toContain("50 ms");
  });

  test("Dienst nicht erreichbar: Verbindungsfehler wird unreachable, ohne Texte in der Meldung", async () => {
    const abgelehnt: EmbeddingFetch = async () => {
      throw new TypeError("fetch failed: ECONNREFUSED");
    };
    const fehler = await fehlerVon(createHttpEmbeddingProvider(CONFIG, abgelehnt).embed(["Geheimer Karteninhalt"]));
    expect(fehler.code).toBe("unreachable");
    expect(fehler.message).toContain("nicht erreichbar");
    expect(fehler.message).toContain("embedding.test:8080");
    expect(fehler.message).not.toContain("Geheimer Karteninhalt");
  });

  test("falsche Dimension: 768 statt 1024 ist ein Fehler, nichts wird gekürzt oder aufgefüllt", async () => {
    const { fetch } = stub((aufruf) => ({ data: aufruf.body.input.map((_text, index) => ({ index, embedding: vektor(1, 768) })) }));
    const fehler = await fehlerVon(createHttpEmbeddingProvider(CONFIG, fetch).embed(["a"]));
    expect(fehler.code).toBe("wrong_dimension");
    expect(fehler.message).toContain("768");
    expect(fehler.message).toContain("nicht gekürzt");
  });

  test("falsche Anzahl: weniger oder mehr Vektoren als Texte", async () => {
    const zuWenig = stub((aufruf) => ({ data: okAntwort(aufruf).data.slice(0, 1) }));
    expect((await fehlerVon(createHttpEmbeddingProvider(CONFIG, zuWenig.fetch).embed(["a", "b"]))).code).toBe("wrong_count");
    const zuViel = stub((aufruf) => ({ data: [...okAntwort(aufruf).data, { index: 5, embedding: vektor(1) }] }));
    expect((await fehlerVon(createHttpEmbeddingProvider(CONFIG, zuViel.fetch).embed(["a"]))).code).toBe("wrong_count");
  });

  test("HTTP-Fehler, kaputtes JSON, doppelter index und nicht endliche Werte", async () => {
    const http = stub(() => new Response("kaputt", { status: 503 }));
    const e503 = await fehlerVon(createHttpEmbeddingProvider(CONFIG, http.fetch).embed(["a"]));
    expect([e503.code, e503.message]).toEqual(["service_error", "Embedding-Dienst embedding.test:8080 antwortet mit HTTP 503"]);
    const kaputt = stub(() => new Response("<html>", { status: 200 }));
    expect((await fehlerVon(createHttpEmbeddingProvider(CONFIG, kaputt.fetch).embed(["a"]))).code).toBe("invalid_response");
    const doppelt = stub(() => ({ data: [{ index: 0, embedding: vektor(1) }, { index: 0, embedding: vektor(2) }] }));
    expect((await fehlerVon(createHttpEmbeddingProvider(CONFIG, doppelt.fetch).embed(["a", "b"]))).code).toBe("invalid_response");
    const nan = stub(() => ({ data: [{ index: 0, embedding: [...vektor(1).slice(1), "x"] }] }));
    expect((await fehlerVon(createHttpEmbeddingProvider(CONFIG, nan.fetch).embed(["a"]))).code).toBe("invalid_response");
  });

  test("Dimension der Konfiguration ≠ vector(1024): klarer Fehler beim Bau, keine Kürzung", () => {
    const fehler = (() => {
      try {
        createHttpEmbeddingProvider({ ...CONFIG, dimension: 512 });
      } catch (error) {
        return error as EmbeddingError;
      }
      throw new Error("kein Fehler");
    })();
    expect(fehler.code).toBe("wrong_dimension");
    expect(fehler.message).toContain("vector(1024)");
  });
});

describe("Konfiguration aus Umgebungsvariablen", () => {
  test("ohne URL: aus, mit Grund", () => {
    expect(embeddingConfigFromEnv({})).toBeNull();
    expect(embeddingConfigFromEnv({ BLOOMMD_EMBEDDING_URL: "  " })).toBeNull();
    expect(embeddingProviderFromEnv({})).toEqual({ ok: false, reason: EMBEDDING_NOT_CONFIGURED });
    expect(EMBEDDING_NOT_CONFIGURED).toBe("Embedding-Dienst nicht konfiguriert");
  });

  test("Voreinstellungen und alle Variablen", () => {
    expect(embeddingConfigFromEnv({ BLOOMMD_EMBEDDING_URL: "http://embedding:8080/" })).toEqual({
      baseUrl: "http://embedding:8080",
      modelId: "bge-m3-int8:1024",
      dimension: 1024,
      timeoutMs: 30_000,
      batchSize: 16,
      requestModel: "BAAI/bge-m3",
    });
    expect(
      embeddingConfigFromEnv({
        BLOOMMD_EMBEDDING_URL: "https://emb.example/v1",
        BLOOMMD_EMBEDDING_MODEL_ID: "bge-m3-int8:1024",
        BLOOMMD_EMBEDDING_DIMENSION: "1024",
        BLOOMMD_EMBEDDING_TIMEOUT_MS: "5000",
        BLOOMMD_EMBEDDING_BATCH_SIZE: "8",
        BLOOMMD_EMBEDDING_REQUEST_MODEL: "bge-m3",
      }),
    ).toEqual({ baseUrl: "https://emb.example", modelId: "bge-m3-int8:1024", dimension: 1024, timeoutMs: 5000, batchSize: 8, requestModel: "bge-m3" });
  });

  test("ungültige Werte: invalid_config; Dimension ≠ 1024: wrong_dimension", () => {
    const code = (env: Record<string, string>) => {
      try {
        embeddingConfigFromEnv({ BLOOMMD_EMBEDDING_URL: "http://x:1", ...env });
      } catch (error) {
        return (error as EmbeddingError).code;
      }
      return null;
    };
    expect(code({ BLOOMMD_EMBEDDING_URL: "ftp://x" })).toBe("invalid_config");
    expect(code({ BLOOMMD_EMBEDDING_URL: "kein url" })).toBe("invalid_config");
    expect(code({ BLOOMMD_EMBEDDING_TIMEOUT_MS: "0" })).toBe("invalid_config");
    expect(code({ BLOOMMD_EMBEDDING_BATCH_SIZE: "abc" })).toBe("invalid_config");
    expect(code({ BLOOMMD_EMBEDDING_DIMENSION: "768" })).toBe("wrong_dimension");
    expect(code({})).toBeNull();
  });
});
