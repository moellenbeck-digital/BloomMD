import { afterEach, expect, test } from "bun:test";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createLocalMindmap, importLocalMindmap } from "./create-local-mindmap";

const directories: string[] = [];
afterEach(async () => {
  for (const directory of directories.splice(0)) await rm(directory, { recursive: true, force: true });
});

test("creates a note in its selected folder, including new nested folders", async () => {
  const directory = await mkdtemp(join(tmpdir(), "bloommd-create-local-"));
  directories.push(directory);
  const doc = await createLocalMindmap(directory, "Team/Ideen/Neue Notiz.md", "# Neue Notiz\n\n## Idee\n");
  expect(doc.filePath).toBe(join(directory, "Team/Ideen/Neue Notiz.md"));
  expect(await readFile(doc.filePath, "utf8")).toContain("## Idee");
  expect(await readdir(directory)).toEqual(["Team"]);
  await expect(createLocalMindmap(directory, "Team/Ideen/Neue Notiz.md", "# Replacement\n")).rejects.toThrow();
  expect(await readFile(doc.filePath, "utf8")).not.toContain("Replacement");
});

test("rejects paths outside the workspace without creating files", async () => {
  const directory = await mkdtemp(join(tmpdir(), "bloommd-create-local-"));
  directories.push(directory);
  for (const filename of ["../escape.md", "/absolute.md", "Team/../../escape.md"]) {
    await expect(createLocalMindmap(directory, filename, "# Nope\n")).rejects.toThrow();
  }
  expect(await readdir(directory)).toEqual([]);
});

test("an import never replaces an existing note; it takes a free name (#1483)", async () => {
  const directory = await mkdtemp(join(tmpdir(), "bloommd-import-local-"));
  directories.push(directory);
  const existing = "# Plan\n\n## Keep me\n";
  await writeFile(join(directory, "Plan.md"), existing);

  const first = await importLocalMindmap(directory, "Plan.md", "# Plan\n\n## First import\n");
  const second = await importLocalMindmap(directory, "Plan.md", "# Plan\n\n## Second import\n");

  expect(await readFile(join(directory, "Plan.md"), "utf8")).toBe(existing);
  expect(first.filePath).toBe(join(directory, "Plan (1).md"));
  expect(second.filePath).toBe(join(directory, "Plan (2).md"));
  expect(await readFile(first.filePath, "utf8")).toContain("## First import");
  expect(await readFile(second.filePath, "utf8")).toContain("## Second import");
});

test("an import under a free name keeps that name (#1483)", async () => {
  const directory = await mkdtemp(join(tmpdir(), "bloommd-import-local-"));
  directories.push(directory);
  const doc = await importLocalMindmap(directory, "Neu.markdown", "# Neu\n");
  expect(doc.filePath).toBe(join(directory, "Neu.markdown"));
  expect(await readdir(directory)).toEqual(["Neu.markdown"]);
});
