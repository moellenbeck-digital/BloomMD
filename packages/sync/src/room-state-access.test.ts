import { afterEach, describe, expect, test } from "bun:test";
import * as Y from "yjs";
import * as syncProtocol from "y-protocols/sync";
import * as encoding from "lib0/encoding";
import * as decoding from "lib0/decoding";
import { signSyncTicket, yDocToDocument, yRenameNode } from "@bloommd/core";
import { parseFile } from "@bloommd/core/parser";
import { createRoomManager } from "./rooms";
import { createSyncServer } from "./server";
import type { DocumentPersistence } from "./persistence";
import type { SyncServerConfig } from "./types";

// A device reads the state of a room over a short connection: a SyncStep1 of an empty document,
// answered by a SyncStep2. That connection is checked like every other and changes nothing.

const SECRET = "room-state-test-secret-with-enough-entropy-123456";
const MSG_SYNC = 0;
const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

function start() {
  const saved: unknown[] = [];
  const persistence: DocumentPersistence = {
    authorize: async (descriptor) => {
      if (descriptor.userId !== "member") throw new Error("Cloud document not found or access denied.");
      return "write";
    },
    load: async () => ({
      ...parseFile("plan.md", "# Plan <!-- bloommd:id=root01 -->\n"),
      storage: { mode: "database", documentId: "doc-1", workspaceId: "ws-1", version: 1 },
    }),
    save: async (_descriptor, document) => {
      saved.push(document);
      return document;
    },
  } as DocumentPersistence;
  const config = { baseDir: "/nonexistent", port: 0, persistDebounceMs: 10, destroyDelayMs: 5000, syncSecret: SECRET } as SyncServerConfig;
  const manager = createRoomManager(config, persistence);
  const { app, websocket } = createSyncServer(manager, config);
  const server = Bun.serve({ port: 0, fetch: app.fetch, websocket });
  cleanups.push(() => server.stop(true));
  const base = server.url.toString().replace(/^http/, "ws").replace(/\/$/, "");
  const ticket = (userId: string, documentId = "doc-1", secret = SECRET) => signSyncTicket(
    { userId, workspaceId: "ws-1", documentId, filename: "plan.md", permission: "write", exp: Date.now() / 1000 + 60 },
    secret,
  );
  return { base, ticket, manager, saved };
}

function frame(type: number, write: (encoder: encoding.Encoder) => void) {
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, type);
  write(encoder);
  return new Uint8Array(encoding.toUint8Array(encoder));
}

/** Opens a connection, asks for the state and collects what arrives. */
async function read(url: string) {
  const ws = new WebSocket(url);
  ws.binaryType = "arraybuffer";
  cleanups.push(() => ws.close());
  const doc = new Y.Doc();
  const result = { ws, doc, answered: false, closeCode: null as number | null };
  let done!: () => void;
  const finished = new Promise<void>((resolve) => { done = resolve; });
  ws.onopen = () => ws.send(frame(MSG_SYNC, (encoder) => syncProtocol.writeSyncStep1(encoder, doc)));
  ws.onmessage = (event) => {
    const decoder = decoding.createDecoder(new Uint8Array(event.data as ArrayBuffer));
    if (decoding.readVarUint(decoder) !== MSG_SYNC) return;
    if (decoding.readVarUint(decoder) !== syncProtocol.messageYjsSyncStep2) return;
    Y.applyUpdate(doc, decoding.readVarUint8Array(decoder));
    result.answered = true;
    done();
  };
  ws.onclose = (event) => {
    result.closeCode = event.code;
    done();
  };
  await finished;
  return result;
}

describe("room state over a reading connection", () => {
  test("is not sent without a valid ticket, without access or for another document", async () => {
    const { base, ticket, manager } = start();
    const attempts = [
      `${base}/ws/doc-1`,
      `${base}/ws/doc-1?ticket=${ticket("member", "doc-1", `${SECRET}-other`)}`,
      `${base}/ws/doc-1?ticket=${ticket("stranger")}`,
      `${base}/ws/doc-2?ticket=${ticket("member")}`,
    ];
    for (const url of attempts) {
      const connection = await read(url);
      expect(connection.answered).toBe(false);
      expect(connection.closeCode).not.toBeNull();
      expect(connection.doc.getMap("nodes").size).toBe(0);
    }
    expect(manager.getRooms().size).toBe(0);
  });

  test("leaves the room unchanged", async () => {
    const { base, ticket, manager, saved } = start();
    const connection = await read(`${base}/ws/doc-1?ticket=${ticket("member")}`);
    const room = manager.getRooms().get("doc-1")!;
    const before = Y.encodeStateAsUpdate(room.yDoc);
    connection.ws.close();
    await Bun.sleep(50);

    expect(connection.answered).toBe(true);
    expect(yDocToDocument(connection.doc).nodes.get("root01")?.title).toBe("Plan");
    expect(Y.encodeStateAsUpdate(room.yDoc)).toEqual(before);
    expect(room.clients.size).toBe(0);
    expect(saved).toHaveLength(0);
  });

  test("an additional value named by the device does not change the handshake guard", async () => {
    const { base, ticket, manager } = start();
    const connection = await read(`${base}/ws/doc-1?ticket=${ticket("member")}&lineageId=any`);
    const room = manager.getRooms().get("doc-1")!;
    yRenameNode(connection.doc, "root01", "Vom Gerät");
    // Outside the nodes: shows that the handshake answer itself was applied.
    connection.doc.getMap("meta").set("probe", "applied");
    // A handshake answer with a value behind it, and a message of its own type that carries it.
    connection.ws.send(frame(MSG_SYNC, (encoder) => {
      syncProtocol.writeSyncStep2(encoder, connection.doc);
      encoding.writeVarString(encoder, "lineageId");
    }));
    connection.ws.send(frame(99, (encoder) => encoding.writeVarString(encoder, "lineageId")));
    await Bun.sleep(100);

    expect(room.yDoc.getMap("meta").get("probe")).toBe("applied");
    expect(yDocToDocument(room.yDoc).nodes.get("root01")?.title).toBe("Plan");
  });
});
