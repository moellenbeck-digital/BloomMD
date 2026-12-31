import * as Y from "yjs";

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

  return {
    async load(key) {
      const value = (await request((await store("readonly")).get(key))) as OfflineRecord | undefined;
      if (!value?.state) return null;
      return {
        state: new Uint8Array(value.state),
        base: value.base ? new Uint8Array(value.base) : null,
        savedAt: value.savedAt,
        ...(typeof value.lineageId === "string" ? { lineageId: value.lineageId } : {}),
        ...restoredLog(value),
        ...(typeof value.savedRevision === "string" ? { savedRevision: value.savedRevision } : {}),
      };
    },
    async save(key, record) {
      await request((await store("readwrite")).put(record, key));
    },
    async clear(key) {
      await request((await store("readwrite")).delete(key));
    },
    async clearIfUnchanged(key, record) {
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
      return (await request((await store("readonly")).getAllKeys())) as string[];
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
