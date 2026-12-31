"use client";

import { DEFAULT_TEMPLATE_FOLDER, hasReadableFrontmatter, keepSource, normalizeFolderPath, normalizeMarkdownPath, parseFrontmatter, pdfPageUrl, selectTemplatePaths, workspaceLoadIssue, type CustomNoteTemplate, type WorkspaceFileInput, type WorkspaceLoadIssue } from "@bloommd/core/browser";

interface DirectoryPickerOptions {
  id?: string;
  mode?: "read" | "readwrite";
  startIn?: string;
}

interface PermissionCapableHandle {
  queryPermission?: (options: { mode: "read" | "readwrite" }) => Promise<PermissionState>;
  requestPermission?: (options: { mode: "read" | "readwrite" }) => Promise<PermissionState>;
}

type IterableDirectoryHandle = FileSystemDirectoryHandle & {
  entries: () => AsyncIterable<[string, FileSystemDirectoryHandle | FileSystemFileHandle]>;
};

declare global {
  interface Window {
    showDirectoryPicker?: (options?: DirectoryPickerOptions) => Promise<FileSystemDirectoryHandle>;
  }
}

export interface BrowserWorkspaceEntry {
  path: string;
  name: string;
}

async function ensurePermission(handle: FileSystemHandle, mode: "read" | "readwrite"): Promise<boolean> {
  const permissionHandle = handle as FileSystemHandle & PermissionCapableHandle;
  if (!permissionHandle.queryPermission || !permissionHandle.requestPermission) return true;
  if (await permissionHandle.queryPermission({ mode }) === "granted") return true;
  return (await permissionHandle.requestPermission({ mode })) === "granted";
}

export class BrowserWorkspace {
  readonly name: string;
  private readonly files = new Map<string, FileSystemFileHandle>();
  private readonly resources = new Map<string, FileSystemFileHandle>();

  constructor(private readonly root: FileSystemDirectoryHandle) {
    this.name = root.name;
  }

  async refresh(): Promise<BrowserWorkspaceEntry[]> {
    this.files.clear();
    this.resources.clear();
    if (!(await ensurePermission(this.root, "read"))) throw new Error("Read access to the selected folder was denied.");

    const scan = async (directory: FileSystemDirectoryHandle, prefix: string): Promise<void> => {
      for await (const [name, handle] of (directory as IterableDirectoryHandle).entries()) {
        if (name.startsWith(".")) continue;
        const path = prefix ? `${prefix}/${name}` : name;
        if (handle.kind === "directory") await scan(handle as FileSystemDirectoryHandle, path);
        else {
          this.resources.set(path, handle as FileSystemFileHandle);
          if (/\.(md|markdown)$/i.test(name)) this.files.set(path, handle as FileSystemFileHandle);
        }
      }
    };

    await scan(this.root, "");
    return [...this.files.keys()].sort((a, b) => a.localeCompare(b)).map((path) => ({
      path,
      name: path.split("/").pop() ?? path,
    }));
  }

  /**
   * Reports what this workspace is currently allowed to do.
   *
   * Without this the UI can only find out by trying: the first failed save is a poor moment to
   * learn that the folder was opened read-only. `queryPermission` deliberately does not prompt —
   * asking on load would train people to click through a dialog they did not trigger.
   */
  async permissionState(): Promise<"readwrite" | "read" | "denied"> {
    const handle = this.root as FileSystemHandle & PermissionCapableHandle;
    // Browsers without the Permissions API on handles grant whatever the picker returned.
    if (!handle.queryPermission) return "readwrite";
    if ((await handle.queryPermission({ mode: "readwrite" })) === "granted") return "readwrite";
    if ((await handle.queryPermission({ mode: "read" })) === "granted") return "read";
    return "denied";
  }

  /** Prompts for write access. Must be called from a user gesture or the browser refuses. */
  async requestWriteAccess(): Promise<boolean> {
    return ensurePermission(this.root, "readwrite");
  }

  async read(path: string): Promise<string> {
    const handle = this.files.get(path);
    if (!handle) throw new Error(`Markdown file is not part of this workspace: ${path}`);
    return (await handle.getFile()).text();
  }

  /** Paths of every non-hidden file in the folder, Markdown or not; used to check links to attachments. */
  resourcePaths(): string[] {
    return [...this.resources.keys()].sort((a, b) => a.localeCompare(b));
  }

  resolvePath(path: string): string | null {
    if (this.resources.has(path)) return path;
    const normalized = path.replace(/^\.\//, "");
    if (this.resources.has(normalized)) return normalized;
    const matches = [...this.resources.keys()].filter((entry) => entry.endsWith(`/${normalized}`) || entry === normalized);
    return matches.length === 1 ? matches[0]! : null;
  }

  /**
   * Opens an attachment from the workspace.
   *
   * The file is handed to the browser as an object URL built from the local handle. Nothing is
   * uploaded and no request leaves the machine — the bytes never go anywhere the user did not put
   * them. That property is the whole point of local handoff, so it is asserted by a test rather
   * than left as an implementation detail someone could quietly change.
   */
  async openResource(path: string, page?: number): Promise<void> {
    const resolved = this.resolvePath(path);
    const handle = resolved ? this.resources.get(resolved) : null;
    if (!handle) throw new Error(`File is not part of this workspace: ${path}`);
    const url = await this.resourceObjectUrl(resolved ?? path);
    // `#page=n` is read by the browser's PDF viewer; other viewers ignore it and show the file.
    window.open(page ? pdfPageUrl(url, page) : url, "_blank", "noopener,noreferrer");
    window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
  }

  async resourceObjectUrl(path: string): Promise<string> {
    return URL.createObjectURL(await this.resourceFile(path));
  }

  /** The file itself, for callers that need its bytes as well as a URL to show it. */
  async resourceFile(path: string): Promise<File> {
    const resolved = this.resolvePath(path);
    const handle = resolved ? this.resources.get(resolved) : null;
    if (!handle) throw new Error(`File is not part of this workspace: ${path}`);
    return handle.getFile();
  }

  /**
   * Walks to a folder, optionally creating the segments on the way.
   *
   * The path is validated with the same rule the file store uses, so a browser workspace cannot be
   * talked into `../` any more than a local one can — the File System Access API would happily
   * accept a segment named `..` as a literal directory name otherwise.
   */
  private async directoryFor(folderPath: string, create: boolean): Promise<FileSystemDirectoryHandle> {
    const normalized = normalizeFolderPath(folderPath);
    let directory = this.root;
    for (const segment of normalized.split("/")) {
      directory = await directory.getDirectoryHandle(segment, { create });
    }
    return directory;
  }

  /**
   * Creates a folder in the workspace.
   *
   * A real subdirectory, not metadata — the structure has to survive being opened in Obsidian or
   * committed to git, which is the whole reason folders are folders here.
   */
  async createFolder(folderPath: string): Promise<string> {
    if (!(await ensurePermission(this.root, "readwrite"))) {
      throw new Error("Schreibzugriff auf diesen Ordner wurde abgelehnt.");
    }
    const normalized = normalizeFolderPath(folderPath);
    await this.directoryFor(normalized, true);
    return normalized;
  }

  /**
   * Creates an empty Markdown file, optionally inside a folder.
   *
   * Refuses to overwrite: a "new file" action that silently replaces an existing one is how people
   * lose work they cannot get back, since the browser has no trash.
   */
  async createFile(path: string, markdown: string): Promise<string> {
    if (!(await ensurePermission(this.root, "readwrite"))) {
      throw new Error("Schreibzugriff auf diesen Ordner wurde abgelehnt.");
    }
    const normalized = normalizeMarkdownPath(path);
    if (this.files.has(normalized)) throw new Error(`Diese Datei gibt es bereits: ${normalized}`);

    const slash = normalized.lastIndexOf("/");
    const directory = slash === -1 ? this.root : await this.directoryFor(normalized.slice(0, slash), true);
    const name = normalized.slice(slash + 1);

    const handle = await directory.getFileHandle(name, { create: true });
    const writable = await handle.createWritable();
    try {
      await writable.write(markdown);
      await writable.close();
    } catch (error) {
      await writable.abort();
      throw error;
    }
    this.files.set(normalized, handle);
    this.resources.set(normalized, handle);
    return normalized;
  }

  /**
   * The user's own note templates: the `.md` files directly inside the template folder at the root
   * of the workspace, as found by the last refresh. Without such a folder there are none.
   */
  async readTemplates(folder: string = DEFAULT_TEMPLATE_FOLDER): Promise<CustomNoteTemplate[]> {
    const paths = selectTemplatePaths([...this.files.keys()], folder);
    return Promise.all(paths.map(async (path) => ({ path, content: await this.read(path) })));
  }

  /** Folder paths in the workspace, derived from the files found during the last refresh. */
  folders(): string[] {
    const found = new Set<string>();
    for (const path of this.files.keys()) {
      const parts = path.split("/");
      for (let index = 1; index < parts.length; index += 1) found.add(parts.slice(0, index).join("/"));
    }
    return [...found].sort((a, b) => a.localeCompare(b));
  }

  /** The text of each note as the screen last took it over or this workspace wrote it, without a byte order mark. */
  private readonly known = new Map<string, string>();

  /** Says which state of a note is now on screen; `write` refuses to replace any other one (#1285). */
  adopt(path: string, markdown: string): void {
    this.known.set(path, markdown.replace(/^\uFEFF/, ""));
  }

  async write(path: string, markdown: string): Promise<void> {
    const handle = this.files.get(path);
    if (!handle) throw new Error(`Markdown file is not part of this workspace: ${path}`);
    if (!(await ensurePermission(handle, "readwrite"))) throw new Error("Write access to this Markdown file was denied.");
    // `File.text()` drops a byte order mark; decoding the bytes keeps it, so it is written back.
    const previous = new TextDecoder("utf-8", { ignoreBOM: true }).decode(await (await handle.getFile()).arrayBuffer());
    const stored = previous.replace(/^\uFEFF/, "");
    const known = this.known.get(path);
    if (known !== undefined && known !== stored) throw new FolderFileChangedError(stored);
    if (!hasReadableFrontmatter(previous.replace(/^\uFEFF/, ""))) {
      throw new Error(`Not saved: the YAML header of ${path} is invalid. The file stays unchanged.`);
    }
    const writable = await handle.createWritable();
    try {
      // Only what changed is written anew; the rest keeps the bytes of the file (#1263).
      const next = keepSource(path, previous, markdown);
      await writable.write(next);
      await writable.close();
      this.adopt(path, next);
    } catch (error) {
      await writable.abort();
      throw error;
    }
  }
}

/** The file was changed by another program since it was opened; `theirs` is what it holds now. */
export class FolderFileChangedError extends Error {
  constructor(readonly theirs: string) {
    super("The file was changed since it was opened.");
    this.name = "FolderFileChangedError";
  }
}

/** Carries out the choice of the conflict dialog for a folder note; "reload" only needs the file read again. */
export async function resolveFolderConflict(
  workspace: BrowserWorkspace,
  conflict: { path: string; mine: string; theirs: string },
  resolution: "reload" | "keep-mine" | "save-copy",
  copy: (markdown: string) => string = (markdown) => markdown,
): Promise<void> {
  if (resolution === "keep-mine") {
    // Replaces only the version the dialog showed; a later change is asked about again.
    workspace.adopt(conflict.path, conflict.theirs);
    await workspace.write(conflict.path, conflict.mine);
  } else if (resolution === "save-copy") {
    await workspace.createFile(`${conflict.path.replace(/\.md$/i, "")}-kopie-${Date.now()}.md`, copy(conflict.mine));
  }
}

/**
 * Shows the file again after the conflict dialog. After "reload" the own version is stored nowhere, so it stays
 * unsaved until the file is on screen; `hold` only keeps it from being saved while it is read, and returns the release.
 */
export async function rereadAfterFolderConflict(
  resolution: "reload" | "keep-mine" | "save-copy",
  screen: { markSaved: () => void; hold: () => () => void; reread: () => Promise<void> },
): Promise<void> {
  if (resolution !== "reload") screen.markSaved();
  const release = screen.hold();
  try {
    await screen.reread();
  } finally {
    release();
  }
}

/** The notes of a folder for the map and its views. A note with a broken YAML header is reported instead of failing them all. */
export async function readFolderNotes(
  workspace: BrowserWorkspace,
  entries: BrowserWorkspaceEntry[],
): Promise<{ files: WorkspaceFileInput[]; issues: WorkspaceLoadIssue[] }> {
  const files: WorkspaceFileInput[] = [];
  const issues: WorkspaceLoadIssue[] = [];
  for (const { path } of entries) {
    let markdown = "";
    try {
      markdown = await workspace.read(path);
    } catch (error) {
      // A single unreadable file must not cost the whole map; it simply has no content to offer.
      console.warn("[BloomMD] A file could not be read:", error instanceof Error ? error.name : "unknown");
    }
    try {
      parseFrontmatter(markdown);
      files.push({ path, markdown });
    } catch (error) {
      issues.push(workspaceLoadIssue(path, error));
    }
  }
  return { files, issues };
}

export function supportsBrowserWorkspaces(): boolean {
  return typeof window !== "undefined" && typeof window.showDirectoryPicker === "function";
}

export async function openBrowserWorkspace(): Promise<BrowserWorkspace> {
  if (!window.showDirectoryPicker) throw new Error("This browser does not support local folder workspaces.");
  const handle = await window.showDirectoryPicker({ id: "bloommd-workspace", mode: "readwrite" });
  const workspace = new BrowserWorkspace(handle);
  await workspace.refresh();
  return workspace;
}
