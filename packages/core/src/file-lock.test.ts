import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FileLockTimeoutError, withFileLock } from "./file-lock";
import { FileStore } from "./fileStore";

let root: string;
const previousLockDir = process.env.BLOOMMD_LOCK_DIR;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "bloommd-lock-"));
  process.env.BLOOMMD_LOCK_DIR = join(root, "locks");
});

afterAll(async () => {
  if (previousLockDir === undefined) delete process.env.BLOOMMD_LOCK_DIR;
  else process.env.BLOOMMD_LOCK_DIR = previousLockDir;
  await rm(root, { recursive: true, force: true });
});

/** A separate process that takes the lock and keeps it until it is killed. */
async function holder(file: string) {
  const script = join(root, "holder.ts");
  await writeFile(script, `import { withFileLock } from ${JSON.stringify(join(import.meta.dir, "file-lock.ts"))};
await withFileLock(process.argv[2]!, async () => { process.stdout.write("held"); await new Promise((done) => setTimeout(done, 60_000)); });
`);
  const child = Bun.spawn([process.execPath, script, file], { stdout: "pipe", env: { ...process.env } });
  const reader = child.stdout.getReader();
  await reader.read();
  reader.releaseLock();
  return child;
}

describe("lock between processes (#1260)", () => {
  test("a living holder is never overrun; the waiter gives up with a clear message and writes nothing", async () => {
    const file = join(root, "slow.md");
    const child = await holder(file);
    let ran = false;
    try {
      // Longer than the second after which the waiter also compares the holder's start time.
      await expect(withFileLock(file, async () => { ran = true; }, { waitMs: 2_500 })).rejects.toBeInstanceOf(FileLockTimeoutError);
      expect(ran).toBe(false);
    } finally {
      child.kill(9);
      await child.exited;
    }
  });

  test("a killed holder is passed over at once", async () => {
    const file = join(root, "crashed.md");
    const child = await holder(file);
    child.kill(9);
    await child.exited;
    const begun = Date.now();
    expect(await withFileLock(file, async () => "done", { waitMs: 5_000 })).toBe("done");
    expect(Date.now() - begun).toBeLessThan(1_000);
  });

  test("callers of one process take turns, also with another spelling of the name; the folder stays small", async () => {
    let inside = 0;
    let most = 0;
    await Promise.all(Array.from({ length: 30 }, (_, index) => withFileLock(join(root, index % 2 ? "Karte.md" : "karte.md"), async () => {
      most = Math.max(most, ++inside);
      await Bun.sleep(2);
      inside -= 1;
    })));
    expect(most).toBe(1);
    const folders = await readdir(join(root, "locks"));
    for (const folder of folders) expect((await readdir(join(root, "locks", folder))).length).toBeLessThanOrEqual(2);
  });

  test("an app save waits for the writer that holds the file, so it cannot land between its check and its write", async () => {
    const vault = await mkdtemp(join(root, "vault-"));
    const file = join(vault, "karte.md");
    await writeFile(file, "# Karte\n");
    const store = new FileStore({ baseDir: vault, backupsEnabled: false });
    const doc = await store.read("karte.md");
    doc.nodes.get(doc.rootId)!.title = "Von der App";
    let save: Promise<void> | undefined;
    await withFileLock(file, async () => {
      save = store.write(doc);
      await Bun.sleep(200);
      expect(await readFile(file, "utf8")).toBe("# Karte\n");
    });
    await save;
    expect(await readFile(file, "utf8")).toContain("Von der App");
  });

  test("an app save still happens when the lock folder cannot be used", async () => {
    const vault = await mkdtemp(join(root, "vault-"));
    await writeFile(join(vault, "karte.md"), "# Karte\n");
    const notAFolder = join(vault, "karte.md");
    const lockDir = process.env.BLOOMMD_LOCK_DIR;
    process.env.BLOOMMD_LOCK_DIR = notAFolder;
    try {
      await expect(withFileLock(join(vault, "x.md"), async () => "never")).rejects.toThrow("BLOOMMD_LOCK_DIR");
      const store = new FileStore({ baseDir: vault, backupsEnabled: false });
      const doc = await store.read("karte.md");
      doc.nodes.get(doc.rootId)!.title = "Trotzdem";
      await store.write(doc);
      expect(await readFile(join(vault, "karte.md"), "utf8")).toContain("Trotzdem");
    } finally {
      process.env.BLOOMMD_LOCK_DIR = lockDir;
    }
  });
});
