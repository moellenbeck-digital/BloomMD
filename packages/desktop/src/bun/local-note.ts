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
 * A shared note gets no revision and is written unchecked, because its sync room writes the same file.
 */
export async function readLocalNote(store: FileStore, filename: string, shared = false): Promise<MindMapDocument> {
  const doc = await store.read(filename);
  return shared ? doc : { ...doc, fileRevision: fileRevisionOf(doc.filePath, doc.rawMarkdown) };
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
  { baseRevisions, shared = false }: { baseRevisions?: string[]; shared?: boolean } = {},
): Promise<LocalSaveResult> {
  const doc = parseFile(fullPath, markdown);
  if (shared) {
    await store.write(doc);
    return { success: true };
  }
  const written = serializeToMarkdown(doc);
  try {
    await store.write(doc, baseRevisions && {
      precondition: (stored) => {
        if (overwritesForeignChange(fullPath, stored, written, baseRevisions)) throw new ForeignChange(stored ?? "");
      },
    });
  } catch (error) {
    if (error instanceof ForeignChange) return { success: false, error: "VERSION_CONFLICT", conflict: { markdown: error.markdown } };
    throw error;
  }
  return { success: true, fileRevision: fileRevisionOf(fullPath, written) };
}
