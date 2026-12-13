import { restoreWikiLinks } from "./wiki-links-escape";

/**
 * `![Alt](bilder/Strand am Meer.png)` (spaces, no `<…>`) is no image in CommonMark, so the rich-text
 * editor reads it as plain text and writes it back escaped: `!\[Alt]\(bilder/Strand am Meer.png)`
 * (#572). Saved, that changes the note just by opening it, and the preview no longer finds the path.
 * Restores such references. Only a destination with a space (or tab) can be affected: without one the
 * editor keeps a real image and never escapes it, so everything else stays as the editor wrote it.
 */
const SPACED_IMAGE = /!\\\[([^\]\n]*)\]\\\(([^()\n]*[ \t][^()\n]*)\)/g;

function unescapeEditorText(value: string): string {
  return value.replace(/\\([_*&])/g, "$1");
}

export function restoreSpacedImagePaths(markdown: string): string {
  return markdown.replace(SPACED_IMAGE, (_match, alt: string, destination: string) => `![${unescapeEditorText(alt)}](${unescapeEditorText(destination)})`);
}

/** Everything the rich-text editor escapes that must stay as written: Obsidian links and spaced image paths. */
export function restoreEditorEscapes(markdown: string): string {
  return restoreSpacedImagePaths(restoreWikiLinks(markdown));
}
