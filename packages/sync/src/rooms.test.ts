import { describe, expect, test, beforeEach, afterEach } from "bun:test";
import { mkdtemp, writeFile, readFile, rename, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import * as Y from "yjs";
import { Awareness, applyAwarenessUpdate, encodeAwarenessUpdate } from "y-protocols/awareness";
import type { ServerWebSocket } from "bun";
import { createRoomManager, SyncNodeConflictError, SyncReadOnlyError, SyncRoomBusyError, SyncServerDrainingError, type RoomManager } from "./rooms";
import { TestClock } from "./clock";
import { createSyncTelemetry } from "./observability";
import * as syncProtocol from "y-protocols/sync";
import * as encoding from "lib0/encoding";
import * as decoding from "lib0/decoding";
import { handleSyncMessage, releaseAwarenessClients } from "./sync-handler";
import { MSG_RECONCILE } from "./offline-merge";
import { documentToYDoc, listConflictCopies, parseFile, serializeForTransport, serializeToMarkdown, yAddNode, yDocToDocument, yMoveNode, yRenameNode, yUpdateContentDiff } from "@bloommd/core";
import { KnowledgeNodeNotFoundError, parseKnowledgeNodePatch } from "@bloommd/core/knowledge";
import {
  SyncDocumentVersionConflictError,
  SyncPersistenceCommitUnknownError,
  SyncPersistenceAuthorizationError,
  SyncPersistenceTimeoutError,
  SyncRetryablePersistenceError,
  type DocumentPersistence,
} from "./persistence";
import { AccountQuotaExceededError, QUOTA_EXCEEDED_CLOSE_CODE } from "@bloommd/core/account-quota";
import type { MindMapDocument } from "@bloommd/core";
import type { RoomDescriptor, SyncRoom, SyncServerConfig, WebSocketData } from "./types";
import { createFileLineageStore, lineageFingerprint, type LineageStore } from "./lineage";
import { readdir, rename as renameFile } from "node:fs/promises";
import { createFilePersistence } from "./persistence";

function createMockWs(roomName: string) {
  return {
    sendBinary(_data: Uint8Array) {},
    readyState: 1,
    data: { roomName },
  } as unknown as import("bun").ServerWebSocket<WebSocketData>;
}

const SAMPLE_MD = `---
title: Test
id: "abc123"
created: "2026-04-01T00:00:00Z"
updated: "2026-04-01T00:00:00Z"
---

# Test

Root content.

## Child A

Content A.
`;

let tempDir: string;
let config: SyncServerConfig;
let managers: RoomManager[];
let clock: TestClock;

function newManager() {
  const manager = createRoomManager(config, undefined, clock);
  managers.push(manager);
  return manager;
}

beforeEach(async () => {
  tempDir = await mkdtemp(join(tmpdir(), "bloommd-sync-test-"));
  await writeFile(join(tempDir, "test.md"), SAMPLE_MD, "utf-8");
  config = {
    baseDir: tempDir,
    port: 0,
    persistDebounceMs: 50,
    destroyDelayMs: 100,
  };
  managers = [];
  clock = new TestClock();
});

afterEach(async () => {
  await Promise.all(managers.map((manager) => manager.shutdown()));
  await rm(tempDir, { recursive: true, force: true });
});

describe("createRoomManager", () => {
  test("getOrCreateRoom loads .md file into Y.Doc", async () => {
    const manager = newManager();
    const room = await manager.getOrCreateRoom("test.md");

    expect(room.filename).toBe("test.md");
    expect(room.clients.size).toBe(0);

    const yNodes = room.yDoc.getMap("nodes");
    expect(yNodes.size).toBe(2); // root "Test" + "Child A"

    const yMeta = room.yDoc.getMap("meta");
    expect(yMeta.get("rootId")).toBeDefined();
  });

  test("getOrCreateRoom returns same room on second call", async () => {
    const manager = newManager();
    const room1 = await manager.getOrCreateRoom("test.md");
    const room2 = await manager.getOrCreateRoom("test.md");

    expect(room1).toBe(room2);
  });

  test("getOrCreateRoom throws for non-existent file", async () => {
    const manager = newManager();

    expect(manager.getOrCreateRoom("nope.md")).rejects.toThrow();
  });

  test("addClient and removeClient track clients", async () => {
    const manager = newManager();
    const room = await manager.getOrCreateRoom("test.md");
    const ws = createMockWs("test.md");

    manager.addClient(room, ws);
    expect(room.clients.size).toBe(1);

    manager.removeClient(room, ws);
    expect(room.clients.size).toBe(0);
  });

  test("persistRoom writes Y.Doc state back to .md file", async () => {
    const manager = newManager();
    const room = await manager.getOrCreateRoom("test.md");

    // Modify Y.Doc
    const yNodes = room.yDoc.getMap("nodes");
    const yMeta = room.yDoc.getMap("meta");
    const rootId = yMeta.get("rootId") as string;
    const rootNode = yNodes.get(rootId) as import("yjs").Map<unknown>;

    room.yDoc.transact(() => {
      rootNode.set("title", "Updated Title");
    });

    await manager.persistRoom(room);

    const content = await readFile(join(tempDir, "test.md"), "utf-8");
    expect(content).toContain("# Updated Title");
  });

  test("room is destroyed after destroyDelay when last client leaves", async () => {
    const manager = newManager();
    const room = await manager.getOrCreateRoom("test.md");
    const ws = createMockWs("test.md");

    manager.addClient(room, ws);
    manager.removeClient(room, ws);
    await manager.persistRoom(room);
    await Promise.resolve();

    // Room still exists immediately
    expect(manager.getRooms().has("test.md")).toBe(true);

    await clock.advanceBy(config.destroyDelayMs);

    expect(manager.getRooms().has("test.md")).toBe(false);
  });

  test("destroy is cancelled when new client joins during delay", async () => {
    const manager = newManager();
    const room = await manager.getOrCreateRoom("test.md");
    const ws1 = createMockWs("test.md");
    const ws2 = createMockWs("test.md");

    manager.addClient(room, ws1);
    manager.removeClient(room, ws1);
    await manager.persistRoom(room);
    await Promise.resolve();

    // New client joins before destroy
    await clock.advanceBy(50);
    const sameRoom = await manager.getOrCreateRoom("test.md");
    manager.addClient(sameRoom, ws2);

    // Wait past destroy delay
    await clock.advanceBy(config.destroyDelayMs);

    // Room should still exist because a client is connected
    expect(manager.getRooms().has("test.md")).toBe(true);

    manager.removeClient(sameRoom, ws2);
  });

  test("debounced persist writes after delay", async () => {
    const manager = newManager();
    const room = await manager.getOrCreateRoom("test.md");

    // Modify Y.Doc — triggers schedulePersist via update handler
    const yNodes = room.yDoc.getMap("nodes");
    const yMeta = room.yDoc.getMap("meta");
    const rootId = yMeta.get("rootId") as string;
    const rootNode = yNodes.get(rootId) as import("yjs").Map<unknown>;

    room.yDoc.transact(() => {
      rootNode.set("title", "Debounced Title");
    });

    // Not persisted immediately
    const contentBefore = await readFile(join(tempDir, "test.md"), "utf-8");
    expect(contentBefore).not.toContain("Debounced Title");

    await clock.advanceBy(config.persistDebounceMs);
    await manager.persistRoom(room);

    const contentAfter = await readFile(join(tempDir, "test.md"), "utf-8");
    expect(contentAfter).toContain("# Debounced Title");
  });

  test("persists only the latest update after a deterministic debounce", async () => {
    const savedTitles: string[] = [];
    const persistence: DocumentPersistence = {
      authorize: async () => "write",
      load: async (descriptor) => parseFile(descriptor.filename, SAMPLE_MD),
      save: async (_descriptor, document) => {
        savedTitles.push(document.nodes.get(document.rootId)?.title ?? "");
        return document;
      },
    };
    const manager = createRoomManager(config, persistence, clock);
    managers.push(manager);
    const room = await manager.getOrCreateRoom("test.md");
    const rootId = room.yDoc.getMap("meta").get("rootId") as string;
    const rootNode = room.yDoc.getMap("nodes").get(rootId) as import("yjs").Map<unknown>;

    rootNode.set("title", "First title");
    await clock.advanceBy(config.persistDebounceMs - 1);
    expect(savedTitles).toEqual([]);

    rootNode.set("title", "Latest title");
    await clock.advanceBy(config.persistDebounceMs - 1);
    expect(savedTitles).toEqual([]);
    await clock.advanceBy(1);

    expect(savedTitles).toEqual(["Latest title"]);
    expect(clock.pendingTaskCount()).toBe(0);
  });

  test("persists a healthy room when another room has a storage fault", async () => {
    await writeFile(join(tempDir, "healthy.md"), SAMPLE_MD.replaceAll("Test", "Healthy"), "utf-8");
    const savedFilenames: string[] = [];
    let shouldFault = true;
    const persistence: DocumentPersistence = {
      authorize: async () => "write",
      load: async (descriptor) => parseFile(descriptor.filename, descriptor.filename === "healthy.md"
        ? SAMPLE_MD.replaceAll("Test", "Healthy")
        : SAMPLE_MD),
      save: async (descriptor, document) => {
        if (descriptor.filename === "test.md" && shouldFault) throw new Error("test storage fault");
        savedFilenames.push(descriptor.filename);
        return document;
      },
    };
    const manager = createRoomManager(config, persistence, clock);
    managers.push(manager);
    const faulty = await manager.getOrCreateRoom("test.md");
    const healthy = await manager.getOrCreateRoom("healthy.md");
    const faultyRoot = faulty.yDoc.getMap("meta").get("rootId") as string;
    const healthyRoot = healthy.yDoc.getMap("meta").get("rootId") as string;
    (faulty.yDoc.getMap("nodes").get(faultyRoot) as import("yjs").Map<unknown>).set("title", "Faulty update");
    (healthy.yDoc.getMap("nodes").get(healthyRoot) as import("yjs").Map<unknown>).set("title", "Healthy update");

    await clock.advanceBy(config.persistDebounceMs);

    expect(faulty.lastPersistError).toBe("test storage fault");
    expect(savedFilenames).toEqual(["healthy.md"]);
    expect(manager.getRooms().has("healthy.md")).toBe(true);
    shouldFault = false;
  });

  test("reports a degraded room and its recovery through aggregate telemetry", async () => {
    const telemetry = createSyncTelemetry({ write: () => undefined });
    let shouldFault = true;
    const persistence: DocumentPersistence = {
      authorize: async () => "write",
      load: async (descriptor) => parseFile(descriptor.filename, SAMPLE_MD),
      save: async (_descriptor, document) => {
        if (shouldFault) throw new Error("synthetic persistence failure with token=must-not-leak");
        return document;
      },
    };
    const manager = createRoomManager({ ...config, telemetry }, persistence, clock);
    managers.push(manager);
    const room = await manager.getOrCreateRoom("test.md");
    const rootId = room.yDoc.getMap("meta").get("rootId") as string;
    (room.yDoc.getMap("nodes").get(rootId) as import("yjs").Map<unknown>).set("title", "Trigger telemetry");

    await expect(manager.persistRoom(room)).rejects.toThrow("synthetic persistence failure");
    expect(telemetry.snapshot()).toMatchObject({
      counters: { sync_persistence_errors_total: 1 },
      gauges: { sync_active_rooms: 1, sync_degraded_rooms: 1, sync_room_operations_in_flight: 0, sync_pending_persistence_rooms: 1 },
    });

    shouldFault = false;
    await manager.persistRoom(room);
    expect(telemetry.snapshot()).toMatchObject({
      counters: { sync_persistence_recoveries_total: 1 },
      gauges: { sync_degraded_rooms: 0 },
    });
  });

  test("exports evaluable aggregate telemetry for concurrent work across multiple rooms", async () => {
    const telemetry = createSyncTelemetry({ write: () => undefined });
    const persistence: DocumentPersistence = {
      authorize: async () => "write",
      load: async (descriptor) => parseFile(descriptor.filename, SAMPLE_MD),
      save: async (_descriptor, document) => document,
    };
    const manager = createRoomManager({ ...config, telemetry, maxRooms: 12 }, persistence, clock);
    managers.push(manager);
    const rooms = await Promise.all(Array.from({ length: 8 }, async (_value, index) => {
      const filename = `load-${index}.md`;
      const room = await manager.getOrCreateRoom(filename);
      const rootId = room.yDoc.getMap("meta").get("rootId") as string;
      (room.yDoc.getMap("nodes").get(rootId) as import("yjs").Map<unknown>).set("title", `Load ${index}`);
      return room;
    }));

    await Promise.all(rooms.map((room) => manager.persistRoom(room)));
    const metrics = telemetry.snapshot();

    expect(metrics.gauges).toMatchObject({
      sync_active_rooms: 8,
      sync_degraded_rooms: 0,
      sync_room_operations_in_flight: 0,
      sync_pending_persistence_rooms: 8,
    });
    expect(metrics.histograms.sync_persistence_duration_ms?.count).toBe(8);
    expect(telemetry.prometheus()).not.toContain("load-");
  });

  test("flushes scheduled persistence deterministically during shutdown", async () => {
    const savedTitles: string[] = [];
    const persistence: DocumentPersistence = {
      authorize: async () => "write",
      load: async (descriptor) => parseFile(descriptor.filename, SAMPLE_MD),
      save: async (_descriptor, document) => {
        savedTitles.push(document.nodes.get(document.rootId)?.title ?? "");
        return document;
      },
    };
    const manager = createRoomManager(config, persistence, clock);
    managers.push(manager);
    const room = await manager.getOrCreateRoom("test.md");
    const rootId = room.yDoc.getMap("meta").get("rootId") as string;
    (room.yDoc.getMap("nodes").get(rootId) as import("yjs").Map<unknown>).set("title", "Final shutdown title");

    expect(clock.pendingTaskCount()).toBe(1);
    await manager.shutdown();

    expect(savedTitles).toEqual(["Final shutdown title"]);
    expect(manager.getRooms().size).toBe(0);
    expect(clock.pendingTaskCount()).toBe(0);
  });

  test("stops accepting new rooms once a shutdown drain has begun", async () => {
    const manager = createRoomManager(config, undefined, clock);
    managers.push(manager);

    manager.beginDrain();

    await expect(manager.getOrCreateRoom("after-drain.md")).rejects.toBeInstanceOf(SyncServerDrainingError);
  });

  test("bounds a final flush without letting one stalled room block resource cleanup", async () => {
    const savedFilenames: string[] = [];
    const persistence: DocumentPersistence = {
      authorize: async () => "write",
      load: async (descriptor) => parseFile(descriptor.filename, SAMPLE_MD),
      save: async (descriptor, document) => {
        if (descriptor.filename === "stalled.md") return await new Promise<typeof document>(() => undefined);
        savedFilenames.push(descriptor.filename);
        return document;
      },
    };
    const manager = createRoomManager({ ...config, shutdownTimeoutMs: 25 }, persistence, clock);
    managers.push(manager);
    const healthy = await manager.getOrCreateRoom("healthy.md");
    const stalled = await manager.getOrCreateRoom("stalled.md");
    const healthyRoot = healthy.yDoc.getMap("meta").get("rootId") as string;
    const stalledRoot = stalled.yDoc.getMap("meta").get("rootId") as string;
    (healthy.yDoc.getMap("nodes").get(healthyRoot) as import("yjs").Map<unknown>).set("title", "Flush healthy");
    (stalled.yDoc.getMap("nodes").get(stalledRoot) as import("yjs").Map<unknown>).set("title", "Flush stalled");

    const shutdown = manager.shutdown();
    // Let both concurrent flushes enter their persistence adapter before the deterministic
    // shutdown deadline advances. No wall-clock waiting is involved.
    for (let tick = 0; tick < 10; tick += 1) await Promise.resolve();
    await clock.advanceBy(25);
    const result = await shutdown;

    expect(savedFilenames).toEqual(["healthy.md"]);
    expect(result).toEqual({ flushedRooms: 1, failedRoomKeys: [], timedOutRoomKeys: ["stalled.md"] });
    expect(manager.getRooms().size).toBe(0);
    expect(clock.pendingTaskCount()).toBe(0);
  });

  test("passes the latest editing user to cloud persistence", async () => {
    const savedDescriptors: RoomDescriptor[] = [];
    const persistence: DocumentPersistence = {
      authorize: async () => "write",
      load: async (descriptor) => ({
        ...parseFile(descriptor.filename, SAMPLE_MD),
        storage: { mode: "database", documentId: descriptor.documentId!, workspaceId: descriptor.workspaceId!, version: 1 },
      }),
      save: async (descriptor, document) => {
        savedDescriptors.push(descriptor);
        return { ...document, storage: { ...document.storage!, version: 2 } };
      },
    };
    const manager = createRoomManager(config, persistence, clock);
    managers.push(manager);
    const room = await manager.getOrCreateRoom({
      key: "document-id",
      filename: "test.md",
      documentId: "document-id",
      workspaceId: "workspace-id",
      userId: "user-a",
    });
    room.userId = "user-b";

    await manager.persistRoom(room);

    expect(savedDescriptors.at(-1)?.userId).toBe("user-b");
  });

  test("uses the server-owned room version when shared metadata is stale", async () => {
    const savedVersions: number[] = [];
    const persistence: DocumentPersistence = {
      authorize: async () => "write",
      load: async (descriptor) => ({
        ...parseFile(descriptor.filename, SAMPLE_MD),
        storage: { mode: "database", documentId: descriptor.documentId!, workspaceId: descriptor.workspaceId!, version: 7 },
      }),
      save: async (_descriptor, document) => {
        savedVersions.push(document.storage?.version ?? -1);
        return { ...document, storage: { ...document.storage!, version: (document.storage?.version ?? 0) + 1 } };
      },
    };
    const manager = createRoomManager(config, persistence, clock);
    managers.push(manager);
    const room = await manager.getOrCreateRoom({
      key: "document-id",
      filename: "test.md",
      documentId: "document-id",
      workspaceId: "workspace-id",
      userId: "user-a",
    });

    // Simulate a successful server-side persistence followed by a stale client metadata merge.
    room.version = 8;
    room.yDoc.getMap("meta").set("storage", { ...room.yDoc.getMap("meta").get("storage") as object, version: 7 });
    if (room.persistTimer) {
      clock.clearTimeout(room.persistTimer);
      room.persistTimer = null;
    }

    await manager.persistRoom(room);

    expect(savedVersions).toEqual([8]);
    expect(room.version).toBe(9);
  });

  test("writes a snapshot through the room authority and persists the new state", async () => {
    const savedTitles: string[] = [];
    const persistence: DocumentPersistence = {
      authorize: async () => "write",
      load: async (descriptor) => ({
        ...parseFile(descriptor.filename, SAMPLE_MD),
        storage: { mode: "database", documentId: descriptor.documentId!, workspaceId: descriptor.workspaceId!, version: 1 },
      }),
      save: async (_descriptor, document) => {
        savedTitles.push(document.nodes.get(document.rootId)?.title ?? "");
        return { ...document, storage: { ...document.storage!, version: 2 } };
      },
    };
    const manager = createRoomManager(config, persistence);
    managers.push(manager);
    const room = await manager.getOrCreateRoom({
      key: "document-id",
      filename: "test.md",
      documentId: "document-id",
      workspaceId: "workspace-id",
      userId: "user-a",
    });

    const saved = await manager.writeDocumentSnapshot({
      key: room.key,
      filename: "test.md",
      documentId: "document-id",
      workspaceId: "workspace-id",
      userId: "user-a",
    }, parseFile("test.md", "# Replacement"), 1);

    expect(savedTitles).toContain("Replacement");
    expect(saved.storage?.version).toBe(2);
    expect(room.version).toBe(2);
    expect(room.yDoc.getMap("nodes").size).toBe(1);
  });

  test("writes an offline snapshot through the room authority and rejects stale versions", async () => {
    const savedTitles: string[] = [];
    const persistence: DocumentPersistence = {
      authorize: async () => "write",
      load: async (descriptor) => ({
        ...parseFile(descriptor.filename, SAMPLE_MD),
        storage: { mode: "database", documentId: descriptor.documentId!, workspaceId: descriptor.workspaceId!, version: 4 },
      }),
      save: async (_descriptor, document) => {
        savedTitles.push(document.nodes.get(document.rootId)?.title ?? "");
        return { ...document, storage: { ...document.storage!, version: document.storage!.version + 1 } };
      },
    };
    const manager = createRoomManager(config, persistence);
    managers.push(manager);
    const descriptor: RoomDescriptor = {
      key: "document-id",
      filename: "test.md",
      documentId: "document-id",
      workspaceId: "workspace-id",
      userId: "user-a",
    };

    const saved = await manager.writeDocumentSnapshot(descriptor, parseFile("test.md", "# Snapshot"), 4);

    expect(savedTitles).toEqual(["Snapshot"]);
    expect(saved.storage?.version).toBe(5);
    await expect(manager.writeDocumentSnapshot(descriptor, parseFile("test.md", "# Stale"), 4)).rejects.toBeInstanceOf(SyncDocumentVersionConflictError);
  });

  test("@t926 refuses a snapshot from a read-only caller without opening a room or touching persistence", async () => {
    let loads = 0;
    let saves = 0;
    let permission: "read" | "write" = "read";
    const persistence: DocumentPersistence = {
      authorize: async () => permission,
      load: async (descriptor) => {
        loads += 1;
        return {
          ...parseFile(descriptor.filename, SAMPLE_MD),
          storage: { mode: "database", documentId: descriptor.documentId!, workspaceId: descriptor.workspaceId!, version: 3 },
        };
      },
      save: async (_descriptor, document) => {
        saves += 1;
        return { ...document, storage: { ...document.storage!, version: document.storage!.version + 1 } };
      },
    };
    const manager = createRoomManager(config, persistence);
    managers.push(manager);
    const descriptor: RoomDescriptor = {
      key: "document-id",
      filename: "test.md",
      documentId: "document-id",
      workspaceId: "workspace-id",
      userId: "viewer-user",
    };

    await expect(manager.writeDocumentSnapshot(descriptor, parseFile("test.md", "# Viewer"), 3)).rejects.toBeInstanceOf(SyncReadOnlyError);
    expect(manager.getRooms().has("document-id")).toBe(false);
    expect(loads).toBe(0);
    expect(saves).toBe(0);

    // No degraded room is left behind: the next write by an owner/editor works.
    permission = "write";
    const saved = await manager.writeDocumentSnapshot({ ...descriptor, userId: "editor-user" }, parseFile("test.md", "# Editor"), 3);
    expect(saved.storage?.version).toBe(4);
    expect(saves).toBe(1);
    expect(manager.getRooms().get("document-id")?.lastPersistError).toBeFalsy();
  });

  test("does not replace a document while a client is connected", async () => {
    const persistence: DocumentPersistence = {
      authorize: async () => "write",
      load: async (descriptor) => parseFile(descriptor.filename, SAMPLE_MD),
      save: async (_descriptor, document) => document,
    };
    const manager = createRoomManager(config, persistence);
    managers.push(manager);
    const descriptor: RoomDescriptor = { key: "document-id", filename: "test.md", documentId: "document-id", workspaceId: "workspace-id", userId: "user-a" };
    const room = await manager.getOrCreateRoom(descriptor);
    manager.addClient(room, createMockWs("document-id"));

    await expect(manager.writeDocumentSnapshot(descriptor, parseFile("test.md", "# Unsafe"))).rejects.toBeInstanceOf(SyncRoomBusyError);
  });

  test("replaces the state of an occupied room with a restored version and persists it (#505)", async () => {
    const saved: string[] = [];
    const persistence: DocumentPersistence = {
      authorize: async () => "write",
      load: async (descriptor) => parseFile(descriptor.filename, "# Alpha-X\n"),
      save: async (_descriptor, document) => {
        saved.push(document.nodes.get(document.rootId)?.title ?? "");
        return document;
      },
    };
    const manager = createRoomManager(config, persistence);
    managers.push(manager);
    const room = await manager.getOrCreateRoom("test.md");
    const ws = createMockWs("test.md");
    manager.addClient(room, ws);
    const updates: Uint8Array[] = [];
    room.yDoc.on("update", (update: Uint8Array) => updates.push(update));

    const result = await manager.replaceRoomDocument("test.md", parseFile("test.md", "# Alpha\n"));

    expect(result).toEqual({ replaced: true, clients: 1 });
    expect(yDocToDocument(room.yDoc).nodes.get(yDocToDocument(room.yDoc).rootId)?.title).toBe("Alpha");
    expect(saved).toEqual(["Alpha"]);
    expect(updates.length).toBeGreaterThan(0);
    expect(room.persistTimer).toBeNull();
  });

  test("keeps the path of the room when it takes a restored version, so the save passes the folder check (#505)", async () => {
    const roomPath = "/data/notes/test.md";
    const savedPaths: string[] = [];
    const persistence: DocumentPersistence = {
      authorize: async () => "write",
      load: async () => parseFile(roomPath, "# Alpha-X\n"),
      // Like the folder store: a path that is not inside the folder is refused.
      save: async (_descriptor, document) => {
        if (!document.filePath.startsWith("/data/notes/")) throw new Error("File path escapes base directory");
        savedPaths.push(document.filePath);
        return document;
      },
    };
    const manager = createRoomManager(config, persistence);
    managers.push(manager);
    const room = await manager.getOrCreateRoom("test.md");
    manager.addClient(room, createMockWs("test.md"));

    // The restored document comes from the history route as parsed text with the bare file name.
    await expect(manager.replaceRoomDocument("test.md", parseFile("test.md", "# Alpha\n"))).resolves.toEqual({ replaced: true, clients: 1 });

    expect(savedPaths).toEqual([roomPath]);
    expect(yDocToDocument(room.yDoc).filePath).toBe(roomPath);
  });

  test("a restored version that cannot be saved leaves the room on its old state and reports the error (#505)", async () => {
    let failing = true;
    const persistence: DocumentPersistence = {
      authorize: async () => "write",
      load: async (descriptor) => parseFile(descriptor.filename, "# Alpha-X\n"),
      save: async (_descriptor, document) => {
        if (failing) throw new Error("disk full");
        return document;
      },
    };
    const manager = createRoomManager(config, persistence);
    managers.push(manager);
    const room = await manager.getOrCreateRoom("test.md");
    manager.addClient(room, createMockWs("test.md"));
    const title = () => yDocToDocument(room.yDoc).nodes.get(yDocToDocument(room.yDoc).rootId)?.title;

    await expect(manager.replaceRoomDocument("test.md", parseFile("test.md", "# Alpha\n"))).rejects.toThrow("disk full");
    expect(title()).toBe("Alpha-X");
    expect(room.persistTimer).toBeNull();

    failing = false;
    await expect(manager.replaceRoomDocument("test.md", parseFile("test.md", "# Alpha\n"))).resolves.toEqual({ replaced: true, clients: 1 });
    expect(title()).toBe("Alpha");
  });

  test("a room that is not open needs no replacement (#505)", async () => {
    const persistence: DocumentPersistence = {
      authorize: async () => "write",
      load: async (descriptor) => parseFile(descriptor.filename, SAMPLE_MD),
      save: async (_descriptor, document) => document,
    };
    const manager = createRoomManager(config, persistence);
    managers.push(manager);

    await expect(manager.replaceRoomDocument("absent.md", parseFile("absent.md", "# Alpha\n"))).resolves.toEqual({ replaced: false, clients: 0 });
  });

  test("applies a checked node-content mutation while a client is connected", async () => {
    let savedContent = "";
    const persistence: DocumentPersistence = {
      authorize: async () => "write",
      load: async (descriptor) => ({
        ...parseFile(descriptor.filename, SAMPLE_MD),
        storage: { mode: "database", documentId: descriptor.documentId!, workspaceId: descriptor.workspaceId!, version: 3 },
      }),
      save: async (_descriptor, document) => {
        savedContent = document.nodes.get(document.rootId)?.content ?? "";
        return { ...document, storage: { ...document.storage!, version: 4 } };
      },
    };
    const manager = createRoomManager(config, persistence);
    managers.push(manager);
    const descriptor: RoomDescriptor = { key: "document-id", filename: "test.md", documentId: "document-id", workspaceId: "workspace-id", userId: "user-a" };
    const room = await manager.getOrCreateRoom(descriptor);
    manager.addClient(room, createMockWs("document-id"));

    const saved = await manager.applyNodeContent(descriptor, {
      nodeId: yDocToDocument(room.yDoc).rootId,
      expectedNodeTitle: "Test",
      expectedNodeContent: "Root content.",
      nextNodeContent: "Agent proposal content.",
    });

    expect(saved.nodes.get(saved.rootId)?.content).toBe("Agent proposal content.");
    expect(savedContent).toBe("Agent proposal content.");
    expect(saved.storage?.version).toBe(4);
  });

  test("merges agent knowledge nodes into a room while a person is connected", async () => {
    let saved = "";
    const persistence: DocumentPersistence = {
      authorize: async () => "write",
      load: async (descriptor) => ({
        ...parseFile(descriptor.filename, SAMPLE_MD),
        storage: { mode: "database", documentId: descriptor.documentId!, workspaceId: descriptor.workspaceId!, version: 3 },
      }),
      save: async (_descriptor, document) => {
        saved = [...document.nodes.values()].map((node) => node.title).join(",");
        return { ...document, storage: { ...document.storage!, version: 4 } };
      },
    };
    const manager = createRoomManager(config, persistence);
    managers.push(manager);
    const descriptor: RoomDescriptor = { key: "document-id", filename: "test.md", documentId: "document-id", workspaceId: "workspace-id", userId: "user-a" };
    const room = await manager.getOrCreateRoom(descriptor);
    manager.addClient(room, createMockWs("document-id"));

    const result = await manager.applyKnowledgeNodes(descriptor, [
      { ref: "t", title: "Folien bauen", status: "open", due: "2026-10-10", assignee: "Tom" },
    ]);

    const task = result.document.nodes.get(result.ids.t!);
    expect(task?.metadata).toEqual({ kind: "task", status: "open", due: "2026-10-10", assignee: "Tom", updatedAt: expect.any(String) });
    expect(result.created).toEqual([result.ids.t!]);
    expect(saved).toContain("Folien bauen");
    // Saved once: no scheduled second save that would bump the version past the one returned.
    expect(room.persistTimer).toBeNull();
    await expect(manager.applyKnowledgeNodes(descriptor, [{ id: "missing", content: "x" }])).rejects.toThrow(/does not exist/);
  });

  test("a partial node change (PATCH …/nodes/:nodeId) merges into a room a person is editing, and saves once", async () => {
    let saved: ReturnType<typeof yDocToDocument> | null = null;
    let saves = 0;
    const persistence: DocumentPersistence = {
      authorize: async () => "write",
      load: async (descriptor) => ({
        ...parseFile(descriptor.filename, SAMPLE_MD),
        storage: { mode: "database", documentId: descriptor.documentId!, workspaceId: descriptor.workspaceId!, version: 3 },
      }),
      save: async (_descriptor, document) => {
        saves += 1;
        saved = document;
        return { ...document, storage: { ...document.storage!, version: 3 + saves } };
      },
    };
    const manager = createRoomManager(config, persistence);
    managers.push(manager);
    const descriptor: RoomDescriptor = { key: "document-id", filename: "test.md", documentId: "document-id", workspaceId: "workspace-id", userId: "user-a" };
    const room = await manager.getOrCreateRoom(descriptor);
    manager.addClient(room, createMockWs("document-id"));
    const before = yDocToDocument(room.yDoc);
    const target = before.nodes.get(before.rootId)!.children.map((id) => before.nodes.get(id)!).find((node) => node.title === "Child A")!;
    const other = before.nodes.get(before.rootId)!;

    // A person types into the root node while the agent's change arrives.
    yUpdateContentDiff(room.yDoc, other.id, other.content, "Von Hand geschrieben.");
    const result = await manager.applyKnowledgeNodes(descriptor, parseKnowledgeNodePatch({ status: "done", children: [{ ref: "k", title: "Folgeaufgabe", status: "open" }] }, target.id));

    expect(result.updated).toEqual([target.id]);
    expect(result.created).toEqual([result.ids.k!]);
    const live = yDocToDocument(room.yDoc);
    expect(live.nodes.get(target.id)?.metadata).toMatchObject({ status: "done" });
    expect(live.nodes.get(target.id)?.title).toBe("Child A");
    expect(live.nodes.get(target.id)?.content).toBe(target.content);
    expect(live.nodes.get(target.id)?.children.at(-1)).toBe(result.ids.k!);
    expect(live.nodes.get(other.id)?.content.trim()).toBe("Von Hand geschrieben.");
    // The saved document carries both changes; the version is the one the route returns.
    expect(saves).toBe(1);
    expect(saved!.nodes.get(other.id)?.content.trim()).toBe("Von Hand geschrieben.");
    expect(result.document.storage?.version).toBe(4);
    // An unknown node changes nothing and says so by type, so the route can answer 404.
    await expect(manager.applyKnowledgeNodes(descriptor, parseKnowledgeNodePatch({ status: "done" }, "fehlt"))).rejects.toBeInstanceOf(KnowledgeNodeNotFoundError);
    expect(saves).toBe(1);
  });

  test("applies typed task and decision children through the checked node mutation", async () => {
    const persistence: DocumentPersistence = {
      authorize: async () => "write",
      load: async (descriptor) => parseFile(descriptor.filename, SAMPLE_MD),
      save: async (_descriptor, document) => document,
    };
    const manager = createRoomManager(config, persistence);
    managers.push(manager);
    const descriptor: RoomDescriptor = { key: "document-id", filename: "test.md", documentId: "document-id", workspaceId: "workspace-id", userId: "user-a" };
    const room = await manager.getOrCreateRoom(descriptor);
    const source = yDocToDocument(room.yDoc);
    const root = source.nodes.get(source.rootId)!;

    const saved = await manager.applyNodeContent(descriptor, {
      nodeId: root.id,
      expectedNodeTitle: root.title,
      expectedNodeContent: root.content,
      nextNodeContent: root.content,
      childNodes: [
        { title: "Verify retry path", content: "Check the retry policy.", metadata: { kind: "task", status: "open" } },
        { title: "Choose persistence policy", content: "Record the rationale.", metadata: { kind: "decision", decision: "proposed" } },
      ],
    });

    const children = saved.nodes.get(saved.rootId)!.children.map((id) => saved.nodes.get(id)!);
    const proposedChildren = children.filter((child) => child.title !== "Child A");
    expect(proposedChildren.map((child) => child.title)).toEqual(["Verify retry path", "Choose persistence policy"]);
    expect(proposedChildren.map((child) => child.metadata)).toEqual([
      { kind: "task", status: "open" },
      { kind: "decision", decision: "proposed" },
    ]);
  });

  test("rejects a node-content mutation when its target changed", async () => {
    const manager = newManager();
    const descriptor: RoomDescriptor = { key: "test.md", filename: "test.md", userId: "user-a" };
    const room = await manager.getOrCreateRoom(descriptor);

    await expect(manager.applyNodeContent(descriptor, {
      nodeId: yDocToDocument(room.yDoc).rootId,
      expectedNodeTitle: "Test",
      expectedNodeContent: "Different source content.",
      nextNodeContent: "Agent proposal content.",
    })).rejects.toBeInstanceOf(SyncNodeConflictError);
  });

  test("rejects rename while a room has pending or active collaboration", async () => {
    let renamed = false;
    const persistence: DocumentPersistence = {
      authorize: async () => "write",
      load: async (descriptor) => parseFile(descriptor.filename, SAMPLE_MD),
      save: async (_descriptor, document) => document,
      rename: async () => {
        renamed = true;
        return { documentId: "document-id", filename: "renamed.md", version: 2 };
      },
    };
    const manager = createRoomManager(config, persistence);
    managers.push(manager);
    const descriptor: RoomDescriptor = { key: "document-id", filename: "test.md", documentId: "document-id", workspaceId: "workspace-id", userId: "user-a" };
    const room = await manager.getOrCreateRoom(descriptor);
    manager.addClient(room, createMockWs("document-id"));

    await expect(manager.renameDocument(descriptor, "renamed.md", 1)).rejects.toBeInstanceOf(SyncRoomBusyError);
    expect(renamed).toBe(false);
  });

  test("flushes a disconnected pending room before rename", async () => {
    let savedTitle = "";
    let renamedAfterSave = false;
    const persistence: DocumentPersistence = {
      authorize: async () => "write",
      load: async (descriptor) => parseFile(descriptor.filename, SAMPLE_MD),
      save: async (_descriptor, document) => {
        savedTitle = document.nodes.get(document.rootId)?.title ?? "";
        return document;
      },
      rename: async () => {
        renamedAfterSave = savedTitle === "Renamed before file move";
        return { documentId: "document-id", filename: "renamed.md", version: 2 };
      },
    };
    const manager = createRoomManager(config, persistence);
    managers.push(manager);
    const descriptor: RoomDescriptor = { key: "document-id", filename: "test.md", documentId: "document-id", workspaceId: "workspace-id", userId: "user-a" };
    const room = await manager.getOrCreateRoom(descriptor);
    const rootId = room.yDoc.getMap("meta").get("rootId") as string;
    const rootNode = room.yDoc.getMap("nodes").get(rootId) as import("yjs").Map<unknown>;
    rootNode.set("title", "Renamed before file move");

    await expect(manager.renameDocument(descriptor, "renamed.md", 1)).resolves.toEqual({
      documentId: "document-id",
      filename: "renamed.md",
      version: 2,
    });
    expect(renamedAfterSave).toBe(true);
  });

  test("passes the post-flush database version to rename", async () => {
    let renameVersion: number | undefined;
    const persistence: DocumentPersistence = {
      authorize: async () => "write",
      load: async (descriptor) => ({
        ...parseFile(descriptor.filename, SAMPLE_MD),
        storage: { mode: "database", documentId: "document-id", workspaceId: "workspace-id", version: 1 },
      }),
      save: async (_descriptor, document) => ({
        ...document,
        storage: { ...document.storage!, version: document.storage!.version + 1 },
      }),
      rename: async (_descriptor, _newFilename, expectedVersion) => {
        renameVersion = expectedVersion;
        return { documentId: "document-id", filename: "renamed.md", version: expectedVersion ?? 0 };
      },
    };
    const manager = createRoomManager(config, persistence);
    managers.push(manager);
    const descriptor: RoomDescriptor = { key: "document-id", filename: "test.md", documentId: "document-id", workspaceId: "workspace-id", userId: "user-a" };
    const room = await manager.getOrCreateRoom(descriptor);
    // An unchanged room saves nothing, so only a changed one has a post-flush version.
    room.yDoc.getMap("meta").set("note", "changed");

    await manager.renameDocument(descriptor, "renamed.md", 1);

    expect(renameVersion).toBe(2);
  });

  test("does not attach a websocket to a room destroyed by a rename race", async () => {
    const persistence: DocumentPersistence = {
      authorize: async () => "write",
      load: async (descriptor) => parseFile(descriptor.filename, SAMPLE_MD),
      save: async (_descriptor, document) => document,
      rename: async () => ({ documentId: "document-id", filename: "renamed.md", version: 2 }),
    };
    const manager = createRoomManager(config, persistence);
    managers.push(manager);
    const descriptor: RoomDescriptor = { key: "document-id", filename: "test.md", documentId: "document-id", workspaceId: "workspace-id", userId: "user-a" };
    const room = await manager.getOrCreateRoom(descriptor);

    await manager.renameDocument(descriptor, "renamed.md", 1);

    expect(() => manager.addClient(room, createMockWs("document-id"))).toThrow(SyncRoomBusyError);
  });

  test("uses persistence authorization as the current role source", async () => {
    const persistence: DocumentPersistence = {
      authorize: async () => "read",
      load: async (descriptor) => parseFile(descriptor.filename, SAMPLE_MD),
      save: async (_descriptor, document) => document,
    };
    const manager = createRoomManager(config, persistence);
    managers.push(manager);
    await expect(manager.authorize({ key: "doc", filename: "test.md" })).resolves.toBe("read");
  });

  test("keeps a room alive and degraded when the final persist fails", async () => {
    let shouldFail = true;
    const persistence: DocumentPersistence = {
      authorize: async () => "write",
      load: async (descriptor) => parseFile(descriptor.filename, SAMPLE_MD),
      save: async (_descriptor, document) => {
        if (shouldFail) throw new Error("storage unavailable");
        return document;
      },
    };
    const manager = createRoomManager(config, persistence, clock);
    managers.push(manager);
    const room = await manager.getOrCreateRoom("test.md");
    const ws = createMockWs("test.md");
    manager.addClient(room, ws);
    await expect(manager.persistRoom(room)).rejects.toThrow("storage unavailable");

    expect(clock.pendingTaskCount()).toBe(0);
    expect(manager.getRooms().has("test.md")).toBe(true);
    expect(room.lastPersistError).toBe("storage unavailable");

    shouldFail = false;
    manager.removeClient(room, ws);
  });

  test("retries only a proven pre-commit persistence failure with one operation id", async () => {
    const operations: string[] = [];
    let saveCalls = 0;
    const persistence: DocumentPersistence = {
      authorize: async () => "write",
      load: async (descriptor) => parseFile(descriptor.filename, SAMPLE_MD),
      save: async (_descriptor, document, operation) => {
        saveCalls += 1;
        operations.push(operation?.id ?? "missing");
        if (saveCalls === 1) throw new SyncRetryablePersistenceError("connection refused before write");
        return document;
      },
    };
    const manager = createRoomManager({
      ...config,
      persistenceRetryMaxAttempts: 2,
      persistenceRetryBaseMs: 10,
      persistenceRetryMaxDelayMs: 10,
    }, persistence, clock);
    managers.push(manager);
    const room = await manager.getOrCreateRoom("test.md");
    const pending = manager.persistRoom(room);

    await Promise.resolve();
    await Promise.resolve();
    await clock.advanceBy(100);
    await Promise.resolve();
    await clock.advanceBy(100);
    await pending;

    expect(saveCalls).toBe(2);
    expect(operations[0]).toBe(operations[1]);
    expect(room.lastPersistError).toBeNull();
    expect(room.persistenceOperation).toBeNull();
  });

  test("confirms an interrupted commit instead of writing the same operation twice", async () => {
    let saveCalls = 0;
    const confirmedOperationIds: string[] = [];
    const persistence: DocumentPersistence = {
      authorize: async () => "write",
      load: async (descriptor) => parseFile(descriptor.filename, SAMPLE_MD),
      save: async () => {
        saveCalls += 1;
        throw new SyncPersistenceCommitUnknownError("response lost after commit");
      },
      confirmSave: async (_descriptor, operation) => {
        confirmedOperationIds.push(operation.id);
        return parseFile("test.md", SAMPLE_MD);
      },
    };
    const manager = createRoomManager(config, persistence, clock);
    managers.push(manager);
    const room = await manager.getOrCreateRoom("test.md");

    await manager.persistRoom(room);

    expect(saveCalls).toBe(1);
    expect(confirmedOperationIds).toHaveLength(1);
    expect(room.lastPersistError).toBeNull();
  });

  test("stops a safe retry when its bounded duration would be exceeded", async () => {
    let saveCalls = 0;
    let shouldFail = true;
    const persistence: DocumentPersistence = {
      authorize: async () => "write",
      load: async (descriptor) => parseFile(descriptor.filename, SAMPLE_MD),
      save: async () => {
        saveCalls += 1;
        if (shouldFail) throw new SyncRetryablePersistenceError();
        return parseFile("test.md", SAMPLE_MD);
      },
    };
    const manager = createRoomManager({
      ...config,
      persistenceRetryMaxAttempts: 3,
      persistenceRetryBaseMs: 10,
      persistenceRetryMaxDelayMs: 10,
      persistenceRetryMaxDurationMs: 5,
    }, persistence, clock);
    managers.push(manager);
    const room = await manager.getOrCreateRoom("test.md");

    await expect(manager.persistRoom(room)).rejects.toBeInstanceOf(SyncRetryablePersistenceError);

    expect(saveCalls).toBe(1);
    expect(clock.pendingTaskCount()).toBe(0);
    shouldFail = false;
  });

  test("does not retry an unconfirmed interrupted commit", async () => {
    let saveCalls = 0;
    let shouldFail = true;
    const persistence: DocumentPersistence = {
      authorize: async () => "write",
      load: async (descriptor) => parseFile(descriptor.filename, SAMPLE_MD),
      save: async () => {
        saveCalls += 1;
        if (shouldFail) throw new SyncPersistenceCommitUnknownError();
        return parseFile("test.md", SAMPLE_MD);
      },
      confirmSave: async () => null,
    };
    const manager = createRoomManager({ ...config, persistenceRetryMaxAttempts: 3 }, persistence, clock);
    managers.push(manager);
    const room = await manager.getOrCreateRoom("test.md");

    await expect(manager.persistRoom(room)).rejects.toBeInstanceOf(SyncPersistenceCommitUnknownError);

    expect(saveCalls).toBe(1);
    expect(room.lastPersistError).toBe("PERSISTENCE_COMMIT_UNKNOWN");
    expect(room.persistenceOperation).not.toBeNull();
    shouldFail = false;
  });

  test("treats a persistence timeout as an unknown commit and clears its deterministic timer", async () => {
    let releaseSave!: () => void;
    const saveGate = new Promise<import("@bloommd/core").MindMapDocument>((resolve) => { releaseSave = () => resolve(parseFile("test.md", SAMPLE_MD)); });
    const persistence: DocumentPersistence = {
      authorize: async () => "write",
      load: async (descriptor) => parseFile(descriptor.filename, SAMPLE_MD),
      save: async () => saveGate,
      confirmSave: async () => null,
    };
    const manager = createRoomManager({ ...config, persistenceSaveTimeoutMs: 25 }, persistence, clock);
    managers.push(manager);
    const room = await manager.getOrCreateRoom("test.md");
    const pending = manager.persistRoom(room);

    await Promise.resolve();
    await clock.advanceBy(25);
    await expect(pending).rejects.toBeInstanceOf(SyncPersistenceTimeoutError);
    expect(room.lastPersistError).toBe("PERSISTENCE_TIMEOUT");
    expect(clock.pendingTaskCount()).toBe(0);
    releaseSave();
  });

  test("does not retry a permission denial", async () => {
    let saveCalls = 0;
    let denyWrite = true;
    const persistence: DocumentPersistence = {
      authorize: async () => "write",
      load: async (descriptor) => parseFile(descriptor.filename, SAMPLE_MD),
      save: async () => {
        saveCalls += 1;
        if (denyWrite) throw new SyncPersistenceAuthorizationError();
        return parseFile("test.md", SAMPLE_MD);
      },
    };
    const manager = createRoomManager({ ...config, persistenceRetryMaxAttempts: 3 }, persistence, clock);
    managers.push(manager);
    const room = await manager.getOrCreateRoom("test.md");

    await expect(manager.persistRoom(room)).rejects.toBeInstanceOf(SyncPersistenceAuthorizationError);
    expect(saveCalls).toBe(1);
    expect(clock.pendingTaskCount()).toBe(0);
    denyWrite = false;
  });

  test("persists an update that arrives while an earlier save is in flight", async () => {
    let releaseFirstSave!: () => void;
    let markFirstSaveStarted!: () => void;
    const firstSaveStarted = new Promise<void>((resolve) => { markFirstSaveStarted = resolve; });
    const firstSaveGate = new Promise<void>((resolve) => { releaseFirstSave = resolve; });
    const savedTitles: string[] = [];
    let saveCount = 0;
    const persistence: DocumentPersistence = {
      authorize: async () => "write",
      load: async (descriptor) => parseFile(descriptor.filename, SAMPLE_MD),
      save: async (_descriptor, document) => {
        saveCount += 1;
        const title = document.nodes.get(document.rootId)?.title ?? "";
        if (saveCount === 1) {
          markFirstSaveStarted();
          await firstSaveGate;
        }
        savedTitles.push(title);
        return document;
      },
    };
    const manager = createRoomManager(config, persistence, clock);
    managers.push(manager);
    const room = await manager.getOrCreateRoom("test.md");
    const rootId = room.yDoc.getMap("meta").get("rootId") as string;
    const rootNode = room.yDoc.getMap("nodes").get(rootId) as import("yjs").Map<unknown>;

    rootNode.set("title", "First update");
    const firstPersist = manager.persistRoom(room);
    await firstSaveStarted;
    rootNode.set("title", "Second update");
    releaseFirstSave();
    await firstPersist;
    await clock.advanceBy(config.persistDebounceMs);
    await manager.persistRoom(room);

    expect(savedTitles.at(-1)).toBe("Second update");
    expect(saveCount).toBeGreaterThanOrEqual(2);
  });

  test("enforces the configured room capacity", async () => {
    await writeFile(join(tempDir, "second.md"), SAMPLE_MD, "utf-8");
    const manager = createRoomManager({ ...config, maxRooms: 1 });
    managers.push(manager);
    await manager.getOrCreateRoom("test.md");
    await expect(manager.getOrCreateRoom("second.md")).rejects.toThrow("capacity");
  });

  test("merges ordered Yjs updates from two users in one room before the deterministic persist", async () => {
    const savedContents: string[] = [];
    const persistence: DocumentPersistence = {
      authorize: async () => "write",
      load: async (descriptor) => parseFile(descriptor.filename, SAMPLE_MD),
      save: async (_descriptor, document) => {
        savedContents.push(document.nodes.get(document.rootId)?.content ?? "");
        return document;
      },
    };
    const manager = createRoomManager(config, persistence, clock);
    managers.push(manager);
    const room = await manager.getOrCreateRoom("test.md");
    const initialState = Y.encodeStateAsUpdate(room.yDoc);
    const firstUser = new Y.Doc();
    const secondUser = new Y.Doc();
    Y.applyUpdate(firstUser, initialState);
    Y.applyUpdate(secondUser, initialState);
    const rootId = room.yDoc.getMap("meta").get("rootId") as string;
    const firstContent = firstUser.getMap("nodeContents").get(rootId) as Y.Text;
    const secondContent = secondUser.getMap("nodeContents").get(rootId) as Y.Text;

    firstContent.insert(firstContent.length, "\nFirst user");
    Y.applyUpdate(room.yDoc, Y.encodeStateAsUpdate(firstUser));
    secondContent.insert(secondContent.length, "\nSecond user");
    Y.applyUpdate(room.yDoc, Y.encodeStateAsUpdate(secondUser));
    await clock.advanceBy(config.persistDebounceMs);

    expect(savedContents).toHaveLength(1);
    expect(savedContents[0]).toContain("First user");
    expect(savedContents[0]).toContain("Second user");
    expect(clock.pendingTaskCount()).toBe(0);
    firstUser.destroy();
    secondUser.destroy();
  });
});

describe("room presence", () => {
  const fakeWs = () => ({ sendBinary() {}, readyState: 1, data: { roomName: "test.md" } }) as unknown as ServerWebSocket<WebSocketData>;

  test("mirrors presence so a later joiner is not shown an empty room", async () => {
    const manager = newManager();
    const room = await manager.getOrCreateRoom("test.md");
    const ws = fakeWs();
    manager.addClient(room, ws);

    const peerDoc = new Y.Doc();
    const peer = new Awareness(peerDoc);
    peer.setLocalState({ name: "Peer", color: "#FF6B35", selectedNodeId: null });
    applyAwarenessUpdate(room.awareness, encodeAwarenessUpdate(peer, [peerDoc.clientID]), ws);

    expect(room.awareness.getStates().has(peerDoc.clientID)).toBe(true);
    // The connection owns that id, so a disconnect can clear exactly this client's presence.
    expect(room.awarenessClients.get(ws)?.has(peerDoc.clientID)).toBe(true);

    peer.destroy();
    peerDoc.destroy();
  });

  test("clears a disconnecting client's presence", async () => {
    const manager = newManager();
    const room = await manager.getOrCreateRoom("test.md");
    const ws = fakeWs();
    manager.addClient(room, ws);

    const peerDoc = new Y.Doc();
    const peer = new Awareness(peerDoc);
    peer.setLocalState({ name: "Peer", color: "#FF6B35", selectedNodeId: null });
    applyAwarenessUpdate(room.awareness, encodeAwarenessUpdate(peer, [peerDoc.clientID]), ws);

    releaseAwarenessClients(room, ws);
    expect(room.awareness.getStates().has(peerDoc.clientID)).toBe(false);
    expect(room.awarenessClients.has(ws)).toBe(false);

    peer.destroy();
    peerDoc.destroy();
  });
});

/**
 * Ticket #46: a change that arrives through the WebSocket path (a Y.Doc update from a client
 * origin) must end up in storage, also after a storage error. The fake below behaves like the
 * Postgres adapter: an optimistic `version`, a conflict on a stale one, synthetic data only.
 */
describe("websocket updates reach storage", () => {
  const descriptor: RoomDescriptor = {
    key: "document-id",
    filename: "test.md",
    documentId: "document-id",
    workspaceId: "workspace-id",
    userId: "user-a",
  };
  type Room = Awaited<ReturnType<RoomManager["getOrCreateRoom"]>>;

  function createVersionedStorage(options: { failures?: Array<Error> } = {}) {
    const failures = [...(options.failures ?? [])];
    const stored = { version: 1, rootContent: "", saves: 0, attempts: 0 };
    const persistence: DocumentPersistence = {
      authorize: async () => "write",
      load: async (d) => ({
        ...parseFile(d.filename, SAMPLE_MD),
        storage: { mode: "database", documentId: d.documentId!, workspaceId: d.workspaceId!, version: stored.version },
      }),
      save: async (_d, document) => {
        stored.attempts += 1;
        const failure = failures.shift();
        if (failure) throw failure;
        if (document.storage?.version !== stored.version) throw new SyncDocumentVersionConflictError();
        stored.version += 1;
        stored.saves += 1;
        stored.rootContent = document.nodes.get(document.rootId)?.content ?? "";
        return { ...document, storage: { ...document.storage!, version: stored.version } };
      },
    };
    return { stored, persistence };
  }

  /** A connected browser: its own Y.Doc, and a socket that records what the server sends it. */
  function connectClient(manager: RoomManager, room: Room) {
    const received: Uint8Array[] = [];
    const ws = {
      sendBinary: (data: Uint8Array) => { received.push(data); },
      readyState: 1,
      data: { roomName: room.key },
    } as unknown as ServerWebSocket<WebSocketData>;
    manager.addClient(room, ws);
    const doc = new Y.Doc();
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(room.yDoc));
    return { ws, doc, received };
  }

  /** Edits the client document and delivers the update the way onMessage does (MSG_SYNC update). */
  function editFromClient(room: Room, client: ReturnType<typeof connectClient>, text: string) {
    const rootId = room.yDoc.getMap("meta").get("rootId") as string;
    const content = client.doc.getMap("nodeContents").get(rootId) as Y.Text;
    let update: Uint8Array | null = null;
    const capture = (next: Uint8Array) => { update = next; };
    client.doc.on("update", capture);
    content.insert(content.length, text);
    client.doc.off("update", capture);
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, 0);
    syncProtocol.writeUpdate(encoder, update!);
    handleSyncMessage(room.yDoc, encoding.toUint8Array(encoder), client.ws, room);
  }

  /** Lets queued promise work (the async save chain) finish after a clock step. */
  async function settle() {
    for (let i = 0; i < 10; i += 1) await new Promise<void>((resolve) => setImmediate(resolve));
  }

  test("persists a client update after the debounce and relays it to the other clients", async () => {
    const { stored, persistence } = createVersionedStorage();
    const manager = createRoomManager(config, persistence, clock);
    managers.push(manager);
    const room = await manager.getOrCreateRoom(descriptor);
    const author = connectClient(manager, room);
    const peer = connectClient(manager, room);

    editFromClient(room, author, "\nEdited over the socket");
    expect(peer.received.length).toBe(1);
    expect(author.received.length).toBe(0);

    await clock.advanceBy(config.persistDebounceMs);
    await settle();

    expect(stored.saves).toBe(1);
    expect(stored.rootContent).toContain("Edited over the socket");
    expect(room.version).toBe(2);
    expect(room.lastPersistError).toBeNull();
  });

  test("keeps the version chain intact and relays the persisted version", async () => {
    const { stored, persistence } = createVersionedStorage();
    const manager = createRoomManager(config, persistence, clock);
    managers.push(manager);
    const room = await manager.getOrCreateRoom(descriptor);
    const author = connectClient(manager, room);
    const peer = connectClient(manager, room);

    editFromClient(room, author, "\nfirst");
    await clock.advanceBy(config.persistDebounceMs);
    await settle();
    // The edit, then the PERSISTENCE_ORIGIN transaction (new storage.version): relayed, but not a new edit.
    expect(peer.received.length).toBe(2);
    editFromClient(room, author, "\nsecond");
    await clock.advanceBy(config.persistDebounceMs);
    await settle();

    expect(stored.saves).toBe(2);
    expect(stored.version).toBe(3);
    expect(stored.rootContent).toContain("first");
    expect(stored.rootContent).toContain("second");
  });

  test("@t261 a peer that only gets the relayed updates applies a change the server makes after a save", async () => {
    const { stored, persistence } = createVersionedStorage();
    const manager = createRoomManager(config, persistence, clock);
    managers.push(manager);
    const room = await manager.getOrCreateRoom(descriptor);
    const author = connectClient(manager, room);
    const peer = connectClient(manager, room);
    const applyReceived = () => {
      for (const message of peer.received.splice(0)) {
        const decoder = decoding.createDecoder(message);
        expect(decoding.readVarUint(decoder)).toBe(0);
        syncProtocol.readSyncMessage(decoder, encoding.createEncoder(), peer.doc, "server");
      }
    };

    editFromClient(room, author, "\nfirst");
    await clock.advanceBy(config.persistDebounceMs);
    await settle();
    expect(stored.saves).toBe(1);
    // A change the server makes itself (like an offline merge's conflict copy) continues the clock the
    // save's storage update started. Without that update the peer would keep this one as pending.
    const rootId = room.yDoc.getMap("meta").get("rootId") as string;
    room.yDoc.transact(() => {
      (room.yDoc.getMap("nodeContents").get(rootId) as Y.Text).insert(0, "server-made ");
    }, author.ws);
    applyReceived();

    expect(peer.doc.store.pendingStructs).toBeNull();
    expect((peer.doc.getMap("meta").get("storage") as { version?: number }).version).toBe(2);
    expect((peer.doc.getMap("nodeContents").get(rootId) as Y.Text).toString()).toStartWith("server-made ");
  });

  test("saves a client update that arrives while the server is draining", async () => {
    const { stored, persistence } = createVersionedStorage();
    const manager = createRoomManager(config, persistence, clock);
    managers.push(manager);
    const room = await manager.getOrCreateRoom(descriptor);
    const author = connectClient(manager, room);

    manager.beginDrain();
    editFromClient(room, author, "\nduring drain");
    expect(room.persistTimer).toBeNull();
    const result = await manager.shutdown();

    expect(result.failedRoomKeys).toEqual([]);
    expect(stored.rootContent).toContain("during drain");
  });

  test("persists a client update when the last client leaves", async () => {
    const { stored, persistence } = createVersionedStorage();
    const manager = createRoomManager(config, persistence, clock);
    managers.push(manager);
    const room = await manager.getOrCreateRoom(descriptor);
    const author = connectClient(manager, room);

    editFromClient(room, author, "\nbefore leaving");
    manager.removeClient(room, author.ws);
    await settle();

    expect(stored.rootContent).toContain("before leaving");
  });

  test("retries a failed debounced save by itself and persists the pending client update", async () => {
    const { stored, persistence } = createVersionedStorage({ failures: [new Error("storage unavailable")] });
    const manager = createRoomManager(config, persistence, clock);
    managers.push(manager);
    const room = await manager.getOrCreateRoom(descriptor);
    const author = connectClient(manager, room);

    editFromClient(room, author, "\nlost unless retried");
    await clock.advanceBy(config.persistDebounceMs);
    await settle();
    expect(room.lastPersistError).toBe("storage unavailable");
    expect(stored.saves).toBe(0);

    // No further edit: the room itself has to bring the pending change to storage.
    await clock.advanceBy(60_000);
    await settle();

    expect(stored.rootContent).toContain("lost unless retried");
    expect(room.lastPersistError).toBeNull();
    expect(room.version).toBe(2);
  });

  test("recovers after several consecutive failures and does not hammer storage", async () => {
    const { stored, persistence } = createVersionedStorage({
      failures: [new Error("storage unavailable"), new Error("storage unavailable"), new Error("storage unavailable")],
    });
    const manager = createRoomManager(config, persistence, clock);
    managers.push(manager);
    const room = await manager.getOrCreateRoom(descriptor);
    const author = connectClient(manager, room);

    editFromClient(room, author, "\nafter an outage");
    await clock.advanceBy(config.persistDebounceMs);
    await settle();
    // Shortly after the first failure there is no immediate retry storm.
    await clock.advanceBy(1);
    await settle();
    expect(stored.attempts).toBeLessThanOrEqual(2);

    // Each retry is scheduled only after the previous save settled, so step through the backoff.
    for (let step = 0; step < 60; step += 1) {
      await clock.advanceBy(1_000);
      await settle();
    }

    expect(stored.attempts).toBe(4);
    expect(stored.rootContent).toContain("after an outage");
    expect(room.lastPersistError).toBeNull();
  });

  test("retries the final save of a room whose last client left while storage was failing", async () => {
    // The debounced save fails first, so no timer is left when the last client disconnects and
    // its final flush fails as well.
    const { stored, persistence } = createVersionedStorage({
      failures: [new Error("storage unavailable"), new Error("storage unavailable")],
    });
    const manager = createRoomManager(config, persistence, clock);
    managers.push(manager);
    const room = await manager.getOrCreateRoom(descriptor);
    const author = connectClient(manager, room);

    editFromClient(room, author, "\nlast words");
    await clock.advanceBy(config.persistDebounceMs);
    await settle();
    manager.removeClient(room, author.ws);
    await settle();
    expect(room.lastPersistError).toBe("storage unavailable");
    expect(stored.attempts).toBe(2);
    expect(manager.getRooms().has(descriptor.key)).toBe(true);

    await clock.advanceBy(60_000);
    await settle();

    expect(stored.rootContent).toContain("last words");
    expect(room.lastPersistError).toBeNull();
  });

  test("does not retry a conflict that retrying cannot resolve", async () => {
    const { stored, persistence } = createVersionedStorage({ failures: [new SyncDocumentVersionConflictError()] });
    const manager = createRoomManager(config, persistence, clock);
    managers.push(manager);
    const room = await manager.getOrCreateRoom(descriptor);
    const author = connectClient(manager, room);

    editFromClient(room, author, "\nconflicting");
    await clock.advanceBy(config.persistDebounceMs);
    await settle();
    await clock.advanceBy(10 * 60_000);
    await settle();

    expect(stored.attempts).toBe(1);
    expect(room.lastPersistError).toBe("VERSION_CONFLICT");
  });
});

describe("account quota rejection of a room save (#380)", () => {
  test("tells every client with 4013, drops the room and does not leave it degraded", async () => {
    const closed: Array<{ code: number; reason: string }> = [];
    const ws = {
      sendBinary() {},
      readyState: 1,
      data: { roomName: "test.md" },
      close(code: number, reason: string) { closed.push({ code, reason }); },
    } as unknown as import("bun").ServerWebSocket<WebSocketData>;
    const telemetry = createSyncTelemetry({ write: () => undefined });
    const persistence: DocumentPersistence = {
      authorize: async () => "write",
      load: async (descriptor) => parseFile(descriptor.filename, SAMPLE_MD),
      save: async () => { throw new AccountQuotaExceededError(123, 456); },
    };
    const manager = createRoomManager({ ...config, telemetry }, persistence, clock);
    managers.push(manager);
    const room = await manager.getOrCreateRoom("test.md");
    manager.addClient(room, ws);
    const rootId = room.yDoc.getMap("meta").get("rootId") as string;
    (room.yDoc.getMap("nodes").get(rootId) as import("yjs").Map<unknown>).set("title", "Grows");

    await expect(manager.persistRoom(room)).rejects.toBeInstanceOf(AccountQuotaExceededError);

    expect(closed).toEqual([{ code: QUOTA_EXCEEDED_CLOSE_CODE, reason: "QUOTA_EXCEEDED" }]);
    expect(QUOTA_EXCEEDED_CLOSE_CODE).toBe(4013);
    expect(manager.getRooms().has("test.md")).toBe(false);
    expect(room.lastPersistError).toBeNull();
    expect(telemetry.snapshot().counters).toMatchObject({ sync_persistence_quota_rejections_total: 1 });
    expect(telemetry.snapshot().counters.sync_persistence_errors_total ?? 0).toBe(0);
  });

  test("a snapshot write refused by the quota is reported and leaves no degraded room behind", async () => {
    const persistence: DocumentPersistence = {
      authorize: async () => "write",
      load: async (descriptor) => parseFile(descriptor.filename, SAMPLE_MD),
      save: async () => { throw new AccountQuotaExceededError(1, 2); },
    };
    const manager = createRoomManager(config, persistence, clock);
    managers.push(manager);
    const descriptor: RoomDescriptor = { key: "doc-1", filename: "test.md", workspaceId: "w", documentId: "doc-1", userId: "u", permission: "write" };

    await expect(manager.writeDocumentSnapshot(descriptor, parseFile("test.md", "# Bigger"))).rejects.toBeInstanceOf(AccountQuotaExceededError);
    expect(manager.getRooms().has("doc-1")).toBe(false);
  });
});

describe("reopened room keeps its Yjs history (#261)", () => {
  function reconcile(device: string, base: Uint8Array, local: Uint8Array): Uint8Array {
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, MSG_RECONCILE);
    encoding.writeVarString(encoder, device);
    encoding.writeVarUint8Array(encoder, base);
    encoding.writeVarUint8Array(encoder, local);
    return encoding.toUint8Array(encoder);
  }

  async function closeRoom(manager: RoomManager, ws: ServerWebSocket<WebSocketData>, room: Awaited<ReturnType<RoomManager["getOrCreateRoom"]>>) {
    manager.removeClient(room, ws);
    await manager.persistRoom(room);
    await Promise.resolve();
    await clock.advanceBy(config.destroyDelayMs);
    expect(manager.getRooms().has("test.md")).toBe(false);
  }

  test("two offline clients reconnect one after the other: the node keeps the last state, the other one is the copy", async () => {
    // Run it often: without the remembered history the outcome depended on random client ids.
    for (let run = 0; run < 25; run++) {
      await writeFile(join(tempDir, "test.md"), SAMPLE_MD, "utf-8");
      const manager = newManager();
      const first = await manager.getOrCreateRoom("test.md");
      const wsOpen = createMockWs("test.md");
      manager.addClient(first, wsOpen);
      const base = Y.encodeStateAsUpdate(first.yDoc);
      const a = new Y.Doc();
      const b = new Y.Doc();
      Y.applyUpdate(a, base);
      Y.applyUpdate(b, base);
      await closeRoom(manager, wsOpen, first);
      yRenameNode(a, [...yDocToDocument(a).nodes.values()].find((node) => node.title === "Child A")!.id, "Child A-A");
      yRenameNode(b, [...yDocToDocument(b).nodes.values()].find((node) => node.title === "Child A")!.id, "Child A-B");

      const room = await manager.getOrCreateRoom("test.md");
      handleSyncMessage(room.yDoc, reconcile("Gerät A", base, Y.encodeStateAsUpdate(a)), createMockWs("test.md"), room);
      handleSyncMessage(room.yDoc, reconcile("Gerät B", base, Y.encodeStateAsUpdate(b)), createMockWs("test.md"), room);

      const document = yDocToDocument(room.yDoc);
      expect([...document.nodes.values()].some((node) => node.title === "Child A-B")).toBe(true);
      expect(listConflictCopies(document).map((copy) => copy.title)).toEqual(["Child A-A"]);
      await manager.shutdown();
    }
  });

  test("a file changed in the meantime starts a new history", async () => {
    const manager = newManager();
    const first = await manager.getOrCreateRoom("test.md");
    const ws = createMockWs("test.md");
    manager.addClient(first, ws);
    const before = Y.encodeStateVector(first.yDoc);
    await closeRoom(manager, ws, first);

    await writeFile(join(tempDir, "test.md"), SAMPLE_MD.replace("Content A.", "Changed outside."), "utf-8");
    const reopened = await manager.getOrCreateRoom("test.md");
    expect(yDocToDocument(reopened.yDoc).nodes.size).toBeGreaterThan(0);
    expect([...yDocToDocument(reopened.yDoc).nodes.values()].some((node) => node.content.includes("Changed outside."))).toBe(true);
    expect(Y.encodeStateVector(reopened.yDoc)).not.toEqual(before);
  });
});

describe("offline merge after a restart of the sync server (#493)", () => {
  function reconcile(device: string, base: Uint8Array, local: Uint8Array): Uint8Array {
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, MSG_RECONCILE);
    encoding.writeVarString(encoder, device);
    encoding.writeVarUint8Array(encoder, base);
    encoding.writeVarUint8Array(encoder, local);
    return encoding.toUint8Array(encoder);
  }

  function closingWs(closed: number[]) {
    return { ...createMockWs("test.md"), close: (code: number) => closed.push(code) } as unknown as ServerWebSocket<WebSocketData>;
  }

  /** Both clients take the room's state, the room is saved, then both edit offline (the #261 case). */
  async function offlineEdits(manager: RoomManager) {
    const room = await manager.getOrCreateRoom("test.md");
    const ws = createMockWs("test.md");
    manager.addClient(room, ws);
    const base = Y.encodeStateAsUpdate(room.yDoc);
    const a = new Y.Doc();
    const b = new Y.Doc();
    Y.applyUpdate(a, base);
    Y.applyUpdate(b, base);
    const childId = [...yDocToDocument(a).nodes.values()].find((node) => node.title === "Child A")!.id;
    yRenameNode(a, childId, "Child A-A");
    yAddNode(a, yDocToDocument(a).rootId, "Delta");
    yRenameNode(b, childId, "Child A-B");
    manager.removeClient(room, ws);
    // The last client leaving starts a save; wait for it, so the next save holds the merge.
    await manager.persistRoom(room);
    return { base, a, b };
  }

  /** The history file is written beside the save; a crash test needs it on disk first. */
  async function lineageOnDisk(room: SyncRoom) {
    const store = createFileLineageStore(join(tempDir, ".bloommd", "sync-lineage"));
    const expected = lineageFingerprint(yDocToDocument(room.yDoc));
    for (let attempt = 0; attempt < 200; attempt++) {
      if ((await store.load(room.key))?.content === expected) return;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    throw new Error("lineage file was not written");
  }

  function expectRuleA(document: ReturnType<typeof yDocToDocument>) {
    const titles = [...document.nodes.values()].map((node) => node.title);
    expect(titles.filter((title) => title === "Child A-B")).toHaveLength(1);
    expect(titles.filter((title) => title === "Delta")).toHaveLength(1);
    expect(titles).not.toContain("Child A-A");
    expect(listConflictCopies(document).map((copy) => [copy.title, copy.device])).toEqual([["Child A-A", "Gerät A"]]);
  }

  test("restart between the reconnects of A and B: B's state stays in the node, A's becomes the copy", async () => {
    // Several runs: the outcome of an unrelated history depends on random client ids.
    for (let run = 0; run < 10; run++) {
      await rm(join(tempDir, ".bloommd"), { recursive: true, force: true });
      await writeFile(join(tempDir, "test.md"), SAMPLE_MD, "utf-8");
      const before = newManager();
      const { base, a, b } = await offlineEdits(before);
      const room = await before.getOrCreateRoom("test.md");
      handleSyncMessage(room.yDoc, reconcile("Gerät A", base, Y.encodeStateAsUpdate(a)), createMockWs("test.md"), room);
      await before.persistRoom(room);
      expect(await readFile(join(tempDir, "test.md"), "utf-8")).toContain("## Child A-A");
      await before.shutdown();

      const after = newManager();
      const reopened = await after.getOrCreateRoom("test.md");
      const closed: number[] = [];
      handleSyncMessage(reopened.yDoc, reconcile("Gerät B", base, Y.encodeStateAsUpdate(b)), closingWs(closed), reopened);
      expect(closed).toEqual([]);
      expectRuleA(yDocToDocument(reopened.yDoc));
      await after.persistRoom(reopened);
      const stored = await readFile(join(tempDir, "test.md"), "utf-8");
      expect(stored).toContain("## Child A-B");
      expect(stored).toContain("## Konflikt: Child A-A (");
      expect(stored).toContain("## Delta");
      await after.shutdown();
    }
  });

  test("restart before any reconnect: both clients merge by rule A", async () => {
    for (let run = 0; run < 10; run++) {
      await rm(join(tempDir, ".bloommd"), { recursive: true, force: true });
      await writeFile(join(tempDir, "test.md"), SAMPLE_MD, "utf-8");
      const before = newManager();
      const { base, a, b } = await offlineEdits(before);
      await before.shutdown();

      const after = newManager();
      const room = await after.getOrCreateRoom("test.md");
      const closed: number[] = [];
      handleSyncMessage(room.yDoc, reconcile("Gerät A", base, Y.encodeStateAsUpdate(a)), closingWs(closed), room);
      handleSyncMessage(room.yDoc, reconcile("Gerät B", base, Y.encodeStateAsUpdate(b)), closingWs(closed), room);
      expect(closed).toEqual([]);
      expectRuleA(yDocToDocument(room.yDoc));
      await after.shutdown();
    }
  });

  test("a crash without shutdown keeps the history of the last save", async () => {
    const before = newManager();
    const { base, a, b } = await offlineEdits(before);
    const room = await before.getOrCreateRoom("test.md");
    handleSyncMessage(room.yDoc, reconcile("Gerät A", base, Y.encodeStateAsUpdate(a)), createMockWs("test.md"), room);
    await before.persistRoom(room);
    await lineageOnDisk(room);
    // No shutdown: the new manager only has what the last save left on disk.
    const after = newManager();
    const reopened = await after.getOrCreateRoom("test.md");
    const closed: number[] = [];
    handleSyncMessage(reopened.yDoc, reconcile("Gerät B", base, Y.encodeStateAsUpdate(b)), closingWs(closed), reopened);
    expect(closed).toEqual([]);
    expectRuleA(yDocToDocument(reopened.yDoc));
  });

  test("a file changed while the server was down starts a new history; a stale client is refused, nothing is merged", async () => {
    const before = newManager();
    const { base, a } = await offlineEdits(before);
    const room = await before.getOrCreateRoom("test.md");
    room.yDoc.transact(() => yRenameNode(room.yDoc, [...yDocToDocument(room.yDoc).nodes.values()].find((node) => node.title === "Child A")!.id, "Child A-Server"));
    await before.persistRoom(room);
    await before.shutdown();
    await writeFile(join(tempDir, "test.md"), SAMPLE_MD.replace("## Child A", "## Child A outside"), "utf-8");

    const after = newManager();
    const reopened = await after.getOrCreateRoom("test.md");
    const stored = Y.encodeStateAsUpdate(reopened.yDoc);
    const closed: number[] = [];
    handleSyncMessage(reopened.yDoc, reconcile("Gerät A", base, Y.encodeStateAsUpdate(a)), closingWs(closed), reopened);
    expect(closed).toEqual([4014]);
    expect(Y.encodeStateAsUpdate(reopened.yDoc)).toEqual(stored);
  });

  const lineageDir = () => join(tempDir, ".bloommd", "sync-lineage");

  test("cloud mode keeps no history file: it neither writes one nor reads one left by the folder mode", async () => {
    // With a database the history file would be a copy of the document outside the database.
    const cloudConfig = { ...config, databaseUrl: "postgres://example.invalid/bloommd" };
    const cloud = createRoomManager(cloudConfig, undefined, clock);
    managers.push(cloud);
    const { base, a } = await offlineEdits(cloud);
    const room = await cloud.getOrCreateRoom("test.md");
    handleSyncMessage(room.yDoc, reconcile("Gerät A", base, Y.encodeStateAsUpdate(a)), createMockWs("test.md"), room);
    await cloud.persistRoom(room);
    await cloud.shutdown();
    expect(await readdir(join(tempDir, ".bloommd")).catch(() => [])).not.toContain("sync-lineage");

    // A room with a storage version (a cloud document) writes none either, even without the setting.
    const versioned: DocumentPersistence = {
      authorize: async () => "write",
      load: async (descriptor) => ({
        ...parseFile(descriptor.filename, SAMPLE_MD),
        storage: { mode: "database", documentId: "document-id", workspaceId: "workspace-id", version: 1 },
      }),
      save: async (_descriptor, document) => ({ ...document, storage: { ...document.storage!, version: document.storage!.version + 1 } }),
    };
    const versionedManager = createRoomManager(config, versioned, clock);
    managers.push(versionedManager);
    const versionedRoom = await versionedManager.getOrCreateRoom("test.md");
    versionedRoom.yDoc.transact(() => yAddNode(versionedRoom.yDoc, yDocToDocument(versionedRoom.yDoc).rootId, "Cloud"));
    await versionedManager.persistRoom(versionedRoom);
    await versionedManager.shutdown();
    expect(await readdir(join(tempDir, ".bloommd")).catch(() => [])).not.toContain("sync-lineage");

    // A file the folder mode left is not read in cloud mode: B is refused as before #493.
    await writeFile(join(tempDir, "test.md"), SAMPLE_MD, "utf-8");
    const folder = newManager();
    const second = await offlineEdits(folder);
    const folderRoom = await folder.getOrCreateRoom("test.md");
    handleSyncMessage(folderRoom.yDoc, reconcile("Gerät A", second.base, Y.encodeStateAsUpdate(second.a)), createMockWs("test.md"), folderRoom);
    await folder.persistRoom(folderRoom);
    await folder.shutdown();
    expect(await readdir(lineageDir())).toHaveLength(1);
    const cloudAfter = createRoomManager(cloudConfig, undefined, clock);
    managers.push(cloudAfter);
    const reopened = await cloudAfter.getOrCreateRoom("test.md");
    const closed: number[] = [];
    handleSyncMessage(reopened.yDoc, reconcile("Gerät B", second.base, Y.encodeStateAsUpdate(second.b)), closingWs(closed), reopened);
    expect(closed).toEqual([4014]);
  });

  describe("history of a cloud document in the database (#861)", () => {
    /** A database of one document and a store that keeps histories with their version, as `lineage-database.ts` does. */
    function cloudWorld() {
      const db = { document: { ...parseFile("test.md", SAMPLE_MD), storage: { mode: "database" as const, documentId: "document-id", workspaceId: "workspace-id", version: 1 } } as MindMapDocument };
      const rows = new Map<string, Awaited<ReturnType<LineageStore["load"]>>>();
      const calls = { save: 0, load: 0, remove: 0 };
      const behaviour = { failLoad: false, failSave: false };
      const store: LineageStore = {
        versioned: true,
        save: async (key, lineage) => {
          calls.save += 1;
          if (behaviour.failSave) throw new Error("table unavailable");
          rows.set(key, lineage);
        },
        load: async (key) => {
          calls.load += 1;
          if (behaviour.failLoad) throw new Error("table unavailable");
          return rows.get(key) ?? null;
        },
        remove: async (key) => { calls.remove += 1; rows.delete(key); },
        move: async () => undefined,
      };
      const persistence: DocumentPersistence = {
        lineage: store,
        authorize: async () => "write",
        // What the database holds is read again from its Markdown: node ids are derived from the text anew.
        load: async (descriptor) => ({ ...parseFile(descriptor.filename, serializeToMarkdown(db.document)), storage: db.document.storage }),
        save: async (_descriptor, document) => {
          db.document = { ...document, storage: { ...document.storage!, version: document.storage!.version + 1 } };
          return db.document;
        },
      };
      const open = () => {
        const manager = createRoomManager(config, persistence, clock);
        managers.push(manager);
        return manager;
      };
      return { db, rows, calls, behaviour, store, persistence, open };
    }
    const descriptor = { key: "00000000-0000-4000-8000-000000000001", filename: "test.md", documentId: "00000000-0000-4000-8000-000000000001", workspaceId: "workspace-id", userId: "user-id" };

    async function editAndSave(manager: RoomManager, title: string) {
      const room = await manager.getOrCreateRoom(descriptor);
      room.yDoc.transact(() => yAddNode(room.yDoc, yDocToDocument(room.yDoc).rootId, title));
      await manager.persistRoom(room);
      return room;
    }

    test("the history is stored with the saved version, and a restarted server goes on with the same history id", async () => {
      const world = cloudWorld();
      const first = world.open();
      const room = await editAndSave(first, "Nach Neustart");
      const id = room.lineageId;
      await first.shutdown();
      expect(world.rows.get(descriptor.key)).toMatchObject({ id, version: 2 });

      const second = world.open();
      const reopened = await second.getOrCreateRoom(descriptor);
      expect(reopened.lineageId).toBe(id);
      expect([...yDocToDocument(reopened.yDoc).nodes.values()].some((node) => node.title === "Nach Neustart")).toBe(true);
    });

    test("a document saved elsewhere since (other version) gets a new history", async () => {
      const world = cloudWorld();
      const first = world.open();
      const id = (await editAndSave(first, "Alt")).lineageId;
      await first.shutdown();
      world.db.document = { ...world.db.document, storage: { ...world.db.document.storage!, version: 5 } };

      const reopened = await world.open().getOrCreateRoom(descriptor);
      expect(reopened.lineageId).not.toBe(id);
    });

    test("the same version with other content (fingerprint differs) gets a new history", async () => {
      const world = cloudWorld();
      const first = world.open();
      const id = (await editAndSave(first, "Alt")).lineageId;
      await first.shutdown();
      world.db.document = { ...parseFile("test.md", "# Ganz anderer Inhalt"), storage: world.db.document.storage };

      const reopened = await world.open().getOrCreateRoom(descriptor);
      expect(reopened.lineageId).not.toBe(id);
      expect([...yDocToDocument(reopened.yDoc).nodes.values()].some((node) => node.title === "Ganz anderer Inhalt")).toBe(true);
    });

    test("a history that no longer fits is removed when the room opens, and a failing removal does not keep it closed", async () => {
      const world = cloudWorld();
      const first = world.open();
      await editAndSave(first, "Alt");
      await first.shutdown();
      expect(world.rows.size).toBe(1);
      world.db.document = { ...world.db.document, storage: { ...world.db.document.storage!, version: 5 } };
      const reopened = await world.open().getOrCreateRoom(descriptor);
      expect(world.calls.remove).toBe(1);
      // The new room has not been saved yet, so the stale row is gone and nothing replaced it.
      expect(world.rows.has(descriptor.key)).toBe(false);
      expect(reopened.version).toBe(5);

      const failing = cloudWorld();
      const opening = failing.open();
      await editAndSave(opening, "Alt");
      await opening.shutdown();
      failing.db.document = { ...failing.db.document, storage: { ...failing.db.document.storage!, version: 7 } };
      failing.store.remove = async () => { throw new Error("database unavailable"); };
      const again = await failing.open().getOrCreateRoom(descriptor);
      expect(again.version).toBe(7);
    });

    test("a history that fits is kept when the room opens", async () => {
      const world = cloudWorld();
      const first = world.open();
      await editAndSave(first, "Passt");
      await first.shutdown();
      await world.open().getOrCreateRoom(descriptor);
      expect(world.calls.remove).toBe(0);
      expect(world.rows.size).toBe(1);
    });

    test("a store that fails to read or write never keeps the room closed or fails a save", async () => {
      const world = cloudWorld();
      world.behaviour.failSave = true;
      const first = world.open();
      const room = await editAndSave(first, "Speichern geht weiter");
      expect(room.lastPersistError).toBeNull();
      expect(world.db.document.storage!.version).toBe(2);
      await first.shutdown();

      world.behaviour.failLoad = true;
      const reopened = await world.open().getOrCreateRoom(descriptor);
      expect([...yDocToDocument(reopened.yDoc).nodes.values()].some((node) => node.title === "Speichern geht weiter")).toBe(true);
    });

    test("a document without an id (create:) has nothing to restore and a folder room never uses the database store", async () => {
      const world = cloudWorld();
      // A folder document (no storage version) is not written to a store that keeps versions.
      const folderPersistence: DocumentPersistence = {
        lineage: world.store,
        authorize: async () => "write",
        load: async (d) => parseFile(d.filename, SAMPLE_MD),
        save: async (_d, document) => document,
      };
      const manager = createRoomManager(config, folderPersistence, clock);
      managers.push(manager);
      const room = await manager.getOrCreateRoom("test.md");
      room.yDoc.transact(() => yAddNode(room.yDoc, yDocToDocument(room.yDoc).rootId, "Ordner"));
      await manager.persistRoom(room);
      await manager.shutdown();
      expect(world.calls.save).toBe(0);
    });

    test("deleting a document removes its history", async () => {
      const world = cloudWorld();
      const first = world.open();
      await editAndSave(first, "Wird gelöscht");
      await first.shutdown();
      expect(world.rows.size).toBe(1);
      const deleting: DocumentPersistence = { ...world.persistence, delete: async () => undefined };
      const manager = createRoomManager(config, deleting, clock);
      managers.push(manager);
      await manager.deleteDocument(descriptor);
      expect(world.calls.remove).toBeGreaterThan(0);
      expect(world.rows.size).toBe(0);
    });
  });

  test("a room manager without a base directory keeps no history file and still works", async () => {
    // A library consumer or a test can build the manager with a partial config. The history file
    // is optional, so a missing `baseDir` must not stop the manager from being created (#493).
    const { baseDir: _omitted, ...partial } = config;
    const persistence: DocumentPersistence = {
      authorize: async () => "write",
      load: async (descriptor) => parseFile(descriptor.filename, SAMPLE_MD),
      save: async (_descriptor, document) => document,
    };
    const manager = createRoomManager(partial as never, persistence, clock);
    managers.push(manager);
    const room = await manager.getOrCreateRoom("test.md");
    room.yDoc.transact(() => yAddNode(room.yDoc, yDocToDocument(room.yDoc).rootId, "No base directory"));
    await manager.persistRoom(room);
    await manager.shutdown();
    expect(await readdir(tempDir).catch(() => [])).not.toContain(".bloommd");
  });

  test("a hanging history write does not hold the shutdown past its time limit", async () => {
    const lines: string[] = [];
    const telemetry = createSyncTelemetry({ write: (line: string) => void lines.push(line) });
    const hanging: LineageStore = {
      save: () => new Promise<void>(() => undefined),
      load: async () => null,
      remove: async () => undefined,
      move: async () => undefined,
    };
    // Not added to `managers`: the hanging write never ends, so a second shutdown would wait on it.
    const manager = createRoomManager({ ...config, telemetry, lineageStore: hanging }, undefined, clock);
    const room = await manager.getOrCreateRoom("test.md");
    room.yDoc.transact(() => yAddNode(room.yDoc, yDocToDocument(room.yDoc).rootId, "Hanging disk"));
    await manager.persistRoom(room);

    const shutdown = manager.shutdown({ timeoutMs: 50 });
    for (let tick = 0; tick < 10; tick += 1) await Promise.resolve();
    await clock.advanceBy(50);
    const result = await shutdown;

    expect(result.failedRoomKeys).toEqual([]);
    expect(lines.some((line) => line.includes("shutdown.lineage") && line.includes("error"))).toBe(true);
    expect(manager.getRooms().size).toBe(0);
    expect(clock.pendingTaskCount()).toBe(0);
  });

  // Loading the document reads a file, so the time limit starts a moment after the call.
  async function untilTimerIsSet(): Promise<void> {
    for (let attempt = 0; attempt < 200 && clock.pendingTaskCount() === 0; attempt += 1) await new Promise((resolve) => setTimeout(resolve, 1));
  }

  test("a hanging history write does not block opening the room again", async () => {
    const lines: string[] = [];
    const telemetry = createSyncTelemetry({ write: (line: string) => void lines.push(line) });
    const hanging: LineageStore = {
      save: () => new Promise<void>(() => undefined),
      load: async () => null,
      remove: async () => undefined,
      move: async () => undefined,
    };
    // Not added to `managers`: the hanging write never ends, so a shutdown would wait on it.
    const manager = createRoomManager({ ...config, telemetry, lineageStore: hanging, shutdownTimeoutMs: 50 }, undefined, clock);
    const room = await manager.getOrCreateRoom("test.md");
    room.yDoc.transact(() => yAddNode(room.yDoc, yDocToDocument(room.yDoc).rootId, "Hanging disk"));
    const ws = createMockWs("test.md");
    manager.addClient(room, ws);
    manager.removeClient(room, ws);
    await manager.persistRoom(room);
    await Promise.resolve();
    await clock.advanceBy(config.destroyDelayMs);
    expect(manager.getRooms().has("test.md")).toBe(false);

    let reopened = false;
    const reopening = manager.getOrCreateRoom("test.md").then(() => { reopened = true; });
    await untilTimerIsSet();
    await clock.advanceBy(50);
    for (let tick = 0; tick < 20; tick += 1) await Promise.resolve();

    expect(reopened).toBe(true);
    await reopening;
    expect(manager.getRooms().has("test.md")).toBe(true);
    expect(lines.some((line) => line.includes("lineage.wait") && line.includes("error"))).toBe(true);
    expect(lines.join("\n")).not.toContain(tempDir);
  });

  test("a hanging history write does not block renaming the document", async () => {
    const hanging: LineageStore = {
      save: () => new Promise<void>(() => undefined),
      load: async () => null,
      remove: async () => undefined,
      move: async () => undefined,
    };
    const files = createFilePersistence(config);
    const persistence: DocumentPersistence = {
      ...files,
      async rename(descriptor, newFilename) {
        await renameFile(join(tempDir, descriptor.filename), join(tempDir, newFilename));
        return { documentId: newFilename, filename: newFilename, version: 0 };
      },
    };
    const manager = createRoomManager({ ...config, lineageStore: hanging, shutdownTimeoutMs: 50 }, persistence, clock);
    const room = await manager.getOrCreateRoom("test.md");
    room.yDoc.transact(() => yAddNode(room.yDoc, yDocToDocument(room.yDoc).rootId, "Hanging disk"));
    await manager.persistRoom(room);

    let renamed = false;
    const renaming = manager.renameDocument({ key: "test.md", filename: "test.md" }, "moved.md").then(() => { renamed = true; });
    // Flushing and renaming read and write files, so the time limit starts a moment later.
    for (let attempt = 0; attempt < 200 && !renamed; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 1));
      await clock.advanceBy(50);
    }

    expect(renamed).toBe(true);
    await renaming;
  });

  test("renaming a document moves its history file, deleting it removes the file", async () => {
    const files = createFilePersistence(config);
    const persistence: DocumentPersistence = {
      ...files,
      async rename(descriptor, newFilename) {
        await renameFile(join(tempDir, descriptor.filename), join(tempDir, newFilename));
        return { documentId: newFilename, filename: newFilename, version: 0 };
      },
      async delete(descriptor) {
        await rm(join(tempDir, descriptor.filename));
      },
    };
    const manager = createRoomManager(config, persistence, clock);
    managers.push(manager);
    const store = createFileLineageStore(lineageDir());
    const { base, a } = await offlineEdits(manager);
    const room = await manager.getOrCreateRoom("test.md");
    handleSyncMessage(room.yDoc, reconcile("Gerät A", base, Y.encodeStateAsUpdate(a)), createMockWs("test.md"), room);
    await manager.persistRoom(room);
    await lineageOnDisk(room);

    await manager.renameDocument({ key: "test.md", filename: "test.md" }, "moved.md");
    expect(await store.load("test.md")).toBeNull();
    expect((await store.load("moved.md"))?.content).toBe(lineageFingerprint(await files.load({ key: "moved.md", filename: "moved.md" })));
    expect(await readdir(lineageDir())).toHaveLength(1);

    await manager.deleteDocument({ key: "moved.md", filename: "moved.md" });
    expect(await store.load("moved.md")).toBeNull();
    expect(await readdir(lineageDir())).toEqual([]);
  });

  test("a damaged history file does not block the room: it opens from Markdown, the error is logged without content", async () => {
    const stored = await createFilePersistence(config).load({ key: "test.md", filename: "test.md" });
    const other = documentToYDoc(parseFile("test.md", SAMPLE_MD.replace("## Child A", "## Other")));
    // Bytes Yjs cannot read, and a readable history of another document.
    for (const state of [new Uint8Array([1, 2, 3]), Y.encodeStateAsUpdate(other)]) {
      await createFileLineageStore(lineageDir()).save("test.md", {
        state,
        content: lineageFingerprint(stored),
        version: undefined,
        authors: [["node-1", { device: "Gerät A", at: 1 }]],
      });
      const lines: string[] = [];
      const manager = createRoomManager({ ...config, telemetry: createSyncTelemetry({ write: (line) => lines.push(line) }) }, undefined, clock);
      managers.push(manager);
      const room = await manager.getOrCreateRoom("test.md");
      expect(lineageFingerprint(yDocToDocument(room.yDoc))).toBe(lineageFingerprint(stored));
      expect(room.offline?.authors.size).toBe(0);
      const events = lines.map((line) => JSON.parse(line) as { operation: string; outcome: string }).filter((event) => event.operation === "lineage.load");
      expect(events.map((event) => event.outcome)).toEqual(["error"]);
      expect(lines.join("\n")).not.toContain("Child A");
      expect(lines.join("\n")).not.toContain("Gerät A");
      await manager.shutdown();
    }
  });
});

describe("a room without storage metadata still saves (#562)", () => {
  const HIGHEST_CLIENT_ID = 0xffffffff;
  const CLOUD_MD = `---
title: Cloud
id: "cloud01"
created: "2026-04-01T00:00:00Z"
updated: "2026-04-01T00:00:00Z"
---

# Cloud <!-- bloommd:id=root1 -->

## Aufgabe <!-- bloommd:id=t1 --> <!-- bloommd:meta={"kind":"task","status":"blocked","blockedBy":"wartet auf Freigabe","updatedAt":"2026-12-01"} -->

Wartet.

## Entscheidung <!-- bloommd:id=d1 --> <!-- bloommd:meta={"kind":"decision","decision":"proposed","updatedAt":"2026-12-01"} -->

Offen.
`;
  const descriptor: RoomDescriptor = { key: "doc-562", filename: "cloud.md", workspaceId: "ws-1", documentId: "doc-562", userId: "user-1", permission: "write" };

  /** Stores the Markdown like the database adapter does and refuses a save without a version, as it does. */
  function databaseLikePersistence() {
    const stored = { markdown: CLOUD_MD, version: 3, saves: 0 };
    const persistence: DocumentPersistence = {
      authorize: async () => "write",
      load: async (d) => {
        const document = parseFile(d.filename, stored.markdown);
        document.storage = { mode: "database", documentId: "doc-562", workspaceId: "ws-1", version: stored.version };
        return document;
      },
      save: async (_d, document) => {
        const expected = document.storage?.version;
        if (expected == null) throw new Error("Cloud document version is missing.");
        if (expected !== stored.version) throw new SyncDocumentVersionConflictError();
        // Database snapshots retain session identity, like the real cloud persistence adapter.
        stored.markdown = serializeForTransport(document);
        stored.version += 1;
        stored.saves += 1;
        return { ...document, storage: { mode: "database", documentId: "doc-562", workspaceId: "ws-1", version: stored.version } };
      },
    };
    return { stored, persistence };
  }

  function expectNewCoreFieldsSurvived(markdown: string) {
    const nodes = [...parseFile("cloud.md", markdown).nodes.values()];
    expect(nodes.find((node) => node.id === "t1")?.metadata).toMatchObject({ kind: "task", status: "blocked", blockedBy: "wartet auf Freigabe" });
    expect(nodes.find((node) => node.id === "t1")?.metadata?.updatedAt).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(nodes.find((node) => node.id === "d1")?.metadata).toMatchObject({ kind: "decision", decision: "accepted" });
  }

  test("saves with the room's version cursor when the storage metadata is gone, and survives a restart", async () => {
    const { stored, persistence } = databaseLikePersistence();
    const manager = createRoomManager(config, persistence, clock);
    managers.push(manager);
    const room = await manager.getOrCreateRoom(descriptor);
    expect(room.version).toBe(3);

    // Even if the storage metadata is gone (written under the persistence origin, which the room's
    // own guard ignores), the save uses the room's version cursor.
    room.yDoc.transact(() => { room.yDoc.getMap("meta").set("storage", null); }, "bloommd:persistence");
    expect(yDocToDocument(room.yDoc).storage).toBeUndefined();

    await manager.applyKnowledgeNodes(descriptor, [{ id: "d1", decision: "accepted" }]);
    await manager.persistRoom(room);

    expect(room.lastPersistError).toBeNull();
    expect(stored.saves).toBeGreaterThan(0);
    expect(stored.version).toBe(3 + stored.saves);
    expect(room.version).toBe(stored.version);
    // The room's shared metadata is healed by the successful save.
    expect(yDocToDocument(room.yDoc).storage?.version).toBe(stored.version);
    expectNewCoreFieldsSurvived(stored.markdown);

    // "Restart": a new manager reads what storage holds.
    await manager.shutdown();
    const restarted = createRoomManager(config, persistence, clock);
    managers.push(restarted);
    const reopened = await restarted.getOrCreateRoom(descriptor);
    const nodes = yDocToDocument(reopened.yDoc).nodes;
    expect(nodes.get("t1")?.metadata).toMatchObject({ status: "blocked", blockedBy: "wartet auf Freigabe" });
    expect(nodes.get("d1")?.metadata).toMatchObject({ decision: "accepted" });
    expect(reopened.version).toBe(stored.version);
  });

  test("a client seed without storage that wins the merge does not take the storage metadata from the room", async () => {
    const { stored, persistence } = databaseLikePersistence();
    const manager = createRoomManager(config, persistence, clock);
    managers.push(manager);
    const room = await manager.getOrCreateRoom(descriptor);

    // The winner of a concurrent write to the same key is the higher client id. The room's seed id
    // is a content hash (below 2^32), so the highest possible id forces the client's seed to win
    // and the outcome does not depend on the hash the seeds happen to get.
    const client = new Y.Doc();
    client.clientID = HIGHEST_CLIENT_ID;
    documentToYDoc(parseFile("cloud.md", CLOUD_MD), client);
    Y.applyUpdate(room.yDoc, Y.encodeStateAsUpdate(client));

    expect(yDocToDocument(room.yDoc).storage).toMatchObject({ documentId: "doc-562", workspaceId: "ws-1", version: 3 });

    await manager.applyKnowledgeNodes(descriptor, [{ id: "d1", decision: "accepted" }]);
    await manager.persistRoom(room);

    expect(room.lastPersistError).toBeNull();
    expect(stored.saves).toBeGreaterThan(0);
    expectNewCoreFieldsSurvived(stored.markdown);

    await manager.shutdown();
    const restarted = createRoomManager(config, persistence, clock);
    managers.push(restarted);
    const reopened = await restarted.getOrCreateRoom(descriptor);
    expect(yDocToDocument(reopened.yDoc).nodes.get("t1")?.metadata).toMatchObject({ status: "blocked", blockedBy: "wartet auf Freigabe" });
    expect(yDocToDocument(reopened.yDoc).nodes.get("d1")?.metadata).toMatchObject({ decision: "accepted" });
  });

  test("a seed without storage with the higher client id is the winner without the guard, so the test above forces a real conflict", () => {
    const server = documentToYDoc({ ...parseFile("cloud.md", CLOUD_MD), storage: { mode: "database", documentId: "doc-562", workspaceId: "ws-1", version: 3 } });
    const client = new Y.Doc();
    client.clientID = HIGHEST_CLIENT_ID;
    documentToYDoc(parseFile("cloud.md", CLOUD_MD), client);
    Y.applyUpdate(server, Y.encodeStateAsUpdate(client));
    expect(server.getMap("meta").get("storage")).toBeNull();
  });
});

describe("file storage writes to the room's own file (#798)", () => {
  // The browser sets `meta.filePath` to the bare filename after a rename.
  async function editWithClientPath(manager: RoomManager, clientPath: string) {
    const room = await manager.getOrCreateRoom("test.md");
    const ws = createMockWs("test.md");
    manager.addClient(room, ws);
    const rootId = room.yDoc.getMap("meta").get("rootId") as string;
    room.yDoc.getMap("meta").set("filePath", clientPath);
    (room.yDoc.getMap("nodeContents").get(rootId) as Y.Text).insert(0, "Edited after rename. ");
    manager.removeClient(room, ws);
    await manager.persistRoom(room).catch(() => undefined);
    return room;
  }

  test("saves and releases a room whose client sent a relative file path", async () => {
    const manager = newManager();
    const room = await editWithClientPath(manager, "test.md");

    expect(room.lastPersistError).toBeFalsy();
    expect(await readFile(join(tempDir, "test.md"), "utf-8")).toContain("Edited after rename.");

    await clock.advanceBy(config.destroyDelayMs);
    expect(manager.getRooms().has("test.md")).toBe(false);
  });

  test("takes no document snapshots", async () => {
    const manager = newManager();
    const descriptor: RoomDescriptor = { key: "test.md", filename: "test.md", workspaceId: "w", userId: "u" };

    await expect(manager.writeDocumentSnapshot(descriptor, parseFile("test.md", "# Replacement"))).rejects.toThrow("not supported");
    expect(await readFile(join(tempDir, "test.md"), "utf-8")).toBe(SAMPLE_MD);
  });

  test("does not write a second time after the last client left, so a renamed file stays gone", async () => {
    const manager = newManager();
    const room = await manager.getOrCreateRoom("test.md");
    const ws = createMockWs("test.md");
    manager.addClient(room, ws);
    const rootId = room.yDoc.getMap("meta").get("rootId") as string;
    (room.yDoc.getMap("nodeContents").get(rootId) as Y.Text).insert(0, "Edited before leaving. ");

    manager.removeClient(room, ws);
    while (!(await readFile(join(tempDir, "test.md"), "utf-8")).includes("Edited before leaving.")) await Bun.sleep(5);
    await Bun.sleep(20);
    await rename(join(tempDir, "test.md"), join(tempDir, "renamed.md"));
    await clock.advanceBy(config.persistDebounceMs);
    await Bun.sleep(50);

    expect(existsSync(join(tempDir, "test.md"))).toBe(false);
  });
});

describe("crossed moves (#860)", () => {
  /** Delivers a client's whole state the way onMessage does (MSG_SYNC update). */
  function deliver(room: Awaited<ReturnType<RoomManager["getOrCreateRoom"]>>, doc: Y.Doc) {
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, 0);
    syncProtocol.writeUpdate(encoder, Y.encodeStateAsUpdate(doc));
    handleSyncMessage(room.yDoc, encoding.toUint8Array(encoder), createMockWs(room.key), room);
  }

  /** Two rooms with the same start state; two clients move against each other; each room takes the moves in its own order. */
  async function crossedMoves() {
    const first = await newManager().getOrCreateRoom("test.md");
    const second = await newManager().getOrCreateRoom("test.md");
    const rootId = first.yDoc.getMap("meta").get("rootId") as string;
    const alpha = yAddNode(first.yDoc, rootId, "Alpha", "Alpha-Text.");
    const beta = yAddNode(first.yDoc, rootId, "Beta", "Beta-Text.");
    Y.applyUpdate(second.yDoc, Y.encodeStateAsUpdate(first.yDoc));
    const clientA = new Y.Doc();
    const clientB = new Y.Doc();
    Y.applyUpdate(clientA, Y.encodeStateAsUpdate(first.yDoc));
    Y.applyUpdate(clientB, Y.encodeStateAsUpdate(first.yDoc));
    yMoveNode(clientA, alpha, beta);
    yMoveNode(clientB, beta, alpha);
    const relayed: Uint8Array[] = [];
    first.yDoc.on("update", (update: Uint8Array) => relayed.push(update));
    deliver(first, clientA);
    deliver(first, clientB);
    deliver(second, clientB);
    deliver(second, clientA);
    return { first, second, rootId, relayed };
  }

  test("A under B and B under A: both branches stay in the room and in the saved Markdown", async () => {
    const { first, rootId } = await crossedMoves();
    const document = yDocToDocument(first.yDoc);

    // "Child A" plus the branch that hung in the circle.
    expect(document.nodes.get(rootId)!.children).toHaveLength(2);
    const markdown = serializeToMarkdown(document);
    for (const text of ["## Alpha", "Alpha-Text.", "Beta-Text.", "Child A"]) expect(markdown).toContain(text);
    expect(markdown.match(/^#+ (Alpha|Beta)$/gm)).toHaveLength(2);
  });

  test("the repair is relayed like an edit, and the order of delivery does not change the result", async () => {
    const { first, second, relayed } = await crossedMoves();
    const text = (room: typeof first) => serializeToMarkdown(yDocToDocument(room.yDoc)).replace(/^updated:.*$/m, "");

    expect(text(second)).toBe(text(first));
    // A device that connects later gets the tree, and the repair went out as an update (moves of both clients plus the repair).
    const online = new Y.Doc();
    Y.applyUpdate(online, Y.encodeStateAsUpdate(first.yDoc));
    expect(serializeToMarkdown(yDocToDocument(online))).toContain("Beta-Text.");
    expect(relayed.length).toBeGreaterThanOrEqual(3);
  });
});

describe("a late seed with other node ids (#996)", () => {
  /** Delivers a client's whole state the way onMessage does (MSG_SYNC update). */
  function deliver(room: Awaited<ReturnType<RoomManager["getOrCreateRoom"]>>, doc: Y.Doc) {
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, 0);
    syncProtocol.writeUpdate(encoder, Y.encodeStateAsUpdate(doc));
    handleSyncMessage(room.yDoc, encoding.toUint8Array(encoder), createMockWs(room.key), room);
  }

  test("the room keeps its root; the client's own seed of the same text is dropped", async () => {
    // The room was opened from a file that still had heading ids; the file saved later has none.
    await writeFile(join(tempDir, "test.md"), "# Wurzel <!-- bloommd:id=old-root -->\n\n## Beta <!-- bloommd:id=old-beta -->\n");
    const room = await newManager().getOrCreateRoom("test.md");
    const roomRoot = room.yDoc.getMap("meta").get("rootId") as string;
    expect(roomRoot).toBe("old-root");
    yAddNode(room.yDoc, roomRoot, "Alpha", "Alpha-Text.");
    const saved = serializeToMarkdown(yDocToDocument(room.yDoc));

    // A client reads the saved file: it has no ids, so it derives its own and seeds them.
    const clientDocument = parseFile("test.md", saved);
    expect(clientDocument.rootId).not.toBe(roomRoot);
    const client = documentToYDoc(clientDocument);
    // The client's root entry is written last, as when its seed wins the merge.
    Y.applyUpdate(client, Y.encodeStateAsUpdate(room.yDoc));
    client.getMap("meta").set("rootId", clientDocument.rootId);
    deliver(room, client);

    const document = yDocToDocument(room.yDoc);
    expect(document.rootId).toBe(roomRoot);
    expect([...document.nodes.values()].filter((node) => node.parentId === null)).toHaveLength(1);
    expect([...document.nodes.values()].map((node) => node.title).filter((title) => title === "Alpha")).toHaveLength(1);
  });

  test("a room restored from a state with two roots keeps the root of the loaded file as its anchor (#1001)", async () => {
    const fileA = parseFile("test.md", "# Wurzel <!-- bloommd:id=root-a -->\n\n## Alpha <!-- bloommd:id=a1 -->\n");
    const seedB = parseFile("test.md", "# Wurzel <!-- bloommd:id=root-b -->\n\n## Alpha <!-- bloommd:id=b1 -->\n");
    // The stored state holds both trees, and its root entry names the second root.
    const state = documentToYDoc(fileA);
    Y.applyUpdate(state, Y.encodeStateAsUpdate(documentToYDoc(seedB)));
    state.getMap("meta").set("rootId", "root-b");
    // The loaded file is the document of the first root; the store keeps every node of the state.
    const loaded: MindMapDocument = { ...fileA, nodes: new Map([...fileA.nodes, ...seedB.nodes]) };
    const persistence: DocumentPersistence = {
      authorize: async () => "write",
      load: async () => structuredClone(loaded),
      save: async (_d, document) => document,
    };
    await createFileLineageStore(join(tempDir, ".bloommd", "sync-lineage")).save("test.md", {
      state: Y.encodeStateAsUpdate(state),
      content: lineageFingerprint(loaded),
      version: undefined,
      authors: [],
    });

    const manager = createRoomManager(config, persistence, clock);
    managers.push(manager);
    const room = await manager.getOrCreateRoom("test.md");
    // Setup check: the room really holds the restored state with the wrong root entry.
    expect(room.yDoc.getMap("meta").get("rootId")).toBe("root-b");
    expect(room.yDoc.getMap("nodes").size).toBe(4);

    // Any write to the tree makes the room check it.
    room.yDoc.getMap<Y.Map<unknown>>("nodes").get("a1")!.set("parentId", "root-a");

    const document = yDocToDocument(room.yDoc);
    expect(document.rootId).toBe("root-a");
    expect([...document.nodes.values()].filter((node) => node.parentId === null).map((node) => node.id)).toEqual(["root-a"]);
    expect([...document.nodes.keys()].sort()).toEqual(["a1", "root-a"]);
  });
});

describe("conflict versions in the cloud version history (#492)", () => {
  const CLOUD_MD = `---
title: Cloud
id: "cloud492"
created: "2026-12-08T00:00:00Z"
updated: "2026-12-08T00:00:00Z"
---

# Cloud <!-- bloommd:id=root -->

## Alpha <!-- bloommd:id=alpha -->

## Beta <!-- bloommd:id=beta -->
`;
  const descriptor: RoomDescriptor = { key: "doc-492", filename: "cloud.md", workspaceId: "ws-1", documentId: "doc-492", userId: "user-1", permission: "write" };

  function reconcile(device: string, base: Uint8Array, local: Uint8Array): Uint8Array {
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, MSG_RECONCILE);
    encoding.writeVarString(encoder, device);
    encoding.writeVarUint8Array(encoder, base);
    encoding.writeVarUint8Array(encoder, local);
    return encoding.toUint8Array(encoder);
  }

  /**
   * Behaves like the database adapter: a save keeps the replaced state as a revision at its version,
   * a history write stores each version as a revision at the next version and moves the document on;
   * both refuse a version that is not the current one.
   */
  function databaseLikePersistence() {
    const stored = { markdown: CLOUD_MD, version: 5 };
    const revisions: Array<{ version: number; markdown: string; historyAt?: number }> = [];
    const historyCalls: Array<{ expectedVersion: number | undefined; count: number }> = [];
    const persistence: DocumentPersistence = {
      authorize: async () => "write",
      load: async (d) => {
        const document = parseFile(d.filename, stored.markdown);
        document.storage = { mode: "database", documentId: "doc-492", workspaceId: "ws-1", version: stored.version };
        return document;
      },
      save: async (_d, document) => {
        if (document.storage?.version !== stored.version) throw new SyncDocumentVersionConflictError();
        revisions.push({ version: stored.version, markdown: stored.markdown });
        stored.markdown = serializeForTransport(document);
        stored.version += 1;
        return { ...document, storage: { mode: "database", documentId: "doc-492", workspaceId: "ws-1", version: stored.version } };
      },
      addHistory: async (_d, versions, at, expectedVersion) => {
        historyCalls.push({ expectedVersion, count: versions.length });
        if (expectedVersion !== stored.version) throw new SyncDocumentVersionConflictError();
        for (const markdown of versions.map(serializeForTransport)) {
          revisions.push({ version: stored.version, markdown, historyAt: at });
          stored.version += 1;
        }
        return stored.version;
      },
      confirmHistory: async (_d, expectedVersion, count, at) => {
        const written = revisions.filter((revision) => revision.historyAt === at && revision.version >= expectedVersion && revision.version < expectedVersion + count);
        return stored.version === expectedVersion + count && written.length === count ? stored.version : null;
      },
    };
    return { stored, revisions, historyCalls, persistence };
  }

  async function scenario(persistence: DocumentPersistence, overrides: Partial<typeof config> = {}, opened: RoomDescriptor = descriptor) {
    const manager = createRoomManager({ ...config, ...overrides }, persistence, clock);
    managers.push(manager);
    const room = await manager.getOrCreateRoom(opened);
    const base = Y.encodeStateAsUpdate(room.yDoc);
    const a = new Y.Doc();
    const b = new Y.Doc();
    Y.applyUpdate(a, base);
    Y.applyUpdate(b, base);
    yRenameNode(a, "alpha", "Alpha-A");
    yRenameNode(b, "alpha", "Alpha-B");
    const wsA = createMockWs("doc-492");
    const wsB = createMockWs("doc-492");
    const merge = (device: string, ws: ServerWebSocket<WebSocketData>, doc: Y.Doc, telemetry?: ReturnType<typeof createSyncTelemetry>) => {
      handleSyncMessage(room.yDoc, reconcile(device, base, Y.encodeStateAsUpdate(doc)), ws, room, telemetry);
    };
    const settle = async () => {
      await (room.offline!.historyPending ?? Promise.resolve());
      await manager.persistRoom(room);
    };
    return { manager, room, a, b, wsA, wsB, merge, settle };
  }
  const titlesOf = (markdown: string) => [...parseFile("cloud.md", markdown).nodes.values()].map((node) => node.title);

  test("a merge with a conflict adds exactly the server's and the device's version; a save afterwards uses the new version", async () => {
    const { stored, revisions, historyCalls, persistence } = databaseLikePersistence();
    const { room, a, b, wsA, wsB, merge, settle } = await scenario(persistence);
    merge("Gerät A", wsA, a);
    await settle();
    // The first merge has no conflict: only the ordinary save keeps the old state.
    expect(historyCalls).toHaveLength(0);
    const before = revisions.length;

    merge("Gerät B", wsB, b);
    await settle();

    // The server's version is what storage holds: the save of the merge keeps it, the history write
    // adds the device's version only.
    expect(historyCalls).toEqual([{ expectedVersion: 6, count: 1 }]);
    const added = revisions.slice(before);
    expect(added).toHaveLength(2);
    const device = added.find((revision) => titlesOf(revision.markdown).includes("Alpha-B"))!;
    const server = added.find((revision) => titlesOf(revision.markdown).includes("Alpha-A") && !titlesOf(revision.markdown).includes("Alpha-B"))!;
    expect(device).toBeDefined();
    expect(server).toBeDefined();
    expect(titlesOf(device.markdown)).not.toContain("Alpha-A");
    // Order in cloud mode: the save of the merge stores the server's version after the history write,
    // so the device's version is the older entry (offline-merge.ts, docs/offline-konflikt.md).
    expect(device.version).toBeLessThan(server.version);
    // Version numbers stay unique and the room follows the document's version.
    expect(new Set(revisions.map((revision) => revision.version)).size).toBe(revisions.length);
    expect(room.lastPersistError).toBeNull();
    expect(room.version).toBe(stored.version);
    expect(yDocToDocument(room.yDoc).storage?.version).toBe(stored.version);
    expect(listConflictCopies(parseFile("cloud.md", stored.markdown))).toHaveLength(1);
  });

  test("repeated delivery adds nothing", async () => {
    const { revisions, historyCalls, persistence } = databaseLikePersistence();
    const { room, a, b, wsA, wsB, merge, settle } = await scenario(persistence);
    merge("Gerät A", wsA, a);
    merge("Gerät B", wsB, b);
    await settle();
    const after = revisions.length;
    const revision = room.revision;
    for (const [device, ws, doc] of [["Gerät B", wsB, b], ["Gerät A", wsA, a], ["Gerät B", wsB, b]] as const) merge(device, ws, doc);
    await room.offline!.historyPending;
    expect(historyCalls).toHaveLength(1);
    expect(revisions).toHaveLength(after);
    expect(room.revision).toBe(revision);
  });

  test("both versions are written when storage holds neither (the room had not saved yet)", async () => {
    const { revisions, historyCalls, persistence } = databaseLikePersistence();
    const { a, b, wsA, wsB, merge, settle } = await scenario(persistence);
    merge("Gerät A", wsA, a);
    merge("Gerät B", wsB, b);
    await settle();
    expect(historyCalls).toEqual([{ expectedVersion: 5, count: 2 }]);
    const [server, device, original] = revisions;
    expect(titlesOf(server!.markdown)).toContain("Alpha-A");
    expect(titlesOf(device!.markdown)).toContain("Alpha-B");
    // The ordinary save of the merge keeps what storage held before, as it always does.
    expect(titlesOf(original!.markdown)).toContain("Alpha");
    expect(revisions.map((entry) => entry.version)).toEqual([5, 6, 7]);
  });

  test("a failing history write does not stop the merge or the save; it is reported as telemetry", async () => {
    const { stored, revisions, persistence } = databaseLikePersistence();
    persistence.addHistory = async () => {
      throw new Error("connection reset");
    };
    const events: string[] = [];
    const telemetry = createSyncTelemetry({ write: (line: string) => events.push(line) });
    const { room, a, b, wsA, wsB, merge, settle } = await scenario(persistence);
    merge("Gerät A", wsA, a, telemetry);
    merge("Gerät B", wsB, b, telemetry);
    await settle();
    expect(events.join("\n")).toContain("offline.history");
    expect(room.lastPersistError).toBeNull();
    expect(titlesOf(stored.markdown)).toContain("Alpha-B");
    expect(listConflictCopies(parseFile("cloud.md", stored.markdown))).toHaveLength(1);
    expect(revisions).toHaveLength(1);
  });

  test("a hanging history write times out; the merge is saved anyway at the room's version", async () => {
    const { stored, revisions, historyCalls, persistence } = databaseLikePersistence();
    let releaseHistory: () => void = () => undefined;
    persistence.addHistory = async (_d, versions, _at, expectedVersion) => {
      historyCalls.push({ expectedVersion, count: versions.length });
      await new Promise<void>((resolve) => { releaseHistory = resolve; });
      return undefined;
    };
    const events: string[] = [];
    const telemetry = createSyncTelemetry({ write: (line: string) => events.push(line) });
    const { manager, room, a, b, wsA, wsB, merge } = await scenario(persistence, { persistenceSaveTimeoutMs: 25 });
    merge("Gerät A", wsA, a, telemetry);
    merge("Gerät B", wsB, b, telemetry);
    await Bun.sleep(5);
    expect(historyCalls).toHaveLength(1);
    const saving = manager.persistRoom(room);
    await clock.advanceBy(25);
    await room.offline!.historyPending;
    await saving;
    // Nothing was confirmed: the room kept its version, and the save of the merge used it.
    expect(events.join("\n")).toContain("offline.history");
    expect(events.join("\n")).toContain("PERSISTENCE_TIMEOUT");
    expect(room.lastPersistError).toBeNull();
    expect(room.version).toBe(stored.version);
    expect(stored.version).toBe(6);
    expect(revisions).toHaveLength(1);
    expect(titlesOf(stored.markdown)).toContain("Alpha-B");
    expect(listConflictCopies(parseFile("cloud.md", stored.markdown))).toHaveLength(1);
    releaseHistory();
  });

  test("a history write that committed but lost its answer is confirmed; the next save succeeds", async () => {
    const { stored, revisions, historyCalls, persistence } = databaseLikePersistence();
    const addHistory = persistence.addHistory!.bind(persistence);
    persistence.addHistory = async (d, versions, at, expectedVersion) => {
      await addHistory(d, versions, at, expectedVersion);
      throw new Error("connection reset");
    };
    const events: string[] = [];
    const telemetry = createSyncTelemetry({ write: (line: string) => events.push(line) });
    const { room, a, b, wsA, wsB, merge, settle } = await scenario(persistence, { telemetry });
    merge("Gerät A", wsA, a, telemetry);
    merge("Gerät B", wsB, b, telemetry);
    await settle();
    expect(historyCalls).toEqual([{ expectedVersion: 5, count: 2 }]);
    // The room took the version the write left: the save after it succeeds and is not a conflict.
    expect(events.join("\n")).toContain('"outcome":"recovered"');
    expect(room.lastPersistError).toBeNull();
    expect(room.version).toBe(stored.version);
    expect(revisions.map((entry) => entry.version)).toEqual([5, 6, 7]);
    expect(titlesOf(stored.markdown)).toContain("Alpha-B");
    expect(listConflictCopies(parseFile("cloud.md", stored.markdown))).toHaveLength(1);
  });

  test("a history write that failed before its commit keeps the room's version", async () => {
    const { stored, revisions, persistence } = databaseLikePersistence();
    let confirmCalls = 0;
    const confirmHistory = persistence.confirmHistory!.bind(persistence);
    persistence.confirmHistory = async (...args) => {
      confirmCalls += 1;
      return confirmHistory(...args);
    };
    persistence.addHistory = async () => {
      throw new Error("connection reset");
    };
    const { room, a, b, wsA, wsB, merge, settle } = await scenario(persistence);
    merge("Gerät A", wsA, a);
    merge("Gerät B", wsB, b);
    await settle();
    expect(confirmCalls).toBe(1);
    expect(room.lastPersistError).toBeNull();
    expect(room.version).toBe(stored.version);
    expect(revisions.map((entry) => entry.version)).toEqual([5]);
  });

  /** Lets the promise chains behind a fired timer run; the test clock only gives them one step. */
  const settleChains = () => Bun.sleep(5);

  test("a confirmation that hangs ends after the second time limit; the merge is saved and the entry is cleaned up (#997)", async () => {
    const { stored, revisions, persistence } = databaseLikePersistence();
    let confirmCalls = 0;
    // Neither call answers: the write and its confirmation each get 15 s (the default of the save).
    persistence.addHistory = () => new Promise<number | undefined>(() => undefined);
    persistence.confirmHistory = () => {
      confirmCalls += 1;
      return new Promise<number | null>(() => undefined);
    };
    const events: string[] = [];
    const telemetry = createSyncTelemetry({ write: (line: string) => events.push(line) });
    const { manager, room, a, b, wsA, wsB, merge } = await scenario(persistence);
    merge("Gerät A", wsA, a, telemetry);
    merge("Gerät B", wsB, b, telemetry);
    await settleChains();
    let settled = false;
    void room.offline!.historyPending!.then(() => { settled = true; });
    // A save waits for the history write; it must not run before the limits are over.
    let saved = false;
    const saving = manager.persistRoom(room).then(() => { saved = true; });

    await clock.advanceBy(14_999);
    await settleChains();
    expect(confirmCalls).toBe(0);
    expect(settled).toBe(false);

    // First limit over: the room asks storage whether the entries were written.
    await clock.advanceBy(1);
    await settleChains();
    expect(confirmCalls).toBe(1);
    expect(settled).toBe(false);
    expect(saved).toBe(false);

    await clock.advanceBy(14_999);
    await settleChains();
    expect(settled).toBe(false);
    expect(saved).toBe(false);

    // Second limit over: nothing is proved, the room keeps its version, the save of the merge runs.
    await clock.advanceBy(1);
    await settleChains();
    await room.offline!.historyPending;
    await saving;
    expect(settled).toBe(true);
    expect(confirmCalls).toBe(1);
    expect(events.join("\n")).toContain("offline.history");
    expect(events.join("\n")).toContain("PERSISTENCE_TIMEOUT");
    expect(room.lastPersistError).toBeNull();
    expect(room.version).toBe(stored.version);
    expect(stored.version).toBe(6);
    expect(revisions).toHaveLength(1);
    expect(titlesOf(stored.markdown)).toContain("Alpha-B");
    expect(listConflictCopies(parseFile("cloud.md", stored.markdown))).toHaveLength(1);

    // The entry of the write is gone: a room nobody holds is closed again after the destroy delay.
    expect(manager.getRooms().has(descriptor.key)).toBe(true);
    await clock.advanceBy(config.destroyDelayMs);
    await settleChains();
    expect(manager.getRooms().has(descriptor.key)).toBe(false);
  });

  test("a confirmation that throws counts as not proved; the merge is saved and the entry is cleaned up (#997)", async () => {
    const { stored, revisions, persistence } = databaseLikePersistence();
    let confirmCalls = 0;
    persistence.addHistory = async () => {
      throw new Error("connection reset");
    };
    persistence.confirmHistory = async () => {
      confirmCalls += 1;
      throw new Error("storage unreachable");
    };
    const events: string[] = [];
    const telemetry = createSyncTelemetry({ write: (line: string) => events.push(line) });
    const { manager, room, a, b, wsA, wsB, merge, settle } = await scenario(persistence);
    merge("Gerät A", wsA, a, telemetry);
    merge("Gerät B", wsB, b, telemetry);
    // No time has to pass: both calls fail at once, so the write ends without the limits.
    await settle();
    expect(confirmCalls).toBe(1);
    expect(events.join("\n")).toContain("offline.history");
    expect(events.join("\n")).not.toContain('"outcome":"recovered"');
    // The merge reports the failure of the write, not the failure of the question about it.
    expect(events.join("\n")).toContain("connection reset");
    expect(events.join("\n")).not.toContain("storage unreachable");
    expect(room.lastPersistError).toBeNull();
    expect(room.version).toBe(stored.version);
    expect(revisions.map((entry) => entry.version)).toEqual([5]);
    expect(titlesOf(stored.markdown)).toContain("Alpha-B");
    expect(listConflictCopies(parseFile("cloud.md", stored.markdown))).toHaveLength(1);

    // The entry of the write is gone: a room nobody holds is closed again after the destroy delay.
    await clock.advanceBy(config.persistDebounceMs);
    await settleChains();
    await clock.advanceBy(config.destroyDelayMs);
    await settleChains();
    expect(manager.getRooms().has(descriptor.key)).toBe(false);
  });

  test("a shutdown with a hanging confirmation saves the merge after half the shutdown time (#997, #1008)", async () => {
    const { stored, persistence } = databaseLikePersistence();
    persistence.addHistory = () => new Promise<number | undefined>(() => undefined);
    persistence.confirmHistory = () => new Promise<number | null>(() => undefined);
    const events: string[] = [];
    const telemetry = createSyncTelemetry({ write: (line: string) => events.push(line) });
    const { manager, room, a, b, wsA, wsB, merge } = await scenario(persistence, { telemetry });
    merge("Gerät A", wsA, a, telemetry);
    merge("Gerät B", wsB, b, telemetry);
    await settleChains();
    let result: Awaited<ReturnType<typeof manager.shutdown>> | undefined;
    const shutdown = manager.shutdown().then((value) => { result = value; });

    // The history needs 30 s at most, the shutdown 20 s: after 10 s the save stops waiting for it.
    await clock.advanceBy(9_999);
    await settleChains();
    expect(stored.version).toBe(5);
    expect(result).toBeUndefined();
    await clock.advanceBy(1);
    await settleChains();
    await shutdown;
    expect(result).toEqual({ flushedRooms: 1, failedRoomKeys: [], timedOutRoomKeys: [] });
    expect(titlesOf(stored.markdown)).toContain("Alpha-B");
    expect(listConflictCopies(parseFile("cloud.md", stored.markdown))).toHaveLength(1);
    expect(manager.getRooms().size).toBe(0);

    // The write that is still running ends at its own limits (30 s in all) and reports the failure.
    await clock.advanceBy(5_000);
    await settleChains();
    await clock.advanceBy(15_000);
    await settleChains();
    await room.offline!.historyPending;
    expect(events.join("\n")).toContain("offline.history");
    expect(manager.getRooms().size).toBe(0);
  });

  test("a shutdown repeats the save when a slow history write moved the version on meanwhile (#1008)", async () => {
    const { stored, persistence } = databaseLikePersistence();
    const addHistory = persistence.addHistory!.bind(persistence);
    let answer: () => void = () => undefined;
    // Committed at once, answered late: the save beside it meets a version conflict.
    persistence.addHistory = async (...args) => {
      const version = await addHistory(...args);
      await new Promise<void>((resolve) => { answer = resolve; });
      return version;
    };
    const { manager, a, b, wsA, wsB, merge } = await scenario(persistence);
    merge("Gerät A", wsA, a);
    merge("Gerät B", wsB, b);
    await settleChains();
    const shutdown = manager.shutdown();
    await clock.advanceBy(10_000);
    await settleChains();
    answer();
    await settleChains();
    expect(await shutdown).toEqual({ flushedRooms: 1, failedRoomKeys: [], timedOutRoomKeys: [] });
    expect(titlesOf(stored.markdown)).toContain("Alpha-B");
    expect(listConflictCopies(parseFile("cloud.md", stored.markdown))).toHaveLength(1);
  });

  /** The entry is committed, but addHistory never answers (#1008). */
  function unansweredHistory() {
    const database = databaseLikePersistence();
    const addHistory = database.persistence.addHistory!.bind(database.persistence);
    database.persistence.addHistory = async (...args) => {
      await addHistory(...args);
      return new Promise<number | undefined>(() => undefined);
    };
    return database;
  }

  test("a shutdown saves the merge when addHistory writes and never answers and the confirmation proves it (#1008)", async () => {
    const { stored, persistence } = unansweredHistory();
    const { manager, a, b, wsA, wsB, merge } = await scenario(persistence);
    merge("Gerät A", wsA, a);
    merge("Gerät B", wsB, b);
    await settleChains();
    let result: Awaited<ReturnType<typeof manager.shutdown>> | undefined;
    const shutdown = manager.shutdown().then((value) => { result = value; });

    // After 10 s the save runs beside the history write and meets a version conflict.
    await clock.advanceBy(10_000);
    await settleChains();
    await clock.advanceBy(4_999);
    await settleChains();
    expect(result).toBeUndefined();
    expect(titlesOf(stored.markdown)).not.toContain("Alpha-B");

    // After 15 s the write times out, the confirmation proves it and the save is repeated.
    await clock.advanceBy(1);
    await settleChains();
    await shutdown;
    expect(result).toEqual({ flushedRooms: 1, failedRoomKeys: [], timedOutRoomKeys: [] });
    expect(titlesOf(stored.markdown)).toContain("Alpha-B");
    expect(listConflictCopies(parseFile("cloud.md", stored.markdown))).toHaveLength(1);
  });

  test("a shutdown loses the merge when addHistory writes and never answers and the confirmation hangs (#1008)", async () => {
    const { stored, persistence } = unansweredHistory();
    persistence.confirmHistory = () => new Promise<number | null>(() => undefined);
    const { manager, room, a, b, wsA, wsB, merge } = await scenario(persistence);
    merge("Gerät A", wsA, a);
    merge("Gerät B", wsB, b);
    await settleChains();
    let result: Awaited<ReturnType<typeof manager.shutdown>> | undefined;
    const shutdown = manager.shutdown().then((value) => { result = value; });

    await clock.advanceBy(10_000);
    await settleChains();
    await clock.advanceBy(5_000);
    await settleChains();
    await clock.advanceBy(4_999);
    await settleChains();
    expect(result).toBeUndefined();
    await clock.advanceBy(1);
    await settleChains();
    await shutdown;
    expect(result).toEqual({ flushedRooms: 0, failedRoomKeys: [], timedOutRoomKeys: [descriptor.key] });
    expect(titlesOf(stored.markdown)).not.toContain("Alpha-B");

    await clock.advanceBy(10_000);
    await settleChains();
    await room.offline!.historyPending;
  });

  test("a history entry that arrives after the shutdown save is refused and leaves the merge as saved (#1008)", async () => {
    const { stored, revisions, persistence } = databaseLikePersistence();
    const addHistory = persistence.addHistory!.bind(persistence);
    let arrive: () => void = () => undefined;
    // Nothing reaches storage until the save beside it is done.
    persistence.addHistory = async (...args) => {
      await new Promise<void>((resolve) => { arrive = resolve; });
      return addHistory(...args);
    };
    const events: string[] = [];
    const telemetry = createSyncTelemetry({ write: (line: string) => events.push(line) });
    const { manager, room, a, b, wsA, wsB, merge } = await scenario(persistence);
    merge("Gerät A", wsA, a, telemetry);
    merge("Gerät B", wsB, b, telemetry);
    await settleChains();
    const shutdown = manager.shutdown();
    await clock.advanceBy(10_000);
    await settleChains();
    expect(await shutdown).toEqual({ flushedRooms: 1, failedRoomKeys: [], timedOutRoomKeys: [] });
    const saved = { ...stored };
    const revisionCount = revisions.length;
    expect(titlesOf(saved.markdown)).toContain("Alpha-B");

    arrive();
    await settleChains();
    await room.offline!.historyPending;
    expect(events.join("\n")).toContain("offline.history");
    expect(stored).toEqual(saved);
    expect(revisions).toHaveLength(revisionCount);
  });

  test("the history is written with the current writer, not the user who opened the room", async () => {
    const { persistence } = databaseLikePersistence();
    const addHistory = persistence.addHistory!.bind(persistence);
    const confirmHistory = persistence.confirmHistory!.bind(persistence);
    const seen: Array<{ call: string; userId: string | undefined }> = [];
    // Like the database adapter, which checks membership of the user it is given.
    persistence.addHistory = async (d, versions, at, expectedVersion) => {
      seen.push({ call: "add", userId: d.userId });
      if (d.userId !== "editor-now") throw new Error("not a member");
      await addHistory(d, versions, at, expectedVersion);
      throw new Error("connection reset");
    };
    persistence.confirmHistory = async (d, expectedVersion, count, at) => {
      seen.push({ call: "confirm", userId: d.userId });
      if (d.userId !== "editor-now") return null;
      return confirmHistory(d, expectedVersion, count, at);
    };
    const { room, a, b, wsA, wsB, merge, settle } = await scenario(persistence, {}, { ...descriptor, userId: "opener-first" });
    // A later writer; the save of the merge uses this user as well.
    room.userId = "editor-now";
    merge("Gerät A", wsA, a);
    merge("Gerät B", wsB, b);
    await settle();
    expect(seen).toEqual([{ call: "add", userId: "editor-now" }, { call: "confirm", userId: "editor-now" }]);
    expect(room.lastPersistError).toBeNull();
  });

  test("a history write waits for a running save", async () => {
    const { stored, historyCalls, persistence } = databaseLikePersistence();
    const save = persistence.save.bind(persistence);
    let releaseSave: () => void = () => undefined;
    const held = new Promise<void>((resolve) => { releaseSave = resolve; });
    let holdNext = false;
    persistence.save = async (d, document, operation) => {
      if (holdNext) {
        holdNext = false;
        await held;
      }
      return save(d, document, operation);
    };
    const { manager, room, a, b, wsA, wsB, merge, settle } = await scenario(persistence);
    merge("Gerät A", wsA, a);
    holdNext = true;
    const running = manager.persistRoom(room);
    merge("Gerät B", wsB, b);
    await Bun.sleep(5);
    expect(historyCalls).toHaveLength(0);
    releaseSave();
    await running;
    await settle();
    expect(historyCalls).toEqual([{ expectedVersion: 6, count: 1 }]);
    expect(room.lastPersistError).toBeNull();
    expect(room.version).toBe(stored.version);
    expect(titlesOf(stored.markdown)).toContain("Alpha-B");
  });

  test("a save that starts during a history write waits for it and uses the version it left", async () => {
    const { stored, revisions, persistence } = databaseLikePersistence();
    const addHistory = persistence.addHistory!.bind(persistence);
    let releaseHistory: () => void = () => undefined;
    const held = new Promise<void>((resolve) => { releaseHistory = resolve; });
    persistence.addHistory = async (d, versions, at, expectedVersion) => {
      await held;
      return addHistory(d, versions, at, expectedVersion);
    };
    const savedVersions: number[] = [];
    const save = persistence.save.bind(persistence);
    persistence.save = async (d, document, operation) => {
      savedVersions.push(document.storage!.version);
      return save(d, document, operation);
    };
    const { manager, room, a, b, wsA, wsB, merge } = await scenario(persistence);
    merge("Gerät A", wsA, a);
    merge("Gerät B", wsB, b);
    await Bun.sleep(5);
    const saving = manager.persistRoom(room);
    await Bun.sleep(5);
    expect(savedVersions).toHaveLength(0);
    releaseHistory();
    await saving;
    expect(savedVersions).toEqual([7]);
    expect(room.lastPersistError).toBeNull();
    expect(room.version).toBe(stored.version);
    expect(revisions.map((entry) => entry.version)).toEqual([5, 6, 7]);
  });

  test("a room whose last save failed writes no history and keeps the merge", async () => {
    const { revisions, historyCalls, persistence } = databaseLikePersistence();
    const save = persistence.save.bind(persistence);
    let failSaves = true;
    persistence.save = async (d, document, operation) => {
      if (failSaves) throw new SyncDocumentVersionConflictError();
      return save(d, document, operation);
    };
    const events: string[] = [];
    const telemetry = createSyncTelemetry({ write: (line: string) => events.push(line) });
    const { manager, room, a, b, wsA, wsB, merge } = await scenario(persistence);
    merge("Gerät A", wsA, a, telemetry);
    await manager.persistRoom(room).catch(() => undefined);
    expect(room.lastPersistError).not.toBeNull();
    merge("Gerät B", wsB, b, telemetry);
    await room.offline!.historyPending;
    expect(historyCalls).toHaveLength(0);
    expect(events.join("\n")).toContain("offline.history");
    expect(titlesOf(serializeForTransport(yDocToDocument(room.yDoc)))).toContain("Alpha-B");
    failSaves = false;
    expect(revisions).toHaveLength(0);
  });
});
