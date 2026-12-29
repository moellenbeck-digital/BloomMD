import { areaSegments, vaultAreaPath, type VaultAccess } from "./agent-ledger";
import { readBoundaryFromRights, type ReadBoundary } from "./read-boundary";
import type { WikiBundle } from "./wiki";

/** Optional limit of a read: what the asking actor may see (#950). Without it the caller is a person and sees everything. */
export interface WikiBoundaryOptions {
  readBoundary?: ReadBoundary;
}

/**
 * One spelling for every bundle path: "/" as separator, no empty and no "." segments, no trailing slash. The rights
 * check and the file access both use it, so a path cannot mean one page for the check and another for the disk.
 * A leading "/" stays (absolute paths are refused later), ".." stays (refused later).
 */
export function normalizeWikiPath(path: string): string {
  const unified = path.replaceAll("\\", "/");
  const segments = unified.split("/").filter((segment) => segment !== "" && segment !== ".");
  return (unified.startsWith("/") ? "/" : "") + segments.join("/");
}

/** True for a path below a dot segment (`.bloommd/`). Preview and lint treat such a file as not existing (#961). */
export function isInternalWikiPath(path: string): boolean {
  return normalizeWikiPath(path).split("/").some((segment) => segment.startsWith(".") && segment !== "..");
}

/** Area of a bundle page, named like a vault area: the folder of the page ("" at top level). */
export function wikiPageArea(path: string): string {
  return vaultAreaPath(normalizeWikiPath(path));
}

export interface RestrictedWikiBundle<B extends WikiBundle = WikiBundle> {
  bundle: B;
  /** True when at least one page was left out. */
  hidden: boolean;
}

/**
 * The part of a bundle an actor may read. Pages (and pages that failed to parse) of areas without a right are left
 * out. `index` and `log` list or describe all pages, so they are withheld as soon as one page is hidden.
 */
export function restrictWikiBundle<B extends WikiBundle & { unreadable?: ReadonlyArray<{ path: string }> }>(bundle: B, boundary: ReadBoundary): RestrictedWikiBundle<B> {
  const pages = bundle.pages.filter((page) => boundary.canRead(page.path));
  const unreadable = bundle.unreadable?.filter((page) => boundary.canRead(page.path));
  const hidden = pages.length !== bundle.pages.length || (unreadable !== undefined && unreadable.length !== bundle.unreadable?.length);
  const keep = (reserved: string): boolean => !hidden && boundary.canRead(reserved);
  return {
    hidden,
    bundle: {
      ...bundle,
      pages,
      ...(unreadable ? { unreadable } : {}),
      index: keep("index.md") ? bundle.index : null,
      log: keep("log.md") ? bundle.log : null,
    },
  };
}

/** Rights of an asking actor, as the area model has them (E4 = V2): a default right and one right per area. */
export interface WikiRights {
  actor: string;
  access: VaultAccess;
  areas?: Record<string, VaultAccess>;
}

/**
 * Rights of the anonymous reader of the public Wiki (#950). Nothing is released unless the operator says so: a list of
 * areas (`alpha, beta/intern`) releases those for reading, `*` releases the whole bundle. Unset or empty releases nothing
 * (fallback `kein`). An entry without a folder name ("/", "", ".") releases nothing: the top level comes with `*` only (#962).
 */
export function publicWikiRights(spec: string | undefined): WikiRights {
  const entries = (spec ?? "").split(",").map((entry) => entry.trim()).filter(Boolean);
  if (entries.includes("*")) return { actor: "public", access: "read", areas: {} };
  const areas = entries.map((area) => normalizeWikiPath(area)).filter((area) => areaSegments(area).length > 0);
  return { actor: "public", access: "kein", areas: Object.fromEntries(areas.map((area) => [area, "read" as const])) };
}

/** Rights and read boundary of the anonymous reader of the public Wiki, from the operator's list of released areas. */
export function publicWikiBoundary(spec: string | undefined): { rights: WikiRights; readBoundary: ReadBoundary } {
  const rights = publicWikiRights(spec);
  return { rights, readBoundary: readBoundaryFromRights(rights.actor, rights, wikiPageArea) };
}
