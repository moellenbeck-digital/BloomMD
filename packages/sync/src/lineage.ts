import { createHash } from "node:crypto";
import { access, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import type { ConflictAuthor, MindMapDocument } from "@bloommd/core";
import { resolveMarkdownPath } from "@bloommd/core/paths";
import { moveSyncLineageFile, removeSyncLineageFile, syncLineagePath } from "@bloommd/core/sync-lineage-file";

/**
 * The Yjs history of a room together with the stored document it belongs to (#261, #493).
 *
 * An offline client brings a state built on the room's history. The CRDT merge only keeps its edits
 * when the room continues that same history. A room rebuilt from Markdown alone starts a new one:
 * node ids are derived from the text again and the client is refused (`OfflineIdentityConflictError`).
 */
export interface RoomLineage {
  /** Name of this history, handed to devices (#861); a history stored before it existed has none. */
  id?: string;
  state: Uint8Array;
  /** `lineageFingerprint` of the document the history shows. */
  content: string;
  version: number | undefined;
  /** Who last changed which node; names the device of a later conflict copy. */
  authors: Array<[string, ConflictAuthor]>;
}

/**
 * Fingerprint of what storage holds, without node ids and without the frontmatter (`updated` changes
 * with every save). A file read again after a restart gets ids derived from its text, not the ids the
 * room had (#493); references between nodes (parent, children, relations) count as positions.
 */
export function lineageFingerprint(document: MindMapDocument): string {
  const positions = new Map<string, number>();
  const visit = (id: string) => {
    const node = document.nodes.get(id);
    if (!node || positions.has(id)) return;
    positions.set(id, positions.size);
    for (const child of node.children) visit(child);
  };
  visit(document.rootId);
  for (const id of [...document.nodes.keys()].sort()) visit(id);
  const nodes = [...positions.keys()].map((id) => {
    const { id: _id, ...node } = document.nodes.get(id)!;
    return node;
  });
  const canonical = JSON.stringify(nodes, (_key, value: unknown) =>
    typeof value === "string" && positions.has(value) ? `#${positions.get(value)}` : value);
  return createHash("sha256").update(canonical).digest("hex");
}

export interface LineageStore {
  /**
   * True for a store that keeps the history of cloud documents together with their version (#861).
   * Such a store is only used for rooms that have a version; the folder store only for rooms without one.
   */
  versioned?: boolean;
  save(roomKey: string, lineage: RoomLineage): Promise<void>;
  /** The stored history of a room, or null if there is none. */
  load(roomKey: string): Promise<RoomLineage | null>;
  /** Removes the stored history of a room (document deleted); no error if there is none. */
  remove(roomKey: string): Promise<void>;
  /** Moves the stored history to the room's new key (document renamed); nothing if there is none. */
  move(fromKey: string, toKey: string): Promise<void>;
}

interface StoredLineage {
  roomKey: string;
  id?: string;
  content: string;
  version: number | null;
  authors: Array<[string, ConflictAuthor]>;
  state: string;
}

/**
 * One file per room under `directory`, named by a hash of the room key (keys can hold ids and
 * characters that do not belong in a path). Written after each successful save of the room, so a
 * restart, even without a graceful shutdown, finds the history of the last saved state.
 *
 * Only for the folder mode (#493): the file holds the whole document and the device names of its
 * authors. The folder mode keeps the document itself as a plain file beside it; cloud documents
 * must not get a copy outside the database. Directory and files are readable by the owner only.
 *
 * With `documentsDir` a written history is removed again if its document is gone by then: the app
 * deletes and renames documents itself (#986), and a slow write must not bring their history back.
 */
export function createFileLineageStore(directory: string, documentsDir?: string): LineageStore {
  const fileOf = (roomKey: string) => syncLineagePath(directory, roomKey);
  async function documentIsGone(roomKey: string): Promise<boolean> {
    if (!documentsDir) return false;
    try {
      await access(resolveMarkdownPath(documentsDir, roomKey));
      return false;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return true;
      throw error;
    }
  }
  return {
    async save(roomKey, lineage) {
      await mkdir(directory, { recursive: true, mode: 0o700 });
      const file = fileOf(roomKey);
      const stored: StoredLineage = {
        roomKey,
        ...(lineage.id ? { id: lineage.id } : {}),
        content: lineage.content,
        version: lineage.version ?? null,
        authors: lineage.authors,
        state: Buffer.from(lineage.state).toString("base64"),
      };
      // Write and rename: a crash during the write leaves the previous history, never half a file.
      const temporary = `${file}.${process.pid}.tmp`;
      await writeFile(temporary, JSON.stringify(stored), { mode: 0o600 });
      await rename(temporary, file);
      // Checked after the write: a delete that comes later removes the file itself.
      if (await documentIsGone(roomKey)) await removeSyncLineageFile(directory, roomKey);
    },
    async load(roomKey) {
      let raw: string;
      try {
        raw = await readFile(fileOf(roomKey), "utf8");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
        throw error;
      }
      const stored = JSON.parse(raw) as StoredLineage;
      if (stored.roomKey !== roomKey) return null;
      return {
        ...(typeof stored.id === "string" && stored.id ? { id: stored.id } : {}),
        state: new Uint8Array(Buffer.from(stored.state, "base64")),
        content: stored.content,
        version: stored.version ?? undefined,
        authors: Array.isArray(stored.authors) ? stored.authors : [],
      };
    },
    remove: (roomKey) => removeSyncLineageFile(directory, roomKey),
    move: (fromKey, toKey) => moveSyncLineageFile(directory, fromKey, toKey),
  };
}
