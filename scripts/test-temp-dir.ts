/**
 * Preload of every `bun test` run (bunfig.toml, #1302): all temp folders of the run go into one
 * folder of their own, which is removed when the run ends. Tests keep using `tmpdir()` as before.
 * Only that folder is removed, never anything that was there before. A killed run leaves it behind.
 */
import { afterAll } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const folder = mkdtempSync(join(tmpdir(), "bloommd-testrun-"));
process.env.TMPDIR = folder;

const remove = () => {
  try {
    rmSync(folder, { recursive: true, force: true });
  } catch (error) {
    console.warn(`Test temp folder not removed: ${folder} (${error instanceof Error ? error.message : String(error)})`);
  }
};
afterAll(remove);
process.on("exit", remove);
