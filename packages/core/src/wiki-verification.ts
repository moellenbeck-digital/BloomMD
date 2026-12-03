import { createHash } from "node:crypto";
import { parseFrontmatter } from "./frontmatter";

/**
 * Binds a `verified` entry to the text that was reviewed: sha256 (same format as `hashWikiContent`)
 * over the page text WITHOUT its frontmatter. The frontmatter is left out so that writing the
 * entry itself, or changing `stale_after`, never breaks the binding.
 */
export function hashWikiBody(markdown: string): string {
  return `sha256:${createHash("sha256").update(parseFrontmatter(markdown).content, "utf8").digest("hex")}`;
}

const FRONTMATTER_BLOCK_RE = /^(﻿?---[ \t]*\r?\n)([\s\S]*?)(\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$))/;
const UPDATED_KEY_RE = /^updated[ \t]*:(?:[ \t]|$)/;

/**
 * Sets `updated` in the frontmatter and leaves every other line as it is (an existing field is
 * replaced in place, a missing one is added at the end of the block). A text without frontmatter
 * is returned unchanged.
 */
export function setWikiUpdated(markdown: string, updated: string): string {
  const match = FRONTMATTER_BLOCK_RE.exec(markdown);
  if (!match) return markdown;
  const eol = /\r\n/.test(match[1]!) ? "\r\n" : "\n";
  const lines = match[2]!.split(/\r?\n/);
  const line = `updated: ${JSON.stringify(updated)}`;
  const start = lines.findIndex((entry) => UPDATED_KEY_RE.test(entry));
  if (start < 0) {
    let end = lines.length;
    while (end > 0 && lines[end - 1]!.trim() === "") end -= 1;
    lines.splice(end, 0, line);
  } else {
    let end = start + 1;
    while (end < lines.length && (lines[end]!.trim() === "" || /^[ \t]/.test(lines[end]!))) end += 1;
    while (end > start + 1 && lines[end - 1]!.trim() === "") end -= 1;
    lines.splice(start, end - start, line);
  }
  return `${match[1]}${lines.join(eol)}${match[3]}${markdown.slice(match[0].length)}`;
}
