/**
 * A large note reconciles as a difference (#1099, #861).
 *
 * A device holds a note of about 450 KB of Markdown, edits it offline and connects. The whole
 * reconcile frame (base and local state, both in full) is over the message limit of 1 MiB, so a
 * server that does not know the difference format closes the connection with 1009. The server of
 * this run names the capability in the MSG_LINEAGE answer, the device sends the difference, and the
 * edit reaches the room.
 *
 * Real `SyncProvider` (with its offline queue), real sync server in this process, database mode
 * (ticket, permission check, no file on disk), message limit 1 MiB as in production. A second device
 * holds the room open, because a room without clients is closed and gets a new history id.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { encodeStateAsUpdate } from "../../packages/sync/node_modules/yjs";
import {
  documentToYDoc,
  listConflictCopies,
  parseFile,
  signSyncTicket,
  yDocToDocument,
  yRenameNode,
} from "../../packages/core/src/index";
import { SyncProvider } from "../../packages/ui/src/sync/SyncProvider";
import { createMemoryOfflineStorage } from "../../packages/ui/src/sync/offline-queue";
import { RECONCILE_FRAME_BUDGET_BYTES } from "../../packages/ui/src/sync/types";
import { createRoomManager } from "../../packages/sync/src/rooms";
import { createSyncServer } from "../../packages/sync/src/server";
import type { DocumentPersistence } from "../../packages/sync/src/persistence";
import type { SyncServerConfig } from "../../packages/sync/src/types";

const SECRET = "test-only-sync-secret-with-enough-length";
const NODES = 1000;
const BODY = "Absatz mit Text für eine große Notiz. ".repeat(12); // about 450 bytes per node

/** About 450 KB of Markdown in 1000 nodes; `alpha` and `beta` are the two nodes the test edits. */
function largeMarkdown(): string {
  const head = "---\ntitle: Große Notiz\nid: gross-1\ncreated: 2026-12-01\nupdated: 2026-12-01\n---\n\n# Wurzel <!-- bloommd:id=root -->\n\n";
  const nodes: string[] = [];
  for (let index = 0; index < NODES; index++) {
    const id = index === 0 ? "alpha" : index === 1 ? "beta" : `n${index}`;
    const title = index === 0 ? "Alpha" : index === 1 ? "Beta" : `Knoten ${index}`;
    nodes.push(`## ${title} <!-- bloommd:id=${id} -->\n\n${BODY}\n`);
  }
  return head + nodes.join("\n");
}
const MARKDOWN = largeMarkdown();

// The root of the repository does not resolve `yjs`; the constructor of any document is `Y.Doc`.
type YDoc = ReturnType<typeof documentToYDoc>;
const NewDoc = documentToYDoc(parseFile("gross.md", MARKDOWN)).constructor as new () => YDoc;

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!();
});

async function waitFor(condition: () => boolean, what: string, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await Bun.sleep(10);
  }
}

function startDatabaseServer() {
  const stored = parseFile("gross.md", MARKDOWN);
  const persistence: DocumentPersistence = {
    async authorize() {
      return "write";
    },
    async load() {
      return { ...stored, storage: { mode: "database", documentId: "doc-1", workspaceId: "ws-1", version: 1 } };
    },
    async save(_descriptor, document) {
      return { ...document, storage: { mode: "database", documentId: "doc-1", workspaceId: "ws-1", version: 2 } };
    },
  };
  const config: SyncServerConfig = { baseDir: "/nonexistent", port: 0, persistDebounceMs: 20, destroyDelayMs: 20, syncSecret: SECRET };
  const manager = createRoomManager(config, persistence);
  const { app, websocket } = createSyncServer(manager, config);
  const server = Bun.serve({ port: 0, fetch: app.fetch, websocket });
  cleanups.push(() => server.stop(true));
  const base = server.url.toString().replace(/^http/, "ws").replace(/\/$/, "");
  const ticket = signSyncTicket(
    { userId: "user-1", workspaceId: "ws-1", documentId: "doc-1", filename: "gross.md", permission: "write", exp: Date.now() + 60_000 },
    SECRET,
  );
  const room = () => manager.getRooms().get("doc-1");
  const title = (id: string) => {
    const current = room();
    return current ? yDocToDocument(current.yDoc).nodes.get(id)?.title : undefined;
  };
  return {
    url: `${base}/ws/doc-1?ticket=${encodeURIComponent(ticket)}`,
    room,
    title,
    copies: () => {
      const current = room();
      return current ? listConflictCopies(yDocToDocument(current.yDoc)).map((copy) => copy.title) : [];
    },
  };
}

const titleOf = (doc: YDoc, id: string) => yDocToDocument(doc).nodes.get(id)?.title;

/** The device takes the room's history, both edit, the device connects with a base of the old state. */
async function largeNoteScenario(capabilityWaitMs: number | undefined) {
  const server = startDatabaseServer();
  const holderDoc = documentToYDoc(parseFile("gross.md", MARKDOWN));
  const holder = new SyncProvider({ url: server.url, doc: holderDoc, resyncIntervalMs: 150, maxReconnectAttempts: 0 });
  cleanups.push(() => holder.destroy());
  holder.connect();
  await waitFor(() => holder.getStatus() === "connected" && server.room() !== undefined, "the room");
  const room = server.room()!;

  // The device takes the room's history (an empty document that only receives), then goes offline.
  const doc = new NewDoc();
  const taking = new SyncProvider({ url: server.url, doc, resyncIntervalMs: 150, maxReconnectAttempts: 0 });
  taking.connect();
  await waitFor(() => titleOf(doc, "alpha") === "Alpha" && titleOf(doc, "n999") === "Knoten 999", "the room's state on the device");
  taking.destroy();
  const base = encodeStateAsUpdate(doc);

  // Both devices edit: the holder in the room, the device offline.
  yRenameNode(holderDoc, "beta", "Beta (Raum)");
  await waitFor(() => server.title("beta") === "Beta (Raum)", "the room's edit");
  yRenameNode(doc, "alpha", "Alpha (offline)");

  // The whole frame would not pass the message limit: base and local state, both in full.
  expect(base.length + encodeStateAsUpdate(doc).length).toBeGreaterThan(RECONCILE_FRAME_BUDGET_BYTES);

  const failures: string[] = [];
  const provider = new SyncProvider({
    url: server.url,
    doc,
    lineageId: room.lineageId,
    resyncIntervalMs: 150,
    connectionTimeoutMs: 10_000,
    maxReconnectAttempts: 0,
    capabilityWaitMs,
    offline: { key: "k", storage: createMemoryOfflineStorage(), device: "Laptop", base },
    onFailure: (failure) => failures.push(failure.kind),
  });
  cleanups.push(() => provider.destroy());
  provider.connect();
  return { server, doc, provider, failures };
}

describe("a large note reconciles as a difference against the real server (#1099)", () => {
  test("about 450 KB: the edit reaches the room, no 1009, no conflict copy", async () => {
    const { server, doc, provider, failures } = await largeNoteScenario(undefined);
    await waitFor(() => server.title("alpha") === "Alpha (offline)", "the offline edit in the room");
    await waitFor(() => titleOf(doc, "beta") === "Beta (Raum)", "the room's edit on the device");
    expect({
      room: [server.title("alpha"), server.title("beta")],
      device: [titleOf(doc, "alpha"), titleOf(doc, "beta")],
      copies: server.copies(),
      failures,
      status: provider.getStatus(),
    }).toEqual({
      room: ["Alpha (offline)", "Beta (Raum)"],
      device: ["Alpha (offline)", "Beta (Raum)"],
      copies: [],
      failures: [],
      status: "connected",
    });
  }, 30_000);

  test("control, the device ignores the capability (wait of 1 ms): the whole frame is over the limit, the edit does not arrive", async () => {
    const { server, provider } = await largeNoteScenario(1);
    await Bun.sleep(1500);
    // Pinned on purpose: this is the limit the difference removes. No data is lost, the edit stays on the device.
    expect(server.title("alpha")).toBe("Alpha");
    expect(provider.getStatus()).not.toBe("connected");
  }, 30_000);
});
