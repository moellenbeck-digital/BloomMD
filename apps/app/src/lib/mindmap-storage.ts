import { createHash } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { access } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { FileStore, type FileReadIssueHandler, type FileWriteOptions } from "@bloommd/core/file-store";
import { parseFile } from "@bloommd/core/parser";
import { normalizeMarkdownFilename, normalizeMarkdownPath, resolveMarkdownPath } from "@bloommd/core/paths";
import type { MindMapDocument, MindMapListEntry } from "@bloommd/core/types";
import type { NoteRevision } from "@bloommd/core/note-history";
import { getApiRequestIdentity, type ApiRequestIdentity } from "./auth";
import { isAgentTokenIdentity, withAgentReadLimit } from "./agent-gate";
import { isE2EAuthBypassEnabled } from "./e2e-mode";
import { RequestSecurityError } from "./request-security";
import { workspaceForIdentity } from "./token-workspace";
import {
  isDatabaseConfigured,
  listCloudDocuments,
  listCloudRevisions,
  normalizeUuid,
  readCloudDocument,
  readCloudDocuments,
  getWorkspaceForUser,
  readCloudRevisionMarkdown,
  type WorkspaceRecord,
} from "./db";

export interface RestoreHandle {
  undo(): Promise<void>;
  commit(): Promise<void>;
}

export interface MindmapStorage {
  mode: "filesystem" | "database";
  workspace?: WorkspaceRecord;
  /** With `onIssue`, a folder skips and reports unreadable files; without it, one such file fails the whole list. */
  list(onIssue?: FileReadIssueHandler): Promise<MindMapListEntry[]>;
  read(filename: string): Promise<MindMapDocument>;
  /**
   * Many maps at once (cloud database only, #1364): one entry per name in the order given; `null` for a map that is not
   * there, cannot be parsed or is hidden by the read limit of an agent token — all the same answer.
   */
  readMany?(filenames: readonly string[]): Promise<Array<MindMapDocument | null>>;
  /** `options` reaches the file store (folders only). */
  write(doc: MindMapDocument, options?: FileWriteOptions): Promise<MindMapDocument>;
  /**
   * Folders only: reads, changes and writes under one lock. `change` returns null to leave the file
   * as it is.
   */
  update(filename: string, change: (current: MindMapDocument) => MindMapDocument | null): Promise<void>;
  rename(filename: string, newFilename: string): Promise<{ filename: string; version?: number }>;
  delete(filename: string): Promise<void>;
  /** The versions the saves of this note replaced, newest first. */
  history(filename: string): Promise<NoteRevision[]>;
  /** Markdown of one version of the note; null when `revisionId` is none of its versions. */
  readRevision(filename: string, revisionId: string): Promise<string | null>;
  /**
   * Makes a version the note's current one, keeping the replaced one in the history. Folders only:
   * a cloud note is restored like any other write, through the sync server. The handle lets the
   * caller take the restore back (`undo`: file and history as before, the version stays listed) or
   * finish it (`commit`: the history limit applies); a store without one has no way back.
   */
  restoreRevision(filename: string, revisionId: string): Promise<RestoreHandle | void>;
}

function workspaceIdFromRequest(request: Request) {
  const header = request.headers.get("X-BloomMD-Workspace-ID");
  if (header) return header;
  try {
    const queryWorkspace = new URL(request.url).searchParams.get("workspace");
    if (queryWorkspace) return queryWorkspace;
  } catch {
    // Fall through to the context cookie. Membership authorization still happens in the database.
  }
  const cookieHeader = request.headers.get("cookie") ?? "";
  const cookie = cookieHeader.split(";").map((part) => part.trim()).find((part) => part.startsWith("bloommd_workspace="));
  return cookie ? decodeURIComponent(cookie.slice("bloommd_workspace=".length)) : null;
}

const READ_ONLY_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

function filesystemScope(value: string) {
  return createHash("sha256").update(value).digest("hex").slice(0, 24);
}

async function createFilesystemStorage(scope?: string): Promise<MindmapStorage> {
  const root = resolve(/* turbopackIgnore: true */ process.cwd(), process.env.BLOOMMD_DIR || "./data");
  const baseDir = scope ? join(root, ".bloommd", "tenants", filesystemScope(scope)) : root;
  await mkdir(baseDir, { recursive: true });
  const store = new FileStore({ baseDir });

  return {
    mode: "filesystem",
    list: (onIssue) => store.list(onIssue),
    read: (filename) => store.read(filename),
    async write(doc, options) {
      const safeName = normalizeMarkdownPath(doc.filePath || "mindmap.md");
      const scopedPath = resolveMarkdownPath(baseDir, safeName);
      await mkdir(dirname(scopedPath), { recursive: true });
      const scopedDoc = { ...doc, filePath: scopedPath };
      await store.write(scopedDoc, options);
      return store.read(safeName);
    },
    update: (filename, change) => store.update(filename, change),
    async rename(filename, newFilename) {
      const safeName = normalizeMarkdownPath(filename);
      const safeNewName = normalizeMarkdownPath(newFilename);
      const newPath = resolveMarkdownPath(baseDir, safeNewName);
      try {
        await access(newPath);
        throw new Error("DOCUMENT_NAME_CONFLICT");
      } catch (error: unknown) {
        if (error instanceof Error && error.message === "DOCUMENT_NAME_CONFLICT") throw error;
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
      await store.rename(safeName, safeNewName);
      return { filename: safeNewName };
    },
    async delete(filename) {
      await store.delete(filename);
    },
    history: (filename) => store.listBackups(filename),
    readRevision: (filename, revisionId) => store.readBackup(filename, revisionId),
    async restoreRevision(filename, revisionId) {
      const { undo, commit } = await store.beginRestore(filename, revisionId);
      return { undo, commit };
    },
  };
}

async function createDatabaseStorage(userId: string, workspaceId: string | null | undefined, identity: ApiRequestIdentity): Promise<MindmapStorage> {
  // Only the workspace is needed here (its record and the membership check); the list of all maps `listCloudDocuments`
  // adds was read on every request and thrown away (#1364).
  const workspace = await getWorkspaceForUser(userId, workspaceId);

  const toDocument = (record: NonNullable<Awaited<ReturnType<typeof readCloudDocument>>>): MindMapDocument => ({
    ...parseFile(record.filename, record.markdown),
    storage: {
      mode: "database",
      documentId: record.id,
      workspaceId: record.workspaceId,
      version: record.version,
      permission: workspace.role === "viewer" ? "read" : "write",
    },
  });

  const storage: MindmapStorage = {
    mode: "database",
    workspace,
    async list() {
      const result = await listCloudDocuments(userId, workspace.id);
      return result.documents.map((document) => ({
        filename: document.filename,
        frontmatter: document.frontmatter as unknown as MindMapListEntry["frontmatter"],
      }));
    },
    async read(filename) {
      const record = await readCloudDocument(userId, normalizeMarkdownFilename(filename), workspace.id);
      if (!record) throw new Error("Document not found.");
      return toDocument(record);
    },
    async readMany(filenames) {
      // A name that cannot be a map name is `null`, as the single read refuses it; the rest goes to the database together.
      const names: string[] = [];
      const slots: number[] = [];
      filenames.forEach((filename, index) => {
        try {
          names.push(normalizeMarkdownFilename(filename));
          slots.push(index);
        } catch {
          // stays null
        }
      });
      const result: Array<MindMapDocument | null> = filenames.map(() => null);
      const records = await readCloudDocuments(userId, names, workspace.id);
      records.forEach((record, position) => {
        if (!record) return;
        try {
          result[slots[position]!] = toDocument(record);
        } catch {
          // A map that cannot be parsed is `null`, as a failing single read is a failed read.
        }
      });
      return result;
    },
    async write() {
      throw new Error("CLOUD_MUTATION_REQUIRES_SYNC_SERVER");
    },
    async update() {
      throw new Error("CLOUD_MUTATION_REQUIRES_SYNC_SERVER");
    },
    async rename() {
      throw new Error("CLOUD_MUTATION_REQUIRES_SYNC_SERVER");
    },
    async delete() {
      throw new Error("CLOUD_MUTATION_REQUIRES_SYNC_SERVER");
    },
    async history(filename) {
      const revisions = await listCloudRevisions(userId, normalizeMarkdownFilename(filename), workspace.id);
      return revisions.map((revision) => ({
        id: revision.id,
        source: "cloud" as const,
        replacedAt: revision.replacedAt,
        size: revision.size,
        version: revision.version,
        author: revision.author,
      }));
    },
    readRevision: (filename, revisionId) => readCloudRevisionMarkdown(userId, normalizeMarkdownFilename(filename), revisionId, workspace.id),
    async restoreRevision() {
      throw new Error("CLOUD_MUTATION_REQUIRES_SYNC_SERVER");
    },
  };
  // An agent token with `kein` for an area does not see its maps at all (#598); everyone else is not limited.
  return withAgentReadLimit(storage, identity, workspace.id);
}

export async function getMindmapStorage(request: Request, resolvedIdentity?: ApiRequestIdentity): Promise<MindmapStorage> {
  const identity = resolvedIdentity ?? await getApiRequestIdentity(request);
  if (!identity) throw new Error("Unauthorized");
  const userId = identity.userId;
  const workspaceId = workspaceForIdentity(identity, workspaceIdFromRequest(request));
  const cloudDisabled = process.env.BLOOMMD_STORAGE_MODE === "filesystem";

  if (!cloudDisabled && isDatabaseConfigured() && normalizeUuid(userId)) {
    return createDatabaseStorage(userId!, workspaceId, identity);
  }

  // Agent tokens have rights only in a cloud workspace. Outside the cloud database there is nothing
  // to check them against, so every route that changes something refuses them here, once.
  if (isAgentTokenIdentity(identity) && !READ_ONLY_METHODS.has(request.method.toUpperCase())) {
    throw new RequestSecurityError(`The agent "${identity.agentName}" works only in a cloud workspace, where its rights are enforced.`, 403);
  }

  // E2E bypass intentionally uses the repository fixtures. Other local password
  // sessions without a database receive isolated filesystem scopes.
  const bypass = isE2EAuthBypassEnabled();
  const scope = userId && !bypass ? `user:${userId}` : identity.filesystemScope;
  return createFilesystemStorage(scope);
}
