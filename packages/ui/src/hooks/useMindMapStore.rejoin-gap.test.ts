import { afterEach, expect, test } from "bun:test";
import { parseFile } from "@bloommd/core";
import { createMemoryOfflineStorage } from "../sync/offline-queue";
import { setOfflineStorageForTests, useMindMapStore } from "./useMindMapStore";

const MD =
  "---\ntitle: O\nid: o-1\n---\n\n# Wurzel <!-- bloommd:id=root -->\n\n## Alpha <!-- bloommd:id=alpha -->\n\n## Beta <!-- bloommd:id=beta -->\n";
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const store = () => useMindMapStore.getState();
const doc = (workspaceId: string) => ({
  ...parseFile("o.md", MD),
  storage: { mode: "database" as const, documentId: "o-1", workspaceId, version: 1 },
});
const join = () => store().connectSyncUrl("ws://127.0.0.1:1/ws/o.md", undefined, undefined, { permission: "write" });
const titles = () => [...store().document!.nodes.values()].map((node) => node.title);

afterEach(async () => {
  await store().disconnectSync();
  store().setDocument(null);
  setOfflineStorageForTests(undefined);
});

// Typed right after joining again, while the queue is still being read (#1248 together with #1290).
for (const delay of [0, 30]) {
  test(`input typed during the rejoin stays, queue read delayed by ${delay} ms`, async () => {
    const memory = createMemoryOfflineStorage();
    setOfflineStorageForTests({
      ...memory,
      load: async (key) => {
        const record = await memory.load(key);
        await sleep(delay);
        return record;
      },
    });
    store().setDocument(doc("w1"));
    join();
    await sleep(200);
    store().renameNode("alpha", "A1");
    await sleep(100);
    await store().disconnectSync();
    join();
    store().renameNode("beta", "B-during");
    await sleep(400);
    expect(titles()).toContain("A1");
    expect(titles()).toContain("B-during");
  });
}
