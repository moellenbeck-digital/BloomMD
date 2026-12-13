import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import config from "../../electrobun.config";
import runBuildHook from "../../scripts/prepare-macos-bundle";

// Ticket #896: the desktop app is built with Electrobun 2.x. Users see no change, so these tests pin what
// must stay the same (identity, file association, URL scheme, entitlements, update host) and what the
// migration replaces (patch, imports, toolchain pins, build hooks).

const desktopRoot = join(import.meta.dir, "../..");
const repoRoot = join(desktopRoot, "../..");
const read = (path: string) => readFileSync(join(repoRoot, path), "utf8");
const readJson = <T>(path: string) => JSON.parse(read(path)) as T;

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const file = join(dir, name);
    if (statSync(file).isDirectory()) sourceFiles(file, out);
    else if (/\.(ts|tsx)$/.test(name)) out.push(file);
  }
  return out;
}

describe("Electrobun 2.x app configuration", () => {
  test("@t896 keeps identity, URL scheme and Markdown file association", () => {
    expect(config.app.name).toBe("BloomMD");
    expect(config.app.identifier).toBe("app.bloommd");
    expect(config.app.urlSchemes).toEqual(["bloommd"]);
    expect(config.app.fileAssociations).toEqual([{ ext: ["md", "markdown"], name: "Markdown Document", role: "Editor" }]);
  });

  test("@t896 selects the Bun main process explicitly (the 2.x default changed between releases)", () => {
    expect(config.build.mainProcess).toBe("bun");
    expect(config.build.bun.entrypoint).toBe("src/bun/index.ts");
    expect(existsSync(join(desktopRoot, config.build.bun.entrypoint))).toBe(true);
  });

  test("@t896 keeps Library Validation on and CEF off on every platform", () => {
    expect(config.build.mac.entitlements["com.apple.security.cs.disable-library-validation"]).toBe(false);
    expect(config.build.mac.entitlements["com.apple.security.get-task-allow"]).toBe(false);
    expect(config.build.mac.bundleCEF).toBe(false);
    expect(config.build.linux.bundleCEF).toBe(false);
    expect(config.build.win.bundleCEF).toBe(false);
  });

  test("@t896 keeps the update host and delta patches", () => {
    expect(config.release.baseUrl).toBe("https://bloommd.io/_desktop-updates");
    expect(config.release.generatePatch).toBe(true);
  });

  test("@t896 runs the bundle preparation as postBuild and postWrap hook", () => {
    expect(config.scripts.postBuild).toBe("scripts/prepare-macos-bundle.ts");
    expect(config.scripts.postWrap).toBe("scripts/prepare-macos-bundle.ts");
    // Hutch imports the hook module and calls its default export; `import.meta.main` is false there.
    expect(typeof runBuildHook).toBe("function");
  });
});

describe("Electrobun 2.x toolchain", () => {
  test("@t896 pins electrobun exactly and no longer patches 1.18.1", () => {
    const desktop = readJson<{ dependencies: Record<string, string> }>("packages/desktop/package.json");
    expect(desktop.dependencies.electrobun).toMatch(/^2\.\d+\.\d+$/);
    const root = readJson<{ patchedDependencies?: Record<string, string> }>("package.json");
    expect(Object.keys(root.patchedDependencies ?? {}).filter((name) => name.startsWith("electrobun"))).toEqual([]);
    expect(existsSync(join(repoRoot, "patches/electrobun@1.18.1.patch"))).toBe(false);
    // No patched dependency is left, so the images do not copy a patches/ folder that no longer exists.
    for (const dockerfile of ["Dockerfile", "deploy/openclaw/Dockerfile"]) expect(read(dockerfile), dockerfile).not.toContain("COPY patches");
    expect(read("bun.lock")).not.toContain("electrobun@1.");
  });

  test("@t896 imports only SDK entry points the Hutch devkit and the Vite aliases provide", () => {
    const allowed = new Set(["electrobun/bun", "electrobun/view", "electrobun/main"]);
    const imports = new Set<string>();
    for (const file of sourceFiles(join(desktopRoot, "src"))) {
      for (const match of readFileSync(file, "utf8").matchAll(/from\s+["'](electrobun(?:\/[\w/-]+)?)["']/g)) imports.add(match[1]!);
    }
    expect([...imports].filter((specifier) => !allowed.has(specifier))).toEqual([]);
    expect(imports.size).toBeGreaterThan(0);
  });

  test("@t896 resolves electrobun through the devkit, not through node_modules", () => {
    const tsconfig = read("packages/desktop/tsconfig.json");
    expect(tsconfig).toContain(".hutch/devkit/api/sdks/main/index.ts");
    expect(tsconfig).toContain(".hutch/devkit/api/browser/index.ts");
    expect(read("packages/desktop/vite.config.ts")).toContain("electrobunViteAliases");
  });

  test("@t896 exposes the Updater API the app uses (menu entry for update checks, download, restart)", () => {
    const devkit = join(desktopRoot, ".hutch/devkit/api/sdks/main/index.ts");
    if (!existsSync(devkit)) return; // projected by `electrobun sync`; typecheck and every build run it first
    const sdk = readFileSync(devkit, "utf8");
    expect(sdk).toContain("Updater");
    const app = readFileSync(join(desktopRoot, "src/bun/index.ts"), "utf8");
    for (const call of ["checkForUpdate", "downloadUpdate", "applyUpdate", "onStatusChange"]) {
      expect(app).toContain(`Updater.${call}`);
    }
  });

  test("@t896 the toolchain pins cover the download of Hutch and are wired into every build entry", () => {
    const pins = readJson<{ electrobunVersion: string; archives: Record<string, { sha256: string }> }>("packages/desktop/electrobun-pins.json");
    const desktop = readJson<{ dependencies: Record<string, string>; scripts: Record<string, string> }>("packages/desktop/package.json");
    expect(pins.electrobunVersion).toBe(desktop.dependencies.electrobun ?? "");
    for (const entry of ["typecheck", "build", "build:stable", "build:stable:linux", "build:renderer", "dev"]) {
      expect(desktop.scripts[entry] ?? "", entry).toContain("prepare:toolchain");
    }
    expect(desktop.scripts["prepare:toolchain"]).toContain("verify-hutch-pins.ts pre");
    expect(desktop.scripts["prepare:toolchain"]).toContain("verify-hutch-pins.ts post");
    for (const workflow of [".github/workflows/desktop.yml", ".github/workflows/desktop-release.yml"]) {
      expect(read(workflow), workflow).toContain("electrobun-pins.json");
    }
  });
});

describe("Electrobun 2.x build output paths", () => {
  test("@t896 packaging and verification still read stable-linux-<arch>/package-app", () => {
    expect(read("packaging/arch/build-package.sh")).toContain("build/stable-linux-${electrobun_arch}/package-app");
    expect(read("packages/desktop/scripts/verify-linux.sh")).toContain("build/stable-linux-${electrobun_arch}/package-app");
    expect(read(".github/workflows/desktop.yml")).toContain("build/stable-linux-${{ matrix.electrobun_arch }}/package-app");
    expect(read("packages/desktop/scripts/verify-dmg.sh")).toContain("artifacts/stable-macos-arm64-BloomMD.dmg");
    // 2.x writes macos-arm64-BloomMD.dmg; the 1.x name is restored once after the build (download page, release, proxy).
    const scripts = readJson<{ scripts: Record<string, string> }>("packages/desktop/package.json").scripts;
    expect(scripts["build:stable"]).toContain("scripts/normalize-artifacts.ts");
  });
});
