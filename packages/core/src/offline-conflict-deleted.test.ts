import { describe, expect, test } from "bun:test";
import * as Y from "yjs";
import { parseFile, serializeToMarkdown } from "./parser";
import { documentToYDoc, yDocToDocument } from "./yjs-bridge";
import { yAddNode, yDeleteNode, yRenameNode, yUpdateNodeMetadata } from "./yjs-operations";
import { yUpdateContentDiff } from "./yjs-content-sync";
import { listConflictCopies, planOfflineMerge, yResolveConflict } from "./offline-conflict";
import type { MindMapDocument } from "./types";

const MARKDOWN = `---
title: Offline
id: offline-1
---

# Wurzel <!-- bloommd:id=root -->

## Alpha <!-- bloommd:id=alpha -->

### Kind <!-- bloommd:id=kind -->

## Beta <!-- bloommd:id=beta -->
`;

const AT = Date.UTC(2026, 11, 31, 10, 0);

function replica(source: Y.Doc): Y.Doc {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(source));
  return doc;
}

/** Room and device on one history; `room` deletes `deleted`, `device` edits offline. */
function setup(device: (doc: Y.Doc) => void, deleted = "alpha") {
  const server = documentToYDoc(parseFile("offline.md", MARKDOWN));
  yUpdateContentDiff(server, "alpha", "", "Text alt");
  const base = Y.encodeStateAsUpdate(server);
  const local = replica(server);
  yDeleteNode(server, deleted);
  device(local);
  const merge = (from: Uint8Array | null = base) => {
    const plan = planOfflineMerge(server, { base: from, local: Y.encodeStateAsUpdate(local), device: "Gerät B", at: AT, sharedHistory: true });
    if (plan.changed) plan.commit();
    return plan;
  };
  return { server, local, base, merge };
}

/** Titles the map shows, each with the title of its parent. */
function shown(document: MindMapDocument): Record<string, string | null> {
  const result: Record<string, string | null> = {};
  const visit = (id: string, parent: string | null) => {
    const node = document.nodes.get(id)!;
    result[node.title] = parent;
    for (const child of node.children) visit(child, node.title);
  };
  visit(document.rootId, null);
  return result;
}

const copiesOf = (doc: Y.Doc) => listConflictCopies(yDocToDocument(doc));
const COPY = (title: string) => `Konflikt: ${title} (Gerät B, 2026-12-31 11:00)`;

describe("offline change to a node someone else deleted (#1418)", () => {
  const cases: [string, (doc: Y.Doc) => void, { title: string; content: string; status?: string }][] = [
    ["title", (doc) => yRenameNode(doc, "alpha", "Alpha neu"), { title: "Alpha neu", content: "Text alt" }],
    ["typed text", (doc) => yUpdateContentDiff(doc, "alpha", "Text alt", "Text alt und neu"), { title: "Alpha", content: "Text alt und neu" }],
    ["deleted text", (doc) => yUpdateContentDiff(doc, "alpha", "Text alt", "Text"), { title: "Alpha", content: "Text" }],
    ["status", (doc) => yUpdateNodeMetadata(doc, "alpha", { kind: "task", status: "done" }), { title: "Alpha", content: "Text alt", status: "done" }],
  ];

  for (const [name, edit, expected] of cases) {
    test(`${name}: the device's version stays as a conflict copy, the node stays deleted`, () => {
      const { server, merge } = setup(edit);
      const plan = merge();
      expect(plan.changed).toBe(true);
      expect(plan.conflicts.map((conflict) => conflict.nodeId)).toEqual(["alpha"]);
      const document = yDocToDocument(server);
      expect(document.nodes.has("alpha")).toBe(false);
      expect(document.nodes.has("kind")).toBe(false);
      const copies = copiesOf(server);
      expect(copies).toMatchObject([{ originalId: "alpha", title: expected.title, content: expected.content, device: "Gerät B" }]);
      expect(document.nodes.get(copies[0]!.id)!.metadata?.status as string | undefined).toBe(expected.status);
      expect(shown(document)[COPY(expected.title)]).toBe("Wurzel");
      expect(serializeToMarkdown(document)).toContain(COPY(expected.title));
    });

    test(`${name}: a repeated delivery adds no second copy`, () => {
      const { server, merge } = setup(edit);
      merge();
      merge();
      merge();
      expect(copiesOf(server)).toHaveLength(1);
    });
  }

  // A pure deletion leaves no new Yjs entry, so nothing tells a second delivery from the first one
  // once the copy is gone (documented limit).
  for (const [name, edit] of cases.filter(([name]) => name !== "deleted text")) {
    test(`${name}: a discarded copy does not come back`, () => {
      const { server, merge } = setup(edit);
      merge();
      yResolveConflict(server, copiesOf(server)[0]!.id, "discard");
      expect(merge().conflicts).toEqual([]);
      expect(copiesOf(server)).toEqual([]);
      expect(Object.keys(shown(yDocToDocument(server)))).toEqual(["Wurzel", "Beta"]);
    });
  }

  test("a deleted node the device did not change stays deleted without a copy", () => {
    const { server, merge } = setup((doc) => yRenameNode(doc, "beta", "Beta neu"));
    merge();
    expect(copiesOf(server)).toEqual([]);
    expect(Object.keys(shown(yDocToDocument(server)))).toEqual(["Wurzel", "Beta neu"]);
  });

  test("without a base nothing new happens", () => {
    const { server, merge } = setup((doc) => yRenameNode(doc, "alpha", "Alpha neu"));
    merge(null);
    expect(copiesOf(server)).toEqual([]);
  });

  test("a change the room had before it deleted the node makes no copy", () => {
    const server = documentToYDoc(parseFile("offline.md", MARKDOWN));
    const base = Y.encodeStateAsUpdate(server);
    const local = replica(server);
    yRenameNode(local, "alpha", "Alpha neu");
    Y.applyUpdate(server, Y.encodeStateAsUpdate(local));
    yDeleteNode(server, "alpha");
    const plan = planOfflineMerge(server, { base, local: Y.encodeStateAsUpdate(local), device: "Gerät B", at: AT, sharedHistory: true });
    expect(plan.conflicts).toEqual([]);
  });

  test("a changed child of a deleted branch is copied below the next shown ancestor", () => {
    const { server, merge } = setup((doc) => yRenameNode(doc, "kind", "Kind neu"), "alpha");
    merge();
    expect(copiesOf(server)).toMatchObject([{ originalId: "kind", title: "Kind neu" }]);
    expect(shown(yDocToDocument(server))[COPY("Kind neu")]).toBe("Wurzel");
  });

  test("a changed child of a deleted node below a kept branch stays in that branch", () => {
    const server = documentToYDoc(parseFile("offline.md", MARKDOWN));
    const base = Y.encodeStateAsUpdate(server);
    const local = replica(server);
    yDeleteNode(server, "kind");
    yRenameNode(local, "kind", "Kind neu");
    planOfflineMerge(server, { base, local: Y.encodeStateAsUpdate(local), device: "Gerät B", at: AT, sharedHistory: true }).commit();
    expect(shown(yDocToDocument(server))[COPY("Kind neu")]).toBe("Alpha");
  });

  test("a node the device added below a deleted node stays visible", () => {
    let added = "";
    const { server, merge } = setup((doc) => {
      added = yAddNode(doc, "alpha", "Offline angelegt");
    });
    merge();
    merge();
    const document = yDocToDocument(server);
    expect(shown(document)["Offline angelegt"]).toBe("Wurzel");
    expect(document.nodes.has("alpha")).toBe(false);
    expect([...document.nodes.values()].filter((node) => node.title === "Offline angelegt")).toHaveLength(1);
    yDeleteNode(server, added);
    merge();
    expect(yDocToDocument(server).nodes.has(added)).toBe(false);
  });

  test("adopting the copy of a deleted node keeps it as an ordinary node", () => {
    const { server, merge } = setup((doc) => {
      yRenameNode(doc, "alpha", "Alpha neu");
      yUpdateNodeMetadata(doc, "alpha", { kind: "task", status: "done" });
    });
    merge();
    const [copy] = copiesOf(server);
    expect(yResolveConflict(server, copy!.id, "adopt")).toBe(true);
    const document = yDocToDocument(server);
    expect(copiesOf(server)).toEqual([]);
    expect(document.nodes.get(copy!.id)).toMatchObject({ title: "Alpha neu", content: "Text alt", metadata: { kind: "task", status: "done" } });
    expect(document.nodes.get(copy!.id)!.metadata?.relations).toBeUndefined();
    expect(shown(document)["Alpha neu"]).toBe("Wurzel");
  });
});
