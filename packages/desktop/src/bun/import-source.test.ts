import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readImportSource } from "./import-source";

let directory = "";
beforeAll(async () => { directory = await mkdtemp(join(tmpdir(), "bloommd-import-")); });
afterAll(async () => { await rm(directory, { recursive: true, force: true }); });

async function source(name: string, content: string) {
  const path = join(directory, name);
  await writeFile(path, content, "utf-8");
  return readImportSource(path);
}

test("a file with invalid YAML is refused with its name and the reason, without the source path (#1261)", async () => {
  expect(await source("broken.md", "---\ntitle: Synthetic: broken\n---\n# Broken\n")).toEqual({
    filePath: null,
    loadIssue: { path: "broken.md", kind: "yaml", line: 1, column: expect.any(Number) },
  });
});

test("readable Markdown and OPML pass, a broken OPML file keeps its own message", async () => {
  expect(await source("fine.md", "# Fine\n")).toEqual({ sourceName: "fine.md", content: "# Fine\n" });
  expect(await source("map.opml", '<opml version="2.0"><body><outline text="One"/></body></opml>')).toMatchObject({ sourceName: "map.md" });
  expect(await source("bad.opml", "no outline")).toEqual({ filePath: null, error: expect.any(String) });
});
