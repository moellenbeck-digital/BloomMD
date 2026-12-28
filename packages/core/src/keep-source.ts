/**
 * Keeps the bytes of the previous file wherever a save did not change anything (#1263).
 *
 * The serializer writes a map anew: list markers, escapes, blank lines, Setext headings and the YAML header come out in
 * its own style. Here both texts are split at their headings. A heading or a content that the serializer would write the
 * same way for the previous file as for the new one is taken from the previous file. Blocks are matched by that normal
 * form and by order, never by node ids.
 */
import type { Root } from "mdast";
import { parseFile, parseMarkdown, serializeToMarkdown } from "./parser";
import { normalizeFrontmatter, normalizeLoneCr, parseFrontmatter, patchFrontmatterBlock, replaceFrontmatterEntry } from "./frontmatter";
import { stableJson } from "./yjs-tree-repair";

/** The text before the first heading (`head` is empty), or one heading with its content. */
interface Block {
  head: string;
  /** Line breaks between heading and content. */
  gap: string;
  body: string;
  /** Everything after the content up to the next heading. */
  tail: string;
}

const lf = (text: string) => text.replace(/\r\n/g, "\n");

type Parse = (content: string) => Root;

/** Parsing is the slow part of a save (#1263): within one save every distinct text is parsed once. */
function parseOnce(): Parse {
  const trees = new Map<string, Root>();
  return (content) => {
    let tree = trees.get(content);
    if (!tree) trees.set(content, (tree = parseMarkdown(content)));
    return tree;
  };
}

/** `source` is the Markdown without YAML header and byte order mark. The first block is the preamble. */
function split(source: string, parse: Parse): Block[] {
  const ast = parse(source);
  const headings = ast.children.flatMap((child) => {
    if (child.type !== "heading") return [];
    const { start, end } = child.position!;
    const from = Math.max(source.lastIndexOf("\n", start.offset! - 1), source.lastIndexOf("\r", start.offset! - 1)) + 1;
    return [{ from, end: end.offset! }];
  });

  const block = (from: number, headEnd: number, to: number): Block => {
    const head = source.slice(from, headEnd);
    const rest = source.slice(headEnd, to);
    const gap = /^(?:[ \t]*\r?\n)*/.exec(rest)![0];
    const body = rest.slice(gap.length).trimEnd();
    return body ? { head, gap, body, tail: rest.slice(gap.length + body.length) } : { head, gap: "", body, tail: rest };
  };

  const preamble = block(0, 0, headings[0]?.from ?? source.length);
  return [preamble, ...headings.map((heading, index) => block(heading.from, heading.end, headings[index + 1]?.from ?? source.length))];
}

/** For every new key the index of the previous block with the same key, in order; moved blocks are found afterwards. */
function matchInOrder(previous: string[], next: string[]): Array<number | undefined> {
  // Equal keys at the start are matched one to one by the walk below anyway, so the matrix starts behind them.
  let start = 0;
  while (start < previous.length && start < next.length && previous[start] === next[start]) start += 1;
  const width = next.length - start + 1;
  const length = new Uint32Array((previous.length - start + 1) * width);
  const at = (i: number, j: number) => (i - start) * width + j - start;
  for (let i = previous.length - 1; i >= start; i -= 1) {
    for (let j = next.length - 1; j >= start; j -= 1) {
      length[at(i, j)] = previous[i] === next[j] ? length[at(i + 1, j + 1)]! + 1 : Math.max(length[at(i + 1, j)]!, length[at(i, j + 1)]!);
    }
  }
  const match = new Array<number | undefined>(next.length).fill(undefined);
  for (let i = 0; i < start; i += 1) match[i] = i;
  for (let i = start, j = start; i < previous.length && j < next.length;) {
    if (previous[i] === next[j]) match[j++] = i++;
    else if (length[at(i + 1, j)]! >= length[at(i, j + 1)]!) i += 1;
    else j += 1;
  }
  const used = new Set(match);
  next.forEach((key, j) => {
    if (match[j] !== undefined) return;
    const i = previous.findIndex((candidate, index) => candidate === key && !used.has(index));
    if (i < 0) return;
    match[j] = i;
    used.add(i);
  });
  return match;
}

/** `previous`, `normal` (the serializer's form of `previous`) and `next` are bodies; the two first have the same headings. */
function mergeBody(previous: Block[], normal: Block[], next: Block[], eol: string): string {
  const [oldPreamble, ...old] = previous;
  const [normalPreamble, ...normalBlocks] = normal;
  const [preamble, ...blocks] = next;
  const headKey = (block: Block) => lf(block.head).trimEnd();
  const bodyKey = (block: Block) => lf(block.body);
  const both = (block: Block) => `${headKey(block)}\n\n${bodyKey(block)}`;

  const full = matchInOrder(normalBlocks.map(both), blocks.map(both));
  const headOf = [...full];
  const bodyOf = [...full];
  const fill = (target: Array<number | undefined>, key: (block: Block) => string) => {
    const used = new Set(target);
    blocks.forEach((block, j) => {
      if (target[j] !== undefined || !key(block)) return;
      const i = normalBlocks.findIndex((candidate, index) => !used.has(index) && key(candidate) === key(block));
      if (i < 0) return;
      target[j] = i;
      used.add(i);
    });
  };
  fill(bodyOf, bodyKey);
  fill(headOf, headKey);

  const converted = (text: string) => lf(text).replace(/\n/g, eol);
  let result = bodyKey(preamble!) === bodyKey(normalPreamble!)
    ? `${oldPreamble!.gap}${oldPreamble!.body}${oldPreamble!.tail}`
    : converted(`${preamble!.gap}${preamble!.body}${preamble!.tail}`);
  blocks.forEach((block, j) => {
    const headSource = headOf[j] === undefined ? undefined : old[headOf[j]!];
    const bodySource = bodyOf[j] === undefined ? undefined : old[bodyOf[j]!];
    const last = j === blocks.length - 1;
    const tailIndex = bodyOf[j] ?? headOf[j];
    // The space after a block belongs to its place: the last block of a file has none before a next heading.
    const tail = tailIndex !== undefined && (tailIndex === old.length - 1) === last ? old[tailIndex]!.tail : converted(block.tail);
    const gap = bodySource?.gap ?? (block.body && headSource?.body ? headSource.gap : converted(block.gap));
    result += `${headSource?.head ?? converted(block.head)}${gap}${bodySource?.body ?? converted(block.body)}${tail}`;
  });
  return result;
}

/** The YAML header of `previous`, with only the lines of changed fields replaced. */
function mergeHeader(header: string, normal: string, next: string, filePath: string, eol: string): string {
  const own = parseFrontmatter(header).data;
  const before = parseFrontmatter(normal).data;
  const after = parseFrontmatter(next).data;
  const read: Record<string, unknown> = { ...normalizeFrontmatter(own, filePath) };
  let block = header;
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    const present = Object.prototype.hasOwnProperty.call(own, key);
    const value = after[key];
    if (key === "updated") {
      if (present && typeof value === "string") block = patchFrontmatterBlock(block, [[key, value]], eol);
      continue;
    }
    if (present) {
      if (stableJson(before[key]) === stableJson(value)) continue;
    } else {
      // Nothing to add when reading the file gives the same value without the line. `id` and `created` are random
      // then, and saved views hang on the id, so they are written.
      if (value === undefined || (key !== "id" && key !== "created" && stableJson(value) === stableJson(read[key]))) continue;
    }
    block = typeof value === "string" ? patchFrontmatterBlock(block, [[key, value]], eol) : replaceFrontmatterEntry(block, key, value, eol);
  }
  return block;
}

/** What the map says, without `updated`: the check that the kept bytes mean the same as the plain save. */
function meaning(filePath: string, markdown: string, parse: Parse): string {
  const document = parseFile(filePath, markdown, parse);
  const { updated: _updated, ...frontmatter } = document.frontmatter;
  const body = parseFrontmatter(serializeToMarkdown(document)).content;
  return stableJson([frontmatter, lf(body)]);
}

/**
 * Whether both texts read back as the same map. The same Markdown under a header with the same fields
 * (`updated` aside) does so without parsing: nothing else goes into the map.
 */
function sameMap(filePath: string, result: string, next: string, parse: Parse): boolean {
  const kept = parseFrontmatter(result);
  const plain = parseFrontmatter(next);
  const fields = ({ updated: _updated, ...data }: Record<string, unknown>) => stableJson(data);
  if (kept.content === plain.content && fields(kept.data) === fields(plain.data)) return true;
  return meaning(filePath, result, parse) === meaning(filePath, next, parse);
}

/**
 * The text to save: `next` (the serialized map) with every unchanged place taken from `previous` (the file on disk).
 * Whenever that text would not read back as the same map, `next` is returned: a large diff is better than lost data.
 */
export function keepSource(filePath: string, onDisk: string, next: string): string {
  try {
    // Lone CR line endings are written back as LF (#1369).
    const previous = normalizeLoneCr(onDisk);
    const bom = previous.startsWith("\uFEFF") ? "\uFEFF" : "";
    const eol = previous.includes("\r\n") ? "\r\n" : "\n";
    const parse = parseOnce();
    const old = parseFrontmatter(previous);
    const normal = serializeToMarkdown(parseFile(filePath, previous, parse));
    const oldBody = old.content.replace(/^\uFEFF/, "");
    const oldBlocks = split(oldBody, parse);
    const normalBlocks = split(parseFrontmatter(normal).content, parse);
    const nextBody = parseFrontmatter(next).content;

    let body: string;
    if (oldBlocks.length === normalBlocks.length) {
      body = mergeBody(oldBlocks, normalBlocks, split(nextBody, parse), eol);
    } else if (lf(parseFrontmatter(normal).content) === lf(nextBody)) {
      // A file without heading: the serializer adds one, the file keeps its text.
      body = oldBody;
    } else {
      return next;
    }

    const header = previous.slice(bom.length, previous.length - oldBody.length);
    const result = `${bom}${mergeHeader(header, normal, next, filePath, eol)}${body}`;
    return sameMap(filePath, result, next, parse) ? result : next;
  } catch {
    return next;
  }
}
