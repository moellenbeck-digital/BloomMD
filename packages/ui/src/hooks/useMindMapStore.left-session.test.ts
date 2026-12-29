import { afterEach, beforeEach, expect, test } from "bun:test";
import { documentToYDoc, parseFile, yDocToDocument } from "@bloommd/core";
import { createMemoryOfflineStorage } from "../sync/offline-queue";
import { setOfflineStorageForTests, useMindMapStore } from "./useMindMapStore";

/** Never opens: the sync server is unreachable. */
class FakeWebSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSED = 3;
  readyState = FakeWebSocket.CONNECTING;
  binaryType = "";
  onopen: unknown = null;
  onmessage: unknown = null;
  onclose: unknown = null;
  onerror: unknown = null;
  send() {}
  close() { this.readyState = FakeWebSocket.CLOSED; }
  addEventListener(_type: string, listener: () => void) { listener(); }
}

const note = () => ({
  ...parseFile("plan.md", "---\ntitle: Plan\nid: plan\n---\n# Plan <!-- bloommd:id=root -->\n\n## Alpha <!-- bloommd:id=alpha -->\n"),
  storage: { mode: "database" as const, workspaceId: "ws", documentId: "plan", version: 1 },
});
const globals = globalThis as unknown as { WebSocket: unknown };
const store = () => useMindMapStore.getState();
const settle = () => new Promise((resolve) => setTimeout(resolve, 80));
let originalWebSocket: unknown;
beforeEach(() => {
  originalWebSocket = globals.WebSocket;
  globals.WebSocket = FakeWebSocket;
  setOfflineStorageForTests(createMemoryOfflineStorage());
});
afterEach(async () => {
  await store().disconnectSync();
  store().setDocument(null);
  setOfflineStorageForTests(undefined);
  globals.WebSocket = originalWebSocket;
});

const open = async () => {
  const doc = note();
  store().setDocument(doc, documentToYDoc(doc));
  store().connectSyncUrl("ws://test.invalid");
  await settle();
};

// A rename leaves the room and loads the note anew at once: nothing may still wait for a timer (#1363).
test("an edit made just before the note is loaded anew is in the queue that is read", async () => {
  await open();
  store().renameNode("alpha", "Erste Eingabe");
  await settle();
  await store().disconnectSync();
  store().renameNode("alpha", "Zweite Eingabe");
  await open();
  expect(yDocToDocument(store().yDoc!).nodes.get("alpha")!.title).toBe("Zweite Eingabe");
});
