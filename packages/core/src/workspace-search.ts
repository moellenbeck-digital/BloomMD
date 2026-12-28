/**
 * Search across a workspace of Markdown files.
 *
 * The Wiki has had search for a while; an ordinary folder had none, so the only way to find
 * something was to know which file it was in. This closes that gap with the same rules, so a vault
 * does not behave differently depending on whether it happens to carry OKF frontmatter.
 *
 * Pure, like the rest: files in, hits out. The same function serves the app, the CLI and the agent
 * tools rather than each growing its own idea of what "matching" means.
 */

import { knowledgeVersion } from "./agent-ledger";
import { fileCitation, lineCitation, type Citation } from "./citation";
import { knowledgeStaleMark, type KnowledgeStaleMark } from "./knowledge";
import { stripBloomMdComments } from "./parser";
import type { ReadBoundary } from "./read-boundary";
import { buildWorkspaceGraph, fileNodeId, type WorkspaceFileInput, type WorkspaceGraphOptions } from "./workspace-graph";

export interface WorkspaceSearchQuery {
  /**
   * Who asks and what they may read right now (#668). Required: there is no silent "everything".
   * A person without restriction passes `unrestrictedReadBoundary(...)`.
   */
  readBoundary: ReadBoundary;
  /** Case-insensitive substring, matched against title, path and body. */
  text?: string;
  /** Restrict to files under this folder, e.g. `Buch/Teil-1`. */
  folder?: string;
  /** Only files that link to this path. */
  linksTo?: string;
  /** Only files linked from this path. */
  linkedFrom?: string;
  /**
   * Z2 (#666): by default a file whose frontmatter marks it as expired (`stale_after`/`review_by`
   * in the past) or `veraltet`/`ersetzt`/`verworfen` is no candidate. With `includeStale` it is one,
   * but marked: the hit carries `status`, `stale_after`/`review_by`, `expired` and `replaced_by`,
   * and so does its citation. Files without frontmatter are valid. The boundary still comes first.
   */
  includeStale?: boolean;
  limit?: number;
}

export interface WorkspaceSearchHit extends KnowledgeStaleMark {
  path: string;
  /** First heading, or the filename when the document has none. */
  title: string;
  /** Which fields matched, so a result can explain why it is in the list. */
  matchedOn: string[];
  score: number;
  /** The line the first body match sits on, for jumping straight there. */
  line: number | null;
  /** A short excerpt around that match. */
  excerpt: string | null;
  /**
   * The citation of the hit (#667): source, section (nearest heading above the line), version (as
   * `bloommd_get_map` forms it), the passage word for word and its line. Only from a file the
   * boundary allows. Null when the hit has no line to quote (no body match and no heading).
   */
  citation: Citation | null;
}

const TITLE_RE = /^\s{0,3}#{1,6}\s+(.+?)\s*#*\s*$/m;

function titleOf(file: WorkspaceFileInput): string {
  const match = TITLE_RE.exec(file.markdown);
  const heading = match?.[1] ? stripBloomMdComments(match[1]).trim() : "";
  if (heading) return heading;
  const name = file.path.slice(file.path.lastIndexOf("/") + 1);
  return name.replace(/\.(md|markdown)$/i, "");
}

/** The 1-based line of the first heading (the one `titleOf` takes), or null. */
function titleLine(markdown: string): number | null {
  const match = TITLE_RE.exec(markdown);
  if (!match) return null;
  return markdown.slice(0, match.index + match[0].indexOf("#")).split("\n").length;
}

/** The first body line containing the needle, with a trimmed excerpt around it. */
function bodyMatch(markdown: string, needle: string): { line: number; excerpt: string } | null {
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  // Prefer body evidence; metadata remains a fallback when no body line matches.
  const end = lines[0]?.trim() === "---" ? lines.findIndex((line, i) => i > 0 && /^(---|\.\.\.)$/.test(line.trim())) : -1;
  const order = lines.map((_, i) => i);
  if (end > 0) order.push(...order.splice(0, end + 1));
  for (const index of order) {
    const line = lines[index]!;
    const position = line.toLowerCase().indexOf(needle);
    if (position === -1) continue;
    const start = Math.max(0, position - 30);
    const excerpt = `${start > 0 ? "…" : ""}${line.slice(start, position + needle.length + 40).trim()}${
      position + needle.length + 40 < line.length ? "…" : ""
    }`;
    return { line: index + 1, excerpt };
  }
  return null;
}

/**
 * Finds files matching a query.
 *
 * Ranking is intentionally obvious — title beats path beats body — for the same reason as in the
 * Wiki search: a score nobody can predict makes it impossible to tell whether something is missing
 * or merely ranked low.
 */
export function searchWorkspace(allFiles: WorkspaceFileInput[], query: WorkspaceSearchQuery): WorkspaceSearchHit[] {
  // The boundary comes first: what the actor may not read takes no part in the link graph, the
  // folder and link filters, the score, the order or the `limit` — and so leaves no trace in them.
  const readable = allFiles.filter((file) => query.readBoundary.canRead(file.path));
  // Validity (Z2) comes second, as of the same moment as the rights (`readBoundary.now`): it only
  // ever sees files the actor may read, so an unreadable card is never reported as "expired".
  // Both filters run before graph, score, order and `limit`, so `limit` counts valid hits only.
  const staleByPath = new Map<string, KnowledgeStaleMark>();
  const files: WorkspaceFileInput[] = [];
  for (const file of readable) {
    const stale = knowledgeStaleMark(file.markdown, query.readBoundary.now);
    if (stale) {
      if (!query.includeStale) continue;
      staleByPath.set(file.path, stale);
    }
    files.push(file);
  }
  const needle = query.text?.trim().toLowerCase() ?? "";
  const folder = query.folder?.replace(/\/$/, "");

  // The graph is only built when a link filter asks for it — it reads every file, which is wasted
  // work for a plain text search.
  const graph = query.linksTo || query.linkedFrom ? buildWorkspaceGraph(files) : null;

  let linkFiltered: Set<string> | null = null;
  if (graph) {
    linkFiltered = new Set<string>();
    for (const edge of graph.edges) {
      if (edge.kind !== "reference" || edge.resolution !== "resolved" || !edge.target) continue;
      if (query.linksTo && edge.target === fileNodeId(query.linksTo)) linkFiltered.add(edge.source);
      if (query.linkedFrom && edge.source === fileNodeId(query.linkedFrom)) linkFiltered.add(edge.target);
    }
  }

  // The citation is formed after the sort and the limit: only for hits that are returned.
  const candidates: Array<Omit<WorkspaceSearchHit, "citation"> & { file: WorkspaceFileInput; citedLine: number | null }> = [];

  for (const file of files) {
    if (folder && !file.path.startsWith(`${folder}/`)) continue;
    if (linkFiltered && !linkFiltered.has(fileNodeId(file.path))) continue;

    const title = titleOf(file);
    const matchedOn: string[] = [];
    let score = 0;
    let line: number | null = null;
    let excerpt: string | null = null;

    if (needle) {
      if (title.toLowerCase().includes(needle)) {
        matchedOn.push("title");
        score += 100;
      }
      if (file.path.toLowerCase().includes(needle)) {
        matchedOn.push("path");
        score += 40;
      }
      const body = bodyMatch(file.markdown, needle);
      if (body) {
        matchedOn.push("content");
        score += 10;
        line = body.line;
        excerpt = body.excerpt;
      }
      if (matchedOn.length === 0) continue;
    } else {
      // No text: the link or folder filter is the query, and every survivor is a hit.
      matchedOn.push(linkFiltered ? "link" : "folder");
    }

    // A hit without a body match (title, path, link, folder) is quoted at its heading.
    candidates.push({ path: file.path, title, matchedOn, score, line, excerpt, file, citedLine: line ?? titleLine(file.markdown), ...staleByPath.get(file.path) });
  }

  candidates.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path));
  return (query.limit ? candidates.slice(0, query.limit) : candidates).map(({ file, citedLine, ...hit }) => {
    const document = { path: file.path, markdown: file.markdown, version: knowledgeVersion(file.markdown) };
    // A file without any heading, hit by title or path only, has no line to quote (#770): the title is the passage, the section is empty.
    const citation = citedLine === null ? fileCitation(query.readBoundary, document, hit.title) : lineCitation(query.readBoundary, document, citedLine, hit.line === citedLine ? needle : undefined);
    return { ...hit, citation };
  });
}

export interface BacklinkEntry {
  path: string;
  title: string;
  /** The line the link sits on. */
  line: number;
  /** The link exactly as written. */
  raw: string;
}

/**
 * Which files link to a given path.
 *
 * Separate from `searchWorkspace` because the answer is different in kind: a search returns files
 * that mention something, this returns the places that point at it — with the line, so the caller
 * can show the link rather than just the file.
 */
export function backlinksFor(files: WorkspaceFileInput[], targetPath: string, options?: WorkspaceGraphOptions): BacklinkEntry[] {
  const graph = buildWorkspaceGraph(files, undefined, options);
  const targetId = fileNodeId(targetPath);
  const titleByPath = new Map(files.map((file) => [file.path, titleOf(file)]));
  const pathById = new Map(graph.nodes.map((node) => [node.id, node.path]));

  const entries: BacklinkEntry[] = [];
  for (const edge of graph.edges) {
    if (edge.kind !== "reference" || edge.target !== targetId) continue;
    const path = pathById.get(edge.source);
    if (!path) continue;
    entries.push({ path, title: titleByPath.get(path) ?? path, line: edge.line, raw: edge.raw });
  }

  entries.sort((a, b) => a.path.localeCompare(b.path) || a.line - b.line);
  return entries;
}
