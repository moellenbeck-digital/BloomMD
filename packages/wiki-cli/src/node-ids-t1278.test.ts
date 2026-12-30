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
const file = () => readFile(join(root, path), "utf8");
const idOf = async (service: KnowledgeService, title: string) => (await service.getMap(path)).nodes.find((node) => node.title === title)!.id;

/** A write with an id the map does not have: refused with the hint, and nothing is written. */
async function expectRefused(service: KnowledgeService, id: string) {
  const before = await file();
  await expect(service.updateNode({ path, nodeId: id, patch: { content: "x" } })).rejects.toThrow("read it again with bloommd_get_map");
  await expect(service.updateMap({ path, nodes: [{ id, content: "x" }] })).rejects.toThrow("read it again with bloommd_get_map");
  expect(await file()).toBe(before);
}

/** Alpha is renamed to Beta by a tool write; returns the id Alpha had. */
async function renamed(service: KnowledgeService) {
  const alpha = await idOf(service, "Alpha");
  await service.updateNode({ path, nodeId: alpha, patch: { title: "Beta" } });
  return alpha;
}

describe("older node ids after a write (#1278)", () => {
  test("an id from before a rename is refused and the message says to read again", async () => {
    const service = await setup("# Plan\n\n## Alpha\n");
    await expectRefused(service, await renamed(service));
  });

  test("after undo, the id of the removed node does not reach another node", async () => {
    const service = await setup("# Plan\n\n## Alpha\n");
    const alpha = await renamed(service);
    const added = await service.updateMap({ path, nodes: [{ parent: await idOf(service, "Plan"), title: "Alpha" }] });
    expect(added.created).toEqual([alpha]);
    await service.undo(added.changeId!);
    await expectRefused(service, alpha);
  });

  test("after the file is set back outside the tools, that id does not reach another node", async () => {
    const service = await setup("# Plan\n\n## Alpha\n");
    const alpha = await renamed(service);
    const afterRename = await file();
    await service.updateMap({ path, nodes: [{ parent: await idOf(service, "Plan"), title: "Alpha" }] });
    await writeFile(join(root, path), afterRename);
    await expectRefused(service, alpha);
  });

  test("the same for a node that was added and removed outside the tools", async () => {
    const service = await setup("# Plan\n\n## Alpha\n");
    const alpha = await renamed(service);
    const afterRename = await file();
    await writeFile(join(root, path), `${afterRename}\n## Alpha\n`);
    expect(await idOf(service, "Alpha")).toBe(alpha);
    await writeFile(join(root, path), afterRename);
    await expectRefused(service, alpha);
  });
});
