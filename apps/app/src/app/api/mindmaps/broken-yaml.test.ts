import { afterAll, beforeAll, describe, expect, mock, spyOn, test } from "bun:test";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

mock.module("../../../lib/auth", () => ({
  getApiRequestIdentity: async () => ({ authKind: "session" }),
}));

const collection = await import("./route");
const single = await import("./[filename]/route");

const BROKEN = "---\ntitle: Synthetic: broken\n---\n# Broken\n";
const previous = { dir: process.env.BLOOMMD_DIR, mode: process.env.BLOOMMD_STORAGE_MODE };
const logs = [spyOn(console, "error").mockImplementation(() => {}), spyOn(console, "warn").mockImplementation(() => {})];
let directory = "";

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), "bloommd-yaml-api-"));
  process.env.BLOOMMD_DIR = directory;
  process.env.BLOOMMD_STORAGE_MODE = "filesystem";
  await mkdir(join(directory, "Sub"));
  await writeFile(join(directory, "good.md"), "# Good\n", "utf-8");
  await writeFile(join(directory, "welcome.md"), BROKEN, "utf-8");
  await writeFile(join(directory, "Sub", "broken.md"), BROKEN, "utf-8");
});

afterAll(async () => {
  for (const log of logs) log.mockRestore();
  if (previous.dir === undefined) delete process.env.BLOOMMD_DIR; else process.env.BLOOMMD_DIR = previous.dir;
  if (previous.mode === undefined) delete process.env.BLOOMMD_STORAGE_MODE; else process.env.BLOOMMD_STORAGE_MODE = previous.mode;
  await rm(directory, { recursive: true, force: true });
});

const url = "http://localhost/api/mindmaps";
const params = (filename: string) => ({ params: Promise.resolve({ filename }) });
const json = (method: string, target: string, body: unknown) => new Request(target, {
  method,
  headers: { "Content-Type": "application/json", Origin: "http://localhost" },
  body: JSON.stringify(body),
});

describe("a folder with a note that has invalid YAML (#1261)", () => {
  test("opens and names the file with its reason", async () => {
    const response = await collection.GET(new Request(url));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.files.map((file: { filename: string }) => file.filename)).toEqual(["good.md"]);
    expect(body.loadIssues.map((issue: { path: string }) => issue.path).sort()).toEqual(["Sub/broken.md", "welcome.md"]);
    for (const issue of body.loadIssues) expect(issue.kind).toBe("yaml");
    expect(JSON.stringify(body)).not.toContain(directory);
  });

  test("reports the reason when the broken file is opened", async () => {
    const response = await single.GET(new Request(`${url}/welcome.md`), params("welcome.md"));
    expect(response.status).toBe(422);
    expect((await response.json()).loadIssue).toMatchObject({ path: "welcome.md", kind: "yaml" });
  });

  test("does not change the file on save or on create", async () => {
    const saved = await single.PUT(json("PUT", `${url}/welcome.md`, { markdown: "# Replacement\n" }), params("welcome.md"));
    expect(saved.status).toBe(422);
    const created = await collection.POST(json("POST", url, { filename: "welcome.md", markdown: "# Starter\n" }));
    expect(created.status).toBe(201);
    expect(await readFile(join(directory, "welcome.md"), "utf-8")).toBe(BROKEN);
    expect((await readdir(directory)).filter((name) => name.startsWith("welcome")).length).toBe(2);
  });
});
