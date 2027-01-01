import { describe, expect, test } from "bun:test";
import * as Y from "yjs";
import * as encoding from "lib0/encoding";
import { Awareness } from "y-protocols/awareness";
import { documentToYDoc, listConflictCopies, parseFile, serializeToMarkdown, yDocToDocument, yRenameNode, yUpdateContentDiff, yUpdateNodeMetadata } from "@bloommd/core";
import { handleSyncMessage } from "./sync-handler";
import { MSG_RECONCILE } from "./offline-merge";
import type { SyncRoom, WebSocketData } from "./types";

type Ws = import("bun").ServerWebSocket<WebSocketData>;

const MARKDOWN = `# Wurzel

## Alpha

Text alt

## Beta
`;

/** A room of the folder mode, a device that shares its history, and a restore while the device is offline. */
function setup() {
  const server = documentToYDoc(parseFile("offline.md", MARKDOWN));
  const ws = { sendBinary: () => {}, readyState: 1, data: { roomName: "offline.md" } } as unknown as Ws;
  const awareness = new Awareness(server);
  awareness.setLocalState(null);
  const room: SyncRoom = {
    key: "offline.md", filename: "offline.md", yDoc: server, clients: new Set(), awareness, awarenessClients: new Map(),
    lineageId: "test-lineage",
    offline: { devices: new Map(), authors: new Map(), snapshots: null, now: () => Date.UTC(2026, 11, 31, 10, 0), sharedHistory: new WeakSet([ws]) },
    persistTimer: null, persistenceTimeoutTimer: null, destroyTimer: null, isPersisting: false,
    revision: 0, persistedRevision: 0, persistenceOperation: null, lastPersistError: null,
  };
  const base = Y.encodeStateAsUpdate(server);
  const device = new Y.Doc();
  Y.applyUpdate(device, base);
  const alpha = [...yDocToDocument(server).nodes.values()].find((node) => node.title === "Alpha")!.id;
  /** What a restore in folder mode does: the version's Markdown is read anew and written into the room. */
  const restore = (change: (markdown: string) => string) => {
    const markdown = change(serializeToMarkdown(yDocToDocument(server)));
    documentToYDoc(parseFile("offline.md", markdown), server);
  };
  const reconnect = () => {
    const message = encoding.createEncoder();
    encoding.writeVarUint(message, MSG_RECONCILE);
    encoding.writeVarString(message, "Gerät A");
    encoding.writeVarUint8Array(message, base);
    encoding.writeVarUint8Array(message, Y.encodeStateAsUpdate(device));
    handleSyncMessage(server, encoding.toUint8Array(message), ws, room);
  };
  return { server, device, alpha, restore, reconnect };
}

const retitle = (markdown: string) => markdown.replace("## Alpha", "## Alpha alt");

describe("offline change and a restore that replaces the node (#1573)", () => {
  const cases: [string, (device: Y.Doc, id: string) => void, object][] = [
    ["title", (device, id) => yRenameNode(device, id, "Alpha neu"), { title: "Alpha neu", content: "Text alt" }],
    ["status", (device, id) => yUpdateNodeMetadata(device, id, { kind: "task", status: "done" }), { title: "Alpha", content: "Text alt" }],
    ["typed text", (device, id) => yUpdateContentDiff(device, id, "Text alt", "Text alt und neu"), { title: "Alpha", content: "Text alt und neu" }],
    ["deleted text", (device, id) => yUpdateContentDiff(device, id, "Text alt", "Text"), { title: "Alpha", content: "Text" }],
  ];

  for (const [name, edit, expected] of cases) {
    test(`${name}: the device's version arrives as one conflict copy`, () => {
      const { server, device, alpha, restore, reconnect } = setup();
      edit(device, alpha);
      restore(retitle);
      reconnect();
      reconnect();
      const document = yDocToDocument(server);
      expect(listConflictCopies(document)).toMatchObject([{ originalId: alpha, device: "Gerät A", ...expected }]);
      expect([...document.nodes.values()].filter((node) => node.title === "Alpha alt")).toHaveLength(1);
      expect(serializeToMarkdown(document)).toContain("Konflikt: ");
    });
  }
});
