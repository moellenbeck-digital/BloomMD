/** IDs live only in the editing snapshot; persistence strips them at the vault boundary. */
import { materializeHeadingIds } from "./markdown-document";
export function assignHeadingIds(markdown: string, previous?: string): { markdown: string; changed: boolean } {
  const next = materializeHeadingIds(markdown, previous);
  return { markdown: next, changed: next !== markdown };
}
