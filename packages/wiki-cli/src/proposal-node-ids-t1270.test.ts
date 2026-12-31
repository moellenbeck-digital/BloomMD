import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { KnowledgeService } from "./knowledge-service";
import { VaultKnowledgeStore, writeAccessConfig } from "./knowledge-store";

const MAP = "# Root <!-- bloommd:id=root01 -->\n\n## Kind <!-- bloommd:id=kind01 -->\n\nalt\n";

test("a proposal names existing nodes by the ids the map has now", async () => {
  const root = await mkdtemp(join(tmpdir(), "bloommd-t1270-"));
  try {
    await mkdir(join(root, "A"));
    await writeFile(join(root, "A/m.md"), MAP);
    await writeAccessConfig(join(root, ".bloommd"), { access: "propose" });
    const service = new KnowledgeService(new VaultKnowledgeStore(root), "B");

    const patched = await service.updateNode({ path: "A/m.md", nodeId: "kind01", patch: { title: "Neu benannt", content: "neu" } });
    expect(patched.status).toBe("proposed");
    expect(patched.updated).toEqual(["kind01"]);
    expect(patched.ids).toEqual({ kind01: "kind01" });
    expect(patched.nodes.map((node) => [node.id, node.parentId, node.title])).toEqual([["kind01", "root01", "Neu benannt"]]);

    // The follow-up call with the returned id finds the node; a new child hangs under its current id.
    const next = await service.updateMap({ path: "A/m.md", nodes: [{ id: patched.updated[0]!, content: "mehr" }, { ref: "c", parent: "kind01", title: "Unterpunkt" }] });
    expect(next.updated).toEqual(["kind01"]);
    expect(next.nodes.map((node) => node.parentId)).toEqual(["root01", "kind01"]);
    expect(next.created).toEqual([next.ids.c!]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a proposal names relation targets and blockedBy by the ids the map has now", async () => {
  const root = await mkdtemp(join(tmpdir(), "bloommd-t1270-"));
  try {
    await mkdir(join(root, "A"));
    await writeFile(join(root, "A/m.md"), MAP);
    await writeAccessConfig(join(root, ".bloommd"), { access: "propose" });
    const service = new KnowledgeService(new VaultKnowledgeStore(root), "B");

    const patched = await service.updateNode({ path: "A/m.md", nodeId: "kind01", patch: { status: "blocked", blockedBy: "root01", relations: [{ target: "root01", label: "nach" }] } });
    expect(patched.status).toBe("proposed");
    const metadata = patched.nodes[0]!.metadata!;
    expect(metadata.relations).toEqual([{ target: "root01", label: "nach" }]);
    expect(metadata.blockedBy).toBe("root01");

    // The follow-up call with these values finds the nodes.
    const next = await service.updateMap({ path: "A/m.md", nodes: [{ id: metadata.relations![0]!.target, content: "mehr" }, { id: metadata.blockedBy!, content: "noch" }] });
    expect(next.updated).toEqual(["root01", "root01"]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
