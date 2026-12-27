import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FileStore } from "@bloommd/core/file-store";

// The real file storage; only the sign-in is replaced.
mock.module("./auth", () => ({ getApiRequestIdentity: async () => ({ authKind: "anonymous" }) }));

const { GET, PUT } = await import("../app/api/mindmaps/[filename]/route");

let root: string;
const previous = { dir: process.env.BLOOMMD_DIR, mode: process.env.BLOOMMD_STORAGE_MODE, lock: process.env.BLOOMMD_LOCK_DIR };

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "bloommd-conflict-"));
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

describe("save in file mode while another process writes (#1251)", () => {
  test("a change that lands between the read and the write is a conflict, not overwritten", async () => {
    const file = join(root, "plan.md");
    const read = "# Plan\n\nStand beim Laden\n";
    const theirs = "# Plan\n\nStand vom Agenten\n";
    await writeFile(file, read);
    const loaded = await GET(new Request("http://localhost/api/mindmaps/plan.md"), { params: Promise.resolve({ filename: "plan.md" }) });
    const revision = ((await loaded.json()) as { fileRevision: string }).fileRevision;
    // The other write lands after the route has read the file, right before it saves.
    const write = FileStore.prototype.write;
    FileStore.prototype.write = async function (this: FileStore, ...args: Parameters<FileStore["write"]>) {
      await writeFile(file, theirs);
      return write.apply(this, args);
    };
    let response: Response;
    try {
      response = await PUT(new Request("http://localhost/api/mindmaps/plan.md", {
        method: "PUT",
        headers: { "Content-Type": "application/json", Origin: "http://localhost" },
        body: JSON.stringify({ markdown: "# Plan\n\nMein Stand\n", baseRevisions: [revision] }),
      }), { params: Promise.resolve({ filename: "plan.md" }) });
    } finally {
      FileStore.prototype.write = write;
    }
    expect(response.status).toBe(409);
    expect(await readFile(file, "utf8")).toBe(theirs);
  });
});
