import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as Y from "yjs";
import * as syncProtocol from "y-protocols/sync";
import * as encoding from "lib0/encoding";
import * as decoding from "lib0/decoding";
import { yDocToDocument, yRenameNode } from "@bloommd/core";
import { createSyncServer } from "./server";
import { createRoomManager } from "./rooms";
import { createFilePersistence, type DocumentPersistence } from "./persistence";
import type { SyncServerConfig } from "./types";

/**
 * @t46 @t760 (#798): rename, every client leaves, the room is torn down, a new client renames back and reloads at once.
 * The reload is a close of the socket followed by a new connection. Whatever the timing of that reload against the debounce
 * timer (persistTimer), the running save and the destroy timer (destroyTimer) of the room: the renamed-back title has to be
 * what the next client sees and what the file holds. Real server, file persistence, real WebSockets and Yjs clients that send
 * the same update frames as `SyncProvider`.
 */

const MARKDOWN = `---
title: Laden
id: laden-1
created: 2026-12-01
updated: 2026-12-01
---

# Wurzel <!-- bloommd:id=root -->

## Overloads <!-- bloommd:id=overloads -->

## Beta <!-- bloommd:id=beta -->
`;
const ORIGINAL = "Overloads";
const PERSIST_DEBOUNCE_MS = 20;
const DESTROY_DELAY_MS = 20;
const MSG_SYNC = 0;

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!();
});

async function waitFor(condition: () => boolean, what: string, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await Bun.sleep(2);
  }
}

function frame(type: number, write: (encoder: encoding.Encoder) => void) {
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, type);
  write(encoder);
  return new Uint8Array(encoding.toUint8Array(encoder));
}

function startServer(saveDelayMs: number) {
  const dir = mkdtempSync(join(tmpdir(), "bloommd-teardown-rename-back-"));
  writeFileSync(join(dir, "laden.md"), MARKDOWN);
  const files = createFilePersistence({ baseDir: dir } as SyncServerConfig);
  let saves = 0;
  const persistence: DocumentPersistence = {
    ...files,
    async save(descriptor, document, operation) {
      // A slow disk or database: the save is still running while the next client already connects.
      if (saveDelayMs > 0) await Bun.sleep(saveDelayMs);
      saves += 1;
      return files.save(descriptor, document, operation);
    },
  };
  const config: SyncServerConfig = { baseDir: dir, port: 0, persistDebounceMs: PERSIST_DEBOUNCE_MS, destroyDelayMs: DESTROY_DELAY_MS };
  const manager = createRoomManager(config, persistence);
  const { app, websocket } = createSyncServer(manager, config);
  const server = Bun.serve({ port: 0, fetch: app.fetch, websocket });
  cleanups.push(() => {
    server.stop(true);
    rmSync(dir, { recursive: true, force: true });
  });
  const url = `${server.url.toString().replace(/^http/, "ws").replace(/\/$/, "")}/ws/laden.md`;
  return {
    url,
    manager,
    saves: () => saves,
    fileTitles: () => [...parseTitles(readFileSync(join(dir, "laden.md"), "utf8"))],
    roomCount: () => manager.getRooms().size,
  };
}

function parseTitles(markdown: string): string[] {
  return [...markdown.matchAll(/^#+ (.+?)(?: <!--.*)?$/gm)].map((match) => match[1]!.trim());
}

/** A browser tab: own Y.Doc, own socket, the handshake of the real client. */
async function openTab(url: string) {
  const doc = new Y.Doc();
  const ws = new WebSocket(url);
  ws.binaryType = "arraybuffer";
  cleanups.push(() => ws.close());
  const state = { synced: false };
  ws.onmessage = (event) => {
    const decoder = decoding.createDecoder(new Uint8Array(event.data as ArrayBuffer));
    if (decoding.readVarUint(decoder) !== MSG_SYNC) return;
    if (decoding.peekVarUint(decoder) === syncProtocol.messageYjsSyncStep2) state.synced = true;
    const reply = encoding.createEncoder();
    encoding.writeVarUint(reply, MSG_SYNC);
    syncProtocol.readSyncMessage(decoder, reply, doc, "remote");
    if (encoding.length(reply) > 1) ws.send(new Uint8Array(encoding.toUint8Array(reply)));
  };
  await new Promise<void>((resolve, reject) => {
    ws.onopen = () => resolve();
    ws.onerror = () => reject(new Error("WebSocket did not open"));
  });
  ws.send(frame(MSG_SYNC, (encoder) => syncProtocol.writeSyncStep1(encoder, doc)));
  await waitFor(() => state.synced, "the handshake of a tab");
  return {
    titles: () => [...yDocToDocument(doc).nodes.values()].map((node) => node.title),
    rename(from: string, to: string) {
      const node = [...yDocToDocument(doc).nodes.values()].find((candidate) => candidate.title === from);
      if (!node) throw new Error(`No node "${from}" in this tab, it shows: ${JSON.stringify([...yDocToDocument(doc).nodes.values()].map((n) => n.title))}`);
      const forward = (update: Uint8Array, origin: unknown) => {
        if (origin !== "remote") ws.send(frame(MSG_SYNC, (encoder) => syncProtocol.writeUpdate(encoder, update)));
      };
      doc.on("update", forward);
      yRenameNode(doc, node.id, to);
      doc.off("update", forward);
    },
    close: () => ws.close(),
  };
}

/** Rename at A, B watches, everybody leaves, the room is torn down. Returns the label the node carries now. */
async function renameThenEveryoneLeaves(server: ReturnType<typeof startServer>, label: string) {
  const a = await openTab(server.url);
  const b = await openTab(server.url);
  a.rename(ORIGINAL, label);
  await waitFor(() => b.titles().includes(label), "the rename at B");
  a.close();
  b.close();
  await waitFor(() => server.roomCount() === 0, "the room teardown after all clients left");
  expect(server.fileTitles()).toContain(label);
}

describe("@t46 @t760 #798 rename back after room teardown, then reload", () => {
  // Pause between the rename and the close of the socket (the tab reloads), and between that close and the new
  // connection. Around the debounce (20 ms) and the destroy delay (20 ms) of the room.
  const closeAfterMs = [0, 8, 25];
  const reconnectAfterMs = [0, 6, 18, 22, 30, 80];

  for (const saveDelayMs of [0, 30]) {
    for (const closeAfter of closeAfterMs) {
      for (const reconnectAfter of reconnectAfterMs) {
        test(`save ${saveDelayMs} ms, socket closed ${closeAfter} ms after the rename, reconnect ${reconnectAfter} ms later`, async () => {
          const server = startServer(saveDelayMs);
          const label = `T46 teardown ${saveDelayMs}-${closeAfter}-${reconnectAfter}`;
          await renameThenEveryoneLeaves(server, label);

          const c = await openTab(server.url);
          expect(c.titles()).toContain(label);
          c.rename(label, ORIGINAL);
          if (closeAfter > 0) await Bun.sleep(closeAfter);
          c.close();
          if (reconnectAfter > 0) await Bun.sleep(reconnectAfter);

          const reloaded = await openTab(server.url);
          // What the app shows after the reload ("Overloads" visible, the T46 label gone).
          expect(reloaded.titles()).toContain(ORIGINAL);
          expect(reloaded.titles()).not.toContain(label);

          reloaded.close();
          await waitFor(() => server.roomCount() === 0, "the room teardown at the end");
          expect(server.fileTitles()).toContain(ORIGINAL);
          expect(server.fileTitles()).not.toContain(label);
        }, 20_000);
      }
    }
  }

  test("repeated reloads in a row never lose the renamed-back title", async () => {
    const server = startServer(10);
    for (let round = 0; round < 8; round += 1) {
      const label = `T46 teardown loop ${round}`;
      await renameThenEveryoneLeaves(server, label);
      let tab = await openTab(server.url);
      tab.rename(label, ORIGINAL);
      for (let reload = 0; reload < 3; reload += 1) {
        tab.close();
        tab = await openTab(server.url);
        expect(tab.titles()).toContain(ORIGINAL);
      }
      tab.close();
      await waitFor(() => server.roomCount() === 0, "the room teardown after the reloads");
      expect(server.fileTitles()).toContain(ORIGINAL);
    }
  }, 60_000);
});
