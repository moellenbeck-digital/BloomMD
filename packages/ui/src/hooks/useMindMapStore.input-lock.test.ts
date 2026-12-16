import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { parseFile } from "@bloommd/core";
import { useMindMapStore } from "./useMindMapStore";

/** A socket that only closes when the test says so. */
class FakeWebSocket {
  static OPEN = 1;
  static CONNECTING = 0;
  static instances: FakeWebSocket[] = [];
  readyState = 0;
  binaryType = "";
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: ArrayBuffer }) => void) | null = null;
  onclose: ((event: { code: number; reason?: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  constructor() { FakeWebSocket.instances.push(this); }
  send() {}
  close() { this.readyState = 3; }
}

const globals = globalThis as unknown as { WebSocket: unknown };
const originalWebSocket = globals.WebSocket;
const state = () => useMindMapStore.getState();
const open = () => {
  state().setDocument(parseFile("sperre.md", "---\ntitle: Sperre\nid: sperre-1\n---\n\n# Wurzel <!-- bloommd:id=root -->\n"));
  state().connectSyncUrl("ws://test");
};

beforeEach(() => { globals.WebSocket = FakeWebSocket; FakeWebSocket.instances = []; });
afterEach(async () => {
  await state().disconnectSync();
  state().setDocument(null);
  globals.WebSocket = originalWebSocket;
});

describe("store: input lock until the first sync (#861)", () => {
  test("locked on open, editable again when the line drops", () => {
    open();
    expect({ readOnly: state().readOnly, syncLocked: state().syncLocked, rights: state().rightsReadOnly }).toEqual({ readOnly: true, syncLocked: true, rights: false });
    FakeWebSocket.instances[0]!.onclose!({ code: 1006 });
    expect({ readOnly: state().readOnly, syncLocked: state().syncLocked }).toEqual({ readOnly: false, syncLocked: false });
  });

  test("releasing the lock never lifts a revoked access", () => {
    open();
    FakeWebSocket.instances[0]!.onclose!({ code: 4003 });
    expect({ readOnly: state().readOnly, syncLocked: state().syncLocked, rights: state().rightsReadOnly }).toEqual({ readOnly: true, syncLocked: false, rights: true });
  });
});
