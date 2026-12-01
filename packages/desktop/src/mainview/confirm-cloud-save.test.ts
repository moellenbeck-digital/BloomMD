import { expect, test } from "bun:test";
import { parseFile, serializeToMarkdown, type MindMapDocument } from "@bloommd/core/browser";
import { confirmCloudSave } from "./confirm-cloud-save";

test("waits for durable content even with a connected socket", async () => {
  const snapshot = parseFile("a.md", "# Saved\n\n## Child\n\nText\n");
  const old = parseFile("a.md", "# Old\n");
  let reads = 0;
  const result = await confirmCloudSave(snapshot, async () => ++reads === 1 ? old : snapshot, () => true, 1000);
  expect(result).toBe(snapshot);
  expect(reads).toBe(2);
});

test("round-trip content ignores transport metadata and save timestamp", async () => {
  const snapshot = parseFile("a.md", "---\ntitle: A\nid: a\n---\n# A <!-- id: a -->\n\nContent\n");
  const saved = parseFile("a.md", serializeToMarkdown(snapshot));
  saved.frontmatter.updated = "2026-11-30";
  expect(await confirmCloudSave(snapshot, async () => saved, () => true)).toBe(saved);
});

test("unconfirmed persistence, disconnect and read failure reject rather than permit navigation", async () => {
  const snapshot = parseFile("a.md", "# New\n");
  const old = parseFile("a.md", "# Old\n");
  await expect(confirmCloudSave(snapshot, async () => old, () => true, 0)).rejects.toThrow("SYNC_SAVE_UNCONFIRMED");
  await expect(confirmCloudSave(snapshot, async () => snapshot, () => false)).rejects.toThrow("SYNC_SAVE_UNCONFIRMED");
  await expect(confirmCloudSave(snapshot, async (): Promise<MindMapDocument> => { throw new Error("Offline"); }, () => true)).rejects.toThrow("Offline");
});

test("edited Yjs documents can be confirmed after Markdown persistence", async () => {
  const { useMindMapStore } = await import("@bloommd/ui");
  const store = useMindMapStore.getState();
  store.setDocument(parseFile("test.md", "# Test\n\n## Child\n"));
  try {
    const root = useMindMapStore.getState().document!.rootId;
    store.updateNodeContent(root, "Edited content");
    store.addChildNode(root, "Another node");
    const snapshot = structuredClone(useMindMapStore.getState().document!);
    const saved = parseFile("test.md", serializeToMarkdown(snapshot));
    expect(await confirmCloudSave(snapshot, async () => saved, () => true, 0)).toBe(saved);
  } finally {
    store.setDocument(null);
  }
});

test("confirmation accepts a newer persisted edit while an earlier save is still waiting", async () => {
  const snapshot = parseFile("a.md", "# First\n");
  const latest = parseFile("a.md", "# Latest\n");
  expect(await confirmCloudSave(snapshot, async () => latest, () => true, 0, () => latest)).toBe(latest);
});
