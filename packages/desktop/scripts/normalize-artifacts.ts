/**
 * Electrobun 2.x names the macOS installer `macos-<arch>-<App>.dmg`; 1.x wrote
 * `stable-macos-<arch>-<App>.dmg`. The download page, the release workflow, the update proxy and the
 * verification scripts all use the 1.x name, so the installer is renamed once after `electrobun build`.
 * The update files (`stable-*-update.json`, `-checksum.json`, `.patch`, `.tar.zst`) are never touched: installed
 * 1.x clients request them by exactly those names.
 */
import { existsSync, readdirSync, renameSync } from "node:fs";
import { join } from "node:path";

const INSTALLER = /^macos-(arm64|x64)-(.+)\.dmg$/;

/** Returns the renames done as `[from, to]` file names. */
export function normalizeInstallerNames(artifactsDir: string): Array<[string, string]> {
  if (!existsSync(artifactsDir)) return [];
  const renamed: Array<[string, string]> = [];
  for (const name of readdirSync(artifactsDir)) {
    const match = INSTALLER.exec(name);
    if (!match) continue;
    const target = `stable-${name}`;
    if (existsSync(join(artifactsDir, target))) throw new Error(`Cannot rename ${name}: ${target} already exists.`);
    renameSync(join(artifactsDir, name), join(artifactsDir, target));
    renamed.push([name, target]);
  }
  return renamed;
}

if (import.meta.main) {
  const artifactsDir = process.argv[2] ?? join(import.meta.dir, "../artifacts");
  for (const [from, to] of normalizeInstallerNames(artifactsDir)) console.log(`Renamed installer ${from} -> ${to}`);
}
