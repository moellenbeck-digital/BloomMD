import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { normalizeInstallerNames } from "./normalize-artifacts";

const dirs: string[] = [];
function artifacts(...files: string[]): string {
  const dir = mkdtempSync(join(tmpdir(), "normalize-artifacts-"));
  dirs.push(dir);
  for (const file of files) writeFileSync(join(dir, file), "x");
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("normalizeInstallerNames", () => {
  test("@t896 gives the 2.x macOS installer the 1.x name the download page and release workflow use", () => {
    const dir = artifacts("macos-arm64-BloomMD.dmg");
    expect(normalizeInstallerNames(dir)).toEqual([["macos-arm64-BloomMD.dmg", "stable-macos-arm64-BloomMD.dmg"]]);
    expect(readdirSync(dir)).toEqual(["stable-macos-arm64-BloomMD.dmg"]);
  });

  test("@t896 never renames update files that installed 1.x clients request by name", () => {
    const files = [
      "stable-macos-arm64-update.json",
      "stable-macos-arm64-checksum.json",
      "stable-macos-arm64-BloomMD.app.tar.zst",
      "stable-macos-arm64-1x9dofspvlrp0.patch",
      "stable-linux-x64-update.json",
      "linux-x64-BloomMD-Setup.tar.gz",
    ];
    const dir = artifacts(...files);
    expect(normalizeInstallerNames(dir)).toEqual([]);
    expect(readdirSync(dir).sort()).toEqual([...files].sort());
  });

  test("@t896 is idempotent and refuses to overwrite an existing installer", () => {
    const dir = artifacts("stable-macos-arm64-BloomMD.dmg");
    expect(normalizeInstallerNames(dir)).toEqual([]);
    writeFileSync(join(dir, "macos-arm64-BloomMD.dmg"), "y");
    expect(() => normalizeInstallerNames(dir)).toThrow("already exists");
    expect(existsSync(join(dir, "macos-arm64-BloomMD.dmg"))).toBe(true);
  });

  test("@t896 tolerates a missing artifacts folder", () => {
    expect(normalizeInstallerNames(join(tmpdir(), "does-not-exist-896"))).toEqual([]);
  });
});
