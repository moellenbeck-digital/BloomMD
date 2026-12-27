import { fileRevisionOf, overwritesForeignChange, parseFile, serializeToMarkdown } from "@bloommd/core";
import type { FileStore } from "@bloommd/core/file-store";

export type LocalSaveResult =
  | { success: true; fileRevision: string }
  | { success: false; error: "VERSION_CONFLICT"; conflict: { markdown: string } };

/** A note of the local folder, with the version a later save is checked against (#1285). */
export async function readLocalNote(store: FileStore, filename: string) {
  const doc = await store.read(filename);
  return { ...doc, fileRevision: fileRevisionOf(doc.filePath, doc.rawMarkdown) };
}

/**
 * Saves a note of the local folder. With `baseRevisions` the file must still be one of these versions,
 * checked under the store's file lock; without them it is written unchecked.
 */
export async function saveLocalNote(store: FileStore, fullPath: string, markdown: string, baseRevisions?: string[]): Promise<LocalSaveResult> {
  const doc = parseFile(fullPath, markdown);
  const written = serializeToMarkdown(doc);
  let stored: string | null = null;
  const conflict = new Error("VERSION_CONFLICT");
  try {
    const precondition = (current: string | null) => {
      stored = current;
      if (baseRevisions && overwritesForeignChange(fullPath, current, written, baseRevisions)) throw conflict;
    };
    await store.write(doc, { precondition });
  } catch (error) {
    if (error !== conflict) throw error;
    return { success: false, error: "VERSION_CONFLICT", conflict: { markdown: stored ?? "" } };
  }
  return { success: true, fileRevision: fileRevisionOf(fullPath, written) };
}
