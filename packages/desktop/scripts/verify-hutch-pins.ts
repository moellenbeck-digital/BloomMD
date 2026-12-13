/**
 * Verifies the Electrobun 2.x toolchain against `electrobun-pins.json`.
 *
 * The `electrobun` npm package is only a bootstrap: it downloads the Hutch launcher from the GitHub
 * release of the same version and checks it against the release's own `hutch-artifacts.json`. That index
 * lives next to the archives, so it cannot vouch for itself. The pins in this repository are the
 * second, independent reference.
 *
 *   bun scripts/verify-hutch-pins.ts pre    before `electrobun sync`: package pin, then the remote index
 *                                           (or the local cache when Hutch is already downloaded)
 *   bun scripts/verify-hutch-pins.ts post   after `electrobun sync`: cached Hutch archive and Electrobun core
 */
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export interface ArchivePin {
  sha256: string;
  size: number;
}

export interface ElectrobunPins {
  electrobunVersion: string;
  hutchVersion: string;
  indexUrl: string;
  archives: Record<string, ArchivePin>;
  core: Record<string, string>;
}

export interface HutchIndex {
  product?: { version?: string };
  hutch?: { version?: string };
  platforms?: Record<string, { archive?: { url?: string; size?: number; sha256?: string } }>;
}

const SHA256 = /^[0-9a-f]{64}$/;
const EXACT_VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const PLATFORMS: Record<string, string> = {
  "darwin-arm64": "macos-arm64",
  "darwin-x64": "macos-x64",
  "linux-arm64": "linux-arm64",
  "linux-x64": "linux-x64",
  "win32-arm64": "windows-arm64",
  "win32-x64": "windows-x64",
};

export function hostPlatformKey(platform: string = process.platform, arch: string = process.arch): string {
  const key = PLATFORMS[`${platform}-${arch}`];
  if (!key) throw new Error(`Unsupported platform for the Electrobun toolchain: ${platform}-${arch}`);
  return key;
}

/** Problems with the pins file itself and with the version declared in package.json. */
export function checkPinsAgainstPackage(pins: ElectrobunPins, declaredVersion: string | undefined): string[] {
  const problems: string[] = [];
  if (!declaredVersion || !EXACT_VERSION.test(declaredVersion)) {
    problems.push(`package.json must pin electrobun to an exact version (found "${declaredVersion ?? "none"}").`);
  } else if (declaredVersion !== pins.electrobunVersion) {
    problems.push(`package.json pins electrobun ${declaredVersion}, electrobun-pins.json pins ${pins.electrobunVersion}.`);
  }
  if (pins.indexUrl !== `https://github.com/blackboardsh/electrobun/releases/download/v${pins.electrobunVersion}/hutch-artifacts.json`) {
    problems.push("indexUrl must be the hutch-artifacts.json of the pinned release.");
  }
  for (const [platform, pin] of Object.entries(pins.archives)) {
    if (!SHA256.test(pin.sha256)) problems.push(`archives.${platform}.sha256 is not a SHA-256.`);
  }
  for (const [platform, sha] of Object.entries(pins.core)) {
    if (!SHA256.test(sha)) problems.push(`core.${platform} is not a SHA-256.`);
  }
  return problems;
}

/** Differences between the release index and the pins; empty when they agree. */
export function compareIndexToPins(index: HutchIndex, pins: ElectrobunPins): string[] {
  const problems: string[] = [];
  if (index.product?.version !== pins.electrobunVersion) {
    problems.push(`Index is for Electrobun ${index.product?.version ?? "?"}, pinned ${pins.electrobunVersion}.`);
  }
  if (index.hutch?.version !== pins.hutchVersion) {
    problems.push(`Index names Hutch ${index.hutch?.version ?? "?"}, pinned ${pins.hutchVersion}.`);
  }
  for (const [platform, pin] of Object.entries(pins.archives)) {
    const archive = index.platforms?.[platform]?.archive;
    if (!archive) {
      problems.push(`Index has no Hutch archive for ${platform}.`);
      continue;
    }
    if (archive.sha256 !== pin.sha256) problems.push(`Hutch archive ${platform}: SHA-256 ${archive.sha256 ?? "?"} differs from the pin ${pin.sha256}.`);
    if (archive.size !== pin.size) problems.push(`Hutch archive ${platform}: size ${archive.size ?? "?"} differs from the pin ${pin.size}.`);
    const expectedUrl = `https://github.com/blackboardsh/electrobun/releases/download/v${pins.electrobunVersion}/electrobun-hutch-${platform}.tar.gz`;
    if (archive.url !== expectedUrl) problems.push(`Hutch archive ${platform}: URL ${archive.url ?? "?"} is not the release asset ${expectedUrl}.`);
  }
  return problems;
}

export function hutchHome(env: Record<string, string | undefined> = process.env): string {
  return env.HUTCH_HOME || env.DASH_HOME || join(homedir(), ".hutch");
}

export function cacheManifestPath(version: string, platformKey: string, env: Record<string, string | undefined> = process.env): string {
  return join(hutchHome(env), "npm", "electrobun", version, platformKey, ".electrobun-cache.json");
}

/** Compares the archive digest the bootstrap recorded after verifying its download. */
export function compareCacheToPins(manifest: { archiveSha256?: string; electrobunVersion?: string; hutchVersion?: string }, pins: ElectrobunPins, platformKey: string): string[] {
  const pin = pins.archives[platformKey];
  if (!pin) return [`No pin for ${platformKey}.`];
  const problems: string[] = [];
  if (manifest.electrobunVersion !== pins.electrobunVersion) problems.push(`Cached bootstrap is for Electrobun ${manifest.electrobunVersion ?? "?"}, pinned ${pins.electrobunVersion}.`);
  if (manifest.hutchVersion !== pins.hutchVersion) problems.push(`Cached Hutch is ${manifest.hutchVersion ?? "?"}, pinned ${pins.hutchVersion}.`);
  if (manifest.archiveSha256 !== pin.sha256) problems.push(`Cached Hutch archive SHA-256 ${manifest.archiveSha256 ?? "?"} differs from the pin ${pin.sha256}.`);
  return problems;
}

/** The core digest Hutch recorded in `.hutch/dependencies.lock`; a missing pin is reported, not failed. */
export function compareCoreToPins(lock: { objects?: Array<{ type?: string; version?: string; coreSha256?: string }> }, pins: ElectrobunPins, platformKey: string): { problems: string[]; notes: string[] } {
  const core = lock.objects?.find((object) => object.type === "electrobun");
  if (!core?.coreSha256) return { problems: ["dependencies.lock has no Electrobun core entry."], notes: [] };
  const problems: string[] = [];
  if (core.version !== pins.electrobunVersion) problems.push(`Projected Electrobun core is ${core.version ?? "?"}, pinned ${pins.electrobunVersion}.`);
  const pin = pins.core[platformKey];
  if (!pin) return { problems, notes: [`No core pin for ${platformKey} yet; observed ${core.coreSha256}. Add it to electrobun-pins.json.`] };
  if (core.coreSha256 !== pin) problems.push(`Electrobun core ${platformKey}: SHA-256 ${core.coreSha256} differs from the pin ${pin}.`);
  return { problems, notes: [] };
}

function readJson<T>(path: string): T {
  return JSON.parse(readFileSync(path, "utf8")) as T;
}

async function main(mode: string | undefined): Promise<number> {
  if (mode !== "pre" && mode !== "post") {
    console.error("Usage: bun scripts/verify-hutch-pins.ts pre|post");
    return 2;
  }
  const desktopRoot = join(import.meta.dir, "..");
  const pins = readJson<ElectrobunPins>(join(desktopRoot, "electrobun-pins.json"));
  const platformKey = hostPlatformKey();
  const problems: string[] = [];
  const notes: string[] = [];

  const declared = readJson<{ dependencies?: Record<string, string>; devDependencies?: Record<string, string> }>(join(desktopRoot, "package.json"));
  problems.push(...checkPinsAgainstPackage(pins, declared.dependencies?.electrobun ?? declared.devDependencies?.electrobun));

  const manifestPath = cacheManifestPath(pins.electrobunVersion, platformKey);
  if (existsSync(manifestPath)) {
    problems.push(...compareCacheToPins(readJson(manifestPath), pins, platformKey));
  } else if (mode === "post") {
    problems.push(`No Hutch cache for Electrobun ${pins.electrobunVersion} (${platformKey}) at ${manifestPath}.`);
  } else {
    // Nothing downloaded yet: the bootstrap will fetch the archive from the index it finds in the release.
    // Compare that index with the pins first, so a changed release asset never reaches the machine.
    const response = await fetch(pins.indexUrl, { redirect: "follow" });
    if (!response.ok) problems.push(`Could not read ${pins.indexUrl}: HTTP ${response.status}.`);
    else problems.push(...compareIndexToPins((await response.json()) as HutchIndex, pins));
  }

  if (mode === "post") {
    const lockPath = join(desktopRoot, ".hutch", "dependencies.lock");
    if (!existsSync(lockPath)) problems.push(`Missing ${lockPath}; run electrobun sync first.`);
    else {
      const core = compareCoreToPins(readJson(lockPath), pins, platformKey);
      problems.push(...core.problems);
      notes.push(...core.notes);
    }
  }

  for (const note of notes) console.log(`note: ${note}`);
  if (problems.length > 0) {
    for (const problem of problems) console.error(`error: ${problem}`);
    return 1;
  }
  console.log(`Electrobun ${pins.electrobunVersion} / Hutch ${pins.hutchVersion} (${platformKey}) match electrobun-pins.json (${mode}).`);
  return 0;
}

if (import.meta.main) {
  process.exit(await main(process.argv[2]));
}
