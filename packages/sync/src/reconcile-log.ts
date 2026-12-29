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

  /** How many structures of `client` the room has. */
  clockOf(client: number): number {
    return this.stateVector.get(client) ?? 0;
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

/** What the log gives the merge (#861, #1099). */
export interface LoggedStates {
  /** The state both sides agree on: `base` plus the longest prefix of the log the room already has. */
  base: Uint8Array;
  /**
   * `base` plus the entries of the log that the room does not have, without the entries the device
   * received; null when the log gives none or cannot give a sound one. It shows an own value that
   * the device's document lost to a value it received.
   */
  ownEdits: Uint8Array | null;
  /** Why `ownEdits` is null although the log was read (a budget or a decode error); not for "nothing to add". */
  ownEditsError?: unknown;
}

const hasPending = (doc: Y.Doc) => doc.store.pendingStructs !== null || doc.store.pendingDs !== null;

/**
 * Whether the room has the deletions of an entry without structures: every range names structures the
 * room knows, and they are deleted there. A range over structures the room does not know counts as lacking.
 */
function roomHasDeletionsOf(known: RoomKnowledge, entry: Uint8Array, spend: (units: number) => void): boolean {
  const { ds } = Y.decodeUpdate(entry);
  for (const [client, ranges] of ds.clients) {
    spend(ranges.length);
    const end = known.clockOf(client);
    for (const range of ranges) {
      const length = Math.min(range.len, end - range.clock);
      if (length < range.len || !known.hasDeleted(client, range.clock, length)) return false;
    }
  }
  return true;
}

/**
 * Whether the room has the structures of an entry the device received or sent earlier (#1099): it
 * carries structures and all are in the room's state vector. Unlike `roomHasEntry`, a deletion of a
 * structure the room does not have does not count against it: the device's document deletes its own
 * value when a received one wins in Yjs, and the update of that receipt carries this deletion.
 * Deletions of structures the room has must be deleted there, as before.
 */
function roomReceivedEntry(known: RoomKnowledge, entry: Uint8Array, spend: (units: number) => void): boolean {
  spend(1);
  const { structs, ds } = Y.decodeUpdate(entry);
  if (structs.length === 0) return false;
  spend(structs.length);
  for (const struct of structs) {
    if (!known.hasStructure(struct.id.client, struct.id.clock + struct.length)) return false;
  }
  for (const [client, ranges] of ds.clients) {
    spend(ranges.length);
    const end = known.clockOf(client);
    for (const range of ranges) {
      const length = Math.min(range.len, end - range.clock);
      if (length > 0 && !known.hasDeleted(client, range.clock, length)) return false;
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
  return statesFromLog(room, base, undefined, log, workLimit).base;
}

/**
 * `baseWithLoggedEdits`, and with `local` (the device's full state) also the state of its own edits
 * the room lacks (#1099). The device's document shows only one value of a field two devices set
 * concurrently; when the other value wins in Yjs, the own value is gone from `local`, yet its entry
 * is still in the log. `ownEdits` applies, on top of the agreed state, every entry the room does not
 * have. An entry the room has is left out (its edit is in the room: no copy, also not after a second
 * delivery) unless a left-in entry builds on it: then exactly the entries that close the gap are
 * applied. When the gap does not close, or the result holds a structure or a deletion that `local`
 * does not hold (a log that does not match its device), there is no `ownEdits`.
 * The work budget covers both parts. Running out of it in the first part throws (as before); in the
 * second part it only costs `ownEdits`.
 */
export function statesFromLog(
  room: Y.Doc,
  base: Uint8Array,
  local: Uint8Array | undefined,
  log: readonly Uint8Array[],
  workLimit = MAX_RECONCILE_LOG_WORK,
): LoggedStates {
  const known = new RoomKnowledge(room);
  let work = 0;
  const spend = (units: number) => {
    work += units;
    if (work > workLimit) throw new ReconcileWorkExceeded();
  };
  let prefix = 0;
  while (prefix < log.length) {
    if (!roomHasEntry(known, log[prefix]!, spend)) break;
    prefix++;
  }
  let agreed = base;
  if (prefix > 0) {
    const doc = new Y.Doc();
    try {
      Y.applyUpdate(doc, base);
      for (const entry of log.slice(0, prefix)) Y.applyUpdate(doc, entry);
      if (hasPending(doc)) prefix = 0;
      else agreed = Y.encodeStateAsUpdate(doc);
    } finally {
      doc.destroy();
    }
  }
  if (local === undefined || prefix >= log.length) return { base: agreed, ownEdits: null };
  try {
    return { base: agreed, ownEdits: ownEditsOf(known, agreed, local, log.slice(prefix), spend) };
  } catch (error) {
    return { base: agreed, ownEdits: null, ownEditsError: error };
  }
}

function ownEditsOf(
  known: RoomKnowledge,
  agreed: Uint8Array,
  local: Uint8Array,
  rest: readonly Uint8Array[],
  spend: (units: number) => void,
): Uint8Array | null {
  const doc = new Y.Doc();
  const device = new Y.Doc();
  try {
    Y.applyUpdate(doc, agreed);
    // Entries the room has, in log order: they only close gaps.
    type Pooled = { entry: Uint8Array; structs: ReturnType<typeof Y.decodeUpdate>["structs"]; used: boolean; order: number };
    const pool: Pooled[] = [];
    const poolDeletions: Pooled[] = [];
    const roomLacksDeletions: Uint8Array[] = [];
    const lackingEntries: Array<{ entry: Uint8Array; order: number }> = [];
    // `order` is the position in the log: a deletion comes in only with an entry that follows it.
    for (let order = 0; order < rest.length; order++) {
      const entry = rest[order]!;
      spend(1);
      const { structs } = Y.decodeUpdate(entry);
      if (structs.length === 0) {
        // A deletion without structures is no proof that the room lacks an own value: a later entry
        // the room has may build on it. It never counts as lacking. When the room lacks its deletions,
        // it comes in after the entries with structures; otherwise it comes in only together with an
        // entry that closes a gap (see `apply`).
        if (roomHasDeletionsOf(known, entry, spend)) {
          const pooled = { entry, structs, used: false, order };
          pool.push(pooled);
          poolDeletions.push(pooled);
        } else roomLacksDeletions.push(entry);
      } else if (roomReceivedEntry(known, entry, spend)) {
        spend(structs.length);
        pool.push({ entry, structs, used: false, order });
      } else lackingEntries.push({ entry, order });
    }
    if (lackingEntries.length === 0) return null;
    for (const entry of roomLacksDeletions) Y.applyUpdate(doc, entry);
    // Every entry that comes in, a lacking one or one that closes a gap, brings the deletions of the
    // room's entries before it in the log: the state then never shows a text that never existed on
    // the device (typed after a backspace), and `ownEdits` never falls behind the device's state.
    let nextDeletion = 0;
    const flushDeletionsBefore = (order: number) => {
      while (nextDeletion < poolDeletions.length) {
        const deletion = poolDeletions[nextDeletion]!;
        if (!deletion.used && deletion.order > order) break;
        nextDeletion++;
        if (deletion.used) continue;
        deletion.used = true;
        Y.applyUpdate(doc, deletion.entry);
      }
    };
    const apply = (pick: Pooled) => {
      pick.used = true;
      flushDeletionsBefore(pick.order);
      Y.applyUpdate(doc, pick.entry);
    };
    // A lacking entry may build on text a deletion removed. From the first deletion before it, the
    // entries the room has come in with it, so the state on the device is whole: a deletion alone
    // would leave out the typing after it that the room has (the device would show less than it has).
    let nextPooled = 0;
    for (const lacking of lackingEntries) {
      const first = poolDeletions.find((deletion) => !deletion.used && deletion.order < lacking.order);
      if (first) {
        while (nextPooled < pool.length && pool[nextPooled]!.order < first.order) nextPooled++;
        for (let index = nextPooled; index < pool.length && pool[index]!.order < lacking.order; index++) {
          const pooled = pool[index]!;
          if (pooled.used) continue;
          pooled.used = true;
          Y.applyUpdate(doc, pooled.entry);
        }
      }
      flushDeletionsBefore(lacking.order);
      Y.applyUpdate(doc, lacking.entry);
    }
    // Per client, the pooled structure ranges by start clock: the entry that holds a missing clock is
    // found by bisection, not by a scan of the whole pool.
    type Range = { start: number; end: number; pooled: Pooled };
    const byClient = new Map<number, Range[]>();
    for (const pooled of pool) {
      for (const struct of pooled.structs) {
        const ranges = byClient.get(struct.id.client) ?? [];
        ranges.push({ start: struct.id.clock, end: struct.id.clock + struct.length, pooled });
        byClient.set(struct.id.client, ranges);
      }
    }
    for (const ranges of byClient.values()) {
      spend(ranges.length);
      ranges.sort((left, right) => left.start - right.start || left.pooled.order - right.pooled.order);
    }
    const holding = (client: number, clock: number): Pooled | undefined => {
      const ranges = byClient.get(client);
      if (!ranges) return undefined;
      let low = 0;
      let high = ranges.length;
      while (low < high) {
        const middle = (low + high) >> 1;
        if (ranges[middle]!.start <= clock) low = middle + 1;
        else high = middle;
      }
      // Entries may overlap: walk back to one that holds the clock and is not yet applied. The walk
      // looks at ten entries at most (the one the search starts at and nine before it): with more
      // overlapping entries of one client the entry is not found and the old result stands (no
      // `ownEdits`), which costs a copy, never an edit.
      for (let index = low - 1; index >= 0; index--) {
        spend(1);
        const range = ranges[index]!;
        if (range.end > clock && !range.pooled.used) return range.pooled;
        if (low - 1 - index > 8) break;
      }
      return undefined;
    };
    let nextUnused = 0;
    let applied = 0;
    while (hasPending(doc)) {
      // Yjs merges its pending state again with every update it applies, so n applications cost n^2.
      spend(1 + applied);
      applied++;
      let pick: Pooled | undefined;
      const missing = doc.store.pendingStructs?.missing;
      if (missing !== undefined) {
        // A gap in structures names what it waits for: no entry holds it, no entry closes the gap.
        for (const [client, clock] of missing) {
          pick = holding(client, clock);
          if (pick) break;
        }
        if (!pick) return null;
      } else {
        // A gap in deletions does not name a structure: the entries come in log order.
        while (nextUnused < pool.length && pool[nextUnused]!.used) nextUnused++;
        pick = pool[nextUnused];
      }
      if (!pick) return null;
      apply(pick);
    }
    // The own edits may only hold what the device holds.
    Y.applyUpdate(device, local);
    const mine = new RoomKnowledge(device);
    const vector = Y.decodeStateVector(Y.encodeStateVector(doc));
    spend(vector.size);
    for (const [client, clock] of vector) if (!mine.hasStructure(client, clock)) return null;
    for (const [client, runs] of Y.createDeleteSetFromStructStore(doc.store).clients) {
      spend(runs.length);
      for (const run of runs) if (!mine.hasDeleted(client, run.clock, run.len)) return null;
    }
    return Y.encodeStateAsUpdate(doc);
  } finally {
    doc.destroy();
    device.destroy();
  }
}
