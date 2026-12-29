import {
  fileRevisionOf,
  overwritesForeignChange,
  parseFile,
  serializeToMarkdown,
  type FileStore,
  type MindMapDocument,
} from "@bloommd/core";

/**
 * Local notes in file mode (#1285): a save must not replace a change made since the editor read the note.
 * This also holds for shared notes: their file is written by this client, not by the sync room.
 */
export async function readLocalNote(store: FileStore, filename: string): Promise<MindMapDocument> {
  const doc = await store.read(filename);
  return { ...doc, fileRevision: fileRevisionOf(doc.filePath, doc.rawMarkdown) };
}

export type LocalSaveResult =
  | { success: true; fileRevision?: string }
  | { success: false; error: "VERSION_CONFLICT"; conflict: { markdown: string } };

class ForeignChange extends Error {
  constructor(readonly markdown: string) { super("VERSION_CONFLICT"); }
}

export async function saveLocalNote(
  store: FileStore,
  fullPath: string,
  markdown: string,
  { baseRevisions }: { baseRevisions?: string[] } = {},
): Promise<LocalSaveResult> {
  const doc = parseFile(fullPath, markdown);
  const written = serializeToMarkdown(doc);
  try {
    await store.write(doc, baseRevisions && {
      precondition: (stored) => {
        // No base at all: the editor saw no file, so only a missing or empty one may be written.
        if (baseRevisions.length === 0 && !stored) return;
        if (overwritesForeignChange(fullPath, stored, written, baseRevisions)) throw new ForeignChange(stored ?? "");
      },
    });
  } catch (error) {
    if (error instanceof ForeignChange) return { success: false, error: "VERSION_CONFLICT", conflict: { markdown: error.markdown } };
    throw error;
  }
  return { success: true, fileRevision: fileRevisionOf(fullPath, written) };
}
