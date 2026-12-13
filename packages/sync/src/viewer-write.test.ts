import { afterEach, describe, expect, test } from "bun:test";
import type { ServerWebSocket } from "bun";
import { yDocToDocument } from "@bloommd/core";
import { parseFile, serializeForTransport } from "@bloommd/core/parser";
import { createRoomManager, type RoomManager } from "./rooms";
import {
  SyncDocumentNotFoundError,
  SyncDocumentVersionConflictError,
  SyncWriteForbiddenError,
  type DocumentPersistence,
} from "./persistence";
import { createSyncServer } from "./server";
import type { RoomDescriptor, WebSocketData } from "./types";

// A member who may only read is turned away before the room is touched. The old behaviour: the request
// opened (or joined) the room, changed it in memory under the viewer's name, and the save was refused
// by the database. The room then held a change nobody could store and stayed degraded for everyone.

const SECRET = "viewer-write-secret-with-enough-entropy-1234567";
const FILE = "plan.md";
const MARKDOWN = "# Plan <!-- bloommd:id=root01 -->\n\nText.\n";
const roles: Record<string, "owner" | "editor" | "viewer" | undefined> = {
  owner: "owner",
  editor: "editor",
  viewer: "viewer",
};

const managers: RoomManager[] = [];
afterEach(async () => {
  for (const manager of managers.splice(0)) await manager.shutdown({ timeoutMs: 100 });
});

function setup() {
  const log = { loads: 0, saves: [] as string[], creates: 0, renames: 0, deletes: 0 };
  const persistence: DocumentPersistence = {
    authorize: async (descriptor) => (roles[descriptor.userId ?? ""] === "viewer" ? "read" : "write"),
    assertCanWrite: async (descriptor) => {
      const role = roles[descriptor.userId ?? ""];
      if (!role) throw new SyncDocumentNotFoundError();
      if (role === "viewer") throw new SyncWriteForbiddenError();
    },
    load: async (descriptor) => {
      log.loads += 1;
      return {
        ...parseFile(descriptor.filename, MARKDOWN),
        storage: { mode: "database", documentId: "doc-1", workspaceId: "ws-1", version: 3 },
      };
    },
    // Like the database: only owners and editors write; a refused save looks like a stale version.
    save: async (descriptor, document) => {
      if (roles[descriptor.userId ?? ""] === "viewer") throw new SyncDocumentVersionConflictError();
      log.saves.push(serializeForTransport(document));
      return { ...document, storage: { ...document.storage!, version: 3 + log.saves.length } };
    },
    create: async (_descriptor, document) => {
      log.creates += 1;
      return { ...document, storage: { mode: "database", documentId: "doc-2", workspaceId: "ws-1", version: 1 } };
    },
    rename: async (descriptor, newFilename) => {
      log.renames += 1;
      return { documentId: descriptor.documentId!, filename: newFilename, version: 4 };
    },
    delete: async () => {
      log.deletes += 1;
    },
  };
  const manager = createRoomManager({ persistDir: "/nonexistent", persistDebounceMs: 5000, roomIdleTimeoutMs: 5000, syncSecret: SECRET } as never, persistence);
  managers.push(manager);
  const descriptorOf = (userId: string): RoomDescriptor => ({ key: "doc-1", filename: FILE, documentId: "doc-1", workspaceId: "ws-1", userId });
  /** An editor has the room open, as in a live session. */
  const occupyAs = async (userId: string) => {
    const room = await manager.getOrCreateRoom(descriptorOf(userId));
    manager.addClient(room, { data: { roomId: "doc-1" }, send: () => 0, sendBinary: () => 0, readyState: 1 } as unknown as ServerWebSocket<WebSocketData>);
    return room;
  };
  const request = (method: string, path: string, body: Record<string, unknown>) =>
    createSyncServer(manager, { syncSecret: SECRET }).app.request(path, {
      method,
      headers: { Authorization: `Bearer ${SECRET}`, "Content-Type": "application/json" },
      body: JSON.stringify({ filename: FILE, workspaceId: "ws-1", ...body }),
    });
  return { manager, log, descriptorOf, occupyAs, request };
}

const node = [{ title: "Added", content: "By a call." }];
const attempts = (userId: string): Array<[string, string, string, Record<string, unknown>]> => [
  ["nodes", "POST", "/internal/documents/doc-1/nodes", { userId, nodes: node }],
  ["agent-nodes", "POST", "/internal/documents/doc-1/agent-nodes", { userId, nodes: node, agent: "Kaiju" }],
  ["node-content", "POST", "/internal/documents/doc-1/node-content", { userId, nodeId: "root01", expectedNodeTitle: "Plan", expectedNodeContent: "Text.", nextNodeContent: "Changed." }],
  ["snapshot", "PUT", "/internal/documents/doc-1/snapshot", { userId, markdown: "# Replaced\n" }],
  ["create", "POST", "/internal/documents", { userId, markdown: "# New\n" }],
  ["rename", "PATCH", "/internal/documents/doc-1", { userId, newFilename: "other.md" }],
  ["delete", "DELETE", "/internal/documents/doc-1", { userId }],
];

describe("a member with the role viewer may not write", () => {
  for (const [name, method, path, body] of attempts("viewer")) {
    test(`${name}: 403 before any room is opened, nothing is stored`, async () => {
      const { manager, log, request } = setup();
      const response = await request(method, path, body);
      expect(response.status).toBe(403);
      expect(((await response.json()) as { code: string }).code).toBe("READ_ONLY");
      expect(log.loads).toBe(0);
      expect(manager.getRooms().size).toBe(0);
      expect(log.saves).toHaveLength(0);
      expect([log.creates, log.renames, log.deletes]).toEqual([0, 0, 0]);
    });
  }

  test("a room an editor has open stays usable: the refused call changes nothing in it", async () => {
    const { manager, log, occupyAs, request, descriptorOf } = setup();
    const room = await occupyAs("editor");
    // Without the time of reading: the front matter dates every serialisation anew.
    const content = () => serializeForTransport(yDocToDocument(room.yDoc)).replace(/^updated: .*$/m, "");
    const before = content();

    for (const [, method, path, body] of attempts("viewer")) {
      expect((await request(method, path, body)).status).toBe(403);
    }

    expect(room.lastPersistError).toBeNull();
    expect(room.userId).not.toBe("viewer");
    expect(content()).toBe(before);
    expect(manager.getRooms().get("doc-1")).toBe(room);

    // The editor still writes, and the save goes through.
    const ok = await request("POST", "/internal/documents/doc-1/nodes", { userId: "editor", nodes: node });
    expect(ok.status).toBe(200);
    expect(log.saves).toHaveLength(1);
    expect(room.lastPersistError).toBeNull();
    expect(descriptorOf("editor").userId).toBe("editor");
  });

  test("a non-member still gets the answer for a document that does not exist", async () => {
    const { request } = setup();
    const response = await request("POST", "/internal/documents/doc-1/nodes", { userId: "stranger", nodes: node });
    expect(response.status).toBe(404);
    expect(((await response.json()) as { code: string }).code).toBe("DOCUMENT_NOT_FOUND");
  });
});

describe("owners and editors write as before", () => {
  for (const userId of ["owner", "editor"]) {
    for (const [name, method, path, body] of attempts(userId)) {
      test(`${userId}: ${name} is not turned away`, async () => {
        const { request } = setup();
        const response = await request(method, path, body);
        expect(response.status).not.toBe(403);
        expect(response.status).toBeLessThan(300);
      });
    }
  }
});

describe("a room nobody changed saves nothing when its last client leaves", () => {
  const socket = () => ({ data: { roomId: "doc-1" }, send: () => 0, sendBinary: () => 0, readyState: 1 }) as unknown as ServerWebSocket<WebSocketData>;
  const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

  test("a viewer opens the room live and closes it again: no save, no degraded room", async () => {
    const { manager, log, descriptorOf } = setup();
    const room = await manager.getOrCreateRoom(descriptorOf("viewer"));
    const ws = socket();
    manager.addClient(room, ws);
    manager.removeClient(room, ws);
    await settle();

    expect(log.saves).toHaveLength(0);
    expect(room.lastPersistError).toBeNull();
  });

  test("the owner can still save after the viewer has left", async () => {
    const { manager, log, descriptorOf, request } = setup();
    const room = await manager.getOrCreateRoom(descriptorOf("viewer"));
    const ws = socket();
    manager.addClient(room, ws);
    manager.removeClient(room, ws);
    await settle();

    const ok = await request("POST", "/internal/documents/doc-1/nodes", { userId: "owner", nodes: node });
    expect(ok.status).toBe(200);
    expect(log.saves).toHaveLength(1);
  });

  test("a room that was changed is still saved on close", async () => {
    const { manager, log, descriptorOf } = setup();
    const room = await manager.getOrCreateRoom(descriptorOf("editor"));
    const ws = socket();
    manager.addClient(room, ws);
    room.yDoc.getMap("meta").set("note", "changed");
    manager.removeClient(room, ws);
    await settle();

    expect(log.saves).toHaveLength(1);
  });
});
