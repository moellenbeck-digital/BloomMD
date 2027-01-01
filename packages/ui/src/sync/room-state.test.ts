import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import * as Y from "yjs";
import * as syncProtocol from "y-protocols/sync";
import * as encoding from "lib0/encoding";
import * as decoding from "lib0/decoding";
import { isTypingFocused, requestRoomState } from "./room-state";
import { MSG_LINEAGE, MSG_SYNC } from "./types";

class FakeWebSocket {
  static instances: FakeWebSocket[] = [];
  binaryType = "";
  sent: Uint8Array[] = [];
  closes = 0;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: ArrayBuffer }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(public url: string) {
    FakeWebSocket.instances.push(this);
  }
  send(data: Uint8Array) {
    this.sent.push(data);
  }
  close() {
    this.closes += 1;
    this.onclose?.();
  }
  deliver(write: (encoder: encoding.Encoder) => void) {
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, MSG_SYNC);
    write(encoder);
    this.onmessage?.({ data: encoding.toUint8Array(encoder).slice().buffer as ArrayBuffer });
  }
}

const globals = globalThis as unknown as { WebSocket: unknown };
let originalWebSocket: unknown;
beforeEach(() => {
  originalWebSocket = globals.WebSocket;
  globals.WebSocket = FakeWebSocket;
  FakeWebSocket.instances = [];
});
afterEach(() => {
  globals.WebSocket = originalWebSocket;
});

function source(): Y.Doc {
  const doc = new Y.Doc();
  doc.getMap("nodes").set("root", "Wurzel");
  return doc;
}

describe("requestRoomState", () => {
  const typesOf = (socket: FakeWebSocket) => socket.sent.map((bytes) => decoding.readVarUint(decoding.createDecoder(bytes)));
  const deliverLineage = (socket: FakeWebSocket, id: string) => {
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, MSG_LINEAGE);
    encoding.writeVarString(encoder, id);
    socket.onmessage?.({ data: encoding.toUint8Array(encoder).slice().buffer as ArrayBuffer });
  };

  test("applies only the SyncStep2 and sends only its SyncStep1 and a request for the history id", async () => {
    const request = requestRoomState("ws://test/ws/doc-1");
    const socket = FakeWebSocket.instances[0]!;
    socket.onopen?.();
    const other = new Y.Doc();
    other.getMap("nodes").set("fremd", "x");
    socket.deliver((encoder) => syncProtocol.writeSyncStep1(encoder, other));
    socket.deliver((encoder) => syncProtocol.writeUpdate(encoder, Y.encodeStateAsUpdate(other)));
    socket.deliver((encoder) => syncProtocol.writeSyncStep2(encoder, source()));

    const doc = await request.doc;
    await request.closed;
    expect([...doc!.getMap("nodes").keys()]).toEqual(["root"]);
    expect(typesOf(socket)).toEqual([MSG_LINEAGE, MSG_SYNC]);
    expect(socket.closes).toBe(1);
  });

  test("the history id of the server is available with the state", async () => {
    const request = requestRoomState("ws://test/ws/doc-1");
    const socket = FakeWebSocket.instances[0]!;
    socket.onopen?.();
    // The request asks without naming an id.
    const asked = decoding.createDecoder(socket.sent[0]!);
    decoding.readVarUint(asked);
    expect(decoding.hasContent(asked)).toBe(false);
    deliverLineage(socket, "room-history-1");
    socket.deliver((encoder) => syncProtocol.writeSyncStep2(encoder, source()));
    expect(await request.doc).not.toBeNull();
    expect(request.lineageId()).toBe("room-history-1");
  });

  test("an older server does not answer: the state is used, without an id", async () => {
    const request = requestRoomState("ws://test/ws/doc-1");
    const socket = FakeWebSocket.instances[0]!;
    socket.onopen?.();
    socket.deliver((encoder) => syncProtocol.writeSyncStep2(encoder, source()));
    expect(await request.doc).not.toBeNull();
    expect(request.lineageId()).toBeNull();
  });

  test("an unreadable answer gives nothing and no id", async () => {
    const request = requestRoomState("ws://test/ws/doc-1");
    const socket = FakeWebSocket.instances[0]!;
    socket.onopen?.();
    socket.onmessage?.({ data: new Uint8Array([MSG_LINEAGE, 200]).buffer as ArrayBuffer });
    expect(await request.doc).toBeNull();
    expect(request.lineageId()).toBeNull();
  });

  test("gives nothing for an empty note", async () => {
    const request = requestRoomState("ws://test/ws/doc-1");
    FakeWebSocket.instances[0]!.deliver((encoder) => syncProtocol.writeSyncStep2(encoder, new Y.Doc()));
    expect(await request.doc).toBeNull();
  });

  test("gives nothing after a timeout and ignores a late answer", async () => {
    const request = requestRoomState("ws://test/ws/doc-1", 10);
    const socket = FakeWebSocket.instances[0]!;
    expect(await request.doc).toBeNull();
    expect(socket.onmessage).toBeNull();
    expect(socket.closes).toBe(1);
  });

  test("gives nothing after a close, an error or a cancel", async () => {
    const closed = requestRoomState("ws://test/ws/doc-1");
    FakeWebSocket.instances[0]!.close();
    const failed = requestRoomState("ws://test/ws/doc-1");
    FakeWebSocket.instances[1]!.onerror?.();
    const cancelled = requestRoomState("ws://test/ws/doc-1");
    cancelled.cancel();

    expect(await Promise.all([closed.doc, failed.doc, cancelled.doc])).toEqual([null, null, null]);
    await Promise.all([closed.closed, failed.closed, cancelled.closed]);
  });
});

test("a focused field of a dialog that names a file is no typing into the note (#1363)", () => {
  const before = globalThis.document;
  const field = (dialog: boolean) => ({ tagName: "INPUT", closest: (selector: string) => (dialog && selector === "[data-no-note-text]" ? {} : null) });
  try {
    globalThis.document = { activeElement: field(false) } as unknown as Document;
    expect(isTypingFocused()).toBe(true);
    globalThis.document = { activeElement: field(true) } as unknown as Document;
    expect(isTypingFocused()).toBe(false);
  } finally {
    globalThis.document = before;
  }
});
