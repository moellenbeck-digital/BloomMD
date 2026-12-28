/**
 * Folder mode: the root of a note is renamed to a new file name while the server has not answered yet.
 * The open document must stay on the new file name; it used to fall back to the old one and end on
 * "Workspace file not found" (#1211).
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { documentToYDoc, parseFile, yDocToDocument } from "../../packages/core/src/index";
import { FileStore } from "../../packages/core/src/fileStore";
import { setOfflineStorageForTests, useMindMapStore } from "../../packages/ui/src/hooks/useMindMapStore";
import { SyncProvider } from "../../packages/ui/src/sync/SyncProvider";
import { createFilePersistence } from "../../packages/sync/src/persistence";
import { createRoomManager } from "../../packages/sync/src/rooms";
import { createSyncServer } from "../../packages/sync/src/server";

const MARKDOWN = `---
title: Start
id: rename-t1211
created: 2026-11-20
updated: 2026-11-20
---

# Start

## Alpha

Text

## Beta

B
`;

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()!();
});

async function waitFor(condition: () => boolean, timeoutMs = 5000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) return false;
    await Bun.sleep(10);
  }
  return true;
}

/** Passes everything through; while `hold` is set, answers of the sync server are kept back. */
function startProxy(target: string) {
  const gate = { hold: false, queue: [] as Array<() => void> };
  type Data = { path: string; upstream?: WebSocket; early: Array<string | Uint8Array> };
  const server = Bun.serve<Data>({
    port: 0,
    fetch(request, self) {
      const url = new URL(request.url);
      return self.upgrade(request, { data: { path: url.pathname + url.search, early: [] } }) ? undefined : new Response(null, { status: 400 });
    },
    websocket: {
      open(client) {
        const upstream = new WebSocket(target + client.data.path);
        upstream.binaryType = "arraybuffer";
        client.data.upstream = upstream;
        const forward = (run: () => void) => (gate.hold ? gate.queue.push(run) : run());
        upstream.onopen = () => {
          for (const message of client.data.early.splice(0)) upstream.send(message);
        };
        upstream.onmessage = ({ data }) => forward(() => client.send(new Uint8Array(data as ArrayBuffer)));
        upstream.onclose = ({ code, reason }) => client.close(code === 1005 || code === 1006 ? 1000 : code, reason);
      },
      message(client, message) {
        const upstream = client.data.upstream!;
        const data = typeof message === "string" ? message : new Uint8Array(message);
        if (upstream.readyState === WebSocket.OPEN) upstream.send(data);
        else client.data.early.push(data);
      },
      close(client) {
        client.data.upstream?.close();
      },
    },
  });
  cleanups.push(() => server.stop(true));
  return {
    url: `ws://localhost:${server.port}`,
    gate,
    release() {
      gate.hold = false;
      for (const run of gate.queue.splice(0)) run();
    },
  };
}

async function setup() {
  const baseDir = await mkdtemp(join(tmpdir(), "bloommd-t1211-"));
  cleanups.push(() => rm(baseDir, { recursive: true, force: true }));
  await writeFile(join(baseDir, "start.md"), MARKDOWN);
  const config = { baseDir, port: 0, persistDebounceMs: 50, destroyDelayMs: 100 };
  const manager = createRoomManager(config, createFilePersistence(config));
  // Runs before the folder is removed, so no late write creates it again.
  cleanups.push(() => manager.shutdown());
  const { app, websocket } = createSyncServer(manager, config);
  const server = Bun.serve({ port: 0, fetch: app.fetch, websocket });
  cleanups.push(() => server.stop(true));
  return { manager, files: new FileStore({ baseDir, backupsEnabled: false }), proxy: startProxy(`ws://localhost:${server.port}`) };
}

/** Another device renames the root once (same file name): the room keeps the ids derived from the first title. */
async function renameOnOtherDevice({ manager, files, proxy }: Awaited<ReturnType<typeof setup>>) {
  const doc = documentToYDoc(parseFile("start.md", MARKDOWN));
  const Doc = doc.constructor as new () => typeof doc;
  const other = new Doc();
  let synced = false;
  const provider = new SyncProvider({ url: `${proxy.url}/ws/start.md`, doc: other, onStatusChange: (status) => (synced ||= status === "connected") });
  provider.connect();
  expect(await waitFor(() => synced && other.getMap("nodes").size > 0)).toBe(true);
  const { rootId } = yDocToDocument(other);
  const root = other.getMap<any>("nodes").get(rootId);
  other.transact(() => {
    root.set("title", "Start.");
    other.getMap("meta").set("frontmatter", { ...(other.getMap("meta").get("frontmatter") as object), title: "Start." });
  });
  await Bun.sleep(300);
  expect((await files.read("start.md")).frontmatter.title).toBe("Start.");
  await provider.disconnectAndWait();
  provider.destroy();
  expect(await waitFor(() => manager.getRooms().size === 0)).toBe(true);
}

describe("folder mode: root renamed to a new file name before the server answered (#1211)", () => {
  for (const seenByOtherDevice of [true, false]) {
    test(`the open note stays on the new file, ${seenByOtherDevice ? "after another device renamed the root" : "fresh note"}`, async () => {
      const context = await setup();
      const { files, proxy } = context;
      if (seenByOtherDevice) await renameOnOtherDevice(context);
      setOfflineStorageForTests(null);
      cleanups.push(async () => {
        await useMindMapStore.getState().disconnectSync();
        useMindMapStore.getState().setDocument(null);
        setOfflineStorageForTests(undefined);
      });
      const store = () => useMindMapStore.getState();

      store().setDocument(await files.read("start.md"));
      proxy.gate.hold = true;
      store().connectSync(proxy.url);
      await Bun.sleep(200);

      // What the app does for a root rename in folder mode: title, save, leave, rename the file, join again.
      store().renameNode(store().document!.rootId, "Ganz neu");
      await files.write(store().document!);
      await store().disconnectSync();
      await files.rename("start.md", "ganz-neu.md");
      store().setDocumentFilePath(store().document!.filePath.replace(/start\.md$/, "ganz-neu.md"));
      const path = store().document!.filePath;
      store().connectSync(proxy.url);
      await Bun.sleep(400);
      proxy.release();
      expect(await waitFor(() => store().syncStatus === "connected")).toBe(true);
      await Bun.sleep(500);

      expect(store().document!.filePath).toBe(path);
      expect(store().document!.nodes.get(store().document!.rootId)!.title).toBe("Ganz neu");
    }, 30_000);
  }
});
