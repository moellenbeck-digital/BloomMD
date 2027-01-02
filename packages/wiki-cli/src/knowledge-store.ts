/**
 * Where an agent files knowledge: a local folder (e.g. an Obsidian vault in iCloud) or a BloomMD
 * cloud workspace. Both expose the same small interface; access rules, the change log, undo and
 * proposals are handled once in `KnowledgeService`.
 */
import type { Dirent } from "node:fs";
import { appendFile, chmod, mkdir, open, readdir, readFile, realpath, rename, rm, stat } from "node:fs/promises";
import { dirname, isAbsolute, join, normalize, relative, sep } from "node:path";
import { accessFor, AgentLedger, areaSegments, CLOUD_AREA_SEPARATOR, cloudAreaOf, foldName, vaultAreaPath, type AgentAccessConfig, type AgentStateFiles } from "@bloommd/core/agent-ledger";
import { realPathOf, withFileLock } from "@bloommd/core/file-lock";
import { knowledgeVersion, type KnowledgeNodeInput } from "@bloommd/core/knowledge";
import { parseFile, serializeForTransport } from "@bloommd/core/parser";
import { sanitizeMarkdownFilename } from "@bloommd/core/paths";
import { CloudAgentApi, CloudAgentError, cloudRequest, TOKEN_REFUSED_MESSAGE, type CloudOptions as CloudConnection } from "./cloud-agent";
import { limiter, readAhead, SEARCH_READ_CONCURRENCY } from "./read-ahead";
import { downloadHint, ICLOUD_ACCESS, VaultFileNotDownloadedError, withICloudDownload, type ICloudAccess } from "./icloud-files";

export interface KnowledgeMapEntry {
  path: string;
  title: string;
  area: string;
  /** False when the file could not be read, e.g. an iCloud file that is only in the cloud. */
  available?: boolean;
  /** Cloud only (#1298): an open proposal of this agent token, not released by the owner yet. */
  proposed?: true;
}

/** File times in milliseconds. `changedAt` also moves when a sync or rename keeps an older modification time. */
export interface KnowledgeFileTimes {
  changedAt: number;
  modifiedAt: number;
}

export interface KnowledgeDocument {
  path: string;
  markdown: string;
  /** Opaque version for optimistic writes. */
  version: string;
  /** Cloud reads only: the file name the server has, which may differ from the requested `path`. */
  storedPath?: string;
  /** Cloud reads only (#1298): the map is an open proposal of this agent token, not released by the owner yet. */
  proposed?: true;
}

/** What the agent says about a change (shown in the change log); it never decides about rights. */
export interface KnowledgeWriteMeta {
  tool?: string;
  reason?: string;
  source?: string;
  summary?: string;
}

/**
 * The result of a save. In a cloud workspace the server decides by the agent's rights: with a
 * `proposalId` nothing was written, a person has to review the change; otherwise `changeId` is the
 * entry in the server's change log.
 */
export interface KnowledgeWriteResult extends KnowledgeDocument {
  /** Vault: `changedAt` of the file right after this write, so a later write of the same text stays visible. */
  fileChangedAt?: number;
  proposalId?: string;
  changeId?: string;
  /** Cloud: the version the server gave exactly this write; missing when its answer names none. */
  writtenVersion?: string;
}

export interface ListOptions {
  /** Vault only (#1291): a folder that could not be loaded, so its maps are missing from the listing. */
  onUnavailableFolder?(folder: string): void;
}

export interface KnowledgeStore {
  readonly kind: "vault" | "cloud";
  /** Every map, without a limit: an agent must not take a partial listing for the whole (#1264, #1524). */
  list(options?: ListOptions): Promise<KnowledgeMapEntry[]>;
  read(path: string): Promise<KnowledgeDocument>;
  /**
   * Many maps at once (cloud only, #1364): one entry per path in the order asked, `null` for a map that cannot be read
   * (not there, not allowed, broken) — never a rejection for a single map. Same rights as `read`.
   */
  readMany?(paths: readonly string[]): Promise<Array<KnowledgeDocument | null>>;
  /** Writes when `expectedVersion` still matches (null = must not exist yet). */
  write(path: string, markdown: string, expectedVersion: string | null, meta?: KnowledgeWriteMeta): Promise<KnowledgeWriteResult>;
  /** The one path a vault map is known by, however it was asked for (vault only). */
  canonicalPath?(path: string): Promise<string>;
  /** A free path for a new map of `title` in `area`. */
  freePath(area: string, title: string): Promise<string>;
  /** When a map last changed, without opening it (vault only); null for a missing map. */
  fileTimes?(path: string): Promise<KnowledgeFileTimes | null>;
  /** Deletes a map (vault only), only while it still has `expectedVersion`; without it, undoing a created map is refused. */
  remove?(path: string, expectedVersion?: string): Promise<void>;
  /** Where requests (and, for a vault, config, log, history and proposals) live on this machine. */
  readonly stateDir: string;
  /**
   * Node operations applied by the store itself (cloud: merged into the live document, so they work
   * while people edit the map). Without it, the service rewrites the Markdown and calls `write`.
   */
  applyNodes?(path: string, nodes: KnowledgeNodeInput[], meta?: KnowledgeWriteMeta): Promise<{ ids: Record<string, string>; created: string[]; updated: string[]; version: string; proposalId?: string; changeId?: string }>;
  /**
   * One partial node change applied by the store itself (cloud: `PATCH …/nodes/:nodeId`, merged into the
   * live document). Without it, the service rewrites the Markdown and calls `write`.
   */
  patchNode?(path: string, nodeId: string, patch: Record<string, unknown>, meta?: KnowledgeWriteMeta): Promise<{ ids: Record<string, string>; created: string[]; updated: string[]; version: string; proposalId?: string; changeId?: string }>;
  /** A read-only link for people without an account (cloud only). */
  shareLink?(path: string, expiresInDays: number): Promise<{ url: string; expiresAt: string }>;
}

export class KnowledgeConflictError extends Error {
  constructor(path: string) {
    super(`${path} changed since it was read. Read it again and repeat the change.`);
  }
}

/**
 * A whole-map replacement (#1587) on a map that moved on: names the version the caller read and the one the map has now,
 * so the agent can read again and repeat. `code` is what a caller can test for; nothing was written.
 */
export class KnowledgeVersionConflictError extends Error {
  readonly code = "VERSION_CONFLICT";
  constructor(readonly path: string, readonly expectedVersion: string, readonly currentVersion: string) {
    super(`VERSION_CONFLICT: ${path} changed since version ${expectedVersion} (now ${currentVersion}). Nothing was written. Read it again with bloommd_get_map and repeat the change.`);
    this.name = "KnowledgeVersionConflictError";
  }
}

/** A map that does not exist, in the vault and in the cloud alike: one message form (`Map "<path>" not found.`), so the CLI answers the same in both modes (#1313). */
export class KnowledgeMapNotFoundError extends Error {
  constructor(path: string) {
    super(`Map "${path}" not found.`);
    this.name = "KnowledgeMapNotFoundError";
  }
}

/** A whole-document cloud save (undo, approved proposal) while someone has the map open. */
export class KnowledgeMapOpenError extends Error {
  constructor(path: string) {
    super(`Die Map „${path}“ ist gerade in BloomMD geöffnet; schließe sie auf allen Geräten und versuche es dann erneut. / The map "${path}" is open in BloomMD right now; close it on all devices and try again.`);
    this.name = "KnowledgeMapOpenError";
  }
}

export { foldName };

/** True when `path` is `root` or lies inside it (both absolute, already resolved). */
function isInside(root: string, path: string): boolean {
  const rest = relative(root, path);
  return rest === "" || (!rest.startsWith("..") && !isAbsolute(rest));
}

// `lost+found` is the root-only folder of an ext4 volume mounted directly as the vault.
const SKIPPED_DIRS = new Set(["node_modules", ".git", ".obsidian", ".trash", ".bloommd", "lost+found"]);
const MAX_FILES = 5_000;

/** Vault-relative Markdown path, or an error for anything outside the vault or in hidden folders. */
export function safeVaultPath(input: string): string {
  const cleaned = normalize(input.replace(/\\/g, "/")).replace(/^(\.\/)+/, "");
  if (!cleaned || cleaned.startsWith("..") || cleaned.startsWith("/") || /^[A-Za-z]:/.test(cleaned)) throw new Error(`"${input}" is not a path inside the vault.`);
  const parts = cleaned.split(/[\\/]/);
  if (parts.some((part) => part.startsWith(".") || part === "" || SKIPPED_DIRS.has(part))) throw new Error(`"${input}" points into a hidden or system folder.`);
  if (!/\.md$/i.test(cleaned)) throw new Error(`"${input}" is not a Markdown file.`);
  return parts.join("/");
}

/** A title as a file or folder name (the name a vault map gets for it). */
export function safeSegment(value: string): string {
  return sanitizeMarkdownFilename(`${value}.md`).replace(/\.md$/i, "").replace(/[\\/]/g, "-").replace(/[.\s]+$/, "").trim();
}

/**
 * Writes next to the target and renames: Obsidian, iCloud and other processes never see a half-written
 * file, and the content is on disk before the new name points to it. Rechte der Zieldatei übernehmen.
 */
async function writeAtomically(full: string, text: string): Promise<void> {
  const temp = join(dirname(full), `.${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}.bloommd-tmp`);
  const existing = await stat(full).catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  });
  try {
    // Rechte der Zieldatei übernehmen.
    const handle = await open(temp, "wx", existing ? existing.mode & 0o777 : 0o666);
    try {
      await handle.writeFile(text, "utf8");
      await handle.sync();
    } finally {
      await handle.close();
    }
    if (existing) await chmod(temp, existing.mode & 0o7777);
    await rename(temp, full);
  } finally {
    // Gone after the rename; left over only when something failed.
    await rm(temp, { force: true });
  }
}

/** Reading a file iCloud is still syncing can block indefinitely; give up after this long. */
export const VAULT_READ_TIMEOUT_MS = 3_000;

/** How the vault store reaches its files; tests stand in for a file that iCloud has not downloaded. */
export interface VaultFileAccess extends ICloudAccess {
  readText(path: string): Promise<string>;
  /** `realpath`; tests stand in for one that fails while the file is being replaced. */
  realPath?(path: string): Promise<string>;
  /** `readdir`; tests stand in for a folder that iCloud does not deliver. */
  readDir?(path: string): Promise<Dirent[]>;
}

export const VAULT_FILE_ACCESS: VaultFileAccess = { ...ICLOUD_ACCESS, readText: (path) => readFile(path, "utf8") };

export class VaultKnowledgeStore implements KnowledgeStore {
  readonly kind = "vault" as const;
  readonly stateDir: string;
  /** Files whose read timed out in this session; they are reported, not retried, until they are on disk. */
  private readonly blocked = new Set<string>();
  /** Short-lived folder listings for `resolve`, so a search over many maps lists each folder once. */
  private readonly listings = new Map<string, { names: string[] | null; at: number }>();

  constructor(readonly root: string, private readonly readTimeoutMs = VAULT_READ_TIMEOUT_MS, private readonly files: VaultFileAccess = VAULT_FILE_ACCESS) {
    this.stateDir = join(root, ".bloommd");
  }

  private async readText(path: string, full: string): Promise<string> {
    if (this.blocked.has(path)) {
      const info = await stat(full).catch(() => null);
      if (!info?.isFile() || info.blocks === 0) throw new Error(`${path} is not available right now (iCloud is still syncing it). ${downloadHint(full)}`);
      this.blocked.delete(path);
    }
    return withICloudDownload(path, full, () => this.readWithin(path, full), this.files);
  }

  private readWithin(path: string, full: string): Promise<string> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        this.blocked.add(path);
        // Only starts the download; this call still fails, a later one finds the file.
        void this.files.download(full);
        reject(new Error(`${path} did not open within ${this.readTimeoutMs / 1000}s (iCloud is probably syncing it); try again later. ${downloadHint(full)}`));
      }, this.readTimeoutMs);
    });
    return Promise.race([this.files.readText(full), timeout]).finally(() => clearTimeout(timer));
  }

  async list(options: ListOptions = {}): Promise<KnowledgeMapEntry[]> {
    const skipped = (error: Error, folder: string) => {
      console.warn("[BloomMD]", error.message);
      options.onUnavailableFolder?.(folder);
    };
    return (await this.walkMaps(skipped, Infinity)).entries;
  }

  /** `list`, and whether maps are missing from it: cut off at the limit, or a folder that did not load. */
  async listComplete(): Promise<{ entries: KnowledgeMapEntry[]; truncated: boolean; unloaded: boolean }> {
    let unloaded = false;
    const listed = await this.walkMaps(() => void (unloaded = true));
    return { ...listed, unloaded };
  }

  private async walkMaps(skipped: (error: Error, folder: string) => void, maxFiles = MAX_FILES): Promise<{ entries: KnowledgeMapEntry[]; truncated: boolean }> {
    const entries: KnowledgeMapEntry[] = [];
    let truncated = false;
    const readDir = this.files.readDir ?? ((dir: string) => readdir(dir, { withFileTypes: true }));
    const walk = async (dir: string) => {
      if (entries.length >= maxFiles) {
        truncated = true;
        return;
      }
      let children;
      try {
        children = await withICloudDownload(relative(this.root, dir) || ".", dir, () => readDir(dir), this.files);
      } catch (error) {
        // One folder that iCloud does not deliver must not hide all other maps.
        if (dir === this.root || !(error instanceof VaultFileNotDownloadedError)) throw error;
        skipped(error, relative(this.root, dir).split(sep).join("/"));
        return;
      }
      for (const entry of children) {
        if (entry.name.startsWith(".") || SKIPPED_DIRS.has(entry.name)) continue;
        const full = join(dir, entry.name);
        if (entry.isDirectory()) await walk(full);
        else if (entry.isFile() && /\.md$/i.test(entry.name)) {
          const path = relative(this.root, full).split(sep).join("/");
          const area = vaultAreaPath(path);
          // Like Obsidian, the file name is the title; listing never opens files. iCloud keeps
          // rarely used files only in the cloud (no local blocks); opening one can block or fail
          // (EDEADLK), so they are reported instead of read.
          const info = await stat(full).catch(() => null);
          const local = Boolean(info && !(info.size > 0 && info.blocks === 0));
          const available = local && !this.blocked.has(path);
          entries.push({ path, title: entry.name.replace(/\.md$/i, ""), area, ...(available ? {} : { available: false }) });
        }
      }
    };
    await walk(this.root);
    return { entries: entries.sort((a, b) => a.path.localeCompare(b.path)), truncated };
  }

  /**
   * The vault path as it is on disk: every existing folder or file is matched case- and
   * Unicode-insensitively, so `arbeit/plan.md` names `Arbeit/Plan.md` (on APFS they are the same
   * file, and the area rules must see the real folder).
   * Verknüpfte Dateien: Änderung landet in der verknüpften Datei.
   */
  async resolve(path: string): Promise<{ safe: string; full: string }> {
    const notFound = () => new KnowledgeMapNotFoundError(path);
    const asked = await this.onDisk(safeVaultPath(path).split("/"));
    const realRoot = await realpath(this.root);
    // Asked of the file system itself, not of the folder listings: those may be a moment old.
    let count = asked.length;
    let real: string | null = null;
    // Throws when something is there but leads nowhere; null when nothing is there.
    while ((real = await realPathOf(join(this.root, ...asked.slice(0, count)), this.files.realPath).catch(() => { throw notFound(); })) === null) {
      if (count === 0) throw notFound();
      count -= 1;
    }
    if (!isInside(realRoot, real)) throw notFound();
    const target = [...relative(realRoot, real).split(sep).filter(Boolean), ...asked.slice(count)];
    const found = await this.onDisk(target);
    let safe: string;
    try {
      safe = safeVaultPath(found.join("/"));
    } catch {
      throw notFound();
    }
    return { safe, full: join(this.root, safe) };
  }

  async canonicalPath(path: string): Promise<string> {
    return (await this.resolve(path)).safe;
  }

  /** `parts` in the spelling on disk, as far as they exist. */
  private async onDisk(parts: string[]): Promise<string[]> {
    const wanted = parts.map((part) => part.normalize("NFC"));
    const spelled: string[] = [];
    let dir = this.root;
    for (const part of wanted) {
      const names = await this.names(dir);
      const match = names?.find((name) => name.normalize("NFC") === part) ?? names?.find((name) => foldName(name) === foldName(part));
      if (!match) break;
      spelled.push(match);
      dir = join(dir, match);
    }
    return [...spelled, ...wanted.slice(spelled.length)];
  }

  private async names(dir: string): Promise<string[] | null> {
    const cached = this.listings.get(dir);
    if (cached && Date.now() - cached.at < 2_000) return cached.names;
    const names = await withICloudDownload(relative(this.root, dir) || ".", dir, () => readdir(dir), this.files).catch((error: unknown) => {
      // "Not there" is fine here; "not downloaded" must not read as an empty folder.
      if (error instanceof VaultFileNotDownloadedError) throw error;
      return null;
    });
    this.listings.set(dir, { names, at: Date.now() });
    return names;
  }

  async read(path: string): Promise<KnowledgeDocument> {
    const { safe, full } = await this.resolve(path);
    const markdown = await this.readText(safe, full);
    return { path: safe, markdown, version: knowledgeVersion(markdown) };
  }

  async fileTimes(path: string): Promise<KnowledgeFileTimes | null> {
    const { full } = await this.resolve(path);
    const info = await stat(full).catch(() => null);
    return info ? { changedAt: Math.floor(Math.max(info.mtimeMs, info.ctimeMs)), modifiedAt: Math.floor(info.mtimeMs) } : null;
  }

  async write(path: string, markdown: string, expectedVersion: string | null): Promise<KnowledgeWriteResult> {
    const { safe, full } = await this.resolve(path);
    // Several agents run as several processes: reading, comparing the version and replacing the
    // file happen under one lock, or the later write drops the earlier one without notice (#1260).
    return withFileLock(full, async () => {
      // Asked again under the lock: while waiting, the name may have come to mean another file.
      if ((await this.resolve(path)).full !== full) throw new KnowledgeConflictError(safe);
      const exists = await stat(full).then(() => true, () => false);
      const current = exists ? await this.readText(safe, full) : null;
      if (expectedVersion === null ? current !== null : current === null || knowledgeVersion(current) !== expectedVersion) {
        throw new KnowledgeConflictError(safe);
      }
      await mkdir(dirname(full), { recursive: true });
      // Safe to repeat: the target is only replaced by the final rename.
      await withICloudDownload(safe, full, () => writeAtomically(full, markdown), this.files);
      this.listings.clear();
      const times = await this.fileTimes(safe).catch(() => null);
      return { path: safe, markdown, version: knowledgeVersion(markdown), ...(times ? { fileChangedAt: times.changedAt } : {}) };
    });
  }

  async freePath(area: string, title: string): Promise<string> {
    const folder = area.split("/").map(safeSegment).filter(Boolean).join("/");
    const base = safeSegment(title) || "Notiz";
    for (let index = 1; index < 100; index += 1) {
      const { safe, full } = await this.resolve(`${folder ? `${folder}/` : ""}${base}${index > 1 ? ` ${index}` : ""}.md`);
      const exists = await stat(full).then(() => true, () => false);
      if (!exists) return safe;
    }
    throw new Error(`No free file name for "${title}".`);
  }

  async remove(path: string, expectedVersion?: string): Promise<void> {
    const { safe, full } = await this.resolve(path);
    await withFileLock(full, async () => {
      if (expectedVersion !== undefined && knowledgeVersion(await this.readText(safe, full)) !== expectedVersion) throw new KnowledgeConflictError(safe);
      await rm(full, { force: true });
      this.listings.clear();
    });
  }
}

interface CloudOptions extends CloudConnection {
  /** Requests stay on this machine; rights, proposals and the change log live on the server. */
  stateDir: string;
}

/**
 * A BloomMD cloud workspace through the REST API. The cloud has no folders, so the area becomes
 * part of the file name ("Arbeit – Teammeeting.md", "Learnings › dev-team – Idee.md") and is kept
 * in the frontmatter. Rights are enforced by the server, per agent token.
 */
/**
 * The refusal of the cloud as the agent gets it, unchanged: the server's text, and with it the areas the token may use
 * (`allowedAreas`, answers AREA_UNKNOWN and AGENT_NO_ACCESS, #1297), so the agent can pick another area or ask for this one.
 */
export function cloudRefusal(body: { error?: string; code?: string; allowedAreas?: unknown }, fallback: string, status: number): CloudAgentError {
  const allowed = Array.isArray(body.allowedAreas) ? body.allowedAreas : null;
  const message = `${body.error ?? fallback}${allowed ? ` allowedAreas: ${JSON.stringify(allowed)}` : ""}`;
  return new CloudAgentError(message, status, body.code, allowed ? { allowedAreas: allowed } : {});
}

/** The body of a map as `GET /api/mindmaps/:filename` and `POST …/read-many` return it. */
interface CloudMapBody {
  filePath: string;
  frontmatter: Record<string, unknown>;
  nodes: Record<string, unknown>;
  rootId: string;
  preamble?: string;
  storage?: { version?: number };
  proposed?: boolean;
}

const READ_MANY_PATH = "/api/mindmaps/agent-access/read-many";
/** The server takes at most 100 paths per call (#1364). */
export const READ_MANY_BATCH = 100;
/** Packages in flight at the same time. */
export const READ_MANY_CONCURRENCY = 4;

export class CloudKnowledgeStore implements KnowledgeStore {
  readonly kind = "cloud" as const;
  readonly stateDir: string;
  /** Rights, proposals and change log of the token in this workspace (on the server). */
  readonly agent: CloudAgentApi;
  private readonly versions = new Map<string, number>();

  constructor(private readonly options: CloudOptions) {
    this.stateDir = options.stateDir;
    this.agent = new CloudAgentApi(options);
  }

  private async request(path: string, init: RequestInit = {}): Promise<Response> {
    const response = await cloudRequest(this.options, path, init);
    if (response.status === 401) throw new CloudAgentError(TOKEN_REFUSED_MESSAGE, 401);
    return response;
  }

  async list(): Promise<KnowledgeMapEntry[]> {
    const response = await this.request("/api/mindmaps");
    if (!response.ok) throw new Error(`BloomMD cloud list failed (${response.status}).`);
    const body = (await response.json()) as { files?: Array<{ filename: string; title?: string; proposed?: boolean }> };
    return (body.files ?? []).map((file) => {
      const area = cloudAreaOf(file.filename);
      return { path: file.filename, title: file.title ?? file.filename.replace(/\.md$/i, ""), area, ...(file.proposed ? { proposed: true as const } : {}) };
    });
  }

  async read(path: string): Promise<KnowledgeDocument> {
    const response = await this.request(`/api/mindmaps/${encodeURIComponent(path)}`);
    // Only 404 means "no such map" (production 0.8.0-develop.71 and main both answer an unknown map so); any other status stays a failure.
    if (response.status === 404) throw new KnowledgeMapNotFoundError(path);
    if (!response.ok) throw new Error(`BloomMD cloud could not read ${path} (${response.status}).`);
    return this.toDocument(path, (await response.json()) as CloudMapBody);
  }

  private toDocument(path: string, body: CloudMapBody): KnowledgeDocument {
    const markdown = serializeForTransport({
      filePath: body.filePath,
      frontmatter: body.frontmatter as never,
      nodes: new Map(Object.entries(body.nodes)) as never,
      rootId: body.rootId,
      preamble: body.preamble ?? "",
      rawMarkdown: "",
    } as never);
    const version = body.storage?.version ?? 0;
    this.versions.set(path, version);
    return { path, markdown, version: String(version), storedPath: body.filePath, ...(body.proposed ? { proposed: true as const } : {}) };
  }

  /** `undefined` until the server has answered once; `false` when it does not know the bundled read (older server). */
  private readManySupported: boolean | undefined;

  /**
   * #1364: the maps in packages of at most READ_MANY_BATCH paths, at most READ_MANY_CONCURRENCY packages at the same time —
   * one round trip per package instead of one per map. A server that does not know the endpoint (404/405), or a package that
   * fails, is read map by map, SEARCH_READ_CONCURRENCY at a time for the whole store: same result, only slower. A map the server answers with
   * `null` (locked or missing, the server does not say which) stays `null` and is not asked for again.
   */
  async readMany(paths: readonly string[]): Promise<Array<KnowledgeDocument | null>> {
    const chunks: string[][] = [];
    for (let start = 0; start < paths.length; start += READ_MANY_BATCH) chunks.push(paths.slice(start, start + READ_MANY_BATCH));
    const reads = readAhead(chunks, (chunk) => this.readChunk(chunk), { concurrency: READ_MANY_CONCURRENCY });
    const documents: Array<KnowledgeDocument | null> = [];
    try {
      for (let index = 0; index < chunks.length; index++) {
        const chunk = await reads.get(index);
        documents.push(...(chunk ?? chunks[index]!.map(() => null)));
      }
    } finally {
      reads.stop();
    }
    return documents;
  }

  private async readChunk(paths: string[]): Promise<Array<KnowledgeDocument | null>> {
    if (this.readManySupported === false) return this.readEach(paths);
    let response: Response;
    try {
      response = await this.request(READ_MANY_PATH, { method: "POST", body: JSON.stringify({ paths }) });
    } catch {
      return this.readEach(paths);
    }
    if (response.status === 404 || response.status === 405) {
      this.readManySupported = false;
      return this.readEach(paths);
    }
    if (!response.ok) return this.readEach(paths);
    const body = (await response.json().catch(() => null)) as { documents?: unknown } | null;
    if (!body || !Array.isArray(body.documents) || body.documents.length !== paths.length) return this.readEach(paths);
    this.readManySupported = true;
    return body.documents.map((entry, index) => {
      if (!entry || typeof entry !== "object") return null;
      try {
        return this.toDocument(paths[index]!, entry as CloudMapBody);
      } catch {
        return null;
      }
    });
  }

  /** Map by map, but all packages of this store together stay within SEARCH_READ_CONCURRENCY reads. */
  private readonly single = limiter(SEARCH_READ_CONCURRENCY);

  private async readEach(paths: string[]): Promise<Array<KnowledgeDocument | null>> {
    return Promise.all(paths.map((path) => this.single(() => this.read(path)).catch((): null => null)));
  }

  async write(path: string, markdown: string, expectedVersion: string | null, meta: KnowledgeWriteMeta = {}): Promise<KnowledgeWriteResult> {
    // Fails before anything is sent when the agent produced a document BloomMD cannot parse.
    parseFile(path, markdown);
    const agentMeta = Object.keys(meta).length > 0 ? { agentMeta: meta } : {};
    const response = expectedVersion === null
      ? await this.request("/api/mindmaps", { method: "POST", body: JSON.stringify({ filename: path, markdown, ...agentMeta }) })
      : await this.request(`/api/mindmaps/${encodeURIComponent(path)}`, { method: "PUT", body: JSON.stringify({ markdown, expectedVersion: Number(expectedVersion), ...agentMeta }) });
    // A new map whose name is taken (#1310): not a version conflict, so no retry with the same name; the agent extends the existing map.
    if (response.status === 409 && expectedVersion === null) {
      const taken = (await response.clone().json().catch(() => ({}))) as { error?: string; code?: string; filePath?: string };
      if (taken.code === "MAP_EXISTS") {
        throw new CloudAgentError(`${taken.error ?? `A map named ${path} exists already.`}${taken.filePath ? ` Existing map: ${taken.filePath}` : ""}`, 409, "MAP_EXISTS", taken.filePath ? { filePath: taken.filePath } : {});
      }
    }
    if (response.status === 409) throw new KnowledgeConflictError(path);
    const body = (await response.json().catch(() => ({}))) as { error?: string; code?: string; allowedAreas?: unknown; mode?: string; proposalId?: string; changeId?: string; filePath?: string; storage?: { version?: number } };
    if (!response.ok) {
      // Whole-document saves are refused while the map is open somewhere (they would overwrite
      // live edits); node operations do not have this limit.
      if (body.code === "SYNC_ROOM_ACTIVE" || body.code === "SYNC_ROOM_PENDING") throw new KnowledgeMapOpenError(path);
      // The server names the agent's right and the area ("may only read in ...").
      throw cloudRefusal(body, `BloomMD cloud could not save ${path} (${response.status}).`, response.status);
    }
    // The server turned the change into a proposal: nothing was written.
    if (body.mode === "proposed" && body.proposalId) return { path, markdown, version: expectedVersion ?? "", proposalId: body.proposalId };
    // A new map may get another name when the name is taken.
    const written = await this.read(body.filePath ?? path);
    // The read can already see a later change by someone else: its version must not count as ours (#1275).
    const own = body.storage?.version === undefined ? {} : { version: String(body.storage.version), writtenVersion: String(body.storage.version) };
    return { ...written, ...own, ...(body.changeId ? { changeId: body.changeId } : {}) };
  }

  async applyNodes(path: string, nodes: KnowledgeNodeInput[], meta: KnowledgeWriteMeta = {}) {
    const response = await this.request(`/api/mindmaps/${encodeURIComponent(path)}/nodes`, { method: "POST", body: JSON.stringify({ nodes, ...(Object.keys(meta).length > 0 ? { agentMeta: meta } : {}) }) });
    const body = (await response.json().catch(() => ({}))) as { ids?: Record<string, string>; created?: string[]; updated?: string[]; version?: number | null; error?: string; mode?: string; proposalId?: string; changeId?: string };
    if (!response.ok) throw new Error(body.error ?? `BloomMD cloud could not update ${path} (${response.status}).`);
    return { ids: body.ids ?? {}, created: body.created ?? [], updated: body.updated ?? [], version: String(body.version ?? ""), ...(body.proposalId ? { proposalId: body.proposalId } : {}), ...(body.changeId ? { changeId: body.changeId } : {}) };
  }

  async patchNode(path: string, nodeId: string, patch: Record<string, unknown>, meta: KnowledgeWriteMeta = {}) {
    const response = await this.request(`/api/mindmaps/${encodeURIComponent(path)}/nodes/${encodeURIComponent(nodeId)}`, { method: "PATCH", body: JSON.stringify({ ...patch, ...(Object.keys(meta).length > 0 ? { agentMeta: meta } : {}) }) });
    const body = (await response.json().catch(() => ({}))) as { ids?: Record<string, string>; created?: string[]; updated?: string[]; version?: number | null; error?: string; mode?: string; proposalId?: string; changeId?: string };
    if (!response.ok) throw new Error(body.error ?? `BloomMD cloud could not change node ${nodeId} of ${path} (${response.status}).`);
    return { ids: body.ids ?? {}, created: body.created ?? [], updated: body.updated ?? [], version: String(body.version ?? ""), ...(body.proposalId ? { proposalId: body.proposalId } : {}), ...(body.changeId ? { changeId: body.changeId } : {}) };
  }

  async shareLink(path: string, expiresInDays: number) {
    const response = await this.request(`/api/mindmaps/${encodeURIComponent(path)}/share-links`, { method: "POST", body: JSON.stringify({ expiresInDays }) });
    const body = (await response.json().catch(() => ({}))) as { url?: string; expiresAt?: string; error?: string };
    if (!response.ok || !body.url) throw new Error(body.error ?? `BloomMD cloud could not share ${path} (${response.status}).`);
    return { url: body.url, expiresAt: body.expiresAt ?? "" };
  }

  async freePath(area: string, title: string): Promise<string> {
    const taken = new Set((await this.list()).map((entry) => entry.path));
    // Sub-areas ("Learnings/dev-team") are joined by " › ": a file name cannot contain "/".
    const prefix = areaSegments(area).map((segment) => safeSegment(segment).replace(/ [–›] /g, " - ")).filter(Boolean).join(CLOUD_AREA_SEPARATOR);
    const base = `${prefix ? `${prefix} – ` : ""}${safeSegment(title) || "Notiz"}`;
    for (let index = 1; index < 100; index += 1) {
      const candidate = `${base}${index > 1 ? ` ${index}` : ""}.md`;
      if (!taken.has(candidate)) return candidate;
    }
    throw new Error(`No free file name for "${title}".`);
  }
}

export type { AgentAccessConfig };
export { accessFor };

/** Reads `.bloommd/agent.json`; without it, or when it is broken, the agent has no access (`kein`, E4 = V2). */
export async function readAccessConfig(stateDir: string): Promise<AgentAccessConfig> {
  const { config, problem } = await new AgentLedger(nodeStateFiles(stateDir), "", "vault").rightsChecked();
  if (problem) console.error(problem);
  return config;
}

export async function writeAccessConfig(stateDir: string, config: AgentAccessConfig): Promise<void> {
  await new AgentLedger(nodeStateFiles(stateDir), "", "vault").setRights(config);
}

/** The agent state folder (`.bloommd`) on this machine, for the shared `AgentLedger`. */
export function nodeStateFiles(stateDir: string): AgentStateFiles {
  const full = (name: string) => join(stateDir, ...name.split("/"));
  const fetched = <T>(name: string, operation: () => Promise<T>) => withICloudDownload(`.bloommd/${name}`, full(name), operation);
  return {
    read: (name) => fetched(name, () => readFile(full(name), "utf8")).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return null;
      throw error;
    }),
    async write(name, text) {
      await mkdir(dirname(full(name)), { recursive: true });
      // Another process may read proposals or history right now.
      await fetched(name, () => writeAtomically(full(name), text));
    },
    async append(name, text) {
      await mkdir(dirname(full(name)), { recursive: true });
      await fetched(name, () => appendFile(full(name), text, "utf8"));
    },
    remove: (name) => rm(full(name), { force: true }),
    list: (dir) => fetched(dir, () => readdir(full(dir))).catch((error: unknown) => {
      if (error instanceof VaultFileNotDownloadedError) throw error;
      return [] as string[];
    }),
  };
}
