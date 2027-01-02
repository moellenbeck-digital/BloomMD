import { afterAll, beforeAll, describe, expect, mock, spyOn, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

mock.module("../../../lib/auth", () => ({
  getApiRequestIdentity: async () => ({ authKind: "session" }),
}));

const collection = await import("./route");
const single = await import("./[filename]/route");

const previous = { dir: process.env.BLOOMMD_DIR, mode: process.env.BLOOMMD_STORAGE_MODE };
const logs = [spyOn(console, "error").mockImplementation(() => {}), spyOn(console, "warn").mockImplementation(() => {})];
let directory = "";

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), "bloommd-list-read-"));
  process.env.BLOOMMD_DIR = directory;
  process.env.BLOOMMD_STORAGE_MODE = "filesystem";
  // A folder with a wiki bundle: the reserved files `index.md` and `log.md` sit next to the pages, as in packages/core/src/wiki.ts.
  await mkdir(join(directory, "wiki", "pages"), { recursive: true });
  await writeFile(join(directory, "plan.md"), "# Plan\n", "utf-8");
  await writeFile(join(directory, "wiki", "index.md"), "---\ntitle: Wiki\n---\n# Wiki\n\n- [Seite](pages/seite.md)\n", "utf-8");
  await writeFile(join(directory, "wiki", "log.md"), "# Log\n\n## 2026-12-30\n\nAngelegt\n", "utf-8");
  await writeFile(join(directory, "wiki", "pages", "seite.md"), "# Seite\n", "utf-8");
});

afterAll(async () => {
  for (const log of logs) log.mockRestore();
  if (previous.dir === undefined) delete process.env.BLOOMMD_DIR; else process.env.BLOOMMD_DIR = previous.dir;
  if (previous.mode === undefined) delete process.env.BLOOMMD_STORAGE_MODE; else process.env.BLOOMMD_STORAGE_MODE = previous.mode;
  await rm(directory, { recursive: true, force: true });
});

describe("@t1492 every listed file can be read", () => {
  test("a folder with a wiki bundle lists the reserved files, and each listed file opens as Markdown and as JSON", async () => {
    const list = await collection.GET(new Request("http://localhost/api/mindmaps"));
    expect(list.status).toBe(200);
    const { files } = (await list.json()) as { files: Array<{ filename: string }> };
    const names = files.map((file) => file.filename).sort();
    expect(names).toEqual(["plan.md", "wiki/index.md", "wiki/log.md", "wiki/pages/seite.md"]);

    for (const name of names) {
      // The app sends the whole name as one encoded segment; Next hands the route the decoded name.
      const target = `http://localhost/api/mindmaps/${encodeURIComponent(name)}`;
      const markdown = await single.GET(new Request(`${target}?format=markdown`), { params: Promise.resolve({ filename: name }) });
      expect(markdown.status, `markdown ${name}`).toBe(200);
      expect(await markdown.text()).toContain("# ");
      const tree = await single.GET(new Request(target), { params: Promise.resolve({ filename: name }) });
      expect(tree.status, `json ${name}`).toBe(200);
    }
  });

  test("a name that is not listed is still a 404", async () => {
    const response = await single.GET(new Request("http://localhost/api/mindmaps/wiki%2Fnope.md"), { params: Promise.resolve({ filename: "wiki/nope.md" }) });
    expect(response.status).toBe(404);
  });
});
