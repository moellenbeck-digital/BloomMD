import { describe, expect, mock, test } from "bun:test";
import { parseFile, signSyncTicket } from "@bloommd/core";

let queryFailure: unknown;
let queryCount = 0;
let queryTexts: string[] = [];
let queryParams: unknown[][] = [];
let queryResults: unknown[][] = [];

mock.module("./sql-client", () => ({
  createSqlClient: () => Object.assign(async (strings: TemplateStringsArray, ...params: unknown[]) => {
    if (queryFailure) { const error = queryFailure; queryFailure = undefined; throw error; }
    queryCount += 1;
    queryTexts.push(strings.join("?"));
    queryParams.push(params);
    return queryResults.shift() ?? [];
  }, { json: (value: unknown) => value }),
}));

const { createDatabasePersistence, SyncDocumentVersionConflictError, SyncDocumentNotFoundError, SyncWriteForbiddenError } = await import("./persistence");
const { createRoomManager } = await import("./rooms");
const { createSyncServer } = await import("./server");
const { ACCOUNT_QUOTA_BYTES, AccountQuotaExceededError } = await import("@bloommd/core/account-quota");

describe("database persistence conflict handling", () => {
  test("fails on a stale version without an unconditional fallback update", async () => {
    queryCount = 0;
    queryTexts = [];
    queryResults = [];
    const persistence = createDatabasePersistence("postgres://test.invalid/bloommd");

    await expect(persistence.save({
      key: "doc-1",
      filename: "test.md",
      documentId: "doc-1",
      workspaceId: "workspace-1",
      userId: "user-1",
    }, {
      ...parseFile("test.md", "# Local change"),
      storage: { mode: "database", documentId: "doc-1", workspaceId: "workspace-1", version: 4 },
    })).rejects.toBeInstanceOf(SyncDocumentVersionConflictError);

    expect(queryCount).toBe(1);
  });

  test("a save stores the version it replaces and keeps the newest 20, in the same statement (#3)", async () => {
    queryCount = 0;
    queryTexts = [];
    queryParams = [];
    queryResults = [[{ version: 5 }]];
    const persistence = createDatabasePersistence("postgres://test.invalid/bloommd");

    const saved = await persistence.save({
      key: "doc-1",
      filename: "test.md",
      documentId: "doc-1",
      workspaceId: "workspace-1",
      userId: "user-1",
    }, {
      ...parseFile("test.md", "# Local change"),
      storage: { mode: "database", documentId: "doc-1", workspaceId: "workspace-1", version: 4 },
    });

    expect(saved.storage?.version).toBe(5);
    // One statement: the revision exists exactly when the save went through.
    expect(queryCount).toBe(1);
    const statement = queryTexts[0]!.replace(/\s+/g, " ");
    expect(statement).toContain("for update of d");
    expect(statement).toContain("insert into bloom_document_revisions");
    expect(statement).toContain("delete from bloom_document_revisions");
    // Only writers of the workspace save, and the replaced row is the one the version check matched.
    expect(statement).toContain("m.role in ('owner', 'editor')");
    expect(statement).toContain("and d.version = ?");
    // 19 older revisions plus the one just made are 20; the pruning is skipped when the save did not happen.
    expect(statement).toContain("and exists (select 1 from prev)");
    expect(queryParams[0]).toContain(19);
  });

  test("confirms a named durable operation only at its next expected version", async () => {
    queryCount = 0;
    queryTexts = [];
    queryResults = [[{
      id: "doc-1",
      workspace_id: "workspace-1",
      filename: "test.md",
      markdown: "# Saved change",
      version: 5,
    }]];
    const persistence = createDatabasePersistence("postgres://test.invalid/bloommd");

    const confirmed = await persistence.confirmSave?.({
      key: "doc-1",
      filename: "test.md",
      documentId: "doc-1",
      workspaceId: "workspace-1",
      userId: "user-1",
    }, {
      id: "b4b8218a-b194-4e1e-94ed-afebcecf3f7d",
      revision: 9,
      expectedVersion: 4,
    });

    expect(confirmed?.storage).toEqual({
      mode: "database",
      documentId: "doc-1",
      workspaceId: "workspace-1",
      version: 5,
    });
    expect(queryCount).toBe(1);
    expect(queryTexts[0]).toContain("sync_persistence_operation_id");
    expect(queryTexts[0]).toContain("d.version =");
  });
});

describe("database persistence account quota (#380)", () => {
  const descriptor = { key: "doc-1", filename: "test.md", documentId: "doc-1", workspaceId: "workspace-1", userId: "user-1" };
  const growing = () => ({
    ...parseFile("test.md", "# Local change that is longer than the stored one"),
    storage: { mode: "database" as const, documentId: "doc-1", workspaceId: "workspace-1", version: 4 },
  });
  const reset = (...results: unknown[][]) => {
    queryCount = 0;
    queryTexts = [];
    queryParams = [];
    queryResults = [...results];
  };

  test("with the switch off no extra query runs", async () => {
    reset([{ version: 5 }]);
    const persistence = createDatabasePersistence("postgres://test.invalid/bloommd");
    await persistence.save(descriptor, growing());
    expect(queryCount).toBe(1);
  });

  test("a growing save of an account at the limit is refused and nothing is written", async () => {
    reset([{ bytes: 10 }], [{ used: String(ACCOUNT_QUOTA_BYTES) }], [{ version: 5 }]);
    const persistence = createDatabasePersistence("postgres://test.invalid/bloommd", { quotaEnforced: true });
    const error = await persistence.save(descriptor, growing()).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(AccountQuotaExceededError);
    expect((error as InstanceType<typeof AccountQuotaExceededError>).usedBytes).toBe(ACCOUNT_QUOTA_BYTES);
    // Lookup of the old size and the aggregate; the save statement itself never ran.
    expect(queryCount).toBe(2);
    expect(queryTexts.some((text) => text.includes("update bloom_documents"))).toBe(false);
    const aggregate = queryTexts[1]!.replace(/\s+/g, " ");
    expect(aggregate).toContain("sum(octet_length(d.markdown))");
    expect(aggregate).toContain("d.deleted_at is null");
    expect(aggregate).toContain("w.owner_user_id = (select owner_user_id from bloom_workspaces where id = ?)");
  });

  test("a growing save below the limit goes through", async () => {
    reset([{ bytes: 10 }], [{ used: "1000" }], [{ version: 5 }]);
    const persistence = createDatabasePersistence("postgres://test.invalid/bloommd", { quotaEnforced: true });
    const saved = await persistence.save(descriptor, growing());
    expect(saved.storage?.version).toBe(5);
    expect(queryCount).toBe(3);
  });

  test("an account over the limit may still shrink a document: no aggregate, the save runs", async () => {
    reset([{ bytes: 100_000 }], [{ version: 5 }]);
    const persistence = createDatabasePersistence("postgres://test.invalid/bloommd", { quotaEnforced: true });
    const saved = await persistence.save(descriptor, growing());
    expect(saved.storage?.version).toBe(5);
    expect(queryCount).toBe(2);
    expect(queryTexts.some((text) => text.includes("sum(octet_length"))).toBe(false);
  });

  test("creating a document at the limit is refused before the insert", async () => {
    reset([{ used: String(ACCOUNT_QUOTA_BYTES) }], [{ id: "doc-2", workspace_id: "workspace-1", filename: "new.md", markdown: "# New", version: 1 }]);
    const persistence = createDatabasePersistence("postgres://test.invalid/bloommd", { quotaEnforced: true });
    await expect(persistence.create!({ key: "create:workspace-1:new.md", filename: "new.md", workspaceId: "workspace-1", userId: "user-1" }, parseFile("new.md", "# New")))
      .rejects.toBeInstanceOf(AccountQuotaExceededError);
    expect(queryCount).toBe(1);
  });

  test("creating a document below the limit goes through", async () => {
    reset([{ used: "10" }], [{ id: "doc-2", workspace_id: "workspace-1", filename: "new.md", markdown: "# New", version: 1 }]);
    const persistence = createDatabasePersistence("postgres://test.invalid/bloommd", { quotaEnforced: true });
    const created = await persistence.create!({ key: "create:workspace-1:new.md", filename: "new.md", workspaceId: "workspace-1", userId: "user-1" }, parseFile("new.md", "# New"));
    expect(created.storage?.documentId).toBe("doc-2");
  });

  test("rename and delete are never looked at by the quota", async () => {
    reset([{ id: "doc-1", filename: "b.md", version: 5 }], [{ id: "doc-1" }]);
    const persistence = createDatabasePersistence("postgres://test.invalid/bloommd", { quotaEnforced: true });
    await persistence.rename!(descriptor, "b.md", 4);
    await persistence.delete!(descriptor, 5);
    expect(queryCount).toBe(2);
  });
});

describe("database persistence: who may write, asked before a room is opened", () => {
  const descriptor = { key: "doc-1", filename: "test.md", documentId: "doc-1", workspaceId: "workspace-1", userId: "user-1" };
  const ask = (rows: unknown[], target: typeof descriptor | Omit<typeof descriptor, "documentId"> = descriptor) => {
    queryCount = 0;
    queryTexts = [];
    queryParams = [];
    queryResults = [rows];
    return createDatabasePersistence("postgres://test.invalid/bloommd").assertCanWrite!(target);
  };

  for (const role of ["owner", "editor"]) {
    test(`a ${role} passes with one query`, async () => {
      await expect(ask([{ role }])).resolves.toBeUndefined();
      expect(queryCount).toBe(1);
      expect(queryParams[0]).toEqual(["doc-1", "workspace-1", "user-1"]);
    });
  }

  test("a viewer is refused, and nothing is written", async () => {
    await expect(ask([{ role: "viewer" }])).rejects.toBeInstanceOf(SyncWriteForbiddenError);
    expect(queryCount).toBe(1);
    expect(queryTexts[0]).not.toMatch(/\b(insert|update|delete)\b/i);
  });

  test("an unknown role is refused like a viewer", async () => {
    await expect(ask([{ role: "guest" }])).rejects.toBeInstanceOf(SyncWriteForbiddenError);
  });

  test("someone who is no member, or a deleted document, looks like a document that does not exist", async () => {
    await expect(ask([])).rejects.toBeInstanceOf(SyncDocumentNotFoundError);
  });

  test("a new document is judged by the workspace role", async () => {
    const { documentId: _ignored, ...create } = descriptor;
    await expect(ask([{ role: "viewer" }], create)).rejects.toBeInstanceOf(SyncWriteForbiddenError);
    expect(queryParams[0]).toEqual(["workspace-1", "user-1"]);
    await expect(ask([{ role: "editor" }], create)).resolves.toBeUndefined();
  });
});

describe("database persistence: versions into the history (#492)", () => {
  const descriptor = { key: "doc-1", filename: "test.md", documentId: "doc-1", workspaceId: "workspace-1", userId: "user-1" };

  test("stores the versions as revisions at the next versions and moves the document on, in one statement", async () => {
    queryCount = 0;
    queryTexts = [];
    queryParams = [];
    queryResults = [[{ version: 9 }]];
    const persistence = createDatabasePersistence("postgres://test.invalid/bloommd");
    const at = Date.UTC(2026, 11, 8, 10, 0);

    const version = await persistence.addHistory!(descriptor, [parseFile("test.md", "# Server"), parseFile("test.md", "# Gerät")], at, 7);

    expect(version).toBe(9);
    expect(queryCount).toBe(1);
    const statement = queryTexts[0]!.replace(/\s+/g, " ");
    // The document is locked at the version the room holds, by a writer of the workspace only.
    expect(statement).toContain("for update of d");
    expect(statement).toContain("and d.version = ?");
    expect(statement).toContain("m.role in ('owner', 'editor')");
    // In order, at the next free versions; the document moves on by as many, its content untouched.
    expect(statement).toContain("with ordinality");
    expect(statement).toContain("prev.version + entries.offset_by");
    expect(statement).toContain("set version = version + (select count(*) from entries)");
    expect(statement).not.toContain("set markdown");
    // A pending save operation cannot be confirmed against the moved version.
    expect(statement).toContain("sync_persistence_operation_id = null");
    // The newest 20 stay, the new ones included.
    expect(statement).toContain("delete from bloom_document_revisions");
    expect(statement).toContain("ranked.rank > ? - (select count(*) from entries)");
    const params = queryParams[0]!;
    expect(params).toContain(7);
    expect(params).toContain(20);
    expect(params).toContain(at);
    const markdowns = params.find((param) => Array.isArray(param)) as string[];
    expect(markdowns).toHaveLength(2);
    expect(markdowns[0]).toContain("# Server");
    expect(markdowns[1]).toContain("# Gerät");
    // Transport form, like every revision of a save: the node ids survive a restore.
    expect(markdowns[0]).toContain("bloommd:id=");
  });

  test("a document at another version is refused", async () => {
    queryCount = 0;
    queryTexts = [];
    queryResults = [[]];
    const persistence = createDatabasePersistence("postgres://test.invalid/bloommd");
    await expect(persistence.addHistory!(descriptor, [parseFile("test.md", "# Server")], Date.now(), 7))
      .rejects.toBeInstanceOf(SyncDocumentVersionConflictError);
    expect(queryCount).toBe(1);
  });

  test("confirms a history write only by the document's version and the write's own revisions", async () => {
    queryCount = 0;
    queryTexts = [];
    queryParams = [];
    queryResults = [[{ version: 9 }], []];
    const persistence = createDatabasePersistence("postgres://test.invalid/bloommd");
    const at = Date.UTC(2026, 11, 8, 10, 0);

    expect(await persistence.confirmHistory!(descriptor, 7, 2, at)).toBe(9);
    expect(await persistence.confirmHistory!(descriptor, 7, 2, at)).toBeNull();
    expect(queryCount).toBe(2);
    const statement = queryTexts[0]!.replace(/\s+/g, " ");
    expect(statement).toContain("and d.version = ?");
    expect(statement).toContain("m.role in ('owner', 'editor')");
    expect(statement).toContain("r.saved_by is null");
    expect(statement).toContain("r.saved_at = to_timestamp(?::double precision / 1000)");
    expect(statement).not.toContain("update ");
    const params = queryParams[0]!;
    expect(params).toContain(9);
    expect(params).toContain(7);
    expect(params).toContain(at);
    expect(params).toContain(2);
  });

  test("without the room's version nothing is written", async () => {
    queryCount = 0;
    const persistence = createDatabasePersistence("postgres://test.invalid/bloommd");
    await expect(persistence.addHistory!(descriptor, [parseFile("test.md", "# Server")], Date.now())).rejects.toThrow("version is missing");
    expect(queryCount).toBe(0);
  });
});

describe("reading the room state with an agent token", () => {
  test("an agent without access to the area gets no state and no room", async () => {
    const secret = "room-state-test-secret-with-enough-entropy-123456";
    const workspaceId = "00000000-0000-4000-8000-000000000001";
    const tokenId = "00000000-0000-4000-8000-000000000002";
    queryCount = 0;
    queryResults = [
      [{ role: "editor", filename: "plan.md", token_id: tokenId, agent_name: "agent", scope: "write" }],
      [{ default_access: "kein" }],
      [],
    ];
    const config = { baseDir: "/nonexistent", port: 0, persistDebounceMs: 10, destroyDelayMs: 10, syncSecret: secret };
    const manager = createRoomManager(config as never, createDatabasePersistence("postgres://test.invalid/bloommd"));
    const { app, websocket } = createSyncServer(manager, config as never);
    const server = Bun.serve({ port: 0, fetch: app.fetch, websocket });
    const ticket = signSyncTicket(
      { userId: "user-1", workspaceId, documentId: "doc-1", filename: "plan.md", permission: "read", tokenId, exp: Date.now() / 1000 + 60 },
      secret,
    );
    let frames = 0;
    const ws = new WebSocket(`${server.url.toString().replace(/^http/, "ws")}ws/doc-1?ticket=${ticket}`);
    ws.onopen = () => ws.send(new Uint8Array([0, 0, 1, 0]));
    ws.onmessage = () => { frames += 1; };
    const code = await new Promise<number>((resolve) => { ws.onclose = (event) => resolve(event.code); });
    server.stop(true);

    expect(code).toBeGreaterThanOrEqual(4000);
    expect(frames).toBe(0);
    // Membership and the two rights queries: refused there, the note is never read.
    expect(queryCount).toBe(3);
    expect(manager.getRooms().size).toBe(0);
  });
});

 test("@t1223 duplicate filename from PostgreSQL is a named conflict", async () => {
  queryFailure = Object.assign(new Error("duplicate key"), { code: "23505" });
  const persistence = createDatabasePersistence("postgres://test.invalid/bloommd");
  await expect(persistence.rename!({ key: "doc-1", filename: "old.md", documentId: "doc-1", workspaceId: "workspace-1", userId: "user-1" }, "taken.md", 1)).rejects.toThrow("DOCUMENT_FILENAME_CONFLICT");
 });
