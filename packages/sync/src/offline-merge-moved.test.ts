import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import * as Y from "yjs";
import * as encoding from "lib0/encoding";
import * as decoding from "lib0/decoding";
import * as syncProtocol from "y-protocols/sync";
import { documentToYDoc, parseFile, yAddNode, yDeleteNode, yDocToDocument, yMoveNode } from "@bloommd/core";
import { createRoomManager, type RoomManager } from "./rooms";
import { TestClock } from "./clock";
import { handleSyncMessage } from "./sync-handler";
import { MSG_LINEAGE, MSG_RECONCILE } from "./offline-merge";
import type { WebSocketData } from "./types";

/**
 * The offline merge in a real room, whose tree guard runs after every transaction (#1582). A node that
 * the merge would orphan has to be placed in the same transaction that brings it in.
 */

const MARKDOWN = `---
title: Offline
id: offline-1
---

# Wurzel <!-- bloommd:id=root -->

## Alpha <!-- bloommd:id=alpha -->

### A1 <!-- bloommd:id=a1 -->

## Beta <!-- bloommd:id=beta -->

### B1 <!-- bloommd:id=b1 -->

## Gamma <!-- bloommd:id=gamma -->

### G1 <!-- bloommd:id=g1 -->
`;

let dir: string;
let manager: RoomManager;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "bloommd-offline-moved-"));
  manager = createRoomManager({ baseDir: dir, port: 0, persistDebounceMs: 50, destroyDelayMs: 100 }, undefined, new TestClock());
});

afterEach(async () => {
  await manager.shutdown();
  await rm(dir, { recursive: true, force: true });
});

/** What the map shows: `title(child,child)`. A node shown twice appears twice. */
function outline(doc: Y.Doc | ReturnType<typeof parseFile>): string {
  const document = doc instanceof Y.Doc ? yDocToDocument(doc, { rawChildren: true }) : doc;
  const visit = (id: string): string => {
    const node = document.nodes.get(id)!;
    const children = node.children.filter((child) => document.nodes.has(child));
    return children.length ? `${node.title}(${children.map(visit).join(",")})` : node.title;
  };
  return visit(document.rootId);
}

type Edit = (doc: Y.Doc) => void;

/** Room and device on one history; the device edits offline, then reconciles and syncs as a client does. */
async function reconcile(deviceId: number, roomEdit: Edit, deviceEdit: Edit, markdown = MARKDOWN) {
  await writeFile(join(dir, "offline.md"), markdown, "utf-8");
  const room = await manager.getOrCreateRoom("offline.md");
  const base = Y.encodeStateAsUpdate(room.yDoc);
  const device = new Y.Doc();
  Y.applyUpdate(device, base);
  device.clientID = deviceId;
  roomEdit(room.yDoc);
  deviceEdit(device);

  // What the server sends to the device is applied to it, the broadcasts as well as the answers.
  const ws = {
    readyState: 1,
    data: { roomName: "offline.md" },
    sendBinary(data: Uint8Array) {
      const decoder = decoding.createDecoder(data);
      if (decoding.readVarUint(decoder) === 0) syncProtocol.readSyncMessage(decoder, encoding.createEncoder(), device, "server");
    },
  } as unknown as import("bun").ServerWebSocket<WebSocketData>;
  manager.addClient(room, ws);

  const send = (type: number, write: (message: encoding.Encoder) => void) => {
    const message = encoding.createEncoder();
    encoding.writeVarUint(message, type);
    write(message);
    handleSyncMessage(room.yDoc, encoding.toUint8Array(message), ws, room);
  };
  // The device built its state on this room's history, as a current client says on connecting.
  send(MSG_LINEAGE, (message) => encoding.writeVarString(message, room.lineageId));
  const local = Y.encodeStateAsUpdate(device);
  const deliver = () => {
    send(MSG_RECONCILE, (message) => {
      encoding.writeVarString(message, "Gerät B");
      encoding.writeVarUint8Array(message, base);
      encoding.writeVarUint8Array(message, local);
    });
    // The ordinary sync in both directions.
    send(0, (message) => syncProtocol.writeSyncStep1(message, device));
    send(0, (message) => syncProtocol.writeSyncStep2(message, device, Y.encodeStateVector(room.yDoc)));
  };
  deliver();
  return { room, device, deliver };
}

const remove = (id: string): Edit => (doc) => yDeleteNode(doc, id);
const move = (id: string, parent: string): Edit => (doc) => { yMoveNode(doc, id, parent); };

const DEEPER = MARKDOWN.replace("### A1 <!-- bloommd:id=a1 -->", "### A1 <!-- bloommd:id=a1 -->\n\n#### A2 <!-- bloommd:id=a2 -->");

const CASES: [string, Edit, Edit, string, string?][] = [
  ["device moves below a node the room deletes", remove("alpha"), move("beta", "alpha"), "Wurzel(Beta(B1),Gamma(G1))"],
  ["room moves below a node the device deletes", move("beta", "alpha"), remove("alpha"), "Wurzel(Beta(B1),Gamma(G1))"],
  ["room moves below a nested node the device deletes", move("beta", "g1"), remove("g1"), "Wurzel(Alpha(A1),Gamma(Beta(B1)))"],
  [
    "nodes added below a deleted node keep the order the file can hold",
    (doc) => {
      yAddNode(doc, "a2", "S1");
      yAddNode(doc, "a1", "S2");
    },
    (doc) => {
      remove("a2")(doc);
      move("a1", "root")(doc);
    },
    "Wurzel(Alpha,Beta(B1),Gamma(G1),A1(S2,S1))",
    DEEPER,
  ],
];

describe("offline move below a deleted node, through a room (#1582)", () => {
  for (const [name, roomEdit, deviceEdit, expected, markdown] of CASES) {
    for (const [order, deviceId] of [["device id higher", 0xffffffff], ["device id lower", 1]] as const) {
      test(`${name}, ${order}`, async () => {
        const { room, device, deliver } = await reconcile(deviceId, roomEdit, deviceEdit, markdown);
        expect(outline(room.yDoc)).toBe(expected);
        expect(outline(device)).toBe(expected);
        await manager.persistRoom(room);
        expect(outline(parseFile("offline.md", await readFile(join(dir, "offline.md"), "utf-8")))).toBe(expected);
        deliver();
        expect(outline(room.yDoc)).toBe(expected);
        expect(outline(device)).toBe(expected);
      });
    }
  }

  // A device that read the file without its ids brings a second tree; only the room's check drops it (#996).
  for (const [order, seedId] of [["seed id higher", 0xffffffff], ["seed id lower", 1]] as const) {
    test(`a tree seeded a second time is still shown once, ${order}`, async () => {
      const seed: Edit = (doc) => {
        const other = new Y.Doc();
        other.clientID = seedId;
        documentToYDoc(parseFile("offline.md", MARKDOWN.replace(/ <!-- bloommd:id=\w+ -->/g, "")), other);
        Y.applyUpdate(doc, Y.encodeStateAsUpdate(other));
      };
      const { room } = await reconcile(12, () => {}, seed);
      expect(outline(room.yDoc)).toBe("Wurzel(Alpha(A1),Beta(B1),Gamma(G1))");
    });
  }
});
