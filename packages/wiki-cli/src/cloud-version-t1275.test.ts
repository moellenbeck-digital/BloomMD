/** #1275: the version returned after a cloud node write must be the one the next write can build on. */
import { expect, test } from "bun:test";
import { applyKnowledgeNodes, type KnowledgeNodeInput } from "@bloommd/core/knowledge";
import { stampKnowledgeWrite } from "@bloommd/core/knowledge-release";
import { KnowledgeService } from "./knowledge-service";
import { CloudKnowledgeStore, KnowledgeConflictError } from "./knowledge-store";

/** Stand-in for the server: node operations stamp the TOKEN's name, the client then saves again under its `--name`. */
class Cloud extends CloudKnowledgeStore {
  version = 8;
  /** Somebody else saves right after the node operation. */
  foreignChange = false;
  constructor(public markdown: string) {
    super({ url: "https://bloommd.invalid", token: "t", stateDir: "/nonexistent" });
  }
  override async read(path: string) {
    return { path, markdown: this.markdown, version: String(this.version) };
  }
  override async write(path: string, markdown: string, expectedVersion: string | null) {
    if (expectedVersion !== String(this.version)) throw new KnowledgeConflictError(path);
    this.markdown = markdown;
    this.version += 1;
    return this.read(path);
  }
  override async applyNodes(_path: string, nodes: KnowledgeNodeInput[]) {
    const change = applyKnowledgeNodes(this.markdown, nodes);
    this.markdown = stampKnowledgeWrite(this.markdown, change.markdown, "Token");
    this.version += 1;
    const applied = { ids: change.ids, created: change.created, updated: change.updated, version: String(this.version) };
    if (this.foreignChange) {
      this.markdown = `${this.markdown}\n## Fremd\n`;
      this.version += 1;
    }
    return applied;
  }
}

const KNOWLEDGE = "---\nstatus: neu\nowner: A\n---\n\n# Root\n";
const RELEASED = stampKnowledgeWrite(null, KNOWLEDGE, "Token").replace("status: neu", "status: neu\nfreigabe: freigegeben");

for (const [name, markdown] of [["knowledge map", KNOWLEDGE], ["released map", RELEASED], ["plain map", "# Root\n"]] as const) {
  test(`${name}: the returned version is accepted by the next write`, async () => {
    const store = new Cloud(markdown);
    const service = new KnowledgeService(store, "Name");
    const first = await service.updateMap({ path: "m.md", nodes: [{ ref: "a", title: "Eins" }] });
    expect(first.version).toBe(String(store.version));
    const second = await service.updateMap({ path: "m.md", version: first.version, nodes: [{ ref: "b", title: "Zwei" }] });
    expect(second.version).toBe(String(store.version));
  });
}

test("a foreign change in between stays a conflict", async () => {
  const store = new Cloud(KNOWLEDGE);
  store.foreignChange = true;
  const service = new KnowledgeService(store, "Name");
  const first = await service.updateMap({ path: "m.md", nodes: [{ ref: "a", title: "Eins" }] });
  expect(first.version).not.toBe(String(store.version));
  await expect(service.updateMap({ path: "m.md", version: first.version, nodes: [{ ref: "b", title: "Zwei" }] })).rejects.toThrow("changed since version");
});
