import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FileStore, serializeToMarkdown } from "@bloommd/core";
import { readLocalNote, saveLocalNote } from "./local-note";

let dir: string;
let store: FileStore;
let path: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "bloommd-local-note-"));
  path = join(dir, "note.md");
  await writeFile(path, "# Note\n\nold\n");
  store = new FileStore({ baseDir: dir });
});
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

const mine = "# Note\n\nmine\n";
const theirs = "# Note\n\ntheirs\n";

test("a file changed since it was read is a conflict and stays", async () => {
  const { fileRevision } = await readLocalNote(store, "note.md");
  await writeFile(path, theirs);
  expect(await saveLocalNote(store, path, mine, { baseRevisions: [fileRevision!] }))
    .toEqual({ success: false, error: "VERSION_CONFLICT", conflict: { markdown: theirs } });
  expect(await readFile(path, "utf-8")).toBe(theirs);
});

test("a change through the store (agent) is not overwritten", async () => {
  const { fileRevision } = await readLocalNote(store, "note.md");
  await store.update("note.md", (current) => ({ ...current, preamble: "agent" }));
  const stored = await readFile(path, "utf-8");
  expect((await saveLocalNote(store, path, mine, { baseRevisions: [fileRevision!] })).success).toBe(false);
  expect(await readFile(path, "utf-8")).toBe(stored);
});

test("a deleted file is not recreated", async () => {
  const { fileRevision } = await readLocalNote(store, "note.md");
  await rm(path);
  expect((await saveLocalNote(store, path, mine, { baseRevisions: [fileRevision!] })).success).toBe(false);
  await expect(readFile(path)).rejects.toThrow();
});

test("consecutive saves pass, and saving without a base overwrites", async () => {
  const first = await saveLocalNote(store, path, mine, { baseRevisions: [(await readLocalNote(store, "note.md")).fileRevision!] });
  if (!first.success) throw new Error("conflict");
  expect((await saveLocalNote(store, path, "# Note\n\nmore\n", { baseRevisions: [first.fileRevision!] })).success).toBe(true);
  await writeFile(path, theirs);
  expect((await saveLocalNote(store, path, mine)).success).toBe(true);
  expect(await readFile(path, "utf-8")).toContain("mine");
});

test("a shared note has no revision and is written as before, even with a stale base", async () => {
  expect((await readLocalNote(store, "note.md", true)).fileRevision).toBeUndefined();
  await writeFile(path, theirs);
  expect(await saveLocalNote(store, path, mine, { baseRevisions: ["stale"], shared: true })).toEqual({ success: true });
  expect(serializeToMarkdown(await store.read("note.md"))).toContain("mine");
});
