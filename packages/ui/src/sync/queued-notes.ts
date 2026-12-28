import { yDocToDocument, type MindMapListEntry } from "@bloommd/core/browser";
import { docFromRecord, hasQueuedEdits, type OfflineStorage } from "./offline-queue";

export interface QueuedNote {
  filename: string;
  title: string;
}

/**
 * The notes of this workspace whose local queue holds changes the server has not confirmed (#1307), without the
 * open one. Only notes in the current file list are named, so a queue left behind by another account, or of a
 * deleted note, never shows. The list is only asked for when something is queued.
 */
export async function findQueuedNotes(input: {
  storage: OfflineStorage;
  workspaceId: string | null;
  openKey: string | null;
  list: () => Promise<MindMapListEntry[]>;
}): Promise<QueuedNote[]> {
  const { storage, openKey, list } = input;
  const prefix = `${input.workspaceId ?? "local"}:`;
  const queued = [];
  for (const key of (await storage.keys?.()) ?? []) {
    if (!key.startsWith(prefix) || key === openKey) continue;
    const record = await storage.load(key);
    if (!hasQueuedEdits(record)) continue;
    const doc = docFromRecord(record);
    queued.push(yDocToDocument(doc));
    doc.destroy();
  }
  if (queued.length === 0) return [];
  const files = await list();
  return queued.flatMap((note) => {
    // By id first: it survives a rename.
    const entry = files.find((file) => note.frontmatter.id && file.frontmatter?.id === note.frontmatter.id)
      ?? files.find((file) => file.filename === note.filePath);
    return entry ? [{ filename: entry.filename, title: entry.frontmatter?.title?.trim() || entry.filename }] : [];
  });
}
