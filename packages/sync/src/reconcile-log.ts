import * as Y from "yjs";
import * as decoding from "lib0/decoding";

/**
 * Most bytes a device's change log may hold, summed over its entries. A device with a bigger log
 * sends none: dropping single entries would give a wrong starting point, none gives the old result.
 */
export const MAX_RECONCILE_LOG_BYTES = 256 * 1024;

/**
 * Most entries a device's change log may hold. One text edit is one entry of about 15 to 30 bytes, so
 * the byte cap alone allows 9,000 to 17,000 of them. 10,000 fits a long offline session of single-key
 * edits; a log with more entries is no log, as with the byte cap (never single entries dropped).
 * The device side (part 1b) uses the same value.
 */
export const MAX_RECONCILE_LOG_ENTRIES = 10_000;

/**
 * Most work units the room check may spend on one log: per entry one unit, plus one per structure
 * and one per deletion range it carries. Ordinary logs stay far below it. When a log needs more, the
 * check stops and the caller falls back to `base`.
 */
export const MAX_RECONCILE_LOG_WORK = 100_000;

/**
 * Reads the log a device may append to a reconcile frame (#861): a count, then that many updates
 * (varUint8Array each), in the order the device's document took them since its base.
 * An old device appends nothing; an old server never reads past `local`.
 * Throws when the appendix cannot be read or is over a cap (bytes or entries).
 */
export function readReconcileLog(decoder: decoding.Decoder): Uint8Array[] {
  if (!decoding.hasContent(decoder)) return [];
  const count = decoding.readVarUint(decoder);
  if (count > MAX_RECONCILE_LOG_ENTRIES) throw new Error("reconcile log has too many entries");
  const log: Uint8Array[] = [];
  let bytes = 0;
  for (let index = 0; index < count; index++) {
    const entry = decoding.readVarUint8Array(decoder);
    bytes += entry.length;
    if (bytes > MAX_RECONCILE_LOG_BYTES) throw new Error("reconcile log over the cap");
    log.push(entry);
  }
  return log;
}

/**
 * What the room knows, read once per call: its state vector and, only when an entry carries deletions,
 * its deleted ranges (sorted by clock, joined, per client).
 */
class RoomKnowledge {
  private readonly stateVector: Map<number, number>;
  private deleted: Map<number, { clock: number; len: number }[]> | null = null;

  constructor(private readonly room: Y.Doc) {
    this.stateVector = Y.decodeStateVector(Y.encodeStateVector(room));
  }

  hasStructure(client: number, end: number): boolean {
    return (this.stateVector.get(client) ?? 0) >= end;
  }

  /** Whether the room has deleted all of `[clock, clock + length)` of `client`; one binary search. */
  hasDeleted(client: number, clock: number, length: number): boolean {
    this.deleted ??= Y.createDeleteSetFromStructStore(this.room.store).clients;
    const runs = this.deleted.get(client);
    if (runs === undefined) return false;
    let low = 0;
    let high = runs.length - 1;
    let found = -1;
    while (low <= high) {
      const middle = (low + high) >>> 1;
      if (runs[middle]!.clock <= clock) {
        found = middle;
        low = middle + 1;
      } else {
        high = middle - 1;
      }
    }
    if (found < 0) return false;
    const run = runs[found]!;
    return run.clock + run.len >= clock + length;
  }
}

/** The work budget of one check ran out. */
class ReconcileWorkExceeded extends Error {
  constructor() {
    super("reconcile log needs more work than allowed");
  }
}

/**
 * Whether the room has an entry: it carries structures, all of them are in the room's state vector,
 * and all its deletions are deleted there. An entry without structures (a pure text deletion) is
 * never counted. Its deletions are also deleted when the room replaced the text itself (full write,
 * guard repair), so they say nothing about whether the entry arrived (#1096).
 * The work of one entry follows its own size: each structure and each deletion range is checked
 * once against the room's state vector or deleted ranges, never against the whole deleted set.
 */
function roomHasEntry(known: RoomKnowledge, entry: Uint8Array, spend: (units: number) => void): boolean {
  spend(1);
  const { structs, ds } = Y.decodeUpdate(entry);
  if (structs.length === 0) return false;
  spend(structs.length);
  for (const struct of structs) {
    if (!known.hasStructure(struct.id.client, struct.id.clock + struct.length)) return false;
  }
  for (const [client, ranges] of ds.clients) {
    spend(ranges.length);
    for (const range of ranges) {
      if (!known.hasDeleted(client, range.clock, range.len)) return false;
    }
  }
  return true;
}

/**
 * The state both sides agree on: `base` plus the longest prefix of `log` the room already has.
 * The prefix ends before the first entry the room does not have: that one may be an edit the room
 * never saw, and it must not move the starting point. An entry that cannot be applied on the base
 * and the entries before it (open dependency) also ends the use of the log.
 * Throws when the log needs more work than `workLimit` (the entry cap is `readReconcileLog`'s); the
 * caller then falls back to `base`.
 */
export function baseWithLoggedEdits(
  room: Y.Doc,
  base: Uint8Array,
  log: readonly Uint8Array[],
  workLimit = MAX_RECONCILE_LOG_WORK,
): Uint8Array {
  const known = new RoomKnowledge(room);
  let work = 0;
  const spend = (units: number) => {
    work += units;
    if (work > workLimit) throw new ReconcileWorkExceeded();
  };
  let prefix = 0;
  while (prefix < log.length && roomHasEntry(known, log[prefix]!, spend)) prefix++;
  if (prefix === 0) return base;
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, base);
    for (const entry of log.slice(0, prefix)) Y.applyUpdate(doc, entry);
    if (doc.store.pendingStructs || doc.store.pendingDs) return base;
    return Y.encodeStateAsUpdate(doc);
  } finally {
    doc.destroy();
  }
}
