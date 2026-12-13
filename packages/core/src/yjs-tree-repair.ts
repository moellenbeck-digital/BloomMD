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
 * Returns the number of changes written (0: the tree was fine, nothing was written). A second call
 * returns 0. Never throws on a broken tree and never deletes a node.
 */
export function yEnsureTree(yDoc: Y.Doc, origin: unknown = TREE_REPAIR_ORIGIN): number {
  const yNodes = yDoc.getMap<Y.Map<unknown>>("nodes");
  const rootId = yDoc.getMap("meta").get("rootId") as string | undefined;
  const root = rootId ? yNodes.get(rootId) : undefined;
  if (!rootId || !root) return 0;

  const childrenOf = (id: string): string[] => (yNodes.get(id)?.get("children") as Y.Array<string> | undefined)?.toArray() ?? [];
  const parentOf = (id: string): string | null => (yNodes.get(id)?.get("parentId") as string | null | undefined) ?? null;
  const levelOf = (id: string): number => (yNodes.get(id)?.get("level") as number | undefined) ?? 1;

  const visited = new Set<string>([rootId]);
  const level = new Map<string, number>([[rootId, levelOf(rootId)]]);
  const removals = new Map<string, number[]>();
  const parentFixes = new Map<string, string>();
  const levelFixes = new Map<string, number>();
  const attaches: { id: string; parent: string }[] = [];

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

  const changes = [...removals.values()].reduce((sum, indexes) => sum + indexes.length, 0) + attaches.length + parentFixes.size + levelFixes.size;
  if (changes === 0) return 0;

  yDoc.transact(() => {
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
