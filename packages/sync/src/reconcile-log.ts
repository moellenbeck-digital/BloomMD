import * as Y from "yjs";
import * as decoding from "lib0/decoding";

/**
 * Most bytes a device's change log may hold, summed over its entries. A device with a bigger log
 * sends none: dropping single entries would give a wrong starting point, none gives the old result.
 */
export const MAX_RECONCILE_LOG_BYTES = 256 * 1024;

/**
 * Reads the log a device may append to a reconcile frame (#861): a count, then that many updates
 * (varUint8Array each), in the order the device's document took them since its base.
 * An old device appends nothing; an old server never reads past `local`.
 * Throws when the appendix cannot be read or is over the cap.
 */
export function readReconcileLog(decoder: decoding.Decoder): Uint8Array[] {
  if (!decoding.hasContent(decoder)) return [];
  const count = decoding.readVarUint(decoder);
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
 * Whether the room has an entry: it carries structures, all of them are in the room's state vector,
 * and all its deletions are deleted there. An entry without structures (a pure text deletion) is
 * never counted. Its deletions are also deleted when the room replaced the text itself (full write,
 * guard repair), so they say nothing about whether the entry arrived (#1096).
 */
function roomHasEntry(known: Y.Snapshot, entry: Uint8Array): boolean {
  return Y.parseUpdateMeta(entry).to.size > 0 && Y.snapshotContainsUpdate(known, entry);
}

/**
 * The state both sides agree on: `base` plus the longest prefix of `log` the room already has.
 * The prefix ends before the first entry the room does not have: that one may be an edit the room
 * never saw, and it must not move the starting point. An entry that cannot be applied on the base
 * and the entries before it (open dependency) also ends the use of the log.
 */
export function baseWithLoggedEdits(room: Y.Doc, base: Uint8Array, log: readonly Uint8Array[]): Uint8Array {
  const known = Y.snapshot(room);
  let prefix = 0;
  while (prefix < log.length && roomHasEntry(known, log[prefix]!)) prefix++;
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
