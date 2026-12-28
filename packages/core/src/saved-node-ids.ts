/**
 * The node ids a device saved a note with (#1286), kept on the server beside the note under
 * `.bloommd/saved-node-ids/`. The note itself holds no ids: a room built from it derives them from the
 * text, so a device that saved while disconnected would add its new nodes a second time.
 *
 * The ids name nodes of one exact content (`contentRevision`). Anything else (no file, a damaged one,
 * changed content) leaves the derived ids, and both copies of a node stay.
 */
import { createHash } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { contentRevision } from "./file-revision";
import { completeNodeIdMapping } from "./node-identity";
import { remapDocumentIds } from "./reconcile-document";
import type { MindMapDocument } from "./types";

interface SavedNodeIds {
  revision: string;
  /** One entry per node in document order; null for a node without an id of its own. */
  ids: Array<string | null>;
}

const NODE_ID = /^[A-Za-z0-9_-]+$/;

function savedNodeIdsPath(baseDir: string, filename: string): string {
  return join(baseDir, ".bloommd", "saved-node-ids", `${createHash("sha256").update(filename).digest("hex")}.json`);
}

export async function removeSavedNodeIds(baseDir: string, filename: string): Promise<void> {
  await rm(savedNodeIdsPath(baseDir, filename), { force: true });
}

/** Follows a renamed note; a note without saved ids leaves none under its new name either. */
export async function moveSavedNodeIds(baseDir: string, from: string, to: string): Promise<void> {
  if (from === to) return;
  try {
    await rename(savedNodeIdsPath(baseDir, from), savedNodeIdsPath(baseDir, to));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    await removeSavedNodeIds(baseDir, to);
  }
}

/**
 * Keeps the ids of `doc` listed in `nodeIds`. `written` is the note as it reads from disk: unless its
 * nodes line up with those of `doc` one by one, nothing is kept.
 */
export async function writeSavedNodeIds(baseDir: string, filename: string, doc: MindMapDocument, written: MindMapDocument, nodeIds: ReadonlySet<string>): Promise<void> {
  const sent = [...doc.nodes.values()];
  const read = [...written.nodes.values()];
  if (sent.length !== read.length || sent.some((node, i) => node.title !== read[i]!.title)) return;
  const saved: SavedNodeIds = {
    revision: contentRevision(written.rawMarkdown),
    ids: sent.map((node) => (nodeIds.has(node.id) ? node.id : null)),
  };
  const file = savedNodeIdsPath(baseDir, filename);
  await mkdir(join(file, ".."), { recursive: true, mode: 0o700 });
  const temporary = `${file}.${process.pid}.tmp`;
  await writeFile(temporary, JSON.stringify(saved), { mode: 0o600 });
  await rename(temporary, file);
}

export async function applySavedNodeIds(baseDir: string, filename: string, document: MindMapDocument): Promise<MindMapDocument> {
  try {
    const saved = JSON.parse(await readFile(savedNodeIdsPath(baseDir, filename), "utf8")) as Partial<SavedNodeIds> | null;
    const nodes = [...document.nodes.values()];
    const ids = saved?.ids;
    if (!Array.isArray(ids) || ids.length !== nodes.length || saved!.revision !== contentRevision(document.rawMarkdown)) return document;
    const named = ids.filter((id) => id !== null);
    if (!named.every((id) => typeof id === "string" && NODE_ID.test(id)) || new Set(named).size !== named.length) return document;
    const matched = new Map<string, string>();
    nodes.forEach((node, i) => {
      const id = ids[i];
      if (id) matched.set(node.id, id);
    });
    return remapDocumentIds(document, completeNodeIdMapping(nodes, matched));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      console.warn("[BloomMD] Saved node ids could not be read:", (error as NodeJS.ErrnoException).code ?? (error as Error).name);
    }
    return document;
  }
}
