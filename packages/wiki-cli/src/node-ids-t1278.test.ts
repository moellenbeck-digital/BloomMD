import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, mkdir, rm, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { KnowledgeService } from "./knowledge-service";
import { VaultKnowledgeStore } from "./knowledge-store";

let root = "";
afterEach(async () => { if (root) await rm(root, { recursive: true, force: true }); });

async function setup(markdown: string) {
  root = await mkdtemp(join(tmpdir(), "bloommd-t1278-"));
  await mkdir(join(root, "Arbeit"), { recursive: true });
  await mkdir(join(root, ".bloommd"), { recursive: true });
  await writeFile(join(root, ".bloommd", "agent.json"), JSON.stringify({ access: "write" }));
  await writeFile(join(root, "Arbeit", "Plan.md"), markdown);
  return new KnowledgeService(new VaultKnowledgeStore(root), "test");
}
const path = "Arbeit/Plan.md";
const idOf = async (service: KnowledgeService, title: string) => (await service.getMap(path)).nodes.find((node) => node.title === title)!.id;

describe("older node ids after a write (#1278)", () => {
  test("a second write with the old id hits the same node, also over two renames", async () => {
    const service = await setup("# Plan\n\n## Alpha\n\n### Kind\n");
    const alpha = await idOf(service, "Alpha");
    const child = await idOf(service, "Kind");
    await service.updateNode({ path, nodeId: alpha, patch: { title: "Beta" } });
    await service.updateNode({ path, nodeId: alpha, patch: { title: "Gamma" } });
    const result = await service.updateNode({ path, nodeId: child, patch: { content: "Text" } });
    expect(result.ids[child]).toBe(await idOf(service, "Kind"));
    expect((await service.getNode(path, alpha)).node.title).toBe("Gamma");
    expect(await service.getMap(path, alpha)).toMatchObject({ requestedId: alpha });
  });

  test("ids from old comments keep working and no comment comes back", async () => {
    const service = await setup("# Plan <!-- bloommd:id=r1 -->\n\n## Alpha <!-- bloommd:id=a1 -->\n");
    await service.updateNode({ path, nodeId: "a1", patch: { content: "eins" } });
    await service.updateNode({ path, nodeId: "a1", patch: { content: "zwei" } });
    const file = await readFile(join(root, path), "utf8");
    expect(file).toContain("zwei");
    expect(file).not.toContain("bloommd:id");
  });

  test("an id that a renamed node had and a new node has now changes nothing, whatever version is passed", async () => {
    const service = await setup("# Plan\n\n## Alpha\n");
    const alpha = await idOf(service, "Alpha");
    await service.updateNode({ path, nodeId: alpha, patch: { title: "Beta" } });
    const root = await idOf(service, "Plan");
    // The version of a write answer proves nothing about where an id was read.
    const { version } = await service.updateMap({ path, nodes: [{ parent: root, title: "Alpha" }] });
    for (const given of [undefined, version]) {
      await expect(service.updateNode({ path, nodeId: alpha, patch: { content: "x" }, version: given })).rejects.toThrow("is ambiguous");
      await expect(service.updateMap({ path, nodes: [{ id: alpha, content: "x" }], version: given })).rejects.toThrow("is ambiguous");
      await expect(service.updateMap({ path, nodes: [{ parent: alpha, title: "Kind" }], version: given })).rejects.toThrow("is ambiguous");
      await expect(service.updateMap({ path, nodes: [{ ref: alpha, parent: root, title: "Ref" }, { id: alpha, content: "x" }], version: given })).rejects.toThrow("is ambiguous");
    }
    expect((await service.getMap(path)).version).toBe(version!);
  });

  test("reading such an id says that it may mean another node", async () => {
    const service = await setup("# Plan\n\n## Alpha\n");
    const alpha = await idOf(service, "Alpha");
    await service.updateNode({ path, nodeId: alpha, patch: { title: "Beta" } });
    expect(await service.getNode(path, alpha)).not.toHaveProperty("ambiguousId");
    await service.updateMap({ path, nodes: [{ parent: await idOf(service, "Plan"), title: "Alpha" }] });
    const ambiguousId = { id: alpha, candidates: [alpha, await idOf(service, "Beta")], hint: expect.stringContaining("bloommd_get_map") };
    expect(await service.getNode(path, alpha)).toMatchObject({ ambiguousId });
    expect(await service.getMap(path, alpha)).toMatchObject({ ambiguousId });
  });

  test("renaming back to the old title is not ambiguous", async () => {
    const service = await setup("# Plan\n\n## Alpha\n");
    const alpha = await idOf(service, "Alpha");
    await service.updateNode({ path, nodeId: alpha, patch: { title: "Beta" } });
    await service.updateNode({ path, nodeId: alpha, patch: { title: "Alpha" } });
    await service.updateNode({ path, nodeId: alpha, patch: { content: "x" } });
    expect(await service.getNode(path, alpha)).not.toHaveProperty("ambiguousId");
  });

  test("after an edit outside the tools the old id is refused", async () => {
    const service = await setup("# Plan\n\n## Alpha\n");
    const alpha = await idOf(service, "Alpha");
    await service.updateNode({ path, nodeId: alpha, patch: { title: "Beta" } });
    await writeFile(join(root, path), `${await readFile(join(root, path), "utf8")}\n## Neu\n`);
    await expect(service.updateNode({ path, nodeId: alpha, patch: { content: "x" } })).rejects.toThrow("read it again");
  });
});
