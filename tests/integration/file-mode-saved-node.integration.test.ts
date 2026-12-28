/**
 * Folder mode (#1286): a note is saved over the API while sync is disconnected. The file holds no node
 * ids, so the room rebuilt from it used to name the new nodes differently and they appeared twice.
 * In doubt both nodes stay: no case here may end with fewer nodes than there are tasks.
 *
 * Real `SyncProvider`, real sync server over WebSocket, real PUT handler on the same folder.
 */
import { afterEach, describe, expect, mock, test } from "bun:test";
import { readdir, readFile, rm, writeFile, mkdtemp, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseFile, serializeForTransport, yAddNode, yDocToDocument, type documentToYDoc } from "../../packages/core/src/index";
import { SyncProvider } from "../../packages/ui/src/sync/SyncProvider";
import { createMemoryOfflineStorage, docFromRecord } from "../../packages/ui/src/sync/offline-queue";
import { createRoomManager } from "../../packages/sync/src/rooms";
import { createSyncServer } from "../../packages/sync/src/server";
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

async function startServer(markdown = MARKDOWN) {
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
    sidecars: () => readdir(join(dir, ".bloommd", "saved-node-ids")).catch(() => [] as string[]),
  };
}
type Server = Awaited<ReturnType<typeof startServer>>;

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
const inFile = async (server: Server, title: string) => (await readFile(server.file, "utf-8")).match(new RegExp(`^#+ ${title}\\b`, "gm"))?.length ?? 0;

function type(doc: Doc, id: string, text: string) {
  const contents = doc.getMap("nodeContents");
  let value = contents.get(id) as InstanceType<typeof Y.Text> | undefined;
  if (!value) contents.set(id, (value = new Y.Text()) as never);
  value.insert(value.length, text);
}

/** Every node once, in the room, on the device and in the file. */
async function expectOnce(server: Server, doc: Doc, ...titles: string[]) {
  for (const title of titles) {
    expect(titled(server.room()!.yDoc as Doc, title)).toHaveLength(1);
    expect(titled(doc, title)).toHaveLength(1);
    expect(await inFile(server, title)).toBe(1);
  }
}

describe("a node saved without sync appears once after reconnecting (#1286)", () => {
  for (const reload of [false, true]) {
    test(`add, save, keep writing, reconnect${reload ? " after a reload" : ""}`, async () => {
      const server = await startServer();
      const a = await offlineClient(server);
      const parent = yAddNode(a.doc, idOf(a.doc, "Wurzel"), "Rueckruf");
      type(a.doc, parent, "Frau X.");
      yAddNode(a.doc, parent, "Termin");
      await server.save(a.doc);
      // (a) The same id now holds different text in the file and on the device.
      type(a.doc, parent, " Wegen Rechnung.");
      yAddNode(a.doc, idOf(a.doc, "Wurzel"), "Danach");
      const doc = await reconnect(server, a, reload);
      // (b) The device's history is foreign to the room built from the file.
      expect(server.room()!.lineageId).not.toBe(a.lineageId);
      await expectOnce(server, doc, "Wurzel", "Alpha", "Rueckruf", "Termin", "Danach");
      expect(titled(server.room()!.yDoc as Doc, "Rueckruf")[0]!.content).toBe("Frau X. Wegen Rechnung.");
      expect(await readFile(server.file, "utf-8")).toContain("Frau X. Wegen Rechnung.");
    }, 30000);
  }
});

describe("in doubt both nodes stay (#1286)", () => {
  test("(a) the same id with another text from another device: no text is lost", async () => {
    const server = await startServer();
    const a = await offlineClient(server);
    const id = yAddNode(a.doc, idOf(a.doc, "Wurzel"), "Rueckruf");
    type(a.doc, id, "Text von A.");
    await server.save(a.doc);
    // A second device saves the node under the same id with another text, while A writes on.
    const other = serializeForTransport(yDocToDocument(a.doc)).replace("Text von A.", "Text von B.");
    await server.save(a.doc, other);
    type(a.doc, id, " Mehr von A.");
    await reconnect(server, a);
    const file = await readFile(server.file, "utf-8");
    expect(file).toContain("Text von B.");
    expect(file).toContain("Text von A. Mehr von A.");
  }, 30000);

  test("a second person without ids (file, editor, agent)", async () => {
    const server = await startServer();
    const a = await offlineClient(server);
    await writeFile(server.file, `${MARKDOWN}\n## Rueckruf\n\n### Notiz von B\n`);
    type(a.doc, yAddNode(a.doc, idOf(a.doc, "Wurzel"), "Rueckruf"), "Frau X.");
    await reconnect(server, a);
    expect(await inFile(server, "Rueckruf")).toBe(2);
    expect(await inFile(server, "Notiz von B")).toBe(1);
  }, 30000);

  for (const [label, withIds] of [["without ids", false], ["with their own ids", true]] as const) {
    test(`a second person saves the same task over the API ${label}`, async () => {
      const server = await startServer();
      const a = await offlineClient(server);
      const b = await offlineClient(server);
      yAddNode(b.doc, idOf(b.doc, "Wurzel"), "Rueckruf");
      await server.save(b.doc, withIds ? undefined : serializeForTransport(yDocToDocument(b.doc)).replace(/ <!-- bloommd:id=[^ ]+ -->/g, ""));
      expect(await server.sidecars()).toHaveLength(withIds ? 1 : 0);
      yAddNode(a.doc, idOf(a.doc, "Wurzel"), "Rueckruf");
      await reconnect(server, a);
      expect(titled(server.room()!.yDoc as Doc, "Rueckruf")).toHaveLength(2);
      expect(await inFile(server, "Rueckruf")).toBe(2);
    }, 30000);
  }

  test("relations with the same label and another target keep both targets", async () => {
    const server = await startServer(`${MARKDOWN}\n## Beta\n`);
    const a = await offlineClient(server, 3);
    const add = (title: string, target: string) =>
      yAddNode(a.doc, idOf(a.doc, "Wurzel"), title, undefined, undefined, { kind: "topic", relations: [{ target: idOf(a.doc, target), label: "braucht" }] });
    add("Eins", "Alpha");
    await server.save(a.doc);
    add("Zwei", "Beta");
    await reconnect(server, a);
    const room = yDocToDocument(server.room()!.yDoc as Doc);
    for (const [title, target] of [["Eins", "Alpha"], ["Zwei", "Beta"]]) {
      const nodes = [...room.nodes.values()].filter((node) => node.title === title);
      expect(nodes).toHaveLength(1);
      expect(room.nodes.get(nodes[0]!.metadata!.relations![0]!.target)?.title).toBe(target!);
    }
  }, 30000);

  test("the same node with another relation target on each side keeps both targets", async () => {
    const server = await startServer(`${MARKDOWN}\n## Beta\n`);
    const a = await offlineClient(server, 3);
    const [alpha, beta] = [idOf(a.doc, "Alpha"), idOf(a.doc, "Beta")];
    yAddNode(a.doc, idOf(a.doc, "Wurzel"), "Eins", undefined, undefined, { kind: "topic", relations: [{ target: alpha, label: "braucht" }] });
    await server.save(a.doc, serializeForTransport(yDocToDocument(a.doc)).replace(`"target":"${alpha}"`, `"target":"${beta}"`));
    await reconnect(server, a);
    const eins = titled(server.room()!.yDoc as Doc, "Eins");
    expect(eins).toHaveLength(1);
    expect(eins[0]!.metadata!.relations!.map((relation) => relation.target).sort()).toEqual([alpha, beta].sort());
  }, 30000);

  // (c) Without a usable side file the room is built as before: the node is doubled, never dropped.
  for (const [label, damage] of [
    ["missing", async (file: string) => rm(file)],
    ["damaged", async (file: string) => writeFile(file, "{\"revision\":")],
    ["of another content", async (file: string) => writeFile(file, (await readFile(file, "utf-8")).replace(/"revision":"[0-9a-f]+"/, "\"revision\":\"0000000000000000\""))],
  ] as const) {
    test(`(c) a ${label} side file leaves both nodes`, async () => {
      const server = await startServer();
      const a = await offlineClient(server);
      type(a.doc, yAddNode(a.doc, idOf(a.doc, "Wurzel"), "Rueckruf"), "Frau X.");
      await server.save(a.doc);
      const [name] = await server.sidecars();
      await damage(join(server.dir, ".bloommd", "saved-node-ids", name!));
      const doc = await reconnect(server, a);
      expect(titled(doc, "Rueckruf")).toHaveLength(2);
      expect(await inFile(server, "Rueckruf")).toBe(2);
    }, 30000);
  }
});
