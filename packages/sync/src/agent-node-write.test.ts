import { afterEach, describe, expect, test } from "bun:test";
import type { ServerWebSocket } from "bun";
import * as decoding from "lib0/decoding";
import * as Y from "yjs";
import { effectiveKnowledgeRelease, readKnowledgeRelease } from "@bloommd/core/knowledge-release";
import { parseFile, serializeForTransport } from "@bloommd/core/parser";
import { yDocToDocument } from "@bloommd/core";
import { hashWikiBody } from "@bloommd/core/wiki";
import { createRoomManager, type RoomManager } from "./rooms";
import type { DocumentPersistence } from "./persistence";
import { createSyncServer } from "./server";
import type { RoomDescriptor, WebSocketData } from "./types";

// An agent's node operations take back the release in the same change, also while the map is open (#636).

const SECRET = "agent-node-write-secret-with-enough-entropy-123456";
const FILE = "rules – rule.md";
const BODY = "# Rule <!-- bloommd:id=root01 -->\n\nPay after review.\n";
const read = (markdown: string) => serializeForTransport(parseFile(FILE, serializeForTransport(parseFile(FILE, markdown))));
const released = (hash: boolean) => `---\ntype: Learning\nautor: "Human"\nfreigabe: "freigegeben"\nfreigegeben_von: "Max"\nfreigegeben_am: "2026-01-01"\n${hash ? `freigegeben_hash: "${hashWikiBody(read(`---\ntype: Learning\n---\n\n${BODY}`))}"\n` : ""}---\n\n${BODY}`;

const managers: RoomManager[] = [];
afterEach(async () => {
  for (const manager of managers.splice(0)) await manager.shutdown({ timeoutMs: 100 });
});

function setup(markdown: string) {
  const saved: string[] = [];
  const persistence: DocumentPersistence = {
    authorize: async () => "read",
    load: async (descriptor) => ({
      ...parseFile(descriptor.filename, markdown),
      storage: { mode: "database", documentId: descriptor.documentId!, workspaceId: descriptor.workspaceId!, version: 3 },
    }),
    save: async (_descriptor, document) => {
      saved.push(serializeForTransport(document));
      return { ...document, storage: { ...document.storage!, version: 3 + saved.length } };
    },
  };
  const manager = createRoomManager({ persistDir: "/nonexistent", persistDebounceMs: 5000, roomIdleTimeoutMs: 5000, syncSecret: SECRET } as never, persistence);
  managers.push(manager);
  const descriptor: RoomDescriptor = { key: "document-id", filename: FILE, documentId: "document-id", workspaceId: "workspace-id", userId: "user-a" };
  const updates: unknown[] = [];
  const occupy = async () => {
    const room = await manager.getOrCreateRoom(descriptor);
    manager.addClient(room, { data: { roomId: "document-id" }, send: () => 0, sendBinary: (message: unknown) => updates.push(message), readyState: 1 } as unknown as ServerWebSocket<WebSocketData>);
  };
  /** A device that joins now and applies what the room sends from here on. */
  const device = async () => {
    await occupy();
    const doc = new Y.Doc();
    Y.applyUpdate(doc, Y.encodeStateAsUpdate((await manager.getOrCreateRoom(descriptor)).yDoc));
    const from = updates.length;
    return () => {
      for (const message of updates.slice(from) as Uint8Array[]) {
        const decoder = decoding.createDecoder(message);
        decoding.readVarUint(decoder);
        decoding.readVarUint(decoder);
        Y.applyUpdate(doc, decoding.readVarUint8Array(decoder));
      }
      return doc;
    };
  };
  /** The map in the room, without the time it was read. */
  const current = async () => serializeForTransport(yDocToDocument((await manager.getOrCreateRoom(descriptor)).yDoc)).replace(/^updated: .*$/m, "");
  return { manager, descriptor, occupy, saved, updates, device, current };
}

const node = [{ title: "At once", content: "Pay at once." }];

describe("node operations of an agent on a released map", () => {
  for (const hash of [true, false]) {
    test(`take back a release ${hash ? "with" : "without"} a text hash in the same save, while the map is open`, async () => {
      const { manager, descriptor, occupy, saved } = setup(released(hash));
      await occupy();
      await manager.applyKnowledgeNodes(descriptor, node, undefined, "Kaiju");
      expect(saved).toHaveLength(1);
      const stored = read(saved[0]!);
      expect(effectiveKnowledgeRelease(stored)).toBe("zur-freigabe");
      expect(readKnowledgeRelease(stored)).toEqual({ freigabe: "zur-freigabe", autor: "Kaiju" });
    });
  }

  test("an open device sees the new text and the withdrawal at once, also after earlier saves", async () => {
    const { manager, descriptor, device } = setup(released(false));
    const open = await device();
    // The save after this call writes to the room without sending it on.
    await manager.applyKnowledgeNodes(descriptor, [{ title: "Earlier", content: "By a person." }]);
    await manager.applyKnowledgeNodes(descriptor, node, undefined, "Kaiju");
    const doc = open();
    expect(doc.getMap("meta").get("frontmatter")).toMatchObject({ freigabe: "zur-freigabe", autor: "Kaiju" });
    expect([...doc.getMap<Y.Map<unknown>>("nodes").values()].map((entry) => entry.get("title"))).toContain("At once");
  });

  test("a person's node operations leave the fields alone", async () => {
    const { manager, descriptor, saved } = setup(released(false));
    await manager.applyKnowledgeNodes(descriptor, node);
    expect(readKnowledgeRelease(read(saved[0]!)).freigabe).toBe("freigegeben");
    expect(readKnowledgeRelease(read(saved[0]!)).autor).toBe("Human");
  });

  const call = (manager: RoomManager, route: string, body: Record<string, unknown>) =>
    createSyncServer(manager, { syncSecret: SECRET }).app.request(`/internal/documents/document-id/${route}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${SECRET}`, "Content-Type": "application/json" },
      body: JSON.stringify({ filename: FILE, workspaceId: "workspace-id", userId: "user-a", nodes: node, ...body }),
    });

  // A route of its own: a sync server that does not know the rule answers 404 and changes nothing.
  test("the endpoint for agents passes the agent on to the room", async () => {
    const { manager, saved } = setup(released(false));
    expect((await call(manager, "agent-nodes", { agent: "Kaiju" })).status).toBe(200);
    expect(readKnowledgeRelease(read(saved[0]!))).toEqual({ freigabe: "zur-freigabe", autor: "Kaiju" });
  });

  test("the endpoint for agents needs an agent, the other one takes none", async () => {
    const { manager, saved } = setup(released(false));
    expect((await call(manager, "agent-nodes", {})).status).toBe(400);
    expect((await call(manager, "agent-nodes", { agent: " " })).status).toBe(400);
    expect((await call(manager, "nodes", { agent: "Kaiju" })).status).toBe(400);
    expect(saved).toEqual([]);
  });
});

describe("a node call that fails changes nothing", () => {
  // Passes the checks before the change and fails while it is applied: the ref has the id of an existing node.
  const failing = [
    { id: "root01", content: "Pay at once.", contentMode: "replace" as const },
    { ref: "root01", title: "dummy", status: "blocked" as const },
    { id: "root01", blockedBy: "x" },
  ];

  for (const agent of ["Kaiju", undefined]) {
    for (const hash of [true, false]) {
      test(`${agent ? "agent" : "person"}, release ${hash ? "with" : "without"} a text hash`, async () => {
        const { manager, descriptor, occupy, saved, updates, current } = setup(released(hash));
        await occupy();
        const before = await current();
        const sent = updates.length;
        await expect(manager.applyKnowledgeNodes(descriptor, failing, undefined, agent)).rejects.toThrow();
        expect(await current()).toBe(before);
        expect(updates).toHaveLength(sent);
        await manager.shutdown({ timeoutMs: 100 });
        expect(saved.filter((markdown) => markdown.includes("Pay at once."))).toEqual([]);
      });
    }
  }
});
