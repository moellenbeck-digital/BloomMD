import * as Y from "yjs";
import { MAX_RECONCILE_LOG_BYTES, MAX_RECONCILE_LOG_ENTRIES } from "./types";

/**
 * Local queue for offline edits (#261).
 *
 * The queue is the document itself: every Yjs update of a shared document is persisted locally
 * (the full state, documents are small), together with `base` — the state both sides last agreed
 * on while connected. Whatever the local state has beyond `base` is the queue; it survives a reload
 * and is handed to the server at the next connect, which merges it (rule A, see
 * `@bloommd/core/offline-conflict`). Sending it again is harmless: the server recognises what it
 * already has.
 */

export interface OfflineRecord {
  /** Full Yjs state of the local document. */
  state: Uint8Array;
  /** Full Yjs state at the last point both sides agreed on; null before the first sync. */
  base: Uint8Array | null;
  savedAt: number;
  /**
   * The name of the room history the state was built from (#861), when it came from the room. Absent
   * for a state built on this device. Sent to the server, which compares it with its own.
   */
  lineageId?: string;
  /**
   * The change log (#1099): every update of the document since `base`, own and received, in order.
   * Stored in the same record as `base`, so a reload keeps both. Absent in a record from before the
   * log and for a device without `lineageId`.
   */
  log?: Uint8Array[];
  /** The log went over its cap and was dropped; it stays dropped until `base` moves. */
  logGone?: true;
  /** The file revision of the last save over the API while this queue existed (#1251). Gone once `base` moves. */
  savedRevision?: string;
}

export interface OfflineStorage {
  load(key: string): Promise<OfflineRecord | null>;
  save(key: string, record: OfflineRecord): Promise<void>;
  /**
   * Stores `record`. Where the stored one holds queued edits `record` does not contain (another tab),
   * both are put together (#1580). False only when they cannot be: the stored one stays then, and the
   * caller has to say so (#1564). Safe to call while the page is closing: see the IndexedDB storage.
   */
  saveIfContained(key: string, record: OfflineRecord): Promise<boolean>;
  clear(key: string): Promise<void>;
  /** Drops the record only while it is still `record`: false when it changed or is gone (#1378). */
  clearIfUnchanged(key: string, record: OfflineRecord): Promise<boolean>;
  /** The keys of all stored records; absent where a storage cannot list them. */
  keys?(): Promise<string[]>;
}

const sameBytes = (a: ArrayBuffer | Uint8Array | null | undefined, b: Uint8Array | null): boolean => {
  if (!a || !b) return !a && !b;
  const bytes = new Uint8Array(a);
  return bytes.length === b.length && bytes.every((value, index) => value === b[index]);
};

const sameRecord = (stored: OfflineRecord | undefined, record: OfflineRecord): boolean =>
  Boolean(stored) && stored!.savedAt === record.savedAt && sameBytes(stored!.state, record.state) && sameBytes(stored!.base, record.base);

function docFromState(state: Uint8Array): Y.Doc {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, state);
  return doc;
}

/** True when the local state contains edits the base does not — i.e. there is something to deliver. */
export function hasPendingChanges(state: Uint8Array, base: Uint8Array | null): boolean {
  if (!base) return false;
  const current = docFromState(state);
  const agreed = docFromState(base);
  const differs = !Y.equalSnapshots(Y.snapshot(current), Y.snapshot(agreed));
  current.destroy();
  agreed.destroy();
  return differs;
}

/** True when `state` has nothing, neither text nor deletion, that `other` does not have. */
export function isContainedIn(state: Uint8Array, other: Uint8Array): boolean {
  const doc = docFromState(other);
  const before = Y.snapshot(doc);
  Y.applyUpdate(doc, state);
  return Y.equalSnapshots(before, Y.snapshot(doc));
}

/** A persisted record is worth restoring over a freshly loaded document only when it holds queued edits. */
export function hasQueuedEdits(record: OfflineRecord | null): record is OfflineRecord & { base: Uint8Array } {
  return Boolean(record && record.base && hasPendingChanges(record.state, record.base));
}

/** Queued edits of another session that writing `record` over them would lose (#1564). */
const holdsForeignEdits = (stored: OfflineRecord | null, record: OfflineRecord): boolean =>
  hasQueuedEdits(stored) && !isContainedIn(stored.state, record.state);

/**
 * The log of two records put together (#1580): the one on the older base first, then what the other
 * adds. Whatever cannot be told in full is dropped, as the provider does when a log goes over its cap.
 */
function mergedLog(older: OfflineRecord, newer: OfflineRecord): Pick<OfflineRecord, "log" | "logGone"> {
  if (older.lineageId === undefined) return {};
  if (older.logGone || newer.logGone || !older.log || !newer.log) return { logGone: true };
  const log = [...older.log];
  for (const entry of newer.log) if (!log.some((known) => sameBytes(known, entry))) log.push(entry);
  const bytes = log.reduce((sum, entry) => sum + entry.length, 0);
  return bytes > MAX_RECONCILE_LOG_BYTES || log.length > MAX_RECONCILE_LOG_ENTRIES ? { logGone: true } : { log };
}

/**
 * Puts the queues of two sessions of one note together (#1580): the edits of both, on the older of
 * the two bases. Null when they do not share a history (another `lineageId`, a base that is not an
 * ancestor of the other, none at all): then nothing is merged and the caller must say so.
 * `stored` is what was written first, `record` what is written now.
 */
export function mergeRecords(stored: OfflineRecord, record: OfflineRecord): OfflineRecord | null {
  if (!stored.base || !record.base || stored.lineageId !== record.lineageId) return null;
  let older: OfflineRecord;
  let newer: OfflineRecord;
  if (isContainedIn(stored.base, record.base)) [older, newer] = [stored, record];
  else if (isContainedIn(record.base, stored.base)) [older, newer] = [record, stored];
  else return null;
  return {
    state: Y.mergeUpdates([stored.state, record.state]),
    base: older.base,
    savedAt: Math.max(stored.savedAt, record.savedAt),
    ...(record.lineageId !== undefined ? { lineageId: record.lineageId } : {}),
    ...mergedLog(older, newer),
    ...(stored.savedRevision !== undefined && stored.savedRevision === record.savedRevision ? { savedRevision: record.savedRevision } : {}),
  };
}

/**
 * What writing `record` over `stored` leaves (#1580): `record` itself, both put together when `stored`
 * holds queued edits of another session, or null when those cannot be put together.
 */
function settled(stored: OfflineRecord | null, record: OfflineRecord): OfflineRecord | null {
  return holdsForeignEdits(stored, record) ? mergeRecords(stored!, record) : record;
}

/** Rebuilds the local document from a record. The returned doc has a fresh client id. */
export function docFromRecord(record: OfflineRecord): Y.Doc {
  return docFromState(record.state);
}

export function createMemoryOfflineStorage(): OfflineStorage & { records: Map<string, OfflineRecord> } {
  const records = new Map<string, OfflineRecord>();
  return {
    records,
    async load(key) {
      return records.get(key) ?? null;
    },
    async save(key, record) {
      records.set(key, { ...record });
    },
    async saveIfContained(key, record) {
      const merged = settled(records.get(key) ?? null, record);
      if (!merged) return false;
      records.set(key, { ...merged });
      return true;
    },
    async clear(key) {
      records.delete(key);
    },
    async clearIfUnchanged(key, record) {
      if (!sameRecord(records.get(key), record)) return false;
      records.delete(key);
      return true;
    },
    async keys() {
      return [...records.keys()];
    },
  };
}

const DB_NAME = "bloommd-offline";
const STORE_NAME = "documents";

/**
 * Where a conditional write waits until it is compared with the stored record: one entry per write,
 * beside the record of `key`.
 */
const PENDING = "\u0000pending\u0000";
const keyOfEntry = (entry: string): string => entry.split(PENDING)[0]!;

const storedRecord = (value: OfflineRecord | undefined): OfflineRecord | null =>
  value?.state
    ? {
        state: new Uint8Array(value.state),
        base: value.base ? new Uint8Array(value.base) : null,
        savedAt: value.savedAt,
        ...(typeof value.lineageId === "string" ? { lineageId: value.lineageId } : {}),
        ...restoredLog(value),
        ...(typeof value.savedRevision === "string" ? { savedRevision: value.savedRevision } : {}),
      }
    : null;

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

/** IndexedDB storage; null where the browser offers none (SSR, tests, some private modes). */
export function createIndexedDbOfflineStorage(factory: IDBFactory | undefined = globalThis.indexedDB): OfflineStorage | null {
  if (!factory) return null;
  let database: Promise<IDBDatabase> | null = null;
  const open = () => {
    database ??= new Promise<IDBDatabase>((resolve, reject) => {
      const opening = factory.open(DB_NAME, 1);
      opening.onupgradeneeded = () => {
        opening.result.createObjectStore(STORE_NAME);
      };
      opening.onsuccess = () => resolve(opening.result);
      opening.onerror = () => reject(opening.error);
      opening.onblocked = () => reject(new Error("OFFLINE_STORAGE_BLOCKED"));
    }).catch((error) => {
      database = null;
      throw error;
    });
    return database;
  };
  const store = async (mode: IDBTransactionMode) => (await open()).transaction(STORE_NAME, mode).objectStore(STORE_NAME);

  /**
   * A closing page only gets through what it asked for without waiting for an answer: the request has
   * to be committed by hand, or it is dropped with the page (#1564).
   */
  const write = (database: IDBDatabase, value: unknown, key: string): Promise<void> => {
    const documents = database.transaction(STORE_NAME, "readwrite").objectStore(STORE_NAME);
    const written = request(documents.put(value, key)).then(() => undefined);
    documents.transaction?.commit?.();
    return written;
  };

  /**
   * Moves the waiting writes of `key` to its record, oldest first, the one asked for (`own`) last.
   * A write that holds edits the record has not is put together with it (#1580); one that cannot be is
   * dropped and reported: false for `own`, a warning for another tab's. Read and write in one
   * transaction: no other tab can write in between. A write that cannot be read stays where it is
   * and holds up nothing else (#1564).
   */
  const settle = (database: IDBDatabase, key: string, own?: { entry: string; record: OfflineRecord }): Promise<boolean> => {
    const documents = database.transaction(STORE_NAME, "readwrite").objectStore(STORE_NAME);
    return new Promise<boolean>((resolve, reject) => {
      let kept = true;
      let failure: unknown;
      const listing = documents.getAllKeys();
      listing.onsuccess = () => {
        // Oldest first by what the entries say, `own` after all of them: the clock of a tab can jump
        // back, and what another tab left there was asked for before `own` in any case.
        const entries = (listing.result as string[])
          .filter((entry) => entry !== key && keyOfEntry(entry) === key)
          .sort((a, b) => (a === own?.entry ? 1 : b === own?.entry ? -1 : a < b ? -1 : 1));
        const stored = documents.get(key);
        const waiting = entries.map((entry) => ({ entry, reading: documents.get(entry) }));
        // Answers come in the order asked for: with this one, all of the above are there.
        const last = documents.get(key);
        last.onsuccess = () => {
          let current = storedRecord(stored.result as OfflineRecord | undefined);
          let ownSeen = false;
          for (const { entry, reading } of waiting) {
            const value = reading.result as OfflineRecord | undefined;
            const isOwn = entry === own?.entry;
            ownSeen ||= isOwn;
            try {
              const record = storedRecord(value);
              if (!record) continue;
              const next = settled(current, record);
              if (next) {
                documents.put(next, key);
                current = next;
              } else if (isOwn) kept = false;
              else console.warn("[bloommd] A waiting offline write of another tab could not be merged:", { category: "offline-merge-refused" });
              documents.delete(entry);
            } catch (error) {
              if (isOwn) failure = error;
              else console.warn("[bloommd] A waiting offline write could not be settled:", { error: error instanceof Error ? error.name : "unknown" });
            }
          }
          // Gone: another tab has settled it already. The record says what came of it: the input is
          // kept when the record contains it, or when there was nothing queued for it to replace.
          if (own && !ownSeen) {
            try {
              kept = !hasQueuedEdits(current) || isContainedIn(own.record.state, current!.state);
            } catch (error) {
              failure = error;
            }
          }
        };
      };
      documents.transaction.oncomplete = () => (failure ? reject(failure) : resolve(kept));
      documents.transaction.onabort = () => reject(documents.transaction.error);
    });
  };

  /** Writes a closing page left waiting. A failure leaves them waiting and never blocks the caller. */
  const settleLeftovers = async (key: string): Promise<void> => {
    const entries = (await request((await store("readonly")).getAllKeys())) as string[];
    if (!entries.some((entry) => entry !== key && keyOfEntry(entry) === key)) return;
    await settle(await open(), key).catch((error: unknown) => {
      console.warn("[bloommd] Waiting offline writes could not be settled:", { error: error instanceof Error ? error.name : "unknown" });
    });
  };

  let writes = 0;
  let stamp = 0;

  return {
    async load(key) {
      await settleLeftovers(key);
      return storedRecord((await request((await store("readonly")).get(key))) as OfflineRecord | undefined);
    },
    async save(key, record) {
      await write(await open(), record, key);
    },
    async saveIfContained(key, record) {
      const database = await open();
      // Sorts by time, and no two sessions share an entry. The time of one session never goes back, so
      // its own writes stay in the order they were made, whatever the clock does.
      stamp = Math.max(Date.now(), stamp + 1);
      const entry = `${key}${PENDING}${stamp.toString().padStart(15, "0")}-${String(++writes).padStart(6, "0")}-${Math.random().toString(36).slice(2, 8)}`;
      // Both transactions are asked for before anything is awaited, so whatever reads next sees the
      // outcome. A closing page gets the first one through; `load` settles it later.
      const [, kept] = await Promise.all([write(database, record, entry), settle(database, key, { entry, record })]);
      return kept;
    },
    async clear(key) {
      // The waiting writes go with the record, unread: none may bring it back.
      const documents = await store("readwrite");
      return new Promise<void>((resolve, reject) => {
        const listing = documents.getAllKeys();
        listing.onsuccess = () => {
          for (const entry of listing.result as string[]) if (keyOfEntry(entry) === key) documents.delete(entry);
        };
        documents.transaction.oncomplete = () => resolve();
        documents.transaction.onabort = () => reject(documents.transaction.error);
      });
    },
    async clearIfUnchanged(key, record) {
      await settleLeftovers(key);
      // Read and delete in one transaction: no other tab can write in between.
      const documents = await store("readwrite");
      return new Promise<boolean>((resolve, reject) => {
        let dropped = false;
        const reading = documents.get(key);
        reading.onsuccess = () => {
          if (!sameRecord(reading.result as OfflineRecord | undefined, record)) return;
          documents.delete(key);
          dropped = true;
        };
        documents.transaction.oncomplete = () => resolve(dropped);
        documents.transaction.onabort = () => reject(documents.transaction.error);
      });
    },
    async keys() {
      const entries = (await request((await store("readonly")).getAllKeys())) as string[];
      return [...new Set(entries.map(keyOfEntry))];
    },
  };
}

const DEVICE_STORAGE_KEY = "bloommd-device-label";

/** The log of a stored record. A record from before the log has none; a damaged one counts as dropped. */
function restoredLog(value: OfflineRecord): Pick<OfflineRecord, "log" | "logGone"> {
  if (value.log === undefined && value.logGone === undefined) return {};
  if (value.logGone === true) return { logGone: true };
  const entries: unknown = value.log;
  if (!Array.isArray(entries) || !entries.every((entry) => entry instanceof Uint8Array || entry instanceof ArrayBuffer)) return { logGone: true };
  return { log: entries.map((entry: Uint8Array | ArrayBuffer) => new Uint8Array(entry)) };
}

/**
 * The label of this browser/device as shown in conflict copies. A person may set it with
 * `localStorage["bloommd-device-label"]`; otherwise a short stable one is generated.
 */
export function resolveDeviceLabel(storage: Pick<Storage, "getItem" | "setItem"> | undefined = globalThis.localStorage): string {
  try {
    const stored = storage?.getItem(DEVICE_STORAGE_KEY)?.trim();
    if (stored) return stored;
    const generated = `Gerät ${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
    storage?.setItem(DEVICE_STORAGE_KEY, generated);
    return generated;
  } catch {
    return "Gerät";
  }
}

/** Web Lock every open session of a queue shares (#1378). */
export const queueLockName = (key: string): string => `bloommd-queue:${key}`;

/** Key of a document's record: the same file in another workspace must not share a queue. */
export function offlineKey(parts: { workspaceId?: string | null; documentId?: string | null; filename: string }): string {
  return `${parts.workspaceId ?? "local"}:${parts.documentId ?? parts.filename}`;
}
