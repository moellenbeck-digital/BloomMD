import * as Y from "yjs";
import { MAX_HEADING_LEVEL } from "./types";

/** Origin of the writes of `yEnsureTree`; a listener can use it to tell a repair from an edit. */
export const TREE_REPAIR_ORIGIN = "bloommd:tree-repair";

/**
 * Whether a finished transaction touched the tree: a node entry added or replaced, a child list or a
 * parent changed. Text edits do not, so a room can skip the check for them.
 */
export function touchesTree(yDoc: Y.Doc, transaction: Y.Transaction): boolean {
  const yNodes: unknown = yDoc.getMap("nodes");
  for (const [type, keys] of transaction.changed) {
    if ((type as unknown) === yNodes || type instanceof Y.Array) return true;
    if (type instanceof Y.Map && (keys.has("parentId") || keys.has("children"))) return true;
  }
  return false;
}

/** JSON with sorted object keys, so that the same metadata written in another key order compares equal (#1001). */
export const stableJson = (value: unknown): string =>
  JSON.stringify(value, (_key, entry: unknown) =>
    entry !== null && typeof entry === "object" && !Array.isArray(entry)
      ? Object.fromEntries(Object.entries(entry).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : entry);

/**
 * Listings of a node beyond its first one (#1470): two sides moved it at the same time, and the merge
 * keeps both inserts. The first listing on the walk from the root stays, as in `yEnsureTree`, so what
 * is read before a repair equals what the repair keeps. Lists nothing reaches only lose entries they
 * name twice. `childrenOf` returns `undefined` for an id without a node.
 */
export function secondListings(
  rootId: string,
  ids: Iterable<string>,
  childrenOf: (id: string) => readonly string[] | undefined,
): { drop: Map<string, Set<number>>; parents: Map<string, string> } {
  const drop = new Map<string, Set<number>>();
  /** Nodes that lose a listing, with the parent that keeps them. */
  const parents = new Map<string, string>();
  const keeper = new Map<string, string>();
  const seen = new Set([rootId]);
  const walked = new Set<string>();
  const dropAt = (parent: string, index: number) => drop.set(parent, (drop.get(parent) ?? new Set()).add(index));
  const walk = (id: string): void => {
    walked.add(id);
    childrenOf(id)?.forEach((child, index) => {
      if (!childrenOf(child)) return;
      if (seen.has(child)) {
        dropAt(id, index);
        const kept = keeper.get(child);
        if (kept) parents.set(child, kept);
        return;
      }
      seen.add(child);
      keeper.set(child, id);
      walk(child);
    });
  };
  if (childrenOf(rootId)) walk(rootId);
  for (const id of ids) {
    if (walked.has(id)) continue;
    const named = new Set<string>();
    childrenOf(id)?.forEach((child, index) => (named.has(child) ? dropAt(id, index) : named.add(child)));
  }
  return { drop, parents };
}

/** Removes second listings from the Y.Doc, so that a list index means what the map shows (#1470). */
export function yDropSecondListings(yDoc: Y.Doc): void {
  const yNodes = yDoc.getMap<Y.Map<unknown>>("nodes");
  const listOf = (id: string) => yNodes.get(id)?.get("children") as Y.Array<string> | undefined;
  const { drop, parents } = secondListings(
    (yDoc.getMap("meta").get("rootId") as string | undefined) ?? "",
    yNodes.keys(),
    (id) => (yNodes.has(id) ? (listOf(id)?.toArray() ?? []) : undefined),
  );
  if (drop.size === 0) return;
  yDoc.transact(() => {
    for (const [id, indexes] of drop) {
      for (const index of [...indexes].sort((a, b) => b - a)) listOf(id)!.delete(index, 1);
    }
    for (const [id, parent] of parents) {
      if (yNodes.get(id)!.get("parentId") !== parent) yNodes.get(id)!.set("parentId", parent);
    }
  });
}

/**
 * Makes the child lists of a Y.Doc a tree again (#860).
 *
 * Two sides can move branches against each other (A under B, B under A). Each side's change is valid
 * alone; merged, the child lists form a circle that no list from the root reaches: both branches
 * vanish from the map and the file. A node can also end up in two lists (moved to two places).
 *
 * 1. Walk the lists from the root. A node reached a second time is removed from that list; the
 *    first listing stays. A reachable node gets the parent that lists it.
 * 2. A node nothing reaches is hung up again, in id order so that every replica decides the same.
 *    Of a circle the smallest id is the head. The head goes under the parent its entry names if
 *    that parent is shown and the subtree still fits Markdown's six heading levels, else under the
 *    root. The subtree stays with it; levels are set from the new parent.
 *
 * A second root (#996): a client that opens a file whose heading ids were not saved derives other
 * node ids than the live room and seeds its own tree into the same Y.Doc. Two roots compete.
 * - `anchorRootId` is the root the room has been using. If the root entry names another node and
 *   the anchor still exists, the anchor is put back: a late seed never takes the room over.
 * - A tree under a second root with the same titles and texts as the root's tree is such a seed
 *   and is dropped (nodes and texts), so every text is shown once. A second root whose tree
 *   differs (an edit that only lives there) is hung under the root like any other lost branch;
 *   nothing is lost.
 * - The root itself never has a parent. A parent entry on the root would close a circle.
 *
 * Returns the number of changes written (0: the tree was fine, nothing was written). A second call
 * returns 0. Never throws on a broken tree. A node is deleted only as part of a duplicate seed.
 */
export function yEnsureTree(yDoc: Y.Doc, origin: unknown = TREE_REPAIR_ORIGIN, anchorRootId?: string): number {
  const yNodes = yDoc.getMap<Y.Map<unknown>>("nodes");
  const yMeta = yDoc.getMap("meta");
  const metaRootId = yMeta.get("rootId") as string | undefined;
  const rootId = anchorRootId && yNodes.has(anchorRootId) ? anchorRootId : metaRootId;
  const root = rootId ? yNodes.get(rootId) : undefined;
  if (!rootId || !root) return 0;
  const yContents = yDoc.getMap<Y.Text>("nodeContents");

  const childrenOf = (id: string): string[] => (yNodes.get(id)?.get("children") as Y.Array<string> | undefined)?.toArray() ?? [];
  const parentOf = (id: string): string | null => (yNodes.get(id)?.get("parentId") as string | null | undefined) ?? null;
  const levelOf = (id: string): number => (yNodes.get(id)?.get("level") as number | undefined) ?? 1;

  const visited = new Set<string>([rootId]);
  const level = new Map<string, number>([[rootId, levelOf(rootId)]]);
  const removals = new Map<string, number[]>();
  const parentFixes = new Map<string, string>();
  const levelFixes = new Map<string, number>();
  const attaches: { id: string; parent: string }[] = [];
  const drops: string[] = [];

  /** `fresh`: the subtree was hung up again, so its levels follow its parent instead of the entry. */
  const walk = (id: string, fresh: boolean): void => {
    childrenOf(id).forEach((child, index) => {
      if (!yNodes.has(child)) return;
      if (visited.has(child)) {
        removals.set(id, [...(removals.get(id) ?? []), index]);
        return;
      }
      visited.add(child);
      if (parentOf(child) !== id) parentFixes.set(child, id);
      const childLevel = fresh ? level.get(id)! + 1 : levelOf(child);
      if (fresh && levelOf(child) !== childLevel) levelFixes.set(child, childLevel);
      level.set(child, childLevel);
      walk(child, fresh);
    });
  };
  walk(rootId, false);

  /** Levels the subtree of `id` spans (1: only the node itself), over nodes still unreached. */
  const height = (id: string, seen: Set<string>): number => {
    let deepest = 0;
    for (const child of childrenOf(id)) {
      if (!yNodes.has(child) || visited.has(child) || seen.has(child)) continue;
      seen.add(child);
      deepest = Math.max(deepest, height(child, seen));
    }
    return 1 + deepest;
  };

  /**
   * Everything a user can edit on a subtree, in order: title, text, metadata and the shapes of the
   * children. The level is not compared: a copy under another parent has other levels. A node met
   * twice ends the walk (a circle). Two subtrees count as the same copy only if this is equal, so a
   * change in a copy (also in a status or a tag) keeps the copy as a branch and loses nothing.
   */
  const shapeOf = (id: string, seen: Set<string>): unknown => {
    if (seen.has(id) || !yNodes.has(id)) return null;
    seen.add(id);
    const node = yNodes.get(id)!;
    return [
      String(node.get("title") ?? ""),
      yContents.get(id)?.toString() ?? "",
      node.get("metadata") ?? null,
      childrenOf(id).map((child) => shapeOf(child, seen)),
    ];
  };
  // Only a second head needs it; a tree with one root never pays for the walk.
  let rootShape: string | undefined;

  /** The nodes of the subtree under `id` that no earlier step has taken. */
  const subtreeOf = (id: string): string[] => {
    const found = new Set<string>();
    const take = (current: string) => {
      if (visited.has(current) || found.has(current) || !yNodes.has(current)) return;
      found.add(current);
      for (const child of childrenOf(current)) take(child);
    };
    take(id);
    return [...found];
  };

  for (const id of [...yNodes.keys()].sort()) {
    if (visited.has(id)) continue;
    // Climb the parent entries to the top of what is left. In a circle the smallest id is the head.
    let head = id;
    const climbed = [id];
    for (let up = parentOf(head); up && yNodes.has(up) && !visited.has(up); up = parentOf(head)) {
      const at = climbed.indexOf(up);
      if (at >= 0) {
        head = climbed.slice(at).sort()[0]!;
        break;
      }
      climbed.push(up);
      head = up;
    }

    const named = parentOf(head);
    if (named === null && stableJson(shapeOf(head, new Set())) === (rootShape ??= stableJson(shapeOf(rootId, new Set())))) {
      // A second root with the root's own titles and texts: a late seed of the same file.
      for (const dropped of subtreeOf(head)) {
        visited.add(dropped);
        drops.push(dropped);
      }
      continue;
    }
    const fits = (parent: string) => level.get(parent)! + height(head, new Set([head])) <= MAX_HEADING_LEVEL;
    const parent = named && visited.has(named) && fits(named) ? named : rootId;
    visited.add(head);
    attaches.push({ id: head, parent });
    if (parentOf(head) !== parent) parentFixes.set(head, parent);
    const headLevel = level.get(parent)! + 1;
    if (levelOf(head) !== headLevel) levelFixes.set(head, headLevel);
    level.set(head, headLevel);
    walk(head, true);
  }

  const rootFix = metaRootId !== rootId;
  const rootParentFix = parentOf(rootId) !== null;
  const changes = (rootFix ? 1 : 0) + (rootParentFix ? 1 : 0) + drops.length + [...removals.values()].reduce((sum, indexes) => sum + indexes.length, 0) + attaches.length + parentFixes.size + levelFixes.size;
  if (changes === 0) return 0;

  yDoc.transact(() => {
    if (rootFix) yMeta.set("rootId", rootId);
    if (rootParentFix) root.set("parentId", null);
    for (const id of drops) {
      yNodes.delete(id);
      yContents.delete(id);
    }
    for (const [id, indexes] of removals) {
      const list = yNodes.get(id)!.get("children") as Y.Array<string>;
      for (const index of indexes.sort((a, b) => b - a)) list.delete(index, 1);
    }
    for (const { id, parent } of attaches) (yNodes.get(parent)!.get("children") as Y.Array<string>).push([id]);
    for (const [id, parent] of parentFixes) yNodes.get(id)!.set("parentId", parent);
    for (const [id, value] of levelFixes) yNodes.get(id)!.set("level", value);
  }, origin);
  return changes;
}
