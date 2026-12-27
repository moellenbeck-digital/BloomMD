import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isNotDownloaded, VaultFileNotDownloadedError } from "./icloud-files";
import { VaultKnowledgeStore, type VaultFileAccess } from "./knowledge-store";
import { GuardedVaultStore, type VaultIdentity } from "./vault-agents";

let root: string;
const previousLockDir = process.env.BLOOMMD_LOCK_DIR;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "bloommd-icloud-"));
  process.env.BLOOMMD_LOCK_DIR = join(root, "locks");
});

afterAll(async () => {
  if (previousLockDir === undefined) delete process.env.BLOOMMD_LOCK_DIR;
  else process.env.BLOOMMD_LOCK_DIR = previousLockDir;
  await rm(root, { recursive: true, force: true });
});

/** The error a read of a file that iCloud has not downloaded ends in. */
const deadlock = () => Object.assign(new Error("EDEADLK: unknown error, read"), { code: "EDEADLK", errno: -11 });

/** A vault with one map whose first `failures` reads fail like a dataless file. */
async function vault(failures: number) {
  const dir = await mkdtemp(join(root, "vault-"));
  await writeFile(join(dir, "Karte.md"), "# Karte\n");
  const calls = { reads: 0, downloads: [] as string[] };
  const access: VaultFileAccess = {
    retryDelaysMs: [1, 1, 1],
    download: async (path) => { calls.downloads.push(path); },
    readText: async (path) => {
      calls.reads += 1;
      if (calls.reads <= failures) throw deadlock();
      return readFile(path, "utf8");
    },
  };
  return { dir, calls, store: new VaultKnowledgeStore(dir, 1_000, access) };
}

describe("files iCloud has not downloaded (#1257)", () => {
  test("the file is requested and read again", async () => {
    const { dir, calls, store } = await vault(2);
    expect((await store.read("Karte.md")).markdown).toBe("# Karte\n");
    expect(calls.reads).toBe(3);
    expect(calls.downloads).toEqual([join(dir, "Karte.md")]);
  });

  test("if it stays away, the message names file, reason and remedy; a later call tries again", async () => {
    const { dir, calls, store } = await vault(4);
    const error = await store.read("Karte.md").catch((failure: unknown) => failure);
    expect(error).toBeInstanceOf(VaultFileNotDownloadedError);
    expect((error as Error).message).toContain("Karte.md");
    expect((error as Error).message).toContain("iCloud");
    expect((error as Error).message).toContain("EDEADLK");
    expect((error as Error).message).toContain(`brctl download '${join(dir, "Karte.md")}'`);
    expect(calls.reads).toBe(4);
    expect((await store.read("Karte.md")).markdown).toBe("# Karte\n");
  });

  test("a write that cannot read the current file changes nothing and leaves no temporary file", async () => {
    const { dir, store } = await vault(100);
    await expect(store.write("Karte.md", "# Neu\n", "egal")).rejects.toBeInstanceOf(VaultFileNotDownloadedError);
    await expect(store.remove("Karte.md", "egal")).rejects.toBeInstanceOf(VaultFileNotDownloadedError);
    expect(await readFile(join(dir, "Karte.md"), "utf8")).toBe("# Karte\n");
    expect(await readdir(dir)).toEqual(["Karte.md"]);
  });

  test("other errors are not repeated", () => {
    expect(isNotDownloaded(deadlock())).toBe(true);
    expect(isNotDownloaded(Object.assign(new Error("EACCES: permission denied"), { code: "EACCES", errno: -13 }))).toBe(false);
  });
});

describe("a folder that is not loaded, under area rights (#1257)", () => {
  async function guarded() {
    const dir = await mkdtemp(join(root, "vault-"));
    const inner = new VaultKnowledgeStore(dir);
    spyOn(inner, "resolve").mockRejectedValue(new VaultFileNotDownloadedError("Privat", join(dir, "Privat")));
    const rights = { access: "write" as const, areas: { Privat: "kein" as const } };
    return new GuardedVaultStore(inner, async () => ({ agent: "Test", rights }) as unknown as VaultIdentity, { record: async () => {} } as never);
  }

  test("an area without access answers with the uniform message", async () => {
    const store = await guarded();
    await expect(store.read("Privat/Plan.md")).rejects.toThrow('Map "Privat/Plan.md" not found.');
    expect(await store.fileTimes("Privat/Plan.md")).toBeNull();
    await expect(store.write("Privat/Plan.md", "# Plan\n", null)).rejects.toThrow('No access to "Privat".');
    await expect(store.remove("Privat/Plan.md")).rejects.toThrow('No access to "Privat".');
  });

  test("an area with access still gets the message with file and remedy", async () => {
    const store = await guarded();
    await expect(store.read("Arbeit/Plan.md")).rejects.toBeInstanceOf(VaultFileNotDownloadedError);
  });
});
