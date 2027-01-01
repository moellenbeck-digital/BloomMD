import { describe, expect, test } from "bun:test";
import * as Y from "yjs";
import { parseFile, serializeToMarkdown } from "./parser";
import { documentToYDoc, yDocToDocument } from "./yjs-bridge";
import { yAddNode, yDeleteNode, yMoveNode, yRenameNode } from "./yjs-operations";
import { OfflineIdentityConflictError, planOfflineMerge, yCreateConflictCopy } from "./offline-conflict";
import type { MindMapDocument } from "./types";

/** The offline merge must leave a tree, whichever side's node entries the CRDT merge takes (#492). */

const MARKDOWN = `---
title: Offline
id: offline-1
created: 2026-11-20
updated: 2026-11-20
---

# Wurzel <!-- bloommd:id=root -->

## Alpha <!-- bloommd:id=alpha -->

### A1 <!-- bloommd:id=a1 -->

## Beta <!-- bloommd:id=beta -->

## Gamma <!-- bloommd:id=gamma -->

### G1 <!-- bloommd:id=g1 -->
`;

type Seeding = "room wins" | "device wins" | "one seed";

function replica(...sources: Y.Doc[]): Y.Doc {
  const doc = new Y.Doc();
  for (const source of sources) Y.applyUpdate(doc, Y.encodeStateAsUpdate(source));
  return doc;
}

/** Two seeds of the file that differ only in `storage`; `high` wins the CRDT merge over `low`. */
function twoSeeds(markdown = MARKDOWN): { low: Y.Doc; high: Y.Doc } {
  const seed = (version: number) => documentToYDoc({
    ...parseFile("offline.md", markdown),
    storage: { mode: "database" as const, documentId: "doc", workspaceId: "ws", version },
  });
  const seedId = (doc: Y.Doc) => [...Y.decodeStateVector(Y.encodeStateVector(doc)).keys()][0]!;
  const first = seed(1);
  let version = 2;
  let second = seed(version);
  while (seedId(second) === seedId(first)) second = seed(++version);
  return seedId(first) < seedId(second) ? { low: first, high: second } : { low: second, high: first };
}

const SEEDS = twoSeeds();

function sides(seeding: Seeding, seeds = SEEDS): { server: Y.Doc; device: Y.Doc } {
  const { low, high } = seeds;
  const server = seeding === "room wins" ? replica(low, high) : replica(low);
  const device = replica(seeding === "device wins" ? high : low);
  server.clientID = 11;
  device.clientID = 12;
  return { server, device };
}

function merge(server: Y.Doc, base: Uint8Array | null, device: Y.Doc) {
  const plan = planOfflineMerge(server, { base, local: Y.encodeStateAsUpdate(device), device: "Gerät A", at: Date.UTC(2026, 10, 20) });
  const { conflictCopyIds } = plan.commit();
  return { ...plan, conflictCopyIds };
}

/** `title(child,child)` of what the map shows. Throws on a node that is shown twice. */
function outline(document: MindMapDocument): string {
  const seen = new Set<string>();
  const visit = (id: string): string => {
    const node = document.nodes.get(id)!;
    if (seen.has(id)) throw new Error(`${node.title} is shown twice`);
    seen.add(id);
    return node.children.length ? `${node.title}(${node.children.map(visit).join(",")})` : node.title;
  };
  return visit(document.rootId);
}

function shown(document: MindMapDocument): Set<string> {
  const ids = new Set<string>();
  const visit = (id: string) => {
    if (ids.has(id) || !document.nodes.has(id)) return;
    ids.add(id);
    document.nodes.get(id)!.children.forEach(visit);
  };
  visit(document.rootId);
  return ids;
}

/** Every id is a child at most once, no circle among the lists, and shown nodes name their parent. */
function expectTree(document: MindMapDocument) {
  const parents = new Map<string, string>();
  for (const node of document.nodes.values()) {
    for (const child of node.children) {
      expect(parents.has(child)).toBe(false);
      parents.set(child, node.id);
    }
  }
  expect(parents.has(document.rootId)).toBe(false);
  for (const start of parents.keys()) {
    const path = new Set<string>();
    for (let id: string | undefined = start; id; id = parents.get(id)) {
      expect(path.has(id)).toBe(false);
      path.add(id);
    }
  }
  for (const id of shown(document)) {
    if (id !== document.rootId) expect(document.nodes.get(id)!.parentId).toBe(parents.get(id)!);
  }
}

/** The saved file has the same structure as the map. */
function expectSameFile(document: MindMapDocument) {
  expect(outline(parseFile("offline.md", serializeToMarkdown(document)))).toBe(outline(document));
}

/** Root(1) > A(2) > B(3) > C(4) > D(5): whatever goes below D is at level six, the deepest heading. */
const DEEP = `---
title: Offline
id: offline-2
created: 2026-11-20
updated: 2026-11-20
---

# Wurzel <!-- bloommd:id=root -->

## A <!-- bloommd:id=a -->

### B <!-- bloommd:id=b -->

#### C <!-- bloommd:id=c -->

##### D <!-- bloommd:id=d -->

## X <!-- bloommd:id=x -->

## Y <!-- bloommd:id=y -->

## Z <!-- bloommd:id=z -->
`;

/** The saved file, read again, holds every node of the map: same title, same text, at most level six. */
function expectAllInFile(document: MindMapDocument) {
  const file = parseFile("offline.md", serializeToMarkdown(document));
  const texts = (map: MindMapDocument, ids: Iterable<string>) =>
    [...ids].map((id) => JSON.stringify([map.nodes.get(id)!.title, map.nodes.get(id)!.content.trim()])).sort();
  expect(texts(file, file.nodes.keys())).toEqual(texts(document, shown(document)));
  for (const id of shown(document)) expect(document.nodes.get(id)!.level).toBeLessThanOrEqual(6);
}

describe("offline merge keeps a tree (#492)", () => {
  for (const seeding of ["room wins", "device wins"] as const) {
    test(`grouping offline on the device, ${seeding}: Beta is there once, the group stays`, () => {
      const { server, device } = sides(seeding);
      const base = Y.encodeStateAsUpdate(device);
      const group = yAddNode(device, "root", "Gruppe");
      yMoveNode(device, "beta", group);

      merge(server, base, device);

      const document = yDocToDocument(server);
      expectTree(document);
      expectSameFile(document);
      expect(outline(document)).toBe(seeding === "room wins"
        ? "Wurzel(Alpha(A1),Beta,Gamma(G1),Gruppe)" // the move is lost, the group is not
        : "Wurzel(Alpha(A1),Gamma(G1),Gruppe(Beta))");
    });

    test(`grouping in the room, ${seeding}: Beta is there once, the group stays`, () => {
      const { server, device } = sides(seeding);
      const base = Y.encodeStateAsUpdate(device);
      const group = yAddNode(server, "root", "Gruppe");
      yMoveNode(server, "beta", group);
      yRenameNode(device, "alpha", "Alpha-A");

      merge(server, base, device);

      const document = yDocToDocument(server);
      expectTree(document);
      expectSameFile(document);
      expect(outline(document)).toBe(seeding === "room wins"
        ? "Wurzel(Alpha-A(A1),Gamma(G1),Gruppe(Beta))"
        : "Wurzel(Alpha-A(A1),Beta,Gamma(G1),Gruppe)");
    });

    test(`moving a parent below its former child, ${seeding}: no circle, the file can be written`, () => {
      const { server, device } = sides(seeding);
      const base = Y.encodeStateAsUpdate(device);
      yMoveNode(device, "a1", "root");
      const s1 = yAddNode(device, "a1", "S1");
      yMoveNode(device, "alpha", s1);

      merge(server, base, device);

      const document = yDocToDocument(server);
      expectTree(document);
      expectSameFile(document);
      expect(outline(document)).toBe(seeding === "room wins"
        ? "Wurzel(Alpha(A1(S1)),Beta,Gamma(G1))"
        : "Wurzel(Beta,Gamma(G1),A1(S1(Alpha)))");
    });
  }

  // Both ways round: the parent the entry names is once the first and once the second that lists Beta.
  for (const [here, there] of [["alpha", "gamma"], ["gamma", "alpha"]] as const) {
    test(`a node moved to ${here} offline and to ${there} in the room is listed under the parent its entry names`, () => {
      const { server, device } = sides("one seed");
      const base = Y.encodeStateAsUpdate(device);
      yMoveNode(device, "beta", here);
      yMoveNode(server, "beta", there);
      // The entry itself: a reader gets a node listed twice once, under the first parent (#1470).
      const named = replica(server, device).getMap<Y.Map<unknown>>("nodes").get("beta")!.get("parentId") as string;
      expect(named).toBe(here); // the higher client id wins the field

      merge(server, base, device);

      const document = yDocToDocument(server);
      expectTree(document);
      expect(document.nodes.get("beta")!.parentId).toBe(named);
      expect(document.nodes.get(named)!.children).toContain("beta");
    });
  }

  test("both sides reordering the same node list it once", () => {
    const { server, device } = sides("one seed");
    const base = Y.encodeStateAsUpdate(device);
    yMoveNode(device, "gamma", "root", 0);
    yMoveNode(server, "gamma", "root", 1);

    merge(server, base, device);

    expectTree(yDocToDocument(server));
    expect(yDocToDocument(server).nodes.get("root")!.children.filter((id) => id === "gamma")).toHaveLength(1);
  });

  test("a node the room deleted does not come back through a group of the device", () => {
    const { server, device } = sides("room wins");
    const base = Y.encodeStateAsUpdate(device);
    const group = yAddNode(device, "root", "Gruppe");
    yMoveNode(device, "beta", group);
    yDeleteNode(server, "beta");

    merge(server, base, device);

    expectTree(yDocToDocument(server));
    expect(outline(yDocToDocument(server))).toBe("Wurzel(Alpha(A1),Gamma(G1),Gruppe)");
  });

  test("without a base, a node the room deleted is not listed again", () => {
    const { server, device } = sides("room wins");
    const delta = yAddNode(device, "root", "Delta");
    merge(server, Y.encodeStateAsUpdate(sides("room wins").device), device);
    yDeleteNode(server, delta);
    yRenameNode(device, "alpha", "Alpha-A");

    merge(server, null, device);

    expect(shown(yDocToDocument(server)).has(delta)).toBe(false);
  });
});

/** mulberry32: the same sequence for the same seed. */
function randomSource(seed: number) {
  return (below: number) => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return Math.floor((((t ^ (t >>> 14)) >>> 0) / 4294967296) * below);
  };
}

function randomEdits(doc: Y.Doc, random: (below: number) => number, name: string) {
  const steps = 1 + random(7);
  for (let step = 0; step < steps; step++) {
    const ids = [...shown(yDocToDocument(doc))];
    const other = ids.filter((id) => id !== "root");
    const kind = random(10);
    try {
      if (kind < 4 && other.length) yMoveNode(doc, other[random(other.length)]!, ids[random(ids.length)]!, random(4));
      else if (kind < 7) yAddNode(doc, ids[random(ids.length)]!, `${name}${step}`, "", random(4));
      else if (kind < 9 && other.length) yDeleteNode(doc, other[random(other.length)]!);
      else if (other.length) yRenameNode(doc, other[random(other.length)]!, `${name}-neu${step}`);
    } catch (error) {
      // A move into the own subtree or below heading level six is refused; try the next step.
      if (!/into|Node not found|heading|level/i.test(`${(error as Error).name} ${(error as Error).message}`)) throw error;
    }
  }
}

describe("offline merge, random move/add/delete sequences (#492)", () => {
  const documents = [["flat", SEEDS], ["deep", twoSeeds(DEEP)]] as const;
  for (const [name, seeds] of documents) for (const seeding of ["room wins", "device wins", "one seed"] as const) {
    test(`${name} document, ${seeding}: never stops halfway, always a tree, nothing lost beyond the plain CRDT merge`, () => {
      const random = randomSource(492);
      let checked = 0;
      for (let run = 0; run < 600; run++) {
        const { server, device } = sides(seeding, seeds);
        const base = Y.encodeStateAsUpdate(device);
        randomEdits(device, random, "d");
        randomEdits(server, random, "s");
        const before = [yDocToDocument(server), yDocToDocument(device)];
        const baseCopy = new Y.Doc();
        Y.applyUpdate(baseCopy, base);
        const baseDocument = yDocToDocument(baseCopy);
        const plainDocument = yDocToDocument(replica(server, device));
        const plain = shown(plainDocument);
        const used = run % 4 === 0 ? null : base; // every fourth run without a base
        let plan: ReturnType<typeof merge>;
        try {
          plan = merge(server, used, device);
        } catch (error) {
          // The only refusal, made before anything is written. Every other error fails the test.
          if (error instanceof OfflineIdentityConflictError) continue;
          throw error;
        }
        if (!plan.changed) continue;
        checked++;

        const document = yDocToDocument(server);
        expectTree(document);
        expectAllInFile(document);
        const result = shown(document);
        // Every conflict whose node is still there: the node shows the device's text, a copy the room's.
        const conflicts = plan.conflicts.filter((conflict) => plainDocument.nodes.has(conflict.nodeId));
        // A node the room deleted and the device changed keeps that change in a copy only (#1418).
        const targetOf = (copyId: string) => document.nodes.get(copyId)!.metadata!.relations![0]!.target;
        expect(plan.conflictCopyIds.filter((id) => plainDocument.nodes.has(targetOf(id)))).toHaveLength(conflicts.length);
        // Exactly one copy per node of the base that the room deleted and the device renamed, none without a base.
        const renamedThenDeleted = used ? [...baseDocument.nodes].filter(([id, node]) => {
          const mine = before[1]!.nodes.get(id);
          return !before[0]!.nodes.has(id) && !plainDocument.nodes.has(id) && !!mine && mine.title !== node.title;
        }).map(([id]) => id) : [];
        const orphanCopies = plan.conflictCopyIds.filter((id) => !plainDocument.nodes.has(targetOf(id)));
        expect(orphanCopies.map(targetOf).sort()).toEqual(renamedThenDeleted.sort());
        for (const id of orphanCopies) {
          expect(result.has(targetOf(id))).toBe(false);
          expect(document.nodes.get(id)!.title).toStartWith(`Konflikt: ${before[1]!.nodes.get(targetOf(id))!.title} (`);
        }
        for (const conflict of conflicts) {
          expect(result.has(conflict.nodeId)).toBe(true);
          expect(document.nodes.get(conflict.nodeId)!.title).toBe(conflict.local.title);
          const copy = plan.conflictCopyIds.map((id) => document.nodes.get(id)!).find((node) => node.metadata!.relations![0]!.target === conflict.nodeId)!;
          expect(result.has(copy.id)).toBe(true);
          expect(copy.title).toStartWith(`Konflikt: ${conflict.server.title} (`);
        }
        expect([...plain].filter((id) => !result.has(id))).toEqual([]);
        // With a base: nothing a side deleted comes back. Without one: only what the room showed.
        const revived = [...result].filter((id) => !plain.has(id) && (used
          ? baseDocument.nodes.has(id) && before.some((side) => !side.nodes.has(id))
          : plainDocument.nodes.has(id) && !shown(before[0]!).has(id)));
        expect(revived).toEqual([]);
        // A node nobody deleted is not lost because the node above it was (#1582).
        const lost = [...new Set(used ? [...shown(before[0]!), ...shown(before[1]!)] : shown(before[0]!))]
          .filter((id) => plainDocument.nodes.has(id) && !result.has(id)
            && !(used && baseDocument.nodes.has(id) && before.some((side) => !side.nodes.has(id))));
        expect(lost).toEqual([]);
        // What is listed again goes below the parent its entry names, unless that one is not shown,
        // has no heading level left below it, or hangs below the node itself (crossed moves).
        for (const id of result) {
          if (plain.has(id) || !plainDocument.nodes.has(id)) continue;
          const named = plainDocument.nodes.get(id)!.parentId!;
          const below = (at: string | null | undefined): boolean => !!at && (at === id || below(document.nodes.get(at)!.parentId));
          if (result.has(named) && document.nodes.get(named)!.level < 6 && !below(named)) expect(document.nodes.get(id)!.parentId).toBe(named);
        }
        // Two seeds never mix one list with another side's levels, so the file mirrors the map.
        if (seeding !== "one seed") expectSameFile(document);

        const state = Y.encodeStateAsUpdate(server);
        try {
          expect(merge(server, used, device).changed).toBe(false);
        } catch (error) {
          // As before: with nodes deleted and added, the old base is refused. Nothing is written then.
          if (!(error instanceof OfflineIdentityConflictError)) throw error;
        }
        expect(Y.encodeStateAsUpdate(server)).toEqual(state);
        Y.applyUpdate(device, state);
        expect(outline(yDocToDocument(device))).toBe(outline(document));
      }
      expect(checked).toBeGreaterThan(200);
    }, 60_000);
  }
});

const titlesShown = (document: MindMapDocument) => [...shown(document)].map((id) => document.nodes.get(id)!.title);
const copyOf = (title: string) => expect.stringMatching(new RegExp(`^Konflikt: ${title} \\(`));

function deepSides(markdown = DEEP) {
  const server = documentToYDoc(parseFile("offline.md", markdown));
  const device = replica(server);
  server.clientID = 11;
  device.clientID = 12;
  return { server, device, base: Y.encodeStateAsUpdate(device) };
}

describe("offline merge never stops halfway (#492)", () => {
  test("a conflict below a node at level six: all copies are made, both versions are in the file", () => {
    const { server, device, base } = deepSides();
    // The device moves Y into X, the room moves X down to level six.
    yMoveNode(device, "y", "x");
    yMoveNode(server, "x", "d");
    for (const id of ["x", "y", "z"]) {
      yRenameNode(device, id, `${id}-Gerät`);
      yRenameNode(server, id, `${id}-Raum`);
    }

    merge(server, base, device);

    const document = yDocToDocument(server);
    expectTree(document);
    expectAllInFile(document);
    for (const id of ["x", "y", "z"]) {
      expect(titlesShown(document)).toContain(`${id}-Gerät`);
      expect(titlesShown(document)).toContainEqual(copyOf(`${id}-Raum`));
    }
  });

  for (const seeding of ["room wins", "device wins"] as const) {
    test(`a subtree added below a node the room moved to level six stays, ${seeding}`, () => {
      const { server, device } = sides(seeding, twoSeeds(DEEP));
      const base = Y.encodeStateAsUpdate(device);
      const one = yAddNode(device, "x", "Eins");
      const two = yAddNode(device, one, "Zwei");
      yAddNode(device, two, "Drei");
      yAddNode(device, one, "Vier");
      yMoveNode(server, "x", "d");
      yRenameNode(device, "z", "z-Gerät");
      yRenameNode(server, "z", "z-Raum");

      merge(server, base, device);

      const document = yDocToDocument(server);
      expectTree(document);
      expectAllInFile(document);
      // Which side's entry of X the CRDT takes decides where they hang, never whether they are there.
      for (const title of ["Eins", "Zwei", "Drei", "Vier", "z-Gerät"]) expect(titlesShown(document)).toContain(title);
      expect(titlesShown(document)).toContainEqual(copyOf("z-Raum"));
    });
  }

  test("a conflict on a root that is a level six heading gets its copy", () => {
    const { server, device, base } = deepSides(DEEP.replace(/# Wurzel[\s\S]*$/, "###### Wurzel <!-- bloommd:id=root -->\n"));
    yRenameNode(device, "root", "Wurzel-Gerät");
    yRenameNode(server, "root", "Wurzel-Raum");

    merge(server, base, device);

    const document = yDocToDocument(server);
    expectAllInFile(document);
    expect(titlesShown(document)).toContain("Wurzel-Gerät");
    expect(titlesShown(document)).toContainEqual(copyOf("Wurzel-Raum"));
  });

  test("without a base, a conflict on a node moved below a deleted parent keeps both versions", () => {
    const { server, device } = deepSides();
    yMoveNode(device, "y", "x");
    yDeleteNode(server, "x");
    for (const id of ["y", "z"]) {
      yRenameNode(device, id, `${id}-Gerät`);
      yRenameNode(server, id, `${id}-Raum`);
    }

    merge(server, null, device);

    const document = yDocToDocument(server);
    expectTree(document);
    expectAllInFile(document);
    for (const id of ["y", "z"]) {
      expect(titlesShown(document)).toContain(`${id}-Gerät`);
      expect(titlesShown(document)).toContainEqual(copyOf(`${id}-Raum`));
    }
  });

  for (const withBase of [true, false]) {
    test(`a conflict in two nodes that name each other as parent, ${withBase ? "with" : "without"} a base: both versions are shown`, () => {
      const { server, device } = deepSides();
      const e = yAddNode(server, "c", "E");
      // Each of the two level five siblings is moved below the other at the same time: neither is listed.
      const other = replica(server);
      yMoveNode(server, "d", e);
      yMoveNode(other, e, "d");
      Y.applyUpdate(server, Y.encodeStateAsUpdate(other));
      expect(shown(yDocToDocument(server)).has("d")).toBe(false);
      Y.applyUpdate(device, Y.encodeStateAsUpdate(server));
      const base = withBase ? Y.encodeStateAsUpdate(device) : null;
      yRenameNode(device, "d", "D-Gerät");
      yRenameNode(server, "d", "D-Raum");

      const { conflictCopyIds } = merge(server, base, device);

      const document = yDocToDocument(server);
      expect(conflictCopyIds).toHaveLength(1);
      expectTree(document);
      expectAllInFile(document);
      expect(titlesShown(document)).toContain("D-Gerät");
      expect(titlesShown(document)).toContainEqual(copyOf("D-Raum"));
    });
  }

  test("a copy for a node that is its parent's parent is made", () => {
    const { server } = deepSides();
    const e = yAddNode(server, "c", "E");
    const other = replica(server);
    yMoveNode(server, "d", e);
    yMoveNode(other, e, "d");
    Y.applyUpdate(server, Y.encodeStateAsUpdate(other));
    const { title, content } = yDocToDocument(server).nodes.get("d")!;

    const copy = yCreateConflictCopy(server, { nodeId: "d", server: { title, content } }, { device: "Gerät A", at: 0 });

    expect(yDocToDocument(server).nodes.has(copy)).toBe(true);
  });
});
