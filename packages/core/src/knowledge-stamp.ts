/**
 * The `updatedAt` stamp of a node: writing it into a heading's metadata comment (text edit, nothing
 * else of the comment changes), and the rule for approved proposals. Markdown strings only.
 */
import { findHeading, flattenHeadings, materializeHeadingIds, parseHeadingTree, type MarkdownNodeMetadata } from "./obsidian-markdown";
import { metadataCommentJson } from "./types";

/** The local calendar day of `now` as YYYY-MM-DD ("today" for due dates and `updatedAt`). */
export function localIsoDay(now = new Date()): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

/**
 * Everything that makes up a node, to decide whether an agent write really changed it: title,
 * content and metadata, without `updatedAt` itself; a bare topic equals no metadata and the order
 * of relations does not count.
 */
export function knowledgeNodeFingerprint(title: string, content: string, metadata: MarkdownNodeMetadata | null | undefined): string {
  const { updatedAt: _updatedAt, relations, ...rest } = metadata ?? ({ kind: "topic" } satisfies MarkdownNodeMetadata);
  const bare = rest.kind === "topic" && Object.keys(rest).length === 1 && !relations?.length;
  const sorted = [...(relations ?? [])].map((relation) => JSON.stringify([relation.target, relation.label ?? ""])).sort();
  return JSON.stringify([title, content.replace(/\r\n?/g, "\n").trim(), bare ? null : rest, sorted]);
}

/** The JSON text of an object with `updatedAt` set to `day`; every other character stays. */
function withRawUpdatedAt(json: string, day: string): string {
  const value = JSON.stringify(day);
  const tokens = [...json.matchAll(/"(?:[^"\\]|\\.)*"|[{}[\]:,]|[^"{}[\]:,\s]+/g)];
  /** Start and end of every value of a top-level `updatedAt` key; nested ones are not ours. */
  const spans: Array<[number, number]> = [];
  let depth = 0;
  tokens.forEach((token, index) => {
    if (/^[{[]$/.test(token[0])) depth += 1;
    else if (/^[}\]]$/.test(token[0])) depth -= 1;
    else if (depth === 1 && token[0].startsWith('"') && tokens[index + 1]?.[0] === ":" && JSON.parse(token[0]) === "updatedAt") {
      let end = index + 2;
      for (let open = 0; ; end += 1) {
        if (/^[{[]$/.test(tokens[end]![0])) open += 1;
        else if (/^[}\]]$/.test(tokens[end]![0])) open -= 1;
        if (open === 0) break;
      }
      spans.push([tokens[index + 2]!.index, tokens[end]!.index + tokens[end]![0].length]);
    }
  });
  if (spans.length > 0) return spans.reduceRight((next, [start, end]) => `${next.slice(0, start)}${value}${next.slice(end)}`, json);
  const head = json.slice(0, json.lastIndexOf("}")).trimEnd();
  return `${head}${head.endsWith("{") ? "" : ","}"updatedAt":${value}${json.slice(head.length)}`;
}

function isJson(text: string): boolean {
  try {
    JSON.parse(text);
    return true;
  } catch (error) {
    console.warn("BloomMD: left malformed node metadata without updatedAt", error);
    return false;
  }
}

/**
 * Sets only `updatedAt` on a heading. The metadata comment is edited as text instead of being
 * written again from the parsed value, so no field is lost — also not those this version does not
 * read. A comment that is not valid JSON stays untouched: no stamp is better than lost metadata.
 */
export function stampHeading(markdown: string, id: string, day: string): string {
  const { startLine } = findHeading(parseHeadingTree(markdown), id)!;
  // Line breaks are captured, so line n is part 2n and every break stays as it was.
  const parts = markdown.split(/(\r?\n)/);
  const line = parts[startLine * 2]!;
  // Only a real comment counts (`<!-- bloommd:meta=`), not `bloommd:meta=` somewhere in the title text.
  parts[startLine * 2] = /<!--\s*bloommd:meta=/i.test(line)
    // The same match as the heading parser's.
    ? line.replace(/(<!--\s*bloommd:meta=)(\{.*\})(?=\s*-->)/i, (comment, open: string, json: string) => (isJson(json) ? `${open}${withRawUpdatedAt(json, day)}` : comment))
    : `${line.trimEnd()} <!-- bloommd:meta=${metadataCommentJson({ kind: "topic", updatedAt: day })} -->`;
  return parts.join("");
}

/**
 * Sets `updatedAt` = `day` on the nodes a proposal changes when it is approved, but only where the
 * proposal did not bring a stamp of its own. A node counts as changed when it is new or its title,
 * content or metadata differ from `before` (the map the approval replaces). It keeps the stamp the
 * proposal carries when that differs from the one `before` has: an agent proposal is stamped with
 * the day of the proposal and keeps it. What is left is a change made without a stamp (an app
 * proposal); it gets the day of the approval. Everything else stays byte for byte.
 */
export function restampApprovedProposal(before: string | null, proposed: string, day = localIsoDay()): string {
  const known = new Map(before === null ? [] : flattenHeadings(parseHeadingTree(before)).map((node) => [node.id, node]));
  // Match plain headings by text before comparing stamps. A renamed parent also changes its
  // descendants' derived IDs; that alone must not make those unchanged descendants look new.
  // Materialized IDs are only comparison handles: edit the original lines without writing IDs.
  const matched = new Map(flattenHeadings(parseHeadingTree(materializeHeadingIds(proposed, before ?? undefined)))
    .map((node) => [node.startLine, node]));
  const unstamped = flattenHeadings(parseHeadingTree(proposed)).filter((original) => {
    const node = matched.get(original.startLine)!;
    const old = known.get(node.id);
    if (old && knowledgeNodeFingerprint(old.title, old.content, old.metadata) === knowledgeNodeFingerprint(node.title, node.content, node.metadata)) return false;
    return !node.metadata?.updatedAt || node.metadata.updatedAt === old?.metadata?.updatedAt;
  });
  return unstamped.reduce((next, node) => stampHeading(next, node.id, day), proposed);
}

/**
 * The text that is written when a person approves a proposal. An undo proposal restores an old
 * state with its old values and stays as it is; every other proposal goes through
 * `restampApprovedProposal`. `before` is the map the approval replaces (null for a new map).
 */
export function approvedProposalMarkdown(proposal: { tool: string; markdown: string }, before: string | null, day = localIsoDay()): string {
  return proposal.tool === "bloommd_undo" ? proposal.markdown : restampApprovedProposal(before, proposal.markdown, day);
}
