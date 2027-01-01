import * as Y from "yjs";

/** A title this person wrote, replaced by someone who had not received it (#1306). */
export interface ReplacedTitle {
  nodeId: string;
  title: string;
  newTitle: string;
}

interface Written {
  map: Y.Map<unknown>;
  id: Y.ID;
  title: string;
}

// Yjs keeps the winner of concurrent writes to one key and drops the other silently. Which write saw
// which is only recorded on the internal items; the test "#1306 Yjs internals" guards these accesses.
const titleItem = (map: Y.Map<unknown>): Y.Item | undefined =>
  (map as unknown as { _map: Map<string, Y.Item> })._map.get("title");
const getItem = (Y as unknown as { getItem: (store: unknown, id: Y.ID) => Y.Item | Y.GC }).getItem;

/** Whether the writer of `item` had my write `mine` before them: it is among the items it was placed after. */
function buildsOn(doc: Y.Doc, item: Y.Item, mine: Y.ID): boolean {
  let id = item.origin;
  while (id) {
    const found = getItem((doc as unknown as { store: unknown }).store, id);
    // Deleted neighbours of one client may be merged into one struct.
    if (id.client === mine.client && found.id.clock <= mine.clock && mine.clock <= id.clock) return true;
    id = (found as Y.Item).origin ?? null;
  }
  return false;
}

/**
 * Remembers the titles written here and reports each one a remote change replaced without having seen it.
 * `remember` is called only for a rename by this person, so loading and applying a file never count.
 */
export function watchReplacedTitles(doc: Y.Doc, onReplaced: (replaced: ReplacedTitle) => void) {
  const written = new Map<string, Written>();
  const nodes = doc.getMap<Y.Map<unknown>>("nodes");

  doc.on("afterTransaction", (transaction: Y.Transaction) => {
    if (transaction.local) {
      if (!(transaction.origin instanceof Y.UndoManager)) return;
      for (const [nodeId, entry] of written) {
        if (transaction.changed.get(entry.map as unknown as Y.AbstractType<Y.YEvent<any>>)?.has("title")) written.delete(nodeId);
      }
      return;
    }
    for (const [nodeId, entry] of written) {
      const map = nodes.get(nodeId);
      const item = map === entry.map ? titleItem(map) : undefined;
      if (item && item.id.client === entry.id.client && item.id.clock === entry.id.clock) continue;
      written.delete(nodeId);
      // Deleted or replaced as a whole node: there is no title to give back.
      if (!map || !item) continue;
      const newTitle = map.get("title") as string;
      if (newTitle !== entry.title && !buildsOn(doc, item, entry.id)) onReplaced({ nodeId, title: entry.title, newTitle });
    }
  });

  return {
    remember(nodeId: string) {
      const map = nodes.get(nodeId);
      const item = map && titleItem(map);
      if (map && item) written.set(nodeId, { map, id: item.id, title: map.get("title") as string });
    },
  };
}
