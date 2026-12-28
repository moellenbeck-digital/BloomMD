import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FileStore } from "./fileStore";
import { parseFile, serializeForTransport, serializeToMarkdown, transportNodeIds } from "./parser";

/** The node ids kept beside a note (#1286). */
const TRANSPORT = `---
title: Datei
id: datei-1
created: 2026-12-01
updated: 2026-12-01
---

# Wurzel <!-- bloommd:id=root -->

## Alpha <!-- bloommd:id=alpha -->

## Beta <!-- bloommd:id=beta --> <!-- bloommd:meta={"kind":"topic","relations":[{"target":"alpha","label":"braucht"}]} -->

## Ohne
`;

let dir: string;
let store: FileStore;
let file: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "bloommd-saved-ids-"));
  file = join(dir, "datei.md");
  store = new FileStore({ baseDir: dir, backupsEnabled: true });
});
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

const sideDir = () => join(dir, ".bloommd", "saved-node-ids");
const sidecars = () => readdir(sideDir()).catch(() => [] as string[]);
const save = (markdown = TRANSPORT, name = "datei.md") =>
  store.write(parseFile(join(dir, name), markdown), { nodeIds: transportNodeIds(markdown) });
/** A room built from the note: a store that has not seen it before. */
async function load(name = "datei.md") {
  const fresh = new FileStore({ baseDir: dir });
  return fresh.withSavedNodeIds(name, await fresh.read(name));
}
const ids = async (name?: string) => Object.fromEntries([...(await load(name)).nodes.values()].map((node) => [node.title, node.id]));
const isDerived = async (name?: string) => (await ids(name)).Alpha!.startsWith("text-");

describe("saved node ids (#1286)", () => {
  test("gives the nodes the saved ids, also where the document refers to them", async () => {
    await save();
    expect(await readFile(file, "utf-8")).not.toContain("bloommd:id");
    const document = await load();
    expect(await ids()).toMatchObject({ Wurzel: "root", Alpha: "alpha", Beta: "beta", Ohne: expect.stringMatching(/^text-/) });
    expect(document.rootId).toBe("root");
    expect(document.nodes.get("root")!.children).toHaveLength(3);
    expect(document.nodes.get("alpha")!.parentId).toBe("root");
    expect(document.nodes.get("beta")!.metadata!.relations![0]!.target).toBe("alpha");
    expect(serializeToMarkdown(document).split("---\n")[2]).toBe((await readFile(file, "utf-8")).split("---\n")[2]);
    expect(serializeForTransport(document)).toContain("bloommd:id=alpha");
  });

  test("an id named twice counts once", async () => {
    await save(TRANSPORT.replace("bloommd:id=beta", "bloommd:id=alpha"));
    const all = [...(await load()).nodes.keys()];
    expect(all).toHaveLength(4);
    expect(new Set(all).size).toBe(4);
  });

  test("keeps the derived ids without a side file", async () => {
    await writeFile(file, serializeToMarkdown(parseFile(file, TRANSPORT)));
    expect(await isDerived()).toBe(true);
  });

  for (const [label, content] of [
    ["no JSON", "{\"revision\":"],
    ["null", "null"],
    ["ids missing", "{\"revision\":\"x\"}"],
  ]) {
    test(`keeps the derived ids when the side file is damaged: ${label}`, async () => {
      await save();
      await writeFile(join(sideDir(), (await sidecars())[0]!), content!);
      expect(await isDerived()).toBe(true);
    });
  }

  for (const [label, change] of [
    ["too short", (saved: any) => { saved.ids.pop(); }],
    ["a duplicate", (saved: any) => { saved.ids[2] = saved.ids[1]; }],
    ["a bad id", (saved: any) => { saved.ids[1] = "a b"; }],
  ] as const) {
    test(`keeps the derived ids when the list is ${label}`, async () => {
      await save();
      const name = join(sideDir(), (await sidecars())[0]!);
      const saved = JSON.parse(await readFile(name, "utf-8"));
      change(saved);
      await writeFile(name, JSON.stringify(saved));
      expect(await isDerived()).toBe(true);
    });
  }

  test("keeps the derived ids when the note was changed by another program", async () => {
    await save();
    await writeFile(file, `${await readFile(file, "utf-8")}\n## Neu\n`);
    expect(await isDerived()).toBe(true);
  });

  test("a write without ids drops them: client without ids, store change, restore", async () => {
    await save();
    await save(TRANSPORT.replace(/ <!-- bloommd:id=\w+ -->/g, ""));
    expect(await sidecars()).toHaveLength(0);
    await save();
    await store.update("datei.md", (current) => current);
    expect(await sidecars()).toHaveLength(0);
    await save();
    await store.restoreBackup("datei.md", (await store.listBackups("datei.md"))[0]!.id);
    expect(await sidecars()).toHaveLength(0);
  });

  test("a refused write leaves them as they are", async () => {
    await save();
    await expect(store.write(parseFile(file, "# Anders\n"), { precondition: () => { throw new Error("VERSION_CONFLICT"); } })).rejects.toThrow("VERSION_CONFLICT");
    expect((await ids()).Alpha).toBe("alpha");
  });

  test("follows rename and delete", async () => {
    await save();
    await store.rename("datei.md", "neu.md");
    expect((await ids("neu.md")).Alpha).toBe("alpha");
    expect(await sidecars()).toHaveLength(1);
    await store.delete("neu.md");
    expect(await sidecars()).toHaveLength(0);
  });

  test("a renamed note without ids does not take over those left under its new name", async () => {
    await save();
    await rm(file);
    await writeFile(join(dir, "anders.md"), "# Wurzel\n");
    await store.rename("anders.md", "datei.md");
    expect(await sidecars()).toHaveLength(0);
  });
});
