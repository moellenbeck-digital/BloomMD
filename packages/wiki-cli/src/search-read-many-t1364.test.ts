/**
 * Ticket #1364 (@t1364) — the cloud store reads the candidates of a keyword search in bundled calls
 * (`POST /api/mindmaps/agent-access/read-many`, at most 100 paths, at most 4 calls at the same time) and falls back to
 * reading map by map when the server does not know the endpoint. Bundled or not, the answer is the same.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseFile } from "@bloommd/core/parser";
import { KnowledgeService } from "./knowledge-service";
import { CloudKnowledgeStore, READ_MANY_BATCH, READ_MANY_CONCURRENCY } from "./knowledge-store";
import { SEARCH_READ_CONCURRENCY } from "./read-ahead";

const pad = (index: number) => String(index).padStart(4, "0");
const nameOf = (index: number) => `Offen – Karte ${pad(index)}.md`;
const HIDDEN = (index: number) => `Privat – Geheim ${pad(index)}.md`;
const markdown = (index: number, word = index % 3 === 0 ? "Gemeinwort" : "Anderes") =>
  `${index % 4 === 0 ? "---\ntags: [rot]\n---\n" : ""}# Karte ${pad(index)} <!-- bloommd:id=root -->\n\n## ${word} Abschnitt ${index} <!-- bloommd:id=n1 -->\n\nText ${index} ${index === 7 ? "Eine Einladung gilt sieben Tage" : ""}\n`;

type Mode = "bulk" | "no-endpoint-404" | "no-endpoint-405" | "bulk-500" | "bulk-bad-length";

interface Fake {
  fetch: typeof fetch;
  singles: string[];
  bulks: string[][];
  maxBulkInFlight: () => number;
  maxSingleInFlight: () => number;
  mode: Mode;
}

/** A server with `count` readable maps (and, if asked, some the token has no right to). */
function server(count: number, options: { hidden?: number; mode?: Mode; delay?: number; broken?: (path: string) => boolean } = {}): Fake {
  const names = Array.from({ length: count }, (_, index) => nameOf(index));
  const hidden = Array.from({ length: options.hidden ?? 0 }, (_, index) => HIDDEN(index));
  const all = [...hidden, ...names].sort();
  const bodyOf = (name: string) => {
    const index = Number(name.match(/(\d{4})\.md$/)?.[1] ?? 0);
    const doc = parseFile(name, name.startsWith("Privat") ? `# Geheim <!-- bloommd:id=root -->\n\n## Gemeinwort Quarkstrudel <!-- bloommd:id=n1 -->\n` : markdown(index));
    return { filePath: doc.filePath, frontmatter: doc.frontmatter, nodes: Object.fromEntries(doc.nodes), rootId: doc.rootId, preamble: "", storage: { version: 3 } };
  };
  const readable = (name: string) => names.includes(name) && !options.broken?.(name);
  let bulkInFlight = 0;
  let singleInFlight = 0;
  let maxBulk = 0;
  let maxSingle = 0;
  const fake: Fake = {
    singles: [],
    bulks: [],
    maxBulkInFlight: () => maxBulk,
    maxSingleInFlight: () => maxSingle,
    mode: options.mode ?? "bulk",
    fetch: (async (input: URL | string, init?: RequestInit) => {
      const path = decodeURIComponent(new URL(String(input)).pathname);
      const wait = () => new Promise((resolve) => setTimeout(resolve, options.delay ?? 1));
      if (path === "/api/mindmaps/agent-access/rights") return Response.json({ agent: "Bot", unrestricted: false, rights: { access: "read", areas: { Privat: "kein" } } });
      if (path === "/api/mindmaps") return Response.json({ files: all.map((filename) => ({ filename })) });
      if (path === "/api/mindmaps/agent-access/read-many") {
        if (fake.mode === "no-endpoint-404") return new Response("not found", { status: 404 });
        if (fake.mode === "no-endpoint-405") return new Response("nope", { status: 405 });
        const { paths } = JSON.parse(String(init?.body)) as { paths: string[] };
        fake.bulks.push(paths);
        bulkInFlight++;
        maxBulk = Math.max(maxBulk, bulkInFlight);
        try {
          await wait();
          if (fake.mode === "bulk-500") return new Response("boom", { status: 500 });
          if (fake.mode === "bulk-bad-length") return Response.json({ documents: [] });
          // The server's rule: a map the token may not read and one that does not exist are the same `null`.
          return Response.json({ documents: paths.map((name) => (readable(name) ? bodyOf(name) : null)) });
        } finally {
          bulkInFlight--;
        }
      }
      const name = path.replace("/api/mindmaps/", "");
      fake.singles.push(name);
      singleInFlight++;
      maxSingle = Math.max(maxSingle, singleInFlight);
      try {
        await wait();
        return readable(name) ? Response.json(bodyOf(name)) : new Response("missing", { status: 404 });
      } finally {
        singleInFlight--;
      }
    }) as typeof fetch,
  };
  return fake;
}

const dirs: string[] = [];
async function service(fake: Fake) {
  const stateDir = await mkdtemp(join(tmpdir(), "bloommd-t1364-"));
  dirs.push(stateDir);
  const store = new CloudKnowledgeStore({ url: "https://app.example", token: "bloom_pat_x", workspaceId: "ws1", stateDir, fetch: fake.fetch });
  return { store, service: new KnowledgeService(store, "Bot") };
}
afterEach(() => {
  dirs.length = 0;
});

const QUERIES: Array<[string, Record<string, unknown>]> = [
  ["Gemeinwort", {}],
  ["Gemeinwort", { limit: 5 }],
  ["Einladungslink", {}], // no hit → `similar`
  ["", { tag: "rot", limit: 100 }],
  ["", { tag: "rot", limit: 3 }],
];

describe("CloudKnowledgeStore.readMany (#1364)", () => {
  test("constants: packages of at most 100, at most 4 at a time", () => {
    expect(READ_MANY_BATCH).toBe(100);
    expect(READ_MANY_CONCURRENCY).toBe(4);
  });

  test("bundled and fallback give the same answer as reading map by map — hits, `similar`, order", async () => {
    for (const [query, options] of QUERIES) {
      const reference = server(120, { hidden: 3, mode: "no-endpoint-404" });
      const expected = await (await service(reference)).service.search(query, options);
      for (const mode of ["bulk", "no-endpoint-404", "no-endpoint-405", "bulk-500", "bulk-bad-length"] as const) {
        const fake = server(120, { hidden: 3, mode });
        const answer = await (await service(fake)).service.search(query, options);
        expect(JSON.stringify(answer)).toBe(JSON.stringify(expected));
      }
    }
    const probe = await (await service(server(120, { hidden: 3 }))).service.search("Einladungslink");
    expect(probe.hits).toEqual([]);
    expect(probe.similar?.map((entry) => entry.path)).toEqual([nameOf(7)]);
    expect((await (await service(server(120, { hidden: 3 }))).service.search("Gemeinwort")).hits.length).toBeGreaterThan(5);
  });

  test("a word search with 250 maps: packages of ≤ 100 (100/100/50), not one map read alone", async () => {
    const fake = server(250);
    await (await service(fake)).service.search("Gemeinwort");
    expect(fake.bulks.map((paths) => paths.length).sort((a, b) => b - a)).toEqual([100, 100, 50]);
    expect(fake.singles).toEqual([]);
  });

  test("1.000 maps: ten calls, never more than 4 at the same time (and really in parallel)", async () => {
    const fake = server(1000, { delay: 5 });
    const answer = await (await service(fake)).service.search("Gemeinwort", { limit: 10 });
    expect(answer.hits.length).toBe(10);
    expect(fake.bulks.length).toBe(10);
    for (const paths of fake.bulks) expect(paths.length).toBeLessThanOrEqual(READ_MANY_BATCH);
    expect(fake.maxBulkInFlight()).toBeLessThanOrEqual(READ_MANY_CONCURRENCY);
    expect(fake.maxBulkInFlight()).toBeGreaterThan(1);
    expect(fake.singles).toEqual([]);
  });

  test("a locked map is never asked for: not in a package, not map by map", async () => {
    for (const mode of ["bulk", "no-endpoint-404", "bulk-500"] as const) {
      const fake = server(120, { hidden: 5, mode });
      const answer = await (await service(fake)).service.search("Gemeinwort");
      const asked = [...fake.bulks.flat(), ...fake.singles];
      expect(asked.length).toBeGreaterThan(0);
      expect(asked.filter((name) => name.startsWith("Privat"))).toEqual([]);
      const text = JSON.stringify({ hits: answer.hits, similar: answer.similar });
      for (const secret of ["Privat", "Geheim", "Quarkstrudel"]) expect(text).not.toContain(secret);
    }
  });

  test("a map the server answers with null is skipped and not asked for a second time", async () => {
    const fake = server(40, { broken: (name) => name === nameOf(3) || name === nameOf(9) });
    const answer = await (await service(fake)).service.search("Gemeinwort");
    const paths = answer.hits.map((hit) => hit.path);
    expect(paths).not.toContain(nameOf(3));
    expect(paths).not.toContain(nameOf(9));
    expect(paths).toContain(nameOf(0));
    expect(fake.singles).toEqual([]);
  });

  test("fallback: map by map at most SEARCH_READ_CONCURRENCY at a time; the missing endpoint is asked about once per store", async () => {
    const fake = server(120, { mode: "no-endpoint-404", delay: 4 });
    const { store, service: svc } = await service(fake);
    await svc.search("Gemeinwort");
    expect(fake.singles.length).toBe(120);
    expect(fake.maxSingleInFlight()).toBeLessThanOrEqual(SEARCH_READ_CONCURRENCY);
    expect(fake.maxSingleInFlight()).toBeGreaterThan(1);
    // The second search does not try the endpoint again.
    let probes = 0;
    const inner = fake.fetch;
    const counting = ((input: URL | string, init?: RequestInit) => {
      if (String(input).includes("read-many")) probes++;
      return inner(input, init);
    }) as typeof fetch;
    const again = new CloudKnowledgeStore({ url: "https://app.example", token: "bloom_pat_x", workspaceId: "ws1", stateDir: join(tmpdir(), "bloommd-t1364-x"), fetch: counting });
    await new KnowledgeService(again, "Bot").search("Gemeinwort");
    // First search: the packages that were in flight before the first 404 came back (≤ 4); every later one: none.
    const afterFirst = probes;
    expect(afterFirst).toBeGreaterThan(0);
    expect(afterFirst).toBeLessThanOrEqual(READ_MANY_CONCURRENCY);
    await new KnowledgeService(again, "Bot").search("Gemeinwort");
    expect(probes).toBe(afterFirst);
    expect(store.kind).toBe("cloud");
  });

  test("filter only, `limit` reached: asks for small packages (about `limit` maps each) one after the other, not for all maps", async () => {
    const fake = server(1000);
    const answer = await (await service(fake)).service.search("", { tag: "rot", limit: 5 });
    expect(answer.hits.length).toBe(5);
    // Every 4th map carries the tag: five hits are in the first 20 maps — two packages of 10, nothing like all 1.000.
    expect(fake.bulks.length).toBeLessThanOrEqual(3);
    expect(fake.bulks.flat().length).toBeLessThanOrEqual(30);
    for (const paths of fake.bulks) expect(paths.length).toBeLessThanOrEqual(10);
  });

  test("the versions of the maps read in bulk are kept for a later write, as with a single read", async () => {
    const fake = server(5);
    const { store } = await service(fake);
    const [document] = await store.readMany([nameOf(0)]);
    expect(document?.version).toBe("3");
    expect(document?.path).toBe(nameOf(0));
    expect(await store.readMany([])).toEqual([]);
  });
});
