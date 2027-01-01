/**
 * The history files of the sync server in folder mode (#493): one per room under
 * `<documents>/.bloommd/sync-lineage/`, named by a hash of the room key (the document's path). Each
 * holds the whole document and the device names of its authors, so it follows its document when
 * `FileStore` deletes or renames it (#986). The content is written by `@bloommd/sync` (`lineage.ts`).
 */
import { createHash } from "node:crypto";
import { readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

export function syncLineageDirectory(documentsDir: string): string {
  return join(documentsDir, ".bloommd", "sync-lineage");
}

export function syncLineagePath(directory: string, roomKey: string): string {
  return join(directory, `${createHash("sha256").update(roomKey).digest("hex")}.json`);
}

/** Removes a room's history, including what an interrupted write left behind; no error if there is none. */
export async function removeSyncLineageFile(directory: string, roomKey: string): Promise<void> {
  const file = syncLineagePath(directory, roomKey);
  await rm(file, { force: true });
  const prefix = `${createHash("sha256").update(roomKey).digest("hex")}.json.`;
  const names = await readdir(directory).catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  });
  await Promise.all(names.filter((name) => name.startsWith(prefix)).map((name) => rm(join(directory, name), { force: true })));
}

/** Moves a room's history to a new room key; only removes leftovers if there is none. */
export async function moveSyncLineageFile(directory: string, fromKey: string, toKey: string): Promise<void> {
  if (fromKey === toKey) return;
  let raw: string | null = null;
  try {
    raw = await readFile(syncLineagePath(directory, fromKey), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  if (raw !== null) {
    // The file names its room: a copy under the new key is written first, then the old one goes.
    const file = syncLineagePath(directory, toKey);
    const temporary = `${file}.${process.pid}.tmp`;
    await writeFile(temporary, JSON.stringify({ ...(JSON.parse(raw) as object), roomKey: toKey }), { mode: 0o600 });
    await rename(temporary, file);
  }
  await removeSyncLineageFile(directory, fromKey);
}
