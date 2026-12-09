/**
 * The citation of a search hit (ticket #667, docs/SUCHE-UND-RAG-PILOT.md §3).
 *
 * A citation lets a reader check a claim against its source: which file, which section (heading and
 * node id), which version of the map and the passage word for word. Three rules hold:
 *
 * - The citation is built only from a document the recipient may read: `boundary.canRead(path)` is
 *   asked here once more, although the search asked it before it opened the document (a second
 *   safeguard, not the only one). A path that may not be read has no citation — and no trace of one.
 * - The excerpt is a piece of the text the recipient already got (rule 3): never joined, shortened
 *   with an ellipsis or normalised, so it stands word for word in the node (or the file).
 * - The version is the one `bloommd_get_map` shows. It changes with the map, so an old citation is
 *   outdated, not false (rule 5).
 *
 * The rules of who may read are not defined here; they come in as a `ReadBoundary` (#668).
 */
import { knowledgeStaleMark, type KnowledgeStaleMark } from "./knowledge";
import { parseHeadingTree, flattenHeadings, type MarkdownHeadingNode } from "./obsidian-markdown";
import type { ReadBoundary } from "./read-boundary";

export interface CitationSection {
  /** The heading text; empty when the passage sits above the first heading of a file. */
  heading: string;
  /** The node id as `bloommd_get_map` shows it; empty together with an empty heading. */
  nodeId: string;
}

export interface Citation {
  /** The path of the source. */
  source: string;
  section: CitationSection;
  /** The version of the map, the same `bloommd_get_map` shows for it. */
  version: string;
  /** A passage, word for word from the node (or the file). */
  excerpt: string;
  /** 1-based line of the passage; only the file search knows it (not a node, not a frontmatter citation). */
  line?: number;
  /**
   * Only the semantic stage sets it (ticket #679, docs/SEMANTISCHE-SUCHE.md 3.4): the 0-based number of the
   * chunk within its node. `(section.nodeId, chunkNo)` names the chunk; `excerpt` is then the chunk text.
   */
  chunkNo?: number;
  /**
   * Only set when the card is Z2 (expired or `veraltet`/`ersetzt`/`verworfen`, #666): a citation of
   * such a card carries its status and review date, so nobody takes it for a valid source. Judged
   * as of `boundary.now`, like the rights; absent for a valid card and for a file without frontmatter.
   */
  stale?: KnowledgeStaleMark;
}

/** A document that has been read: its path, its text and the version under which it was read. */
export interface CitableDocument {
  path: string;
  markdown: string;
  version: string;
}

const CONTEXT = 60;
const MAX_EXCERPT = 200;

/** A verbatim slice of `text` around `[at, at + length)`, without cutting a surrogate pair. */
function windowAround(text: string, at: number, length: number): string {
  let start = Math.max(0, at - CONTEXT);
  let end = Math.min(text.length, at + length + CONTEXT);
  if (start > 0 && /[\uDC00-\uDFFF]/.test(text[start] ?? "")) start += 1;
  if (end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1] ?? "")) end -= 1;
  return text.slice(start, end).trim();
}

/** The earliest of `terms` in `text` (case-insensitive), or null. */
function earliest(text: string, terms: string[]): { at: number; length: number } | null {
  const lower = text.toLowerCase();
  let found: { at: number; length: number } | null = null;
  for (const term of terms) {
    const at = lower.indexOf(term);
    if (at >= 0 && (!found || at < found.at)) found = { at, length: term.length };
  }
  return found;
}

/**
 * Citations for the node hits of ONE document. Returns a function from node id and the words of the
 * query to a citation, or to null for an unknown node and for a document the boundary does not
 * allow. The outline is parsed once per document, not once per hit.
 */
export function nodeCitations(boundary: ReadBoundary, document: CitableDocument): (nodeId: string, terms: string[]) => Citation | null {
  if (!boundary.canRead(document.path)) return () => null;
  const stale = knowledgeStaleMark(document.markdown, boundary.now);
  let nodes: Map<string, MarkdownHeadingNode> | null = null;
  return (nodeId, terms) => {
    nodes ??= new Map(flattenHeadings(parseHeadingTree(document.markdown)).map((node) => [node.id, node]));
    const node = nodes.get(nodeId);
    if (!node) return null;
    const needles = terms.map((term) => term.toLowerCase()).filter(Boolean);
    let excerpt = "";
    // The text of the node as `bloommd_get_node` shows it: the line of the first match, with some context.
    for (const line of node.content.split("\n")) {
      const match = earliest(line, needles);
      if (match) {
        excerpt = windowAround(line, match.at, match.length);
        break;
      }
    }
    // A hit on the heading alone: the heading is the passage.
    if (!excerpt) excerpt = node.title;
    return { source: document.path, section: { heading: node.title, nodeId: node.id }, version: document.version, excerpt, ...(stale ? { stale } : {}) };
  };
}

/** The lines between the two `---` fences of the frontmatter, or null for a file without one. */
function frontmatterLines(markdown: string): string[] | null {
  const lines = markdown.replace(/^﻿/, "").replace(/\r\n/g, "\n").split("\n");
  if (lines[0]?.trimEnd() !== "---") return null;
  const end = lines.findIndex((line, index) => index > 0 && /^(---|\.\.\.)\s*$/.test(line));
  return end < 0 ? null : lines.slice(1, end);
}

/**
 * The frontmatter line a search hit stands for: the line of `field` (with the lines that continue it: a list, a folded
 * value) that contains one of the `needles`; else the line of the field itself. Null when the file has no such field.
 */
function frontmatterLineOf(lines: string[], field: string | undefined, needles: string[]): string | null {
  const hasNeedle = (line: string) => needles.some((needle) => line.toLowerCase().includes(needle));
  if (!field) return lines.find(hasNeedle) ?? null;
  const key = new RegExp(`^[\\s"']*${field}["']?\\s*:`);
  const start = lines.findIndex((line) => key.test(line));
  if (start < 0) return null;
  const region = [lines[start]!];
  for (const line of lines.slice(start + 1)) {
    if (!/^(\s+\S|-\s)/.test(line)) break;
    region.push(line);
  }
  return region.find(hasNeedle) ?? region[0]!;
}

/**
 * The citation of a frontmatter hit (ticket #770). Same build and same reading limit as the others: asked against the
 * boundary once more, so a path that may not be read has none. The section is empty (heading and node id), like for a
 * passage above the first heading. The excerpt is the frontmatter line that matched, word for word (`terms` are the
 * lower-cased words of the query, `field` the field the search reported). Null for a path the boundary does not allow and
 * when the frontmatter has no such line.
 */
export function frontmatterCitation(boundary: ReadBoundary, document: CitableDocument, terms: string[], field?: string): Citation | null {
  if (!boundary.canRead(document.path)) return null;
  const lines = frontmatterLines(document.markdown);
  if (!lines) return null;
  const needles = terms.map((term) => term.toLowerCase()).filter(Boolean);
  const line = frontmatterLineOf(lines, field, needles)?.trim();
  if (!line) return null;
  const match = earliest(line, needles);
  const excerpt = line.length > MAX_EXCERPT && match ? windowAround(line, match.at, match.length) : line.slice(0, MAX_EXCERPT).trim();
  if (!excerpt) return null;
  const stale = knowledgeStaleMark(document.markdown, boundary.now);
  return { source: document.path, section: { heading: "", nodeId: "" }, version: document.version, excerpt, ...(stale ? { stale } : {}) };
}

/**
 * The citation of a file hit that has no passage to quote (a file without any heading whose title or path matched, ticket
 * #770): empty section, the `excerpt` given (the title) as the passage. Null for a path the boundary does not allow.
 */
export function fileCitation(boundary: ReadBoundary, document: CitableDocument, excerpt: string): Citation | null {
  if (!boundary.canRead(document.path)) return null;
  const text = excerpt.trim();
  if (!text) return null;
  const stale = knowledgeStaleMark(document.markdown, boundary.now);
  return { source: document.path, section: { heading: "", nodeId: "" }, version: document.version, excerpt: text, ...(stale ? { stale } : {}) };
}

/** The nearest heading at or above the 1-based `line`. */
function sectionAtLine(markdown: string, line: number): CitationSection {
  let owner: MarkdownHeadingNode | null = null;
  for (const node of flattenHeadings(parseHeadingTree(markdown))) {
    if (node.startLine <= line - 1 && (!owner || node.startLine > owner.startLine)) owner = node;
  }
  return owner ? { heading: owner.title, nodeId: owner.id } : { heading: "", nodeId: "" };
}

/**
 * The citation of a line of a file (the file search). `needle` is the lower-cased text that matched;
 * without it, or when the line does not contain it, the beginning of the line is the passage.
 * Null for a path the boundary does not allow, a line outside the file and an empty line.
 */
export function lineCitation(boundary: ReadBoundary, document: CitableDocument, line: number, needle?: string): Citation | null {
  if (!boundary.canRead(document.path)) return null;
  const text = document.markdown.replace(/\r\n/g, "\n").split("\n")[line - 1];
  if (text === undefined || !text.trim()) return null;
  const match = needle ? earliest(text, [needle.toLowerCase()]) : null;
  const excerpt = match ? windowAround(text, match.at, match.length) : text.slice(0, MAX_EXCERPT).trim();
  if (!excerpt) return null;
  const stale = knowledgeStaleMark(document.markdown, boundary.now);
  return { source: document.path, section: sectionAtLine(document.markdown, line), version: document.version, excerpt, line, ...(stale ? { stale } : {}) };
}
