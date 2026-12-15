/**
 * Which reviewers count for an area (W9-8, #636): `reviewers` in the head of the `index.md` of the area, as the parser of
 * the wiki bundles reads it (#531, `parseWikiReviewers`). An area without a list takes the nearest list above it; the top
 * level counts too. Server side only (the parser lives next to the file access of the wiki).
 */
import { areaKey, areaSegments } from "./agent-ledger";
import { parseWikiReviewers } from "./wiki";

/** The file `index.md` of an area: in a vault `<area>/index.md`, in the cloud `<area> – index.md` (the cloud has no folders). */
export function isKnowledgeIndexPath(path: string): boolean {
  const name = path.split("/").pop() ?? "";
  return (name.split(" – ").pop() ?? "").toLowerCase() === "index.md";
}

export class KnowledgeReviewersError extends Error {
  constructor(readonly path: string, message: string) {
    super(`${path}: ${message}`);
    this.name = "KnowledgeReviewersError";
  }
}

/**
 * The reviewer list that counts for `area`, and the `index.md` it comes from. `maps` are the maps of the workspace (any, the
 * index files are picked here); `read` returns the Markdown of one of them (null when it cannot be read).
 * In the cloud several maps of an area can count as its index ("<area> – x – index.md" too). All of them are looked at,
 * the plain `<area> – index.md` first: one without a list must not hide the list of another.
 * An invalid list (`reviewers: 5`) throws `KnowledgeReviewersError`: silently ignoring it would switch the check off.
 */
export async function resolveKnowledgeReviewers(
  area: string,
  maps: ReadonlyArray<{ path: string; area: string }>,
  read: (path: string) => Promise<string | null>,
): Promise<{ reviewers: string[] | null; from: string | null }> {
  const nameParts = (path: string) => (path.split("/").pop() ?? "").split(" – ").length;
  const indexes = maps.filter((entry) => isKnowledgeIndexPath(entry.path)).sort((a, b) => nameParts(a.path) - nameParts(b.path));
  const segments = areaSegments(area);
  for (let depth = segments.length; depth >= 0; depth -= 1) {
    const key = areaKey(segments.slice(0, depth).join("/"));
    for (const entry of indexes.filter((candidate) => areaKey(candidate.area) === key)) {
      const markdown = await read(entry.path);
      if (markdown === null) continue;
      let reviewers: string[] | null;
      try {
        reviewers = parseWikiReviewers(markdown);
      } catch (error) {
        throw new KnowledgeReviewersError(entry.path, error instanceof Error ? error.message : String(error));
      }
      if (reviewers !== null) return { reviewers, from: entry.path };
    }
  }
  return { reviewers: null, from: null };
}
