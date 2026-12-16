/**
 * Own cases: does the lock create new losses? Input at a fixed moment, after the lock was released
 * by the time limit or a dropped line, while the first sync is still to come.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { documentToYDoc, parseFile, signSyncTicket, yDocToDocument, yRenameNode } from "../../packages/core/src/index";
import { SyncProvider } from "../../packages/ui/src/sync/SyncProvider";
import { createMemoryOfflineStorage } from "../../packages/ui/src/sync/offline-queue";
import { createRoomManager } from "../../packages/sync/src/rooms";
import { createSyncServer } from "../../packages/sync/src/server";
import type { DocumentPersistence } from "../../packages/sync/src/persistence";
import type { SyncServerConfig } from "../../packages/sync/src/types";
import { whenEditable } from "./whenEditable";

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
const FOREIGN = MARKDOWN.replace("id=root", "id=fremd-wurzel").replace("id=alpha", "id=fremd-alpha").replace("id=beta", "id=fremd-beta");
const SECRET = "test-only-sync-secret-with-enough-length";
type Doc = ReturnType<typeof documentToYDoc>;

const cleanups: Array<() => void> = [];
afterEach(() => { while (cleanups.length > 0) cleanups.pop()!(); });

async function waitFor(condition: () => boolean, timeoutMs = 2500): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition() && Date.now() < deadline) await Bun.sleep(10);
}

function startServer() {
  let current = parseFile("erster-abgleich.md", MARKDOWN);
  const persistence: DocumentPersistence = {
    async authorize() { return "write"; },
    async load() { return { ...current, storage: { mode: "database", documentId: "doc-1", workspaceId: "ws-1", version: 1 } }; },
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
  const ticket = signSyncTicket({ userId: "user-1", workspaceId: "ws-1", documentId: "doc-1", filename: "erster-abgleich.md", permission: "write", exp: Date.now() + 60_000 }, SECRET);
  return {
    url: `${server.url.toString().replace(/^http/, "ws")}ws/doc-1?ticket=${encodeURIComponent(ticket)}`,
    doc: () => manager.getRooms().get("doc-1")?.yDoc as Doc | undefined,
  };
}

function titles(doc: Doc | undefined): string {
  if (!doc) return "";
  const { nodes, rootId } = yDocToDocument(doc);
  return [rootId, ...(nodes.get(rootId)?.children ?? [])].map((id) => nodes.get(id)?.title).join("|");
}

function renameAlpha(doc: Doc, title: string) {
  const { nodes, rootId } = yDocToDocument(doc);
  yRenameNode(doc, nodes.get(rootId)!.children.find((id) => nodes.get(id)!.title.startsWith("Alpha"))!, title);
}

function open(url: string, markdown: string, clientID: number, queue: boolean, latency: number, lockMs: number, before?: (doc: Doc) => void) {
  const Doc = documentToYDoc(parseFile("erster-abgleich.md", MARKDOWN)).constructor as new () => Doc;
  const doc = new Doc();
  doc.clientID = clientID;
  documentToYDoc(parseFile("erster-abgleich.md", markdown), doc);
  before?.(doc);
  const failures: string[] = [];
  const provider = new SyncProvider({
    url, doc, inputLockTimeoutMs: lockMs, resyncIntervalMs: 150, connectionTimeoutMs: 10_000, reconnectBaseDelayMs: 20, maxReconnectAttempts: 6,
    ...(queue ? { offline: { key: "k", storage: createMemoryOfflineStorage(), device: "Laptop", base: null } } : {}),
    onFailure: (failure: { kind: string }) => failures.push(failure.kind),
  } as ConstructorParameters<typeof SyncProvider>[0]);
  cleanups.push(() => provider.destroy());
  provider.connect();
  const ws = () => (provider as unknown as { ws: WebSocket | null }).ws;
  const first = ws()!;
  if (latency) {
    const hook = setInterval(() => {
      if (!first.onmessage) return;
      clearInterval(hook);
      const receive = first.onmessage.bind(first);
      first.onmessage = (event: MessageEvent) => { setTimeout(() => ws() === first && receive(event), latency); };
    }, 1);
    cleanups.push(() => clearInterval(hook));
  }
  return { doc, provider, failures, ws };
}

async function expectBoth(server: ReturnType<typeof startServer>, device: ReturnType<typeof open>, alpha: string) {
  const wanted = `Wurzel|${alpha}|Beta`;
  await waitFor(() => titles(server.doc()) === wanted && titles(device.doc) === wanted);
  await Bun.sleep(150);
  expect({ failures: device.failures, room: titles(server.doc()), device: titles(device.doc) }).toEqual({ failures: [], room: wanted, device: wanted });
}

for (const [ids, markdown] of [["same ids", MARKDOWN], ["foreign ids", FOREIGN]] as const) {
  for (const [winner, clientID] of [["room", 1], ["device", 0xfffffffe]] as const) {
    for (const queue of [false, true]) {
      const label = `${ids}, ${winner} wins, ${queue ? "with" : "without"} offline queue`;
      describe(label, () => {
        test(`time limit passes, then typing, then the first sync arrives late: ${label}`, async () => {
          const server = startServer();
          const device = open(server.url, markdown, clientID, queue, 250, 60);
          let typed = "Alpha";
          await Bun.sleep(100);
          for (const key of "abcdefghij") {
            whenEditable(device.provider, () => renameAlpha(device.doc, (typed += key)));
            await Bun.sleep(60);
          }
          await expectBoth(server, device, "Alphaabcdefghij");
        }, 20_000);

        test(`line drops before the first answer, then typing, then reconnect: ${label}`, async () => {
          const server = startServer();
          const device = open(server.url, markdown, clientID, queue, 250, 3000);
          await waitFor(() => device.provider.getStatus() === "connected");
          device.ws()!.close();
          await Bun.sleep(2);
          whenEditable(device.provider, () => renameAlpha(device.doc, "Alpha getippt"));
          await expectBoth(server, device, "Alpha getippt");
        }, 20_000);

        test(`edit before the provider exists (ticket fetch), lock cannot cover it: ${label}`, async () => {
          const server = startServer();
          const device = open(server.url, markdown, clientID, queue, 0, 3000, (doc) => renameAlpha(doc, "Alpha früh"));
          await expectBoth(server, device, "Alpha früh");
        }, 20_000);
      });
    }
  }
}

// Released "synced", then typed at once or 200 ms later, and the line drops before the edit leaves.
for (const [ids, markdown] of [["same ids", MARKDOWN], ["foreign ids", FOREIGN]] as const) {
  for (const [winner, clientID] of [["room", 1], ["device", 0xfffffffe]] as const) {
    for (const queue of [false, true]) {
      for (const delay of [0, 200]) {
        const label = `${delay} ms after the first sync, ${ids}, ${winner} wins, ${queue ? "with" : "without"} offline queue`;
        test(`edit never leaves, the line drops, typed ${label}`, async () => {
          const server = startServer();
          const device = open(server.url, markdown, clientID, queue, 0, 3000);
          const ws = device.ws()!;
          const receive = ws.onmessage!.bind(ws);
          let typed = false;
          const type = () => {
            // A dead line carries nothing in either direction (as in the cases of PR #1073).
            ws.send = () => {};
            ws.onmessage = () => {};
            renameAlpha(device.doc, "Alpha getippt");
            setTimeout(() => ws.close(), 0);
          };
          ws.onmessage = (event: MessageEvent) => {
            receive(event);
            if (typed || !(device.provider as unknown as { acked: boolean }).acked) return;
            typed = true;
            if (delay) setTimeout(type, delay);
            else queueMicrotask(type);
          };
          await expectBoth(server, device, "Alpha getippt");
          expect(typed).toBe(true);
        }, 20_000);
      }
    }
  }
}
