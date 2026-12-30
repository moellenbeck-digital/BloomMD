import { shortId } from "./ids";
import { dump, load, JSON_SCHEMA } from "js-yaml";
import type { MindMapFrontmatter } from "./types";

const FRONTMATTER_RE = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/;

export interface ParsedFrontmatter {
  data: Record<string, unknown>;
  content: string;
}

/**
 * Turns a CR without LF into LF (#1369). Markdown ends a line there, the line-based code here does not. LF and CRLF stay.
 * The length stays too, so offsets into the text still fit.
 */
export function normalizeLoneCr(text: string): string {
  return text.replace(/\r(?!\n)/g, "\n");
}

/** `content` comes back with lone CR line endings turned into LF. */
export function parseFrontmatter(input: string): ParsedFrontmatter {
  const raw = normalizeLoneCr(input);
  const match = raw.match(FRONTMATTER_RE);
  if (!match) return { data: {}, content: raw.replace(/^\uFEFF/, "") };

  const parsed = load(match[1] ?? "", { schema: JSON_SCHEMA });
  const data = parsed && typeof parsed === "object" && !Array.isArray(parsed)
    ? parsed as Record<string, unknown>
    : {};

  return { data, content: raw.slice(match[0].length) };
}

/** False when the YAML header cannot be parsed: such a note is reported to the user and never saved over (#1261). */
export function hasReadableFrontmatter(raw: string): boolean {
  try {
    parseFrontmatter(raw);
    return true;
  } catch (error) {
    if (error instanceof Error && error.name === "YAMLException") return false;
    throw error;
  }
}

export function stringifyFrontmatter(content: string, data: Record<string, unknown>): string {
  const yaml = dump(data, {
    schema: JSON_SCHEMA,
    noRefs: true,
    lineWidth: -1,
  }).trimEnd();

  return `---\n${yaml}\n---\n${content}`;
}

const FRONTMATTER_PARTS_RE = /^(﻿?---[ \t]*\r?\n)([\s\S]*?)(\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$))/;
const TOP_LEVEL_KEY_RE = /^([A-Za-z0-9_][\w.-]*)[ \t]*:(?=[ \t]|$)/;

/** One-line YAML for a scalar: plain when safe, quoted by js-yaml otherwise. */
function formatScalar(value: string): string {
  const yaml = dump(value, { schema: JSON_SCHEMA, lineWidth: -1 }).trimEnd();
  return yaml.includes("\n") ? JSON.stringify(value) : yaml;
}

/** The new text of one key line, or null when the whole entry has to be replaced (block scalar, flow value, anchor …). */
function patchKeyLine(line: string, value: string): string | null {
  const cr = line.endsWith("\r") ? "\r" : "";
  const match = /^([A-Za-z0-9_][\w.-]*[ \t]*:)([ \t]*)(.*)$/.exec(cr ? line.slice(0, -1) : line);
  if (!match) return null;
  const head = match[1]!;
  const space = match[2]!;
  const rest = match[3]!;
  if (rest.startsWith('"')) {
    const quoted = /^"((?:[^"\\]|\\.)*)"(.*)$/.exec(rest);
    return quoted ? `${head}${space}"${JSON.stringify(value).slice(1, -1)}"${quoted[2]}${cr}` : null;
  }
  if (rest.startsWith("'")) {
    const quoted = /^'((?:[^']|'')*)'(.*)$/.exec(rest);
    return quoted && !value.includes("\n") ? `${head}${space}'${value.replace(/'/g, "''")}'${quoted[2]}${cr}` : null;
  }
  if (rest === "" || rest.startsWith("#")) return `${head} ${formatScalar(value)}${rest ? ` ${rest}` : ""}${cr}`;
  if (/^[|>&!\[{*]/.test(rest)) return null;
  const plain = /^(.*?)([ \t]+#.*)?$/.exec(rest);
  return `${head}${space}${formatScalar(value)}${plain?.[2] ?? ""}${cr}`;
}

/**
 * Sets scalar top-level fields in the frontmatter of `raw` by editing lines, not by re-serializing: a present field gets
 * only its value replaced (quote style, spacing and a trailing comment stay), a missing field is appended as a new line.
 * All other lines (comments, order, indentation, line endings) stay byte-for-byte. Returns the frontmatter block only
 * (including the closing line and its line break); the body is `parseFrontmatter(raw).content`. Without a block, a new one
 * is created. The caller must check the result (`parseFrontmatter`), because exotic YAML (flow mappings, quoted keys) is
 * not patchable line by line.
 */
export function patchFrontmatterBlock(input: string, fields: ReadonlyArray<readonly [string, string]>, eol: string): string {
  const raw = normalizeLoneCr(input);
  const parts = FRONTMATTER_PARTS_RE.exec(raw);
  if (!parts) {
    return `---${eol}${fields.map(([key, value]) => `${key}: ${formatScalar(value)}${eol}`).join("")}---${eol}`;
  }
  const whole = parts[0];
  const opening = parts[1]!;
  const inner = parts[2]!;
  const closing = parts[3]!;
  if (fields.length === 0) return whole;
  const lines = inner.split("\n");
  const appended: string[] = [];
  for (const [key, value] of fields) {
    const start = lines.findIndex((line) => TOP_LEVEL_KEY_RE.exec(line)?.[1] === key);
    if (start < 0) {
      appended.push(`${key}: ${formatScalar(value)}`);
      continue;
    }
    const open = /^[^:]*:[ \t]*(?:#.*)?\r?$/.test(lines[start]!);
    let end = start + 1;
    while (end < lines.length && (/^[ \t]+\S/.test(lines[end]!) || (open && /^-(?:[ \t]|\r?$)/.test(lines[end]!)))) end += 1;
    const patched = end === start + 1 ? patchKeyLine(lines[start]!, value) : null;
    const cr = lines[start]!.endsWith("\r") ? "\r" : "";
    lines.splice(start, end - start, patched ?? `${key}: ${formatScalar(value)}${cr}`);
  }
  // The line break before the closing line belongs to `closing`; new lines need their own break before them.
  const crlf = eol === "\r\n";
  if (appended.length > 0 && crlf && !lines[lines.length - 1]!.endsWith("\r")) lines[lines.length - 1] += "\r";
  const added = appended.map((line, nr) => (crlf && nr < appended.length - 1 ? `${line}\r` : line));
  const tail = /\n$/.test(closing) ? closing : `${closing}${eol}`;
  return `${opening}${[...lines, ...added].join("\n")}${tail}`;
}

/**
 * Replaces the whole entry of one top-level key, or removes it when `value` is undefined; a missing key is appended.
 * `block` is a frontmatter block as `patchFrontmatterBlock` returns it. All other lines stay byte-for-byte.
 */
export function replaceFrontmatterEntry(block: string, key: string, value: unknown, eol: string): string {
  const entry = value === undefined ? [] : dump({ [key]: value }, { schema: JSON_SCHEMA, noRefs: true, lineWidth: -1 }).trimEnd().split("\n");
  const parts = FRONTMATTER_PARTS_RE.exec(block);
  // No block yet: a new one with this entry.
  if (!parts) return block || entry.length === 0 ? block : ["---", ...entry, "---", ""].join(eol);
  const lines = parts[2]!.split("\n").map((line) => line.replace(/\r$/, ""));
  const start = lines.findIndex((line) => TOP_LEVEL_KEY_RE.exec(line)?.[1] === key);
  if (start < 0) {
    lines.push(...entry);
  } else {
    let end = start + 1;
    while (end < lines.length && (/^[ \t]+\S/.test(lines[end]!) || /^-(?:[ \t]|$)/.test(lines[end]!))) end += 1;
    lines.splice(start, end - start, ...entry);
  }
  const closing = parts[3]!;
  return `${parts[1]!}${lines.join(eol)}${/\n$/.test(closing) ? closing : `${closing}${eol}`}`;
}

export function normalizeFrontmatter(data: Record<string, unknown>, filePath: string): MindMapFrontmatter {
  const { title, id, created, updated, tags, layout, ...custom } = data;
  const now = new Date().toISOString();
  const fallbackTitle = filePath.split(/[\\/]/).pop()?.replace(/\.(?:md|markdown)$/i, "").trim() || "Untitled";
  const normalizedLayout = layout && typeof layout === "object" && !Array.isArray(layout)
    ? layout as Record<string, unknown>
    : null;
  const direction = normalizedLayout?.direction === "TB" ? "TB" : normalizedLayout?.direction === "LR" ? "LR" : undefined;
  const collapsed = Array.isArray(normalizedLayout?.collapsed)
    ? normalizedLayout.collapsed.filter((value): value is string => typeof value === "string")
    : undefined;

  return {
    ...custom,
    title: typeof title === "string" && title.trim() ? title : fallbackTitle,
    id: typeof id === "string" && id.trim() ? id : shortId(),
    created: typeof created === "string" && created ? created : now,
    updated: typeof updated === "string" && updated ? updated : now,
    ...(Array.isArray(tags) ? { tags: tags.filter((value): value is string => typeof value === "string") } : {}),
    ...(normalizedLayout ? {
      layout: {
        ...(direction ? { direction } : {}),
        ...(collapsed ? { collapsed } : {}),
      },
    } : {}),
  };
}

/**
 * The markdown for a copy of a note: a note of its own, so it gets its own document id. A file note's offline queue is
 * kept under that id, shared with the original the copy would get the original's unsent changes and the other way round.
 * Only the `id` line changes. A note without a readable id is returned as it is.
 */
export function withNewDocumentId(markdown: string): string {
  try {
    const before = parseFrontmatter(markdown).data.id;
    const block = FRONTMATTER_RE.exec(normalizeLoneCr(markdown))?.[0];
    if (typeof before !== "string" || !block) return markdown;
    const id = shortId();
    const eol = block.includes("\r\n") ? "\r\n" : "\n";
    const copy = patchFrontmatterBlock(block, [["id", id]], eol) + markdown.slice(block.length);
    return parseFrontmatter(copy).data.id === id ? copy : markdown;
  } catch {
    return markdown;
  }
}
