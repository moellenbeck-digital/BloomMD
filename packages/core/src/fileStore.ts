import { reconcileDocumentIds } from "./reconcile-document";
import { applySavedNodeIds, moveSavedNodeIds, removeSavedNodeIds, writeSavedNodeIds } from "./saved-node-ids";
import { constants } from "node:fs";
import { randomUUID } from "node:crypto";
import { access, chmod, copyFile, mkdir, open, readdir, readFile, rename, rm, stat, writeFile, unlink  } from "node:fs/promises";
import { FileLockUnavailableError, realPathOf, withFileLock } from "./file-lock";
import { basename, dirname, join, relative, resolve } from "node:path";
import { assertPathInDirectory, normalizeMarkdownFilename, resolveMarkdownPath, normalizeMarkdownPath, normalizeFolderPath, resolveFolderPath } from "./paths";
import { parseFile, serializeToMarkdown } from "./parser";
import { hasReadableFrontmatter } from "./frontmatter";
import { NOTE_HISTORY_LIMIT, sortRevisionsNewestFirst, type NoteRevision } from "./note-history";
import { moveSyncLineageFile, removeSyncLineageFile, syncLineageDirectory } from "./sync-lineage-file";
import { DEFAULT_TEMPLATE_FOLDER, selectTemplatePaths, type CustomNoteTemplate } from "./note-templates";
import { buildWorkspaceMindMap, WorkspaceDocumentCache } from "./workspace-document";
import type {
  FileStoreConfig,
  MindMapDocument,
  MindMapListEntry,
} from "./types";
import type { WorkspaceFileInput } from "./workspace-graph";

export interface FileWriteOptions {
  /**
   * Runs under the file's lock, directly before the write, with the content then on disk (null: no
   * file). Throw to abort: nothing is written or backed up and `write` rejects with that error. It
   * must not take the lock of the same file again (no `FileStore` change, no `withFileLock`). If the
   * lock folder cannot be used, it still runs, but without protection against other processes.
   */
  precondition?: (currentMarkdown: string | null) => void | Promise<void>;
  /**
   * The ids of `doc` that a device gave these nodes itself (#1286). They are kept beside the note for
   * the sync server, see `withSavedNodeIds`. A write without them drops what was kept before.
   */
  nodeIds?: ReadonlySet<string>;
}

/** Called only by explicitly tolerant readers; strict readers still reject failed entries. */
export type FileReadIssueHandler = (path: string, error: unknown) => void;

const BACKUP_SUFFIX = ".bak";
const BACKUP_TIMESTAMP = /^(\d{4}-\d{2}-\d{2}T\d{2})-(\d{2})-(\d{2})-(\d{3}Z)$/;

/** `2026-11-03T09-15-02-123Z` (the form used in backup file names) → `2026-11-03T09:15:02.123Z`. */
function backupTimestampToIso(stamp: string): string | null {
  const match = BACKUP_TIMESTAMP.exec(stamp);
  if (!match) return null;
  const iso = `${match[1]}:${match[2]}:${match[3]}.${match[4]}`;
  return Number.isNaN(Date.parse(iso)) ? null : iso;
}

/**
 * Replaces the content through a temp file next to the target: a reader, also one that takes no lock,
 * sees the old or the new content, never an empty or half written file. A link keeps pointing at its
 * file, the file keeps its permissions and a read-only file is still refused. `mustExist` never
 * creates the file (ENOENT instead).
 */
async function replaceFile(filePath: string, content: string | Buffer, mustExist = false): Promise<void> {
  const resolved = await realPathOf(filePath).catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code === "ENOENT" && !mustExist) return null;
    throw error;
  });
  if (resolved === null && mustExist) throw Object.assign(new Error(`ENOENT: no such file or directory, '${filePath}'`), { code: "ENOENT" });
  const target = resolved ?? filePath;
  const existing = await stat(target).catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code === "ENOENT" && !mustExist) return null;
    throw error;
  });
  if (existing) await access(target, constants.W_OK);
  // Hidden and not `.md`, so lists and watchers never take it for a note.
  const temp = join(dirname(target), `.${randomUUID()}.bloommd-tmp`);
  try {
    // The target's permissions from the start; `chmod` below restores what the umask took away.
    const handle = await open(temp, "wx", existing ? existing.mode & 0o777 : 0o666);
    try {
      await handle.writeFile(content);
      await handle.sync();
    } finally {
      await handle.close();
    }
    if (existing) await chmod(temp, existing.mode & 0o7777);
    // Deleted by a program that takes no lock while the temp file was written: do not bring it back.
    if (mustExist) await stat(target);
    await rename(temp, target);
  } finally {
    // Gone after the rename; left over only when something failed.
    await rm(temp, { force: true });
  }
}

export class FileStore {
  private workspaceCache = new WorkspaceDocumentCache();
  private baseDir: string;
  private backupsEnabled: boolean;
  private parsedFiles = new Map<string, { raw: string; result: { document: MindMapDocument } | { error: unknown } }>();

  /** Compare content, not timestamps: external editors may preserve mtime and file size. */
  private async readParsed(filename: string): Promise<MindMapDocument> {
    const filePath = resolveMarkdownPath(this.baseDir, filename);
    const raw = await readFile(filePath, "utf-8");
    const cached = this.parsedFiles.get(filename);
    if (cached?.raw === raw) {
      if ("document" in cached.result) return cached.result.document;
      throw cached.result.error;
    }
    this.parsedFiles.delete(filename);
    try {
      const parsed = parseFile(filePath, raw);
      const document = cached && "document" in cached.result ? reconcileDocumentIds(parsed, cached.result.document) : parsed;
      this.parsedFiles.set(filename, { raw, result: { document } });
      return document;
    } catch (error) {
      this.parsedFiles.set(filename, { raw, result: { error } });
      throw error;
    }
  }

  private pruneParsedFiles(files: Array<{ name: string }>): void {
    const names = new Set(files.map((file) => file.name));
    for (const name of this.parsedFiles.keys()) {
      if (!names.has(name)) this.parsedFiles.delete(name);
    }
  }

  constructor(config: FileStoreConfig) {
    this.baseDir = config.baseDir;
    this.backupsEnabled = config.backupsEnabled ?? true;
  }

  /**
   * Creates a folder inside the workspace.
   *
   * Folders are plain subdirectories, so the structure survives being opened in Obsidian, committed
   * to git or listed in a terminal. Returns the normalized relative path.
   */
  async createFolder(folderPath: string): Promise<string> {
    const relative = normalizeFolderPath(folderPath);
    await mkdir(resolveFolderPath(this.baseDir, relative), { recursive: true });
    return relative;
  }

  /** Folder paths relative to the workspace, sorted, excluding hidden directories. */
  async listFolders(): Promise<string[]> {
    const walk = async (prefix: string): Promise<string[]> => {
      const entries = await readdir(join(this.baseDir, prefix), { withFileTypes: true }).catch(() => []);
      const found: string[] = [];
      for (const entry of entries) {
        if (!entry.isDirectory() || entry.name.startsWith(".") || entry.name === "node_modules") continue;
        const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
        found.push(relative, ...await walk(relative));
      }
      return found;
    };
    return (await walk("")).sort((a, b) => a.localeCompare(b));
  }


  /**
   * The user's own note templates: the `.md` files directly inside `folder` at the workspace root
   * (sub-folders are not searched). A workspace without that folder has no templates, which is not
   * an error; any other read failure is.
   */
  async readTemplates(folder: string = DEFAULT_TEMPLATE_FOLDER): Promise<CustomNoteTemplate[]> {
    const folderName = normalizeFolderPath(folder);
    let entries;
    try {
      entries = await readdir(resolveFolderPath(this.baseDir, folderName), { withFileTypes: true });
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT" || code === "ENOTDIR") return [];
      throw error;
    }
    const paths = selectTemplatePaths(
      entries.filter((entry) => entry.isFile()).map((entry) => `${folderName}/${entry.name}`),
      folderName,
    );
    return Promise.all(paths.map(async (path) => ({
      path,
      content: await readFile(join(this.baseDir, path), "utf-8"),
    })));
  }

  /** Markdown files as workspace-relative paths, so files inside folders are listed too. */
  private async collectMarkdownFiles(prefix: string, onIssue?: FileReadIssueHandler): Promise<Array<{ name: string }>> {
    const entries = await readdir(join(this.baseDir, prefix), { withFileTypes: true }).catch((error: unknown) => {
      // A failed workspace root is never an empty workspace.
      if (!onIssue || !prefix) throw error;
      onIssue(prefix, error);
      return [];
    });
    const found: Array<{ name: string }> = [];
    for (const entry of entries) {
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
        found.push(...await this.collectMarkdownFiles(relative, onIssue));
      } else if (entry.isFile() && /\.(md|markdown)$/i.test(entry.name)) {
        found.push({ name: relative });
      }
    }
    return found;
  }

  async list(onIssue?: FileReadIssueHandler): Promise<MindMapListEntry[]> {
    const mdFiles = await this.collectMarkdownFiles("", onIssue);
    this.pruneParsedFiles(mdFiles);

    const results: MindMapListEntry[] = [];

    for (const file of mdFiles) {
      try {
        if (normalizeMarkdownPath(file.name) !== file.name) {
          throw new Error("Existing path cannot be normalized without changing its name");
        }
        const document = await this.readParsed(file.name);
        results.push({ filename: file.name, frontmatter: structuredClone(document.frontmatter) });
      } catch (error) {
        if (!onIssue) throw error;
        onIssue(file.name, error);
      }
    }

    return results;
  }

  async read(filename: string): Promise<MindMapDocument> {
    // Documents returned to editors are mutable; never expose the cached snapshot.
    return structuredClone(await this.readParsed(normalizeMarkdownPath(filename)));
  }

  async readWorkspaceMindMap(title = "Workspace", onIssue?: FileReadIssueHandler): Promise<MindMapDocument> {
    const mdFiles = await this.collectMarkdownFiles("", onIssue);
    this.pruneParsedFiles(mdFiles);
    const files: WorkspaceFileInput[] = [];
    const parsedDocuments = new Map<string, MindMapDocument>();
    for (const file of mdFiles) {
      try {
        if (normalizeMarkdownPath(file.name) !== file.name) {
          throw new Error("Existing path cannot be normalized without changing its name");
        }
        const document = await this.readParsed(file.name);
        parsedDocuments.set(file.name, document);
        files.push({ path: file.name, markdown: document.rawMarkdown });
      } catch (error) {
        if (!onIssue) throw error;
        onIssue(file.name, error);
      }
    }
    return buildWorkspaceMindMap(files, { title, source: this.baseDir, parsedDocuments, cache: this.workspaceCache });
  }

  async write(doc: MindMapDocument, options: FileWriteOptions = {}): Promise<void> {
    await this.writeDocument(doc, false, options);
  }

  /**
   * Reads, changes and writes a note under one lock, so no other change can fall in between. `change`
   * gets the content on disk and returns what to save, or null to leave the file as it is. Like a
   * precondition it must not take the lock of the same file again.
   */
  async update(filename: string, change: (current: MindMapDocument) => MindMapDocument | null): Promise<void> {
    const filePath = resolveMarkdownPath(this.baseDir, normalizeMarkdownPath(filename));
    await this.locked(filePath, async () => {
      const next = change(await this.read(filename));
      if (next) await this.commitDocument({ ...next, filePath }, filePath, false);
    });
  }

  /**
   * Like `write`, but never creates the file: false when it is not there (deleted or renamed since it
   * was read). Checked under the lock, and again right before the file is replaced.
   */
  async overwrite(doc: MindMapDocument): Promise<boolean> {
    try {
      await this.writeDocument(doc, true);
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
      throw error;
    }
  }

  private async writeDocument(doc: MindMapDocument, mustExist: boolean, { precondition, nodeIds }: FileWriteOptions = {}): Promise<void> {
    const filePath = assertPathInDirectory(this.baseDir, doc.filePath);
    // An agent in another process must not write between its version check and this save (#1260).
    await this.locked(filePath, async () => {
      if (precondition) {
        await precondition(await readFile(filePath, "utf-8").catch((error: unknown) => {
          if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
          throw error;
        }));
      }
      await this.commitDocument(doc, filePath, mustExist, nodeIds);
    });
  }

  /** The write itself; the caller holds the lock of `filePath`. */
  private async commitDocument(doc: MindMapDocument, filePath: string, mustExist: boolean, nodeIds?: ReadonlySet<string>): Promise<void> {
    if (doc.derived?.kind === "workspace") {
      throw new Error("Workspace maps are derived views and cannot be saved as one Markdown file.");
    }
    const markdown = serializeToMarkdown(doc);
    // A broken header means the editor never loaded this file, so saving would replace unseen content (#1261).
    const existing = await readFile(filePath, "utf-8").catch((error: unknown) => {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    });
    if (existing !== null && !hasReadableFrontmatter(existing)) {
      throw new Error("Not saved: the YAML header of this note is invalid. The file stays unchanged.");
    }
    await this.backupExistingFile(filePath);
    const filename = this.noteName(filePath);
    // Dropped first: a write that stops halfway leaves no ids rather than those of another content.
    await this.followSavedNodeIds(() => removeSavedNodeIds(this.baseDir, filename));
    await replaceFile(filePath, markdown, mustExist);
    // This exact write, unlike an external change, proves identity even for identical duplicates.
    const saved = structuredClone(doc);
    saved.rawMarkdown = markdown;
    const written = parseFile(filePath, markdown);
    saved.frontmatter.updated = written.frontmatter.updated;
    if (nodeIds?.size) await this.followSavedNodeIds(() => writeSavedNodeIds(this.baseDir, filename, doc, written, nodeIds));
    this.parsedFiles.set(filename, { raw: markdown, result: { document: saved } });
  }

  async delete(filename: string): Promise<void> {
    const filePath = resolveMarkdownPath(this.baseDir, filename);
    await this.locked(filePath, async () => {
      await unlink(filePath);
      await this.followSavedNodeIds(() => removeSavedNodeIds(this.baseDir, this.noteName(filePath)));
    });
    await this.followSyncHistory(normalizeMarkdownPath(filename), null);
  }

  /** Renames or moves a note. The caller has checked that nothing is at the target. */
  async rename(filename: string, newFilename: string): Promise<void> {
    const from = resolveMarkdownPath(this.baseDir, filename);
    const to = resolveMarkdownPath(this.baseDir, newFilename);
    // Both names share one lock when only case or Unicode form changes. Sorted, so two renames cannot wait for each other.
    const [first, second] = [from, to].sort();
    const move = async () => {
      await rename(from, to);
      await this.followSavedNodeIds(() => moveSavedNodeIds(this.baseDir, this.noteName(from), this.noteName(to)));
    };
    await this.locked(first!, from.normalize("NFC").toLowerCase() === to.normalize("NFC").toLowerCase() ? move : () => this.locked(second!, move));
    await this.followSyncHistory(normalizeMarkdownPath(filename), normalizeMarkdownPath(newFilename));
  }

  /** A note's path below the workspace, as the sync server names its room. */
  private noteName(filePath: string): string {
    return relative(resolve(this.baseDir), filePath).split("\\").join("/");
  }

  /** The saved ids are a hint only: the note is what counts, so a failure here is logged and nothing else. */
  private async followSavedNodeIds(task: () => Promise<void>): Promise<void> {
    try {
      await task();
    } catch (error) {
      console.warn("[BloomMD] Saved node ids could not be updated:", (error as NodeJS.ErrnoException).code ?? (error as Error).name);
    }
  }

  /**
   * `document`, freshly read, with the node ids the device saved it with (#1286). Unchanged when there
   * are none, they cannot be read or they belong to other content.
   */
  async withSavedNodeIds(filename: string, document: MindMapDocument): Promise<MindMapDocument> {
    return applySavedNodeIds(this.baseDir, this.noteName(resolveMarkdownPath(this.baseDir, normalizeMarkdownPath(filename))), document);
  }

  /**
   * Removes or moves the sync server's history of a note (#986). The note itself is already deleted
   * or renamed, so a failure is only logged: reporting it would call a done change failed.
   */
  private async followSyncHistory(filename: string, newFilename: string | null): Promise<void> {
    const directory = syncLineageDirectory(this.baseDir);
    try {
      if (newFilename === null) await removeSyncLineageFile(directory, filename);
      else await moveSyncLineageFile(directory, filename, newFilename);
    } catch (error) {
      console.warn("[BloomMD] Sync history file could not be cleaned up:", (error as NodeJS.ErrnoException).code ?? (error as Error).name);
    }
  }

  /**
   * The version history of one note: the backups `write()` made before each overwrite, newest
   * first, at most `NOTE_HISTORY_LIMIT` of them. Empty for a note that was never overwritten.
   */
  async listBackups(filename: string): Promise<NoteRevision[]> {
    return this.readBackups(resolveMarkdownPath(this.baseDir, filename));
  }

  /** The Markdown of one backup; null when `id` is none of the note's backups (it never names a path). */
  async readBackup(filename: string, id: string): Promise<string | null> {
    const filePath = resolveMarkdownPath(this.baseDir, filename);
    const entry = (await this.readBackups(filePath)).find((candidate) => candidate.id === id);
    return entry ? readFile(join(this.backupDirFor(filePath), entry.id), "utf-8") : null;
  }

  /**
   * Makes a backup the current version of the note. Restoring is a write like any other: the
   * version it replaces is backed up first (even when automatic backups are off, because restoring
   * must never lose anything), so it shows up in the history and can be restored again.
   * `id` is an entry of `listBackups`; anything else is refused, so it can never name a path.
   */
  async restoreBackup(filename: string, id: string): Promise<MindMapDocument> {
    const restore = await this.beginRestore(filename, id);
    await restore.commit();
    return restore.document;
  }

  /**
   * `restoreBackup` in two steps, for a caller that can still fail after the file was replaced (#562):
   * the file is the restored version at once and the replaced one is in the history, but nothing is
   * pruned yet. `undo` puts the file back exactly as it was and removes the history entry the restore
   * made, so the history is what it was before and the restored version stays listed; `commit`
   * applies `NOTE_HISTORY_LIMIT` as a normal write would.
   */
  async beginRestore(filename: string, id: string): Promise<{ document: MindMapDocument; undo(): Promise<void>; commit(): Promise<void> }> {
    const normalized = normalizeMarkdownPath(filename);
    const filePath = resolveMarkdownPath(this.baseDir, normalized);
    const markdown = await this.readBackup(normalized, id);
    if (markdown === null) throw new Error("BACKUP_NOT_FOUND");
    // A backup that no longer parses must not replace a note that does.
    parseFile(filePath, markdown);
    const { previous, created } = await this.locked(filePath, async () => {
      const previous = await readFile(filePath).catch((error: unknown) => {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
        throw error;
      });
      const created = await this.backupExistingFile(filePath, true, false);
      await this.followSavedNodeIds(() => removeSavedNodeIds(this.baseDir, this.noteName(filePath)));
      await replaceFile(filePath, markdown);
      return { previous, created };
    });
    const document = await this.read(normalized);
    return {
      document,
      undo: async () => {
        await this.locked(filePath, async () => {
          if (previous) await replaceFile(filePath, previous);
          else await unlink(filePath).catch(() => undefined);
        });
        if (created) {
          await unlink(join(this.backupDirFor(filePath), created)).catch((error: unknown) => {
            if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
          });
        }
      },
      commit: () => this.pruneBackups(filePath),
    };
  }

  /**
   * The lock the agents use, around one change of `filePath`. Without a usable lock folder (e.g. a
   * container without a home folder) the change still happens: a user's save must not be lost.
   */
  private async locked<T>(filePath: string, task: () => Promise<T>): Promise<T> {
    try {
      return await withFileLock(filePath, task);
    } catch (error) {
      if (!(error instanceof FileLockUnavailableError)) throw error;
      console.warn("[BloomMD] Saving without the cross-process lock:", error.message);
      return task();
    }
  }

  /**
   * Backups live in `.bloommd/backups`, in the same sub-folder as their note, so two notes that
   * share a file name in different folders keep separate histories (and separate retention).
   * Notes at the top keep the flat layout earlier versions used. Backups that earlier versions
   * made for notes inside folders sit in the flat directory under the bare file name; they cannot
   * be told apart from another folder's note and are not part of any history.
   */
  private backupDirFor(filePath: string): string {
    return join(this.baseDir, ".bloommd", "backups", relative(resolve(this.baseDir), dirname(filePath)));
  }

  private async readBackups(filePath: string): Promise<NoteRevision[]> {
    const dir = this.backupDirFor(filePath);
    const prefix = `${basename(filePath)}.`;
    let names: string[];
    try {
      names = await readdir(dir);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
    const found: NoteRevision[] = [];
    for (const name of names) {
      if (!name.startsWith(prefix) || !name.endsWith(BACKUP_SUFFIX)) continue;
      const replacedAt = backupTimestampToIso(name.slice(prefix.length, -BACKUP_SUFFIX.length));
      if (!replacedAt) continue;
      try {
        found.push({ id: name, source: "local", replacedAt, size: (await stat(join(dir, name))).size });
      } catch (error) {
        // Removed while listing (another write pruned it): it is not part of the history any more.
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
    }
    return sortRevisionsNewestFirst(found);
  }

  /**
   * Copies the file that is about to be overwritten to `.bloommd/backups` and keeps the newest
   * `NOTE_HISTORY_LIMIT` backups of that note; older ones are removed here, when a new one is made.
   */
  private async backupExistingFile(filePath: string, force = false, prune = true): Promise<string | null> {
    if (!this.backupsEnabled && !force) return null;

    try {
      await access(filePath);
    } catch {
      return null;
    }

    const backupDir = this.backupDirFor(filePath);
    await mkdir(backupDir, { recursive: true });

    const used = await this.createBackupFile(filePath, Date.now(), (target) => copyFile(filePath, target, constants.COPYFILE_EXCL));
    if (used === null) return null;
    if (prune) await this.pruneBackups(filePath);
    return `${basename(filePath)}.${new Date(used).toISOString().replace(/[:.]/g, "-")}${BACKUP_SUFFIX}`;
  }

  /**
   * Puts versions of a note into its history that were never the file on disk (#261): the two
   * starting versions of an offline merge with a conflict. They are ordinary backups, so the history
   * lists and restores them like any other and `NOTE_HISTORY_LIMIT` applies. They are written in the
   * given order, each at least one millisecond after the one before, so the later one is the newer
   * entry. Written even when automatic backups are off, like restoring does.
   */
  async addBackups(filename: string, versions: readonly string[], at: number = Date.now()): Promise<void> {
    const filePath = resolveMarkdownPath(this.baseDir, filename);
    await mkdir(this.backupDirFor(filePath), { recursive: true });
    let from = at;
    for (const markdown of versions) {
      const used = await this.createBackupFile(filePath, from, (target) => writeFile(target, markdown, { encoding: "utf-8", flag: "wx" }));
      if (used === null) break;
      from = used + 1;
    }
    await this.pruneBackups(filePath);
  }

  /**
   * Keeps a state that could not be written because its note is gone, as one entry of the note's
   * history. Pass the returned value again to replace that entry with a newer state, so that further
   * saves do not push older versions out of the history.
   */
  async keepUnwritten(filename: string, markdown: string, entry?: number): Promise<number> {
    const filePath = resolveMarkdownPath(this.baseDir, filename);
    const backupDir = this.backupDirFor(filePath);
    await mkdir(backupDir, { recursive: true });
    if (entry !== undefined) {
      const timestamp = new Date(entry).toISOString().replace(/[:.]/g, "-");
      await writeFile(join(backupDir, `${basename(filePath)}.${timestamp}${BACKUP_SUFFIX}`), markdown, "utf-8");
      return entry;
    }
    const used = await this.createBackupFile(filePath, Date.now(), (target) => writeFile(target, markdown, { encoding: "utf-8", flag: "wx" }));
    if (used === null) throw new Error("The unsaved state could not be kept.");
    await this.pruneBackups(filePath);
    return used;
  }

  /**
   * Creates the next free backup file from `from` (epoch ms) on: two writes within one millisecond
   * would share a name, the later one moves on to the next free one. Returns the millisecond used,
   * null when the directory is gone.
   */
  private async createBackupFile(filePath: string, from: number, create: (target: string) => Promise<void>): Promise<number | null> {
    const backupDir = this.backupDirFor(filePath);
    const filename = basename(filePath);
    for (let at = from; ; at += 1) {
      const timestamp = new Date(at).toISOString().replace(/[:.]/g, "-");
      try {
        await create(join(backupDir, `${filename}.${timestamp}${BACKUP_SUFFIX}`));
        return at;
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        if (code === "ENOENT") return null;
        if (code !== "EEXIST") throw err;
      }
    }
  }

  /** A backup that cannot be removed must not fail the save it belongs to; the next write retries. */
  private async pruneBackups(filePath: string): Promise<void> {
    const expired = (await this.readBackups(filePath)).slice(NOTE_HISTORY_LIMIT);
    for (const entry of expired) {
      try {
        await unlink(join(this.backupDirFor(filePath), entry.id));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
        console.warn("[BloomMD] Old backup could not be removed:", entry.id, error instanceof Error ? error.message : error);
      }
    }
  }
}

export { normalizeMarkdownFilename, resolveMarkdownPath };
