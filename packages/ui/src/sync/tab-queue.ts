import type * as Y from "yjs";
import { docFromRecord, entryLockName, hasPendingChanges, hasQueuedEdits, noteKeyOf, tabEntryKey, type OfflineRecord, type OfflineStorage } from "./offline-queue";
import { SyncProvider } from "./SyncProvider";

/**
 * One offline queue per tab (#1580). Every tab writes only its own entry of a note; a session holds the
 * entry's Web Lock while it writes it. An entry whose lock is free belongs to a tab that closed (or left
 * the note): another tab takes it over, or delivers it to the server by itself.
 *
 * Without Web Locks nobody can tell which tab is alive; then the note keeps one shared entry as before.
 */

const TAB_ID_KEY = "bloommd-queue-tab";

type TabSession = Pick<Storage, "getItem" | "setItem">;

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Takes the lock of a tab id for as long as the page lives; false when another tab holds it. */
const holdTabId = (locks: LockManager, id: string): Promise<boolean> =>
  new Promise((resolve) => {
    void locks
      .request(`bloommd-tab:${id}`, { ifAvailable: true }, (lock) => {
        resolve(Boolean(lock));
        return lock ? new Promise<void>(() => undefined) : undefined;
      })
      .catch(() => resolve(false));
  });

/**
 * The id of this tab: kept in `sessionStorage`, so a reload finds its own entry again. A duplicated tab
 * inherits that value; the lock shows that it is taken, and it gets an id of its own.
 */
export async function claimTabId(locks: LockManager, session: TabSession | undefined, retryMs = 100): Promise<string> {
  let stored: string | null = null;
  try {
    stored = session?.getItem(TAB_ID_KEY) ?? null;
  } catch {
    stored = null;
  }
  // Right after a reload the lock of the page before can still be held for a moment.
  for (let attempt = 0; stored && attempt < 5; attempt += 1) {
    if (await holdTabId(locks, stored)) return stored;
    await pause(retryMs);
  }
  const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  await holdTabId(locks, id);
  try {
    session?.setItem(TAB_ID_KEY, id);
  } catch {
    // Without it a reload starts a new entry and takes over the old one.
  }
  return id;
}

let pageTabId: Promise<string> | null = null;

export function currentTabId(locks: LockManager): Promise<string> {
  let session: Storage | undefined;
  try {
    session = globalThis.sessionStorage;
  } catch {
    session = undefined;
  }
  pageTabId ??= claimTabId(locks, session);
  return pageTabId;
}

/**
 * Holds the entry as its writer. Call the result to let go. `null` at once while another tab delivers
 * the entry: opening a note must not wait for that.
 */
const holdEntry = (locks: LockManager, entry: string): Promise<(() => void) | null> =>
  new Promise((resolve) => {
    void locks
      .request(entryLockName(entry), { mode: "shared", ifAvailable: true }, (lock) => {
        if (!lock) return resolve(null);
        return new Promise<void>((release) => resolve(release));
      })
      .catch(() => resolve(() => undefined));
  });

/** Runs `task` only while no session writes the entry, and keeps others off it meanwhile. */
const whileClosed = (locks: LockManager, entry: string, task: () => Promise<boolean>): Promise<boolean> =>
  locks.request(entryLockName(entry), { ifAvailable: true }, (lock) => (lock ? task() : false)) as Promise<boolean>;

const warn = (what: string, error: unknown) => console.warn(`[bloommd] ${what}:`, { error: error instanceof Error ? error.name : "unknown" });

/**
 * The other entries of a note that hold queued edits, oldest first. The entry without a tab id (written
 * before #1580) is one of them. Entries of closed tabs that are fully delivered are removed on the way.
 */
async function otherEntries(storage: OfflineStorage, noteKey: string, own: string, locks: LockManager): Promise<{ key: string; record: OfflineRecord }[]> {
  const found: { key: string; record: OfflineRecord }[] = [];
  for (const key of (await storage.keys?.()) ?? []) {
    if (key === own || noteKeyOf(key) !== noteKey) continue;
    // One unreadable entry must not hide the others.
    try {
      const record = await storage.load(key);
      if (!record) continue;
      if (hasQueuedEdits(record)) found.push({ key, record });
      else if (key !== noteKey && record.base && !hasPendingChanges(record.state, record.base)) {
        await whileClosed(locks, key, () => storage.clearIfUnchanged(key, record));
      }
    } catch (error) {
      warn("A queue entry of another tab could not be read", error);
    }
  }
  return found.sort((a, b) => a.record.savedAt - b.record.savedAt);
}

/**
 * The entry this tab writes for a note. When it has nothing queued of its own, it takes over the oldest
 * entry of a closed tab, so that those edits are on screen again, also without a server. `release` lets
 * go of the hold once the session has taken its own.
 */
export async function openTabQueue(input: { storage: OfflineStorage; noteKey: string; tabId: string; locks: LockManager }): Promise<{ key: string; release: () => void }> {
  const { storage, noteKey, tabId, locks } = input;
  let key = tabEntryKey(noteKey, tabId);
  let release = await holdEntry(locks, key);
  if (!release) {
    // Another tab is delivering this entry: write a new one. The old one stays until the server has it.
    key = tabEntryKey(noteKey, `${tabId}-${Math.random().toString(36).slice(2, 10)}`);
    release = (await holdEntry(locks, key)) ?? (() => undefined);
  }
  try {
    // An own entry that cannot be read is not replaced: the failed load ends this.
    if (!hasQueuedEdits(await storage.load(key))) {
      for (const entry of await otherEntries(storage, noteKey, key, locks)) {
        if (await whileClosed(locks, entry.key, async () => (await storage.move?.(entry.key, key)) ?? false)) break;
      }
    }
  } catch (error) {
    warn("The queue of a closed tab could not be taken over", error);
  }
  return { key, release };
}

export type Delivery = "delivered" | "refused" | "failed";

/** What the server needs to be reached for one delivery. */
export interface DeliveryConnection {
  url: string;
  refreshUrl?: () => Promise<string>;
}

const DELIVERY_TIMEOUT_MS = 30_000;

/**
 * Whether the server takes edits over this connection. A ticket names the right; one that cannot be
 * read proves nothing. A room without tickets (local files) is always writable.
 */
function mayWrite(url: string): boolean {
  try {
    const ticket = new URL(url).searchParams.get("ticket");
    if (ticket === null) return true;
    const payload = ticket.split(".")[0]!.replace(/-/g, "+").replace(/_/g, "/");
    return (JSON.parse(atob(payload)) as { permission?: unknown }).permission === "write";
  } catch {
    return false;
  }
}

/** Sends one record through a session of its own, the way a reload of that tab would. Writes nothing. */
function send(key: string, record: OfflineRecord, doc: Y.Doc, connection: DeliveryConnection, device: string, storage: OfflineStorage, timeoutMs: number): Promise<Delivery> {
  const untouched: OfflineStorage = {
    load: (entry) => storage.load(entry),
    save: async () => undefined,
    saveIfContained: async () => true,
    clear: async () => undefined,
    clearIfUnchanged: async () => false,
  };
  return new Promise((resolve) => {
    let refused = false;
    let failed = false;
    const provider = new SyncProvider({
      url: connection.url,
      refreshUrl: connection.refreshUrl,
      doc,
      silent: true,
      lineageId: record.lineageId,
      offline: { key, storage: untouched, device, base: record.base, log: record.log, logGone: record.logGone },
      maxReconnectAttempts: 1,
      onFailure: (failure) => {
        failed = true;
        refused = failure.kind === "document-conflict";
      },
    });
    const started = Date.now();
    const timer = setInterval(() => {
      const delivered = provider.isSynced();
      if (!delivered && !failed && Date.now() - started < timeoutMs) return;
      clearInterval(timer);
      provider.forgetQueue();
      provider.destroy();
      resolve(delivered ? "delivered" : refused ? "refused" : "failed");
    }, 20);
    provider.connect();
  });
}

/**
 * Delivers the entries of closed tabs one by one over the offline merge of the server (#1580). An entry
 * is removed only after the server answered for it, only while it is unchanged, and only with the right
 * to write: a server answers a reader as well, but drops what the reader sends. A refused one stays;
 * the next tab that opens the note takes it over and is asked what to do.
 */
export async function deliverClosedTabs(input: {
  storage: OfflineStorage;
  noteKey: string;
  ownKey: string;
  locks: LockManager;
  device: string;
  connection: () => Promise<DeliveryConnection>;
  /**
   * Called before anything is awaited for the entry; the result adjusts the restored document to the
   * file that is open at that moment.
   */
  prepare?: () => (doc: Y.Doc) => void;
  /** Entries not to try again. */
  skip?: Set<string>;
  onRefused?: () => void;
  /** An entry was not sent, or not removed, because the right to write is not there. */
  onReadOnly?: () => void;
  isStale?: () => boolean;
  timeoutMs?: number;
}): Promise<void> {
  const { storage, noteKey, ownKey, locks, device, connection, prepare, skip, onRefused, onReadOnly, isStale, timeoutMs } = input;
  for (const { key } of await otherEntries(storage, noteKey, ownKey, locks)) {
    if (isStale?.()) return;
    if (skip?.has(key)) continue;
    try {
      await whileClosed(locks, key, async () => {
        const record = await storage.load(key);
        if (!hasQueuedEdits(record) || isStale?.()) return false;
        // Read now: while the connection is prepared, another note can be opened.
        const adjust = prepare?.();
        const target = await connection();
        if (isStale?.()) return false;
        const readOnly = () => {
          skip?.add(key);
          onReadOnly?.();
          return false;
        };
        if (!mayWrite(target.url)) return readOnly();
        const doc = docFromRecord(record);
        try {
          adjust?.(doc);
          const outcome = await send(key, record, doc, target, device, storage, timeoutMs ?? DELIVERY_TIMEOUT_MS);
          if (outcome === "delivered") {
            // The right can have been withdrawn since the ticket was issued: ask again before removing.
            if (new URL(target.url).searchParams.has("ticket") && !mayWrite((await connection()).url)) return readOnly();
            return storage.clearIfUnchanged(key, record);
          }
          if (outcome === "refused") {
            skip?.add(key);
            onRefused?.();
          }
          return false;
        } finally {
          doc.destroy();
        }
      });
    } catch (error) {
      warn("The queue of a closed tab could not be delivered", error);
    }
  }
}
