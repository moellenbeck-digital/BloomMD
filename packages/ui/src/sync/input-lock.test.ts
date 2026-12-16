import { afterEach, describe, expect, test } from "bun:test";
import * as Y from "yjs";
import { SyncProvider, type InputReleaseReason } from "./SyncProvider";

/** A socket that never answers. */
class SilentSocket {
  static OPEN = 1;
  static CONNECTING = 0;
  readyState = 0;
  binaryType = "";
  onopen = null;
  onmessage = null;
  onclose: ((event: { code: number; reason?: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  send() {}
  close() {}
}

const globals = globalThis as unknown as { WebSocket: unknown; navigator: { onLine?: boolean } };
const originalSocket = globals.WebSocket;
const providers: SyncProvider[] = [];

function lock(inputLockTimeoutMs?: number) {
  globals.WebSocket = SilentSocket;
  const released: InputReleaseReason[] = [];
  const provider = new SyncProvider({ url: "ws://test", doc: new Y.Doc(), inputLockTimeoutMs, maxReconnectAttempts: 0, onInputRelease: (reason) => released.push(reason) });
  providers.push(provider);
  return { provider, released };
}

afterEach(() => {
  while (providers.length) providers.pop()!.destroy();
  globals.WebSocket = originalSocket;
  delete (globals.navigator as { onLine?: boolean }).onLine;
});

describe("input lock until the first sync (#861)", () => {
  test("releases after the time limit when the server stays silent", async () => {
    const { provider, released } = lock(10);
    provider.connect();
    expect(provider.isInputLocked()).toBe(true);
    expect(await provider.inputReady).toBe("timeout");
    expect(released).toEqual(["timeout"]);
  });

  test("never locks while the browser is offline", () => {
    Object.defineProperty(globals.navigator, "onLine", { value: false, configurable: true });
    const { provider, released } = lock();
    expect(provider.isInputLocked()).toBe(false);
    expect(released).toEqual(["offline"]);
  });

  test("releases at once on a connection error and does not lock again", () => {
    const { provider, released } = lock();
    provider.connect();
    (provider as unknown as { ws: SilentSocket }).ws.onerror!();
    (provider as unknown as { ws: SilentSocket }).ws.onclose!({ code: 1006 });
    provider.connect();
    expect(provider.isInputLocked()).toBe(false);
    expect(released).toEqual(["connection-lost"]);
  });
});
