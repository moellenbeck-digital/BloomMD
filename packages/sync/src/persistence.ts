import { readFile, writeFile } from "node:fs/promises";
import { createSqlClient, type SqlClient } from "./sql-client";
import {
  CONFLICT_COPY_LABELS,
  conflictCopyPath,
  FileStore,
  NOTE_HISTORY_LIMIT,
  parseFile,
  resolveMarkdownPath,
  serializeForTransport,
  serializeToMarkdown,
  withNewDocumentId,
  type MindMapDocument,
} from "@bloommd/core";
import { ACCOUNT_QUOTA_BYTES, AccountQuotaExceededError, decideQuotaWrite, quotaBytes } from "@bloommd/core/account-quota";
import { accessFor, CLOUD_ACCESS, cloudAreaOf, type CloudAccess, type CloudAccessConfig } from "@bloommd/core/agent-ledger";
import { createDatabaseLineageStore } from "./lineage-database";
import type { LineageStore } from "./lineage";
import type { PersistenceOperation, RoomDescriptor, SyncServerConfig } from "./types";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Without a right of its own an agent token has none (the same rule as the web app, E4 = V2, #705): a missing row and an unknown value are `kein`. */
function agentAccessOrKein(value: unknown): CloudAccess {
  return CLOUD_ACCESS.includes(value as CloudAccess) ? (value as CloudAccess) : "kein";
}

export class SyncDocumentVersionConflictError extends Error {
  constructor() {
    super("VERSION_CONFLICT");
    this.name = "SyncDocumentVersionConflictError";
  }
}

export class SyncDocumentNotFoundError extends Error {
  constructor() {
    super("DOCUMENT_NOT_FOUND");
    this.name = "SyncDocumentNotFoundError";
  }
}

/** The member exists but has the role viewer: the call may not change the document. */
export class SyncWriteForbiddenError extends Error {
  constructor() {
    super("WRITE_FORBIDDEN");
    this.name = "SyncWriteForbiddenError";
  }
}

/** A persistence adapter may throw this only when it knows no write reached storage. */
export class SyncRetryablePersistenceError extends Error {
  constructor(message = "PERSISTENCE_UNAVAILABLE") {
    super(message);
    this.name = "SyncRetryablePersistenceError";
  }
}

/** A storage response was interrupted after a write might have committed. Never retry blindly. */
export class SyncPersistenceCommitUnknownError extends Error {
  constructor(message = "PERSISTENCE_COMMIT_UNKNOWN") {
    super(message);
    this.name = "SyncPersistenceCommitUnknownError";
  }
}

/** A persistence timeout does not prove that the underlying write did not commit. */
export class SyncPersistenceTimeoutError extends SyncPersistenceCommitUnknownError {
  constructor(message = "PERSISTENCE_TIMEOUT") {
    super(message);
    this.name = "SyncPersistenceTimeoutError";
  }
}

/** Storage rejected the actor; retries cannot improve authorization. */
export class SyncPersistenceAuthorizationError extends Error {
  constructor(message = "PERSISTENCE_ACCESS_DENIED") {
    super(message);
    this.name = "SyncPersistenceAuthorizationError";
  }
}

/** The supplied persistence payload is invalid; retries cannot repair it. */
export class SyncPersistenceValidationError extends Error {
  constructor(message = "PERSISTENCE_VALIDATION_FAILED") {
    super(message);
    this.name = "SyncPersistenceValidationError";
  }
}

/** Durable data cannot be trusted until it has been repaired explicitly. */
export class SyncPersistenceCorruptionError extends Error {
  constructor(message = "PERSISTENCE_CORRUPTION") {
    super(message);
    this.name = "SyncPersistenceCorruptionError";
  }
}

export interface DocumentRenameResult {
  documentId: string;
  filename: string;
  version: number;
}

export interface DocumentPersistence {
  /** Where the history of a room is kept (#861). The database keeps it in its own table; the folder uses a store of its own. */
  lineage?: LineageStore;
  authorize(descriptor: RoomDescriptor): Promise<"read" | "write">;
  /**
   * Whether the actor may change the document at all, asked before a room is opened or touched.
   * Resolves for owners and editors, throws `SyncWriteForbiddenError` for a viewer and
   * `SyncDocumentNotFoundError` for someone who is no member. Folder storage has no roles and omits it.
   */
  assertCanWrite?(descriptor: RoomDescriptor): Promise<void>;
  load(descriptor: RoomDescriptor): Promise<MindMapDocument>;
  /**
   * Whether the stored note differs from what was last loaded or saved here (#1214). Folder storage
   * only: there the app writes the file beside the room. The database checks the version on every save.
   */
  changedOutside?(descriptor: RoomDescriptor): Promise<boolean>;
  save(descriptor: RoomDescriptor, document: MindMapDocument, operation?: PersistenceOperation): Promise<MindMapDocument>;
  /**
   * Confirms whether a named operation reached durable storage after an interrupted response.
   * Returning null is deliberately not enough evidence to retry an unknown commit.
   */
  confirmSave?(descriptor: RoomDescriptor, operation: PersistenceOperation): Promise<MindMapDocument | null>;
  create?(descriptor: RoomDescriptor, document: MindMapDocument): Promise<MindMapDocument>;
  rename?(descriptor: RoomDescriptor, newFilename: string, expectedVersion?: number): Promise<DocumentRenameResult>;
  delete?(descriptor: RoomDescriptor, expectedVersion?: number): Promise<void>;
  /**
   * Puts versions into the note's version history, oldest first (#261, #492). The folder writes them
   * as backups next to the file. The database stores them as revisions of the document, which takes
   * version numbers: the write needs the document's current version, moves it on by one per version
   * and returns the new one.
   */
  addHistory?(
    descriptor: RoomDescriptor,
    versions: readonly MindMapDocument[],
    at: number,
    expectedVersion?: number,
  ): Promise<number | undefined>;
  /**
   * Confirms a history write whose outcome is unknown (a timeout, a connection lost after the
   * commit). Returns the document's version only when it stands at `expectedVersion + count` and
   * holds the `count` revisions of that write (no author, saved at `at`); otherwise null.
   */
  confirmHistory?(descriptor: RoomDescriptor, expectedVersion: number, count: number, at: number): Promise<number | null>;
  /** Document snapshots are a cloud operation. Folder storage sets this to `false`: there a room is its file. */
  readonly snapshots?: false;
}

/** The longest file name macOS and Linux take, in UTF-8 bytes. */
const MAX_FILE_NAME_BYTES = 255;

/** The note without the `updated` line of its header: every write stamps it, so two writes of one state differ in it. */
function withoutUpdated(markdown: string): string {
  const header = /^---\r?\n[\s\S]*?\r?\n---(?=\r?\n|$)/.exec(markdown)?.[0];
  return header ? markdown.replace(header, header.replace(/\r?\nupdated:[^\r\n]*/, "")) : markdown;
}

/** The name of a conflict copy. A long note name is cut short, so that the copy can still be written. */
function syncCopyPath(filename: string, attempt: number): string {
  const [, folder, name, extension] = /^(.*\/)?(.*?)(\.(?:md|markdown))?$/i.exec(filename)!;
  const stem = Array.from(name!);
  for (;;) {
    const copy = conflictCopyPath(`${stem.join("")}${extension ?? ".md"}`, CONFLICT_COPY_LABELS.sync, attempt);
    if (stem.length <= 1 || Buffer.byteLength(copy.normalize("NFD"), "utf8") <= MAX_FILE_NAME_BYTES) return `${folder ?? ""}${copy}`;
    stem.pop();
  }
}

export function createFilePersistence(config: SyncServerConfig): DocumentPersistence {
  const store = new FileStore({ baseDir: config.baseDir, backupsEnabled: false });
  /** History entry that holds the unsaved state of a note whose file is gone, by file name. */
  const unwritten = new Map<string, number>();
  /** The file text of a note as last loaded or saved, by file name. */
  const seen = new Map<string, string>();
  const fileText = async (filename: string): Promise<string | null> => {
    try {
      return await readFile(resolveMarkdownPath(config.baseDir, filename), "utf-8");
    } catch {
      return null;
    }
  };
  const remember = async (filename: string) => {
    const text = await fileText(filename);
    if (text === null) seen.delete(filename);
    else seen.set(filename, text);
  };
  /** The outside text last kept as a conflict copy, by file name: a retried save must not copy it again. */
  const kept = new Map<string, string>();
  /**
   * A device holds the note open and the file changed beside the room (#1217). The room's state goes
   * into the note, the outside text stays visible next to it. A failure here stops the save.
   */
  const keepOutsideChange = async (filename: string, text: string | null, incoming: () => string) => {
    const known = seen.get(filename);
    if (text === null || known === undefined || text === known || text === kept.get(filename)) return;
    // The outside text is what this save writes, apart from the time stamp: nothing would be lost, so there is
    // nothing to keep. That is the rename from the file list (#1542): the app writes the new title into the
    // file, then the room it just left saves the same state once more.
    if (withoutUpdated(text) === withoutUpdated(incoming())) return;
    for (let attempt = 1; ; attempt += 1) {
      const copy = resolveMarkdownPath(config.baseDir, syncCopyPath(filename, attempt));
      try {
        await writeFile(copy, withNewDocumentId(text), { encoding: "utf-8", flag: "wx" });
        break;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      }
    }
    kept.set(filename, text);
    config.telemetry?.event({ operation: "document.conflict-copy", outcome: "success" });
  };
  return {
    snapshots: false,
    authorize: async (descriptor) => descriptor.permission ?? "write",
    async load(descriptor) {
      // Read first: a change in between then counts as one the room has not seen.
      await remember(descriptor.filename);
      const document = await store.read(descriptor.filename);
      // A newly loaded note gets an entry of its own: what was kept for an earlier note of this name stays.
      unwritten.delete(descriptor.filename);
      kept.delete(descriptor.filename);
      return document;
    },
    async save(descriptor, document) {
      // Where to write follows from the room, like where to read. The document's `filePath` is no
      // reliable source: the browser sets it to the bare filename after a rename (#798).
      const target = { ...document, filePath: resolveMarkdownPath(config.baseDir, descriptor.filename) };
      // A room saves only a file it has loaded. If that file is gone, the note was deleted or renamed:
      // writing would bring it back. The input goes into the version history instead.
      const precondition = (text: string | null) => keepOutsideChange(descriptor.filename, text, () => serializeToMarkdown(target));
      const onWritten = (markdown: string) => {
        seen.set(descriptor.filename, markdown);
        // The write is through: the same outside text coming again is a new change.
        kept.delete(descriptor.filename);
      };
      if (await store.overwrite(target, { precondition, onWritten })) {
        unwritten.delete(descriptor.filename);
      } else {
        const previous = unwritten.get(descriptor.filename);
        const entry = await store.keepUnwritten(descriptor.filename, serializeToMarkdown(target), previous);
        // Once per entry, and without name or content.
        if (previous === undefined) config.telemetry?.event({ operation: "document.unwritten", outcome: "dropped" });
        unwritten.set(descriptor.filename, entry);
      }
      return document;
    },
    // A missing file is not a change: the room keeps its input for the history (see `save`).
    async changedOutside(descriptor) {
      const text = await fileText(descriptor.filename);
      return text !== null && text !== seen.get(descriptor.filename);
    },
    async addHistory(descriptor, versions, at) {
      await store.addBackups(descriptor.filename, versions.map(serializeToMarkdown), at);
      return undefined;
    },
  };
}

/** Cloud persistence against any TLS-reachable Postgres, including CloudNativePG. */
export interface DatabasePersistenceOptions {
  /**
   * Refuse a save or create that raises the owning account's storage usage beyond the limit (#380).
   * Off by default (`BLOOMMD_ACCOUNT_QUOTA=1` turns it on in `index.ts`); with it off no extra query runs.
   */
  quotaEnforced?: boolean;
  /** Defaults to the 100 MB of `@bloommd/core/account-quota`. */
  quotaLimitBytes?: number;
}

export function createDatabasePersistence(databaseUrl: string, options: DatabasePersistenceOptions = {}): DocumentPersistence {
  const sql: SqlClient = createSqlClient(databaseUrl);
  const quotaEnforced = options.quotaEnforced === true;
  const quotaLimitBytes = options.quotaLimitBytes ?? ACCOUNT_QUOTA_BYTES;

  /**
   * Quota of the account that owns the workspace (#380). A write that does not grow the document
   * costs one cheap lookup and passes; only a growing write runs the aggregate over the owner's
   * documents (index `bloom_documents_workspace_updated_idx` per workspace, `bloom_workspaces_owner_idx`
   * for the owner's workspaces). Concurrent saves of different documents can overshoot the limit by
   * the size of one save; the next growing write is refused.
   */
  async function assertQuotaAllows(workspaceId: string, documentId: string | null, markdown: string): Promise<void> {
    if (!quotaEnforced) return;
    const newBytes = quotaBytes(markdown);
    let oldBytes = 0;
    if (documentId) {
      const current = await sql`
        select octet_length(markdown)::bigint as bytes
        from bloom_documents
        where id = ${documentId} and workspace_id = ${workspaceId} and deleted_at is null
      `;
      oldBytes = Number((current[0] as { bytes?: string | number } | undefined)?.bytes ?? 0);
    }
    if (newBytes <= oldBytes) return;
    const usage = await sql`
      select coalesce(sum(octet_length(d.markdown)), 0)::bigint as used
      from bloom_workspaces w
      join bloom_documents d on d.workspace_id = w.id and d.deleted_at is null
      where w.owner_user_id = (select owner_user_id from bloom_workspaces where id = ${workspaceId})
    `;
    const usedBytes = Number((usage[0] as { used?: string | number } | undefined)?.used ?? 0);
    const decision = decideQuotaWrite({ usedBytes, oldBytes, newBytes, limitBytes: quotaLimitBytes });
    if (!decision.allowed) throw new AccountQuotaExceededError(usedBytes, quotaLimitBytes);
  }
  // sql.json stores an object; JSON.stringify(...)::jsonb would store a JSON string instead.
  const jsonb = (value: unknown) => sql.json(value as Parameters<SqlClient["json"]>[0]);

  return {
    lineage: createDatabaseLineageStore(sql),
    async authorize(descriptor) {
      if (!descriptor.documentId || !descriptor.workspaceId || !descriptor.userId) {
        throw new Error("Cloud sync requires document, workspace, and user ids.");
      }
      // A ticket made for an access token names it: the connection is only as good as the token is
      // now (not revoked, not expired, still bound to this workspace) and, for an agent token, the
      // right of its owner for the map's area. The ticket lifetime does not matter for that.
      const tokenId = descriptor.tokenId ?? null;
      if (tokenId !== null && !UUID.test(tokenId)) throw new SyncPersistenceAuthorizationError("Cloud document not found or access denied.");
      const rows = await sql`
        select m.role, d.filename, t.id as token_id, t.agent_name, t.scope
        from bloom_documents d
        join bloom_workspace_members m on m.workspace_id = d.workspace_id
        left join bloom_access_tokens t
          on t.id = ${tokenId}::uuid
          and t.user_id = m.user_id
          and t.revoked_at is null
          and (t.expires_at is null or t.expires_at > now())
          and (t.workspace_ids is null or cardinality(t.workspace_ids) = 0 or d.workspace_id = any(t.workspace_ids))
        where d.id = ${descriptor.documentId}
          and d.workspace_id = ${descriptor.workspaceId}
          and m.user_id = ${descriptor.userId}
          and d.deleted_at is null
        limit 1
      `;
      const row = rows[0] as { role?: string; filename?: string; token_id?: string | null; agent_name?: string | null; scope?: string | null } | undefined;
      if (!row?.role) throw new SyncPersistenceAuthorizationError("Cloud document not found or access denied.");
      if (tokenId !== null && !row.token_id) throw new SyncPersistenceAuthorizationError("Access token revoked, expired or not valid for this workspace.");
      const isAgent = tokenId !== null && Boolean(row.agent_name);
      if (isAgent) {
        // The map's current file name decides the area (it can have been renamed since the ticket).
        const [defaults, areas] = await Promise.all([
          sql`select default_access from bloom_agent_token_rights where access_token_id = ${tokenId} and workspace_id = ${descriptor.workspaceId}`,
          sql`select area, access from bloom_agent_token_area_rights where access_token_id = ${tokenId} and workspace_id = ${descriptor.workspaceId}`,
        ]);
        const rights: CloudAccessConfig = {
          access: agentAccessOrKein((defaults[0] as { default_access?: string } | undefined)?.default_access),
          areas: Object.fromEntries((areas as unknown as Array<{ area: string; access: string }>).map((entry) => [entry.area, agentAccessOrKein(entry.access)])),
        };
        // `kein`: no live session at all, the answer is the one for a map that does not exist (#598). It comes
        // before any read-only shortcut, so a token limited to reading cannot see such a map either.
        if (accessFor(rights, cloudAreaOf(row.filename ?? "")) === "kein") throw new SyncPersistenceAuthorizationError("Cloud document not found or access denied.");
      }
      if (row.role === "viewer" || row.scope === "read") return "read";
      // An agent never edits live, whatever its right: a live edit is a raw document change, which would skip
      // proposals, the change log and the knowledge release (state and reviewer list). It writes over the
      // HTTP API, where those rules are checked.
      if (isAgent) return "read";
      return "write";
    },
    async assertCanWrite(descriptor) {
      if (!descriptor.workspaceId || !descriptor.userId) {
        throw new Error("Cloud sync requires workspace and user ids.");
      }
      // A new document has no id yet: the workspace role decides. Otherwise the document must be in that workspace.
      const rows = descriptor.documentId
        ? await sql`
          select m.role
          from bloom_documents d
          join bloom_workspace_members m on m.workspace_id = d.workspace_id
          where d.id = ${descriptor.documentId}
            and d.workspace_id = ${descriptor.workspaceId}
            and m.user_id = ${descriptor.userId}
            and d.deleted_at is null
          limit 1
        `
        : await sql`
          select m.role
          from bloom_workspace_members m
          where m.workspace_id = ${descriptor.workspaceId}
            and m.user_id = ${descriptor.userId}
          limit 1
        `;
      const role = (rows[0] as { role?: string } | undefined)?.role;
      if (!role) throw new SyncDocumentNotFoundError();
      if (role !== "owner" && role !== "editor") throw new SyncWriteForbiddenError();
    },
    async load(descriptor) {
      if (!descriptor.documentId || !descriptor.workspaceId || !descriptor.userId) {
        throw new Error("Cloud sync requires document, workspace, and user ids.");
      }
      const rows = await sql`
        select d.id, d.workspace_id, d.filename, d.markdown, d.version
        from bloom_documents d
        join bloom_workspace_members m on m.workspace_id = d.workspace_id
        where d.id = ${descriptor.documentId}
          and d.workspace_id = ${descriptor.workspaceId}
          and m.user_id = ${descriptor.userId}
          and d.deleted_at is null
        limit 1
      `;
      const row = rows[0] as {
        id: string;
        workspace_id: string;
        filename: string;
        markdown: string;
        version: string | number;
      } | undefined;
      if (!row) throw new Error("Cloud document not found or access denied.");
      const document = parseFile(row.filename, row.markdown);
      document.storage = {
        mode: "database",
        documentId: row.id,
        workspaceId: row.workspace_id,
        version: Number(row.version),
      };
      return document;
    },

    async save(descriptor, document, operation) {
      if (!descriptor.documentId || !descriptor.workspaceId || !descriptor.userId) {
        throw new Error("Cloud sync requires document, workspace, and user ids.");
      }
      const expectedVersion = document.storage?.version;
      if (expectedVersion == null) throw new Error("Cloud document version is missing.");
      const markdown = serializeForTransport(document);
      await assertQuotaAllows(descriptor.workspaceId, descriptor.documentId, markdown);
      // One statement, so the version this save replaces is stored exactly when the save succeeds:
      // `prev` locks the row the save may replace (a concurrent save makes it empty, and with it the
      // revision and the pruning), `revision` keeps its old state and `pruned` drops every older
      // revision beyond the newest NOTE_HISTORY_LIMIT - 1, which together with the new one makes 20.
      const rows = await sql`
        with prev as (
          select d.id, d.workspace_id, d.version, d.markdown, d.updated_by, d.updated_at
          from bloom_documents d
          where d.id = ${descriptor.documentId}
            and d.workspace_id = ${descriptor.workspaceId}
            and d.version = ${expectedVersion}
            and d.deleted_at is null
            and exists (
              select 1
              from bloom_workspace_members m
              where m.workspace_id = d.workspace_id
                and m.user_id = ${descriptor.userId}
                and m.role in ('owner', 'editor')
            )
          for update of d
        ),
        updated as (
          update bloom_documents
          set markdown = ${markdown},
              frontmatter = ${jsonb(document.frontmatter)},
              version = version + 1,
              updated_by = ${descriptor.userId ?? null},
              updated_at = now(),
              sync_persistence_operation_id = ${operation?.id ?? null},
              sync_persistence_base_version = ${operation?.expectedVersion ?? null}
          where id in (select id from prev)
          returning version
        ),
        revision as (
          insert into bloom_document_revisions (workspace_id, document_id, version, markdown, saved_by, saved_at)
          select workspace_id, id, version, markdown, updated_by, updated_at from prev
          returning id
        ),
        pruned as (
          delete from bloom_document_revisions
          where document_id = ${descriptor.documentId}
            and exists (select 1 from prev)
            and id in (
              select id from bloom_document_revisions
              where document_id = ${descriptor.documentId}
              order by version desc
              offset ${NOTE_HISTORY_LIMIT - 1}
            )
          returning id
        )
        select version from updated
      `;
      const row = rows[0] as { version: string | number } | undefined;
      if (!row) {
        throw new SyncDocumentVersionConflictError();
      }
      return {
        ...document,
        storage: {
          mode: "database",
          documentId: descriptor.documentId,
          workspaceId: descriptor.workspaceId,
          version: Number(row.version),
        },
      };
    },
    async confirmSave(descriptor, operation) {
      if (!descriptor.documentId || !descriptor.workspaceId || !descriptor.userId) {
        throw new Error("Cloud sync requires document, workspace, and user ids.");
      }
      const rows = await sql`
        select d.id, d.workspace_id, d.filename, d.markdown, d.version
        from bloom_documents d
        join bloom_workspace_members m on m.workspace_id = d.workspace_id
        where d.id = ${descriptor.documentId}
          and d.workspace_id = ${descriptor.workspaceId}
          and d.sync_persistence_operation_id = ${operation.id}
          and d.sync_persistence_base_version = ${operation.expectedVersion ?? null}
          and d.version = ${(operation.expectedVersion ?? -1) + 1}
          and d.deleted_at is null
          and m.user_id = ${descriptor.userId}
          and m.role in ('owner', 'editor')
        limit 1
      `;
      const row = rows[0] as {
        id: string;
        workspace_id: string;
        filename: string;
        markdown: string;
        version: string | number;
      } | undefined;
      if (!row) return null;
      const document = parseFile(row.filename, row.markdown);
      document.storage = {
        mode: "database",
        documentId: row.id,
        workspaceId: row.workspace_id,
        version: Number(row.version),
      };
      return document;
    },
    async addHistory(descriptor, versions, at, expectedVersion) {
      if (!descriptor.documentId || !descriptor.workspaceId || !descriptor.userId) {
        throw new Error("Cloud sync requires document, workspace, and user ids.");
      }
      if (expectedVersion == null) throw new Error("Cloud document version is missing.");
      const markdowns = versions.map(serializeForTransport);
      // One statement, like a save: `prev` locks the document at the version the room holds (a
      // concurrent write makes it empty, and with it everything below). Each version becomes a
      // revision at the next free version number, the document moves on by as many (its content
      // stays as it is) and `pruned` keeps the newest NOTE_HISTORY_LIMIT revisions together with the
      // new ones. A revision has no author here: the versions are the inputs of a merge, not a save
      // by one user.
      const rows = await sql`
        with prev as (
          select d.id, d.workspace_id, d.version, d.markdown
          from bloom_documents d
          where d.id = ${descriptor.documentId}
            and d.workspace_id = ${descriptor.workspaceId}
            and d.version = ${expectedVersion}
            and d.deleted_at is null
            and exists (
              select 1
              from bloom_workspace_members m
              where m.workspace_id = d.workspace_id
                and m.user_id = ${descriptor.userId}
                and m.role in ('owner', 'editor')
            )
          for update of d
        ),
        entries as (
          select v.markdown, row_number() over (order by v.ord) - 1 as offset_by
          from prev, jsonb_array_elements_text(${jsonb(markdowns)}) with ordinality as v(markdown, ord)
        ),
        updated as (
          update bloom_documents
          set version = version + (select count(*) from entries),
              sync_persistence_operation_id = null,
              sync_persistence_base_version = null
          where id in (select id from prev)
          returning version
        ),
        revision as (
          insert into bloom_document_revisions (workspace_id, document_id, version, markdown, saved_by, saved_at)
          select prev.workspace_id, prev.id, prev.version + entries.offset_by, entries.markdown, null,
                 to_timestamp(${at}::double precision / 1000)
          from prev, entries
          returning id
        ),
        pruned as (
          delete from bloom_document_revisions
          where document_id = ${descriptor.documentId}
            and exists (select 1 from entries)
            and id in (
              select ranked.id
              from (
                select id, row_number() over (order by version desc) as rank
                from bloom_document_revisions
                where document_id = ${descriptor.documentId}
              ) ranked
              where ranked.rank > ${NOTE_HISTORY_LIMIT} - (select count(*) from entries)
            )
          returning id
        )
        select version from updated
      `;
      const row = rows[0] as { version: string | number } | undefined;
      if (!row) throw new SyncDocumentVersionConflictError();
      return Number(row.version);
    },
    async confirmHistory(descriptor, expectedVersion, count, at) {
      if (!descriptor.documentId || !descriptor.workspaceId || !descriptor.userId) {
        throw new Error("Cloud sync requires document, workspace, and user ids.");
      }
      const rows = await sql`
        select d.version
        from bloom_documents d
        join bloom_workspace_members m on m.workspace_id = d.workspace_id
        where d.id = ${descriptor.documentId}
          and d.workspace_id = ${descriptor.workspaceId}
          and d.version = ${expectedVersion + count}
          and d.deleted_at is null
          and m.user_id = ${descriptor.userId}
          and m.role in ('owner', 'editor')
          and (
            select count(*)
            from bloom_document_revisions r
            where r.document_id = d.id
              and r.version >= ${expectedVersion}
              and r.version < ${expectedVersion + count}
              and r.saved_by is null
              and r.saved_at = to_timestamp(${at}::double precision / 1000)
          ) = ${count}
        limit 1
      `;
      const row = rows[0] as { version: string | number } | undefined;
      return row ? Number(row.version) : null;
    },
    async create(descriptor, document) {
      if (!descriptor.workspaceId || !descriptor.userId) {
        throw new Error("Cloud sync requires workspace and user ids.");
      }
      const markdown = serializeForTransport(document);
      await assertQuotaAllows(descriptor.workspaceId, null, markdown);
      const rows = await sql`
        insert into bloom_documents (workspace_id, filename, markdown, frontmatter, created_by, updated_by)
        select ${descriptor.workspaceId}, ${descriptor.filename}, ${markdown},
               ${jsonb(document.frontmatter)}, ${descriptor.userId}, ${descriptor.userId}
        where exists (
          select 1
          from bloom_workspace_members m
          where m.workspace_id = ${descriptor.workspaceId}
            and m.user_id = ${descriptor.userId}
            and m.role in ('owner', 'editor')
        )
        on conflict (workspace_id, lower(filename)) where deleted_at is null do nothing
        returning id, workspace_id, filename, markdown, version
      `;
      const row = rows[0] as {
        id: string;
        workspace_id: string;
        filename: string;
        markdown: string;
        version: string | number;
      } | undefined;
      if (!row) throw new Error("DOCUMENT_FILENAME_CONFLICT");
      const created = parseFile(row.filename, row.markdown);
      created.storage = {
        mode: "database",
        documentId: row.id,
        workspaceId: row.workspace_id,
        version: Number(row.version),
      };
      return created;
    },
    async rename(descriptor, newFilename, expectedVersion) {
      if (!descriptor.documentId || !descriptor.workspaceId || !descriptor.userId) {
        throw new Error("Cloud sync requires document, workspace, and user ids.");
      }
      const rows = await sql`
        update bloom_documents d
        set filename = ${newFilename},
            updated_by = ${descriptor.userId},
            updated_at = now(),
            version = version + 1,
            sync_persistence_operation_id = null,
            sync_persistence_base_version = null
        where d.id = ${descriptor.documentId}
          and d.workspace_id = ${descriptor.workspaceId}
          and d.deleted_at is null
          and (${expectedVersion == null} or d.version = ${expectedVersion ?? 0})
          and exists (
            select 1
            from bloom_workspace_members m
            where m.workspace_id = d.workspace_id
              and m.user_id = ${descriptor.userId}
              and m.role in ('owner', 'editor')
          )
        returning d.id, d.filename, d.version
      `.catch((error: unknown) => {
        if (error && typeof error === "object" && "code" in error && error.code === "23505") {
          throw new Error("DOCUMENT_FILENAME_CONFLICT");
        }
        throw error;
      });
      const row = rows[0] as { id: string; filename: string; version: string | number } | undefined;
      if (!row) {
        if (expectedVersion != null) throw new SyncDocumentVersionConflictError();
        throw new SyncDocumentNotFoundError();
      }
      return { documentId: row.id, filename: row.filename, version: Number(row.version) };
    },
    async delete(descriptor, expectedVersion) {
      if (!descriptor.documentId || !descriptor.workspaceId || !descriptor.userId) {
        throw new Error("Cloud sync requires document, workspace, and user ids.");
      }
      const rows = await sql`
        update bloom_documents d
        set deleted_at = now(),
            updated_by = ${descriptor.userId},
            updated_at = now(),
            version = version + 1,
            sync_persistence_operation_id = null,
            sync_persistence_base_version = null
        where d.id = ${descriptor.documentId}
          and d.workspace_id = ${descriptor.workspaceId}
          and d.deleted_at is null
          and (${expectedVersion == null} or d.version = ${expectedVersion ?? 0})
          and exists (
            select 1
            from bloom_workspace_members m
            where m.workspace_id = d.workspace_id
              and m.user_id = ${descriptor.userId}
              and m.role in ('owner', 'editor')
          )
        returning d.id
      `;
      if (!rows[0]) {
        if (expectedVersion != null) throw new SyncDocumentVersionConflictError();
        throw new SyncDocumentNotFoundError();
      }
    },
  };
}
