import { beforeEach, describe, expect, mock, test } from "bun:test";
import { parseFile } from "@bloommd/core/parser";

// The node routes pass the refusal of the sync server on with its own meaning (viewer: 403, no member: 404).

let failure: Error | null = null;

const storage = { mode: "database" as const, documentId: "22222222-2222-4222-8222-222222222222", workspaceId: "33333333-3333-4333-8333-333333333333", version: 7 };

mock.module("./auth", () => ({
  getApiRequestIdentity: async () => ({ authKind: "session", userId: "11111111-1111-4111-8111-111111111111", email: "tester@example.test" }),
}));
mock.module("./db", () => ({
  consumeRateLimit: async () => null,
  normalizeUuid: (value: string | undefined) => value ?? null,
  getAgentTokenRights: async () => ({ access: "write", areas: {} }),
  listCloudDocuments: async () => ({ documents: [] }),
  readCloudDocument: async () => null,
  createAgentTokenProposal: async () => "p-1",
  recordAgentTokenChange: async () => "c-1",
}));
mock.module("./agent-audit", () => ({ auditAgentWrite: async () => undefined }));
mock.module("./mindmap-storage", () => ({
  getMindmapStorage: async () => ({
    mode: "database",
    read: async (filename: string) => ({ ...parseFile(filename, "# Map\n"), storage }),
    write: async () => { throw new Error("nothing is written directly"); },
  }),
}));
class SyncMutationError extends Error {
  constructor(readonly code: string, readonly status: number, message: string, readonly details: { usedBytes?: number; limitBytes?: number } = {}) { super(message); }
}
mock.module("./sync-room-status", () => ({
  SyncMutationError,
  applyKnowledgeNodesThroughSyncServer: async () => {
    if (failure) throw failure;
    return { ids: {}, created: [], updated: [], version: 8 };
  },
  writeThroughSyncServer: async () => { throw new Error("not used"); },
  createThroughSyncServer: async () => { throw new Error("not used"); },
  renameThroughSyncServer: async () => { throw new Error("not used"); },
  deleteThroughSyncServer: async () => { throw new Error("not used"); },
  applyNodeContentThroughSyncServer: async () => { throw new Error("not used"); },
  isSyncRoomActive: async () => false,
  fetchSyncRoomStatus: async () => { throw new Error("not used"); },
}));

const { applyNodeOperations } = await import("./knowledge-nodes-api");

const send = () => applyNodeOperations(
  new Request("https://bloommd.app/api/mindmaps/map.md/nodes", { method: "POST", headers: { "Content-Type": "application/json", Origin: "https://bloommd.app" }, body: "{}" }),
  "map.md",
  () => [{ title: "New" }],
  { tool: "api:nodes", unknownNode: "invalid" },
);

beforeEach(() => {
  failure = null;
  console.error = () => undefined;
});

describe("node operations keep the answer of the sync server", () => {
  test("a viewer gets 403 WRITE_FORBIDDEN", async () => {
    failure = new SyncMutationError("WRITE_FORBIDDEN", 403, "This role may not change documents.");
    const response = await send();
    expect(response.status).toBe(403);
    expect(((await response.json()) as { code?: string }).code).toBe("WRITE_FORBIDDEN");
  });

  test("a non-member gets 404 DOCUMENT_NOT_FOUND", async () => {
    failure = new SyncMutationError("DOCUMENT_NOT_FOUND", 404, "Document not found or access denied.");
    const response = await send();
    expect(response.status).toBe(404);
    expect(((await response.json()) as { code?: string }).code).toBe("DOCUMENT_NOT_FOUND");
  });

  test("a conflict stays 409 and any other failure stays 503", async () => {
    failure = new SyncMutationError("SYNC_ROOM_ACTIVE", 409, "busy");
    expect((await send()).status).toBe(409);
    failure = new SyncMutationError("SYNC_DRAINING", 503, "draining");
    expect((await send()).status).toBe(503);
  });
});
