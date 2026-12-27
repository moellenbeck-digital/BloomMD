import { parseFrontmatter } from "./frontmatter";
import { parseFile, serializeToMarkdown } from "./parser";
import { stableJson } from "./yjs-tree-repair";

/**
 * Version of a note in file mode, where there is no database counter: a hash of its content (#1251).
 * `id`, `created` and `updated` are left out: the parser invents them for files without them, and every
 * write moves `updated`.
 */
export function contentRevision(markdown: string): string {
  const { data, content } = parseFrontmatter(serializeToMarkdown(parseFile("revision.md", markdown)));
  const { id: _id, created: _created, updated: _updated, ...frontmatter } = data;
  const text = `${stableJson(frontmatter)}\n${content}`;
  const hash = (seed: number) => {
    let value = seed;
    for (let i = 0; i < text.length; i++) value = Math.imul(value ^ text.charCodeAt(i), 0x01000193);
    return (value >>> 0).toString(16).padStart(8, "0");
  };
  return hash(0x811c9dc5) + hash(0x01234567);
}

/** Revision of the note at `path` with this content; the path gives the parser its title fallback. */
export function fileRevisionOf(path: string, markdown: string): string {
  return contentRevision(serializeToMarkdown(parseFile(path, markdown)));
}

/**
 * True when writing `written` would lose a change this client never saw (#1285): the stored content
 * (null: the file is gone) is neither one of the versions the client started from nor what it writes.
 */
export function overwritesForeignChange(path: string, stored: string | null, written: string, baseRevisions: string[]): boolean {
  if (stored === null) return true;
  const revision = fileRevisionOf(path, stored);
  return !baseRevisions.includes(revision) && revision !== fileRevisionOf(path, written);
}
