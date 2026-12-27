import { afterEach, describe, expect, test } from "bun:test";
import { parseFile } from "@bloommd/core/browser";
import { createMemoryOfflineStorage } from "../../ui/src/sync/offline-queue";
import { setOfflineStorageForTests, useMindMapStore } from "../../ui/src/hooks/useMindMapStore";
import { resolveConflict } from "./resolve-conflict";

// #1285: after a conflict the session with the old edits is dropped and the room is joined again.
const MD = "---\ntitle: O\nid: o-1\n---\n\n# Wurzel <!-- bloommd:id=root -->\n\n## Alpha <!-- bloommd:id=alpha -->\n";
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const store = () => useMindMapStore.getState();
const doc = (markdown = MD) => ({
  ...parseFile("o.md", markdown),
  storage: { mode: "database" as const, documentId: "o-1", workspaceId: "w1", version: 1 },
});
const titles = () => [...store().document!.nodes.values()].map((node) => node.title);
const url = "ws://127.0.0.1:1/ws/o.md";

afterEach(async () => {
  await store().disconnectSync();
  store().setDocument(null);
  setOfflineStorageForTests(undefined);
});

describe("mobile conflict resolution", () => {
  for (const resolution of ["reload", "keep-mine", "save-copy"] as const) {
    test(`${resolution}: joins the room again without the dropped edits`, async () => {
      setOfflineStorageForTests(createMemoryOfflineStorage());
      store().setDocument(doc());
      store().connectSyncUrl(url, undefined, undefined, { permission: "write" });
      await sleep(200);
      store().renameNode("alpha", "Mine-queued");
      await sleep(100);
      const calls: string[] = [];
      await resolveConflict({
        write: async () => { calls.push("write"); return {}; },
        create: async () => { calls.push("create"); },
        read: async () => doc(MD.replace("Alpha", "Theirs")),
        ticket: async () => { calls.push("ticket"); return { websocketUrl: url, expiresAt: "", permission: "write" as const }; },
      }, { document: store().document!, mine: "mine" }, resolution);
      await sleep(300);
      expect(calls).toEqual({ reload: ["ticket"], "keep-mine": ["write", "ticket"], "save-copy": ["create", "ticket"] }[resolution]);
      expect(store().syncProvider).not.toBeNull();
      expect(titles()).toContain("Theirs");
      expect(titles()).not.toContain("Mine-queued");
    });
  }
});
