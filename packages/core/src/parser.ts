import { derivedNodeIds, encodeTextAnchor, decodeTextAnchor, resolveTextAnchor, textAnchors } from "./node-identity";
import { shortId } from "./ids";
import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkFrontmatter from "remark-frontmatter";
import remarkStringify from "remark-stringify";
import type { Root, Heading, Content, PhrasingContent } from "mdast";
import { clipText, MAX_HEADING_LEVEL, metadataCommentJson, type MindMapDocument, type MindMapNode, type MindMapNodeKind, type MindMapNodeMetadata, type MindMapNodeRelation } from "./types";
import { normalizeFrontmatter, parseFrontmatter, stringifyFrontmatter } from "./frontmatter";

const NODE_ID_COMMENT_RE = /^<!--\s*bloommd:id=([A-Za-z0-9_-]+)\s*-->$/;
const NODE_META_COMMENT_RE = /^<!--\s*bloommd:meta=(\{.*\})\s*-->$/;
const NODE_KINDS = new Set<MindMapNodeKind>(["topic", "workspace", "folder", "portal", "web", "file", "pdf", "source", "task", "decision"]);

function generateId(): string {
  return shortId();
}

function extractInlineText(node: PhrasingContent): string {
  // HTML nodes carry the bloommd:id / bloommd:meta comments and must never reach the title.
  if (node.type === "html") return "";
  if (node.type === "text" || node.type === "inlineCode") return node.value;
  if (node.type === "image") return node.alt ?? "";
  if (node.type === "break") return " ";
  if ("children" in node) return node.children.map(extractInlineText).join("");
  return "";
}

function extractText(node: Heading): string {
  return node.children.map(extractInlineText).join("").trim();
}

const BLOOMMD_COMMENT_RE = /\s*<!--\s*bloommd:(?:id|meta)=[\s\S]*?-->\s*/gi;

// Same comment syntax as BLOOMMD_COMMENT_RE, but line-preserving: only spaces/tabs around the comment go,
// never line breaks, so paragraphs and blank lines of body text stay as written.
const BLOOMMD_COMMENT_IN_TEXT_RE = /[ \t]*<!--\s*bloommd:(?:id|meta)=[\s\S]*?-->(?:[ \t]*(?=\r?\n|$))?/gi;

/**
 * Removes BloomMD's own `<!-- bloommd:id=… -->` and `<!-- bloommd:meta=… -->` comments from display text.
 *
 * Display only: callers must keep the file, hashes and exports on the original text. Other HTML comments
 * stay, and no trailing space is left where a comment ended a line.
 */
export function stripBloomMdComments(text: string): string {
  return text.replace(BLOOMMD_COMMENT_IN_TEXT_RE, "");
}

/**
 * Returns the heading title as it is written in the file.
 *
 * Rendering the mdast inline nodes back to plain text would silently drop links, emphasis and
 * inline code from headings on the next save, so the raw source slice is authoritative and only
 * the syntax that BloomMD owns (heading markers and its own HTML comments) is removed.
 */
function extractRawTitle(node: Heading, sourceLines: string[]): string {
  const start = node.position?.start.line;
  const end = node.position?.end.line;
  if (!start || !end) return extractText(node);

  const raw = sourceLines.slice(start - 1, end);
  if (raw.length === 0) return extractText(node);

  // A Setext heading ends with its underline, which is not part of the title.
  const isSetext = raw.length > 1 && /^\s{0,3}(=+|-+)\s*$/.test(raw[raw.length - 1]!);
  const titleLines = isSetext ? raw.slice(0, -1) : raw;

  let title = titleLines.join(" ").trim();
  if (!isSetext) {
    title = title.replace(/^\s{0,3}#{1,6}(?:[\t ]+|$)/, "");
    const closed = /^(.*?)\s+#+\s*$/.exec(title);
    if (closed) title = closed[1]!;
    else if (/^#+$/.test(title)) title = "";
  }

  return title.replace(BLOOMMD_COMMENT_RE, " ").trim();
}

function extractPersistedNodeId(node: Heading): string | null {
  for (const child of node.children) {
    if (child.type !== "html") continue;
    const match = child.value.match(NODE_ID_COMMENT_RE);
    if (match?.[1]) return match[1];
  }
  return null;
}

/**
 * Keeps only well-formed relations. Duplicated in both Markdown parsers on purpose: the Obsidian
 * mirror snapshots obsidian-markdown.ts standalone, and both must preserve the same fields or one
 * app would silently drop what the other wrote.
 */
function parseRelations(value: unknown): { relations: MindMapNodeRelation[] } | Record<string, never> {
  if (!Array.isArray(value)) return {};
  const relations = value.flatMap((entry): MindMapNodeRelation[] => {
    if (!entry || typeof entry !== "object") return [];
    const { target, label } = entry as Record<string, unknown>;
    if (typeof target !== "string" || !target.trim()) return [];
    return [{ target, ...(typeof label === "string" && label.trim() ? { label } : {}) }];
  });
  return relations.length > 0 ? { relations } : {};
}

/** A known task status, and `blockedBy` only together with `blocked`. Duplicated in both Markdown parsers, see parseRelations. */
function parseTaskStatus(value: { status?: unknown; blockedBy?: unknown }): Pick<MindMapNodeMetadata, "status" | "blockedBy"> {
  const { status, blockedBy } = value;
  if (status === "open" || status === "in_progress" || status === "done") return { status };
  if (status !== "blocked") return {};
  return { status, ...(typeof blockedBy === "string" && blockedBy.trim() ? { blockedBy: decodeTextAnchor(blockedBy) ? blockedBy : clipText(blockedBy.trim()) } : {}) };
}

/** `owner` is read as an alias of `assignee`; the stored field stays `assignee` (the explicit one wins). Duplicated in both Markdown parsers, see parseRelations. */
function parseAssignee(value: { assignee?: unknown; owner?: unknown }): { assignee: string } | Record<string, never> {
  for (const candidate of [value.assignee, value.owner]) {
    if (typeof candidate === "string" && candidate.trim()) return { assignee: clipText(candidate.trim()) };
  }
  return {};
}

function extractNodeMetadata(node: Heading): MindMapNodeMetadata | undefined {
  for (const child of node.children) {
    if (child.type !== "html") continue;
    const match = child.value.match(NODE_META_COMMENT_RE);
    if (!match?.[1]) continue;
    try {
      const value = JSON.parse(match[1]) as Partial<MindMapNodeMetadata>;
      if (!value.kind || !NODE_KINDS.has(value.kind)) return undefined;
      return {
        kind: value.kind,
        ...(typeof value.url === "string" ? { url: value.url } : {}),
        ...(typeof value.previewTitle === "string" ? { previewTitle: value.previewTitle } : {}),
        ...(typeof value.previewDescription === "string" ? { previewDescription: value.previewDescription } : {}),
        ...(typeof value.previewImage === "string" ? { previewImage: value.previewImage } : {}),
        ...(typeof value.file === "string" ? { file: value.file } : {}),
        ...(typeof value.targetNodeId === "string" ? { targetNodeId: value.targetNodeId } : {}),
        ...(typeof value.citation === "string" ? { citation: value.citation } : {}),
        ...parseTaskStatus(value),
        ...(value.decision === "proposed" || value.decision === "accepted" || value.decision === "rejected" ? { decision: value.decision } : {}),
        ...(typeof value.note === "string" && value.note.trim() ? { note: value.note } : {}),
        ...(typeof value.due === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value.due) ? { due: value.due } : {}),
        ...(typeof value.updatedAt === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value.updatedAt) ? { updatedAt: value.updatedAt } : {}),
        ...parseAssignee(value),
        ...parseRelations(value.relations),
      };
    } catch {
      return undefined;
    }
  }
  return undefined;
}

/**
 * Serializer settings chosen so a save returns the file the user wrote.
 *
 * remark-stringify's defaults are correct CommonMark but rewrite text that was already fine, and
 * every rewrite shows up as a diff in someone's git history:
 *
 * - `bullet: "-"` — the default is `*`, which reflows every list in an Obsidian vault on first save.
 * - `fences: true` — indented code blocks become fenced ones otherwise.
 * - `rule: "-"` and `emphasis: "_"`/`strong: "*"` match what people actually type.
 *
 * The important one is the escaping. By default `[` is escaped whenever it could start a link,
 * which turns `[[Wiki Link]]` into `\[\[Wiki Link]]` and `- [ ] task` into `- \[ ] task`. Both are
 * ordinary text to CommonMark, so escaping them is not wrong — but Obsidian reads the result as
 * literal text, so a BloomMD save silently destroys every wiki link and checkbox in the vault. For
 * a tool whose whole claim is that the Markdown file stays yours, that is the worst possible bug.
 */
const STRINGIFY_OPTIONS = {
  bullet: "-",
  fences: true,
  rule: "-",
  emphasis: "_",
  strong: "*",
  // `[` is safe to leave alone: a bracket that does not form a link is literal text either way.
  handlers: {},
} as const;

/** Undoes escaping that remark adds to text which was already unambiguous. */
function unescapeObsidianSyntax(markdown: string): string {
  return markdown
    // `\[\[Page]]` → `[[Page]]`, including the embed form `!\[\[Page]]`.
    .replace(/\\\[\\\[/g, "[[")
    // `- \[ ] task` → `- [ ] task`, only at the start of a list item so prose is untouched.
    .replace(/^(\s*[-*+]\s+)\\\[( |x|X)\\?\]/gm, "$1[$2]")
    // `> \[!NOTE]` → `> [!NOTE]`, the Obsidian callout marker.
    .replace(/^(\s*>\s*)\\\[!/gm, "$1[!");
}

/**
 * The source text from the line of the first block to the end of the last one. The blocks of a node are
 * neighbours in the file, so this is the node content exactly as written.
 */
function sourceSlice(nodes: Content[], source: string): string {
  const from = nodes[0]!.position!.start.offset!;
  const lineStart = Math.max(source.lastIndexOf("\n", from - 1), source.lastIndexOf("\r", from - 1)) + 1;
  return source.slice(lineStart, nodes[nodes.length - 1]!.position!.end.offset!).trimEnd();
}

function serializeContent(nodes: Content[], source: string): string {
  if (nodes.length === 0) return "";

  // `\|` keeps a pipe from ending a table cell. The parser drops the backslash and the serializer never
  // adds it back, so content that has one is taken from the file instead of being written anew (#1265).
  const written = sourceSlice(nodes, source);
  if (written.includes("\\|")) return written;

  const tree: Root = { type: "root", children: nodes };
  const result = unified().use(remarkStringify, STRINGIFY_OPTIONS).stringify(tree);
  return unescapeObsidianSyntax(result).trim();
}

/** The syntax tree `parseFile` reads. */
export function parseMarkdown(content: string): Root {
  return unified().use(remarkParse).use(remarkFrontmatter).parse(content) as Root;
}

/** `parse` lets a caller hand in a tree it already has for the same text; it must not be changed. */
export function parseFile(filePath: string, raw: string, parse: (content: string) => Root = parseMarkdown): MindMapDocument {
  const { data, content } = parseFrontmatter(raw);
  const frontmatter = normalizeFrontmatter(data, filePath);

  const ast = parse(content);
  // The parser's offsets do not count a byte order mark.
  const source = content.replace(/^\uFEFF/, "");

  const sourceLines = content.split(/\r?\n/);
  const nodeMap = new Map<string, MindMapNode>();
  const seenNodeIds = new Set<string>();
  const persistedIds = new Set<string>();
  const parentStack: MindMapNode[] = [];
  let currentContent: Content[] = [];
  let currentNode: MindMapNode | null = null;
  let rootId = "";
  let preamble = "";

  function flushContent() {
    if (currentNode) {
      currentNode.content = serializeContent(currentContent, source);
    }
    currentContent = [];
  }

  for (const child of ast.children) {
    if (child.type === "heading") {
      if (currentNode) {
        flushContent();
      } else {
        preamble = serializeContent(currentContent, source);
        currentContent = [];
      }

      const level = child.depth;
      const title = extractRawTitle(child, sourceLines);
      const persistedId = extractPersistedNodeId(child);
      const metadata = extractNodeMetadata(child);
      const id = persistedId && !seenNodeIds.has(persistedId) ? persistedId : generateId();
      seenNodeIds.add(id);
      if (id === persistedId) persistedIds.add(id);

      // Walk up the parent stack to find the correct parent for this level
      while (parentStack.length > 0) {
        const top = parentStack[parentStack.length - 1]!;
        if (top.level < level) break;
        parentStack.pop();
      }

      const parentId =
        parentStack.length > 0
          ? parentStack[parentStack.length - 1]!.id
          : null;

      const collapsed =
        frontmatter.layout?.collapsed?.includes(id) ?? false;

      const node: MindMapNode = {
        id,
        parentId,
        level,
        title,
        content: "",
        children: [],
        ...(collapsed ? { collapsed } : {}),
        ...(metadata ? { metadata } : {}),
      };

      nodeMap.set(id, node);

      if (parentId) {
        nodeMap.get(parentId)!.children.push(id);
      }

      if (!rootId) {
        rootId = id;
      }

      parentStack.push(node);
      currentNode = node;
    } else if (child.type !== "yaml") {
      currentContent.push(child);
    }
  }

  flushContent();

  // If there's no heading at all, create a synthetic root
  if (!rootId) {
    const id = generateId();
    const node: MindMapNode = {
      id,
      parentId: null,
      level: 1,
      title: frontmatter.title || "Untitled",
      content: serializeContent(
        ast.children.filter((c): c is Exclude<Content, { type: "yaml" }> => c.type !== "yaml"),
        source,
      ),
      children: [],
    };
    nodeMap.set(id, node);
    seenNodeIds.add(id);
    rootId = id;
  }

  // IDs exist in memory only. Explicit IDs in legacy notes are still accepted on read.
  const ids = derivedNodeIds([...nodeMap.values()], persistedIds);
  const resolvedNodes = new Map<string, MindMapNode>();
  for (const node of nodeMap.values()) {
    const id = ids.get(node.id)!;
    resolvedNodes.set(id, { ...node, id, parentId: node.parentId ? ids.get(node.parentId)! : null, children: node.children.map((child) => ids.get(child)!) });
  }
  const nodes = [...resolvedNodes.values()];
  const resolveTarget = (target: string) => {
    const anchor = decodeTextAnchor(target);
    return anchor ? resolveTextAnchor(anchor, nodes) ?? target : target;
  };
  if (frontmatter.layout?.collapsed) frontmatter.layout.collapsed = frontmatter.layout.collapsed.map(resolveTarget);
  for (const node of nodes) {
    if (node.metadata) node.metadata = mapMetadataTargets(node.metadata, resolveTarget);
    node.collapsed = frontmatter.layout?.collapsed?.some((target) => resolveTarget(target) === node.id) || undefined;
  }

  return {
    filePath,
    frontmatter,
    nodes: resolvedNodes,
    rootId: ids.get(rootId)!,
    ...(preamble ? { preamble } : {}),
    rawMarkdown: raw,
  };
}

/** Internal transport snapshots may keep ids; user-facing Markdown never needs them. */
export function serializeForTransport(doc: MindMapDocument): string {
  return serializeDocument(doc, true);
}

export function serializeToMarkdown(doc: MindMapDocument): string {
  return serializeDocument(doc, false);
}

function mapMetadataTargets(metadata: MindMapNodeMetadata, map: (target: string) => string): MindMapNodeMetadata {
  return { ...metadata,
    ...(metadata.relations ? { relations: metadata.relations.map((relation) => ({ ...relation, target: map(relation.target) })) } : {}),
    ...(metadata.targetNodeId && !metadata.file ? { targetNodeId: map(metadata.targetNodeId) } : {}),
    ...(metadata.blockedBy ? { blockedBy: map(metadata.blockedBy) } : {}),
  };
}

/** True when a heading placed after `content` is still read as a heading (and `content` adds none). */
function keepsFollowingHeading(content: string): boolean {
  const titles = [...parseFile("fence-check.md", `# W\n\n${content}\n\n## Z\n`).nodes.values()].map((node) => node.title);
  return titles.length === 2 && titles[0] === "W" && titles[1] === "Z";
}

/**
 * Closes a fenced code block that the content leaves open. A node's content is written between two
 * headings; an open fence would swallow every following heading when the file is read again (#863).
 * Closed fences, and content without a fence, come back unchanged.
 *
 * A closing line must never open a new block. Inside a list item the open fence already ends with the
 * item, and a closing line at column 0 would start a new fence that swallows the headings. Inside an
 * HTML block no closing line helps. So the text is only changed when the parser confirms two things:
 * the open fence does swallow a following heading, and the closing line (at column 0, or with the
 * indentation of the opening line) brings the heading back. Otherwise the text stays unchanged,
 * as before this fix. Trailing whitespace is removed with `content.replace(/\s+$/, "")` before the
 * closing line is added, so the closing line sits directly under the last code line.
 */
export function closeOpenFence(content: string): string {
  let fence: { char: string; length: number; indent: string } | null = null;
  for (const line of content.split(/\r?\n/)) {
    const match = /^( {0,3})(`{3,}|~{3,})(.*)$/.exec(line);
    if (!match) continue;
    const indent = match[1]!;
    const marker = match[2]!;
    const rest = match[3]!;
    if (fence) {
      if (marker[0] === fence.char && marker.length >= fence.length && rest.trim() === "") fence = null;
    } else if (marker[0] !== "`" || !rest.includes("`")) {
      fence = { char: marker[0]!, length: marker.length, indent };
    }
  }
  if (!fence || keepsFollowingHeading(content)) return content;
  const closing = fence.char.repeat(fence.length);
  const body = content.replace(/\s+$/, "");
  for (const candidate of [`${body}\n${closing}`, `${body}\n${fence.indent}${closing}`]) {
    if (keepsFollowingHeading(candidate)) return candidate;
  }
  return content;
}

function serializeDocument(doc: MindMapDocument, transport: boolean): string {
  const lines: string[] = [];

  if (doc.preamble) {
    lines.push(doc.preamble);
  }

  const allNodes = [...doc.nodes.values()];
  const anchors = textAnchors(allNodes);
  const encodeTarget = (target: string) => {
    const node = doc.nodes.get(target);
    return node ? encodeTextAnchor(anchors.get(node.id)!) : target;
  };

  // A node reached twice (a ring in damaged data) is written once, so saving always ends.
  const written = new Set<string>();
  function writeNode(nodeId: string) {
    const node = doc.nodes.get(nodeId);
    if (!node || written.has(nodeId)) return;
    written.add(nodeId);

    // Clamped defensively: a level beyond six would serialize to text instead of a heading and the
    // node would silently disappear on the next parse. Flattening is recoverable, deleting is not.
    const prefix = "#".repeat(Math.min(Math.max(node.level, 1), MAX_HEADING_LEVEL));
    const metadata = node.metadata
      ? ` <!-- bloommd:meta=${metadataCommentJson(transport ? node.metadata : mapMetadataTargets(node.metadata, encodeTarget))} -->`
      : "";
    lines.push(`${prefix} ${node.title}${transport ? ` <!-- bloommd:id=${node.id} -->` : ""}${metadata}`);

    if (node.content) {
      lines.push("");
      lines.push(closeOpenFence(node.content));
    }

    for (const childId of node.children) {
      lines.push("");
      writeNode(childId);
    }
  }

  const topLevelIds = Array.from(doc.nodes.values())
    .filter((node) => node.parentId === null)
    .map((node) => node.id);

  for (const nodeId of topLevelIds) {
    if (lines.length > 0) lines.push("");
    writeNode(nodeId);
  }

  const body = lines.join("\n") + "\n";

  // Update the timestamp
  const frontmatter = {
    ...doc.frontmatter,
    updated: new Date().toISOString(),
    ...(!transport && doc.frontmatter.layout?.collapsed ? { layout: { ...doc.frontmatter.layout, collapsed: doc.frontmatter.layout.collapsed.map(encodeTarget) } } : {}),
  };

  return stringifyFrontmatter(body, frontmatter);
}
