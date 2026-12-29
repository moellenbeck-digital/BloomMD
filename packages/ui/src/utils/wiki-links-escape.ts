/**
 * The rich-text editor serializes `[[Note]]` and `![[Drawing ink.svg]]` as `\[\[Note]]` and
 * `!\[\[Drawing ink.svg]]`, because `[[` is no CommonMark syntax. Written back, that breaks Obsidian
 * links and handwriting embeds, already when a node is merely opened. Restores them; brackets
 * escaped on their own (`\[x]`) stay escaped. In a table row `\|` stays too: a bare `|` would start
 * a new cell (#1265).
 */
const TABLE_ROW_START = /^[\s>]*(?:(?:[-*+]|\d+[.)])\s+)?\|/;

export function restoreWikiLinks(markdown: string): string {
  return markdown.replace(/(!?)\\\[\\\[([^\]\n]+?)(?:\\\]\\\]|\]\]|\\\]\])/g, (_match, bang: string, inner: string, offset: number) => {
    const inTable = TABLE_ROW_START.test(markdown.slice(markdown.lastIndexOf("\n", offset) + 1, offset));
    return `${bang}[[${inner.replace(inTable ? /\\([#^_*=&~])/g : /\\([|#^_*=&~])/g, "$1")}]]`;
  });
}
