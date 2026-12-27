import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FileStore } from "@bloommd/core/file-store";
import { readLocalNote, saveLocalNote } from "./local-note";

// #1285: the desktop app must not overwrite a change made to the file since it was opened.
describe("local note save", () => {
  let dir = "";
  let store: FileStore;
  const read = "# Plan\n\nStand beim Laden\n";
  const mine = "# Plan\n\nMeine Fassung\n";
  const theirs = "# Plan\n\nFremde Fassung\n";
  const file = () => join(dir, "plan.md");

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "bloommd-local-note-"));
    store = new FileStore({ baseDir: dir });
    await writeFile(file(), read);
  });
  afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

  test("a file changed after opening is a conflict and stays as it is", async () => {
    const { fileRevision } = await readLocalNote(store, "plan.md");
    await writeFile(file(), theirs);
    const result = await saveLocalNote(store, file(), mine, [fileRevision]);
    expect(result).toEqual({ success: false, error: "VERSION_CONFLICT", conflict: { markdown: theirs } });
    expect(await readFile(file(), "utf-8")).toBe(theirs);
  });

  test("a node change under the store lock is not overwritten by a later whole save", async () => {
    const { fileRevision } = await readLocalNote(store, "plan.md");
    await store.update("plan.md", (latest) => {
      const root = latest.nodes.get(latest.rootId)!;
      return { ...latest, nodes: new Map(latest.nodes).set(root.id, { ...root, content: "Per Knoten-API geändert" }) };
    });
    const result = await saveLocalNote(store, file(), mine, [fileRevision]);
    expect(result.success).toBe(false);
    expect(await readFile(file(), "utf-8")).toContain("Per Knoten-API geändert");
  });

  test("a deleted file is not silently created again", async () => {
    const { fileRevision } = await readLocalNote(store, "plan.md");
    await rm(file());
    expect((await saveLocalNote(store, file(), mine, [fileRevision])).success).toBe(false);
  });

  test("consecutive saves pass with the returned revision; without one the user's choice is written", async () => {
    const first = await saveLocalNote(store, file(), mine, [(await readLocalNote(store, "plan.md")).fileRevision]);
    if (!first.success) throw new Error("first save refused");
    expect((await saveLocalNote(store, file(), "# Plan\n\nNoch eine Fassung\n", [first.fileRevision])).success).toBe(true);
    await writeFile(file(), theirs);
    expect((await saveLocalNote(store, file(), mine)).success).toBe(true);
    expect(await readFile(file(), "utf-8")).toContain("Meine Fassung");
  });
});
