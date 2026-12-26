/**
 * The area of a cloud map lives in its file name ("Area › Sub – Title.md"). These helpers let a
 * person choose it without typing the separators, and keep it when a map is renamed (#838).
 */
import { cloudAreaOf, cloudFilenameFromPath } from "@bloommd/core/agent-ledger";
import { filenameForTitle } from "@bloommd/core/browser";
import { normalizeAreaName } from "./agent-rights-form";

/** The areas that have maps, for suggestions and the "new map in area" menu. */
export function areasOfFiles(filenames: readonly string[]): string[] {
  return [...new Set(filenames.map(cloudAreaOf).filter(Boolean))].sort((a, b) => a.localeCompare(b));
}

/** "mindmap-1.md" in the area "Team/ops" is "Team › ops – mindmap-1.md"; without an area the name stays. */
export function filenameInArea(area: string, filename: string): string {
  // " – " ends the area in a file name, so it cannot be part of an area name.
  // At the start of a sub-area too: the " › " in front of it would supply the leading space.
  const normalized = normalizeAreaName(area)
    .split("/")
    .map((segment) => segment.replace(/(^|\s+)–(?=\s|$)\s*/g, "-"))
    .join("/");
  return normalized ? cloudFilenameFromPath(`${normalized}/${filename}`) : filename;
}

/** The file name a cloud map gets when it is renamed to `title`; it stays in its area unless one is chosen. */
export function renamedCloudFilename(oldFilename: string, title: string, area: string = cloudAreaOf(oldFilename)): string {
  return filenameInArea(area, filenameForTitle(title));
}
