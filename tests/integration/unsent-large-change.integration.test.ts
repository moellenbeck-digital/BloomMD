import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as Y from "../../packages/sync/node_modules/yjs";
import { parseFile, signSyncTicket } from "../../packages/core/src/index";
import { createSyncServer } from "../../packages/sync/src/server";
import { createRoomManager } from "../../packages/sync/src/rooms";
import type { DocumentPersistence } from "../../packages/sync/src/persistence";
import type { SyncServerConfig } from "../../packages/sync/src/types";
import { SyncProvider } from "../../packages/ui/src/sync/SyncProvider";
import { createMemoryOfflineStorage, hasQueuedEdits, docFromRecord } from "../../packages/ui/src/sync/offline-queue";

/**
 * A change larger than one sync message (#1274): the server closes with 1009 and never has it. The
 * device must keep it queued and say so, also after a reload.
 */

const MARKDOWN = `---
title: Gross
id: gross-1
created: 2026-12-01
updated: 2026-12-01
---

# Wurzel <!-- bloommd:id=root -->

## Alpha <!-- bloommd:id=alpha -->
`;
const SECRET = "test-only-sync-secret-with-enough-length";
const LARGE = "x".repeat(1_200_000);

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!();
});

async function waitFor(condition: () => boolean, what: string, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await Bun.sleep(5);
  }
}

function startServer(config: Partial<SyncServerConfig> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "bloommd-unsent-"));
  writeFileSync(join(dir, "gross.md"), MARKDOWN);
  let version = 1;
  const stored = parseFile("gross.md", MARKDOWN);
  const storage = () => ({ mode: "database" as const, documentId: "doc-1", workspaceId: "ws-1", version });
  const persistence: DocumentPersistence = {
    async authorize() { return "write"; },
    async load() { return { ...stored, storage: storage() }; },
    async save(_descriptor, document) { version += 1; return { ...document, storage: storage() }; },
  };
  const full: SyncServerConfig = { baseDir: dir, port: 0, persistDebounceMs: 20, destroyDelayMs: 20, syncSecret: SECRET, ...config };
  const manager = createRoomManager(full, persistence);
  const { app, websocket } = createSyncServer(manager, full);
  const server = Bun.serve({ port: 0, fetch: app.fetch, websocket });
  cleanups.push(() => {
    server.stop(true);
    rmSync(dir, { recursive: true, force: true });
  });
  const ticket = signSyncTicket(
    { userId: "user-1", workspaceId: "ws-1", documentId: "doc-1", filename: "gross.md", permission: "write", exp: Date.now() + 60_000 },
    SECRET,
  );
  return {
    url: `${server.url.toString().replace(/^http/, "ws")}ws/doc-1?ticket=${ticket}`,
    content: () => manager.getRooms().get("doc-1")?.yDoc.getMap<Y.Text>("nodeContents").get("alpha")?.toString() ?? "",
  };
}

function open(url: string, doc: Y.Doc, storage: ReturnType<typeof createMemoryOfflineStorage>, lineageId?: string) {
  const seen = { unsent: false, failure: "" as string, synced: 0 };
  /** Status "connected" while nothing is reported as unsent is what the app shows as "Synced". */
  const shownSynced: boolean[] = [];
  const record = storage.records.get("doc-1");
  const provider = new SyncProvider({
    url,
    doc,
    lineageId,
    offline: { key: "doc-1", storage, device: "Test", base: record?.base ?? null, log: record?.log, logGone: record?.logGone },
    onStatusChange: (status) => { if (status === "connected") shownSynced.push(!seen.unsent); },
    onUnsentLargeChange: (unsent) => { seen.unsent = unsent; },
    onFailure: (failure) => { seen.failure = failure.kind; },
  });
  cleanups.push(() => provider.destroy());
  provider.connect();
  return { provider, seen, shownSynced };
}

/** A client that holds the room's state, as the web app does after loading the note. */
async function loaded(url: string) {
  const doc = new Y.Doc();
  const storage = createMemoryOfflineStorage();
  const first = new SyncProvider({ url, doc });
  first.connect();
  await waitFor(() => doc.getMap("nodes").size === 2, "the room state");
  first.destroy();
  return { doc, storage };
}

function write(doc: Y.Doc, text: string) {
  const contents = doc.getMap<Y.Text>("nodeContents");
  doc.transact(() => {
    let value = contents.get("alpha");
    if (!value) contents.set("alpha", value = new Y.Text());
    value.delete(0, value.length);
    value.insert(0, text);
  });
}

describe("a change too large for one message (#1274)", () => {
  for (const [name, lineageId] of [["without", undefined], ["with", "unknown-history"]] as const) {
    test(`stays queued and reported, also after a reload (${name} a history id)`, async () => {
      const server = startServer();
      const { doc, storage } = await loaded(server.url);
      const first = open(server.url, doc, storage, lineageId);
      await waitFor(() => first.provider.getStatus() === "connected", "the connection");
      await Bun.sleep(100);

      write(doc, LARGE);
      expect(first.seen.unsent).toBe(true);
      await waitFor(() => first.seen.failure === "message-too-large", "the refusal");
      await Bun.sleep(100);
      expect(first.seen.unsent).toBe(true);
      expect(hasQueuedEdits(storage.records.get("doc-1") ?? null)).toBe(true);
      first.provider.destroy();

      // The reload: the app restores the queued record over the freshly loaded note.
      const record = storage.records.get("doc-1")!;
      const restored = docFromRecord(record);
      const second = open(server.url, restored, storage, record.lineageId);
      await waitFor(() => second.seen.failure === "message-too-large", "the second refusal");
      expect(second.shownSynced).not.toContain(true);
      expect(second.seen.unsent).toBe(true);
      expect(restored.getMap<Y.Text>("nodeContents").get("alpha")?.toString().length).toBe(LARGE.length);
      expect(server.content()).not.toContain("xxx");
    });
  }

  // A large note with an offline change: the whole reconcile exceeds the budget, what is sent may not.
  for (const [name, size, limit] of [
    ["a small difference of a large note", 5, 1024 * 1024],
    ["a large difference a server with a higher limit takes", 1_200_000, 8 * 1024 * 1024],
  ] as const) {
    test(`is cleared by the server answer, not by the next resync: ${name}`, async () => {
      const server = startServer({ maxMessageBytes: limit });
      const { doc, storage } = await loaded(server.url);
      const client = open(server.url, doc, storage);
      await waitFor(() => client.provider.getStatus() === "connected", "the connection");
      await Bun.sleep(100);
      write(doc, "y".repeat(600_000));
      await waitFor(() => server.content().length === 600_000, "the large note");
      await Bun.sleep(100);

      client.provider.disconnect();
      write(doc, "z".repeat(size));
      client.provider.connect();
      await waitFor(() => server.content().startsWith("z".repeat(5)), "the offline change");
      // The resync timer runs every 20 s; the default wait of 5 s ends well before it.
      await waitFor(() => !client.seen.unsent, "the answer for the change");
    }, 15_000);
  }

  test("is no longer reported once a server with a higher limit has taken it", async () => {
    const server = startServer({ maxMessageBytes: 8 * 1024 * 1024 });
    const { doc, storage } = await loaded(server.url);
    const client = open(server.url, doc, storage);
    await waitFor(() => client.provider.getStatus() === "connected", "the connection");
    await Bun.sleep(100);

    write(doc, LARGE);
    expect(client.seen.unsent).toBe(true);
    await waitFor(() => !client.seen.unsent, "the answer for the change");
    await waitFor(() => server.content().length === LARGE.length, "the room");
    await waitFor(() => !hasQueuedEdits(storage.records.get("doc-1") ?? null), "the queue to empty");
  });
});
