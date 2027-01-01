/**
 * Preload of every `bun test` run (bunfig.toml, #1302): all temp folders of the run go into one
 * folder of their own, which is removed when the run ends. Tests keep using `tmpdir()` as before.
 * Only that folder is removed, never anything that was there before. A killed run leaves it behind.
 */
import { afterAll, beforeAll, beforeEach } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const parent = tmpdir();
const original = process.env.TMPDIR;
let folder: string | undefined;

// Bun loads the preload once, but calls afterAll after each iteration of the last file
// with --rerun-each. Recreate a private folder before the next test's setup (#1505).
const prepare = () => {
  if (folder) return;
  folder = mkdtempSync(join(parent, "bloommd-testrun-"));
  process.env.TMPDIR = folder;
};
const remove = () => {
  if (!folder) return;
  if (original === undefined) delete process.env.TMPDIR;
  else process.env.TMPDIR = original;
  try {
    rmSync(folder, { recursive: true, force: true });
    folder = undefined;
  } catch (error) {
    console.warn(`Test temp folder not removed: ${folder} (${error instanceof Error ? error.message : String(error)})`);
  }
};
prepare();
beforeAll(prepare);
beforeEach(prepare);
afterAll(remove);
process.on("exit", remove);
