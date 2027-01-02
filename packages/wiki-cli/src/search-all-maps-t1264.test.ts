/** #1264: `bloommd_search` must not silently lose maps once the vault has more files than one listing returns. */
import { afterAll, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { KnowledgeService } from "./knowledge-service";
import { VaultKnowledgeStore } from "./knowledge-store";

const roots: string[] = [];
afterAll(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

test("a map in a folder reached after 5000 files is still found", async () => {
  const root = await mkdtemp(join(tmpdir(), "bloommd-search-all-"));
  roots.push(root);
  // Two folders, so the limit is crossed whichever of them the walk enters first.
  for (const folder of ["Eins", "Zwei"]) {
    await mkdir(join(root, folder));
    const names = Array.from({ length: 5_001 }, (_, index) => `n${index}.md`);
    for (let start = 0; start < names.length; start += 500) {
      await Promise.all(names.slice(start, start + 500).map((name) => writeFile(join(root, folder, name), "# Notiz\n")));
    }
    await writeFile(join(root, folder, "Nadel.md"), `# Nadel <!-- bloommd:id=root -->\n\nZuluwort${folder}\n`);
  }
  const service = new KnowledgeService(new VaultKnowledgeStore(root), "Test");

  for (const folder of ["Eins", "Zwei"]) {
    const { hits } = await service.search(`Zuluwort${folder}`);
    expect(hits.map((hit) => hit.path)).toEqual([`${folder}/Nadel.md`]);
  }
}, 60_000);
