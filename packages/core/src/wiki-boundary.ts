import { vaultAreaPath, type VaultAccess } from "./agent-ledger";
import type { ReadBoundary } from "./read-boundary";
import type { WikiBundle } from "./wiki";

/** Optional limit of a read: what the asking actor may see (#950). Without it the caller is a person and sees everything. */
export interface WikiBoundaryOptions {
  readBoundary?: ReadBoundary;
}

/** Area of a bundle page, named like a vault area: the folder of the page ("" at top level). */
export function wikiPageArea(path: string): string {
  return vaultAreaPath(path.replace(/\\/g, "/").replace(/^\.\//, ""));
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
 * (fallback `kein`).
 */
export function publicWikiRights(spec: string | undefined): WikiRights {
  const entries = (spec ?? "").split(",").map((entry) => entry.trim()).filter(Boolean);
  if (entries.includes("*")) return { actor: "public", access: "read", areas: {} };
  return { actor: "public", access: "kein", areas: Object.fromEntries(entries.map((area) => [area.replace(/\/+$/, ""), "read" as const])) };
}
