/**
 * The deterministic chunker of the semantic search (ticket #679, W12-3; docs/SEMANTISCHE-SUCHE.md 2.2, 2.3,
 * 3.4 and 6.1).
 *
 * A map is cut into chunks, one or more per node, and every chunk carries the fields of its citation. The
 * function is pure: no database, no model, no network, no clock. It knows neither the embedding model nor
 * the index, so decisions E1/E2 can stay open. Rules:
 *
 * - **Per node.** A chunk never crosses a node boundary. The text of a node is its own content, without its
 *   heading and without its children (their content is their own nodes). Text above the first heading
 *   (the map level) belongs to the node id `''`; the YAML frontmatter is not chunked, so a change of
 *   `status:` leaves every chunk and hash as it was (docs 2.3, row "Frontmatter geändert").
 * - **1 node = 1 chunk**, unless the text is longer than `MAX_CHUNK_CHARS`. Only then it is cut, first at
 *   paragraphs, then at lines, then at sentence ends, last at a hard position. Neighbouring chunks of one
 *   node overlap by `CHUNK_OVERLAP_CHARS`. An empty node yields no chunk.
 * - **Never split:** a table row (while it fits into one chunk) and a surrogate pair.
 * - **Verbatim.** Every chunk text is a trimmed slice of the node text, never joined, shortened or
 *   normalised (line ends are `\n`), so a citation can show it word for word.
 * - **`chunkNo`** counts per node id in document order, starting at 0. If a node id occurs twice in the
 *   input (parsed nodes may repeat one), the count continues, so `(nodeId, chunkNo)` stays unique.
 * - **`content_hash`** is not part of the chunker: `chunkContentHash(chunk, modelId)` binds chunker version,
 *   model and text, and nothing else (not the path, not the heading), so a renamed map or heading keeps it.
 *
 * Whoever changes the size, the overlap or any rule above MUST raise `CHUNKER_VERSION`: it enters every
 * hash, so the index rebuilds the chunks instead of mixing two ways of cutting (docs 2.3, last row).
 */
import type { Citation } from "./citation";
import { flattenHeadings, parseHeadingTree } from "./obsidian-markdown";
import { sha256Hex } from "./wiki-verification";

/** Version of the cutting rules. Raise it with every change of size, overlap or rule. */
export const CHUNKER_VERSION = 1;
/** The longest chunk text, in UTF-16 code units (the `length` of a JavaScript string). */
export const MAX_CHUNK_CHARS = 1500;
/** Overlap of two neighbouring chunks of one long node. */
export const CHUNK_OVERLAP_CHARS = 200;

/** The part of a parsed heading node the chunker needs (a `MarkdownHeadingNode` fits). */
export interface ChunkableNode {
  /** `bloommd:id` of the heading. */
  id: string;
  /** The heading text. */
  title: string;
  /** The node's own content, without heading and children. */
  content: string;
}

interface ChunkableMapBase {
  /** The path of the map; it only goes into the citation. */
  path: string;
  /** The version the map was read under (as `bloommd_get_map` shows it). */
  version: string;
}

/** A map as Markdown, or as nodes in document order that are already parsed (`preamble`: text above the first heading). */
export type ChunkableMap =
  | (ChunkableMapBase & { markdown: string; nodes?: undefined; preamble?: undefined })
  | (ChunkableMapBase & { nodes: readonly ChunkableNode[]; preamble?: string; markdown?: undefined });

/** The citation of a chunk: the `Citation` of #667 with its `chunkNo` and the chunk text as the excerpt. */
export type ChunkCitation = Citation & { chunkNo: number };

export interface Chunk {
  /** `bloommd:id` of the heading; `''` for the map level above the first heading. */
  nodeId: string;
  /** 0-based, per node id, in document order. */
  chunkNo: number;
  text: string;
  chunkerVersion: number;
  citation: ChunkCitation;
}

const MIN_CUT = MAX_CHUNK_CHARS / 2;

const isLowSurrogate = (text: string, at: number) => /[\uDC00-\uDFFF]/.test(text[at] ?? "");

/** True when position `at` is inside a line that is a Markdown table row. */
function inTableRow(text: string, at: number): boolean {
  const lineStart = text.lastIndexOf("\n", at - 1) + 1;
  return text.startsWith("|", lineStart + (/^[ \t]*/.exec(text.slice(lineStart))?.[0].length ?? 0));
}

function lineBounds(text: string, at: number): { start: number; end: number } {
  const start = text.lastIndexOf("\n", at - 1) + 1;
  const next = text.indexOf("\n", at);
  return { start, end: next < 0 ? text.length : next };
}

/** The end of the piece that starts at `start`: a paragraph, a line, a sentence, or (last) a hard position. */
function cutAt(text: string, start: number): number {
  const limit = start + MAX_CHUNK_CHARS;
  const paragraph = text.lastIndexOf("\n\n", limit);
  if (paragraph >= start + MIN_CUT) return paragraph;
  const line = text.lastIndexOf("\n", limit);
  if (line >= start + MIN_CUT) return line;
  // The window ends inside a table row that fits into one chunk: cut before the row, never through it.
  const row = lineBounds(text, limit);
  if (inTableRow(text, limit) && row.end - row.start <= MAX_CHUNK_CHARS && row.start > start + CHUNK_OVERLAP_CHARS) {
    return row.start - 1;
  }
  let sentence = -1;
  for (const match of text.slice(start, limit).matchAll(/[.!?…]+["'”’)\]]*(?=\s)/g)) {
    const cut = start + match.index + match[0].length;
    if (cut >= start + MIN_CUT && !inTableRow(text, cut - 1)) sentence = cut;
  }
  if (sentence >= 0) return sentence;
  return isLowSurrogate(text, limit) ? limit - 1 : limit;
}

/** Where the next piece starts: `OVERLAP` before the cut, moved off a surrogate pair and off the middle of a table row. */
function overlapStart(text: string, start: number, cut: number): number {
  let next = cut - CHUNK_OVERLAP_CHARS;
  if (isLowSurrogate(text, next)) next += 1;
  if (next > 0 && text[next - 1] !== "\n" && inTableRow(text, next)) {
    const { start: rowStart, end: rowEnd } = lineBounds(text, next);
    if (rowEnd + 1 < cut) next = rowEnd + 1;
    else if (rowStart > start) next = rowStart;
  }
  return next > start ? next : cut;
}

/** The chunk texts of ONE node text (already normalised to `\n`). Empty for blank text. */
function splitText(source: string): string[] {
  const text = source.trim();
  if (!text) return [];
  if (text.length <= MAX_CHUNK_CHARS) return [text];
  const pieces: string[] = [];
  let start = 0;
  while (text.length - start > MAX_CHUNK_CHARS) {
    const cut = cutAt(text, start);
    const piece = text.slice(start, cut).trim();
    if (piece) pieces.push(piece);
    start = overlapStart(text, start, cut);
  }
  const rest = text.slice(start).trim();
  if (rest) pieces.push(rest);
  return pieces;
}

/** The index of the line that ends the frontmatter, or -1 (same rule as the heading parser). */
function frontmatterEnd(lines: string[]): number {
  if (lines[0]?.trim() !== "---") return -1;
  for (let index = 1; index < lines.length; index += 1) {
    const trimmed = lines[index]?.trim() ?? "";
    if (trimmed === "---" || trimmed === "...") return index;
  }
  return -1;
}

/** The text above the first heading, without the frontmatter. */
function markdownPreamble(markdown: string, firstHeadingLine: number | undefined): string {
  const lines = markdown.split(/\r?\n/);
  return lines.slice(frontmatterEnd(lines) + 1, firstHeadingLine ?? lines.length).join("\n");
}

/**
 * Cuts a map into chunks, in document order: the map level first (node id `''`), then every heading.
 * Pure and deterministic: the same input gives the same chunks, every time.
 */
export function chunkMap(map: ChunkableMap): Chunk[] {
  const sections: { nodeId: string; heading: string; content: string }[] = [];
  if (map.markdown !== undefined) {
    const nodes = flattenHeadings(parseHeadingTree(map.markdown));
    sections.push({ nodeId: "", heading: "", content: markdownPreamble(map.markdown, nodes[0]?.startLine) });
    for (const node of nodes) sections.push({ nodeId: node.id, heading: node.title, content: node.content });
  } else {
    sections.push({ nodeId: "", heading: "", content: map.preamble ?? "" });
    for (const node of map.nodes) sections.push({ nodeId: node.id, heading: node.title, content: node.content });
  }

  const counts = new Map<string, number>();
  const chunks: Chunk[] = [];
  for (const section of sections) {
    for (const text of splitText(section.content.replace(/\r\n?/g, "\n"))) {
      const chunkNo = counts.get(section.nodeId) ?? 0;
      counts.set(section.nodeId, chunkNo + 1);
      chunks.push({
        nodeId: section.nodeId,
        chunkNo,
        text,
        chunkerVersion: CHUNKER_VERSION,
        citation: {
          source: map.path,
          section: { heading: section.heading, nodeId: section.nodeId },
          version: map.version,
          excerpt: text,
          chunkNo,
        },
      });
    }
  }
  return chunks;
}

/**
 * The `content_hash` of a chunk (docs 2.2): SHA-256 over chunker version, model id and chunk text, as
 * `sha256:<hex>` (the format of `hashWikiContent`). Path, heading and map version are not in it, so
 * renaming a map or a heading does not change it. The three parts are encoded as a JSON array, so no
 * model id can be mistaken for part of the text.
 */
export function chunkContentHash(chunk: Pick<Chunk, "text" | "chunkerVersion">, modelId: string): string {
  if (!modelId) throw new Error("chunkContentHash: modelId must not be empty");
  return `sha256:${sha256Hex(JSON.stringify([chunk.chunkerVersion, modelId, chunk.text]))}`;
}
