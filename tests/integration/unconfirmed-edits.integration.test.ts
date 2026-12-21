/**
 * Unconfirmed edits stay until the room shows them (#861).
 *
 * Real `SyncProvider`, real sync server in this process, database mode. Latency and line drops are
 * simulated at the client socket; message order is kept.
 *
 * Cases that #861 does not solve yet are listed in `open-861-cases.ts` and skipped here; run them
 * with `BLOOMMD_861_OPEN=1`.
 */
import { afterEach, describe, expect } from "bun:test";
import { guardOpenCases, openCases } from "./open-861-cases";
import {
  documentToYDoc,
  listConflictCopies,
  parseFile,
  signSyncTicket,
  yDocToDocument,
  yRenameNode,
} from "../../packages/core/src/index";
import { SyncProvider } from "../../packages/ui/src/sync/SyncProvider";
import { createMemoryOfflineStorage, docFromRecord } from "../../packages/ui/src/sync/offline-queue";
import { createRoomManager } from "../../packages/sync/src/rooms";
import { createSyncServer } from "../../packages/sync/src/server";
import type { DocumentPersistence } from "../../packages/sync/src/persistence";
import type { SyncServerConfig } from "../../packages/sync/src/types";

const { test, registered: registeredOpenCases } = openCases("unconfirmed-edits");
const MARKDOWN = `---
title: Erster Abgleich
id: erster-abgleich-1
created: 2026-12-01
updated: 2026-12-01
---

# Wurzel <!-- bloommd:id=root -->

## Alpha <!-- bloommd:id=alpha -->

## Beta <!-- bloommd:id=beta -->
`;
const FOREIGN_MARKDOWN = MARKDOWN
  .replace("bloommd:id=root", "bloommd:id=fremd-wurzel")
  .replace("bloommd:id=alpha", "bloommd:id=fremd-alpha")
  .replace("bloommd:id=beta", "bloommd:id=fremd-beta");
const ID_SETS = [["same ids", MARKDOWN], ["foreign ids", FOREIGN_MARKDOWN]] as const;
const WINNERS = [["room", 1], ["device", 0xfffffffe]] as const;
const SECRET = "test-only-sync-secret-with-enough-length";

type Doc = ReturnType<typeof documentToYDoc>;

const cleanups: Array<() => void> = [];
const cleanup = () => {
  while (cleanups.length > 0) cleanups.pop()!();
};
afterEach(cleanup);

async function waitFor(condition: () => boolean, timeoutMs = 4000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) return false;
    await Bun.sleep(10);
  }
  return true;
}

function startDatabaseServer() {
  let current = parseFile("erster-abgleich.md", MARKDOWN);
  const persistence: DocumentPersistence = {
    async authorize() {
      return "write";
    },
    async load() {
      return { ...current, storage: { mode: "database", documentId: "doc-1", workspaceId: "ws-1", version: 1 } };
    },
    async save(_descriptor, document) {
      current = document;
      return { ...document, storage: { mode: "database", documentId: "doc-1", workspaceId: "ws-1", version: 2 } };
    },
  };
  const config: SyncServerConfig = { baseDir: "/nonexistent", port: 0, persistDebounceMs: 20, destroyDelayMs: 60_000, syncSecret: SECRET };
  const manager = createRoomManager(config, persistence);
  const { app, websocket } = createSyncServer(manager, config);
  const server = Bun.serve({ port: 0, fetch: app.fetch, websocket });
  cleanups.push(() => server.stop(true));
  const base = server.url.toString().replace(/^http/, "ws").replace(/\/$/, "");
  const ticket = signSyncTicket(
    { userId: "user-1", workspaceId: "ws-1", documentId: "doc-1", filename: "erster-abgleich.md", permission: "write", exp: Date.now() + 60_000 },
    SECRET,
  );
  let last: Doc | undefined;
  return {
    url: `${base}/ws/doc-1?ticket=${encodeURIComponent(ticket)}`,
    doc: () => (last = (manager.getRooms().get("doc-1")?.yDoc as Doc | undefined) ?? last)!,
  };
}

/** The titles a person sees: the tree from the root, in order. */
function shown(doc: Doc | undefined): string {
  if (!doc) return "";
  const { nodes, rootId } = yDocToDocument(doc);
  const out: string[] = [];
  const seen = new Set<string>();
  const visit = (id: string) => {
    const node = nodes.get(id);
    if (!node || seen.has(id)) return;
    seen.add(id);
    out.push(node.title);
    node.children.forEach(visit);
  };
  visit(rootId);
  return out.join("|");
}

function idOf(doc: Doc, prefix: string): string {
  const { nodes, rootId } = yDocToDocument(doc);
  return nodes.get(rootId)!.children.find((child) => nodes.get(child)?.title.startsWith(prefix))!;
}

const rename = (doc: Doc, prefix: string, title: string) => yRenameNode(doc, idOf(doc, prefix), title);

/** The root of the repository does not resolve `yjs`; the constructor of any document is `Y.Doc`. */
const emptyDoc = () => new (documentToYDoc(parseFile("erster-abgleich.md", MARKDOWN)).constructor as new () => Doc)();

interface Line {
  /** Return false to lose this frame and everything after it, then close the socket. */
  send?: (bytes: Uint8Array) => boolean;
  /** True loses incoming frames: the line still delivers, but no answer comes back. */
  deaf?: () => boolean;
  latency?: number;
}

interface DeviceOptions extends Line {
  markdown?: string;
  clientID?: number;
  storage?: ReturnType<typeof createMemoryOfflineStorage> | null;
  doc?: Doc;
  base?: Uint8Array | null;
}

function openDevice(url: string, options: DeviceOptions = {}) {
  let doc = options.doc;
  if (!doc) {
    doc = emptyDoc();
    if (options.clientID) doc.clientID = options.clientID;
    documentToYDoc(parseFile("erster-abgleich.md", options.markdown ?? MARKDOWN), doc);
  }
  const failures: string[] = [];
  const hooked = new WeakSet<WebSocket>();
  const provider = new SyncProvider({
    url,
    doc,
    resyncIntervalMs: 150,
    connectionTimeoutMs: 10_000,
    reconnectBaseDelayMs: 20,
    maxReconnectAttempts: 6,
    ...(options.storage ? { offline: { key: "k", storage: options.storage, device: "Laptop", base: options.base ?? null } } : {}),
    onFailure: (failure) => failures.push(failure.kind),
  });
  const socket = () => (provider as unknown as { ws: WebSocket | null }).ws;
  const hook = () => {
    const ws = socket();
    if (!ws || hooked.has(ws) || !ws.onmessage) return;
    hooked.add(ws);
    let dead = false;
    const send = ws.send.bind(ws);
    const latency = options.latency ?? 0;
    ws.send = (data: Parameters<WebSocket["send"]>[0]) => {
      if (dead) return;
      if (options.send?.(data as Uint8Array) === false) {
        dead = true;
        setTimeout(() => ws.close(), 5);
        return;
      }
      if (latency) setTimeout(() => ws.readyState === 1 && send(data), latency);
      else send(data);
    };
    const receive = ws.onmessage.bind(ws);
    ws.onmessage = (event: MessageEvent) => {
      const handle = () => {
        if (!dead && !options.deaf?.() && socket() === ws) receive(event);
      };
      if (latency) setTimeout(handle, latency);
      else handle();
    };
  };
  cleanups.push(() => provider.destroy());
  provider.connect();
  hook();
  const hooking = setInterval(hook, 1);
  cleanups.push(() => clearInterval(hooking));
  const acked = () => (provider as unknown as { acked: boolean }).acked;
  return { doc, provider, failures, acked };
}

describe("typing into a title during the first sync loses no character", () => {
  for (const [ids, markdown] of ID_SETS) {
    for (const [winner, clientID] of WINNERS) {
      for (const queue of [false, true]) {
        test(`${ids}, ${winner} wins, ${queue ? "with" : "without"} offline queue`, async () => {
          for (const [latency, every] of [[20, 7], [60, 15]] as const) {
            const server = startDatabaseServer();
            const device = openDevice(server.url, { markdown, clientID, latency, storage: queue ? createMemoryOfflineStorage() : null });
            await waitFor(() => device.provider.getStatus() === "connected");
            let typed = "";
            for (let i = 0; i < 30; i += 1) {
              const id = idOf(device.doc, "Alpha");
              const title = yDocToDocument(device.doc).nodes.get(id)!.title;
              const key = String.fromCharCode(97 + (i % 26));
              typed += key;
              yRenameNode(device.doc, id, title + key);
              await Bun.sleep(every);
            }
            const wanted = `Wurzel|Alpha${typed}|Beta`;
            await waitFor(() => device.acked() && shown(server.doc()) === wanted && shown(device.doc) === wanted, 2500);
            await Bun.sleep(100 + latency * 4);
            expect({ latency, failures: device.failures, room: shown(server.doc()), device: shown(device.doc) })
              .toEqual({ latency, failures: [], room: wanted, device: wanted });
            cleanup();
          }
        }, 30_000);
      }
    }
  }
});

/** Frame types of the client: 0 sync, 1 presence, 2 device label, 3 offline state. */
const isUpdate = (bytes: Uint8Array) => bytes[0] === 3 || (bytes[0] === 0 && bytes[1] !== 0);

describe("an edit sent into a dying connection is sent again", () => {
  for (const [ids, markdown] of ID_SETS) {
    for (const [winner, clientID] of WINNERS) {
      for (const queue of [false, true]) {
        test(`after the first sync, ${ids}, ${winner} wins, ${queue ? "with" : "without"} offline queue`, async () => {
          const server = startDatabaseServer();
          let armed = false;
          let dropped = false;
          const device = openDevice(server.url, {
            markdown,
            clientID,
            storage: queue ? createMemoryOfflineStorage() : null,
            send: (bytes) => {
              if (!armed || dropped || !isUpdate(bytes)) return true;
              dropped = true;
              return false;
            },
          });
          await waitFor(() => device.provider.getStatus() === "connected" && device.acked());
          await Bun.sleep(100);
          armed = true;
          rename(device.doc, "Alpha", "Alpha umbenannt");
          const wanted = "Wurzel|Alpha umbenannt|Beta";
          await waitFor(() => dropped && device.acked() && shown(server.doc()) === wanted && shown(device.doc) === wanted, 2500);
          await Bun.sleep(100);
          expect({ dropped, failures: device.failures, room: shown(server.doc()), device: shown(device.doc) })
            .toEqual({ dropped: true, failures: [], room: wanted, device: wanted });
        }, 20_000);
      }
    }
  }
});

describe("another device changed the note while this one was cut off", () => {
  for (const [ids, markdown] of ID_SETS) {
    for (const [winner, clientID] of WINNERS) {
      test(`both edits are in the room, ${ids}, ${winner} wins, with offline queue`, async () => {
        const server = startDatabaseServer();
        let armed = false;
        let dropped = false;
        const device = openDevice(server.url, {
          markdown,
          clientID,
          storage: createMemoryOfflineStorage(),
          send: (bytes) => {
            if (!armed || dropped || !isUpdate(bytes)) return true;
            dropped = true;
            return false;
          },
        });
        await waitFor(() => device.provider.getStatus() === "connected" && device.acked());
        const other = openDevice(server.url, {});
        await waitFor(() => other.provider.getStatus() === "connected" && other.acked());
        await Bun.sleep(100);
        armed = true;
        rename(device.doc, "Alpha", "Alpha umbenannt");
        rename(other.doc, "Beta", "Beta im Raum");
        const wanted = "Wurzel|Alpha umbenannt|Beta im Raum";
        await waitFor(() => dropped && shown(server.doc()) === wanted && shown(device.doc) === wanted && shown(other.doc) === wanted, 2500);
        await Bun.sleep(100);
        expect({ dropped, failures: device.failures, room: shown(server.doc()), device: shown(device.doc), other: shown(other.doc) })
          .toEqual({ dropped: true, failures: [], room: wanted, device: wanted, other: wanted });
      }, 20_000);

      test(`the same node: one text stays, the other becomes a conflict copy, ${ids}, ${winner} wins`, async () => {
        const server = startDatabaseServer();
        let armed = false;
        let dropped = false;
        const device = openDevice(server.url, {
          markdown,
          clientID,
          storage: createMemoryOfflineStorage(),
          send: (bytes) => {
            if (!armed || dropped || !isUpdate(bytes)) return true;
            dropped = true;
            return false;
          },
        });
        await waitFor(() => device.provider.getStatus() === "connected" && device.acked());
        const other = openDevice(server.url, {});
        await waitFor(() => other.provider.getStatus() === "connected" && other.acked());
        await Bun.sleep(100);
        armed = true;
        rename(device.doc, "Alpha", "Alpha hier");
        rename(other.doc, "Alpha", "Alpha dort");
        const both = () => shown(server.doc()).includes("Alpha hier") && shown(server.doc()).includes("Alpha dort") && shown(device.doc) === shown(server.doc());
        await waitFor(() => dropped && both(), 2500);
        await Bun.sleep(100);
        expect(dropped).toBe(true);
        expect(device.failures).toEqual([]);
        expect(both()).toBe(true);
        expect(listConflictCopies(yDocToDocument(server.doc())).length).toBe(1);
      }, 20_000);
    }
  }
});

describe("a reload between a lost send and the next connection", () => {
  for (const [ids, markdown] of ID_SETS) {
    for (const [winner, clientID] of WINNERS) {
      test(`the stored edit arrives, ${ids}, ${winner} wins`, async () => {
        const server = startDatabaseServer();
        const storage = createMemoryOfflineStorage();
        let armed = false;
        let dead = false;
        const first = openDevice(server.url, {
          markdown,
          clientID,
          storage,
          send: (bytes) => {
            if (armed && isUpdate(bytes)) dead = true;
            return !dead;
          },
        });
        await waitFor(() => first.provider.getStatus() === "connected" && first.acked());
        await Bun.sleep(100);
        armed = true;
        rename(first.doc, "Alpha", "Alpha umbenannt");
        await Bun.sleep(150);
        first.provider.destroy();
        await Bun.sleep(100);
        const record = (await storage.load("k"))!;
        const stored = docFromRecord(record);
        expect(shown(stored)).toBe("Wurzel|Alpha umbenannt|Beta");
        const second = openDevice(server.url, { doc: stored, base: record.base, storage });
        const wanted = "Wurzel|Alpha umbenannt|Beta";
        await waitFor(() => shown(server.doc()) === wanted && shown(second.doc) === wanted, 2500);
        await Bun.sleep(100);
        expect({ failures: second.failures, room: shown(server.doc()), device: shown(second.doc) })
          .toEqual({ failures: [], room: wanted, device: wanted });
      }, 20_000);
    }
  }
});

describe("an edit arrived but its answer was lost", () => {
  for (const [ids, markdown] of ID_SETS) {
    for (const [winner, clientID] of WINNERS) {
      test(`the later change of another device stays, without a conflict copy, ${ids}, ${winner} wins`, async () => {
        const server = startDatabaseServer();
        let deaf = false;
        const device = openDevice(server.url, { markdown, clientID, storage: createMemoryOfflineStorage(), deaf: () => deaf });
        await waitFor(() => device.provider.getStatus() === "connected" && device.acked());
        const other = openDevice(server.url, {});
        await waitFor(() => other.provider.getStatus() === "connected" && other.acked());
        await Bun.sleep(100);
        deaf = true;
        rename(device.doc, "Alpha", "Alpha eins");
        await waitFor(() => shown(other.doc) === "Wurzel|Alpha eins|Beta");
        rename(other.doc, "Alpha", "Alpha zwei");
        const wanted = "Wurzel|Alpha zwei|Beta";
        await waitFor(() => shown(server.doc()) === wanted);
        (device.provider as unknown as { ws: WebSocket }).ws.close();
        deaf = false;
        await waitFor(() => device.acked() && shown(device.doc) === wanted, 2500);
        await Bun.sleep(150);
        expect({ failures: device.failures, room: shown(server.doc()), device: shown(device.doc) })
          .toEqual({ failures: [], room: wanted, device: wanted });
      }, 20_000);
    }
  }
});

describe("foreign node ids: no title is ever emptied", () => {
  for (const [winner, clientID] of WINNERS) {
    for (const queue of [false, true]) {
      test(`${winner} wins, ${queue ? "with" : "without"} offline queue`, async () => {
        for (const k of [1, 2]) {
          const server = startDatabaseServer();
          const emptied: string[] = [];
          const device = openDevice(server.url, { markdown: FOREIGN_MARKDOWN, clientID, storage: queue ? createMemoryOfflineStorage() : null });
          const ws = (device.provider as unknown as { ws: WebSocket }).ws;
          let count = 0;
          const timer = setInterval(() => {
            for (const [who, doc] of [["room", server.doc()], ["device", device.doc]] as const) {
              if (doc && shown(doc).split("|").includes("")) emptied.push(who);
            }
          }, 1);
          cleanups.push(() => clearInterval(timer));
          await waitFor(() => Boolean(ws.onmessage));
          const receive = ws.onmessage!.bind(ws);
          ws.onmessage = (event: MessageEvent) => {
            receive(event);
            if (new Uint8Array(event.data as ArrayBuffer)[0] !== 0 || ++count !== k) return;
            rename(device.doc, "Alpha", "Alpha umbenannt");
            queueMicrotask(() => rename(device.doc, "Beta", "Beta umbenannt"));
          };
          const wanted = "Wurzel|Alpha umbenannt|Beta umbenannt";
          await waitFor(() => device.acked() && shown(server.doc()) === wanted && shown(device.doc) === wanted, 2500);
          await Bun.sleep(150);
          expect({ k, emptied: [...new Set(emptied)], failures: device.failures, room: shown(server.doc()), device: shown(device.doc) })
            .toEqual({ k, emptied: [], failures: [], room: wanted, device: wanted });
          cleanup();
        }
      }, 30_000);
    }
  }
});

guardOpenCases("unconfirmed-edits", registeredOpenCases);
