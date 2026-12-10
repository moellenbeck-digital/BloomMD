/**
 * Live source hashes for Wiki Bundles.
 *
 * Until now the current hash of a cited source came from a hand-maintained JSON file. Here the
 * hash is read from the source folder itself, so drift is detected without anyone keeping a list.
 *
 * Scanning is read-only: it stats and reads files below one folder the caller names. The folder is
 * chosen by a person (CLI flag, environment variable) and is never an argument an agent can supply.
 * The only writer in this module is `refreshWikiSources`, which changes `sources[].contentHash` in
 * the frontmatter of Wiki pages, and only when the caller asks for it (`write: true`).
 */

import { createHash } from "node:crypto";
import { randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { readFile, realpath, rename, stat, writeFile } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import { parseFrontmatter } from "./frontmatter";
import { isSafeWikiResourceTarget, readWikiBundle, type WikiPage, type WikiSourceCheck, type WikiSourceHashes, type WikiSourceProvenance } from "./wiki";

/**
 * - `present`: a local file inside the source folder; `hash`, `size` and `mtimeMs` are set.
 * - `missing`: a safe local path with no regular file behind it.
 * - `unmonitored`: http(s). Never fetched, never an error.
 * - `unsafe`: not a safe relative path (absolute, `..`, other scheme) or resolves outside the folder.
 */
export type WikiSourceState = "present" | "missing" | "unmonitored" | "unsafe";

export interface WikiSourceEntry {
  state: WikiSourceState;
  hash?: string;
  size?: number;
  mtimeMs?: number;
}

/** The state of all cited sources at one point in time. Keys are `sources[].resource`, sorted. */
export interface WikiSourceSnapshot {
  version: 1;
  sources: Record<string, WikiSourceEntry>;
}

export type WikiSourceChange = "changed" | "added" | "removed";

/** What differs between two snapshots. Every list is sorted, and there are no timestamps. */
export interface WikiSourceDiff {
  changed: string[];
  added: string[];
  removed: string[];
  unchanged: string[];
}

export interface WikiSourceImpact {
  /** One entry per changed source, sorted by resource, with the pages that cite it (sorted). */
  sources: Array<{ resource: string; change: WikiSourceChange; pages: string[] }>;
  /** Union of all affected pages, sorted. */
  pages: string[];
}

/** Everything lint, status, the CLI and the UI need from one live check. */
export interface WikiLiveSources {
  snapshot: WikiSourceSnapshot;
  /** Current hash per present source, keyed by resource. */
  sourceHashes: WikiSourceHashes;
  missing: string[];
  unmonitored: string[];
  unsafe: string[];
}

/** Keeps the previous snapshot between calls of a long-running process, so unchanged files are not rehashed. */
export interface WikiSourceCache {
  snapshot: WikiSourceSnapshot | null;
  /** Folder the snapshot was read from; a snapshot of another folder is never reused. */
  dir?: string;
}

export const createWikiSourceCache = (): WikiSourceCache => ({ snapshot: null });

const HTTP = /^https?:\/\//i;

/** Plain code-unit order, so the result does not depend on the locale of the machine. */
const byCodeUnit = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

export function isWikiSourceUnmonitored(resource: string): boolean {
  return HTTP.test(resource.trim());
}

/** Unique, sorted file resources of every source the given pages cite. Text descriptions (`source:`) are no files and left out. */
export function collectWikiSourceResources(pages: ReadonlyArray<Pick<WikiPage, "sources">>): string[] {
  return [...new Set(pages.flatMap((page) => page.sources.filter((source) => !source.text).map((source) => source.resource)))].sort(byCodeUnit);
}

/** Source resource → pages citing it. Both lists are sorted. */
export function buildWikiSourcePageIndex(pages: ReadonlyArray<Pick<WikiPage, "path" | "sources">>): Map<string, string[]> {
  const index = new Map<string, Set<string>>();
  for (const page of pages) {
    for (const source of page.sources) {
      if (source.text) continue;
      const cited = index.get(source.resource) ?? new Set<string>();
      cited.add(page.path);
      index.set(source.resource, cited);
    }
  }
  return new Map([...index.entries()].sort(([a], [b]) => byCodeUnit(a, b)).map(([resource, cited]) => [resource, [...cited].sort(byCodeUnit)]));
}

/**
 * Resolves a source resource to a file below `sourcesDir`.
 *
 * Containment is checked on the resolved path, and again on the real path so that a symlink inside
 * the folder cannot lead out of it. Returns null for anything that is not a safe local path.
 */
async function resolveSourceFile(sourcesDir: string, resource: string): Promise<{ absolute: string } | { missing: true } | null> {
  if (!isSafeWikiResourceTarget(resource) || isWikiSourceUnmonitored(resource)) return null;
  const root = resolve(sourcesDir);
  const absolute = resolve(root, resource);
  if (absolute === root || !absolute.startsWith(`${root}${sep}`)) return null;
  let real: string;
  try {
    real = await realpath(absolute);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    // ENOENT: the file is gone. ENOTDIR: a path segment became a file. Both mean "not there".
    if (code === "ENOENT" || code === "ENOTDIR") return { missing: true };
    throw error;
  }
  const realRoot = await realpath(root);
  if (!real.startsWith(`${realRoot}${sep}`)) return null;
  return { absolute: real };
}

/** Streams the raw bytes, so a large binary is neither decoded nor held in memory. */
function hashFile(path: string): Promise<string> {
  return new Promise((resolveHash, reject) => {
    const hash = createHash("sha256");
    createReadStream(path)
      .on("error", reject)
      .on("data", (chunk) => hash.update(chunk))
      .on("end", () => resolveHash(`sha256:${hash.digest("hex")}`));
  });
}

/**
 * Reads the current state of the given sources from `sourcesDir`.
 *
 * A source whose size and modification time equal those in `previous` keeps its previous hash and
 * is not read again. Everything else is hashed from its raw bytes — exactly what `contentHash`
 * records for valid UTF-8 text, and the only meaningful hash for binary files.
 */
export async function scanWikiSources(
  sourcesDir: string,
  resources: readonly string[],
  previous: WikiSourceSnapshot | null = null,
): Promise<WikiSourceSnapshot> {
  const sources: Record<string, WikiSourceEntry> = {};
  for (const resource of [...new Set(resources)].sort(byCodeUnit)) {
    if (isWikiSourceUnmonitored(resource)) {
      sources[resource] = { state: "unmonitored" };
      continue;
    }
    const resolved = await resolveSourceFile(sourcesDir, resource);
    if (!resolved) {
      sources[resource] = { state: "unsafe" };
      continue;
    }
    if ("missing" in resolved) {
      sources[resource] = { state: "missing" };
      continue;
    }
    const info = await stat(resolved.absolute).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
    if (!info || !info.isFile()) {
      sources[resource] = { state: "missing" };
      continue;
    }
    const before = previous?.sources[resource];
    if (before?.state === "present" && before.hash && before.size === info.size && before.mtimeMs === info.mtimeMs) {
      sources[resource] = before;
      continue;
    }
    sources[resource] = { state: "present", hash: await hashFile(resolved.absolute), size: info.size, mtimeMs: info.mtimeMs };
  }
  return { version: 1, sources };
}

/**
 * Compares two snapshots. Only `present` sources take part: http and unsafe sources are not
 * watched, and a source that is `missing` counts as removed if it was present before.
 */
export function compareWikiSources(previous: WikiSourceSnapshot | null, current: WikiSourceSnapshot): WikiSourceDiff {
  const before = (resource: string) => (previous?.sources[resource]?.state === "present" ? previous.sources[resource] : undefined);
  const diff: WikiSourceDiff = { changed: [], added: [], removed: [], unchanged: [] };
  for (const resource of Object.keys(current.sources).sort(byCodeUnit)) {
    const now = current.sources[resource]!;
    const was = before(resource);
    if (now.state === "present") {
      if (!was) diff.added.push(resource);
      else if (was.hash !== now.hash) diff.changed.push(resource);
      else diff.unchanged.push(resource);
    } else if (was) {
      diff.removed.push(resource);
    }
  }
  // A source that dropped out of the snapshot altogether (no page cites it any more) is also gone.
  for (const resource of Object.keys(previous?.sources ?? {}).sort(byCodeUnit)) {
    if (before(resource) && !(resource in current.sources)) diff.removed.push(resource);
  }
  diff.removed.sort(byCodeUnit);
  return diff;
}

/** Maps a diff to the pages that cite a changed source. Pages that cite only unchanged sources are not touched. */
export function affectedWikiPages(pages: ReadonlyArray<Pick<WikiPage, "path" | "sources">>, diff: WikiSourceDiff): WikiSourceImpact {
  const index = buildWikiSourcePageIndex(pages);
  const entries: WikiSourceImpact["sources"] = [
    ...diff.changed.map((resource) => ({ resource, change: "changed" as const })),
    ...diff.added.map((resource) => ({ resource, change: "added" as const })),
    ...diff.removed.map((resource) => ({ resource, change: "removed" as const })),
  ]
    .sort((a, b) => byCodeUnit(a.resource, b.resource))
    .map((entry) => ({ ...entry, pages: index.get(entry.resource) ?? [] }));
  return { sources: entries, pages: [...new Set(entries.flatMap((entry) => entry.pages))].sort(byCodeUnit) };
}

/** Flattens a snapshot into what lint and status take. */
export function liveWikiSourcesFrom(snapshot: WikiSourceSnapshot): WikiLiveSources {
  const live: WikiLiveSources = { snapshot, sourceHashes: {}, missing: [], unmonitored: [], unsafe: [] };
  for (const [resource, entry] of Object.entries(snapshot.sources)) {
    if (entry.state === "present" && entry.hash) live.sourceHashes[resource] = entry.hash;
    else if (entry.state === "missing") live.missing.push(resource);
    else if (entry.state === "unmonitored") live.unmonitored.push(resource);
    else if (entry.state === "unsafe") live.unsafe.push(resource);
  }
  return live;
}

export const wikiSourceCheckOf = (live: WikiLiveSources): WikiSourceCheck => ({ missingSources: live.missing, unmonitoredSources: live.unmonitored });

/**
 * One live check of all sources the pages cite. Pass a cache (or the previous snapshot) to keep
 * unchanged files from being hashed again.
 */
export async function readLiveWikiSources(
  sourcesDir: string,
  pages: ReadonlyArray<Pick<WikiPage, "sources">>,
  previous: WikiSourceSnapshot | WikiSourceCache | null = null,
): Promise<WikiLiveSources> {
  const dir = resolve(sourcesDir);
  const cache = previous && "snapshot" in previous ? previous : null;
  const base = cache ? (cache.dir === dir ? cache.snapshot : null) : (previous as WikiSourceSnapshot | null);
  const snapshot = await scanWikiSources(sourcesDir, collectWikiSourceResources(pages), base);
  if (cache) {
    cache.snapshot = snapshot;
    cache.dir = dir;
  }
  return liveWikiSourcesFrom(snapshot);
}

/** How a single citation stands against the live check; what the UI shows as "Quelle geändert" / "Quelle fehlt". */
export type WikiCitationSourceState = "ok" | "changed" | "missing" | "unmonitored" | "unverified" | "no-hash";

export function citationSourceState(source: Pick<WikiSourceProvenance, "resource" | "id" | "contentHash" | "text">, live: WikiLiveSources): WikiCitationSourceState {
  if (source.text) return "unmonitored";
  if (live.missing.includes(source.resource)) return "missing";
  if (live.unmonitored.includes(source.resource)) return "unmonitored";
  const current = live.sourceHashes[source.resource];
  if (!current) return "unverified";
  if (!source.contentHash) return "no-hash";
  return current === source.contentHash ? "ok" : "changed";
}

/** Serialises a snapshot for the `--state` file: present sources only, keys sorted. */
export function serializeWikiSourceSnapshot(snapshot: WikiSourceSnapshot): string {
  const present = Object.fromEntries(Object.entries(snapshot.sources).filter(([, entry]) => entry.state === "present"));
  return `${JSON.stringify({ version: 1, sources: present }, null, 2)}\n`;
}

/** Parses a `--state` file. Throws on anything that is not a snapshot this module wrote. */
export function parseWikiSourceSnapshot(text: string): WikiSourceSnapshot {
  const fail = (): never => {
    throw new Error("Ungültige Zustandsdatei: erwartet {\"version\":1,\"sources\":{…}}.");
  };
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return fail();
  }
  if (!raw || typeof raw !== "object" || (raw as { version?: unknown }).version !== 1) return fail();
  const entries = (raw as { sources?: unknown }).sources;
  if (!entries || typeof entries !== "object" || Array.isArray(entries)) return fail();
  const sources: Record<string, WikiSourceEntry> = {};
  for (const [resource, entry] of Object.entries(entries as Record<string, unknown>).sort(([a], [b]) => byCodeUnit(a, b))) {
    const value = entry as Partial<WikiSourceEntry> | null;
    if (!value || value.state !== "present" || typeof value.hash !== "string" || typeof value.size !== "number" || typeof value.mtimeMs !== "number") return fail();
    sources[resource] = { state: "present", hash: value.hash, size: value.size, mtimeMs: value.mtimeMs };
  }
  return { version: 1, sources };
}

/**
 * Plain-text list of `<resource>: <hash>` pairs as `status` and `lint` read them from a hash file.
 * Keys are sorted, so the same sources always give the same bytes.
 */
export function serializeWikiSourceHashes(hashes: WikiSourceHashes): string {
  const sorted = Object.fromEntries(Object.entries(hashes).sort(([a], [b]) => byCodeUnit(a, b)));
  return `${JSON.stringify(sorted, null, 2)}\n`;
}

// ---------------------------------------------------------------------------------------------
// Refresh: write the live hash of every cited source into `sources[].contentHash`.
// ---------------------------------------------------------------------------------------------

/**
 * - `added`: the citation had no `contentHash`; the current hash is set.
 * - `changed`: the citation had another hash (`oldHash`); it is replaced by `newHash`.
 * - `skipped`: nothing is set or removed; `reason` says why.
 */
export type WikiSourceRefreshAction = "added" | "changed" | "skipped";

export interface WikiSourceRefreshEntry {
  page: string;
  /** `sources[].id` of the citation (falls back to the resource). */
  source: string;
  resource: string;
  action: WikiSourceRefreshAction;
  oldHash?: string;
  newHash?: string;
  reason?: string;
}

export interface WikiSourceRefreshPlan {
  /** One entry per citation that is added, changed or skipped. Sorted by page, then by position in the page. */
  entries: WikiSourceRefreshEntry[];
  /** Citations whose `contentHash` already equals the live hash. */
  unchanged: number;
  /** The complete new text of every page that changes. Pages without a change are not in the list. */
  pages: Array<{ path: string; before: string; after: string }>;
}

export interface WikiSourceRefreshResult {
  plan: WikiSourceRefreshPlan;
  live: WikiLiveSources;
  /** Paths of the pages that were written; empty unless `write` was set. */
  written: string[];
}

const FRONTMATTER_BLOCK = /^﻿?---[ \t]*\r?\n([\s\S]*?)\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/;
const asText = (value: unknown): string | null => (typeof value === "string" && value.trim() ? value.trim() : null);

const SKIP_REASON: Record<Exclude<WikiSourceState, "present">, string> = {
  missing: "Quelldatei fehlt im Quellordner",
  unmonitored: "http(s)-Quelle wird nicht beobachtet",
  unsafe: "Pfad nicht zulässig (absolut, „..“, anderes Schema oder außerhalb des Quellordners)",
};

/**
 * Sets `contentHash` on the given items of the block-style `sources:` list by editing single lines.
 * Every other byte of the page stays as it is: other fields, their order, comments, quoting, line
 * endings and the text below the frontmatter. Returns null when the list is written in a way that
 * cannot be edited line by line (flow style, an unexpected layout); the caller then skips the page.
 */
function patchSourceHashes(raw: string, hashes: ReadonlyMap<number, string>, itemCount: number): string | null {
  const match = raw.match(FRONTMATTER_BLOCK);
  if (!match) return null;
  const yaml = match[1] ?? "";
  const yamlStart = match[0].indexOf("\n") + 1;
  // Alternating line / separator, so each line keeps its own line ending.
  const parts = yaml.split(/(\r?\n)/);
  const lines: string[] = [];
  const endings: string[] = [];
  for (let index = 0; index < parts.length; index += 2) {
    lines.push(parts[index] ?? "");
    endings.push(parts[index + 1] ?? "");
  }
  const header = lines.findIndex((line) => /^sources[ \t]*:[ \t]*(?:#.*)?$/.test(line));
  if (header < 0) return null;

  // The list ends at the next line that is neither indented, blank, a comment nor a list item.
  let end = header + 1;
  while (end < lines.length) {
    const line = lines[end]!;
    if (line.trim() !== "" && !/^\s/.test(line) && !line.startsWith("-") && !line.startsWith("#")) break;
    end += 1;
  }
  const starts: number[] = [];
  let listIndent: number | null = null;
  for (let index = header + 1; index < end; index += 1) {
    const item = lines[index]!.match(/^( *)-(?: |$)/);
    if (!item) continue;
    listIndent ??= item[1]!.length;
    if (item[1]!.length === listIndent) starts.push(index);
  }
  if (starts.length !== itemCount) return null;

  const insertions: Array<{ at: number; line: string; ending: string }> = [];
  for (const [position, hash] of [...hashes.entries()].sort(([a], [b]) => a - b)) {
    const first = starts[position]!;
    const last = (starts[position + 1] ?? end) - 1;
    const lead = lines[first]!.match(/^( *-)( *)(.*)$/)!;
    if (lead[3]!.startsWith("{") || lead[3]!.startsWith("[")) return null;
    let keyIndent = lead[1]!.length + lead[2]!.length;
    if (lead[3] === "") {
      const next = lines.slice(first + 1, last + 1).find((line) => line.trim() !== "" && !line.trim().startsWith("#"));
      if (!next) return null;
      keyIndent = next.length - next.trimStart().length;
    }
    let target = -1;
    for (let index = first; index <= last; index += 1) {
      const line = lines[index]!;
      const prefix = line.slice(0, keyIndent);
      const rest = line.slice(keyIndent);
      const keyed = index === first && lead[3] !== "" ? /^ *- *$/.test(prefix) : /^ *$/.test(prefix) && prefix.length === keyIndent;
      if (keyed && /^contentHash[ \t]*:/.test(rest)) {
        target = index;
        break;
      }
    }
    if (target >= 0) {
      const line = lines[target]!;
      const prefix = line.slice(0, keyIndent);
      const value = line.slice(keyIndent).match(/^contentHash([ \t]*:[ \t]*)("[^"]*"|'[^']*'|[^#\s][^#]*?)?([ \t]+#.*)?[ \t]*$/);
      if (!value) return null;
      // Keep the quoting and a trailing comment of the line; only the hash itself is replaced.
      const quote = value[2]?.startsWith('"') ? '"' : value[2]?.startsWith("'") ? "'" : "";
      const separator = /[ \t]$/.test(value[1]!) ? value[1]! : `${value[1]} `;
      lines[target] = `${prefix}contentHash${separator}${quote}${hash}${quote}${value[3] ?? ""}`;
    } else {
      let after = last;
      while (after > first && lines[after]!.trim() === "") after -= 1;
      insertions.push({ at: after, line: `${" ".repeat(keyIndent)}contentHash: ${hash}`, ending: endings[after] || endings.find((value) => value) || "\n" });
    }
  }
  // Insert from the bottom, so earlier indexes stay valid.
  for (const insertion of insertions.sort((a, b) => b.at - a.at)) {
    const ending = endings[insertion.at] || insertion.ending;
    if (!endings[insertion.at]) endings[insertion.at] = ending;
    lines.splice(insertion.at + 1, 0, insertion.line);
    endings.splice(insertion.at + 1, 0, endings[insertion.at + 1] === undefined ? "" : ending);
  }
  // The last line of the block has no separator of its own: the one after the block belongs to the page.
  const rebuilt = lines.map((line, index) => `${line}${index < lines.length - 1 ? endings[index] || "\n" : ""}`).join("");
  return `${raw.slice(0, yamlStart)}${rebuilt}${raw.slice(yamlStart + yaml.length)}`;
}

/**
 * What a refresh would change. Pure: it reads nothing from disk. Uses the hashes of `live`, the
 * same ones `status` and `lint` compare with, so there is no second hash logic.
 *
 * A page is only given a new text when the result parses to exactly the old frontmatter plus the
 * new `contentHash` values and the same body; otherwise its citations are reported as skipped.
 */
export function planWikiSourceRefresh(pages: ReadonlyArray<WikiPage>, live: WikiLiveSources): WikiSourceRefreshPlan {
  const plan: WikiSourceRefreshPlan = { entries: [], unchanged: 0, pages: [] };
  for (const page of [...pages].sort((a, b) => byCodeUnit(a.path, b.path))) {
    const list = page.frontmatter.sources;
    if (!Array.isArray(list)) {
      // Learnings name their origin in the text field `source`; there is no place for a hash.
      for (const source of page.sources) {
        plan.entries.push({ page: page.path, source: source.id, resource: source.resource, action: "skipped", reason: "Quelle steht im Feld `source` (Text), dort gibt es kein contentHash" });
      }
      continue;
    }
    const pending: WikiSourceRefreshEntry[] = [];
    const hashes = new Map<number, string>();
    list.forEach((item, position) => {
      if (!item || typeof item !== "object" || Array.isArray(item)) return;
      const entry = item as Record<string, unknown>;
      const resource = asText(entry.resource) ?? asText(entry.id);
      if (!resource) return;
      const source = asText(entry.id) ?? resource;
      const state = live.snapshot.sources[resource];
      if (!state || state.state !== "present" || !state.hash) {
        pending.push({ page: page.path, source, resource, action: "skipped", reason: SKIP_REASON[state && state.state !== "present" ? state.state : "missing"] });
        return;
      }
      const oldHash = asText(entry.contentHash);
      if (oldHash === state.hash) {
        plan.unchanged += 1;
        return;
      }
      hashes.set(position, state.hash);
      pending.push(oldHash
        ? { page: page.path, source, resource, action: "changed", oldHash, newHash: state.hash }
        : { page: page.path, source, resource, action: "added", newHash: state.hash });
    });

    if (hashes.size > 0) {
      const after = patchSourceHashes(page.raw, hashes, list.length);
      if (after === null || !refreshKeepsPage(page, after, hashes)) {
        for (const entry of pending) {
          if (entry.action === "skipped") continue;
          entry.reason = "Frontmatter lässt sich nicht zeilenweise ändern, Seite bleibt unverändert";
          entry.action = "skipped";
          delete entry.oldHash;
          delete entry.newHash;
        }
      } else {
        plan.pages.push({ path: page.path, before: page.raw, after });
      }
    }
    plan.entries.push(...pending);
  }
  return plan;
}

/** True when `after` is `page` with exactly the given `sources[].contentHash` values set and nothing else different. */
function refreshKeepsPage(page: WikiPage, after: string, hashes: ReadonlyMap<number, string>): boolean {
  try {
    const next = parseFrontmatter(after);
    if (next.content !== parseFrontmatter(page.raw).content) return false;
    const expected = structuredClone(page.frontmatter) as Record<string, unknown>;
    const list = expected.sources as Array<Record<string, unknown>>;
    for (const [position, hash] of hashes) list[position]!.contentHash = hash;
    return JSON.stringify(next.data) === JSON.stringify(expected);
  } catch {
    return false;
  }
}

async function writeFileAtomic(path: string, content: string): Promise<void> {
  const temporary = `${path}.tmp-${randomUUID()}`;
  await writeFile(temporary, content, "utf8");
  await rename(temporary, path);
}

/**
 * Reads the bundle and the source folder and works out which `contentHash` values to add or replace.
 * Without `write` nothing is written. With `write` the changed pages are written, and only those:
 * a page that needs no change is not touched, so its modification time stays.
 */
export async function refreshWikiSources(bundleDir: string, sourcesDir: string, options: { write?: boolean } = {}): Promise<WikiSourceRefreshResult> {
  const bundle = await readWikiBundle(bundleDir);
  const live = await readLiveWikiSources(sourcesDir, bundle.pages);
  const plan = planWikiSourceRefresh(bundle.pages, live);
  const written: string[] = [];
  if (options.write && plan.pages.length > 0) {
    const root = resolve(bundleDir);
    const targets = plan.pages.map((changed) => ({ ...changed, absolute: join(root, changed.path) }));
    // Check every page first, so a page edited since the scan does not end in a half-written run.
    for (const target of targets) {
      if ((await readFile(target.absolute, "utf8")) !== target.before) throw new Error(`Seite hat sich seit dem Einlesen geändert, nichts geschrieben: ${target.path}`);
    }
    for (const target of targets) {
      await writeFileAtomic(target.absolute, target.after);
      written.push(target.path);
    }
  }
  return { plan, live, written };
}
