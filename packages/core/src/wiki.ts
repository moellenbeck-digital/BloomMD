import { createHash, randomUUID } from "node:crypto";
import { readFile, readdir, mkdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, posix, relative, resolve, sep } from "node:path";
import { maskCode } from "./code-mask";
import { parseFrontmatter, patchFrontmatterBlock, stringifyFrontmatter } from "./frontmatter";
import type { ReadBoundary } from "./read-boundary";
import { isInternalWikiPath, normalizeWikiPath, restrictWikiBundle, type WikiBoundaryOptions } from "./wiki-boundary";
import { hashWikiBody, setWikiUpdated } from "./wiki-verification";

export { hashWikiBody };

export const WIKI_BUNDLE_VERSION = "0.2";
/** Versions BloomMD reads: bundles of earlier BloomMD versions, and v0.3 bundles of other tools (BloomMD itself writes `WIKI_BUNDLE_VERSION`). */
export const SUPPORTED_OKF_VERSIONS = ["0.1", "0.2", "0.3"] as const;
/** The first OKF version in which a `.md` file without `type` is no page (#1507). */
const TYPELESS_NO_PAGE_FROM = "0.3";
const MAX_PAGE_BYTES = 2_000_000;

export type WikiIssueCode =
  | "missing-reserved-file"
  | "missing-type"
  | "invalid-frontmatter"
  | "duplicate-id"
  | "unsafe-resource"
  | "broken-link"
  | "missing-source-hash"
  | "missing-source"
  | "stale-source"
  | "unindexed-page"
  | "expired-page"
  | "outdated-verification"
  | "invalid-status"
  | "unknown-okf-version";

/** OKF lifecycle status. Without one a page is `stable`; an unknown word is reported by lint, see `pageStatusOf`. */
export type WikiPageStatus = "draft" | "stable" | "deprecated";
const WIKI_PAGE_STATUSES: readonly WikiPageStatus[] = ["draft", "stable", "deprecated"];

/** Words other wiki tools write by default; accepted on normal pages (not on learnings) and mapped to the OKF lifecycle. */
const WIKI_STATUS_ALIASES: Readonly<Record<string, WikiPageStatus>> = { active: "stable" };

/**
 * Pages of `type: learning` (docs/LEARNINGS.md) use their own status words, each mapped to the
 * OKF lifecycle: neu and unbestätigt = draft, bestätigt = stable, veraltet, ersetzt and verworfen = deprecated.
 */
const LEARNING_PAGE_TYPE = "learning";
const LEARNING_STATUS_LIFECYCLE: Readonly<Record<string, WikiPageStatus>> = {
  neu: "draft",
  "bestätigt": "stable",
  veraltet: "deprecated",
  ersetzt: "deprecated",
  "unbestätigt": "draft",
  verworfen: "deprecated",
};

const isLearning = (type: string | null): boolean => type?.toLowerCase() === LEARNING_PAGE_TYPE;

/** The lifecycle of a status word on a page of this type; null when the word is not allowed there. */
function lifecycleOf(type: string | null, rawStatus: string | null): WikiPageStatus | null {
  if (isLearning(type)) {
    return rawStatus && Object.hasOwn(LEARNING_STATUS_LIFECYCLE, rawStatus) ? LEARNING_STATUS_LIFECYCLE[rawStatus]! : null;
  }
  if (WIKI_PAGE_STATUSES.includes(rawStatus as WikiPageStatus)) return rawStatus as WikiPageStatus;
  return rawStatus && Object.hasOwn(WIKI_STATUS_ALIASES, rawStatus) ? WIKI_STATUS_ALIASES[rawStatus]! : null;
}

/**
 * The status a page counts with. Where its word is not allowed (lint reports that), an OKF word still means what it says,
 * and BloomMD's own card words (`bestätigt`, …) stay `stable` on pages that are no learning, as cards use them there.
 * Any other word is unknown: never `stable` (OKF v0.3 §5.4), so it counts as `draft`.
 */
function pageStatusOf(type: string | null, rawStatus: string | null): WikiPageStatus {
  if (!rawStatus) return "stable";
  const known = lifecycleOf(type, rawStatus) ?? WIKI_PAGE_STATUSES.find((status) => status === rawStatus);
  return known ?? (Object.hasOwn(LEARNING_STATUS_LIFECYCLE, rawStatus.toLowerCase()) ? "stable" : "draft");
}

/**
 * How much a consumer can rely on a page.
 *
 * Derived, never stored: a human or agent signing off in `verified` outranks the `generated`
 * record, and a page that declares neither is unattributed. A sign-off only holds for the text that
 * was reviewed: when the newest `verified` entry no longer matches the page, the tier is `outdated`.
 */
export type WikiTrustTier = "verified" | "outdated" | "generated" | "unattributed";

export const WIKI_TRUST_TIERS: readonly WikiTrustTier[] = ["verified", "outdated", "generated", "unattributed"];

export interface WikiActorEvent {
  by: string;
  at: string;
  /** `sha256:…` of the page text without frontmatter at the time of the sign-off; absent on legacy entries. */
  contentHash?: string;
}

export interface WikiSourceProvenance {
  /** OKF v0.2 requires a resource per source. v0.1 bundles fall back to their `id`. */
  resource: string;
  id: string;
  /** BloomMD extension: enables deterministic drift detection against the raw source. */
  contentHash?: string;
  title?: string;
  author?: string;
  usageCount?: number;
  lastModified?: string;
  retrievedAt?: string;
  /**
   * The source is a plain description from the frontmatter field `source` (ticket, run, experiment),
   * not a file: it counts as citation but is never scanned, hashed or reported as missing.
   */
  text?: true;
}

export interface WikiUsageWindow {
  from?: string;
  to?: string;
}

export interface WikiPage {
  path: string;
  title: string;
  frontmatter: Record<string, unknown>;
  content: string;
  raw: string;
  contentHash: string;
  sources: WikiSourceProvenance[];
  /** OKF v0.2 trust signals. All optional — a bundle without them stays conformant. */
  type: string | null;
  description: string | null;
  status: WikiPageStatus;
  rawStatus: string | null;
  /** The page that replaces this one (OKF v0.3 §5.4): a path in the bundle, or a URI. null when absent or outside the bundle. */
  supersededBy: string | null;
  generated: WikiActorEvent | null;
  verified: WikiActorEvent[];
  staleAfter: string | null;
  usageWindow: WikiUsageWindow | null;
  trustTier: WikiTrustTier;
}

export interface WikiBundle {
  rootDir: string;
  pages: WikiPage[];
  index: string | null;
  log: string | null;
}

/** A page whose YAML frontmatter cannot be parsed; `message` names the error kind, never file content. */
export interface WikiUnreadablePage {
  path: string;
  message: string;
}

export interface WikiLintIssue {
  code: WikiIssueCode;
  path: string;
  message: string;
  relatedPath?: string;
}

export interface WikiSourceHashes {
  [sourceId: string]: string;
}

export interface WikiStatus {
  okfVersion: string | null;
  pageCount: number;
  sourceCount: number;
  staleSourceCount: number;
  /** Sources that are cited with a `contentHash` but have no current hash (`missing-source-hash`). */
  missingSourceCount: number;
  /** Cited local sources whose file no longer exists (`missing-source`); needs a live source check. */
  missingSourceFileCount: number;
  /** Cited sources that are deliberately not watched (http/https); needs a live source check. */
  unmonitoredSourceCount: number;
  unindexedPageCount: number;
  pendingPageCount: number;
  /** OKF v0.2 lifecycle and trust rollup, so an agent can ask "what may I rely on?" */
  statusCounts: Record<WikiPageStatus, number>;
  trustCounts: Record<WikiTrustTier, number>;
  expiredPageCount: number;
  issues: WikiLintIssue[];
}

export type WikiResourceKind = "web" | "image" | "video" | "audio" | "pdf" | "file" | "wiki";

export interface WikiResourceReference {
  kind: WikiResourceKind;
  target: string;
  label: string;
  alt?: string;
  title?: string;
  safe: boolean;
}

export interface WikiChange {
  path: string;
  content: string;
  reason: string;
  sourceIds?: string[];
}

export interface WikiProposalChange extends WikiChange {
  beforeHash: string | null;
  afterHash: string;
}

export interface WikiProposal {
  version: 1;
  id: string;
  createdAt: string;
  changes: WikiProposalChange[];
  approvedAt?: string;
  approvedBy?: string;
}

export interface WikiDiff {
  path: string;
  beforeHash: string | null;
  afterHash: string;
  text: string;
}

export { normalizeWikiPath };
const normalizedPath = normalizeWikiPath;

export function assertSafeMarkdownPath(path: string): string {
  const normalized = normalizedPath(path);
  if (!normalized || normalized.startsWith("/") || /^[A-Za-z]:\//.test(normalized)) {
    throw new Error(`Wiki path must be relative: ${path}`);
  }
  const parts = normalized.split("/");
  if (parts.some((part) => !part || part === "..")) throw new Error(`Unsafe wiki path: ${path}`);
  if (!normalized.toLowerCase().endsWith(".md")) throw new Error(`Wiki path must be Markdown: ${path}`);
  return normalized;
}

function absoluteWikiPath(rootDir: string, path: string): string {
  const safePath = assertSafeMarkdownPath(path);
  const root = resolve(rootDir);
  const absolute = resolve(root, safePath);
  if (absolute !== root && !absolute.startsWith(`${root}${sep}`)) throw new Error(`Wiki path escapes bundle: ${path}`);
  return absolute;
}

export function hashWikiContent(content: string): string {
  return `sha256:${createHash("sha256").update(content, "utf8").digest("hex")}`;
}

/**
 * The same hash over raw bytes. For valid UTF-8 text this equals `hashWikiContent` of the decoded
 * string; for binary sources it is the only correct form, because decoding would alter the bytes.
 */
export function hashWikiBytes(bytes: Uint8Array): string {
  return `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
}

function titleFromPath(path: string, frontmatter: Record<string, unknown>): string {
  if (typeof frontmatter.title === "string" && frontmatter.title.trim()) return frontmatter.title.trim();
  return path.split("/").pop()?.replace(/\.md$/i, "") || path;
}

const str = (value: unknown): string | null =>
  typeof value === "string" && value.trim() ? value.trim() : null;

/**
 * OKF v0.2 §11 requires graceful degradation: a source entry that only carries `resource` is
 * valid, and BloomMD's `contentHash` extension is what additionally enables drift detection.
 * v0.1 bundles identified sources by `id` alone, so that still resolves to a resource.
 */
function parseSources(value: unknown): WikiSourceProvenance[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry) => {
    if (!entry || typeof entry !== "object") return [];
    const source = entry as Record<string, unknown>;
    const resource = str(source.resource) ?? str(source.id);
    if (!resource) return [];
    const usageCount = typeof source.usage_count === "number" ? source.usage_count : undefined;
    return [{
      resource,
      id: str(source.id) ?? resource,
      ...(str(source.contentHash) ? { contentHash: str(source.contentHash)! } : {}),
      ...(str(source.title) ? { title: str(source.title)! } : {}),
      ...(str(source.author) ? { author: str(source.author)! } : {}),
      ...(usageCount !== undefined ? { usageCount } : {}),
      ...(str(source.last_modified) ? { lastModified: str(source.last_modified)! } : {}),
      ...(str(source.retrievedAt) ? { retrievedAt: str(source.retrievedAt)! } : {}),
    }];
  });
}

/**
 * Learnings name their origin in the frontmatter field `source` (text or list of texts, see the learning template).
 * It only counts as citation when no `sources:` list is present: `sources:` wins, nothing is merged.
 * The value is both id and resource; it is a plain description (ticket, run), so it is never a watched file.
 */
function parseSourceField(value: unknown): WikiSourceProvenance[] {
  const values = Array.isArray(value) ? value : [value];
  return values.flatMap((entry) => {
    const text = str(entry);
    return text ? [{ id: text, resource: text, text: true as const }] : [];
  });
}

function parseActorEvent(value: unknown): WikiActorEvent | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const event = value as Record<string, unknown>;
  const by = str(event.by);
  const at = str(event.at);
  const contentHash = str(event.content_hash);
  return by && at ? { by, at, ...(contentHash ? { contentHash } : {}) } : null;
}

/** `verified` accepts a single event or a list of them. */
function parseVerified(value: unknown): WikiActorEvent[] {
  if (Array.isArray(value)) return value.flatMap((entry) => parseActorEvent(entry) ?? []);
  const single = parseActorEvent(value);
  return single ? [single] : [];
}

function parseUsageWindow(value: unknown): WikiUsageWindow | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const window = value as Record<string, unknown>;
  const from = str(window.from);
  const to = str(window.to);
  return from || to ? { ...(from ? { from } : {}), ...(to ? { to } : {}) } : null;
}

/**
 * A date without a time (`2026-01-01`), of a sign-off or of `stale_after`, cannot be ordered within its day, so it
 * counts until the end of that day; a full timestamp is taken as it is. null when `at` is not a date at all.
 */
function wikiInstant(at: string): number | null {
  const time = Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(at) ? `${at}T23:59:59.999Z` : at);
  return Number.isFinite(time) ? time : null;
}

/** The newest sign-off: the latest `at`, and among equals (or undated entries) the one written last. */
export function latestWikiVerification(verified: WikiActorEvent[]): WikiActorEvent | null {
  let latest: WikiActorEvent | null = null;
  let latestTime = Number.NEGATIVE_INFINITY;
  for (const event of verified) {
    const time = wikiInstant(event.at) ?? Number.NEGATIVE_INFINITY;
    if (latest === null || time >= latestTime) {
      latest = event;
      latestTime = time;
    }
  }
  return latest;
}

/**
 * Does the newest sign-off still describe this page? With `content_hash` the text must be the one
 * that was reviewed. A legacy entry without a hash holds as long as it is not older than the
 * page's last change: frontmatter `updated` or `generated.at` (OKF v0.3 §5.3), whichever is later. A page with
 * neither keeps it, so nothing is downgraded en masse.
 */
export function isWikiVerificationCurrent(event: WikiActorEvent, content: string, updated: string | null, generatedAt: string | null = null): boolean {
  if (event.contentHash) return event.contentHash === hashWikiBody(content);
  const verifiedAt = wikiInstant(event.at);
  if (verifiedAt === null) return true;
  return [updated, generatedAt].every((changed) => {
    const changedAt = Date.parse(changed ?? "");
    return !Number.isFinite(changedAt) || verifiedAt >= changedAt;
  });
}

function trustTierOf(generated: WikiActorEvent | null, verified: WikiActorEvent[], content: string, updated: string | null): WikiTrustTier {
  const latest = latestWikiVerification(verified);
  if (latest) return isWikiVerificationCurrent(latest, content, updated, generated?.at) ? "verified" : "outdated";
  return generated ? "generated" : "unattributed";
}

/** A page is expired from the instant in `stale_after` on; a value that is no date is never fresh (OKF v0.3 §5.5). */
export function isWikiPageExpired(page: WikiPage, now = new Date()): boolean {
  if (!page.staleAfter) return false;
  const deadline = wikiInstant(page.staleAfter);
  return deadline === null || deadline <= now.getTime();
}

/** `superseded_by` as a path in the bundle: from the bundle root with a leading `/`, else from the folder of the page (OKF v0.3 §6). */
function supersededByOf(path: string, value: string | null): string | null {
  if (!value || /^[a-z][a-z\d+.-]*:/i.test(value)) return value;
  const target = posix.normalize(value.startsWith("/") ? `.${value}` : posix.join(posix.dirname(path), value));
  return target === "." || target === ".." || target.startsWith("../") ? null : target;
}

async function walkMarkdown(rootDir: string, currentDir = rootDir, unreadable?: WikiUnreadablePage[]): Promise<string[]> {
  const entries = await readdir(currentDir, { withFileTypes: true }).catch((error: unknown) => {
    // Lenient: a folder below the root that cannot be listed is reported like a page that cannot be read, with a
    // general message (no operating-system text, no path). The caller decides afterwards whether the actor may see it.
    if (!unreadable || currentDir === rootDir) throw error;
    // The entry sits inside the folder, so its area is the folder itself.
    unreadable.push({ path: `${normalizedPath(relative(rootDir, currentDir))}/(folder)`, message: "Wiki folder could not be read." });
    return [];
  });
  const paths: string[] = [];
  for (const entry of entries) {
    // `lost+found` is the root-only folder of an ext4 volume mounted directly as the bundle.
    if (entry.name.startsWith(".") || entry.name === "node_modules" || entry.name === "lost+found") continue;
    const absolute = join(currentDir, entry.name);
    if (entry.isDirectory()) paths.push(...await walkMarkdown(rootDir, absolute, unreadable));
    else if (entry.isFile() && entry.name.toLowerCase().endsWith(".md")) paths.push(normalizedPath(relative(rootDir, absolute)));
  }
  return paths.sort((a, b) => a.localeCompare(b));
}

/** One line with the kind of YAML error and its position, without the snippet js-yaml adds to `message`. */
function frontmatterErrorMessage(error: unknown): string {
  const yaml = error as { reason?: unknown; mark?: { line?: unknown; column?: unknown } };
  if (typeof yaml.reason === "string") {
    const { line, column } = yaml.mark ?? {};
    const where = typeof line === "number" && typeof column === "number" ? ` (Zeile ${line + 1}, Spalte ${column + 1} im Frontmatter)` : "";
    return `YAML-Frontmatter nicht lesbar: ${yaml.reason.replace(/\s+/g, " ").trim()}${where}`;
  }
  return "YAML-Frontmatter nicht lesbar.";
}

async function readPage(rootDir: string, path: string, unreadable?: WikiUnreadablePage[]): Promise<WikiPage | null> {
  let raw: string;
  try {
    raw = await readFile(absoluteWikiPath(rootDir, path), "utf8");
  } catch (error) {
    if (!unreadable) throw error;
    // Lenient: an operating-system read error is a property of this one page. Its text names the absolute path, so it
    // is replaced by a general message; whether anyone sees the entry is decided by the caller's boundary.
    unreadable.push({ path, message: "Wiki page could not be read." });
    return null;
  }
  if (Buffer.byteLength(raw, "utf8") > MAX_PAGE_BYTES) {
    const message = `Wiki page exceeds ${MAX_PAGE_BYTES} bytes.`;
    if (!unreadable) throw new Error(`Wiki page exceeds ${MAX_PAGE_BYTES} bytes: ${path}`);
    unreadable.push({ path, message });
    return null;
  }
  if (unreadable) {
    try {
      parseFrontmatter(raw);
    } catch (error) {
      unreadable.push({ path, message: frontmatterErrorMessage(error) });
      return null;
    }
  }
  return parseWikiPage(path, raw);
}

function sourcesOf(data: Record<string, unknown>): WikiSourceProvenance[] {
  const listed = parseSources(data.sources);
  return listed.length > 0 ? listed : parseSourceField(data.source);
}

/** Parses Markdown that is not (yet) on disk — e.g. the proposed content of a Wiki proposal — into a page. */
export function parseWikiPage(path: string, raw: string): WikiPage {
  const parsed = parseFrontmatter(raw);
  const data = parsed.data;
  const generated = parseActorEvent(data.generated);
  const verified = parseVerified(data.verified);
  const rawStatus = str(data.status);
  const type = str(data.type);
  return {
    path,
    title: titleFromPath(path, data),
    frontmatter: data,
    content: parsed.content,
    raw,
    contentHash: hashWikiContent(raw),
    sources: sourcesOf(data),
    type,
    description: str(data.description),
    status: pageStatusOf(type, rawStatus),
    rawStatus,
    supersededBy: supersededByOf(path, str(data.superseded_by)),
    generated,
    verified,
    staleAfter: str(data.stale_after),
    usageWindow: parseUsageWindow(data.usage_window),
    trustTier: trustTierOf(generated, verified, parsed.content, str(data.updated)),
  };
}

/**
 * The `okf_version` the bundle declares in its `index.md`. `null` without an index, without a version and for a header
 * that cannot be parsed: such a bundle behaves as before (#1507).
 */
export function declaredWikiVersion(index: string | null): string | null {
  if (index === null) return null;
  try {
    return str(parseFrontmatter(index).data.okf_version);
  } catch {
    return null;
  }
}

/**
 * The files of a bundle that count as pages. From the declared OKF v0.3 on, a `.md` file without `type` (a README.md,
 * say) is no page; in 0.1/0.2 and without a version it stays one. The one place that knows this rule: every read of a
 * bundle (list, search, agent tools, export, status) goes through `readBundle` and thereby through here (#1507).
 */
export function wikiPagesOf<T extends { type: string | null }>(pages: readonly T[], version: string | null): T[] {
  return version === TYPELESS_NO_PAGE_FROM ? pages.filter((page) => page.type) : [...pages];
}

export async function readWikiBundle(rootDir: string): Promise<WikiBundle> {
  return readBundle(rootDir);
}

/** A lenient read of the whole bundle, unfiltered. */
export type WikiBundleRead = WikiBundle & { unreadable: WikiUnreadablePage[] };

/** `read` lets a caller that already read the bundle pass it on, so the pages are not read again (#1374). */
type WikiStatusOptions = WikiBoundaryOptions & { read?: WikiBundleRead };

/**
 * Like `readWikiBundle`, but a page with unparsable YAML frontmatter does not abort the read: it is
 * left out of `pages` and listed in `unreadable`. For callers that report instead of fail (lint).
 */
export async function readWikiBundleLenient(rootDir: string): Promise<WikiBundleRead> {
  const unreadable: WikiUnreadablePage[] = [];
  const bundle = await readBundle(rootDir, unreadable);
  return { ...bundle, unreadable };
}

/**
 * The bundle as one actor may see it. Reads leniently first and filters afterwards, so a broken page in an area the
 * actor may not read neither stops the call nor shows up in its message. A broken page the actor may read still
 * fails the call like the strict read. Without a boundary this is the strict read.
 */
export async function readWikiBundleFor(rootDir: string, boundary?: ReadBoundary): Promise<WikiBundle> {
  if (!boundary) return readWikiBundle(rootDir);
  return visibleWikiBundle(await readWikiBundleLenient(rootDir), boundary);
}

/** The part of a lenient read one actor may see; same rule as `readWikiBundleFor`, without reading again. */
export function visibleWikiBundle(read: WikiBundleRead, boundary: ReadBoundary): WikiBundle {
  const { bundle } = restrictWikiBundle(read, boundary);
  const broken = bundle.unreadable[0];
  if (broken) throw new Error(`Wiki page not readable: ${broken.path}. ${broken.message}`);
  const { unreadable: _unreadable, ...plain } = bundle;
  return plain;
}

async function readBundle(rootDir: string, unreadable?: WikiUnreadablePage[]): Promise<WikiBundle> {
  const root = resolve(rootDir);
  const paths = await walkMarkdown(root, root, unreadable).catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  });
  const [index, log] = await Promise.all([
    readFile(join(root, "index.md"), "utf8").catch(() => null),
    readFile(join(root, "log.md"), "utf8").catch(() => null),
  ]);
  const read = await Promise.all(paths.filter((path) => path !== "index.md" && path !== "log.md").map((path) => readPage(root, path, unreadable)));
  const pages = wikiPagesOf(read.filter((page): page is WikiPage => page !== null), declaredWikiVersion(index));
  unreadable?.sort((a, b) => a.path.localeCompare(b.path));
  return { rootDir: root, pages, index, log };
}

export async function initWikiBundle(rootDir: string, title = "BloomMD Wiki"): Promise<void> {
  const root = resolve(rootDir);
  await mkdir(join(root, "concepts"), { recursive: true });
  await mkdir(join(root, "sources"), { recursive: true });
  const indexPath = join(root, "index.md");
  const logPath = join(root, "log.md");
  // The bundle root index declares the OKF version for every consumer of this directory.
  const index = mergeWikiIndex(null, [], { title });
  const log = stringifyFrontmatter(`# Wiki log\n\n`, {
    type: "log",
    okf_version: WIKI_BUNDLE_VERSION,
  });
  await writeFile(indexPath, await fileExists(indexPath) ? await readFile(indexPath, "utf8") : index, "utf8");
  await writeFile(logPath, await fileExists(logPath) ? await readFile(logPath, "utf8") : log, "utf8");
}

async function fileExists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

export const WIKI_INDEX_BLOCK_START = "<!-- bloommd:index:start -->";
export const WIKI_INDEX_BLOCK_END = "<!-- bloommd:index:end -->";
const WIKI_INDEX_DEFAULT_TITLE = "BloomMD Wiki";
const WIKI_INDEX_EMPTY = "<!-- No Wiki pages yet. -->";

function occurrences(text: string, needle: string): number[] {
  const found: number[] = [];
  for (let at = text.indexOf(needle); at !== -1; at = text.indexOf(needle, at + needle.length)) found.push(at);
  return found;
}

/** First level-1 ATX heading outside fenced code, or null. */
function firstHeadingTitle(body: string): string | null {
  let fence: string | null = null;
  for (const line of body.split(/\r?\n/)) {
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (marker) {
      if (fence === null) fence = marker[0]!;
      else if (marker[0] === fence) fence = null;
      continue;
    }
    if (fence !== null) continue;
    const heading = /^ {0,3}#[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/.exec(line);
    if (heading?.[1]?.trim()) return heading[1].trim();
  }
  return null;
}

/**
 * Merges the generated page list into an existing `index.md`. BloomMD owns only the region between
 * the `bloommd:index` markers; everything else (hand-written text, blocks of other tools) is kept byte-for-byte.
 * An existing frontmatter is patched line by line, not re-serialized: only the value of `updated` is replaced (its quote
 * style stays) and missing required fields (`type`, `title`, `okf_version`) are appended as new lines; comments, order,
 * quotes, indentation and line endings of all other lines stay. Only a frontmatter that cannot be patched safely (the
 * result must parse to the expected data) is rewritten as a whole. Without an existing file a new one is created.
 * Throws when the markers are unbalanced, so the caller never writes a changed file in that case.
 */
export function mergeWikiIndex(existing: string | null, pageLinks: string[], options: { title?: string; updated?: string } = {}): string {
  const eol = existing?.includes("\r\n") ? "\r\n" : "\n";
  const list = pageLinks.length > 0 ? pageLinks.join(eol) : WIKI_INDEX_EMPTY;
  const block = `${WIKI_INDEX_BLOCK_START}${eol}${list}${eol}${WIKI_INDEX_BLOCK_END}`;
  const parsed = existing === null ? { data: {} as Record<string, unknown>, content: "" } : parseFrontmatter(existing);
  const data = { ...parsed.data };
  const body = parsed.content;
  const title = str(data.title) ?? (existing === null ? null : firstHeadingTitle(body)) ?? options.title ?? WIKI_INDEX_DEFAULT_TITLE;

  const starts = occurrences(body, WIKI_INDEX_BLOCK_START);
  const ends = occurrences(body, WIKI_INDEX_BLOCK_END);
  let nextBody: string;
  if (existing === null) {
    nextBody = `# ${title}${eol}${eol}${block}${eol}`;
  } else if (starts.length === 0 && ends.length === 0) {
    const gap = body.length === 0 ? "" : /(?:\r?\n){2}$/.test(body) ? "" : /\r?\n$/.test(body) ? eol : `${eol}${eol}`;
    nextBody = `${body}${gap}${block}${eol}`;
  } else {
    if (starts.length === 0) throw new Error(`index.md: Endmarkierung ${WIKI_INDEX_BLOCK_END} ohne Startmarkierung ${WIKI_INDEX_BLOCK_START}. Die Datei wurde nicht geändert.`);
    if (ends.length === 0) throw new Error(`index.md: Startmarkierung ${WIKI_INDEX_BLOCK_START} ohne Endmarkierung ${WIKI_INDEX_BLOCK_END}. Die Datei wurde nicht geändert.`);
    if (starts.length > 1 || ends.length > 1 || ends[0]! < starts[0]!) {
      throw new Error(`index.md: Die Markierungen ${WIKI_INDEX_BLOCK_START} und ${WIKI_INDEX_BLOCK_END} müssen genau einmal und in dieser Reihenfolge vorkommen. Die Datei wurde nicht geändert.`);
    }
    nextBody = `${body.slice(0, starts[0]!)}${block}${body.slice(ends[0]! + WIKI_INDEX_BLOCK_END.length)}`;
  }

  const fields: Array<[string, string]> = [];
  if (!str(data.type)) fields.push(["type", "index"]);
  if (!str(data.title)) fields.push(["title", title]);
  if (!str(data.okf_version)) fields.push(["okf_version", WIKI_BUNDLE_VERSION]);
  if (options.updated) fields.push(["updated", options.updated]);
  const expected: Record<string, unknown> = { ...data };
  for (const [key, value] of fields) expected[key] = value;
  if (existing === null) return stringifyFrontmatter(nextBody, expected);
  try {
    const head = patchFrontmatterBlock(existing, fields, eol);
    if (JSON.stringify(parseFrontmatter(head).data) === JSON.stringify(expected)) return `${head}${nextBody}`;
  } catch {
    // not patchable line by line: fall back to the whole rewrite below
  }
  return stringifyFrontmatter(nextBody, expected);
}

export async function regenerateWikiIndex(rootDir: string): Promise<string> {
  const bundle = await readWikiBundle(rootDir);
  const links = bundle.pages.map((page) => `- [${page.title}](./${page.path})`);
  // `updated` only changes when the apply changes index.md (#751): compute the result without it first; if that is
  // byte-equal to the existing file, nothing is written. Otherwise (block or missing required fields) `updated` is set.
  const unchanged = mergeWikiIndex(bundle.index, links);
  if (bundle.index !== null && unchanged === bundle.index) return bundle.index;
  const output = mergeWikiIndex(bundle.index, links, { updated: new Date().toISOString() });
  await writeAtomic(join(resolve(rootDir), "index.md"), output);
  return output;
}

export async function appendWikiLog(rootDir: string, entry: { message: string; actor?: string; proposalId?: string }): Promise<void> {
  const root = resolve(rootDir);
  const logPath = join(root, "log.md");
  const existing = await readFile(logPath, "utf8").catch(() => stringifyFrontmatter("# Wiki log\n\n", { type: "log", okf_version: WIKI_BUNDLE_VERSION }));
  const date = new Date().toISOString().slice(0, 10);
  const line = `- ${entry.message}${entry.actor ? ` (actor: ${entry.actor})` : ""}${entry.proposalId ? ` [proposal: ${entry.proposalId}]` : ""}`;
  const next = existing.includes(`## ${date}`) ? existing.replace(`## ${date}`, `## ${date}\n${line}`) : `${existing.trimEnd()}\n\n## ${date}\n${line}\n`;
  await writeFile(logPath, next, "utf8");
}

function extensionFor(target: string): string {
  return target.split(/[?#]/, 1)[0]?.split(".").pop()?.toLowerCase() || "";
}

function resourceKind(target: string, image = false): WikiResourceKind {
  if (image) return "image";
  if (/^https?:\/\//i.test(target)) {
    const ext = extensionFor(target);
    if (["jpg", "jpeg", "png", "gif", "webp", "avif"].includes(ext)) return "image";
    if (["mp4", "webm", "mov", "m4v"].includes(ext)) return "video";
    if (["mp3", "wav", "ogg", "m4a"].includes(ext)) return "audio";
    if (ext === "pdf") return "pdf";
    return "web";
  }
  const ext = extensionFor(target);
  if (["jpg", "jpeg", "png", "gif", "webp", "avif"].includes(ext)) return "image";
  if (["mp4", "webm", "mov", "m4v"].includes(ext)) return "video";
  if (["mp3", "wav", "ogg", "m4a"].includes(ext)) return "audio";
  if (ext === "pdf") return "pdf";
  return "file";
}

export function isSafeWikiResourceTarget(target: string): boolean {
  const value = target.trim();
  if (!value || /[\u0000-\u001f]/.test(value)) return false;
  if (/^[a-z][a-z\d+.-]*:/i.test(value)) return /^https?:\/\//i.test(value);
  return !value.startsWith("/") && !value.split(/[?#]/, 1)[0]!.split("/").some((part) => part === "..");
}

export function extractWikiResources(markdown: string): WikiResourceReference[] {
  const resources: WikiResourceReference[] = [];
  const seen = new Set<string>();
  const add = (resource: WikiResourceReference) => {
    const key = `${resource.kind}:${resource.target}`;
    if (!seen.has(key)) {
      seen.add(key);
      resources.push(resource);
    }
  };
  // Code is masked (same length, so offsets stay valid) before any pattern runs: `[[` in a code span
  // or block is an example, not a reference, and must not swallow a real link behind it.
  const masked = maskCode(markdown.split("\n")).join("\n");
  // Match on the masked text, but read groups from the original so labels keep their inline code.
  const matches = (re: RegExp): RegExpMatchArray[] =>
    [...masked.matchAll(re)].map((m) => markdown.slice(m.index, m.index + m[0].length).match(new RegExp(re.source, re.flags.replace("g", ""))) ?? m);
  const imageRe = /!\[([^\]]*)\]\(([^)\s]+)(?:\s+["']([^"']+)["'])?\)/g;
  for (const match of matches(imageRe)) {
    const target = match[2] ?? "";
    add({ kind: resourceKind(target, true), target, label: match[1]?.trim() || target, ...(match[1] ? { alt: match[1].trim() } : {}), ...(match[3] ? { title: match[3] } : {}), safe: isSafeWikiResourceTarget(target) });
  }
  const linkRe = /(?<!!)\[([^\]]+)\]\(([^)\s]+)(?:\s+["']([^"']+)["'])?\)/g;
  for (const match of matches(linkRe)) {
    const target = match[2] ?? "";
    add({ kind: resourceKind(target), target, label: match[1]?.trim() || target, ...(match[3] ? { title: match[3] } : {}), safe: isSafeWikiResourceTarget(target) });
  }
  const wikiRe = /\[\[([^\]|\n]+?)(?:\\?\|([^\]\n]+))?\]\]/g;
  for (const match of matches(wikiRe)) {
    const target = (match[1] ?? "").trim();
    add({ kind: "wiki", target, label: (match[2] ?? target).trim(), safe: isSafeWikiResourceTarget(target) });
  }
  const htmlMediaRe = /<(?:video|audio|source|img)\b[^>]*\bsrc=["']([^"']+)["'][^>]*>/gi;
  for (const match of matches(htmlMediaRe)) {
    const target = match[1] ?? "";
    add({ kind: resourceKind(target), target, label: target, safe: isSafeWikiResourceTarget(target) });
  }
  return resources;
}

/** Result of a live source check (see `wiki-sources.ts`), handed to lint and status. */
export interface WikiSourceCheck {
  /** Resources of cited local sources whose file no longer exists. */
  missingSources?: Iterable<string>;
  /** Resources that are deliberately not watched (http/https). They are not an error. */
  unmonitoredSources?: Iterable<string>;
}

/**
 * With `options.readBoundary` only the pages the actor may read are checked, and nothing about the rest shows up:
 * no issue for a hidden page, no index issue once the index is withheld, and a hidden file does not count as an
 * existing link target.
 */
export async function lintWikiBundle(rootDir: string, sourceHashes: WikiSourceHashes = {}, sourceCheck: WikiSourceCheck = {}, options: WikiStatusOptions = {}): Promise<WikiLintIssue[]> {
  const missingSources = new Set(sourceCheck.missingSources ?? []);
  const unmonitoredSources = new Set(sourceCheck.unmonitoredSources ?? []);
  const boundary = options.readBoundary;
  const full = options.read ?? await readWikiBundleLenient(rootDir);
  const { bundle, hidden } = boundary ? restrictWikiBundle(full, boundary) : { bundle: full, hidden: false };
  const issues: WikiLintIssue[] = [];
  for (const page of bundle.unreadable) issues.push({ code: "invalid-frontmatter", path: page.path, message: page.message });
  if (!bundle.index && !hidden) issues.push({ code: "missing-reserved-file", path: "index.md", message: "Wiki bundle is missing index.md." });
  if (!bundle.log && !hidden) issues.push({ code: "missing-reserved-file", path: "log.md", message: "Wiki bundle is missing log.md." });
  const ids = new Map<string, string>();
  const indexed = new Set<string>();
  if (bundle.index) {
    for (const match of bundle.index.matchAll(/\]\(\.\/([^\s)]+)\)/g)) indexed.add(match[1] ?? "");
  }
  let declaredVersion: string | null = null;
  if (bundle.index) {
    try {
      declaredVersion = str(parseFrontmatter(bundle.index).data.okf_version);
    } catch (error) {
      issues.push({ code: "invalid-frontmatter", path: "index.md", message: frontmatterErrorMessage(error) });
    }
  }
  if (declaredVersion && !SUPPORTED_OKF_VERSIONS.includes(declaredVersion as typeof SUPPORTED_OKF_VERSIONS[number])) {
    issues.push({
      code: "unknown-okf-version",
      path: "index.md",
      message: `Bundle declares OKF ${declaredVersion}; BloomMD reads ${SUPPORTED_OKF_VERSIONS.join(", ")}. Unknown fields are preserved.`,
    });
  }

  for (const page of bundle.pages) {
    if (!page.type) issues.push({ code: "missing-type", path: page.path, message: "Every Wiki page needs a non-empty YAML type. Ohne type: wird in v0.3 keine Seite mehr (nicht in Liste, Suche, Export)." });
    if (page.rawStatus && lifecycleOf(page.type, page.rawStatus) === null) {
      const defined = isLearning(page.type) ? `Learnings use ${Object.keys(LEARNING_STATUS_LIFECYCLE).join(", ")}` : `OKF defines ${WIKI_PAGE_STATUSES.join(", ")} (${Object.entries(WIKI_STATUS_ALIASES).map(([alias, target]) => `${alias} = ${target}`).join(", ")})`;
      issues.push({
        code: "invalid-status",
        path: page.path,
        message: `Unknown status "${page.rawStatus}". ${defined}; the page is treated as ${page.status}.`,
      });
    }
    if (isWikiPageExpired(page)) {
      issues.push({ code: "expired-page", path: page.path, message: wikiInstant(page.staleAfter ?? "") === null ? `stale_after "${page.staleAfter}" is not a date; the page is treated as expired.` : `Page declared itself stale after ${page.staleAfter}.` });
    }
    if (page.trustTier === "outdated") {
      const last = latestWikiVerification(page.verified);
      issues.push({
        code: "outdated-verification",
        path: page.path,
        message: `Prüfung überholt: ${last ? `zuletzt geprüft von ${last.by} am ${last.at}` : "keine gültige Prüfung"}; der Text hat sich seitdem geändert.`,
      });
    }
    const id = typeof page.frontmatter.id === "string" ? page.frontmatter.id : null;
    if (id && ids.has(id)) issues.push({ code: "duplicate-id", path: page.path, relatedPath: ids.get(id), message: `Duplicate Wiki page id: ${id}.` });
    if (id) ids.set(id, page.path);
    if (!hidden && !indexed.has(page.path)) issues.push({ code: "unindexed-page", path: page.path, message: "Wiki page is not linked from index.md." });
    for (const resource of extractWikiResources(page.content)) {
      if (!resource.safe) issues.push({ code: "unsafe-resource", path: page.path, message: `Unsafe resource target: ${resource.target}` });
      if (["file", "pdf", "image", "video", "audio"].includes(resource.kind)) {
        const target = resource.target.split("#", 1)[0] ?? resource.target;
        const pageRelativeTarget = normalizedPath(join(dirname(page.path), target));
        const existsInBundle = bundle.pages.some((candidate) => candidate.path === pageRelativeTarget || candidate.path === target);
        const existsOnDisk = isSafeWikiResourceTarget(target) && !/^[a-z][a-z\d+.-]*:/i.test(target) && !isInternalWikiPath(pageRelativeTarget) && (!boundary || boundary.canRead(pageRelativeTarget))
          ? await fileExists(resolve(rootDir, dirname(page.path), target))
          : false;
        const isExternalTarget = /^[a-z][a-z\d+.-]*:/i.test(target);
        if (isSafeWikiResourceTarget(target) && !isExternalTarget && (!sourceHashes[target] || isInternalWikiPath(pageRelativeTarget)) && !existsInBundle && !existsOnDisk) {
          issues.push({ code: "broken-link", path: page.path, relatedPath: target, message: `Referenced local resource does not exist or is internal: ${target}` });
        }
      }
    }
    for (const source of page.sources) {
      // A text description (`source:`) is no file: nothing to scan, hash or miss.
      if (source.text) continue;
      // A vanished file is its own state, distinct from "no hash available", and applies to every
      // cited local source, with or without a contentHash.
      if (missingSources.has(source.resource) || missingSources.has(source.id)) {
        issues.push({ code: "missing-source", path: page.path, message: `Source file no longer exists: ${source.id}` });
        continue;
      }
      // Drift detection needs BloomMD's contentHash extension. A plain OKF source without it is
      // conformant, so its absence is not an issue on its own.
      if (!source.contentHash) continue;
      const current = sourceHashes[source.id] ?? sourceHashes[source.resource];
      // A deliberately unwatched source (http/https) has no live hash and that is not a finding.
      if (!current && (unmonitoredSources.has(source.resource) || unmonitoredSources.has(source.id))) continue;
      if (!current) issues.push({ code: "missing-source-hash", path: page.path, message: `No current hash is available for source: ${source.id}` });
      else if (current !== source.contentHash) issues.push({ code: "stale-source", path: page.path, message: `Source changed since distillation: ${source.id}` });
    }
  }
  return issues;
}

export async function getWikiStatus(rootDir: string, sourceHashes: WikiSourceHashes = {}, sourceCheck: WikiSourceCheck = {}, options: WikiStatusOptions = {}): Promise<WikiStatus> {
  const bundle = options.read && options.readBoundary
    ? visibleWikiBundle(options.read, options.readBoundary)
    : await readWikiBundleFor(rootDir, options.readBoundary);
  const issues = await lintWikiBundle(rootDir, sourceHashes, sourceCheck, options);
  const unmonitored = new Set(sourceCheck.unmonitoredSources ?? []);
  const sources = bundle.pages.flatMap((page) => page.sources);
  const statusCounts: Record<WikiPageStatus, number> = { draft: 0, stable: 0, deprecated: 0 };
  const trustCounts: Record<WikiTrustTier, number> = { verified: 0, outdated: 0, generated: 0, unattributed: 0 };
  for (const page of bundle.pages) {
    statusCounts[page.status] += 1;
    trustCounts[page.trustTier] += 1;
  }
  return {
    okfVersion: bundle.index ? str(parseFrontmatter(bundle.index).data.okf_version) : null,
    pageCount: bundle.pages.length,
    sourceCount: new Set(sources.map((source) => source.resource)).size,
    staleSourceCount: issues.filter((issue) => issue.code === "stale-source").length,
    missingSourceCount: issues.filter((issue) => issue.code === "missing-source-hash").length,
    missingSourceFileCount: issues.filter((issue) => issue.code === "missing-source").length,
    unmonitoredSourceCount: new Set(sources.filter((source) => unmonitored.has(source.resource) || unmonitored.has(source.id)).map((source) => source.resource)).size,
    unindexedPageCount: issues.filter((issue) => issue.code === "unindexed-page").length,
    pendingPageCount: statusCounts.draft,
    statusCounts,
    trustCounts,
    expiredPageCount: issues.filter((issue) => issue.code === "expired-page").length,
    issues,
  };
}

function lineDiff(before: string, after: string): string {
  const oldLines = before.split(/\r?\n/);
  const newLines = after.split(/\r?\n/);
  return [
    ...oldLines.map((line) => `-${line}`),
    ...newLines.map((line) => `+${line}`),
  ].join("\n");
}

/**
 * Source rule for a proposed page (#533): the content of every changed or new page must cite at least
 * one source, read like `parseWikiPage` does (`sources:`, or `source:` for learnings). `sourceIds` on
 * the change stay optional; when present, each id has to match a source of the page by `id` or
 * `resource`. There is no switch to turn this off. Whether the source file exists or its hash matches
 * is `lint`'s job, not checked here.
 */
export function wikiProposalSourceErrors(change: Pick<WikiChange, "path" | "content" | "sourceIds">): string[] {
  const sources = parseWikiPage(change.path, change.content).sources;
  if (sources.length === 0) {
    return [`No source cited for ${change.path}. The proposed page needs at least one entry under \`sources:\` (learnings: \`source:\`).`];
  }
  const known = new Set(sources.flatMap((source) => [source.id, source.resource]));
  return (change.sourceIds ?? [])
    .filter((id) => !known.has(id))
    .map((id) => `Unknown source id "${id}" cited for ${change.path}. It matches no \`id\` or \`resource\` under the sources of the proposed page.`);
}

export async function createWikiProposal(rootDir: string, changes: WikiChange[]): Promise<WikiProposal> {
  const unique = new Set<string>();
  const proposalChanges: WikiProposalChange[] = [];
  const sourceErrors: string[] = [];
  for (const change of changes) {
    if (typeof change?.path !== "string") throw new Error("Wiki change needs a path.");
    const path = assertSafeMarkdownPath(change.path);
    if (unique.has(path)) throw new Error(`Proposal contains duplicate path: ${path}`);
    unique.add(path);
    if (Buffer.byteLength(change.content, "utf8") > MAX_PAGE_BYTES) throw new Error(`Proposal page exceeds ${MAX_PAGE_BYTES} bytes: ${path}`);
    const before = await readFile(absoluteWikiPath(rootDir, path), "utf8").catch(() => null);
    // A reviewed page whose text changes is marked as changed in the proposal itself (`updated`), so the
    // approved bytes already carry it; `apply` writes them as they are.
    const content = before !== null && parseVerified(parseFrontmatter(before).data.verified).length > 0 && parseFrontmatter(before).content !== parseFrontmatter(change.content).content
      ? setWikiUpdated(change.content, new Date().toISOString())
      : change.content;
    sourceErrors.push(...wikiProposalSourceErrors({ path, content, ...(change.sourceIds ? { sourceIds: change.sourceIds } : {}) }));
    proposalChanges.push({ ...change, content, path, beforeHash: before === null ? null : hashWikiContent(before), afterHash: hashWikiContent(content) });
  }
  if (sourceErrors.length > 0) throw new Error(sourceErrors.join("\n"));
  return { version: 1, id: randomUUID(), createdAt: new Date().toISOString(), changes: proposalChanges };
}

export function approveWikiProposal(proposal: WikiProposal, reviewer: string): WikiProposal {
  const normalizedReviewer = reviewer.trim();
  if (!normalizedReviewer) throw new Error("A reviewer is required to approve a Wiki proposal.");
  if (Array.isArray(proposal.changes) && proposal.changes.some((change) => typeof change?.path !== "string")) throw new Error("Wiki change needs a path.");
  return { ...proposal, approvedBy: normalizedReviewer, approvedAt: new Date().toISOString() };
}

/** Thrown when a reviewer is not on the `reviewers` list of the bundle. The Wiki was not modified. */
export class WikiReviewerError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WikiReviewerError";
  }
}

/**
 * Thrown by `applyWikiProposal` before anything is written, when the proposal cannot be applied.
 * `kind` is "stale" when only the source check failed (a page changed since the proposal was created) and "invalid" otherwise.
 * The message keeps the detail for people; callers that must not show it map the class by `kind`.
 */
export class WikiProposalError extends Error {
  constructor(message: string, readonly kind: "stale" | "invalid") {
    super(message);
    this.name = "WikiProposalError";
  }
}

/**
 * Thrown by `applyWikiProposal` when writing pages, the index or the log fails.
 * `partial` is true when pages may already have been written, false when the failure came before the first write.
 * The message is the one of the underlying error; the underlying error is kept as `cause`.
 */
export class WikiApplyError extends Error {
  constructor(message: string, readonly partial: boolean, cause: unknown) {
    super(message, { cause });
    this.name = "WikiApplyError";
  }
}

/** Fields of a failed apply for the operator log: no path, no page content, no system text. */
export function wikiApplyLogFields(error: unknown): string {
  // `applyWikiProposal` wraps every failure after it started writing in a `WikiApplyError`.
  const partial = error instanceof WikiApplyError && error.partial;
  const code = (error as { cause?: { code?: unknown } } | null | undefined)?.cause?.code;
  return `partial=${partial} cause.code=${typeof code === "string" && /^[A-Z][A-Z0-9_]*$/.test(code) ? code : "none"}`;
}

/**
 * Reads `reviewers` from the frontmatter of `index.md`: a list of names or a single name, trimmed.
 * `null` means no list: every non-empty name is accepted, as before. An empty list counts as no list.
 * A value that is neither a string nor a list of strings is an error — silently ignoring it would
 * switch the check off by accident.
 */
export function parseWikiReviewers(index: string | null): string[] | null {
  if (index === null) return null;
  const value = parseFrontmatter(index).data.reviewers;
  if (value === undefined || value === null) return null;
  const items = typeof value === "string" ? [value] : value;
  if (!Array.isArray(items) || items.some((item) => typeof item !== "string")) {
    throw new Error("index.md: `reviewers` must be a name or a list of names.");
  }
  const names = (items as string[]).map((item) => item.trim()).filter(Boolean);
  return names.length > 0 ? names : null;
}

export async function readWikiReviewers(rootDir: string): Promise<string[] | null> {
  return parseWikiReviewers(await readFile(join(resolve(rootDir), "index.md"), "utf8").catch(() => null));
}

/**
 * Checks `reviewer` against the list of the bundle at `rootDir` (exact comparison). Returns `true`
 * when a list existed and the name is on it, `false` when there is no list and the name was not
 * checked. Throws `WikiReviewerError` when the name is not on the list.
 */
export async function checkWikiReviewer(rootDir: string, reviewer: string): Promise<boolean> {
  const reviewers = await readWikiReviewers(rootDir);
  if (reviewers === null) return false;
  if (!reviewers.includes(reviewer)) {
    throw new WikiReviewerError(`Reviewer "${reviewer}" is not listed under \`reviewers\` in index.md. Allowed: ${reviewers.join(", ")}.`);
  }
  return true;
}

const STALE_SOURCE_PREFIX = "Source changed since proposal creation";

export async function validateWikiProposal(rootDir: string, proposal: WikiProposal): Promise<string[]> {
  if (proposal.version !== 1) return ["Unsupported Wiki proposal version."];
  const errors: string[] = [];
  for (const change of proposal.changes) {
    if (typeof change?.path !== "string") {
      errors.push("Wiki change needs a path.");
      continue;
    }
    const current = await readFile(absoluteWikiPath(rootDir, change.path), "utf8").catch(() => null);
    const currentHash = current === null ? null : hashWikiContent(current);
    if (currentHash !== change.beforeHash) errors.push(`${STALE_SOURCE_PREFIX}: ${change.path}`);
    if (hashWikiContent(change.content) !== change.afterHash) errors.push(`Proposal content hash is invalid: ${change.path}`);
    if (change.content.includes("\u0000")) errors.push(`Proposal contains a NUL byte: ${change.path}`);
    const parsed = parseFrontmatter(change.content);
    if (typeof parsed.data.type !== "string" || !parsed.data.type.trim()) errors.push(`Proposal page is missing frontmatter.type: ${change.path}`);
    errors.push(...wikiProposalSourceErrors(change));
  }
  return errors;
}

async function writeAtomic(path: string, content: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.tmp-${randomUUID()}`;
  try {
    await writeFile(temporary, content, "utf8");
    await rename(temporary, path);
  } catch (error) {
    // A failed write must not leave a temporary file behind: `apply` reports the wiki as unchanged.
    // If cleaning up fails too, the error of the write is the one to report.
    await rm(temporary, { force: true }).catch(() => {});
    throw error;
  }
}

export async function applyWikiProposal(rootDir: string, proposal: WikiProposal): Promise<WikiDiff[]> {
  if (!proposal.approvedBy || !proposal.approvedAt) throw new WikiProposalError("Wiki proposals require explicit approval before apply.", "invalid");
  await checkWikiReviewer(rootDir, proposal.approvedBy);
  const errors = await validateWikiProposal(rootDir, proposal);
  if (errors.length > 0) {
    const onlyStale = errors.every((error) => error.startsWith(STALE_SOURCE_PREFIX));
    throw new WikiProposalError(errors.join("\n"), onlyStale ? "stale" : "invalid");
  }
  // Fail before any page is written when index.md cannot be updated (e.g. unbalanced markers).
  try {
    mergeWikiIndex((await readWikiBundle(rootDir)).index, []);
  } catch (error) {
    throw new WikiApplyError(error instanceof Error ? error.message : String(error), false, error);
  }
  let written = false;
  try {
    const diffs: WikiDiff[] = [];
    for (const change of proposal.changes) {
      const path = absoluteWikiPath(rootDir, change.path);
      const before = await readFile(path, "utf8").catch(() => "");
      diffs.push({ path: change.path, beforeHash: change.beforeHash, afterHash: change.afterHash, text: lineDiff(before, change.content) });
      await writeAtomic(path, change.content);
      written = true;
    }
    await regenerateWikiIndex(rootDir);
    await appendWikiLog(rootDir, { message: `Applied approved Wiki proposal: ${proposal.changes.length} page(s)`, actor: proposal.approvedBy, proposalId: proposal.id });
    return diffs;
  } catch (error) {
    throw new WikiApplyError(error instanceof Error ? error.message : String(error), written, error);
  }
}

export function renderWikiDiff(diffs: WikiDiff[]): string {
  return diffs.map((diff) => `--- a/${diff.path}\n+++ b/${diff.path}\n${diff.text}`).join("\n\n");
}
