/** Linked files: a change goes into the linked file. */
import { addNode, FileStore } from "@bloommd/core";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmod, lstat, mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { KnowledgeConflictError, VaultKnowledgeStore } from "./knowledge-store";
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
});
