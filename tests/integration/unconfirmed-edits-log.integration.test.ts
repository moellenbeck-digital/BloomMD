/**
 * Unconfirmed edits and the change log: the four cases in which resending was worse than `main` (#861).
 *
 * 1. The edit arrived, the answer was lost, the device took the edit back offline.
 * 2. The same, but the device kept typing in the same node.
 * 3. A very big note: the reconcile after a lost answer must not end in a reconnect loop.
 * 4. The server loaded the room again without its history while another device changed the note.
 *
 * Real `SyncProvider` with its offline queue, real sync server in this process, database mode.
 * "with history" is a device that names the room's history (`lineageId`, as the app does for cloud
 * notes) and so keeps a change log; "without" is a device that does not (file mode, Obsidian).
 * The room is opened by a second device that stays connected, because a room without clients is
 * closed and gets a new history id (except in case 4, which closes it on purpose).
 */
import { afterEach, describe, expect, test } from "bun:test";
import {
  documentToYDoc,
  listConflictCopies,
  parseFile,
  signSyncTicket,
  yDeleteNode,
  yDocToDocument,
  yRenameNode,
} from "../../packages/core/src/index";
import { SyncProvider } from "../../packages/ui/src/sync/SyncProvider";
import { createMemoryOfflineStorage } from "../../packages/ui/src/sync/offline-queue";
import { createRoomManager } from "../../packages/sync/src/rooms";
import { createSyncServer } from "../../packages/sync/src/server";
import type { DocumentPersistence } from "../../packages/sync/src/persistence";
import type { SyncServerConfig } from "../../packages/sync/src/types";

const MARKDOWN = `---
title: Unbestaetigt
id: unbestaetigt-1
created: 2026-12-01
updated: 2026-12-01
---

# Wurzel <!-- bloommd:id=root -->

## Alpha <!-- bloommd:id=alpha -->

## Beta <!-- bloommd:id=beta -->
`;
const SECRET = "test-only-sync-secret-with-enough-length";

// The root of the repository does not resolve `yjs`; the constructor of any document is `Y.Doc`.
type YDoc = ReturnType<typeof documentToYDoc>;
const NewDoc = documentToYDoc(parseFile("u.md", MARKDOWN)).constructor as new () => YDoc;

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!();
});

async function waitFor(condition: () => boolean, what: string, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await Bun.sleep(10);
  }
}

function startDatabaseServer(markdown: string = MARKDOWN) {
  let stored = parseFile("u.md", markdown);
  const persistence: DocumentPersistence = {
    async authorize() {
      return "write";
    },
    async load() {
      return { ...stored, storage: { mode: "database", documentId: "doc-1", workspaceId: "ws-1", version: 1 } };
    },
    async save(_descriptor, document) {
      stored = document;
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
    { userId: "user-1", workspaceId: "ws-1", documentId: "doc-1", filename: "u.md", permission: "write", exp: Date.now() + 60_000 },
    SECRET,
  );
  const room = () => manager.getRooms().get("doc-1");
  const nodes = () => {
    const current = room();
    return current ? yDocToDocument(current.yDoc).nodes : undefined;
  };
  return {
    url: `${base}/ws/doc-1?ticket=${encodeURIComponent(ticket)}`,
    room,
    title: (id: string) => nodes()?.get(id)?.title,
    has: (id: string) => nodes()?.has(id) ?? false,
    copies: () => {
      const current = room();
      return current ? listConflictCopies(yDocToDocument(current.yDoc)).map((copy) => copy.title) : [];
    },
    /** What the last save wrote, for a room that was closed and is loaded again. */
    saved: () => stored,
  };
}
type Server = ReturnType<typeof startDatabaseServer>;

/** Another device holds the room open. */
async function openRoom(server: Server, doc: YDoc = documentToYDoc(parseFile("u.md", MARKDOWN))) {
  const holder = new SyncProvider({ url: server.url, doc, resyncIntervalMs: 150, maxReconnectAttempts: 0 });
  cleanups.push(() => holder.destroy());
  holder.connect();
  await waitFor(() => holder.getStatus() === "connected" && server.room() !== undefined, "the room");
  return { holder, doc };
}

const titleOf = (doc: YDoc, id: string) => yDocToDocument(doc).nodes.get(id)?.title;

interface Device {
  doc: YDoc;
  provider: SyncProvider;
  failures: string[];
  statuses: string[];
  /** While true nothing the server sends is read: the edit arrives, its answer does not. */
  deaf: { on: boolean };
  /** While true nothing the device sends leaves it: the edit never arrives. */
  mute: { on: boolean };
}

/**
 * A device that takes the room's history (as the app does with the state the sync server hands
 * out) and connects with an offline queue. `withHistory` names the room's history as well.
 */
async function openDevice(server: Server, withHistory: boolean, withoutCapabilities = false): Promise<Device> {
  const room = server.room()!;
  const doc = new NewDoc();
  const taking = new SyncProvider({ url: server.url, doc, resyncIntervalMs: 150, maxReconnectAttempts: 0 });
  taking.connect();
  await waitFor(() => titleOf(doc, "alpha") !== undefined, "the room's state on the device");
  taking.destroy();
  const failures: string[] = [];
  const statuses: string[] = [];
  const deaf = { on: false };
  const mute = { on: false };
  const provider = new SyncProvider({
    url: server.url,
    doc,
    ...(withHistory ? { lineageId: room.lineageId } : {}),
    resyncIntervalMs: 150,
    connectionTimeoutMs: 10_000,
    reconnectBaseDelayMs: 20,
    maxReconnectAttempts: 0,
    offline: { key: "k", storage: createMemoryOfflineStorage(), device: "Laptop", base: null },
    onFailure: (failure) => failures.push(failure.kind),
    onStatusChange: (status) => statuses.push(status),
  });
  const hooked = new WeakSet<object>();
  const hook = setInterval(() => {
    const ws = (provider as unknown as { ws: { onmessage: ((event: MessageEvent) => void) | null } | null }).ws;
    if (!ws || !ws.onmessage || hooked.has(ws)) return;
    hooked.add(ws);
    const send = ws.send.bind(ws);
    ws.send = (data: Parameters<WebSocket["send"]>[0]) => {
      if (!mute.on) send(data);
    };
    const receive = ws.onmessage.bind(ws);
    ws.onmessage = (event: MessageEvent) => {
      if (deaf.on) return;
      const data: unknown = event.data;
      // A server of an earlier version names its history but no capabilities: [4][length][id].
      if (withoutCapabilities && data instanceof ArrayBuffer && new Uint8Array(data)[0] === 4) {
        const bytes = new Uint8Array(data);
        receive(new MessageEvent("message", { data: bytes.slice(0, 2 + bytes[1]!).buffer }));
        return;
      }
      receive(event);
    };
  }, 1);
  cleanups.push(() => clearInterval(hook));
  cleanups.push(() => provider.destroy());
  provider.connect();
  await waitFor(() => (provider as unknown as { acked: boolean }).acked, "the first answer");
  return { doc, provider, failures, statuses, deaf, mute };
}

/** The edit goes out and arrives; the device never reads the answer; then the connection ends. */
async function editIntoLostAnswer(server: Server, device: Device, id: string, title: string) {
  device.deaf.on = true;
  yRenameNode(device.doc, id, title);
  await waitFor(() => server.title(id) === title, `"${title}" in the room`);
}

const CASES = [["with history", true], ["without history", false]] as const;

describe("1. the edit arrived, the answer was lost, the edit was taken back offline", () => {
  for (const [label, withHistory] of CASES) {
    test(`the take-back counts, no conflict copy, ${label}`, async () => {
      const server = startDatabaseServer();
      await openRoom(server);
      const device = await openDevice(server, withHistory);
      await editIntoLostAnswer(server, device, "alpha", "Beta");
      device.provider.disconnect();
      yRenameNode(device.doc, "alpha", "Alpha");
      device.deaf.on = false;
      device.provider.connect();
      await waitFor(() => device.provider.getStatus() === "connected", "the second connection");
      await waitFor(() => server.title("alpha") === "Alpha" && titleOf(device.doc, "alpha") === "Alpha", "the take-back in room and device");
      await Bun.sleep(150);
      expect({ room: server.title("alpha"), device: titleOf(device.doc, "alpha"), copies: server.copies(), failures: device.failures })
        .toEqual({ room: "Alpha", device: "Alpha", copies: [], failures: [] });
    }, 20_000);
  }
});

describe("2. the same, but the device kept typing in the same node", () => {
  for (const [label, withHistory] of CASES) {
    for (const when of ["before the line dropped", "offline"] as const) {
      test(`the last text stays, no conflict copy without a second device, ${when}, ${label}`, async () => {
        const server = startDatabaseServer();
        await openRoom(server);
        const device = await openDevice(server, withHistory);
        await editIntoLostAnswer(server, device, "alpha", "Alpha e");
        if (when === "before the line dropped") yRenameNode(device.doc, "alpha", "Alpha ein");
        device.provider.disconnect();
        if (when === "offline") yRenameNode(device.doc, "alpha", "Alpha ein");
        device.deaf.on = false;
        device.provider.connect();
        await waitFor(() => device.provider.getStatus() === "connected", "the second connection");
        await waitFor(() => server.title("alpha") === "Alpha ein" && titleOf(device.doc, "alpha") === "Alpha ein", "the last text in room and device");
        await Bun.sleep(150);
        expect({ room: server.title("alpha"), device: titleOf(device.doc, "alpha"), copies: server.copies(), failures: device.failures })
          .toEqual({ room: "Alpha ein", device: "Alpha ein", copies: [], failures: [] });
      }, 20_000);
    }
  }
});

/** A note whose state is about 600 KB, so base and state together are over the 1 MiB frame budget. */
function bigMarkdown(): string {
  const lines = ["---", "title: Gross", "id: gross-1", "created: 2026-12-01", "updated: 2026-12-01", "---", "", "# Wurzel <!-- bloommd:id=root -->", ""];
  lines.push("## Alpha <!-- bloommd:id=alpha -->", "");
  for (let i = 0; i < 2200; i += 1) {
    lines.push(`## Knoten ${i} ${"x".repeat(100)} ${i.toString(36).repeat(8)} <!-- bloommd:id=k${i} -->`, "");
  }
  return `${lines.join("\n")}\n`;
}

describe("5. the edit never arrives and another device changes the same node (what resending adds)", () => {
  test("with history both texts are kept: the foreign one in the node, the device's in a conflict copy", async () => {
    const server = startDatabaseServer();
    const holder = await openRoom(server);
    const device = await openDevice(server, true);
    device.mute.on = true;
    yRenameNode(device.doc, "alpha", "Alpha vom Geraet");
    await Bun.sleep(100);
    device.provider.disconnect();
    yRenameNode(holder.doc, "alpha", "Alpha fremd");
    await waitFor(() => server.title("alpha") === "Alpha fremd", "the foreign rename in the room");
    device.mute.on = false;
    device.provider.connect();
    await waitFor(() => device.provider.getStatus() === "connected", "the second connection");
    await Bun.sleep(400);
    const titles = [server.title("alpha"), ...server.copies()].join("|");
    expect({ both: titles.includes("Alpha fremd") && titles.includes("Alpha vom Geraet"), failures: device.failures }).toEqual({ both: true, failures: [] });
  }, 20_000);
});

describe("3. a very big note: a lost answer does not end in a reconnect loop", () => {
  for (const [label, withHistory] of CASES) {
    test(`the edit arrives once, the device stays connected, ${label}`, async () => {
      const markdown = bigMarkdown();
      const server = startDatabaseServer(markdown);
      await openRoom(server, documentToYDoc(parseFile("u.md", markdown)));
      const device = await openDevice(server, withHistory);
      const size = (device.provider as unknown as { base: Uint8Array }).base.length;
      expect(size).toBeGreaterThan(450 * 1024);
      expect(size).toBeLessThan(1000 * 1024);
      await editIntoLostAnswer(server, device, "alpha", "Alpha neu");
      device.provider.disconnect();
      device.deaf.on = false;
      const before = device.statuses.length;
      device.provider.connect();
      await waitFor(() => device.provider.getStatus() === "connected", "the second connection");
      await Bun.sleep(1500);
      const afterwards = device.statuses.slice(before);
      expect({ room: server.title("alpha"), device: titleOf(device.doc, "alpha"), failures: device.failures, status: device.provider.getStatus(), reconnects: afterwards.filter((status) => status === "reconnecting").length })
        .toEqual({ room: "Alpha neu", device: "Alpha neu", failures: [], status: "connected", reconnects: 0 });
    }, 40_000);
  }
});

describe("3b. a very big note, a server that names no capability (no difference frames)", () => {
  test("the edit arrives once, the device stays connected", async () => {
    const markdown = bigMarkdown();
    const server = startDatabaseServer(markdown);
    await openRoom(server, documentToYDoc(parseFile("u.md", markdown)));
    const device = await openDevice(server, true, true);
    await editIntoLostAnswer(server, device, "alpha", "Alpha neu");
    device.provider.disconnect();
    device.deaf.on = false;
    const before = device.statuses.length;
    device.provider.connect();
    await waitFor(() => device.provider.getStatus() === "connected", "the second connection");
    await Bun.sleep(1500);
    const afterwards = device.statuses.slice(before);
    expect({ room: server.title("alpha"), device: titleOf(device.doc, "alpha"), failures: device.failures, status: device.provider.getStatus(), reconnects: afterwards.filter((status) => status === "reconnecting").length })
      .toEqual({ room: "Alpha neu", device: "Alpha neu", failures: [], status: "connected", reconnects: 0 });
  }, 40_000);
});

describe("4. the server loads the room again without its history while another device changes the note", () => {
  for (const [label, withHistory] of CASES) {
    test(`a foreign rename stays and a node deleted there stays deleted, ${label}`, async () => {
      const markdown = `${MARKDOWN.trimEnd()}\n\n## Gamma <!-- bloommd:id=gamma -->\n`;
      const server = startDatabaseServer(markdown);
      const first = await openRoom(server, documentToYDoc(parseFile("u.md", markdown)));
      const device = await openDevice(server, withHistory);
      await editIntoLostAnswer(server, device, "alpha", "Alpha vom Geraet");
      await waitFor(() => server.saved().nodes.get("alpha")?.title === "Alpha vom Geraet", "the edit in the saved note");
      // Everybody leaves, the room is closed and loaded again from the saved note: a new history.
      device.provider.disconnect();
      first.holder.destroy();
      await waitFor(() => server.room() === undefined, "the room to close");
      // Another device changes the note in the new room: a rename and a deletion.
      const other = await openRoom(server, new NewDoc());
      await waitFor(() => titleOf(other.doc, "beta") !== undefined, "the new room's state on the other device");
      yRenameNode(other.doc, "beta", "Beta von aussen");
      yDeleteNode(other.doc, "gamma");
      await waitFor(() => server.title("beta") === "Beta von aussen" && !server.has("gamma"), "the other device's changes in the room");
      device.deaf.on = false;
      device.provider.connect();
      await waitFor(() => device.provider.getStatus() === "connected", "the second connection");
      await Bun.sleep(600);
      expect({
        alpha: server.title("alpha"),
        beta: server.title("beta"),
        gamma: server.has("gamma"),
        copies: server.copies(),
        failures: device.failures,
      }).toEqual({ alpha: "Alpha vom Geraet", beta: "Beta von aussen", gamma: false, copies: [], failures: [] });
    }, 30_000);
  }
});
