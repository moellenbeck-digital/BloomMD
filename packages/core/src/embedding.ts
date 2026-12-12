/**
 * The embedding provider of the semantic search (ticket #692, W12-4; docs/SEMANTISCHE-SUCHE.md 1.4, 6.1, E1, E8).
 *
 * `EmbeddingProvider` is the one interface the indexer (W12-5) and the query path (W12-6) talk to. The model runs as
 * its own service in the cluster (BGE-M3, int8/ONNX), never in the app pod. `createHttpEmbeddingProvider` speaks the
 * OpenAI-compatible `POST /v1/embeddings` that ready-made servers (TEI, Infinity) offer, so there is no server code of
 * our own and the same adapter fits an API model later (W12-12).
 *
 * Rules:
 * - **Typed errors.** Every failure is an `EmbeddingError` with a `code`: `timeout`, `unreachable`, `wrong_dimension`,
 *   `wrong_count`, plus `service_error` (HTTP status other than 2xx), `invalid_response`, `invalid_config`. A message
 *   never contains the texts that were sent (they come from a workspace the caller may not log).
 * - **No truncation.** The dimension is checked against the index column (`EMBEDDING_COLUMN_DIMENSION`, `vector(1024)`
 *   in `bloom_embedding_chunks`) when the provider is built and against every returned vector. A vector of another
 *   length is an error, never cut or padded.
 * - **Off without URL.** `embeddingProviderFromEnv` returns `{ ok: false, reason }` when no URL is set; nothing is
 *   called, nothing is guessed.
 * - **Batches.** `embed` splits a long list into requests of at most `batchSize` texts; every request has its own time
 *   limit. The result keeps the order of the input.
 *
 * No database, no clock beyond the timer of the time limit, no global state: `fetch` is injectable for tests.
 */

/** Dimension of `embedding vector(1024)` in `bloom_embedding_chunks` (docs 2.2). */
export const EMBEDDING_COLUMN_DIMENSION = 1024;
export const DEFAULT_EMBEDDING_MODEL_ID = "bge-m3-int8:1024";
export const DEFAULT_EMBEDDING_REQUEST_MODEL = "BAAI/bge-m3";
export const DEFAULT_EMBEDDING_TIMEOUT_MS = 30_000;
export const DEFAULT_EMBEDDING_BATCH_SIZE = 16;
export const EMBEDDING_NOT_CONFIGURED = "Embedding-Dienst nicht konfiguriert";

export type EmbeddingErrorCode =
  | "timeout"
  | "unreachable"
  | "wrong_dimension"
  | "wrong_count"
  | "service_error"
  | "invalid_response"
  | "invalid_config"
  /** Not raised by the service: the worker refuses to embed for a workspace that reached `BLOOMMD_EMBEDDING_QUOTA_CHUNKS` (#800). */
  | "quota_reached";

export class EmbeddingError extends Error {
  readonly code: EmbeddingErrorCode;
  /** HTTP status of the answer of the service, when there was one (`embedding:report`, #800). */
  readonly httpStatus?: number;
  constructor(code: EmbeddingErrorCode, message: string, options?: { cause?: unknown; httpStatus?: number }) {
    super(message, options);
    this.name = "EmbeddingError";
    this.code = code;
    if (options?.httpStatus !== undefined) this.httpStatus = options.httpStatus;
  }
}

export interface EmbeddingProvider {
  /** Model id as stored in `model_id` of the index, e.g. `bge-m3-int8:1024` (docs 1.4: only vectors of one id are compared). */
  readonly modelId: string;
  /** Length of every returned vector. */
  readonly dimension: number;
  /** Most texts per request to the service. */
  readonly batchSize: number;
  /** Time limit of one request, in milliseconds. */
  readonly timeoutMs: number;
  /** Vectors in the order of `texts`. An empty list yields an empty list without a call. Throws `EmbeddingError`. */
  embed(texts: readonly string[]): Promise<number[][]>;
}

export interface HttpEmbeddingConfig {
  /** Base URL of the service, e.g. `http://embedding:8080`; the adapter appends `/v1/embeddings`. */
  baseUrl: string;
  modelId: string;
  dimension: number;
  timeoutMs: number;
  batchSize: number;
  /** Value of `model` in the request body (TEI ignores it, Infinity needs the served name). */
  requestModel: string;
}

export type EmbeddingFetch = (url: string, init: { method: string; headers: Record<string, string>; body: string; signal: AbortSignal }) => Promise<{
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}>;

export type EmbeddingFromEnv = { ok: true; provider: EmbeddingProvider; config: HttpEmbeddingConfig } | { ok: false; reason: string };

function positiveInt(name: string, raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw.trim() === "") return fallback;
  const value = Number(raw.trim());
  if (!Number.isInteger(value) || value <= 0) {
    throw new EmbeddingError("invalid_config", `${name} muss eine positive ganze Zahl sein`);
  }
  return value;
}

function normalizeBaseUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new EmbeddingError("invalid_config", "BLOOMMD_EMBEDDING_URL ist keine gültige URL");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new EmbeddingError("invalid_config", "BLOOMMD_EMBEDDING_URL muss mit http:// oder https:// beginnen");
  }
  url.hash = "";
  url.search = "";
  return url.toString().replace(/\/+$/, "").replace(/\/v1$/, "");
}

/**
 * Reads the configuration from environment variables: `BLOOMMD_EMBEDDING_URL` (required, otherwise off),
 * `BLOOMMD_EMBEDDING_MODEL_ID` (default `bge-m3-int8:1024`), `BLOOMMD_EMBEDDING_DIMENSION` (default 1024, must equal
 * the index column), `BLOOMMD_EMBEDDING_TIMEOUT_MS` (30000), `BLOOMMD_EMBEDDING_BATCH_SIZE` (16),
 * `BLOOMMD_EMBEDDING_REQUEST_MODEL` (`BAAI/bge-m3`). Returns `null` without a URL. Throws `invalid_config` on bad values.
 */
export function embeddingConfigFromEnv(env: Readonly<Record<string, string | undefined>>): HttpEmbeddingConfig | null {
  const rawUrl = env.BLOOMMD_EMBEDDING_URL;
  if (rawUrl === undefined || rawUrl.trim() === "") return null;
  const dimension = positiveInt("BLOOMMD_EMBEDDING_DIMENSION", env.BLOOMMD_EMBEDDING_DIMENSION, EMBEDDING_COLUMN_DIMENSION);
  if (dimension !== EMBEDDING_COLUMN_DIMENSION) {
    throw new EmbeddingError(
      "wrong_dimension",
      `Dimension ${dimension} passt nicht zu vector(${EMBEDDING_COLUMN_DIMENSION}) in bloom_embedding_chunks; es wird nicht gekürzt`,
    );
  }
  const modelId = (env.BLOOMMD_EMBEDDING_MODEL_ID ?? "").trim() || DEFAULT_EMBEDDING_MODEL_ID;
  const requestModel = (env.BLOOMMD_EMBEDDING_REQUEST_MODEL ?? "").trim() || DEFAULT_EMBEDDING_REQUEST_MODEL;
  return {
    baseUrl: normalizeBaseUrl(rawUrl),
    modelId,
    dimension,
    timeoutMs: positiveInt("BLOOMMD_EMBEDDING_TIMEOUT_MS", env.BLOOMMD_EMBEDDING_TIMEOUT_MS, DEFAULT_EMBEDDING_TIMEOUT_MS),
    batchSize: positiveInt("BLOOMMD_EMBEDDING_BATCH_SIZE", env.BLOOMMD_EMBEDDING_BATCH_SIZE, DEFAULT_EMBEDDING_BATCH_SIZE),
    requestModel,
  };
}

/** Host and port of the service for messages; never the path, user info or query of the URL. */
export function embeddingHostLabel(baseUrl: string): string {
  try {
    return new URL(baseUrl).host;
  } catch {
    return "?";
  }
}

function isFiniteVector(value: unknown): value is number[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === "number" && Number.isFinite(entry));
}

export function createHttpEmbeddingProvider(config: HttpEmbeddingConfig, fetchImpl: EmbeddingFetch = fetch as unknown as EmbeddingFetch): EmbeddingProvider {
  if (config.dimension !== EMBEDDING_COLUMN_DIMENSION) {
    throw new EmbeddingError(
      "wrong_dimension",
      `Dimension ${config.dimension} passt nicht zu vector(${EMBEDDING_COLUMN_DIMENSION}) in bloom_embedding_chunks; es wird nicht gekürzt`,
    );
  }
  const endpoint = `${config.baseUrl.replace(/\/+$/, "")}/v1/embeddings`;
  const host = embeddingHostLabel(config.baseUrl);

  async function request(batch: readonly string[]): Promise<number[][]> {
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, config.timeoutMs);
    try {
      let response: Awaited<ReturnType<EmbeddingFetch>>;
      let body: unknown;
      try {
        response = await fetchImpl(endpoint, {
          method: "POST",
          headers: { "content-type": "application/json", accept: "application/json" },
          body: JSON.stringify({ model: config.requestModel, input: batch, encoding_format: "float" }),
          signal: controller.signal,
        });
        if (!response.ok) {
          throw new EmbeddingError("service_error", `Embedding-Dienst ${host} antwortet mit HTTP ${response.status}`, { httpStatus: response.status });
        }
        body = await response.json();
      } catch (error) {
        if (error instanceof EmbeddingError) throw error;
        if (timedOut) {
          throw new EmbeddingError("timeout", `Embedding-Dienst ${host} antwortet nicht innerhalb von ${config.timeoutMs} ms`, { cause: error });
        }
        if (error instanceof SyntaxError) {
          throw new EmbeddingError("invalid_response", `Embedding-Dienst ${host} liefert kein gültiges JSON`, { cause: error });
        }
        throw new EmbeddingError("unreachable", `Embedding-Dienst nicht erreichbar (${host})`, { cause: error });
      }
      return parseResponse(body, batch.length);
    } finally {
      clearTimeout(timer);
    }
  }

  function parseResponse(body: unknown, expected: number): number[][] {
    const data = (body as { data?: unknown } | null)?.data;
    if (!Array.isArray(data)) throw new EmbeddingError("invalid_response", "Antwort des Embedding-Dienstes hat kein Feld data");
    if (data.length !== expected) {
      throw new EmbeddingError("wrong_count", `Embedding-Dienst lieferte ${data.length} Vektoren für ${expected} Texte`);
    }
    const slots: (number[] | undefined)[] = new Array(expected).fill(undefined);
    data.forEach((item, position) => {
      const entry = item as { index?: unknown; embedding?: unknown } | null;
      const index = typeof entry?.index === "number" ? entry.index : position;
      if (!Number.isInteger(index) || index < 0 || index >= expected || slots[index] !== undefined) {
        throw new EmbeddingError("invalid_response", "Antwort des Embedding-Dienstes hat einen ungültigen oder doppelten index");
      }
      if (!isFiniteVector(entry?.embedding)) {
        throw new EmbeddingError("invalid_response", "Antwort des Embedding-Dienstes enthält einen Vektor ohne Zahlenliste");
      }
      if (entry.embedding.length !== config.dimension) {
        throw new EmbeddingError(
          "wrong_dimension",
          `Embedding-Dienst lieferte Dimension ${entry.embedding.length}, erwartet ${config.dimension}; es wird nicht gekürzt`,
        );
      }
      slots[index] = entry.embedding;
    });
    return slots as number[][];
  }

  return {
    modelId: config.modelId,
    dimension: config.dimension,
    batchSize: config.batchSize,
    timeoutMs: config.timeoutMs,
    async embed(texts) {
      const vectors: number[][] = [];
      for (let start = 0; start < texts.length; start += config.batchSize) {
        vectors.push(...(await request(texts.slice(start, start + config.batchSize))));
      }
      return vectors;
    },
  };
}

/** Builds the provider from the environment, or reports why the function is off. Throws `invalid_config` on bad values. */
export function embeddingProviderFromEnv(env: Readonly<Record<string, string | undefined>>, fetchImpl?: EmbeddingFetch): EmbeddingFromEnv {
  const config = embeddingConfigFromEnv(env);
  if (!config) return { ok: false, reason: EMBEDDING_NOT_CONFIGURED };
  return { ok: true, provider: createHttpEmbeddingProvider(config, fetchImpl), config };
}
