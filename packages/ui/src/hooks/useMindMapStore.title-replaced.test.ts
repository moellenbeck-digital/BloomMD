import { afterEach, describe, expect, test } from "bun:test";
import { parseFile } from "@bloommd/core/browser";
import * as Y from "yjs";
import { SYNC_ORIGIN } from "../sync/types";
import { useMindMapStore } from "./useMindMapStore";

const remotes: Y.Doc[] = [];

afterEach(() => {
  useMindMapStore.getState().setDocument(null);
  for (const doc of remotes.splice(0)) doc.destroy();
});

const store = () => useMindMapStore.getState();

/** The open document plus a second person on their own Y.Doc. A higher clientID wins a concurrent write. */
function pair({ theyWin = true } = {}) {
  store().setDocument(parseFile("a.md", "# Root\n\n## Child\n\n## Other\n"));
  const mine = store().yDoc!;
  mine.clientID = theyWin ? 10 : 20;
  const theirs = new Y.Doc();
  theirs.clientID = theyWin ? 20 : 10;
  remotes.push(theirs);
  Y.applyUpdate(theirs, Y.encodeStateAsUpdate(mine));
  const id = (title: string) => [...store().document!.nodes.values()].find((node) => node.title === title)!.id;
  const child = id("Child");
  const other = id("Other");
  return {
    theirs,
    child,
    other,
    rootId: store().document!.rootId,
    rename: (nodeId: string, title: string) => (theirs.getMap("nodes").get(nodeId) as Y.Map<unknown>).set("title", title),
    /** Deliver their changes to me, as the sync provider does. */
    receive: () => Y.applyUpdate(mine, Y.encodeStateAsUpdate(theirs, Y.encodeStateVector(mine)), SYNC_ORIGIN),
    send: () => Y.applyUpdate(theirs, Y.encodeStateAsUpdate(mine, Y.encodeStateVector(theirs))),
    title: (nodeId: string) => store().document!.nodes.get(nodeId)!.title,
  };
}

describe("#1306 a concurrent rename replaces my title", () => {
  test("says which title of mine was replaced", () => {
    const p = pair();
    store().renameNode(p.child, "Mine");
    p.rename(p.child, "Theirs");
    p.receive();
    expect(p.title(p.child)).toBe("Theirs");
    expect(store().replacedTitle).toEqual({ nodeId: p.child, title: "Mine", newTitle: "Theirs" });
  });

  test("restore brings my title back for both, and neither gets a further notice", () => {
    const p = pair();
    store().renameNode(p.child, "Mine");
    p.rename(p.child, "Theirs");
    p.receive();
    store().restoreReplacedTitle();
    expect(store().replacedTitle).toBeNull();
    p.send();
    p.receive();
    expect(p.title(p.child)).toBe("Mine");
    expect((p.theirs.getMap("nodes").get(p.child) as Y.Map<unknown>).get("title")).toBe("Mine");
    expect(store().replacedTitle).toBeNull();
  });

  test("dismiss removes the notice", () => {
    const p = pair();
    store().renameNode(p.child, "Mine");
    p.rename(p.child, "Theirs");
    p.receive();
    store().dismissReplacedTitle();
    expect(store().replacedTitle).toBeNull();
    expect(p.title(p.child)).toBe("Theirs");
  });

  test("a second replacement takes the place of the first", () => {
    const p = pair();
    store().renameNode(p.child, "Mine");
    store().renameNode(p.other, "Mine too");
    p.rename(p.child, "Theirs");
    p.receive();
    p.rename(p.other, "Theirs too");
    p.receive();
    expect(store().replacedTitle).toEqual({ nodeId: p.other, title: "Mine too", newTitle: "Theirs too" });
  });
});

describe("#1306 the notice is outdated", () => {
  test("once I rename that node again", () => {
    const p = pair();
    store().renameNode(p.child, "Mine");
    p.rename(p.child, "Theirs");
    p.receive();
    store().renameNode(p.child, "Newer");
    expect(store().replacedTitle).toBeNull();
    store().restoreReplacedTitle();
    expect(p.title(p.child)).toBe("Newer");
  });

  test("once they rename that node again, so restore cannot overwrite it", () => {
    const p = pair();
    store().renameNode(p.child, "Mine");
    p.rename(p.child, "Theirs");
    p.receive();
    p.rename(p.child, "Theirs, newer");
    p.receive();
    expect(store().replacedTitle).toBeNull();
    store().restoreReplacedTitle();
    expect(p.title(p.child)).toBe("Theirs, newer");
  });

  test("but stays when something else changes", () => {
    const p = pair();
    store().renameNode(p.child, "Mine");
    p.rename(p.child, "Theirs");
    p.receive();
    store().renameNode(p.other, "Elsewhere");
    p.rename(p.rootId, "Their root");
    p.receive();
    expect(store().replacedTitle?.nodeId).toBe(p.child);
  });
});

describe("#1306 no notice", () => {
  test("when the other person changed the title after receiving mine", () => {
    const p = pair();
    store().renameNode(p.child, "Mine");
    p.send();
    p.rename(p.child, "Theirs");
    p.receive();
    expect(p.title(p.child)).toBe("Theirs");
    expect(store().replacedTitle).toBeNull();
  });

  test("when several of their later changes arrive at once", () => {
    const p = pair();
    for (const title of ["a", "b", "c", "Mine"]) store().renameNode(p.child, title);
    p.send();
    for (const title of ["d", "e", "f", "Theirs"]) p.rename(p.child, title);
    p.receive();
    expect(p.title(p.child)).toBe("Theirs");
    expect(store().replacedTitle).toBeNull();
  });

  test("when my title wins", () => {
    const p = pair({ theyWin: false });
    store().renameNode(p.child, "Mine");
    p.rename(p.child, "Theirs");
    p.receive();
    expect(p.title(p.child)).toBe("Mine");
    expect(store().replacedTitle).toBeNull();
  });

  test("when both wrote the same title", () => {
    const p = pair();
    store().renameNode(p.child, "Same");
    p.rename(p.child, "Same");
    p.receive();
    expect(store().replacedTitle).toBeNull();
  });

  test("for my own changes", () => {
    const p = pair();
    store().renameNode(p.child, "Mine");
    store().renameNode(p.child, "Mine again");
    expect(store().replacedTitle).toBeNull();
  });

  test("on undo and redo, also when a concurrent change arrives afterwards", () => {
    const p = pair();
    store().renameNode(p.child, "Mine");
    store().undo();
    expect(store().replacedTitle).toBeNull();
    p.rename(p.child, "Theirs");
    p.receive();
    expect(store().replacedTitle).toBeNull();
    store().redo();
    expect(store().replacedTitle).toBeNull();
  });

  test("on the first load and for titles I never wrote", () => {
    const p = pair();
    p.rename(p.child, "Theirs");
    p.receive();
    expect(store().replacedTitle).toBeNull();
  });

  test("for the root title", () => {
    const p = pair();
    store().renameNode(p.rootId, "Mine");
    p.rename(p.rootId, "Theirs");
    p.receive();
    expect(store().replacedTitle).toBeNull();
  });

  test("when the node was deleted", () => {
    const p = pair();
    store().renameNode(p.child, "Mine");
    p.theirs.getMap("nodes").delete(p.child);
    p.receive();
    expect(store().replacedTitle).toBeNull();
  });

  test("after another document was opened", () => {
    const p = pair();
    store().renameNode(p.child, "Mine");
    p.rename(p.child, "Theirs");
    p.receive();
    store().setDocument(parseFile("b.md", "# B\n"));
    expect(store().replacedTitle).toBeNull();
  });
});

describe("#1306 Yjs internals the notice relies on", () => {
  // Fails when a Yjs update renames them: the notice would then silently stop appearing or appear wrongly.
  test("a map entry is an Item with id, origin and length, found again through the store", () => {
    const doc = new Y.Doc();
    doc.clientID = 7;
    const map = doc.getMap("nodes");
    map.set("title", "first");
    const entry = () => (map as unknown as { _map: Map<string, Y.Item> })._map.get("title")!;
    const first = entry();
    expect(first.id).toMatchObject({ client: 7, clock: 0 });
    expect(first.origin).toBeNull();
    expect(first.length).toBe(1);
    map.set("title", "second");
    expect(entry().origin).toMatchObject({ client: 7, clock: 0 });
    const found = (Y as unknown as { getItem: (store: unknown, id: Y.ID) => Y.Item }).getItem((doc as unknown as { store: unknown }).store, entry().origin!);
    expect(found.id.clock).toBeLessThanOrEqual(0);
    expect(found.id.clock + found.length).toBeGreaterThan(0);
    doc.destroy();
  });
});
