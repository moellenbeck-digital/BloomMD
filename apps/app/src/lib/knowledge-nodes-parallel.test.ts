import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// The real file storage and the real node operations; only the sign-in is replaced.
mock.module("./auth", () => ({ getApiRequestIdentity: async () => ({ authKind: "anonymous" }) }));

const { applyNodeOperations } = await import("./knowledge-nodes-api");

let root: string;
const previous = { dir: process.env.BLOOMMD_DIR, mode: process.env.BLOOMMD_STORAGE_MODE, lock: process.env.BLOOMMD_LOCK_DIR };

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "bloommd-nodes-"));
  process.env.BLOOMMD_DIR = root;
  process.env.BLOOMMD_STORAGE_MODE = "filesystem";
  process.env.BLOOMMD_LOCK_DIR = join(root, "locks");
});

afterAll(async () => {
  for (const [name, value] of [["BLOOMMD_DIR", previous.dir], ["BLOOMMD_STORAGE_MODE", previous.mode], ["BLOOMMD_LOCK_DIR", previous.lock]] as const) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  await rm(root, { recursive: true, force: true });
});

describe("parallel node operations in file mode (#1288)", () => {
  test("every confirmed node is in the map, and the existing content stays", async () => {
    const stored = Array.from({ length: 150 }, (_, index) => `## Bestand ${index}\n`).join("\n");
    await writeFile(join(root, "plan.md"), `---\narea: Arbeit\ntags:\n  - probe\n---\n\n# Plan\n\n${stored}`);
    const add = async (title: string) => {
      const request = new Request("http://localhost/api/mindmaps/plan.md/nodes", { method: "POST", headers: { "Content-Type": "application/json", Origin: "http://localhost" }, body: JSON.stringify({ nodes: [{ title }] }) });
      const response = await applyNodeOperations(request, "plan.md", (body) => body.nodes as Array<{ title: string }>, { tool: "test", unknownNode: "invalid" });
      return response.status === 200 ? title : null;
    };
    const confirmed: string[] = [];
    await Promise.all(Array.from({ length: 3 }, async (_, writer) => {
      for (let index = 0; index < 15; index += 1) {
        const title = await add(`Eintrag ${writer}-${index}`);
        if (title) confirmed.push(title);
      }
    }));

    const markdown = await readFile(join(root, "plan.md"), "utf8");
    // Every title ends in its number, so "…-1" is not found inside "…-10".
    const missing = (title: string) => !new RegExp(`${title}(?!\\d)`).test(markdown);
    expect(confirmed).toHaveLength(45);
    expect(confirmed.filter(missing)).toEqual([]);
    expect(Array.from({ length: 150 }, (_, index) => `Bestand ${index}`).filter(missing)).toEqual([]);
    expect(markdown).toContain("area: Arbeit");
    expect(markdown).toContain("probe");
  }, 60_000);
});
