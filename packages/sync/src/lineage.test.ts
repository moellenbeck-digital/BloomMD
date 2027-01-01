import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, readdir, rm, stat, writeFile } from "node:fs/promises";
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

  test("directory and file are readable by the owner only (they hold the whole document)", async () => {
    const nested = join(directory, "nested");
    const store = createFileLineageStore(nested);
    await store.save("a.md", lineage);
    const file = (await readdir(nested))[0]!;
    expect((await stat(nested)).mode & 0o777).toBe(0o700);
    expect((await stat(join(nested, file))).mode & 0o777).toBe(0o600);
  });

  test("remove deletes the history of a room; a missing one is no error", async () => {
    const store = createFileLineageStore(directory);
    await store.save("a.md", lineage);
    await store.save("b.md", lineage);
    await store.remove("a.md");
    await store.remove("missing.md");
    expect(await store.load("a.md")).toBeNull();
    expect(await store.load("b.md")).toEqual(lineage);
    expect(await readdir(directory)).toHaveLength(1);
  });

  test("move takes the history to the new room key and leaves no file under the old one", async () => {
    const store = createFileLineageStore(directory);
    await store.save("old.md", lineage);
    await store.move("old.md", "new.md");
    await store.move("missing.md", "other.md");
    expect(await store.load("old.md")).toBeNull();
    expect(await store.load("other.md")).toBeNull();
    expect(await store.load("new.md")).toEqual(lineage);
    expect(await readdir(directory)).toHaveLength(1);
  });

  test("an unreadable file is an error, not a silent new history", async () => {
    const store = createFileLineageStore(directory);
    await store.save("a.md", lineage);
    const file = (await readdir(directory))[0]!;
    await writeFile(join(directory, file), "{not json");
    await expect(store.load("a.md")).rejects.toThrow();
  });
});
