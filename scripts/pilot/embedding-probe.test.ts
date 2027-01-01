/**
 * Tests des Prüfbefehls `pilot:embedding-probe` (#692): echter Prozess gegen einen lokalen HTTP-Stub (Bun.serve) auf
 * Loopback. Kein Modell, kein Cluster.
 */
import { afterAll, describe, expect, test } from "bun:test";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PROBE_SAETZE, probe } from "./embedding-probe";

const SKRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "embedding-probe.ts");

const antwort = (anzahl: number, dimension: number) => ({
  data: Array.from({ length: anzahl }, (_unused, index) => ({ index, embedding: new Array<number>(dimension).fill(0.5) })),
});

const server = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === "/v1/embeddings") {
      const body = (await request.json()) as { input: string[] };
      return Response.json(antwort(body.input.length, 1024));
    }
    if (url.pathname === "/hang/v1/embeddings") return new Promise<Response>(() => {});
    if (url.pathname === "/falsch/v1/embeddings") {
      const body = (await request.json()) as { input: string[] };
      return Response.json(antwort(body.input.length, 768));
    }
    return new Response("nicht gefunden", { status: 404 });
  },
});
afterAll(() => server.stop(true));

async function prozess(env: Record<string, string>): Promise<{ exit: number; out: string; err: string; ms: number }> {
  const start = performance.now();
  const kind = Bun.spawn(["bun", "run", SKRIPT], {
    env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", ...env },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, err, exit] = await Promise.all([new Response(kind.stdout).text(), new Response(kind.stderr).text(), kind.exited]);
  return { exit, out, err, ms: performance.now() - start };
}

describe("pilot:embedding-probe", () => {
  test("zwei feste Sätze, deutsch und englisch", () => {
    expect(PROBE_SAETZE).toHaveLength(2);
    expect(PROBE_SAETZE[0]).toContain("Katze");
    expect(PROBE_SAETZE[1]).toContain("cat");
  });

  test("Erfolg: Modell-ID, Dimension 1024, Anzahl 2, Dauer; Exit 0; keine Vektorwerte", async () => {
    const lauf = await prozess({ BLOOMMD_EMBEDDING_URL: `http://127.0.0.1:${server.port}` });
    expect(lauf.exit).toBe(0);
    expect(lauf.out).toMatch(/^Modell-ID: bge-m3-int8:1024\nDimension: 1024\nAnzahl: 2\nDauer: \d+ ms\n$/);
    expect(lauf.out).not.toContain("0.5");
    expect(lauf.err).toBe("");
  });

  test("Dienst gestoppt (Port geschlossen): Exit ≠ 0, „nicht erreichbar“, hängt nicht", async () => {
    const frei = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("") });
    const port = frei.port;
    frei.stop(true);
    const lauf = await prozess({ BLOOMMD_EMBEDDING_URL: `http://127.0.0.1:${port}`, BLOOMMD_EMBEDDING_TIMEOUT_MS: "3000" });
    expect(lauf.exit).toBe(1);
    expect(lauf.err).toContain("nicht erreichbar");
    expect(lauf.out).toBe("");
    expect(lauf.ms).toBeLessThan(10_000);
  });

  test("Dienst antwortet nicht: Zeitlimit statt Hängen", async () => {
    const lauf = await prozess({ BLOOMMD_EMBEDDING_URL: `http://127.0.0.1:${server.port}/hang`, BLOOMMD_EMBEDDING_TIMEOUT_MS: "300" });
    expect(lauf.exit).toBe(1);
    expect(lauf.err).toContain("antwortet nicht innerhalb von 300 ms");
    expect(lauf.ms).toBeLessThan(10_000);
  });

  test("falsche Dimension vom Dienst: Exit 1 mit Grund", async () => {
    const lauf = await prozess({ BLOOMMD_EMBEDDING_URL: `http://127.0.0.1:${server.port}/falsch` });
    expect(lauf.exit).toBe(1);
    expect(lauf.err).toContain("Dimension 768");
  });

  test("ohne Konfiguration: „Embedding-Dienst nicht konfiguriert“, Exit 2, kein Netzzugriff", async () => {
    const lauf = await prozess({});
    expect(lauf.exit).toBe(2);
    expect(lauf.err.trim()).toBe("Embedding-Dienst nicht konfiguriert");
    expect(lauf.out).toBe("");
  });

  test("falsch konfigurierte Dimension: Exit 2, keine Kürzung", async () => {
    const lauf = await prozess({ BLOOMMD_EMBEDDING_URL: `http://127.0.0.1:${server.port}`, BLOOMMD_EMBEDDING_DIMENSION: "512" });
    expect(lauf.exit).toBe(2);
    expect(lauf.err).toContain("vector(1024)");
  });

  test("probe() ohne Prozess: Dauer kommt aus der injizierten Uhr", async () => {
    let t = 1000;
    const ergebnis = await probe(
      { BLOOMMD_EMBEDDING_URL: "http://stub:1" },
      {
        jetzt: () => (t += 42),
        fetch: async (_url, init) => Response.json(antwort((JSON.parse(init.body) as { input: string[] }).input.length, 1024)),
      },
    );
    expect(ergebnis).toEqual({ exit: 0, ausgabe: ["Modell-ID: bge-m3-int8:1024", "Dimension: 1024", "Anzahl: 2", "Dauer: 42 ms"], fehler: null });
  });
});
