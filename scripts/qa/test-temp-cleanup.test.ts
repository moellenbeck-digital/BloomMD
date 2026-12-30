import { afterAll, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** Every folder `bun test` is started from; bun reads bunfig.toml from that folder only (#1302). */
const TEST_ROOTS = [
  ".", "apps/app", "apps/cms", "apps/marketing", "packages/agent-runtime", "packages/core", "packages/desktop",
  "packages/ink", "packages/mobile", "packages/sync", "packages/ui", "packages/wiki-cli", "plugins/obsidian", "plugins/openclaw",
];

const repository = join(import.meta.dir, "..", "..");
const work = await mkdtemp(join(tmpdir(), "bloommd-cleanup-check-"));
afterAll(() => rm(work, { recursive: true, force: true }));

// A test that leaves its folder behind, like many of ours do.
const probe = join(work, "probe.test.ts");
await writeFile(probe, `
import { expect, test } from "bun:test";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
test("leaves a folder behind", async () => {
  const folder = await mkdtemp(join(tmpdir(), "bloommd-probe-"));
  await writeFile(join(folder, "note.md"), "x");
  expect(folder.length).toBeGreaterThan(0);
});
`);

describe("a test run leaves no temp folders behind (#1302)", () => {
  test("the public plugin mirror does not get the preload of this repository", async () => {
    for (const [script, entry] of [["scripts/sync-obsidian-mirror.mjs", `"bunfig.toml",`], ["scripts/sync-obsidian-repo.sh", `--exclude "/bunfig.toml"`]] as const) {
      expect(await readFile(join(repository, script), "utf8")).toContain(entry);
    }
  });

  for (const [index, root] of TEST_ROOTS.entries()) {
    test(root, async () => {
      const temp = join(work, String(index));
      await mkdir(temp);
      // Bun preloads once, but runs the final file's teardown between iterations (#1505).
      const child = Bun.spawn([process.execPath, "test", "--rerun-each=2", probe], {
        cwd: join(repository, root), env: { ...process.env, TMPDIR: temp }, stdout: "pipe", stderr: "pipe",
      });
      const stderr = await new Response(child.stderr).text();
      expect(await child.exited, stderr).toBe(0);
      expect(stderr).toContain("2 pass");
      expect((await readdir(temp)).filter((name) => name.startsWith("bloommd-"))).toEqual([]);
    }, 30_000);
  }
});
