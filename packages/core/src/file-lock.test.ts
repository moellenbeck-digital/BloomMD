import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import * as fs from "node:fs/promises";
import { chmod, lstat, mkdir, mkdtemp, open, readdir, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { accountHome, chooseLockDirectory, FileLockTimeoutError, withFileLock } from "./file-lock";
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

  test.skipIf(process.platform === "win32")("a link to a file and the file itself share one lock", async () => {
    const vault = await mkdtemp(join(root, "vault-"));
    await mkdir(join(vault, "sub"));
    const real = join(vault, "sub", "echt.md");
    await writeFile(real, "# Echt\n");
    await symlink(real, join(vault, "link.md"));
    await withFileLock(real, async () => {
      await expect(withFileLock(join(vault, "link.md"), async () => "in", { waitMs: 300 })).rejects.toBeInstanceOf(FileLockTimeoutError);
    });
  });

  test.skipIf(process.platform === "win32")("a waiter whose path stops being a link takes the lock of the new file", async () => {
    const vault = await mkdtemp(join(root, "vault-"));
    const real = join(vault, "echt.md");
    const linked = join(vault, "link.md");
    await writeFile(real, "# Echt\n");
    await symlink(real, linked);
    let finish!: () => void;
    const held = new Promise<void>((done) => (finish = done));
    let entered = false;
    let waiter!: Promise<void>;
    await withFileLock(linked, async () => {
      waiter = withFileLock(linked, async () => { entered = true; await held; });
      await Bun.sleep(200);
      // Another program puts a regular file where the link was.
      await rm(linked);
      await writeFile(linked, "# Eigene Datei\n");
    });
    while (!entered) await Bun.sleep(5);
    try {
      await expect(withFileLock(linked, async () => "in", { waitMs: 300 })).rejects.toBeInstanceOf(FileLockTimeoutError);
    } finally {
      finish();
      await waiter;
    }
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

  test("a write precondition sees the content under the lock; when it throws, nothing is written", async () => {
    const vault = await mkdtemp(join(root, "vault-"));
    const file = join(vault, "karte.md");
    await writeFile(file, "# Karte\n");
    const store = new FileStore({ baseDir: vault });
    const doc = await store.read("karte.md");
    doc.nodes.get(doc.rootId)!.title = "Von der App";
    let seen: string | null | undefined;
    let save: Promise<void> | undefined;
    await withFileLock(file, async () => {
      save = store.write(doc, { precondition: (current) => { seen = current; if (current !== "# Karte\n") throw new Error("CHANGED"); } });
      save.catch(() => undefined);
      await Bun.sleep(100);
      // Another writer changes the file while the save is waiting for the lock.
      await writeFile(file, "# Vom Agenten\n");
    });
    await expect(save!).rejects.toThrow("CHANGED");
    expect(seen).toBe("# Vom Agenten\n");
    expect(await readFile(file, "utf8")).toBe("# Vom Agenten\n");
    expect(await store.listBackups("karte.md")).toEqual([]);

    await rm(file);
    await store.write(doc, { precondition: (current) => { seen = current; } });
    expect(seen).toBeNull();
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

  test("a claim that cannot be renamed is still released", async () => {
    const file = join(root, "release.md");
    const rename = spyOn(fs, "rename").mockRejectedValueOnce(Object.assign(new Error("busy"), { code: "EPERM" }));
    try {
      await withFileLock(file, async () => undefined);
      expect(rename).toHaveBeenCalled();
      // This process is alive, so only the release lets the next caller in.
      expect(await withFileLock(file, async () => "done", { waitMs: 1_500 })).toBe("done");
    } finally {
      rename.mockRestore();
    }
  });
});

// Without BLOOMMD_LOCK_DIR, as agents usually run: the folder must not follow HOME or TMPDIR.
describe.skipIf(process.platform === "win32")("default lock folder, processes with their own HOME (#1260)", () => {
  const node = Bun.which("node");

  test.each([
    ["bun", "bun"],
    ["bun", "node"],
    ["node", "bun"],
  ])("a holder under %s keeps out a waiter under %s", async (first, second) => {
    if (!node) throw new Error("This test needs node on PATH.");
    const work = await mkdtemp(join(root, "homes-"));
    // Node gets the module transpiled, so the test does not depend on its TypeScript support.
    const module = join(work, "file-lock.mjs");
    await writeFile(module, new Bun.Transpiler({ loader: "ts", target: "node" }).transformSync(await readFile(join(import.meta.dir, "file-lock.ts"), "utf8")));
    const script = join(work, "take.mjs");
    await writeFile(script, `import { withFileLock } from ${JSON.stringify(module)};
const [file, mode] = process.argv.slice(2);
try {
  await withFileLock(file, async () => {
    process.stdout.write("held");
    if (mode === "keep") await new Promise((done) => setTimeout(done, 60_000));
  }, { waitMs: 1_500 });
} catch (error) {
  process.stdout.write(error.constructor.name);
}
`);
    const start = async (runtime: string, name: string, mode: string) => {
      const home = join(work, name);
      await mkdir(home);
      const env: Record<string, string | undefined> = { ...process.env, HOME: home, TMPDIR: home };
      delete env.BLOOMMD_LOCK_DIR;
      return Bun.spawn([runtime === "node" ? node : process.execPath, script, join(work, "karte.md"), mode], { stdout: "pipe", stderr: "inherit", env });
    };
    const keeper = await start(first, "a", "keep");
    try {
      const reader = keeper.stdout.getReader();
      expect(new TextDecoder().decode((await reader.read()).value)).toBe("held");
      reader.releaseLock();
      const waiter = await start(second, "b", "try");
      expect(await new Response(waiter.stdout).text()).toBe("FileLockTimeoutError");
    } finally {
      keeper.kill(9);
      await keeper.exited;
    }
  }, 30_000);
});

describe.skipIf(process.platform === "win32")("fallback folder (#1260)", () => {
  test("when the usual name is taken, every writer gets the same fallback, also after the name is free again", async () => {
    const work = await mkdtemp(join(root, "fallback-"));
    const primary = join(work, "usual");
    const home = join(work, "home");
    await mkdir(home);
    await writeFile(primary, "");
    const fallback = join(home, ".bloommd", "locks-fallback");
    expect(await Promise.all([chooseLockDirectory(primary, home), chooseLockDirectory(primary, home)])).toEqual([fallback, fallback]);
    expect((await stat(fallback)).mode & 0o777).toBe(0o700);
    await rm(primary);
    expect(await chooseLockDirectory(primary, home)).toBe(fallback);
  });

  test("without a home folder the message stays the clear refusal", async () => {
    const work = await mkdtemp(join(root, "fallback-"));
    const primary = join(work, "usual");
    await writeFile(primary, "");
    await expect(chooseLockDirectory(primary, null)).rejects.toThrow("Not a folder of this user.");
  });

  // End to end: a copy of the module with the folder and the user database pointed into a test folder.
  test.each(["bun", "node"])("processes with their own HOME meet in the fallback folder (waiter under %s)", async (second) => {
    const node = Bun.which("node");
    if (!node) throw new Error("This test needs node on PATH.");
    const work = await mkdtemp(join(root, "fallback-run-"));
    const account = join(work, "account");
    await mkdir(account);
    const database = join(work, "user-database");
    await writeFile(database, `#!/bin/sh\necho 'user:*:1:1::0:0:User:${account}:/bin/sh'\n`, { mode: 0o700 });
    await writeFile(join(work, `locks-${process.getuid!()}`), "");
    const source = (await readFile(join(import.meta.dir, "file-lock.ts"), "utf8"))
      .replaceAll("/tmp/bloommd-locks-", `${work}/locks-`)
      .replace('"/usr/bin/getent"', JSON.stringify(database))
      .replace('"/usr/bin/id"', JSON.stringify(database));
    const module = join(work, "file-lock.mjs");
    await writeFile(module, new Bun.Transpiler({ loader: "ts", target: "node" }).transformSync(source));
    const script = join(work, "take.mjs");
    await writeFile(script, `import { withFileLock } from ${JSON.stringify(module)};
const [file, mode] = process.argv.slice(2);
try {
  await withFileLock(file, async () => {
    process.stdout.write("held");
    if (mode === "keep") await new Promise((done) => setTimeout(done, 60_000));
  }, { waitMs: 1_500 });
} catch (error) {
  process.stdout.write(error.constructor.name);
}
`);
    const start = async (runtime: string, name: string, mode: string) => {
      const home = join(work, name);
      await mkdir(home);
      const env: Record<string, string | undefined> = { ...process.env, HOME: home, TMPDIR: home };
      delete env.BLOOMMD_LOCK_DIR;
      return Bun.spawn([runtime === "node" ? node : process.execPath, script, join(work, "karte.md"), mode], { stdout: "pipe", stderr: "inherit", env });
    };
    const keeper = await start("bun", "a", "keep");
    try {
      const reader = keeper.stdout.getReader();
      expect(new TextDecoder().decode((await reader.read()).value)).toBe("held");
      reader.releaseLock();
      const waiter = await start(second, "b", "try");
      expect(await new Response(waiter.stdout).text()).toBe("FileLockTimeoutError");
      expect(await readdir(join(account, ".bloommd", "locks-fallback"))).toHaveLength(1);
    } finally {
      keeper.kill(9);
      await keeper.exited;
    }
  }, 30_000);

  test("the account's home folder does not follow HOME", async () => {
    const home = await accountHome();
    expect(home).toBeTruthy();
    const child = Bun.spawn([process.execPath, "-e", `import { accountHome } from ${JSON.stringify(join(import.meta.dir, "file-lock.ts"))}; process.stdout.write(String(await accountHome()));`], { stdout: "pipe", env: { ...process.env, HOME: root } });
    expect(await new Response(child.stdout).text()).toBe(home!);
  });
});

describe("writing a note (#1288)", () => {
  let dir: string;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "bloommd-replace-"));
    process.env.BLOOMMD_LOCK_DIR = join(dir, "locks");
  });
  afterAll(async () => {
    if (previousLockDir === undefined) delete process.env.BLOOMMD_LOCK_DIR;
    else process.env.BLOOMMD_LOCK_DIR = previousLockDir;
    await rm(dir, { recursive: true, force: true });
  });

  // Deterministic stand-in for "never half written": the content is never changed in place.
  test("a save replaces the file: a reader that already has it open still gets the complete old content", async () => {
    const file = join(dir, "offen.md");
    await writeFile(file, "# Vorher\n");
    const store = new FileStore({ baseDir: dir, backupsEnabled: false });
    const doc = await store.read("offen.md");
    doc.nodes.get(doc.rootId)!.title = "Nachher";
    const handle = await open(file, "r");
    try {
      await store.write(doc);
      expect(await handle.readFile("utf8")).toBe("# Vorher\n");
    } finally {
      await handle.close();
    }
    expect(await readFile(file, "utf8")).toContain("Nachher");
  });

  test("permissions and links survive, a read-only file is refused, no temp file stays", async () => {
    const vault = await mkdtemp(join(dir, "vault-"));
    const real = join(vault, "echt.md");
    await writeFile(real, "# Echt\n");
    await chmod(real, 0o640);
    await symlink(real, join(vault, "link.md"));
    const store = new FileStore({ baseDir: vault, backupsEnabled: false });
    await store.update("link.md", (doc) => { doc.nodes.get(doc.rootId)!.title = "Neu"; return doc; });
    expect((await lstat(join(vault, "link.md"))).isSymbolicLink()).toBe(true);
    expect(await readFile(real, "utf8")).toContain("Neu");
    expect((await stat(real)).mode & 0o777).toBe(0o640);
    const doc = await store.read("echt.md");
    await chmod(real, 0o440);
    await expect(store.write(doc)).rejects.toThrow("EACCES");
    expect((await readdir(vault)).filter((name) => name.endsWith(".bloommd-tmp"))).toEqual([]);
  });

  test.skipIf(process.platform === "win32")("the new content has the permissions of the target file from the start", async () => {
    const vault = await mkdtemp(join(dir, "vault-"));
    const file = join(vault, "karte.md");
    await writeFile(file, "# Karte\n");
    await chmod(file, 0o600);
    const store = new FileStore({ baseDir: vault, backupsEnabled: false });
    const doc = await store.read("karte.md");
    const real = fs.chmod;
    let before: number | undefined;
    const spy = spyOn(fs, "chmod").mockImplementation(async (path, mode) => {
      before = (await stat(path)).mode & 0o777;
      return real(path, mode);
    });
    // The usual umask, whatever the test runner has: without it the check would prove nothing.
    const umask = process.umask(0o022);
    try {
      await store.write(doc);
    } finally {
      process.umask(umask);
      spy.mockRestore();
    }
    expect(before).toBe(0o600);
    expect((await stat(file)).mode & 0o777).toBe(0o600);
  });
});
