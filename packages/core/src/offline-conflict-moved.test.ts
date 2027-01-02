import { describe, expect, test } from "bun:test";
import * as Y from "yjs";
import { parseFile, serializeToMarkdown } from "./parser";
import { documentToYDoc, yDocToDocument } from "./yjs-bridge";
import { yAddNode, yDeleteNode, yMoveNode } from "./yjs-operations";
import { planOfflineMerge } from "./offline-conflict";

/** A node nobody deleted stays in the map, also when the node it was moved below is deleted (#1582). */

const MARKDOWN = `---
title: Offline
id: offline-1
---

# Wurzel <!-- bloommd:id=root -->

## Alpha <!-- bloommd:id=alpha -->

### A1 <!-- bloommd:id=a1 -->

## Beta <!-- bloommd:id=beta -->

### B1 <!-- bloommd:id=b1 -->

## Gamma <!-- bloommd:id=gamma -->

### G1 <!-- bloommd:id=g1 -->
`;

/** What the map shows: `title(child,child)`. A node shown twice appears twice. */
function outline(doc: Y.Doc | ReturnType<typeof parseFile>): string {
  const document = doc instanceof Y.Doc ? yDocToDocument(doc, { rawChildren: true }) : doc;
  const visit = (id: string): string => {
    const node = document.nodes.get(id)!;
    const children = node.children.filter((child) => document.nodes.has(child));
    return children.length ? `${node.title}(${children.map(visit).join(",")})` : node.title;
  };
  return visit(document.rootId);
}

/** Room and device on one history; `deviceId` decides which side's node entries the CRDT takes. */
function merge(deviceId: number, room: (doc: Y.Doc) => void, device: (doc: Y.Doc) => void, withBase = true, markdown = MARKDOWN) {
  const server = documentToYDoc(parseFile("offline.md", markdown));
  const base = Y.encodeStateAsUpdate(server);
  const local = new Y.Doc();
  Y.applyUpdate(local, base);
  server.clientID = 11;
  local.clientID = deviceId;
  room(server);
  device(local);
  const again = () => {
    const plan = planOfflineMerge(server, { base: withBase ? base : null, local: Y.encodeStateAsUpdate(local), device: "Gerät B", at: Date.UTC(2027, 0, 1), sharedHistory: true });
    if (plan.changed) plan.commit();
  };
  again();
  return { server, again };
}

const remove = (id: string) => (doc: Y.Doc) => yDeleteNode(doc, id);
const move = (id: string, parent: string) => (doc: Y.Doc) => yMoveNode(doc, id, parent);

const CASES: [string, (doc: Y.Doc) => void, (doc: Y.Doc) => void, string][] = [
  ["device moves below a node the room deletes", remove("alpha"), move("beta", "alpha"), "Wurzel(Beta(B1),Gamma(G1))"],
  ["device moves below a child of a branch the room deletes", remove("alpha"), move("beta", "a1"), "Wurzel(Beta(B1),Gamma(G1))"],
  ["room moves below a node the device deletes", move("beta", "alpha"), remove("alpha"), "Wurzel(Beta(B1),Gamma(G1))"],
  ["room moves below a nested node the device deletes", move("beta", "g1"), remove("g1"), "Wurzel(Alpha(A1),Gamma(Beta(B1)))"],
];

describe("offline move below a node that is deleted (#1582)", () => {
  for (const [name, room, device, expected] of CASES) {
    for (const [order, deviceId] of [["device id higher", 12], ["device id lower", 10]] as const) {
      test(`${name}, ${order}: the node and its subtree are there once`, () => {
        const { server, again } = merge(deviceId, room, device);
        expect(outline(server)).toBe(expected);
        const document = yDocToDocument(server, { rawChildren: true });
        expect(document.nodes.get("beta")!.parentId).toBe(expected.includes("Gamma(Beta") ? "gamma" : "root");
        expect(outline(parseFile("offline.md", serializeToMarkdown(document)))).toBe(expected);
        const state = Y.encodeStateAsUpdate(server);
        again();
        expect(Y.encodeStateAsUpdate(server)).toEqual(state);
      });
    }
  }

  test("without a base, a node moved below a node the room deletes stays", () => {
    const { server } = merge(12, remove("alpha"), move("beta", "alpha"), false);
    expect(outline(server)).toBe("Wurzel(Beta(B1),Gamma(G1))");
  });

  test("a node the device adds and moves below stays with its new parent", () => {
    const { server } = merge(12, remove("alpha"), (doc) => {
      const added = yAddNode(doc, "alpha", "Neu");
      yMoveNode(doc, "beta", added);
    });
    expect(outline(server)).toBe("Wurzel(Neu(Beta(B1)),Gamma(G1))");
  });

  // The room's `S2` keeps level four when the device moves `A1` up; the rescued `S1` gets level three.
  for (const [order, deviceId] of [["device id higher", 12], ["device id lower", 10]] as const) {
    test(`the saved file does not read a sibling as a child of the rescued node, ${order}`, () => {
      const deeper = MARKDOWN.replace("### A1 <!-- bloommd:id=a1 -->", "### A1 <!-- bloommd:id=a1 -->\n\n#### A2 <!-- bloommd:id=a2 -->");
      const { server, again } = merge(
        deviceId,
        (doc) => {
          yAddNode(doc, "a2", "S1");
          yAddNode(doc, "a1", "S2");
        },
        (doc) => {
          remove("a2")(doc);
          move("a1", "root")(doc);
        },
        true,
        deeper,
      );
      const expected = "Wurzel(Alpha,Beta(B1),Gamma(G1),A1(S2,S1))";
      const saved = serializeToMarkdown(yDocToDocument(server, { rawChildren: true }));
      expect(outline(parseFile("offline.md", saved))).toBe(outline(server));
      expect(outline(server)).toBe(expected);
      const state = Y.encodeStateAsUpdate(server);
      again();
      expect(Y.encodeStateAsUpdate(server)).toEqual(state);
    });
  }
});
