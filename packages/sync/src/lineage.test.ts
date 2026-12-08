import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { parseFile } from "@bloommd/core";
import { createFileLineageStore, lineageFingerprint, type RoomLineage } from "./lineage";

const MARKDOWN = "---\ntitle: Test\n---\n\n# Test\n\n## Alpha\n\nText\n\n## Beta\n";

describe("lineage fingerprint (#493)", () => {
  test("a file read again gets the same fingerprint although its node ids differ", () => {
    const first = parseFile("test.md", MARKDOWN);
    const second = parseFile("test.md", MARKDOWN);
    const renamed = { ...second, nodes: new Map([...second.nodes].map(([id, node]) => [`other-${id}`, { ...node, id: `other-${id}` }])) };
    for (const node of renamed.nodes.values()) {
      if (node.parentId) node.parentId = `other-${node.parentId}`;
      node.children = node.children.map((child) => `other-${child}`);
    }
    renamed.rootId = `other-${second.rootId}`;
    expect(lineageFingerprint(renamed)).toBe(lineageFingerprint(first));
  });

  test("a changed title changes the fingerprint", () => {
    expect(lineageFingerprint(parseFile("test.md", MARKDOWN.replace("## Beta", "## Gamma")))).not.toBe(lineageFingerprint(parseFile("test.md", MARKDOWN)));
  });
});

describe("file lineage store (#493)", () => {
  let directory: string;
  const lineage: RoomLineage = {
    state: new Uint8Array([1, 2, 3]),
    content: "fingerprint",
    version: 7,
    authors: [["node-1", { device: "Gerät A", at: 1_700_000_000_000 }]],
  };

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), "bloommd-lineage-"));
  });

  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  test("returns what was saved and leaves no temporary file", async () => {
    const store = createFileLineageStore(join(directory, "nested"));
    await store.save("workspace/notes/test.md", lineage);
    expect(await store.load("workspace/notes/test.md")).toEqual(lineage);
    expect((await readdir(join(directory, "nested"))).filter((name) => name.endsWith(".tmp"))).toEqual([]);
  });

  test("a room without a saved history has none", async () => {
    expect(await createFileLineageStore(directory).load("missing.md")).toBeNull();
  });

  test("a file of another room key is not used", async () => {
    const store = createFileLineageStore(directory);
    await store.save("a.md", lineage);
    const file = (await readdir(directory))[0]!;
    const other = createFileLineageStore(directory);
    await other.save("b.md", lineage);
    const files = await readdir(directory);
    const fileOfB = files.find((name) => name !== file)!;
    // Swap the contents: the key inside the file decides, not its name.
    await writeFile(join(directory, fileOfB), await Bun.file(join(directory, file)).text());
    expect(await store.load("b.md")).toBeNull();
  });

  test("an unreadable file is an error, not a silent new history", async () => {
    const store = createFileLineageStore(directory);
    await store.save("a.md", lineage);
    const file = (await readdir(directory))[0]!;
    await writeFile(join(directory, file), "{not json");
    await expect(store.load("a.md")).rejects.toThrow();
  });
});
