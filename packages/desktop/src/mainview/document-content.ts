import { parseFile, serializeToMarkdown, type MindMapDocument } from "@bloommd/core/browser";

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, entry]) => [key, canonical(entry)]));
  }
  return value;
}

/** Compare persisted content without save timestamps, transport metadata or object key order. */
export function documentContentKey(doc: MindMapDocument): string {
  // Compare the actual persisted representation: a session's new/renamed nodes may still have
  // old IDs, whereas reading the plain file derives fresh ones from its text.
  const persisted = parseFile(doc.filePath, serializeToMarkdown(doc));
  const { updated: _updated, ...frontmatter } = persisted.frontmatter;
  return JSON.stringify(canonical({
    frontmatter,
    rootId: persisted.rootId,
    preamble: persisted.preamble ?? "",
    nodes: Object.fromEntries(persisted.nodes),
  }));
}
