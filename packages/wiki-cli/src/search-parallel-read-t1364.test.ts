/**
 * Ticket #1364 (@t1364) — the keyword search reads the readable maps a bounded number at a time, and evaluates them in the
 * order of the list. What comes out is what reading one by one produced.
 *
 * The reference is the same service over a store that serializes every read (so one read at a time, as before). The
 * store of the parallel run answers each read after a delay that differs per map, so reads finish in another order than they
 * started: if the evaluation followed the finishing order, hits and `similar` would come back in a different order.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { KnowledgeService } from "./knowledge-service";
import { VaultKnowledgeStore, type KnowledgeStore } from "./knowledge-store";
import { limiter, readAhead, readInBatches, SEARCH_READ_CONCURRENCY } from "./read-ahead";
import { AGENT_KEY_ENV, resolveVaultIdentity, setAgentRights } from "./vault-agents";

const SECRET = "Quarkstrudel";
const COUNT = 60;
const map = (title: string, body: string, front = "") => `${front}# ${title} <!-- bloommd:id=root -->\n\n## ${body} <!-- bloommd:id=n1 -->\n\nText ${body}\n`;
const pad = (index: number) => String(index).padStart(3, "0");

async function vault() {
  const root = await mkdtemp(join(tmpdir(), "bloommd-t1364-"));
  await mkdir(join(root, "Offen"), { recursive: true });
  await mkdir(join(root, "Aaa-Privat"), { recursive: true });
  for (let index = 0; index < COUNT; index++) {
    const front = index % 3 === 0 ? "---\ntags: [rot]\nstatus: gueltig\n---\n" : index % 3 === 1 ? "---\ntags: [blau]\nstatus: gueltig\n---\n" : "";
    await writeFile(join(root, `Offen/Karte-${pad(index)}.md`), map(`Karte ${pad(index)}`, index % 2 === 0 ? `Gemeinwort gerade ${index}` : `Anderes ungerade ${index}`, front), "utf8");
  }
  await writeFile(join(root, "Offen/Einladung.md"), map("Anmeldung", "Eine Einladung gilt sieben Tage"), "utf8");
  // Hidden area: matches the common word and holds the secret; the token has no right to it.
  for (let index = 0; index < 8; index++) await writeFile(join(root, `Aaa-Privat/Geheim-${index}.md`), map(`Geheim ${index}`, `Gemeinwort ${SECRET} ${index}`, "---\ntags: [rot]\nstatus: gueltig\n---\n"), "utf8");
  return root;
}

async function agentKey(root: string) {
  return (await setAgentRights(join(root, ".bloommd"), "B", { access: "read", areas: { "Aaa-Privat": "kein" } })).key!;
}

interface Probe {
  store: KnowledgeStore;
  reads: string[];
  maxInFlight: () => number;
}

/** `delay`: per-path wait before the answer. `serial`: one read at a time. `broken`: paths whose read fails. */
function probe(inner: VaultKnowledgeStore, options: { serial?: boolean; broken?: string[]; delay?: (path: string) => number } = {}): Probe {
  const reads: string[] = [];
  let inFlight = 0;
  let max = 0;
  let queue: Promise<unknown> = Promise.resolve();
  const run = async (path: string) => {
    inFlight++;
    max = Math.max(max, inFlight);
    try {
      await new Promise((resolve) => setTimeout(resolve, options.delay?.(path) ?? 0));
      if (options.broken?.includes(path)) throw new Error(`read failed: ${path}`);
      return await inner.read(path);
    } finally {
      inFlight--;
    }
  };
  const store: KnowledgeStore = {
    kind: "vault",
    stateDir: inner.stateDir,
    list: () => inner.list(),
    read: (path) => {
      reads.push(path);
      if (!options.serial) return run(path);
      const result = queue.then(() => run(path));
      queue = result.catch(() => undefined);
      return result;
    },
    write: (path, markdown, version) => inner.write(path, markdown, version),
    freePath: (area, title) => inner.freePath(area, title),
  };
  return { store, reads, maxInFlight: () => max };
}

/** Finishes in another order than it started: later maps are faster. */
const staggered = (path: string) => 1 + ((path.length * 7 + (Number(path.match(/(\d+)\.md$/)?.[1] ?? 0) * 13)) % 9);

function serviceOf(root: string, key: string, store: KnowledgeStore) {
  const inner = new VaultKnowledgeStore(root);
  return new KnowledgeService(store, "B", { identity: () => resolveVaultIdentity(inner.stateDir, key, "B") });
}

const savedKey = process.env[AGENT_KEY_ENV];
afterEach(() => {
  if (savedKey === undefined) delete process.env[AGENT_KEY_ENV];
  else process.env[AGENT_KEY_ENV] = savedKey;
});

describe("readAhead (#1364)", () => {
  const items = Array.from({ length: 50 }, (_, index) => index);

  test("never more reads in flight than the concurrency; the results come back in the order asked", async () => {
    let inFlight = 0;
    let max = 0;
    const reads = readAhead(items, async (item) => {
      inFlight++;
      max = Math.max(max, inFlight);
      await new Promise((resolve) => setTimeout(resolve, item % 2 === 0 ? 8 : 1));
      inFlight--;
      return item * 2;
    }, { concurrency: 5 });
    const out: Array<number | null> = [];
    for (let index = 0; index < items.length; index++) out.push(await reads.get(index));
    expect(out).toEqual(items.map((item) => item * 2));
    expect(max).toBe(5);
  });

  test("a read that fails is null and does not stop the others", async () => {
    const reads = readAhead(items.slice(0, 6), async (item) => {
      if (item === 2 || item === 3) throw new Error("boom");
      return item;
    }, { concurrency: 3 });
    const out: Array<number | null> = [];
    for (let index = 0; index < 6; index++) out.push(await reads.get(index));
    expect(out).toEqual([0, 1, null, null, 4, 5]);
  });

  test("a store that throws before it returns a promise is a failed read as well", async () => {
    const reads = readAhead([1, 2], (item): Promise<number> => {
      if (item === 1) throw new Error("sync");
      return Promise.resolve(item);
    });
    expect([await reads.get(0), await reads.get(1)]).toEqual([null, 2]);
  });

  test("`ahead` bounds how far past the consumer it reads; stop() starts nothing more", async () => {
    const started: number[] = [];
    const reads = readAhead(items, async (item) => {
      started.push(item);
      await new Promise((resolve) => setTimeout(resolve, 2));
      return item;
    }, { concurrency: 4, ahead: 4 });
    await reads.get(0);
    await reads.get(1);
    reads.stop();
    await new Promise((resolve) => setTimeout(resolve, 30));
    // Asked for 0 and 1 → at most items 0..(1 + 4) were started, nothing after stop().
    expect(Math.max(...started)).toBeLessThanOrEqual(5);
    expect(started.length).toBeLessThanOrEqual(6);
  });

  test("the default concurrency is 16", () => {
    expect(SEARCH_READ_CONCURRENCY).toBe(16);
  });
});

describe("readInBatches and limiter (#1364)", () => {
  test("loads the package of the index on first use and nothing beyond what is asked", async () => {
    const calls: number[][] = [];
    const reads = readInBatches([0, 1, 2, 3, 4, 5, 6], async (items) => (calls.push(items), items.map((item) => (item === 4 ? null : item * 10))), { batch: 3 });
    expect([await reads.get(0), await reads.get(2)]).toEqual([0, 20]);
    expect(calls).toEqual([[0, 1, 2]]);
    expect([await reads.get(3), await reads.get(4), await reads.get(5)]).toEqual([30, null, 50]);
    reads.stop();
    expect(calls).toEqual([[0, 1, 2], [3, 4, 5]]);
  });

  test("without `batch` all items go in one call; a call that fails is null for its items, not a rejection", async () => {
    const calls: number[][] = [];
    const all = readInBatches([1, 2, 3], async (items) => (calls.push(items), items));
    expect([await all.get(0), await all.get(2)]).toEqual([1, 3]);
    expect(calls).toEqual([[1, 2, 3]]);
    const failing = readInBatches([1, 2, 3, 4], async (items): Promise<number[]> => { if (items[0] === 3) throw new Error("boom"); return items; }, { batch: 2 });
    expect([await failing.get(0), await failing.get(1), await failing.get(2), await failing.get(3)]).toEqual([1, 2, null, null]);
  });

  test("limiter: never more than `max` tasks at the same time, all of them run, errors pass through", async () => {
    const limit = limiter(3);
    let active = 0;
    let max = 0;
    const results = await Promise.all(Array.from({ length: 20 }, (_, index) => limit(async () => {
      active++;
      max = Math.max(max, active);
      await new Promise((resolve) => setTimeout(resolve, 2));
      active--;
      return index;
    })));
    expect(results).toEqual(Array.from({ length: 20 }, (_, index) => index));
    expect(max).toBe(3);
    await expect(limit(async () => { throw new Error("x"); })).rejects.toThrow("x");
    expect(await limit(async () => "danach")).toBe("danach");
  });
});

describe("KnowledgeService.search: bounded parallel reading gives the answer of reading one by one (#1364)", () => {
  const queries: Array<[string, Record<string, unknown>]> = [
    ["Gemeinwort", {}],
    ["Gemeinwort", { limit: 5 }],
    ["gerade", { limit: 1 }],
    ["Anderes", {}],
    ["Einladungslink", {}], // no hit → `similar`
    ["Gemeinwort", { area: "Offen" }],
    ["", { tag: "rot" }],
    ["", { tag: "blau", limit: 4 }],
    ["", { status: "gueltig", limit: 7 }],
    ["", { status: "gueltig" }],
    ["", { tag: "rot", scope: "x" }],
  ];

  test("hits, `similar` and order equal the serial run, with and without limit, with a filter and without a word", async () => {
    const root = await vault();
    const key = await agentKey(root);
    for (const [query, options] of queries) {
      const serial = await serviceOf(root, key, probe(new VaultKnowledgeStore(root), { serial: true }).store).search(query, options);
      const parallel = probe(new VaultKnowledgeStore(root), { delay: staggered });
      const answer = await serviceOf(root, key, parallel.store).search(query, options);
      expect(answer).toEqual(serial);
      expect(JSON.stringify(answer)).toBe(JSON.stringify(serial));
    }
    const sample = await serviceOf(root, key, new VaultKnowledgeStore(root)).search("Einladungslink");
    expect(sample.hits).toEqual([]);
    expect(sample.similar?.map((entry) => entry.path)).toEqual(["Offen/Einladung.md"]);
    const many = await serviceOf(root, key, new VaultKnowledgeStore(root)).search("Gemeinwort");
    expect(many.hits.length).toBeGreaterThan(5);
  });

  test("the hits keep the order of the list although the reads finish in another one", async () => {
    const root = await vault();
    const key = await agentKey(root);
    const { store } = probe(new VaultKnowledgeStore(root), { delay: (path) => (Number(path.match(/(\d+)\.md$/)?.[1] ?? 0) % 2 === 0 ? 12 : 1) });
    const answer = await serviceOf(root, key, store).search("", { tag: "rot", limit: 100 });
    const paths = answer.hits.map((hit) => hit.path);
    expect(paths).toEqual([...paths].sort());
    expect(paths.length).toBe(COUNT / 3);
  });

  test("a map the token may not read is never read and never appears — with a word they all share and with its secret", async () => {
    const root = await vault();
    const key = await agentKey(root);
    for (const [query, options] of [["Gemeinwort", {}], [SECRET, {}], ["Gemeinwort", { includeStale: true }], ["", { tag: "rot" }], ["Einladungslink", {}]] as Array<[string, Record<string, unknown>]>) {
      const run = probe(new VaultKnowledgeStore(root), { delay: staggered });
      const answer = await serviceOf(root, key, run.store).search(query, options);
      expect(run.reads.filter((path) => path.startsWith("Aaa-Privat"))).toEqual([]);
      // The answer repeats the query the caller typed; what must not leave is anything found.
      const text = JSON.stringify({ hits: answer.hits, similar: answer.similar });
      for (const hidden of ["Aaa-Privat", "Geheim", SECRET]) expect(text).not.toContain(hidden);
    }
  });

  test("a map that cannot be read does not stop the search; the others come back as without it", async () => {
    const root = await vault();
    const key = await agentKey(root);
    const broken = ["Offen/Karte-004.md", "Offen/Karte-010.md", "Offen/Einladung.md"];
    const serial = await serviceOf(root, key, probe(new VaultKnowledgeStore(root), { serial: true, broken }).store).search("Gemeinwort");
    const answer = await serviceOf(root, key, probe(new VaultKnowledgeStore(root), { delay: staggered, broken }).store).search("Gemeinwort");
    expect(answer).toEqual(serial);
    const paths = answer.hits.map((hit) => hit.path);
    expect(paths.length).toBeGreaterThan(5);
    for (const path of broken) expect(paths).not.toContain(path);
    const noWord = await serviceOf(root, key, probe(new VaultKnowledgeStore(root), { delay: staggered, broken }).store).search("", { tag: "rot", limit: 100 });
    const noWordPaths = noWord.hits.map((hit) => hit.path);
    expect(noWordPaths).not.toContain("Offen/Karte-000.md".replace("000", "010"));
    expect(noWordPaths).toContain("Offen/Karte-000.md");
  });

  test("at most SEARCH_READ_CONCURRENCY reads at the same time — and really in parallel", async () => {
    const root = await vault();
    const key = await agentKey(root);
    const run = probe(new VaultKnowledgeStore(root), { delay: () => 5 });
    await serviceOf(root, key, run.store).search("Gemeinwort");
    expect(run.reads.length).toBe(COUNT + 1);
    expect(run.maxInFlight()).toBeLessThanOrEqual(SEARCH_READ_CONCURRENCY);
    expect(run.maxInFlight()).toBeGreaterThan(1);
    const serial = probe(new VaultKnowledgeStore(root), { serial: true, delay: () => 5 });
    await serviceOf(root, key, serial.store).search("Gemeinwort");
    expect(serial.maxInFlight()).toBe(1);
  });

  test("filter only, `limit` reached: reads no more than limit + concurrency maps", async () => {
    const root = await vault();
    const key = await agentKey(root);
    const run = probe(new VaultKnowledgeStore(root), { delay: staggered });
    const answer = await serviceOf(root, key, run.store).search("", { status: "gueltig", limit: 3 });
    expect(answer.hits.length).toBe(3);
    // Of the 61 readable maps only those with status `gueltig` count (40); three matches are found among the first few.
    expect(run.reads.length).toBeLessThanOrEqual(3 + SEARCH_READ_CONCURRENCY + 3);
    expect(run.reads.length).toBeLessThan(COUNT);
  });
});
