import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import {
  cacheManifestPath,
  checkPinsAgainstPackage,
  compareCacheToPins,
  compareCoreToPins,
  compareIndexToPins,
  hostPlatformKey,
  type ElectrobunPins,
  type HutchIndex,
} from "./verify-hutch-pins";

const pins = JSON.parse(readFileSync(join(import.meta.dir, "../electrobun-pins.json"), "utf8")) as ElectrobunPins;
const packageJson = JSON.parse(readFileSync(join(import.meta.dir, "../package.json"), "utf8")) as {
  dependencies: Record<string, string>;
};

function indexFor(source: ElectrobunPins): HutchIndex {
  return {
    product: { version: source.electrobunVersion },
    hutch: { version: source.hutchVersion },
    platforms: Object.fromEntries(
      Object.entries(source.archives).map(([platform, pin]) => [
        platform,
        {
          archive: {
            url: `https://github.com/blackboardsh/electrobun/releases/download/v${source.electrobunVersion}/electrobun-hutch-${platform}.tar.gz`,
            size: pin.size,
            sha256: pin.sha256,
          },
        },
      ]),
    ),
  };
}

describe("electrobun-pins.json", () => {
  test("agrees with the exact electrobun version in package.json", () => {
    expect(packageJson.dependencies.electrobun).toBe(pins.electrobunVersion);
    expect(checkPinsAgainstPackage(pins, packageJson.dependencies.electrobun)).toEqual([]);
  });

  test("covers every platform the bootstrap can download", () => {
    expect(Object.keys(pins.archives).sort()).toEqual(
      ["linux-arm64", "linux-x64", "macos-arm64", "macos-x64", "windows-arm64", "windows-x64"],
    );
  });

  test("rejects ranges and mismatching versions", () => {
    expect(checkPinsAgainstPackage(pins, "^2.0.8")[0]).toContain("exact version");
    expect(checkPinsAgainstPackage(pins, "2.0.9")[0]).toContain("pins electrobun 2.0.9");
  });
});

describe("compareIndexToPins", () => {
  test("accepts the pinned release index", () => {
    expect(compareIndexToPins(indexFor(pins), pins)).toEqual([]);
  });

  test("reports a changed archive digest", () => {
    const index = indexFor(pins);
    index.platforms!["linux-x64"]!.archive!.sha256 = "0".repeat(64);
    expect(compareIndexToPins(index, pins)).toEqual([expect.stringContaining("linux-x64: SHA-256")]);
  });

  test("reports a changed size, a foreign URL and a missing platform", () => {
    const index = indexFor(pins);
    index.platforms!["macos-arm64"]!.archive!.size = 1;
    index.platforms!["macos-x64"]!.archive!.url = "https://example.com/hutch.tar.gz";
    delete index.platforms!["windows-x64"];
    const problems = compareIndexToPins(index, pins).join("\n");
    expect(problems).toContain("macos-arm64: size");
    expect(problems).toContain("macos-x64: URL");
    expect(problems).toContain("no Hutch archive for windows-x64");
  });

  test("reports a different Hutch or Electrobun version", () => {
    const index = indexFor(pins);
    index.hutch!.version = "9.9.9";
    index.product!.version = "9.9.9";
    expect(compareIndexToPins(index, pins)).toHaveLength(2);
  });
});

describe("compareCacheToPins", () => {
  const manifest = { electrobunVersion: pins.electrobunVersion, hutchVersion: pins.hutchVersion, archiveSha256: pins.archives["linux-x64"]!.sha256 };

  test("accepts the cache the bootstrap wrote after its own check", () => {
    expect(compareCacheToPins(manifest, pins, "linux-x64")).toEqual([]);
  });

  test("rejects a cache with a different archive", () => {
    expect(compareCacheToPins({ ...manifest, archiveSha256: "f".repeat(64) }, pins, "linux-x64")).toEqual([expect.stringContaining("differs from the pin")]);
  });
});

describe("compareCoreToPins", () => {
  const lock = (sha: string) => ({ objects: [{ type: "electrobun", version: pins.electrobunVersion, coreSha256: sha }] });

  test("accepts the pinned core", () => {
    expect(compareCoreToPins(lock(pins.core["linux-x64"]!), pins, "linux-x64")).toEqual({ problems: [], notes: [] });
  });

  test("fails on a different core", () => {
    expect(compareCoreToPins(lock("a".repeat(64)), pins, "linux-x64").problems).toHaveLength(1);
  });

  test("notes a platform without a core pin instead of failing", () => {
    const result = compareCoreToPins(lock("a".repeat(64)), { ...pins, core: {} }, "macos-arm64");
    expect(result.problems).toEqual([]);
    expect(result.notes[0]).toContain("No core pin for macos-arm64");
  });
});

describe("paths and platforms", () => {
  test("maps host platforms like the bootstrap", () => {
    expect(hostPlatformKey("darwin", "arm64")).toBe("macos-arm64");
    expect(hostPlatformKey("linux", "x64")).toBe("linux-x64");
    expect(hostPlatformKey("win32", "x64")).toBe("windows-x64");
    expect(() => hostPlatformKey("freebsd", "x64")).toThrow("Unsupported platform");
  });

  test("locates the bootstrap cache under HUTCH_HOME", () => {
    expect(cacheManifestPath("2.0.8", "linux-x64", { HUTCH_HOME: "/h" })).toBe("/h/npm/electrobun/2.0.8/linux-x64/.electrobun-cache.json");
  });
});
