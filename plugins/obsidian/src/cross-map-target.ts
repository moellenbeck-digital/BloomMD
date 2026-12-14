/** Ticket #882: where a relation into another note (`<note path>#<node id>`, #522) leads now. Reads only; nothing is stored. */
import { assignHeadingIds } from "./heading-ids";
import { flattenHeadings, parseHeadingTree, resolveCrossMapNode, type CrossMapRelationTarget, type CrossMapResolution } from "./markdown-document";

/** A resolution plus the title of the target note, for the entry ("aus <note>"). */
export interface CrossMapView {
  resolution: CrossMapResolution;
  mapTitle?: string;
}

/** What the lookup needs from the vault; Obsidian's vault and metadata cache behind it, a plain object in the tests. */
export interface CrossMapVault {
  /** The Markdown note at `path` (vault-relative), with its title; `null` when there is none. */
  note(path: string): { path: string; title: string } | null;
  read(path: string): Promise<string>;
}

/**
 * The node's current title (the core's `resolveCrossMapNode`, no second resolution). A note that is moved, renamed or
 * gone is `missing`, a note that cannot be read `unavailable` (no title); nothing is followed or rewritten.
 */
export async function resolveCrossMapTarget(target: CrossMapRelationTarget, vault: CrossMapVault): Promise<CrossMapView> {
  const note = vault.note(target.path) ?? vault.note(`${target.path}.md`);
  if (!note) return { resolution: { state: "missing" } };
  let markdown: string;
  try {
    markdown = await vault.read(note.path);
  } catch {
    return { resolution: { state: "unavailable" } };
  }
  // The ids the note's nodes have when it is opened as a map (the ones the tools and the relation use).
  const nodes = flattenHeadings(parseHeadingTree(assignHeadingIds(markdown).markdown));
  const resolution = resolveCrossMapNode(note.path, nodes, target.nodeId);
  return resolution.state === "ok" ? { resolution, mapTitle: note.title } : { resolution };
}
