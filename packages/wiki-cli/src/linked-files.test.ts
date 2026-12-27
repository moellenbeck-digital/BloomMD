/** Linked files: a change goes into the linked file. */
import { addNode, FileStore } from "@bloommd/core";
import { withFileLock } from "@bloommd/core/file-lock";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmod, lstat, mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { KnowledgeConflictError, VaultKnowledgeStore } from "./knowledge-store";
import { ICLOUD_ACCESS } from "./icloud-files";
import { KnowledgeService } from "./knowledge-service";

let root: string;
const previousLockDir = process.env.BLOOMMD_LOCK_DIR;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "bloommd-linked-"));
  process.env.BLOOMMD_LOCK_DIR = join(root, "locks");
});

afterAll(async () => {
  if (previousLockDir === undefined) delete process.env.BLOOMMD_LOCK_DIR;
  else process.env.BLOOMMD_LOCK_DIR = previousLockDir;
  await rm(root, { recursive: true, force: true });
});

async function linkedMap(name: string) {
  const vault = join(root, name);
  await mkdir(join(vault, ".bloommd"), { recursive: true });
  await writeFile(join(vault, ".bloommd", "agent.json"), JSON.stringify({ access: "write" }));
  const service = new KnowledgeService(new VaultKnowledgeStore(vault), "Test");
  const { path } = await service.createMap({ area: "Arbeit", title: "Parallel", nodes: [{ title: "Bestand" }] });
  const link = "Arbeit/Verweis.md";
  await symlink("Parallel.md", join(vault, link));
  return { vault, service, path, link };
}

/** Every title ends in its number, so "…-1" is not found inside "…-10". */
const lostFrom = (markdown: string, titles: string[]) => titles.filter((title) => !new RegExp(`${title}(?!\\d)`).test(markdown));

async function agentWriter(vault: string, paths: string[], writer: string, count: number) {
  const child = Bun.spawn([process.execPath, join(import.meta.dir, "vault-parallel.worker.ts"), vault, paths.join("|"), writer, String(count)], { stdout: "pipe", stderr: "inherit", env: { ...process.env } });
  const output = await new Response(child.stdout).text();
  expect(await child.exited).toBe(0);
  return (JSON.parse(output) as { confirmed: string[] }).confirmed;
}

/** Another process that keeps saving `file` by renaming a new one over it, until the returned function is called. */
async function keepReplacing(file: string) {
  const script = `import { readFileSync, renameSync, writeFileSync } from "node:fs";
    const file = ${JSON.stringify(file)}, text = readFileSync(file, "utf8");
    for (let index = 0; ; index += 1) { writeFileSync(file + ".next", text); renameSync(file + ".next", file); if (index === 0) process.stdout.write("on"); }`;
  const child = Bun.spawn([process.execPath, "-e", script], { stdout: "pipe", stderr: "inherit" });
  await child.stdout.getReader().read();
  return async () => {
    child.kill();
    await child.exited;
  };
}

describe.skipIf(process.platform === "win32")("linked files", () => {
  test("agents writing under both names: every confirmed change is in the linked file, the link stays", async () => {
    const { vault, path, link } = await linkedMap("agents");
    const confirmed = (await Promise.all([0, 1, 2, 3].map((writer) => agentWriter(vault, writer % 2 ? [link, path] : [path, link], `w${writer}`, 10)))).flat();
    expect(confirmed.length).toBe(40);
    expect(lostFrom(await readFile(join(vault, path), "utf8"), confirmed)).toEqual([]);
    expect((await lstat(join(vault, link))).isSymbolicLink()).toBe(true);
  }, 120_000);

  test("app and agents writing under both names: every confirmed change is in the linked file", async () => {
    const { vault, path, link } = await linkedMap("mixed");
    const app = new FileStore({ baseDir: vault, backupsEnabled: false });
    const appWriter = async (name: string) => {
      const confirmed: string[] = [];
      for (let index = 0; index < 10; index += 1) {
        const title = `App ${name}-${index}`;
        await app.update(index % 2 ? link : path, (document) => {
          addNode(document, document.rootId, title);
          return document;
        });
        confirmed.push(title);
      }
      return confirmed;
    };
    const confirmed = (await Promise.all([appWriter("a"), appWriter("b"), ...[0, 1].map((writer) => agentWriter(vault, [link, path], `w${writer}`, 10))])).flat();
    expect(confirmed.length).toBe(40);
    expect(lostFrom(await readFile(join(vault, path), "utf8"), confirmed)).toEqual([]);
    expect((await lstat(join(vault, link))).isSymbolicLink()).toBe(true);
  }, 120_000);

  test("reading, the version and the conflict are the same under both names", async () => {
    const { vault, service, path, link } = await linkedMap("version");
    const before = await service.getMap(link);
    expect(before.path).toBe(path);
    expect(before.version).toBe((await service.getMap(path)).version);
    const written = await service.updateMap({ path: link, version: before.version, nodes: [{ title: "Optik" }] });
    expect(written.path).toBe(path);
    await expect(service.updateMap({ path, version: before.version, nodes: [{ title: "Akustik" }] })).rejects.toThrow("changed since");
    const store = new VaultKnowledgeStore(vault);
    await expect(store.write(link, "# Neu\n", before.version)).rejects.toBeInstanceOf(KnowledgeConflictError);
    expect((await store.list()).map((entry) => entry.path)).toEqual([path]);
    expect((await readdir(join(vault, "Arbeit"))).filter((name) => name.endsWith(".bloommd-tmp"))).toEqual([]);
  });

  test("a linked folder stands for its target", async () => {
    const { vault, service, path } = await linkedMap("folder");
    await symlink("Arbeit", join(vault, "Kurz"));
    const written = await service.updateMap({ path: "Kurz/Parallel.md", nodes: [{ title: "Optik" }] });
    expect(written.path).toBe(path);
    const created = await service.createMap({ area: "Kurz", title: "Neu" });
    expect(created.path).toBe("Arbeit/Neu.md");
    expect((await lstat(join(vault, "Kurz"))).isSymbolicLink()).toBe(true);
    expect(await readFile(join(vault, path), "utf8")).toContain("Optik");
  });

  test("a link without a target or to a file outside the vault looks like a missing map", async () => {
    const { vault, service } = await linkedMap("missing");
    await writeFile(join(root, "draussen.md"), "# Draussen\n");
    await symlink("fehlt.md", join(vault, "Arbeit", "Leer.md"));
    await symlink(join(root, "draussen.md"), join(vault, "Arbeit", "Weg.md"));
    for (const name of ["Arbeit/Leer.md", "Arbeit/Weg.md"]) {
      await expect(service.getMap(name)).rejects.toThrow(`Map "${name}" not found.`);
      await expect(service.updateMap({ path: name, nodes: [{ title: "Optik" }] })).rejects.toThrow("not found");
      expect((await lstat(join(vault, name))).isSymbolicLink()).toBe(true);
    }
    expect(await readFile(join(root, "draussen.md"), "utf8")).toBe("# Draussen\n");
  });

  test("a changed file keeps its permissions", async () => {
    const { vault, service, path, link } = await linkedMap("mode");
    for (const [mode, name] of [[0o600, link], [0o660, path]] as const) {
      await chmod(join(vault, path), mode);
      await service.updateMap({ path: name, nodes: [{ title: `Modus ${mode}` }] });
      expect((await stat(join(vault, path))).mode & 0o777).toBe(mode);
    }
  });

  test("a file that is being replaced is found, under its own name and a linked one", async () => {
    const { vault, path, link } = await linkedMap("replaced");
    const store = new VaultKnowledgeStore(vault);
    const stop = await keepReplacing(join(vault, path));
    try {
      for (let index = 0; index < 3000; index += 1) expect((await store.resolve(index % 2 ? link : path)).safe).toBe(path);
    } finally {
      await stop();
    }
  }, 120_000);

  test("app saves through a linked name while the file is being replaced: the link stays", async () => {
    const { vault, path, link } = await linkedMap("replaced-app");
    const app = new FileStore({ baseDir: vault, backupsEnabled: false });
    const stop = await keepReplacing(join(vault, path));
    try {
      for (let index = 0; index < 100; index += 1) {
        await app.update(link, (document) => {
          addNode(document, document.rootId, `App ${index}`);
          return document;
        });
        expect((await lstat(join(vault, link))).isSymbolicLink()).toBe(true);
      }
    } finally {
      await stop();
    }
  }, 120_000);

  test("a name that is briefly not found is asked for again, a limited number of times", async () => {
    const { vault, path, link } = await linkedMap("again");
    let failures = 0;
    const store = new VaultKnowledgeStore(vault, undefined, {
      ...ICLOUD_ACCESS,
      readText: (file) => readFile(file, "utf8"),
      realPath: async (file) => {
        if (failures > 0 && file.endsWith(".md")) {
          failures -= 1;
          throw Object.assign(new Error("not found"), { code: "ENOENT" });
        }
        return realpath(file);
      },
    });
    for (const name of [path, link]) {
      failures = 3;
      expect((await store.resolve(name)).safe).toBe(path);
      expect(failures).toBe(0);
    }
    failures = Number.MAX_SAFE_INTEGER;
    await expect(store.resolve(path)).rejects.toThrow(`Map "${path}" not found.`);
  });

  test("a link that changes while a write waits: a conflict, both files stay as they are", async () => {
    const { vault, path, link } = await linkedMap("retarget");
    const store = new VaultKnowledgeStore(vault);
    const before = await store.read(link);
    const other = join(vault, "Arbeit", "Andere.md");
    await writeFile(other, before.markdown);
    let waiting: Promise<unknown> | undefined;
    await withFileLock(join(vault, path), async () => {
      waiting = store.write(link, "# Neu\n", before.version).catch((error: unknown) => error);
      await Bun.sleep(100);
      await rm(join(vault, link));
      await symlink("Andere.md", join(vault, link));
    });
    expect(await waiting).toBeInstanceOf(KnowledgeConflictError);
    for (const file of [join(vault, path), other]) expect(await readFile(file, "utf8")).toBe(before.markdown);
  });
});
