import { describe, expect, test } from "bun:test";
import * as Y from "yjs";
import { parseFile, serializeForTransport, serializeToMarkdown } from "./parser";
import { deleteHeadingBranch, flattenHeadings, parseHeadingTree } from "./obsidian-markdown";
import { documentToYDoc, yDocToDocument, yReplaceNodeEntry } from "./yjs-bridge";
import type { MindMapNode, MindMapNodeMetadata } from "./types";
import { yAddNode, yDeleteNode, yRenameNode, yUpdateNodeMetadata } from "./yjs-operations";
import { applyKnowledgeNodesToYDoc } from "./knowledge-yjs";
import { yUpdateContentDiff } from "./yjs-content-sync";
import {
  conflictCopyTitle,
  formatConflictTime,
  listConflictCopies,
  OfflineIdentityConflictError,
  parseConflictCopyTitle,
  planOfflineMerge,
  yResolveConflict,
  type ConflictAuthor,
} from "./offline-conflict";

const MARKDOWN = `---
title: Offline
id: offline-1
created: 2026-11-20
updated: 2026-11-20
---

# Wurzel <!-- bloommd:id=root -->

## Alpha <!-- bloommd:id=alpha -->

## Beta <!-- bloommd:id=beta -->

## Gamma <!-- bloommd:id=gamma -->
`;

function replica(server: Y.Doc): Y.Doc {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(server));
  return doc;
}

function titles(doc: Y.Doc): string[] {
  return [...yDocToDocument(doc).nodes.values()].map((node) => node.title).sort();
}

function sync(a: Y.Doc, b: Y.Doc) {
  Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
  Y.applyUpdate(a, Y.encodeStateAsUpdate(b));
}

const AT_A = Date.UTC(2026, 10, 20, 16, 25); // 17:25 Berlin
const AT_B = Date.UTC(2026, 10, 20, 16, 31);

function setup() {
  const server = documentToYDoc(parseFile("offline.md", MARKDOWN));
  const base = Y.encodeStateAsUpdate(server);
  const a = replica(server);
  const b = replica(server);
  yRenameNode(a, "alpha", "Alpha-A");
  const delta = yAddNode(a, "root", "Delta");
  yRenameNode(b, "alpha", "Alpha-B");
  return { server, base, a, b, delta, authors: new Map<string, ConflictAuthor>() };
}

describe("offline conflict rule A", () => {
  test("first reconnect merges without a conflict, second one keeps its state and the other as a copy", () => {
    const { server, base, a, b, delta, authors } = setup();

    const first = planOfflineMerge(server, { base, local: Y.encodeStateAsUpdate(a), device: "Gerät A", at: AT_A, authors });
    expect(first.changed).toBe(true);
    expect(first.conflicts).toEqual([]);
    first.commit();
    expect(yDocToDocument(server).nodes.get("alpha")!.title).toBe("Alpha-A");
    expect(yDocToDocument(server).nodes.has(delta)).toBe(true);

    const second = planOfflineMerge(server, { base, local: Y.encodeStateAsUpdate(b), device: "Gerät B", at: AT_B, authors });
    expect(second.conflicts).toHaveLength(1);
    expect(second.conflicts[0]).toMatchObject({
      nodeId: "alpha",
      local: { title: "Alpha-B" },
      server: { title: "Alpha-A" },
    });
    // The snapshot sources: both starting versions are available before the merge.
    expect(second.serverDocument.nodes.get("alpha")!.title).toBe("Alpha-A");
    expect(second.localDocument.nodes.get("alpha")!.title).toBe("Alpha-B");
    const { conflictCopyIds } = second.commit();
    expect(conflictCopyIds).toHaveLength(1);

    const merged = yDocToDocument(server);
    expect(merged.nodes.get("alpha")!.title).toBe("Alpha-B");
    const copies = listConflictCopies(merged);
    expect(copies).toHaveLength(1);
    expect(copies[0]).toMatchObject({ originalId: "alpha", title: "Alpha-A", device: "Gerät A", time: formatConflictTime(AT_A) });
    expect(merged.nodes.get(copies[0]!.id)!.title).toBe(`Konflikt: Alpha-A (Gerät A, ${formatConflictTime(AT_A)})`);
    // Copy is the next sibling of the original.
    const rootChildren = merged.nodes.get("root")!.children;
    expect(rootChildren.indexOf(copies[0]!.id)).toBe(rootChildren.indexOf("alpha") + 1);
    expect(titles(server).filter((title) => title === "Delta")).toHaveLength(1);

    // Both clients converge on the same state.
    sync(server, a);
    sync(server, b);
    expect(titles(a)).toEqual(titles(server));
    expect(titles(b)).toEqual(titles(server));
  });

  test("the other order swaps winner and copy", () => {
    const { server, base, a, b, authors } = setup();
    planOfflineMerge(server, { base, local: Y.encodeStateAsUpdate(b), device: "Gerät B", at: AT_A, authors }).commit();
    const plan = planOfflineMerge(server, { base, local: Y.encodeStateAsUpdate(a), device: "Gerät A", at: AT_B, authors });
    plan.commit();
    const doc = yDocToDocument(server);
    expect(doc.nodes.get("alpha")!.title).toBe("Alpha-A");
    expect(listConflictCopies(doc)[0]).toMatchObject({ title: "Alpha-B", device: "Gerät B" });
  });

  test("repeated delivery is idempotent: no second copy, no duplicate nodes", () => {
    const { server, base, a, b, authors } = setup();
    const aState = Y.encodeStateAsUpdate(a);
    const bState = Y.encodeStateAsUpdate(b);
    planOfflineMerge(server, { base, local: aState, device: "Gerät A", at: AT_A, authors }).commit();
    planOfflineMerge(server, { base, local: bState, device: "Gerät B", at: AT_B, authors }).commit();
    const after = titles(server);
    for (const local of [aState, bState, aState]) {
      const plan = planOfflineMerge(server, { base, local, device: "Gerät B", at: AT_B + 1000, authors });
      expect(plan.changed).toBe(false);
      expect(plan.commit()).toEqual({ conflictCopyIds: [] });
    }
    expect(titles(server)).toEqual(after);
    expect(listConflictCopies(yDocToDocument(server))).toHaveLength(1);
  });

  test("non-overlapping edits in different nodes merge silently", () => {
    const server = documentToYDoc(parseFile("offline.md", MARKDOWN));
    const base = Y.encodeStateAsUpdate(server);
    const a = replica(server);
    const b = replica(server);
    yRenameNode(a, "alpha", "Alpha-A");
    yUpdateContentDiff(b, "beta", "", "Text von B");
    const authors = new Map<string, ConflictAuthor>();
    planOfflineMerge(server, { base, local: Y.encodeStateAsUpdate(a), device: "Gerät A", at: AT_A, authors }).commit();
    const plan = planOfflineMerge(server, { base, local: Y.encodeStateAsUpdate(b), device: "Gerät B", at: AT_B, authors });
    expect(plan.conflicts).toEqual([]);
    plan.commit();
    const doc = yDocToDocument(server);
    expect(doc.nodes.get("alpha")!.title).toBe("Alpha-A");
    expect(doc.nodes.get("beta")!.content).toBe("Text von B");
    expect(listConflictCopies(doc)).toEqual([]);
  });

  test("a content conflict keeps both texts", () => {
    const server = documentToYDoc(parseFile("offline.md", MARKDOWN));
    const base = Y.encodeStateAsUpdate(server);
    const a = replica(server);
    const b = replica(server);
    yUpdateContentDiff(a, "gamma", "", "Fassung A");
    yUpdateContentDiff(b, "gamma", "", "Fassung B");
    const authors = new Map<string, ConflictAuthor>();
    planOfflineMerge(server, { base, local: Y.encodeStateAsUpdate(a), device: "Gerät A", at: AT_A, authors }).commit();
    planOfflineMerge(server, { base, local: Y.encodeStateAsUpdate(b), device: "Gerät B", at: AT_B, authors }).commit();
    const doc = yDocToDocument(server);
    expect(doc.nodes.get("gamma")!.content).toBe("Fassung B");
    expect(listConflictCopies(doc)[0]).toMatchObject({ originalId: "gamma", content: "Fassung A", device: "Gerät A" });
  });

  test("a client without a base brings only new nodes: no conflict, merged plainly", () => {
    const { server, authors } = setup();
    const c = replica(server);
    yAddNode(c, "root", "Delta");
    const plan = planOfflineMerge(server, { base: null, local: Y.encodeStateAsUpdate(c), device: "Gerät C", at: AT_A, authors });
    expect(plan.conflicts).toEqual([]);
    plan.commit();
    expect(titles(server)).toContain("Delta");
  });

  test("a client without a base: a node that differs from the room is a conflict, not a mix (#528)", () => {
    const { server, a, authors } = setup();
    const plan = planOfflineMerge(server, { base: null, local: Y.encodeStateAsUpdate(a), device: "Gerät A", at: AT_A, authors });
    expect(plan.conflicts.map((conflict) => conflict.nodeId)).toEqual(["alpha"]);
    plan.commit();
    const doc = yDocToDocument(server);
    expect(doc.nodes.get("alpha")!.title).toBe("Alpha-A");
    expect(titles(server)).toContain("Delta");
    expect(listConflictCopies(doc)).toMatchObject([{ originalId: "alpha", title: "Alpha", device: "unbekanntes Gerät" }]);
  });

  test("a client without a base: text and date stay together, in the node and in the copy (#528)", () => {
    const server = documentToYDoc(parseFile("offline.md", MARKDOWN));
    yUpdateNodeMetadata(server, "beta", { kind: "topic", updatedAt: "2026-11-01" });
    yUpdateContentDiff(server, "beta", "", "Stand des Raums");
    const client = replica(server);
    yUpdateContentDiff(client, "beta", "Stand des Raums", "Stand des Geräts");
    yUpdateNodeMetadata(client, "beta", { kind: "topic", updatedAt: "2026-11-15" });
    planOfflineMerge(server, { base: null, local: Y.encodeStateAsUpdate(client), device: "Gerät A", at: AT_A }).commit();
    const doc = yDocToDocument(server);
    expect(doc.nodes.get("beta")).toMatchObject({ content: "Stand des Geräts", metadata: { updatedAt: "2026-11-15" } });
    const copy = listConflictCopies(doc)[0]!;
    expect(copy.content).toBe("Stand des Raums");
    expect(doc.nodes.get(copy.id)!.metadata?.updatedAt).toBe("2026-11-01");
  });

  test("a client without a base: delivering the same state again changes nothing", () => {
    const { server, a, authors } = setup();
    const local = Y.encodeStateAsUpdate(a);
    planOfflineMerge(server, { base: null, local, device: "Gerät A", at: AT_A, authors }).commit();
    const again = planOfflineMerge(server, { base: null, local, device: "Gerät A", at: AT_B, authors });
    expect(again.changed).toBe(false);
    expect(listConflictCopies(yDocToDocument(server))).toHaveLength(1);
  });

  test("an unknown author of the server version is named as such", () => {
    const { server, base, a, b } = setup();
    // Only the second client reaches a server that was changed by someone not tracked.
    yRenameNode(server, "alpha", "Alpha-S");
    const plan = planOfflineMerge(server, { base, local: Y.encodeStateAsUpdate(b), device: "Gerät B", at: AT_B });
    plan.commit();
    expect(listConflictCopies(yDocToDocument(server))[0]).toMatchObject({ title: "Alpha-S", device: "unbekanntes Gerät" });
    void a;
  });

  test("adopting the copy puts its version into the node and removes the copy on every replica", () => {
    const { server, base, a, b, authors } = setup();
    planOfflineMerge(server, { base, local: Y.encodeStateAsUpdate(a), device: "Gerät A", at: AT_A, authors }).commit();
    planOfflineMerge(server, { base, local: Y.encodeStateAsUpdate(b), device: "Gerät B", at: AT_B, authors }).commit();
    sync(server, a);
    sync(server, b);
    const copy = listConflictCopies(yDocToDocument(a))[0]!;
    expect(yResolveConflict(a, copy.id, "adopt")).toBe(true);
    sync(a, b);
    sync(a, server);
    for (const doc of [a, b, server]) {
      const document = yDocToDocument(doc);
      expect(document.nodes.get("alpha")!.title).toBe("Alpha-A");
      expect(listConflictCopies(document)).toEqual([]);
      expect(titles(doc).some((title) => title.startsWith("Konflikt"))).toBe(false);
    }
    expect(yResolveConflict(a, copy.id, "adopt")).toBe(false);
  });

  test("discarding the copy keeps the node", () => {
    const { server, base, a, b, authors } = setup();
    planOfflineMerge(server, { base, local: Y.encodeStateAsUpdate(a), device: "Gerät A", at: AT_A, authors }).commit();
    planOfflineMerge(server, { base, local: Y.encodeStateAsUpdate(b), device: "Gerät B", at: AT_B, authors }).commit();
    const copy = listConflictCopies(yDocToDocument(server))[0]!;
    yResolveConflict(server, copy.id, "discard");
    const document = yDocToDocument(server);
    expect(document.nodes.get("alpha")!.title).toBe("Alpha-B");
    expect(listConflictCopies(document)).toEqual([]);
  });

  test("the conflict copy survives a Markdown round trip and is still recognised", () => {
    const { server, base, a, b, authors } = setup();
    planOfflineMerge(server, { base, local: Y.encodeStateAsUpdate(a), device: "Gerät A", at: AT_A, authors }).commit();
    planOfflineMerge(server, { base, local: Y.encodeStateAsUpdate(b), device: "Gerät B", at: AT_B, authors }).commit();
    const markdown = serializeToMarkdown(yDocToDocument(server));
    expect(markdown).toContain("## Alpha-B");
    expect(markdown).toContain(`## Konflikt: Alpha-A (Gerät A, ${formatConflictTime(AT_A)})`);
    const reparsed = parseFile("offline.md", markdown);
    expect(listConflictCopies(reparsed)).toHaveLength(1);
    const withoutStamp = (value: string) => value.replace(/^updated: .*$/m, "");
    expect(withoutStamp(serializeToMarkdown(reparsed))).toBe(withoutStamp(markdown));
  });

  test("copy titles parse back", () => {
    expect(parseConflictCopyTitle(conflictCopyTitle("Alpha (neu)", "Gerät A", "2026-11-20 17:25"))).toEqual({
      title: "Alpha (neu)",
      device: "Gerät A",
      time: "2026-11-20 17:25",
    });
    expect(parseConflictCopyTitle("Konflikt: ohne Rahmen")).toBeNull();
    expect(formatConflictTime(AT_A)).toBe("2026-11-20 17:25");
  });
});

describe("a client's edit is never hidden by the merge (#261)", () => {
  test("room and client built the node entries independently: the room shows the client's text", () => {
    // The outcome of the plain CRDT merge depends on random client ids; repeat it.
    for (let run = 0; run < 40; run++) {
      const clientSeed = documentToYDoc(parseFile("offline.md", MARKDOWN.replace("updated: 2026-11-20", "updated: 2026-11-21")));
      const base = Y.encodeStateAsUpdate(clientSeed);
      const client = replica(clientSeed);
      yRenameNode(client, "beta", "Beta-A");
      yUpdateContentDiff(client, "beta", "", "Text von A");
      const server = documentToYDoc(parseFile("offline.md", MARKDOWN));
      const plan = planOfflineMerge(server, { base, local: Y.encodeStateAsUpdate(client), device: "Gerät A", at: AT_A });
      plan.commit();
      const beta = yDocToDocument(server).nodes.get("beta")!;
      expect(beta.title).toBe("Beta-A");
      expect(beta.content).toBe("Text von A");
      expect(listConflictCopies(yDocToDocument(server))).toHaveLength(0);
    }
  });
});

describe("updatedAt travels with the text (#518)", () => {
  const OLD = "2026-01-15";
  const AGENT = "2026-11-20";
  const STAMPED = MARKDOWN.replace("<!-- bloommd:id=alpha -->", `<!-- bloommd:id=alpha --> <!-- bloommd:meta={"kind":"task","status":"open","updatedAt":"${OLD}"} -->`);

  /** The room and an offline client, both starting from `markdown`. */
  function pair(markdown = STAMPED) {
    const server = documentToYDoc(parseFile("offline.md", markdown));
    return { server, base: Y.encodeStateAsUpdate(server), client: replica(server) };
  }
  const reconnect = ({ server, base, client }: ReturnType<typeof pair>) => planOfflineMerge(server, { base, local: Y.encodeStateAsUpdate(client), device: "Gerät A", at: AT_A }).commit();
  const stampOf = (doc: Y.Doc, id: string) => yDocToDocument(doc).nodes.get(id)!.metadata?.updatedAt;

  test("an offline edit does not get the day of the agent's text, the copy does", () => {
    const state = pair();
    applyKnowledgeNodesToYDoc(state.server, [{ id: "alpha", content: "Agent." }], AGENT);
    yUpdateContentDiff(state.client, "alpha", "", "Offline.");
    const [copyId] = reconnect(state).conflictCopyIds;
    expect(yDocToDocument(state.server).nodes.get("alpha")!.content).toBe("Offline.");
    expect(stampOf(state.server, "alpha")).toBe(OLD);
    expect(stampOf(state.server, copyId!)).toBe(AGENT);
    expect(yDocToDocument(state.server).nodes.get("alpha")!.metadata).toMatchObject({ kind: "task", status: "open" });
  });

  test("without a day for the offline text the node has none; the copy's relation survives", () => {
    const state = pair(MARKDOWN);
    applyKnowledgeNodesToYDoc(state.server, [{ id: "alpha", title: "Alpha-Agent" }], AGENT);
    yRenameNode(state.client, "alpha", "Alpha-Offline");
    const [copyId] = reconnect(state).conflictCopyIds;
    expect(yDocToDocument(state.server).nodes.get("alpha")!.metadata).toBeUndefined();
    expect(stampOf(state.server, copyId!)).toBe(AGENT);
    expect(listConflictCopies(yDocToDocument(state.server))[0]).toMatchObject({ originalId: "alpha", title: "Alpha-Agent" });
  });

  test("the offline text brings its own day, an unstamped server text makes an unstamped copy", () => {
    const state = pair();
    yUpdateContentDiff(state.server, "alpha", "", "Mensch.");
    yUpdateNodeMetadata(state.server, "alpha", { kind: "task", status: "open" });
    applyKnowledgeNodesToYDoc(state.client, [{ id: "alpha", content: "Agent offline." }], AGENT);
    const [copyId] = reconnect(state).conflictCopyIds;
    expect(stampOf(state.server, "alpha")).toBe(AGENT);
    expect(stampOf(state.server, copyId!)).toBeUndefined();
  });

  test.each([["adopt", AGENT, "Agent."], ["discard", OLD, "Offline."]] as const)("%s leaves the day of the text that stays", (resolution, day, content) => {
    const state = pair();
    applyKnowledgeNodesToYDoc(state.server, [{ id: "alpha", content: "Agent." }], AGENT);
    yUpdateContentDiff(state.client, "alpha", "", "Offline.");
    const [copyId] = reconnect(state).conflictCopyIds;
    yResolveConflict(state.server, copyId!, resolution);
    expect(yDocToDocument(state.server).nodes.get("alpha")!.content).toBe(content);
    expect(stampOf(state.server, "alpha")).toBe(day);
  });

  test("adopting a copy without a day removes the day of the replaced text", () => {
    const state = pair();
    yUpdateContentDiff(state.server, "alpha", "", "Mensch.");
    yUpdateNodeMetadata(state.server, "alpha", { kind: "task", status: "open" });
    applyKnowledgeNodesToYDoc(state.client, [{ id: "alpha", content: "Agent offline." }], AGENT);
    const [copyId] = reconnect(state).conflictCopyIds;
    yResolveConflict(state.server, copyId!, "adopt");
    expect(stampOf(state.server, "alpha")).toBeUndefined();
    expect(yDocToDocument(state.server).nodes.get("alpha")!.metadata).toEqual({ kind: "task", status: "open" });
  });

  test("without a conflict an offline text does not take over the day of a metadata change", () => {
    const state = pair();
    applyKnowledgeNodesToYDoc(state.server, [{ id: "alpha", status: "done" }], AGENT);
    yUpdateContentDiff(state.client, "alpha", "", "Offline.");
    expect(reconnect(state).conflictCopyIds).toEqual([]);
    expect(stampOf(state.server, "alpha")).toBe(OLD);
    expect(yDocToDocument(state.server).nodes.get("alpha")!.metadata?.status).toBe("done");
  });

  test("the same text on both sides keeps a stamp of that text", () => {
    const state = pair();
    applyKnowledgeNodesToYDoc(state.server, [{ id: "alpha", content: "Gleich." }], AGENT);
    yUpdateContentDiff(state.client, "alpha", "", "Gleich.");
    expect(reconnect(state).conflictCopyIds).toEqual([]);
    expect(yDocToDocument(state.server).nodes.get("alpha")!.content).toBe("Gleich.");
    expect(stampOf(state.server, "alpha")).toBe(AGENT);
  });

  test("independently built entries: the client's text never keeps the day of the room's text", () => {
    // Which entry wins the plain CRDT merge depends on random client ids; repeat it.
    for (let run = 0; run < 40; run++) {
      const seed = pair(STAMPED.replace("updated: 2026-11-20", "updated: 2026-11-21"));
      yUpdateContentDiff(seed.client, "alpha", "", "Offline.");
      const server = documentToYDoc(parseFile("offline.md", STAMPED.replace(OLD, AGENT)));
      reconnect({ server, base: seed.base, client: seed.client });
      expect(yDocToDocument(server).nodes.get("alpha")!.content).toBe("Offline.");
      expect(stampOf(server, "alpha")).toBe(OLD);
    }
  });
});

describe("a node the client did not change keeps the room's text (#529)", () => {
  const SERVER_DAY = "2026-11-22";
  const markdown = MARKDOWN.replace("<!-- bloommd:id=beta -->", `<!-- bloommd:id=beta --> <!-- bloommd:meta={"kind":"topic","updatedAt":"2026-01-15"} -->`);

  /**
   * First sync of a client that built its document itself from a slightly different Markdown (here: another
   * `updated` day): a new document is seeded from its content, so its Yjs entries are independent of the
   * room's. The client edits `alpha` offline, the room's side edits `beta`. Which entry wins the plain CRDT
   * merge depends on the client ids, so every case is repeated (the loop only covers new random ids for
   * edits made after the seed; the seed itself is covered by the different variants below).
   */
  function firstSync(edit: (client: Y.Doc, server: Y.Doc) => void, variant = 0) {
    const clientSeed = documentToYDoc(parseFile("offline.md", markdown.replace("updated: 2026-11-20", `updated: 2026-11-${21 + (variant % 8)}`)));
    const base = Y.encodeStateAsUpdate(clientSeed);
    const client = replica(clientSeed);
    const server = documentToYDoc(parseFile("offline.md", markdown));
    yRenameNode(server, "beta", "Beta-Server");
    yUpdateContentDiff(server, "beta", "", "Text von der anderen Seite");
    yUpdateNodeMetadata(server, "beta", { kind: "topic", updatedAt: SERVER_DAY });
    edit(client, server);
    const plan = planOfflineMerge(server, { base, local: Y.encodeStateAsUpdate(client), device: "Gerät A", at: AT_A });
    plan.commit();
    return { server, plan, doc: yDocToDocument(server) };
  }

  test("client changes only alpha, the other side changes beta: beta shows the other side, no copy", () => {
    for (let run = 0; run < 60; run++) {
      const { doc, plan } = firstSync((client) => yUpdateContentDiff(client, "alpha", "", "Offline-Text"), run);
      expect(plan.conflicts).toEqual([]);
      expect(doc.nodes.get("alpha")!.content).toBe("Offline-Text");
      const beta = doc.nodes.get("beta")!;
      expect(beta.title).toBe("Beta-Server");
      expect(beta.content).toBe("Text von der anderen Seite");
      expect(beta.metadata?.updatedAt).toBe(SERVER_DAY);
      expect(listConflictCopies(doc)).toHaveLength(0);
    }
  });

  test("a node nobody changed stays as it is", () => {
    for (let run = 0; run < 60; run++) {
      const { doc } = firstSync((client) => yUpdateContentDiff(client, "alpha", "", "Offline-Text"), run);
      const gamma = doc.nodes.get("gamma")!;
      expect(gamma.title).toBe("Gamma");
      expect(gamma.content).toBe("");
      expect(listConflictCopies(doc)).toHaveLength(0);
    }
  });

  test("both sides changed beta: there is still a conflict copy that names the device (#261)", () => {
    for (let run = 0; run < 60; run++) {
      const { doc, plan } = firstSync((client) => {
        yRenameNode(client, "beta", "Beta-Client");
        yUpdateContentDiff(client, "beta", "", "Text vom Client");
      }, run);
      expect(plan.conflicts.map((conflict) => conflict.nodeId)).toEqual(["beta"]);
      expect(doc.nodes.get("beta")!.title).toBe("Beta-Client");
      const copies = listConflictCopies(doc);
      expect(copies).toHaveLength(1);
      expect(copies[0]!.title).toBe("Beta-Server");
      expect(copies[0]!.content).toBe("Text von der anderen Seite");
    }
  });

  describe("metadata of the room (#551)", () => {
    const BLOCKED = { kind: "task", status: "blocked", blockedBy: "Freigabe", due: "2026-12-24", assignee: "Mia" } as const;
    const roomBlocksAlpha = (_client: Y.Doc, server: Y.Doc) => yUpdateNodeMetadata(server, "alpha", { ...BLOCKED });

    test("the room blocks alpha, the client did not touch it: alpha is blocked, no copy", () => {
      for (let run = 0; run < 60; run++) {
        const { doc, plan } = firstSync((client, server) => {
          roomBlocksAlpha(client, server);
          yUpdateContentDiff(client, "gamma", "", "Offline-Text");
        }, run);
        expect(plan.conflicts).toEqual([]);
        expect(doc.nodes.get("alpha")!.metadata).toEqual(BLOCKED);
        expect(doc.nodes.get("gamma")!.content).toBe("Offline-Text");
        expect(listConflictCopies(doc)).toHaveLength(0);
      }
    });

    test("the room blocks alpha, the client changes only its text: client text, room metadata, no copy", () => {
      for (let run = 0; run < 60; run++) {
        const { doc, plan } = firstSync((client, server) => {
          roomBlocksAlpha(client, server);
          yRenameNode(client, "alpha", "Alpha-Client");
          yUpdateContentDiff(client, "alpha", "", "Text vom Client");
        }, run);
        expect(plan.conflicts).toEqual([]);
        const alpha = doc.nodes.get("alpha")!;
        expect(alpha.title).toBe("Alpha-Client");
        expect(alpha.content).toBe("Text vom Client");
        expect(alpha.metadata).toEqual(BLOCKED);
        expect(listConflictCopies(doc)).toHaveLength(0);
      }
    });

    test("the room sets a due date, the client renames the node: client title, room due date", () => {
      for (let run = 0; run < 60; run++) {
        const { doc } = firstSync((client, server) => {
          yUpdateNodeMetadata(server, "alpha", { kind: "task", due: "2026-12-24" });
          yRenameNode(client, "alpha", "Alpha-Client");
        }, run);
        const alpha = doc.nodes.get("alpha")!;
        expect(alpha.title).toBe("Alpha-Client");
        expect(alpha.metadata?.due).toBe("2026-12-24");
        expect(listConflictCopies(doc)).toHaveLength(0);
      }
    });

    test("counter-check: metadata only the client changed stays", () => {
      for (let run = 0; run < 60; run++) {
        const { doc, plan } = firstSync((client) => yUpdateNodeMetadata(client, "alpha", { kind: "task", status: "in_progress" }), run);
        expect(plan.conflicts).toEqual([]);
        expect(doc.nodes.get("alpha")!.metadata).toEqual({ kind: "task", status: "in_progress" });
        expect(listConflictCopies(doc)).toHaveLength(0);
      }
    });

    test("counter-check: client changes metadata and text of a node the room left alone", () => {
      for (let run = 0; run < 60; run++) {
        const { doc } = firstSync((client) => {
          yUpdateNodeMetadata(client, "alpha", { kind: "task", status: "done" });
          yUpdateContentDiff(client, "alpha", "", "Erledigt");
        }, run);
        const alpha = doc.nodes.get("alpha")!;
        expect(alpha.metadata).toEqual({ kind: "task", status: "done" });
        expect(alpha.content).toBe("Erledigt");
      }
    });
  });
});

/** #863: an open code block in a node's text must not swallow the headings behind it in the file. */
describe("conflict copies and an unclosed code block (#863)", () => {
  const FILE = `---
title: Offline
id: offline-1
created: 2026-11-20
updated: 2026-11-20
---

# Wurzel <!-- bloommd:id=root -->

## Alpha <!-- bloommd:id=alpha -->

Text

## Beta <!-- bloommd:id=beta -->

## Gamma <!-- bloommd:id=gamma -->
`;
  const OPEN = "Text\n\n```js\nconst x = 1;";

  /** Both sides change Alpha; the text of `serverText` ends up in the copy, `localText` stays in the node. */
  function conflicted(serverText: string, localText: string) {
    const server = documentToYDoc(parseFile("offline.md", FILE));
    const base = Y.encodeStateAsUpdate(server);
    const a = replica(server);
    const b = replica(server);
    yUpdateContentDiff(a, "alpha", "Text", localText);
    yUpdateContentDiff(b, "alpha", "Text", serverText);
    planOfflineMerge(server, { base, local: Y.encodeStateAsUpdate(b), device: "Gerät B", at: AT_A }).commit();
    planOfflineMerge(server, { base, local: Y.encodeStateAsUpdate(a), device: "Gerät A", at: AT_B }).commit();
    return server;
  }
  const reload = (server: Y.Doc) => parseFile("offline.md", serializeForTransport(yDocToDocument(server)));
  const titlesOf = (document: ReturnType<typeof reload>) => [...document.nodes.values()].map((node) => node.title);

  test("the device's open code block does not swallow the copy that follows (the device text stays in the node)", () => {
    const server = conflicted("Text B", OPEN);
    expect(listConflictCopies(yDocToDocument(server))).toHaveLength(1);
    const reloaded = reload(server);
    expect(listConflictCopies(reloaded)).toHaveLength(1);
    expect(titlesOf(reloaded).filter((title) => title === "Beta" || title === "Gamma")).toEqual(["Beta", "Gamma"]);
    expect(reloaded.nodes.size).toBe(yDocToDocument(server).nodes.size);
    expect([...reloaded.nodes.values()].find((node) => node.title === "Alpha")!.content).toContain("const x = 1;");
  });

  test("an open code block in the copy does not swallow the nodes behind the copy", () => {
    const server = conflicted(OPEN, "Text A");
    const reloaded = reload(server);
    expect(listConflictCopies(reloaded)).toHaveLength(1);
    expect(titlesOf(reloaded).filter((title) => title === "Beta" || title === "Gamma")).toEqual(["Beta", "Gamma"]);
    expect(reloaded.nodes.size).toBe(yDocToDocument(server).nodes.size);
  });

  test("the saved file and the map have the same structure", () => {
    for (const [serverText, localText] of [["Text B", OPEN], [OPEN, "Text A"]] as const) {
      const server = conflicted(serverText, localText);
      const inMap = [...yDocToDocument(server).nodes.values()].map((node) => `${node.level} ${node.title}`).sort();
      const inFile = [...reload(server).nodes.values()].map((node) => `${node.level} ${node.title}`).sort();
      expect(inFile).toEqual(inMap);
      // The Markdown text parser that the file tools use sees the same headings.
      const headings = flattenHeadings(parseHeadingTree(serializeToMarkdown(yDocToDocument(server))));
      expect(headings.map((heading) => heading.title)).toHaveLength(inMap.length);
    }
  });

  test("discarding the copy in the file text removes only the copy, not its neighbours", () => {
    const server = conflicted(OPEN, "Text A");
    const markdown = serializeToMarkdown(yDocToDocument(server));
    const copy = flattenHeadings(parseHeadingTree(markdown)).find((heading) => heading.title.startsWith("Konflikt:"));
    expect(copy).toBeDefined();
    const remaining = flattenHeadings(parseHeadingTree(deleteHeadingBranch(markdown, copy!.id))).map((heading) => heading.title);
    expect(remaining).toEqual(["Wurzel", "Alpha", "Beta", "Gamma"]);
  });

  // Not reproducible (#863, case 1): discarding in the map removes the copy and its own subtree only.
  test.each(["Alpha", "Beta", "Gamma", "Wurzel"])("discarding the copy of %s in the map keeps every other node", (title) => {
    const server = documentToYDoc(parseFile("offline.md", FILE));
    const id = [...yDocToDocument(server).nodes.values()].find((node) => node.title === title)!.id;
    const current = yDocToDocument(server).nodes.get(id)!.content;
    const base = Y.encodeStateAsUpdate(server);
    const a = replica(server);
    const b = replica(server);
    yUpdateContentDiff(a, id, current, "lokal");
    yUpdateContentDiff(b, id, current, "Raum");
    planOfflineMerge(server, { base, local: Y.encodeStateAsUpdate(b), device: "Gerät B", at: AT_A }).commit();
    planOfflineMerge(server, { base, local: Y.encodeStateAsUpdate(a), device: "Gerät A", at: AT_B }).commit();
    const before = [...yDocToDocument(server).nodes.values()].filter((node) => !node.title.startsWith("Konflikt:")).map((node) => node.id).sort();
    const copy = listConflictCopies(yDocToDocument(server))[0]!;
    yResolveConflict(server, copy.id, "discard");
    const after = yDocToDocument(server);
    expect([...after.nodes.keys()].sort()).toEqual(before);
    expect(listConflictCopies(after)).toEqual([]);
    expect(reload(server).nodes.size).toBe(after.nodes.size);
  });
});

/**
 * The CRDT merge takes one seed's node entry as a whole, with its child list. In cloud mode room and
 * clients seed the same file under different ids (the app's document carries `storage.permission`),
 * so a node one side added can drop out of its parent's list and vanish from the map (#492).
 */
describe("offline merge between two seeds of the same file", () => {
  const seedId = (doc: Y.Doc) => [...Y.decodeStateVector(Y.encodeStateVector(doc)).keys()][0]!;

  /** Two seeds of the file that differ only in `storage`; `high` wins the CRDT merge over `low`. */
  function twoSeeds(): { low: Y.Doc; high: Y.Doc } {
    const seed = (version: number) => documentToYDoc({
      ...parseFile("offline.md", MARKDOWN),
      storage: { mode: "database" as const, documentId: "doc", workspaceId: "ws", version },
    });
    const first = seed(1);
    let version = 2;
    let second = seed(version);
    while (seedId(second) === seedId(first)) second = seed(++version);
    return seedId(first) < seedId(second) ? { low: first, high: second } : { low: second, high: first };
  }

  const rootChildren = (doc: Y.Doc) => {
    const document = yDocToDocument(doc);
    return document.nodes.get("root")!.children.map((id) => document.nodes.get(id)?.title);
  };

  const merge = (server: Y.Doc, base: Uint8Array, local: Y.Doc) =>
    planOfflineMerge(server, { base, local: Y.encodeStateAsUpdate(local), device: "Gerät A", at: AT_A }).commit();

  test("a node the device added offline stays when the room's seed wins", () => {
    const { low, high } = twoSeeds();
    const device = replica(low);
    const base = Y.encodeStateAsUpdate(device);
    const server = replica(low);
    // Another client's seed reaches the room while the device is offline.
    Y.applyUpdate(server, Y.encodeStateAsUpdate(high));
    yRenameNode(device, "alpha", "Alpha-A");
    yAddNode(device, "root", "Delta", "", 1);

    merge(server, base, device);

    expect(rootChildren(server)).toEqual(["Alpha-A", "Delta", "Beta", "Gamma"]);
    sync(server, device);
    expect(rootChildren(device)).toEqual(["Alpha-A", "Delta", "Beta", "Gamma"]);
  });

  test("a node the room added stays when the device's seed wins", () => {
    const { low, high } = twoSeeds();
    const server = replica(low);
    yAddNode(server, "root", "Delta");
    // The device went offline before the room's history reached it: it only knows its own seed.
    const device = replica(high);
    const base = Y.encodeStateAsUpdate(device);
    yRenameNode(device, "alpha", "Alpha-B");

    merge(server, base, device);

    expect(rootChildren(server)).toEqual(["Alpha-B", "Beta", "Gamma", "Delta"]);
  });

  test("an added branch is listed once, also when it is delivered again", () => {
    const { low, high } = twoSeeds();
    const device = replica(low);
    const base = Y.encodeStateAsUpdate(device);
    const server = replica(low);
    Y.applyUpdate(server, Y.encodeStateAsUpdate(high));
    const delta = yAddNode(device, "root", "Delta");
    const epsilon = yAddNode(device, delta, "Epsilon");

    merge(server, base, device);
    merge(server, base, device);

    expect(rootChildren(server)).toEqual(["Alpha", "Beta", "Gamma", "Delta"]);
    expect(yDocToDocument(server).nodes.get(delta)!.children).toEqual([epsilon]);
  });

  test("a node the room deleted is not listed again", () => {
    const { high } = twoSeeds();
    const server = replica(high);
    server.clientID = 1;
    const delta = yAddNode(server, "root", "Delta");
    // A client that opened the map after the addition built every entry anew, under a lower id than `high`.
    let later: Y.Doc;
    let version = 10;
    do {
      const document = yDocToDocument(server);
      later = documentToYDoc({ ...document, storage: { ...document.storage!, version: version++ } });
    } while (seedId(later) >= seedId(high));
    const device = replica(server);
    Y.applyUpdate(device, Y.encodeStateAsUpdate(later));
    const base = Y.encodeStateAsUpdate(device);
    yDeleteNode(server, delta);
    yRenameNode(device, "alpha", "Alpha-B");

    merge(server, base, device);

    expect(rootChildren(server)).toEqual(["Alpha-B", "Beta", "Gamma"]);
  });
});

/** #861: one side's whole metadata set must not displace the other side's change. */
describe("metadata changed on both sides (#861)", () => {
  /** Shared history; both Yjs client id orders, because the plain CRDT merge picks its winner by them. */
  function bothSides(room: (doc: Y.Doc) => void, device: (doc: Y.Doc) => void, deviceWinsTies: boolean) {
    const server = documentToYDoc(parseFile("offline.md", MARKDOWN));
    yUpdateNodeMetadata(server, "alpha", { kind: "task", status: "open", assignee: "Mia" });
    const base = Y.encodeStateAsUpdate(server);
    const client = replica(server);
    server.clientID = deviceWinsTies ? 1000 : 2000;
    client.clientID = deviceWinsTies ? 2000 : 1000;
    room(server);
    device(client);
    const plan = planOfflineMerge(server, { base, local: Y.encodeStateAsUpdate(client), device: "Gerät A", at: AT_A });
    plan.commit();
    return { plan, doc: yDocToDocument(server) };
  }

  for (const deviceWinsTies of [true, false]) {
    const order = deviceWinsTies ? "device id higher" : "room id higher";

    test(`different fields: the node keeps both changes (${order})`, () => {
      const { plan, doc } = bothSides(
        (room) => yUpdateNodeMetadata(room, "alpha", { kind: "task", status: "done", assignee: "Mia" }),
        (device) => yUpdateNodeMetadata(device, "alpha", { kind: "task", status: "open", assignee: "Mia", due: "2026-12-24" }),
        deviceWinsTies,
      );
      expect(plan.conflicts).toEqual([]);
      expect(doc.nodes.get("alpha")!.metadata).toEqual({ kind: "task", status: "done", assignee: "Mia", due: "2026-12-24" });
    });

    test(`the same field: the value that reached the server last stays, a removed field stays removed (${order})`, () => {
      const { doc } = bothSides(
        (room) => yUpdateNodeMetadata(room, "alpha", { kind: "task", status: "done", assignee: "Mia", due: "2026-12-30" }),
        (device) => yUpdateNodeMetadata(device, "alpha", { kind: "task", status: "blocked" }),
        deviceWinsTies,
      );
      expect(doc.nodes.get("alpha")!.metadata).toEqual({ kind: "task", status: "blocked", due: "2026-12-30" });
    });
  }
});

/** #861: the same for a node in a text conflict, when room and device built the note on their own. */
describe("metadata of a node in conflict, independent histories (#861)", () => {
  test("the node keeps the status the room set, next to the device's text", () => {
    for (let run = 0; run < 40; run++) {
      const client = documentToYDoc(parseFile("offline.md", MARKDOWN.replace("updated: 2026-11-20", `updated: 2026-11-${21 + (run % 8)}`)));
      const base = Y.encodeStateAsUpdate(client);
      const server = documentToYDoc(parseFile("offline.md", MARKDOWN));
      yRenameNode(server, "alpha", "Alpha Raum");
      yUpdateNodeMetadata(server, "alpha", { kind: "task", status: "done" });
      yRenameNode(client, "alpha", "Alpha Gerät");
      const plan = planOfflineMerge(server, { base, local: Y.encodeStateAsUpdate(client), device: "Gerät A", at: AT_A });
      plan.commit();
      const doc = yDocToDocument(server);
      expect(plan.conflicts).toHaveLength(1);
      expect(doc.nodes.get("alpha")!.title).toBe("Alpha Gerät");
      expect({ run, metadata: doc.nodes.get("alpha")!.metadata }).toEqual({ run, metadata: { kind: "task", status: "done" } });
      expect(listConflictCopies(doc)).toHaveLength(1);
    }
  });
});

/** #861: the device built the same note with other node ids (file mode saves none). */
describe("same note under other node ids (#861)", () => {
  const FOREIGN = MARKDOWN.replace(/bloommd:id=(\w+)/g, "bloommd:id=fremd-$1");
  const open = () => {
    const server = documentToYDoc(parseFile("offline.md", MARKDOWN));
    const client = documentToYDoc(parseFile("offline.md", FOREIGN));
    return { server, client, base: Y.encodeStateAsUpdate(client) };
  };
  const merge = (server: Y.Doc, base: Uint8Array, client: Y.Doc) =>
    planOfflineMerge(server, { base, local: Y.encodeStateAsUpdate(client), device: "Gerät A", at: AT_A });

  test("the device's changes land on the room's nodes; no second copy of the note", () => {
    const { server, client, base } = open();
    yRenameNode(client, "fremd-alpha", "Alpha neu");
    yUpdateContentDiff(client, "fremd-beta", "", "Text");
    yUpdateNodeMetadata(client, "fremd-beta", { kind: "task", relations: [{ target: "fremd-alpha", label: "folgt" }] });
    yDeleteNode(client, "fremd-gamma");
    const delta = yAddNode(client, "fremd-root", "Delta");

    const plan = merge(server, base, client);
    expect(plan.rebased).toBe(true);
    expect(plan.conflicts).toEqual([]);
    plan.commit();

    const doc = yDocToDocument(server);
    expect(doc.rootId).toBe("root");
    expect([...doc.nodes.keys()].sort()).toEqual(["alpha", "beta", delta, "root"].sort());
    expect(doc.nodes.get("root")!.children).toEqual(["alpha", "beta", delta]);
    expect(doc.nodes.get("alpha")!.title).toBe("Alpha neu");
    expect(doc.nodes.get("beta")!.content).toBe("Text");
    expect(doc.nodes.get("beta")!.metadata?.relations).toEqual([{ target: "alpha", label: "folgt" }]);
    expect(doc.nodes.get(delta)!.parentId).toBe("root");
  });

  test("delivered a second time, it changes nothing", () => {
    const { server, client, base } = open();
    yRenameNode(client, "fremd-alpha", "Alpha neu");
    merge(server, base, client).commit();

    const again = merge(server, base, client);
    expect(again.rebased).toBe(true);
    expect(again.changed).toBe(false);
  });

  test("the room changed the note as well: still an identity conflict, the room stays as it is", () => {
    const { server, client, base } = open();
    yRenameNode(server, "gamma", "Gamma im Raum");
    yRenameNode(client, "fremd-alpha", "Alpha neu");
    const before = titles(server);
    expect(() => merge(server, base, client)).toThrow(OfflineIdentityConflictError);
    expect(titles(server)).toEqual(before);
  });

  // The client's full state follows as a handshake answer; a note that differs outside the nodes
  // could overwrite the room's there, and a change the device made there would not be carried over.
  for (const [where, side] of [["room", "server"], ["device", "client"]] as const) {
    for (const [what, value] of [["preamble", "Neuer Vorspann"], ["frontmatter", { title: "Neuer Titel", id: "offline-1", created: "2026-11-20", updated: "2026-11-20" }]] as const) {
      test(`the ${what} changed on the ${where}: still an identity conflict`, () => {
        const docs = open();
        yRenameNode(docs.client, "fremd-alpha", "Alpha neu");
        docs[side].getMap("meta").set(what, value);
        const before = titles(docs.server);
        expect(() => merge(docs.server, docs.base, docs.client)).toThrow(OfflineIdentityConflictError);
        expect(titles(docs.server)).toEqual(before);
      });
    }
  }

  test("the device renamed the root, which retitles the note: both are carried over (#1211)", () => {
    const { server, client, base } = open();
    const { frontmatter } = yDocToDocument(client);
    yRenameNode(client, "fremd-root", "Neuer Titel");
    client.getMap("meta").set("frontmatter", { ...frontmatter, title: "Neuer Titel" });

    merge(server, base, client).commit();

    const doc = yDocToDocument(server);
    expect(doc.nodes.get("root")!.title).toBe("Neuer Titel");
    expect(doc.frontmatter.title).toBe("Neuer Titel");
  });
});

describe("planOfflineMerge: own edits the device's Y.Doc lost to a received value (#1099)", () => {
  /** The device writes "Eigen", another client writes "Fremd" on the same node, only the other one is in the room. */
  function lost() {
    const server = documentToYDoc(parseFile("offline.md", MARKDOWN));
    server.clientID = 1;
    const base = Y.encodeStateAsUpdate(server);
    const device = replica(server);
    device.clientID = 100; // lower than the other client: the other value wins in Yjs
    const other = replica(server);
    other.clientID = 200;
    yRenameNode(device, "alpha", "Eigen");
    const ownEdits = Y.encodeStateAsUpdate(device);
    yRenameNode(other, "alpha", "Fremd");
    Y.applyUpdate(server, Y.encodeStateAsUpdate(other));
    Y.applyUpdate(device, Y.encodeStateAsUpdate(other));
    expect(yDocToDocument(device).nodes.get("alpha")!.title).toBe("Fremd");
    return { server, base, device, ownEdits };
  }
  const run = (extra: { sharedHistory?: boolean; ownEdits?: Uint8Array | undefined }) => {
    const { server, base, device, ownEdits } = lost();
    const plan = planOfflineMerge(server, {
      base,
      local: Y.encodeStateAsUpdate(device),
      device: "Laptop",
      at: AT_A,
      sharedHistory: extra.sharedHistory ?? true,
      ownEdits: "ownEdits" in extra ? extra.ownEdits : ownEdits,
    });
    plan.commit();
    return { plan, server };
  };

  test("the own value stays in the node, the received value becomes the conflict copy", () => {
    const { plan, server } = run({});
    expect(plan.conflicts).toHaveLength(1);
    expect(yDocToDocument(server).nodes.get("alpha")!.title).toBe("Eigen");
    expect(listConflictCopies(yDocToDocument(server)).map((copy) => copy.title)).toEqual([expect.stringContaining("Fremd")]);
  });

  test("without own edits the result is as before: only the received value", () => {
    const { plan, server } = run({ ownEdits: undefined });
    expect(plan.conflicts).toEqual([]);
    expect(yDocToDocument(server).nodes.get("alpha")!.title).toBe("Fremd");
    expect(listConflictCopies(yDocToDocument(server))).toEqual([]);
  });

  test("own edits count only for a device that names the room's history", () => {
    const { plan, server } = run({ sharedHistory: false });
    expect(plan.conflicts).toEqual([]);
    expect(yDocToDocument(server).nodes.get("alpha")!.title).toBe("Fremd");
  });

  test("own edits that show the value the room has make no conflict", () => {
    const { server, base, device } = lost();
    const same = replica(documentToYDoc(parseFile("offline.md", MARKDOWN)));
    same.clientID = 100;
    Y.applyUpdate(same, base);
    yRenameNode(same, "alpha", "Fremd"); // the own edit and the room's value are the same words
    const plan = planOfflineMerge(server, {
      base, local: Y.encodeStateAsUpdate(device), device: "Laptop", at: AT_A, sharedHistory: true, ownEdits: Y.encodeStateAsUpdate(same),
    });
    expect(plan.conflicts).toEqual([]);
  });

  // Text edits at different places: Yjs keeps both, the device shows both. The own edits hold only
  // the own part, so a text comparison alone would call the own value lost.
  for (const deviceId of [100, 300]) {
    test(`texts changed at different places keep both changes in the node (device ${deviceId})`, () => {
      const server = documentToYDoc(parseFile("offline.md", MARKDOWN));
      server.clientID = 1;
      yUpdateContentDiff(server, "alpha", "", "Alter Text");
      const base = Y.encodeStateAsUpdate(server);
      const device = replica(server);
      device.clientID = deviceId;
      const other = replica(server);
      other.clientID = 200;
      yUpdateContentDiff(device, "alpha", "Alter Text", "Neu Alter Text");
      const ownEdits = Y.encodeStateAsUpdate(device);
      yUpdateContentDiff(other, "alpha", "Alter Text", "Alter Text Ende");
      Y.applyUpdate(server, Y.encodeStateAsUpdate(other));
      Y.applyUpdate(device, Y.encodeStateAsUpdate(other));
      expect(yDocToDocument(device).nodes.get("alpha")!.content).toBe("Neu Alter Text Ende");
      const plan = planOfflineMerge(server, {
        base, local: Y.encodeStateAsUpdate(device), device: "Laptop", at: AT_A, sharedHistory: true, ownEdits,
      });
      plan.commit();
      expect(yDocToDocument(server).nodes.get("alpha")!.content).toBe("Neu Alter Text Ende");
      // The own value is not lost, so the own-edits path adds nothing: the conflict is the one the
      // plain comparison finds (the device's text against the room's).
      expect(plan.conflicts).toHaveLength(1);
      expect(plan.conflicts[0]!.local.content).toBe("Neu Alter Text Ende");
      expect(listConflictCopies(yDocToDocument(server))).toHaveLength(1);
    });
  }

  test("delivered again, the second run changes nothing", () => {
    const { server, base, device, ownEdits } = lost();
    const input = { base, local: Y.encodeStateAsUpdate(device), device: "Laptop", at: AT_A, sharedHistory: true, ownEdits };
    planOfflineMerge(server, input).commit();
    const after = Y.encodeStateAsUpdate(server);
    // The second delivery: the room has the entry now, so the server finds no own edits to send along.
    const again = planOfflineMerge(server, { ...input, ownEdits: undefined });
    expect(again.changed).toBe(false);
    expect(Y.encodeStateAsUpdate(server)).toEqual(after);
  });
});

describe("a node built twice under the same id (#1286)", () => {
  /** The device adds a node; the room gets the same id by another way, with `theirs` as text. */
  function twice(mine: string, theirs: string) {
    const server = documentToYDoc(parseFile("offline.md", MARKDOWN));
    const base = Y.encodeStateAsUpdate(server);
    const device = replica(server);
    const added = `${MARKDOWN}\n## Neu <!-- bloommd:id=neu -->\n`;
    const room = documentToYDoc(parseFile("offline.md", theirs ? `${added}\n${theirs}\n` : added));
    const other = documentToYDoc(parseFile("offline.md", mine ? `${added}\n${mine}\n` : added));
    // Entries built on their own: neither doc ever saw the other's.
    Y.applyUpdate(server, Y.encodeStateAsUpdate(room, Y.encodeStateVector(server)));
    const merge = (target: Y.Doc) => planOfflineMerge(target, { base, local: Y.encodeStateAsUpdate(device), device: "Gerät A", at: AT_A });
    Y.applyUpdate(device, Y.encodeStateAsUpdate(other, Y.encodeStateVector(device)));
    return { server, merge };
  }
  const texts = (doc: Y.Doc) => [...yDocToDocument(doc).nodes.values()].filter((node) => node.title.includes("Neu")).map((node) => node.content.trim()).sort();

  for (const [label, mine, theirs] of [
    ["the device wrote on", "Frau X. Wegen Rechnung.", "Frau X."],
    ["the room cut", "Frau X. Bitte bis Freitag.", "Frau X."],
  ] as const) {
    test(`${label}: both versions stay`, () => {
      const { server, merge } = twice(mine, theirs);
      merge(server).commit();
      expect(texts(server)).toEqual([theirs, mine].sort());
    });
  }

  test("equal entries are one node", () => {
    const { server, merge } = twice("Frau X.", "Frau X.");
    const plan = merge(server);
    expect(plan.conflicts).toEqual([]);
    plan.commit();
    expect(texts(server)).toEqual(["Frau X."]);
  });

  test("another text stays as a copy, and a repeated delivery adds none", () => {
    const { server, merge } = twice("Text von A.", "Text von B.");
    merge(server).commit();
    expect(texts(server)).toEqual(["Text von A.", "Text von B."]);
    merge(server).commit();
    expect(texts(server).filter((text) => text === "Text von A.")).toHaveLength(1);
  });

  test("an entry both docs share is left to the CRDT", () => {
    const server = documentToYDoc(parseFile("offline.md", MARKDOWN));
    const base = Y.encodeStateAsUpdate(server);
    const device = replica(server);
    const id = yAddNode(device, "root", "Neu");
    Y.applyUpdate(server, Y.encodeStateAsUpdate(device));
    yRenameNode(server, id, "Neu von B");
    const plan = planOfflineMerge(server, { base, local: Y.encodeStateAsUpdate(device), device: "Gerät A", at: AT_A });
    expect(plan.conflicts).toEqual([]);
    plan.commit();
    expect(yDocToDocument(server).nodes.get(id)!.title).toBe("Neu von B");
  });
});

describe("a node the room replaced after it had seen the device's entry (#1324)", () => {
  const open = { kind: "task", status: "open" } as const;
  const done = { kind: "task", status: "done" } as const;
  const node = (doc: Y.Doc, id: string) => yDocToDocument(doc).nodes.get(id)!;
  /** Writes `patch` over the node as a new entry, as a full write of the room does. */
  const replace = (doc: Y.Doc, id: string, patch: Partial<MindMapNode>) =>
    yReplaceNodeEntry(doc, id, { ...node(doc, id), ...patch });

  /** The device adds a task after the base and the room receives it. */
  function seen() {
    const server = documentToYDoc(parseFile("offline.md", MARKDOWN));
    const base = Y.encodeStateAsUpdate(server);
    const device = replica(server);
    const id = yAddNode(device, "root", "Neu");
    yUpdateContentDiff(device, id, "", "alt");
    yUpdateNodeMetadata(device, id, open);
    Y.applyUpdate(server, Y.encodeStateAsUpdate(device));
    const merge = (authors?: Map<string, ConflictAuthor>, room = server) =>
      planOfflineMerge(room, { base, local: Y.encodeStateAsUpdate(device), device: "Gerät A", at: AT_A, authors });
    return { server, device, id, merge };
  }
  const copies = (doc: Y.Doc) => listConflictCopies(yDocToDocument(doc)).map(({ title, content, device }) => ({ title, content, device }));

  test("the node keeps the room's state, the device's state stays as a copy", () => {
    const { server, device, id, merge } = seen();
    replace(server, id, { title: "Neu fertig", content: "neu", metadata: done });
    yRenameNode(device, "beta", "Beta vom Gerät");
    const authors = new Map<string, ConflictAuthor>();
    merge(authors).commit();
    expect(node(server, id)).toMatchObject({ title: "Neu fertig", content: "neu", metadata: done });
    expect(copies(server)).toEqual([{ title: "Neu", content: "alt", device: "Gerät A" }]);
    expect(node(server, "beta").title).toBe("Beta vom Gerät");
    expect(authors.has(id)).toBe(false);
    merge(authors).commit();
    expect(node(server, id).title).toBe("Neu fertig");
    expect(copies(server)).toHaveLength(1);
  });

  test("replaced several times, and read back from an encoded state", () => {
    const { server, device, id, merge } = seen();
    for (const content of ["zwei", "drei", "neu"]) replace(server, id, { content });
    const stored = replica(server);
    yRenameNode(device, "beta", "Beta vom Gerät");
    merge(undefined, stored).commit();
    expect(node(stored, id).content).toBe("neu");
    expect(copies(stored).map((copy) => copy.content)).toEqual(["alt"]);
  });

  test("what the device wrote into its entry afterwards stays in the node, the room's state as a copy", () => {
    const { server, device, id, merge } = seen();
    replace(server, id, { content: "neu" });
    yUpdateContentDiff(device, id, "alt", "alt und weiter");
    merge().commit();
    expect(node(server, id).content).toBe("alt und weiter");
    expect(copies(server).map((copy) => copy.content)).toEqual(["neu"]);
  });

  /** A save of the whole note into the room, as the API save and a restore do: every entry is new. */
  const rewrite = (doc: Y.Doc) => documentToYDoc(yDocToDocument(doc), doc);

  test("a full write that changed nothing leaves what the device typed afterwards in the node", () => {
    const { server, device, id, merge } = seen();
    rewrite(server);
    yUpdateContentDiff(device, id, "alt", "alt und neue Eingabe");
    yUpdateNodeMetadata(device, id, done);
    merge().commit();
    expect(node(server, id)).toMatchObject({ content: "alt und neue Eingabe", metadata: done });
  });

  test("a full write that changed nothing leaves what the device deleted afterwards out of the node", () => {
    const { server, device, id, merge } = seen();
    rewrite(server);
    yUpdateContentDiff(device, id, "alt", "al");
    // A deletion alone is nothing the CRDT sees; the device brings something else too.
    yRenameNode(device, "beta", "Beta vom Gerät");
    merge().commit();
    expect(node(server, id).content).toBe("al");
    expect(copies(server).map((copy) => copy.content)).toEqual(["alt"]);
  });

  test("a deletion the room had seen does not keep the room's new text out of the node", () => {
    const { server, device, id, merge } = seen();
    yUpdateContentDiff(device, id, "alt", "al");
    Y.applyUpdate(server, Y.encodeStateAsUpdate(device));
    replace(server, id, { content: "neu" });
    yRenameNode(device, "beta", "Beta vom Gerät");
    merge().commit();
    expect(node(server, id).content).toBe("neu");
    expect(copies(server).map((copy) => copy.content)).toEqual(["al"]);
  });

  test("both places stay, and so does a node the device added below", () => {
    const { server, device, id, merge } = seen();
    replace(server, id, { content: "neu", parentId: "alpha" });
    (server.getMap<Y.Map<unknown>>("nodes").get("alpha")!.get("children") as Y.Array<string>).push([id]);
    const child = yAddNode(device, id, "Kind");
    merge().commit();
    const copy = listConflictCopies(yDocToDocument(server))[0]!;
    expect(node(server, id).parentId).toBe("alpha");
    expect(node(server, copy.id).parentId).toBe("root");
    expect(node(server, child).parentId).toBe(id);
    expect(node(server, id).children).toContain(child);
  });

  test("a device that replaced the shared entry too is not behind the room", () => {
    const { server, device, id, merge } = seen();
    replace(server, id, { content: "vom Raum" });
    replace(device, id, { content: "vom Gerät" });
    merge().commit();
    expect(node(server, id).content).toBe("vom Gerät");
    expect(copies(server).map((copy) => copy.content)).toEqual(["vom Raum"]);
  });
});

describe("a node built twice that only differs in what saving drops (#1286)", () => {
  const task = { kind: "task", status: "open", due: "2026-12-31", assignee: "X" } as const;
  type Side = { title?: string; content?: string; metadata?: MindMapNodeMetadata };
  /** The device and the room add a node under the same id, each on its own. */
  function twice(mine: Side, theirs: Side) {
    const server = documentToYDoc(parseFile("offline.md", MARKDOWN));
    const base = Y.encodeStateAsUpdate(server);
    const build = ({ title = "Neu", content = "", metadata }: Side) => {
      const doc = replica(server);
      const parent = yDocToDocument(doc).rootId;
      const node = { id: "neu", parentId: parent, level: 2, title, content, children: [], ...(metadata ? { metadata } : {}) };
      yReplaceNodeEntry(doc, "neu", node);
      const root = doc.getMap<Y.Map<unknown>>("nodes").get(parent)!.get("children") as Y.Array<string>;
      root.push(["neu"]);
      return doc;
    };
    const device = build(mine);
    Y.applyUpdate(server, Y.encodeStateAsUpdate(build(theirs), Y.encodeStateVector(server)));
    return planOfflineMerge(server, { base, local: Y.encodeStateAsUpdate(device), device: "Gerät A", at: AT_A });
  }

  for (const [label, mine, theirs] of [
    ["a line break at the end of the text", { content: "a\n" }, { content: "a" }],
    ["a space at the end of the text", { content: "a " }, { content: "a" }],
    ["a blank line before the text", { content: "\na" }, { content: "a" }],
    ["several blank lines", { content: "a\n\n\n\nb" }, { content: "a\n\nb" }],
    ["a space at the end of the title", { title: "Neu " }, {}],
    ["an empty relation list", { metadata: { ...task, relations: [] } }, { metadata: task }],
  ] as [string, Side, Side][]) {
    test(`${label}: no copy`, () => {
      expect(twice(mine, theirs).conflicts).toEqual([]);
      expect(twice(theirs, mine).conflicts).toEqual([]);
    });
  }

  for (const [label, mine, theirs] of [
    ["blank lines inside a code block", { content: "```\na\n\n\nb\n```" }, { content: "```\na\n\nb\n```" }],
    ["a space at the end of a code line", { content: "```\na \nb\n```" }, { content: "```\na\nb\n```" }],
    ["a hard line break", { content: "a  \nb" }, { content: "a\nb" }],
    ["a new paragraph", { content: "a\n\nb" }, { content: "a\nb" }],
    ["a space inside the title", { title: "Neu  x" }, { title: "Neu x" }],
    ["a heading inside the text", { content: "a\n\n## b" }, { content: "a\n\n## c" }],
    ["a heading against none", { content: "a\n\n## b" }, { content: "a" }],
    ["an underlined heading", { content: "a\n\nb\n---" }, { content: "a" }],
    ["a line break inside the title", { title: "Neu\nb" }, { content: "b" }],
    ["another reference target", { content: "[x]\n\n[x]: https://a.example" }, { content: "[x]\n\n[x]: https://b.example" }],
    ["a metadata comment inside the title", { title: 'Neu <!-- bloommd:meta={"kind":"task"} -->', metadata: task }, { metadata: { kind: "task" } }],
    ["a relation", { metadata: { ...task, relations: [{ target: "root" }] } }, { metadata: { ...task, relations: [] } }],
    // Code is taken literally, but reading a note removes these backslashes: compared as written.
    ["an escaped wiki link in a code block", { content: "```\n\\[\\[a]]\n```" }, { content: "```\n[[a]]\n```" }],
    ["an escaped task box in a code block", { content: "```\n- \\[x] a\n```" }, { content: "```\n- [x] a\n```" }],
    ["an escaped callout in a code block", { content: "```\n> \\[!NOTE]\n```" }, { content: "```\n> [!NOTE]\n```" }],
    // Reading a note drops or cuts these values, so metadata is compared as it is stored.
    ["a long assignee", { metadata: { ...task, assignee: `${"a".repeat(130)}1` } }, { metadata: { ...task, assignee: `${"a".repeat(130)}2` } }],
    ["an invalid due date", { metadata: { ...task, due: "soon" } }, { metadata: { ...task, due: "later" } }],
    ["an invalid status", { metadata: { ...task, status: "a" as "open" } }, { metadata: { ...task, status: "b" as "open" } }],
    ["a blocker on a task that is not blocked", { metadata: { ...task, blockedBy: "a" } }, { metadata: task }],
    ["an unknown field", { metadata: { ...task, extra: "a" } as MindMapNodeMetadata }, { metadata: task }],
    ["an unknown kind", { metadata: { ...task, kind: "new" as "task" } }, { metadata: { ...task, kind: "new" as "task", assignee: "Y" } }],
  ] as [string, Side, Side][]) {
    test(`${label}: a copy`, () => {
      expect(twice(mine, theirs).conflicts).toHaveLength(1);
      expect(twice(theirs, mine).conflicts).toHaveLength(1);
    });
  }
});

describe("what a device brings into an entry the room has written anew (#1567, #1568)", () => {
  const node = (doc: Y.Doc, id: string) => yDocToDocument(doc).nodes.get(id)!;
  const copies = (doc: Y.Doc) => listConflictCopies(yDocToDocument(doc)).map(({ originalId, content }) => ({ originalId, content }));
  /** A save of the whole note into the room, as the API save and a restore do: every entry is new. */
  const rewrite = (doc: Y.Doc, change?: (document: ReturnType<typeof yDocToDocument>) => void) => {
    const document = yDocToDocument(doc);
    change?.(document);
    documentToYDoc(document, doc);
  };
  /** Room and device share a node `alpha` with the text "alt". */
  function shared() {
    const server = documentToYDoc(parseFile("offline.md", MARKDOWN));
    yUpdateContentDiff(server, "alpha", "", "alt");
    const base = Y.encodeStateAsUpdate(server);
    const device = replica(server);
    const plan = (extra: { base?: Uint8Array; deviceBase?: Uint8Array } = {}) =>
      planOfflineMerge(server, { base, local: Y.encodeStateAsUpdate(device), device: "Gerät A", at: AT_A, sharedHistory: true, ...extra });
    const deliver = () => Y.applyUpdate(server, Y.encodeStateAsUpdate(device));
    return { server, device, base, plan, deliver };
  }
  /** The device adds a node after the base, the room receives it and then writes itself anew. */
  function added() {
    const all = shared();
    const id = yAddNode(all.device, "root", "Neu");
    yUpdateContentDiff(all.device, id, "", "alt");
    all.deliver();
    rewrite(all.server);
    return { ...all, id };
  }
  /** Merges twice: the second delivery must not add anything. */
  function merge(plan: () => ReturnType<typeof planOfflineMerge>) {
    const first = plan();
    if (first.changed) first.commit();
    const second = plan();
    if (second.changed) second.commit();
  }

  test("#1567: a pure deletion after an unchanged full write is taken into the node", () => {
    const { server, device, plan } = shared();
    rewrite(server);
    yUpdateContentDiff(device, "alpha", "alt", "al");
    merge(plan);
    expect(node(server, "alpha").content).toBe("al");
    expect(copies(server)).toEqual([]);
  });

  test("#1567: a pure deletion against a node the full write changed stays visible as a copy", () => {
    const { server, device, plan } = shared();
    rewrite(server, (document) => { document.nodes.get("alpha")!.content = "vom Raum"; });
    yUpdateContentDiff(device, "alpha", "alt", "al");
    merge(plan);
    expect(node(server, "alpha").content).toBe("vom Raum");
    expect(copies(server)).toEqual([{ originalId: "alpha", content: "al" }]);
  });

  test("#1567: a pure deletion in a node added since the base stays visible as a copy", () => {
    const { server, device, id, plan } = added();
    yUpdateContentDiff(device, id, "alt", "al");
    merge(plan);
    expect(node(server, id).content).toBe("alt");
    expect(copies(server)).toEqual([{ originalId: id, content: "al" }]);
  });

  test("#1568: input that reached the room before the merge stays visible as a copy", () => {
    const { server, device, plan, deliver } = shared();
    rewrite(server);
    yUpdateContentDiff(device, "alpha", "alt", "alt und Eingabe");
    deliver();
    merge(plan);
    expect(node(server, "alpha").content).toBe("alt");
    expect(copies(server)).toEqual([{ originalId: "alpha", content: "alt und Eingabe" }]);
  });

  test("#1568: also when the change log has moved the common state past the input", () => {
    const { server, device, base, plan, deliver } = shared();
    rewrite(server);
    yUpdateContentDiff(device, "alpha", "alt", "alt und Eingabe");
    deliver();
    merge(() => plan({ base: Y.encodeStateAsUpdate(device), deviceBase: base }));
    expect(copies(server)).toEqual([{ originalId: "alpha", content: "alt und Eingabe" }]);
  });

  test("#1568: also when the device brings something else as well", () => {
    const { server, device, base, plan, deliver } = shared();
    rewrite(server);
    yUpdateContentDiff(device, "alpha", "alt", "alt und Eingabe");
    deliver();
    const logged = Y.encodeStateAsUpdate(device);
    yRenameNode(device, "beta", "Beta vom Gerät");
    merge(() => plan({ base: logged, deviceBase: base }));
    expect(node(server, "beta").title).toBe("Beta vom Gerät");
    expect(copies(server)).toEqual([{ originalId: "alpha", content: "alt und Eingabe" }]);
  });

  test("#1568: input in a node added since the base stays visible as a copy", () => {
    const { server, device, id, plan, deliver } = added();
    yUpdateContentDiff(device, id, "alt", "alt und Eingabe");
    deliver();
    merge(plan);
    expect(node(server, id).content).toBe("alt");
    expect(copies(server)).toEqual([{ originalId: id, content: "alt und Eingabe" }]);
  });

  test("#1568: a status set on the old entry stays visible on a copy", () => {
    const { server, device, plan, deliver } = shared();
    rewrite(server);
    yUpdateNodeMetadata(device, "alpha", { kind: "task", status: "done" });
    deliver();
    merge(plan);
    const copy = listConflictCopies(yDocToDocument(server));
    expect(copy).toHaveLength(1);
    expect(node(server, copy[0]!.id).metadata).toMatchObject({ kind: "task", status: "done" });
  });

  test.each([
    ["a status", { kind: "task", status: "done" }],
    ["status and due date", { kind: "task", status: "done", due: "2027-01-15" }],
  ] as const)("%s set offline goes into the node without a second copy of the task", (_name, metadata) => {
    const { server, device, plan } = shared();
    rewrite(server);
    yUpdateNodeMetadata(device, "alpha", metadata);
    merge(plan);
    expect(node(server, "alpha").metadata).toMatchObject(metadata);
    expect(copies(server)).toEqual([]);
  });

  test("a status set offline needs no copy of the old title after the room renamed the node", () => {
    const { server, device, plan } = shared();
    rewrite(server, (document) => { document.nodes.get("alpha")!.title = "Alpha neu"; });
    yUpdateNodeMetadata(device, "alpha", { kind: "task", status: "done" });
    merge(plan);
    expect(node(server, "alpha").title).toBe("Alpha neu");
    expect(node(server, "alpha").metadata).toMatchObject({ kind: "task", status: "done" });
    expect(copies(server)).toEqual([]);
  });

  test("a status that had reached the old entry stays on a copy when the room renamed the node", () => {
    const { server, device, plan, deliver } = shared();
    rewrite(server, (document) => { document.nodes.get("alpha")!.title = "Alpha neu"; });
    yUpdateNodeMetadata(device, "alpha", { kind: "task", status: "done" });
    deliver();
    merge(plan);
    expect(listConflictCopies(yDocToDocument(server))).toHaveLength(1);
  });

  test("a merge running for another node adds no copy of an entry the device did not touch", () => {
    const { server, device, plan } = shared();
    rewrite(server, (document) => { document.nodes.get("alpha")!.content = "vom Raum"; });
    yRenameNode(device, "beta", "Beta vom Gerät");
    merge(plan);
    expect(node(server, "beta").title).toBe("Beta vom Gerät");
    expect(copies(server)).toEqual([]);
  });

  test("a device with nothing of its own gets no copy after a full write changed the node", () => {
    const { server, plan } = shared();
    rewrite(server, (document) => { document.nodes.get("alpha")!.content = "vom Raum"; });
    expect(plan().changed).toBe(false);
  });

  test("an edit another device took back, without a full write, is not brought back", () => {
    const { server, device, plan, deliver } = shared();
    yUpdateContentDiff(device, "alpha", "alt", "alt und Eingabe");
    deliver();
    yUpdateContentDiff(server, "alpha", "alt und Eingabe", "alt");
    expect(plan().changed).toBe(false);
  });

  describe("a pure text deletion after the room saved the whole note (#1567)", () => {
    const ORIGINAL = "Erster Absatz mit Details.\n\nZweiter Absatz, den das Gerät kürzt.";
    const CUT = "Erster Absatz mit Details.\n\nZweiter Absatz.";
    /** Every node has a text; the room and the device start from the same state. */
    function wholeNote() {
      const server = documentToYDoc(parseFile("offline.md", MARKDOWN));
      yUpdateContentDiff(server, "alpha", "", ORIGINAL);
      yUpdateContentDiff(server, "beta", "", "Text von Beta");
      yUpdateContentDiff(server, "gamma", "", "Text von Gamma");
      const base = Y.encodeStateAsUpdate(server);
      const device = replica(server);
      const plan = () => planOfflineMerge(server, { base, local: Y.encodeStateAsUpdate(device), device: "Gerät A", at: AT_A, sharedHistory: true });
      /** The save over the API: the note leaves as Markdown and every entry of the room is built anew. */
      const saveOverApi = (change?: (document: ReturnType<typeof yDocToDocument>) => void) => {
        const document = parseFile("offline.md", serializeForTransport(yDocToDocument(server)));
        change?.(document);
        documentToYDoc(document, server);
      };
      return { server, device, plan, saveOverApi };
    }
    const contents = (doc: Y.Doc) => Object.fromEntries(["alpha", "beta", "gamma"].map((id) => [id, node(doc, id).content]));

    test("the room has the whole note saved unchanged: the node shows the shortened text, nothing else moves", () => {
      const { server, device, plan, saveOverApi } = wholeNote();
      saveOverApi();
      yUpdateContentDiff(device, "alpha", ORIGINAL, CUT);
      merge(plan);
      expect(contents(server)).toEqual({ alpha: CUT, beta: "Text von Beta", gamma: "Text von Gamma" });
      expect(titles(server)).toEqual(["Alpha", "Beta", "Gamma", "Wurzel"]);
      expect(copies(server)).toEqual([]);
    });

    test("the room changed the text of the node itself: both versions stay, the device's as a copy", () => {
      const { server, device, plan, saveOverApi } = wholeNote();
      saveOverApi((document) => { document.nodes.get("alpha")!.content = "Erster Absatz neu vom Raum."; });
      yUpdateContentDiff(device, "alpha", ORIGINAL, CUT);
      merge(plan);
      expect(contents(server)).toEqual({ alpha: "Erster Absatz neu vom Raum.", beta: "Text von Beta", gamma: "Text von Gamma" });
      expect(copies(server)).toEqual([{ originalId: "alpha", content: CUT }]);
      const [copy] = listConflictCopies(yDocToDocument(server));
      expect(copy!.title).toBe("Alpha");
    });

    test("the room changed another node: the deletion still goes into its node, no node gets a copy", () => {
      const { server, device, plan, saveOverApi } = wholeNote();
      saveOverApi((document) => { document.nodes.get("beta")!.content = "Beta neu vom Raum"; });
      yUpdateContentDiff(device, "alpha", ORIGINAL, CUT);
      merge(plan);
      expect(contents(server)).toEqual({ alpha: CUT, beta: "Beta neu vom Raum", gamma: "Text von Gamma" });
      expect(copies(server)).toEqual([]);
    });

    test("a device that changed nothing adds nothing after the whole note was saved", () => {
      const { server, plan, saveOverApi } = wholeNote();
      saveOverApi();
      expect(plan().changed).toBe(false);
      expect(contents(server)).toEqual({ alpha: ORIGINAL, beta: "Text von Beta", gamma: "Text von Gamma" });
      expect(copies(server)).toEqual([]);
    });
  });
});

describe("adopting a conflict copy takes over its details (#1325)", () => {
  /** The room and the device add a node under the same id, each on its own: the copy holds the room's details. */
  function conflicted(mine: MindMapNodeMetadata | undefined, theirs: MindMapNodeMetadata | undefined) {
    const server = documentToYDoc(parseFile("offline.md", MARKDOWN));
    const base = Y.encodeStateAsUpdate(server);
    const build = (title: string, metadata: MindMapNodeMetadata | undefined) => {
      const doc = replica(server);
      const parent = yDocToDocument(doc).rootId;
      yReplaceNodeEntry(doc, "neu", { id: "neu", parentId: parent, level: 2, title, content: "", children: [], ...(metadata ? { metadata } : {}) });
      (doc.getMap<Y.Map<unknown>>("nodes").get(parent)!.get("children") as Y.Array<string>).push(["neu"]);
      return doc;
    };
    const device = build("Gerät", mine);
    Y.applyUpdate(server, Y.encodeStateAsUpdate(build("Raum", theirs), Y.encodeStateVector(server)));
    planOfflineMerge(server, { base, local: Y.encodeStateAsUpdate(device), device: "Gerät A", at: AT_A }).commit();
    return { server, copy: listConflictCopies(yDocToDocument(server))[0]! };
  }
  const metadataOf = (doc: Y.Doc) => yDocToDocument(doc).nodes.get("neu")!.metadata;

  test("status, due date, assignee and relations of the copy arrive on every replica", () => {
    const room: MindMapNodeMetadata = { kind: "task", status: "done", due: "2026-12-01", assignee: "Ada", relations: [{ target: "beta", label: "braucht" }] };
    const { server, copy } = conflicted({ kind: "task", status: "open", due: "2026-12-24", assignee: "Ben", relations: [{ target: "gamma" }] }, room);
    const other = replica(server);
    expect(yResolveConflict(server, copy.id, "adopt")).toBe(true);
    sync(server, other);
    for (const doc of [server, other]) expect(metadataOf(doc)).toEqual(room);
  });

  test("a detail only the node has stays", () => {
    const { server, copy } = conflicted({ kind: "task", status: "open", due: "2026-12-24" }, { kind: "task", status: "done" });
    yResolveConflict(server, copy.id, "adopt");
    expect(metadataOf(server)).toEqual({ kind: "task", status: "done", due: "2026-12-24" });
  });

  test("a copy without details leaves the node's details, also its kind", () => {
    const mine: MindMapNodeMetadata = { kind: "task", status: "open", relations: [{ target: "gamma" }] };
    const { server, copy } = conflicted(mine, undefined);
    yResolveConflict(server, copy.id, "adopt");
    expect(metadataOf(server)).toEqual(mine);
  });

  test("another status removes the blocker of the replaced one", () => {
    const { server, copy } = conflicted({ kind: "task", status: "blocked", blockedBy: "Ada" }, { kind: "task", status: "done" });
    yResolveConflict(server, copy.id, "adopt");
    expect(metadataOf(server)).toEqual({ kind: "task", status: "done" });
  });

  // Metadata is one value in the CRDT: writing it again drops what another device sets meanwhile.
  for (const [label, mine, theirs] of [
    ["a copy without details", { kind: "task", status: "open", due: "2026-12-24" }, undefined],
    ["a copy with the same details", { kind: "task", status: "open", due: "2026-12-24" }, { kind: "task", status: "open", due: "2026-12-24" }],
  ] as [string, MindMapNodeMetadata, MindMapNodeMetadata | undefined][]) {
    for (const [adopting, editing] of [[1, 2], [2, 1]] as const) {
      test(`${label}: a status set on a second device survives adopting (client ${adopting} adopts, ${editing} edits)`, () => {
        const { server, copy } = conflicted(mine, theirs);
        const first = replica(server);
        const second = replica(server);
        first.clientID = adopting;
        second.clientID = editing;
        yResolveConflict(first, copy.id, "adopt");
        yUpdateNodeMetadata(second, "neu", { ...mine, status: "done" });
        sync(first, second);
        for (const doc of [first, second]) expect(metadataOf(doc)).toEqual({ ...mine, status: "done" });
      });
    }
  }
});
