import { describe, expect, test } from "bun:test";
import type { EmbeddingFetch } from "@bloommd/core/embedding";
import {
  buildEmbeddingReport,
  DEFAULT_LAG_WARN_S,
  embeddingReportExitCode,
  probeEmbeddingService,
  runReportCommand,
  type ReportData,
} from "./embedding-report";
import { embeddingQuotaFromEnv } from "./embedding-indexer";

const WS_A = "11111111-1111-4111-8111-111111111111";
const WS_B = "22222222-2222-4222-8222-222222222222";

/** Healthy data: empty queue, two workspaces, nothing over any limit. */
function data(overrides: Partial<ReportData> = {}): ReportData {
  return {
    queue: { depth: 0, oldestAgeSeconds: null, failedRows: 0, blockedByQuota: 0, errorCodes: [] },
    index: { chunks: 12, tableBytes: 4096 },
    workspaces: [
      { workspaceId: WS_A, semanticSearchEnabled: true, chunks: 8, queueRows: 0 },
      { workspaceId: WS_B, semanticSearchEnabled: false, chunks: 4, queueRows: 0 },
    ],
    ...overrides,
  };
}

const SERVICE_OK = { configured: true, ok: true, latencyMs: 42, httpStatus: 200, errorCode: null } as const;

describe("embedding:report: report and warning rules (#800, @t800)", () => {
  test("a healthy system has all five fields and no warnings", () => {
    const report = buildEmbeddingReport({ data: data(), service: SERVICE_OK, quotaLimit: null, lagWarnSeconds: DEFAULT_LAG_WARN_S });
    expect(Object.keys(report).sort()).toEqual(["index", "perWorkspace", "queue", "service", "warnings"]);
    expect(report.warnings).toEqual([]);
    expect(report.queue).toMatchObject({ depth: 0, oldestAgeSeconds: null, failedRows: 0, errorCodes: [] });
    expect(report.service).toEqual(SERVICE_OK);
    expect(report.index).toEqual({ chunks: 12, tableBytes: 4096 });
    expect(report.perWorkspace).toEqual([
      { workspaceId: WS_A, semanticSearchEnabled: true, chunks: 8, queueRows: 0, quotaLimit: null, overQuota: false },
      { workspaceId: WS_B, semanticSearchEnabled: false, chunks: 4, queueRows: 0, quotaLimit: null, overQuota: false },
    ]);
    expect(embeddingReportExitCode(report)).toBe(0);
  });

  test("queue_lag only above the threshold (not at it)", () => {
    const at = buildEmbeddingReport({ data: data({ queue: { depth: 1, oldestAgeSeconds: 900, failedRows: 0, blockedByQuota: 0, errorCodes: [] } }), service: SERVICE_OK, quotaLimit: null, lagWarnSeconds: 900 });
    expect(at.warnings).toEqual([]);
    const above = buildEmbeddingReport({ data: data({ queue: { depth: 1, oldestAgeSeconds: 901, failedRows: 0, blockedByQuota: 0, errorCodes: [] } }), service: SERVICE_OK, quotaLimit: null, lagWarnSeconds: 900 });
    expect(above.warnings).toEqual(["queue_lag"]);
    expect(embeddingReportExitCode(above)).toBe(1);
  });

  test("queue_errors when rows have failed attempts; the report lists the codes", () => {
    const report = buildEmbeddingReport({
      data: data({ queue: { depth: 3, oldestAgeSeconds: 5, failedRows: 2, blockedByQuota: 0, errorCodes: [{ code: "timeout", count: 2 }] } }),
      service: SERVICE_OK,
      quotaLimit: null,
      lagWarnSeconds: 900,
    });
    expect(report.warnings).toEqual(["queue_errors"]);
    expect(report.queue.failedRows).toBe(2);
    expect(report.queue.errorCodes).toEqual([{ code: "timeout", count: 2 }]);
  });

  test("service_down when a configured service does not answer; not configured is no warning", () => {
    const down = buildEmbeddingReport({ data: data(), service: { configured: true, ok: false, latencyMs: 3, httpStatus: null, errorCode: "unreachable" }, quotaLimit: null, lagWarnSeconds: 900 });
    expect(down.warnings).toEqual(["service_down"]);
    expect(down.service).toMatchObject({ ok: false });
    const off = buildEmbeddingReport({ data: data(), service: { configured: false }, quotaLimit: null, lagWarnSeconds: 900 });
    expect(off.warnings).toEqual([]);
    expect(off.service).toEqual({ configured: false });
  });

  test("overQuota and quota_reached: limit 0 or unset means no limit; reached means at or above", () => {
    const none = buildEmbeddingReport({ data: data(), service: SERVICE_OK, quotaLimit: null, lagWarnSeconds: 900 });
    expect(none.perWorkspace.every((entry) => entry.quotaLimit === null && !entry.overQuota)).toBe(true);
    const limited = buildEmbeddingReport({ data: data(), service: SERVICE_OK, quotaLimit: 8, lagWarnSeconds: 900 });
    expect(limited.perWorkspace.map((entry) => [entry.quotaLimit, entry.overQuota])).toEqual([[8, true], [8, false]]);
    expect(limited.warnings).toEqual(["quota_reached"]);
    const below = buildEmbeddingReport({ data: data(), service: SERVICE_OK, quotaLimit: 9, lagWarnSeconds: 900 });
    expect(below.warnings).toEqual([]);
  });

  test("warnings come in a fixed order", () => {
    const report = buildEmbeddingReport({
      data: data({ queue: { depth: 1, oldestAgeSeconds: 5000, failedRows: 1, blockedByQuota: 0, errorCodes: [{ code: "timeout", count: 1 }] } }),
      service: { configured: true, ok: false, latencyMs: 1, httpStatus: 503, errorCode: "service_error" },
      quotaLimit: 1,
      lagWarnSeconds: 900,
    });
    expect(report.warnings).toEqual(["queue_lag", "queue_errors", "service_down", "quota_reached"]);
  });

  test("the report carries no text, title, path or address: only ids, counts and codes", () => {
    const text = JSON.stringify(buildEmbeddingReport({ data: data(), service: SERVICE_OK, quotaLimit: 8, lagWarnSeconds: 900 }));
    expect(text).not.toMatch(/https?:|\.md|filename|title|markdown/i);
  });
});

describe("embedding:report: service probe (#800, @t800)", () => {
  const env = { BLOOMMD_EMBEDDING_URL: "http://embedding.invalid:8080" };
  const vectors = (count: number) => ({ data: Array.from({ length: count }, (_, index) => ({ index, embedding: new Array<number>(1024).fill(0) })) });

  test("without BLOOMMD_EMBEDDING_URL: configured false and no call", async () => {
    let calls = 0;
    const fetchImpl: EmbeddingFetch = async () => {
      calls += 1;
      throw new Error("must not be called");
    };
    expect(await probeEmbeddingService({}, { fetch: fetchImpl })).toEqual({ configured: false });
    expect(calls).toBe(0);
  });

  test("a healthy service: ok, latency in ms and status, one call with a fixed short text", async () => {
    const bodies: string[] = [];
    const fetchImpl: EmbeddingFetch = async (_url, init) => {
      bodies.push(init.body);
      return { ok: true, status: 200, json: async () => vectors(1) };
    };
    let tick = 1000;
    const result = await probeEmbeddingService(env, { fetch: fetchImpl, now: () => (tick += 25) });
    expect(result).toEqual({ configured: true, ok: true, latencyMs: 25, httpStatus: 200, errorCode: null });
    expect(bodies).toHaveLength(1);
    expect(JSON.parse(bodies[0]!).input).toHaveLength(1);
  });

  test("an HTTP error gives the status and the code", async () => {
    const fetchImpl: EmbeddingFetch = async () => ({ ok: false, status: 503, json: async () => ({}) });
    const result = await probeEmbeddingService(env, { fetch: fetchImpl });
    expect(result).toMatchObject({ configured: true, ok: false, httpStatus: 503, errorCode: "service_error" });
  });

  test("an unreachable service gives the code and no status; the host is not in the result", async () => {
    const fetchImpl: EmbeddingFetch = async () => {
      throw new Error("connect ECONNREFUSED embedding.invalid");
    };
    const result = await probeEmbeddingService(env, { fetch: fetchImpl });
    expect(result).toMatchObject({ configured: true, ok: false, httpStatus: null, errorCode: "unreachable" });
    expect(JSON.stringify(result)).not.toContain("embedding.invalid");
  });

  test("a bad configuration is a down service with its code, not an exception", async () => {
    const result = await probeEmbeddingService({ ...env, BLOOMMD_EMBEDDING_DIMENSION: "768" }, {});
    expect(result).toMatchObject({ configured: true, ok: false, errorCode: "wrong_dimension" });
  });
});

describe("embedding:report: command and exit codes (#800, @t800)", () => {
  function io() {
    const out: string[] = [];
    const err: string[] = [];
    return { out, err, stdout: (line: string) => out.push(line), stderr: (line: string) => err.push(line) };
  }
  const healthy = async () => data();

  test("one JSON line on stdout and exit 0 without warnings", async () => {
    const capture = io();
    const exit = await runReportCommand([], { env: {}, collect: healthy, stdout: capture.stdout, stderr: capture.stderr });
    expect(exit).toBe(0);
    expect(capture.out).toHaveLength(1);
    const report = JSON.parse(capture.out[0]!);
    expect(report.warnings).toEqual([]);
    expect(report.service).toEqual({ configured: false });
  });

  test("exit 1 with warnings, the JSON line is still printed", async () => {
    const capture = io();
    const lagging = async () => data({ queue: { depth: 1, oldestAgeSeconds: 3600, failedRows: 0, blockedByQuota: 0, errorCodes: [] } });
    expect(await runReportCommand([], { env: {}, collect: lagging, stdout: capture.stdout, stderr: capture.stderr })).toBe(1);
    expect(JSON.parse(capture.out[0]!).warnings).toEqual(["queue_lag"]);
  });

  test("BLOOMMD_EMBEDDING_LAG_WARN_S moves the threshold; the default is 900", async () => {
    const lagging = async () => data({ queue: { depth: 1, oldestAgeSeconds: 100, failedRows: 0, blockedByQuota: 0, errorCodes: [] } });
    const quiet = io();
    expect(await runReportCommand([], { env: {}, collect: lagging, stdout: quiet.stdout, stderr: quiet.stderr })).toBe(0);
    const loud = io();
    expect(await runReportCommand([], { env: { BLOOMMD_EMBEDDING_LAG_WARN_S: "60" }, collect: lagging, stdout: loud.stdout, stderr: loud.stderr })).toBe(1);
    expect(JSON.parse(loud.out[0]!).queue.lagWarnSeconds).toBe(60);
  });

  test("the quota limit of the environment shows in perWorkspace", async () => {
    const capture = io();
    const exit = await runReportCommand([], { env: { BLOOMMD_EMBEDDING_QUOTA_CHUNKS: "8" }, collect: healthy, stdout: capture.stdout, stderr: capture.stderr });
    expect(exit).toBe(1);
    const report = JSON.parse(capture.out[0]!);
    expect(report.warnings).toEqual(["quota_reached"]);
    expect(report.perWorkspace[0]).toMatchObject({ quotaLimit: 8, overQuota: true });
  });

  test("exit 2 on a wrong call, a bad number in the environment and without a database; nothing on stdout", async () => {
    for (const [argv, env] of [
      [["--json"], {}],
      [["x"], {}],
      [[], { BLOOMMD_EMBEDDING_LAG_WARN_S: "soon" }],
      [[], { BLOOMMD_EMBEDDING_QUOTA_CHUNKS: "many" }],
    ] as const) {
      const capture = io();
      expect(await runReportCommand(argv, { env, collect: healthy, stdout: capture.stdout, stderr: capture.stderr })).toBe(2);
      expect(capture.out).toEqual([]);
      expect(capture.err.length).toBeGreaterThan(0);
    }
    const saved = process.env.DATABASE_URL;
    delete process.env.DATABASE_URL;
    try {
      const capture = io();
      expect(await runReportCommand([], { env: {}, stdout: capture.stdout, stderr: capture.stderr })).toBe(2);
      expect(capture.err.join("\n")).toContain("DATABASE_URL");
      expect(capture.out).toEqual([]);
    } finally {
      if (saved !== undefined) process.env.DATABASE_URL = saved;
    }
  });
});

describe("BLOOMMD_EMBEDDING_QUOTA_CHUNKS (#800, @t800)", () => {
  test("unset, empty and 0 mean no limit (E8 a)", () => {
    for (const value of [undefined, "", "  ", "0"]) expect(embeddingQuotaFromEnv({ BLOOMMD_EMBEDDING_QUOTA_CHUNKS: value })).toEqual({ ok: true, limit: null });
  });
  test("a positive integer is the limit", () => {
    expect(embeddingQuotaFromEnv({ BLOOMMD_EMBEDDING_QUOTA_CHUNKS: "5000" })).toEqual({ ok: true, limit: 5000 });
  });
  test("anything else is refused", () => {
    for (const value of ["abc", "-1", "1.5", "1e3", "10 000", "99999999999999999999"]) {
      expect(embeddingQuotaFromEnv({ BLOOMMD_EMBEDDING_QUOTA_CHUNKS: value })).toEqual({ ok: false });
    }
  });
});
