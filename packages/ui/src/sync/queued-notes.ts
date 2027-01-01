import { yDocToDocument, type MindMapListEntry } from "@bloommd/core/browser";
import { docFromRecord, hasQueuedEdits, noteKeyOf, type OfflineRecord, type OfflineStorage } from "./offline-queue";

export interface QueuedNote {
  /** Key of the queue record. */
  key: string;
  filename: string;
  title: string;
}

/** What one record holds, as far as this scan needs it; `note` is null when nothing is queued. */
interface Decoded {
  savedAt: number;
  note: { id: string | undefined; filePath: string } | null;
}

// Records stay after delivery, so their number grows: each is decoded again only after it was saved again.
const decodedByStorage = new WeakMap<OfflineStorage, Map<string, Decoded>>();

function decode(record: OfflineRecord): Decoded["note"] {
  if (!hasQueuedEdits(record)) return null;
  const doc = docFromRecord(record);
  try {
    const { frontmatter, filePath } = yDocToDocument(doc);
    return { id: frontmatter.id, filePath };
  } finally {
    doc.destroy();
  }
}

/**
 * The notes of this cloud workspace whose local queue holds changes the server has not confirmed (#1307), without
 * the open one. Without a workspace (file mode) there is nothing to report: saving to the file does not clear a
 * queue. Only notes in the current file list are named, so a queue left behind by another account, or of a
 * deleted note, never shows. The list is only asked for when something is queued.
 */
export async function findQueuedNotes(input: {
  storage: OfflineStorage;
  workspaceId: string | null;
  openKey: string | null;
  list: () => Promise<MindMapListEntry[]>;
}): Promise<QueuedNote[]> {
  const { storage, workspaceId, openKey, list } = input;
  if (!workspaceId) return [];
  const prefix = `${workspaceId}:`;
  const cache = decodedByStorage.get(storage) ?? new Map<string, Decoded>();
  decodedByStorage.set(storage, cache);
  const queued = new Map<string, NonNullable<Decoded["note"]>>();
  // A note has one entry per tab (#1580): any of them names it.
  for (const key of (await storage.keys?.()) ?? []) {
    const noteKey = noteKeyOf(key);
    if (!noteKey.startsWith(prefix) || noteKey === openKey || queued.has(noteKey)) continue;
    // One unreadable record must not hide the notices for the others.
    try {
      const record = await storage.load(key);
      if (!record) continue;
      let decoded = cache.get(key);
      if (decoded?.savedAt !== record.savedAt) {
        decoded = { savedAt: record.savedAt, note: decode(record) };
        cache.set(key, decoded);
      }
      if (decoded.note) queued.set(noteKey, decoded.note);
    } catch (error) {
      console.warn("[BloomMD] An unreadable offline queue was skipped:", { error: error instanceof Error ? error.name : "unknown" });
    }
  }
  if (queued.size === 0) return [];
  const files = await list();
  return [...queued].flatMap(([key, { id, filePath }]) => {
    // By id first: it survives a rename. The file name only counts where one side has no id, so that a new
    // note under the name of a deleted one is not mistaken for it.
    const entry = files.find((file) => id && file.frontmatter?.id === id)
      ?? files.find((file) => file.filename === filePath && (!id || !file.frontmatter?.id));
    return entry ? [{ key, filename: entry.filename, title: entry.frontmatter?.title?.trim() || entry.filename }] : [];
  });
}
