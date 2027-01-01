/**
 * The read boundary a search asks before it forms any candidate (ticket #668).
 *
 * The rules are not defined here. The boundary is the one that already exists — `GuardedVaultStore`
 * for a vault (#597), `agent-gate.ts` for a cloud workspace (#598) — and both decide with
 * `accessFor(rights, area) !== "kein"`. A search receives that answer as a `ReadBoundary` and keeps
 * no list of its own that could drift from it.
 *
 * A boundary is a snapshot for ONE request: whoever starts a search builds a new one (rights, token
 * and revocation as of `now`) and drops it afterwards. Nothing in here caches or outlives a request.
 */
import { accessFor, type VaultAccess } from "./agent-ledger";

export interface ReadBoundary {
  /** Who asks. Only for audit and diagnostics, never part of a result and never content. */
  actor: string;
  /** The moment the rights were looked up. */
  now: Date;
  /** Whether the actor may read this path now. A path that may not be read does not exist for the search. */
  canRead(path: string): boolean;
}

/** A person (or a call without restriction): everything is readable. Explicit, because a search has no silent default. */
export function unrestrictedReadBoundary(actor: string, now: Date = new Date()): ReadBoundary {
  return { actor, now, canRead: () => true };
}

/**
 * The boundary of an agent with rights per area. `areaOf` maps a path to its area the way the
 * store does (vault: folder, cloud: the prefix of the file name). `kein` removes the path.
 */
export function readBoundaryFromRights(actor: string, rights: { access: VaultAccess; areas?: Record<string, VaultAccess> }, areaOf: (path: string) => string, now: Date = new Date()): ReadBoundary {
  // A ".." segment names no area of its own, so such a path is closed whatever the rights say (#960).
  return { actor, now, canRead: (path) => !path.split(/[\\/]/).includes("..") && accessFor(rights, areaOf(path)) !== "kein" };
}
