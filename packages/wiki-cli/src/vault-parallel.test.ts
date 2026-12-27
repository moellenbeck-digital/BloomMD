import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { KnowledgeConflictError, VaultKnowledgeStore } from "./knowledge-store";
import { KnowledgeService } from "./knowledge-service";

let root: string;
const previousLockDir = process.env.BLOOMMD_LOCK_DIR;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "bloommd-parallel-"));
  process.env.BLOOMMD_LOCK_DIR = join(root, "locks");
});

afterAll(async () => {
  if (previousLockDir === undefined) delete process.env.BLOOMMD_LOCK_DIR;
  else process.env.BLOOMMD_LOCK_DIR = previousLockDir;
  await rm(root, { recursive: true, force: true });
});

describe("several processes writing one vault map (#1260)", () => {
  test.each([2, 5])("%i writer processes: every confirmed change is in the map", async (writers) => {
    const each = 40;
    const vault = join(root, `vault-${writers}`);
    await mkdir(join(vault, ".bloommd"), { recursive: true });
    await writeFile(join(vault, ".bloommd", "agent.json"), JSON.stringify({ access: "write" }));
    const service = new KnowledgeService(new VaultKnowledgeStore(vault), "Test");
    const nodes = Array.from({ length: 150 }, (_, index) => ({ title: `Bestand ${index}` }));
    const created = await service.createMap({ area: "Arbeit", title: "Parallel", nodes });

    const runs = await Promise.all(Array.from({ length: writers }, async (_, writer) => {
      const child = Bun.spawn([process.execPath, join(import.meta.dir, "vault-parallel.worker.ts"), vault, created.path, `w${writer}`, String(each)], { stdout: "pipe", stderr: "inherit", env: { ...process.env } });
      const output = await new Response(child.stdout).text();
      expect(await child.exited).toBe(0);
      return JSON.parse(output) as { confirmed: string[]; conflicts: number };
    }));

    const markdown = await readFile(join(vault, created.path), "utf8");
    // Every title ends in its number, so "…-1" is not found inside "…-10".
    const missing = (title: string) => !new RegExp(`${title}(?!\\d)`).test(markdown);
    const confirmed = runs.flatMap((run) => run.confirmed);
    const lost = confirmed.filter(missing);
    console.log(`[#1260] ${writers} processes: ${confirmed.length} confirmed, ${lost.length} lost, ${runs.reduce((sum, run) => sum + run.conflicts, 0)} conflicts`);
    expect(confirmed.length).toBe(writers * each);
    expect(lost).toEqual([]);
  }, 120_000);

  test("two agents creating a map with the same title at once get two maps", async () => {
    const vault = join(root, "vault-create");
    await mkdir(join(vault, ".bloommd"), { recursive: true });
    await writeFile(join(vault, ".bloommd", "agent.json"), JSON.stringify({ access: "write" }));
    const create = (name: string) => new KnowledgeService(new VaultKnowledgeStore(vault), name).createMap({ area: "Arbeit", title: "Gleich", nodes: [{ title: `von ${name}` }] });
    const results = await Promise.all(["a", "b", "c"].map(create));
    expect(new Set(results.map((result) => result.path)).size).toBe(3);
    for (const [index, name] of ["a", "b", "c"].entries()) expect(await readFile(join(vault, results[index]!.path), "utf8")).toContain(`von ${name}`);
  });

  test("a map is only deleted (undo of a created map) while it still has the version that was read", async () => {
    const vault = join(root, "vault-remove");
    await mkdir(vault);
    const store = new VaultKnowledgeStore(vault);
    const first = await store.write("karte.md", "# Karte\n", null);
    await store.write("karte.md", "# Karte\n## Neu\n", first.version);
    await expect(store.remove("karte.md", first.version)).rejects.toBeInstanceOf(KnowledgeConflictError);
    expect(await readFile(join(vault, "karte.md"), "utf8")).toContain("Neu");
  });
});
