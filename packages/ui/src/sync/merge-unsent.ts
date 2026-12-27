import * as Y from "yjs";
import { listConflictCopies, planOfflineMerge, yDocToDocument, type MindMapDocument, type OfflineMergeInput } from "@bloommd/core/browser";

/**
 * Two sets of edits of one cloud note that no server has seen (#1248): the offline queue of an earlier
 * session, and what was typed into the freshly loaded note before a session could be set up. Both are
 * brought together with conflict rule A, in the order they were made: first the queue onto the loaded
 * note, then the typed edits onto that. The result builds on `loaded`, which is the base the server
 * has to compare it with.
 *
 * Returns null if the two cannot be merged without losing a text; the caller then keeps them apart.
 */
export function mergeUnsentWithQueue(input: {
  /** State of the note on screen. */
  screen: Uint8Array;
  /** State the note was loaded with, before the typed edits. */
  loaded: Uint8Array;
  queue: { state: Uint8Array; base: Uint8Array; savedAt: number; lineageId?: string };
  device: string;
}): Y.Doc | null {
  const { screen, loaded, queue, device } = input;
  const merged = docFrom(loaded);
  const apply = (edits: Omit<OfflineMergeInput, "device">) => planOfflineMerge(merged, { ...edits, device }).commit();
  try {
    apply({ base: queue.base, local: queue.state, at: queue.savedAt, sharedHistory: queue.lineageId !== undefined });
    const author = { device, at: queue.savedAt };
    const authors = new Map([...read(merged).nodes.keys()].map((id) => [id, author]));
    apply({ base: loaded, local: screen, at: Date.now(), sharedHistory: true, authors });
  } catch (error) {
    console.warn("[BloomMD] Offline edits and typed input cannot be merged:", error instanceof Error ? error.name : "unknown");
    merged.destroy();
    return null;
  }
  const result = read(merged);
  if (keepsTexts(result, queue.base, queue.state) && keepsTexts(result, loaded, screen)) return merged;
  merged.destroy();
  return null;
}

function docFrom(state: Uint8Array): Y.Doc {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, state);
  return doc;
}

const read = (doc: Y.Doc): MindMapDocument => yDocToDocument(doc);

/** Every text written between `before` and `after` is shown by `result`, in its node or in a conflict copy. */
function keepsTexts(result: MindMapDocument, before: Uint8Array, after: Uint8Array): boolean {
  const old = read(docFrom(before)).nodes;
  const shown = new Set<string>();
  const visit = (id: string) => {
    if (shown.has(id) || !result.nodes.has(id)) return;
    shown.add(id);
    result.nodes.get(id)!.children.forEach(visit);
  };
  visit(result.rootId);
  const texts = [
    ...[...shown].map((id) => result.nodes.get(id)!),
    ...listConflictCopies(result).filter((copy) => shown.has(copy.id)),
  ];
  return [...read(docFrom(after)).nodes].every(([id, node]) => {
    const previous = old.get(id);
    if (previous && previous.title === node.title && previous.content === node.content) return true;
    return texts.some((text) => text.title === node.title && text.content === node.content);
  });
}
