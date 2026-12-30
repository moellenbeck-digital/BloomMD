/**
 * A new node is saved over the API while sync is disconnected, then a second person changes it live
 * (#1286). Reconnecting must not stop, and no change of either side may disappear.
 *
 * Real `SyncProvider` and real sync server over WebSocket. Folder storage saves through the real PUT
 * handler; cloud storage is a stored document that keeps its node ids, as the database does.
 */
import { afterEach, describe, expect, mock, test } from "bun:test";
import { readFile, rm, writeFile, mkdtemp, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseFile, serializeForTransport, yAddNode, yDocToDocument, type documentToYDoc, signSyncTicket, type MindMapDocument } from "../../packages/core/src/index";
import { SyncProvider } from "../../packages/ui/src/sync/SyncProvider";
import { createMemoryOfflineStorage, docFromRecord } from "../../packages/ui/src/sync/offline-queue";
import { createRoomManager } from "../../packages/sync/src/rooms";
import { createSyncServer } from "../../packages/sync/src/server";
import type { DocumentPersistence } from "../../packages/sync/src/persistence";
import type { SyncServerConfig } from "../../packages/sync/src/types";

// The handler is called without a Next.js server. Only the requests of this file get a fixed identity;
// every other request still goes to the real check, because all integration files share one process.
const DIRECT_CALL = "x-test-direct-call";
const auth = { ...(await import("../../apps/app/src/lib/auth")) };
mock.module("../../apps/app/src/lib/auth", () => ({
  ...auth,
  getApiRequestIdentity: async (request: Request) =>
    request.headers.has(DIRECT_CALL) ? { authKind: "anonymous" as const } : auth.getApiRequestIdentity(request),
}));
const { PUT } = await import("../../apps/app/src/app/api/mindmaps/[filename]/route");
// The same Yjs instance the core uses: a second copy rejects its types.
const Y = (await import(Bun.resolveSync("yjs", join(import.meta.dir, "../../packages/core/src")))) as typeof import("../../packages/core/node_modules/yjs");
type Doc = ReturnType<typeof documentToYDoc>;

const MARKDOWN = `---
title: Datei
id: datei-1
created: 2026-12-01
updated: 2026-12-01
---

# Wurzel

## Alpha
`;

const ENV = ["BLOOMMD_DIR", "BLOOMMD_STORAGE_MODE", "DATABASE_URL"] as const;
const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()!();
});

async function waitFor(condition: () => boolean, what: string, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await Bun.sleep(5);
  }
}

async function startFolder(markdown = MARKDOWN) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "bloommd-saved-node-")));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "datei.md");
  await writeFile(file, markdown);
  const previous = ENV.map((name) => process.env[name]);
  cleanups.push(() => ENV.forEach((name, i) => {
    if (previous[i] === undefined) delete process.env[name];
    else process.env[name] = previous[i];
  }));
  for (const name of ENV) delete process.env[name];
  process.env.BLOOMMD_DIR = dir;
  const config: SyncServerConfig = { baseDir: dir, port: 0, persistDebounceMs: 20, destroyDelayMs: 20 };
  const manager = createRoomManager(config);
  const { app, websocket } = createSyncServer(manager, config);
  const server = Bun.serve({ port: 0, fetch: app.fetch, websocket });
  cleanups.push(() => server.stop(true));
  return {
    dir,
    url: `${server.url.toString().replace(/^http/, "ws")}ws/datei.md`,
    file,
    room: () => manager.getRooms().get("datei.md"),
    /** The web app's save: the whole note with its node ids. */
    async save(doc: Doc, markdown = serializeForTransport(yDocToDocument(doc))) {
      const response = await PUT(new Request("http://localhost/api/mindmaps/datei.md", {
        method: "PUT",
        headers: { [DIRECT_CALL]: "1", "Content-Type": "application/json" },
        body: JSON.stringify({ markdown }),
      }), { params: Promise.resolve({ filename: "datei.md" }) });
      expect(response.status).toBe(200);
    },
    key: "datei.md",
    stored: () => readFile(file, "utf-8"),
  };
}

const SECRET = "test-sync-secret-with-32-characters!";

async function startCloud() {
  let version = 1;
  let document: MindMapDocument = parseFile("datei.md", MARKDOWN);
  const current = () => ({ ...document, storage: { mode: "database" as const, documentId: "doc-1", workspaceId: "ws-1", version } });
  const persistence: DocumentPersistence = {
    authorize: async () => "write",
    load: async () => current(),
    save: async (_descriptor, next) => {
      document = next;
      version++;
      return current();
    },
  };
  const config: SyncServerConfig = { baseDir: tmpdir(), port: 0, persistDebounceMs: 20, destroyDelayMs: 20, syncSecret: SECRET };
  const manager = createRoomManager(config, persistence);
  const { app, websocket } = createSyncServer(manager, config);
  const server = Bun.serve({ port: 0, fetch: app.fetch, websocket });
  cleanups.push(() => server.stop(true));
  const ticket = signSyncTicket({ userId: "user-1", workspaceId: "ws-1", documentId: "doc-1", filename: "datei.md", permission: "write", exp: Date.now() + 60_000 }, SECRET);
  return {
    url: `${server.url.toString().replace(/^http/, "ws")}ws/doc-1?ticket=${ticket}`,
    room: () => manager.getRooms().get("doc-1"),
    async save(doc: Doc) {
      document = parseFile("datei.md", serializeForTransport(yDocToDocument(doc)));
      version++;
    },
    key: "doc-1",
    stored: async () => serializeForTransport(current()),
  };
}
type Server = Pick<Awaited<ReturnType<typeof startFolder>>, "url" | "room" | "stored"> & { save(doc: Doc): Promise<void> };

function connect(url: string, doc: Doc, storage: ReturnType<typeof createMemoryOfflineStorage>) {
  const record = storage.records.get("datei");
  const provider = new SyncProvider({
    url,
    doc,
    lineageId: record?.lineageId,
    offline: { key: "datei", storage, device: "Test", base: record?.base ?? null, log: record?.log, logGone: record?.logGone },
  });
  cleanups.push(() => provider.destroy());
  provider.connect();
  return provider;
}

/** Connected once, then disconnected with the room gone. */
async function offlineClient(server: Server, nodes = 2) {
  const doc = new Y.Doc() as unknown as Doc;
  const storage = createMemoryOfflineStorage();
  const provider = connect(server.url, doc, storage);
  await waitFor(() => doc.getMap("nodes").size === nodes && provider.getStatus() === "connected", "the room state");
  await Bun.sleep(100);
  const lineageId = server.room()!.lineageId;
  provider.disconnect();
  await waitFor(() => !server.room(), "the room to close");
  return { doc, storage, provider, lineageId };
}

/** Connects again, with `reload` from the offline queue as after a page reload. */
async function reconnect(server: Server, client: Awaited<ReturnType<typeof offlineClient>>, reload = false) {
  // Let the queue reach the storage before the session ends.
  await Bun.sleep(600);
  client.provider.destroy();
  const doc = reload ? docFromRecord(client.storage.records.get("datei")!) as unknown as Doc : client.doc;
  const provider = connect(server.url, doc, client.storage);
  await waitFor(() => !!server.room() && provider.getStatus() === "connected", "the reconnect");
  await Bun.sleep(400);
  return doc;
}

const nodesOf = (doc: Doc) => [...yDocToDocument(doc).nodes.values()];
const titled = (doc: Doc, title: string) => nodesOf(doc).filter((node) => node.title === title);
const idOf = (doc: Doc, title: string) => titled(doc, title)[0]!.id;

function type(doc: Doc, id: string, text: string) {
  const contents = doc.getMap("nodeContents");
  let value = contents.get(id) as InstanceType<typeof Y.Text> | undefined;
  if (!value) contents.set(id, (value = new Y.Text()) as never);
  value.insert(value.length, text);
}

const nodesNamed = (doc: Doc, title: string) => nodesOf(doc).filter((node) => node.title === title || node.title.startsWith(`Konflikt: ${title} (`));

function cut(doc: Doc, id: string, length: number) {
  const value = doc.getMap("nodeContents").get(id) as InstanceType<typeof Y.Text>;
  value.delete(length, value.length - length);
}

function setStatus(doc: Doc, id: string, status: string) {
  (doc.getMap("nodes").get(id) as InstanceType<typeof Y.Map>).set("metadata", { kind: "task", status, due: "2026-12-31" });
}

/**
 * A adds the task "Rueckruf" offline and saves, B changes it live, A writes on (`mine`) and reconnects.
 * Returns every version of the node the room shows afterwards.
 */
async function twoPeople(server: Server, theirs: (doc: Doc, id: string) => void, { stays, mine = "" }: { stays: boolean; mine?: string }) {
  const a = await offlineClient(server);
  const id = yAddNode(a.doc, idOf(a.doc, "Wurzel"), "Rueckruf", "Frau X. Bitte bis Freitag.", undefined, { kind: "task", status: "open" });
  await server.save(a.doc);

  const b = new Y.Doc() as unknown as Doc;
  const provider = connect(server.url, b, createMemoryOfflineStorage());
  await waitFor(() => titled(b, "Rueckruf").length === 1 && provider.getStatus() === "connected", "B's room");
  theirs(b, idOf(b, "Rueckruf"));
  await Bun.sleep(400);
  if (!stays) {
    provider.destroy();
    await waitFor(() => !server.room(), "the room to close");
  }

  if (mine) type(a.doc, id, mine);
  yAddNode(a.doc, idOf(a.doc, "Wurzel"), "Danach");
  const doc = await reconnect(server, a);
  if (stays) await waitFor(() => titled(b, "Danach").length === 1, "A's changes on B");

  const room = server.room()!.yDoc as Doc;
  const stored = await server.stored();
  expect(titled(room, "Danach")).toHaveLength(1);
  expect(stored).toContain("Danach");
  for (const node of nodesNamed(room, "Rueckruf")) {
    expect(stored).toContain(node.content);
    expect(nodesNamed(doc, "Rueckruf").map((other) => other.content)).toContain(node.content);
  }
  return nodesNamed(room, "Rueckruf");
}

for (const [mode, start] of [["folder", startFolder], ["cloud", startCloud]] as const) {
  for (const stays of [false, true]) {
    describe(`a second person changes a node saved without sync, ${mode}, ${stays ? "stays connected" : "has left"} (#1286)`, () => {
      test("text of both sides", async () => {
        const versions = await twoPeople(await start(), (b, id) => type(b, id, " Text von B."), { stays, mine: " Wegen Rechnung." });
        expect(versions.map((node) => node.content.trim()).sort()).toEqual(["Frau X. Bitte bis Freitag. Text von B.", "Frau X. Bitte bis Freitag. Wegen Rechnung."]);
      }, 30000);

      test("a status set by B stays", async () => {
        const versions = await twoPeople(await start(), (b, id) => setStatus(b, id, "done"), { stays });
        const done = versions.filter((node) => node.metadata?.status === "done");
        expect(done).toHaveLength(1);
        expect(done[0]!.metadata!.due).toBe("2026-12-31");
      }, 30000);

      test("a text cut by B does not disappear", async () => {
        const versions = await twoPeople(await start(), (b, id) => cut(b, id, "Frau X.".length), { stays });
        expect(versions.map((node) => node.content.trim())).toContain("Frau X.");
      }, 30000);
    });
  }
}

test("cloud: a node nobody else changed stays one node (#1286)", async () => {
  const server = await startCloud();
  const a = await offlineClient(server);
  yAddNode(a.doc, idOf(a.doc, "Wurzel"), "Rueckruf", "Frau X.");
  await server.save(a.doc);
  const doc = await reconnect(server, a);
  expect(nodesNamed(server.room()!.yDoc as Doc, "Rueckruf")).toHaveLength(1);
  expect(nodesNamed(doc, "Rueckruf")).toHaveLength(1);
}, 30000);
