import { serializeToMarkdown, withNewDocumentId, yDocToDocument, type MindMapDocument, type MindMapNode } from "@bloommd/core/browser";
import { useMindMapStore } from "../hooks/useMindMapStore";
import { useKeepCopyStore, type KeptQueue } from "./keep-copy-state";
import { docFromRecord, queueLockName, type OfflineRecord } from "./offline-queue";

/**
 * The manual way out of a session that ends in `document-conflict` (#1378): what this device holds
 * becomes a note of its own, then the shared note replaces it. The shared note is never written, and
 * the queue is only dropped once a copy of it was read back.
 */

export type KeepCopyFailure =
  /** The note is open in another tab. */
  | "other-tab"
  | "copy-failed"
  /** A copy was created but could not be read back. */
  | "copy-unread"
  /** A copy reads back differently from what it was made of. */
  | "copy-differs"
  | "load-failed"
  /** Typed during the action, an input still open, or the note was left. */
  | "changed"
  /** Another tab changed the queue and its copy failed: the queue stays as it is. */
  | "queue-kept";

export interface KeepCopyOutcome {
  ok: boolean;
  failure?: KeepCopyFailure;
  /** File names of the copies made, the version on screen first. */
  copies: string[];
}

export interface KeepCopyDeps {
  /** Creates a note and reads it back; `stored` is null if only the reading failed. */
  writeCopy: (markdown: string) => Promise<{ filename: string; stored: MindMapDocument | null }>;
  loadShared: () => Promise<MindMapDocument>;
  connect: (document: MindMapDocument) => Promise<void>;
  /** An input that is not in the note yet. */
  inputOpen: () => boolean;
  /** How long `loadShared` may take before the action gives up; default `REQUEST_TIMEOUT_MS`. */
  timeoutMs?: number;
}

/** A request without an answer would keep saving and leaving the note locked (#1564). */
const REQUEST_TIMEOUT_MS = 30_000;

/** Gives up after `ms`. */
function within<T>(request: Promise<T>, ms = REQUEST_TIMEOUT_MS): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("REQUEST_TIMEOUT")), ms);
  });
  return Promise.race([request, timeout]).finally(() => clearTimeout(timer));
}

/**
 * Writes a copy and reads it back, each request with its own limit (#1564): a read-back without an
 * answer still names the copy that was made (`stored: null`). A write that arrives after its limit is
 * one file too many, never one too few. What `KeepCopyDeps.writeCopy` is to be built with.
 */
export async function writeAndReadBack(
  write: () => Promise<string>,
  read: (filename: string) => Promise<MindMapDocument>,
  timeoutMs?: number,
): Promise<{ filename: string; stored: MindMapDocument | null }> {
  const filename = await within(write(), timeoutMs);
  return { filename, stored: await within(read(filename), timeoutMs).catch(() => null) };
}

export { useKeepCopyStore };

/** Whether the open note holds input that is stored nowhere: not in the note, its queue or a copy. */
export function hasUnstoredInput(kept: KeptQueue | null, state: { yDoc: unknown; editRevision: number; savedRevision: number }): boolean {
  return kept !== null && kept.yDoc === state.yDoc && state.editRevision > Math.max(kept.copiedRevision, state.savedRevision);
}

/** `true` if the note may be left without a save: its queue is on hold, and what is on screen is in a copy. */
export function keptQueueLeave(): "safe" | "unstored" | null {
  const { kept } = useKeepCopyStore.getState();
  const state = useMindMapStore.getState();
  if (!kept || kept.yDoc !== state.yDoc) return null;
  return hasUnstoredInput(kept, state) ? "unstored" : "safe";
}

/** The writer only walks the tree: a node that is in no list of children would be left out. */
function attachOrphans(document: MindMapDocument): MindMapDocument {
  const nodes = new Map([...document.nodes].map(([id, node]) => [id, { ...node, children: [...node.children] }]));
  const reached = new Set<string>();
  const walk = (id: string) => {
    const node = nodes.get(id);
    if (!node || reached.has(id)) return;
    reached.add(id);
    node.children.forEach(walk);
  };
  walk(document.rootId);
  for (const node of nodes.values()) if (node.parentId === null) walk(node.id);
  const root = nodes.get(document.rootId);
  if (!root) return document;
  // Topmost first: what hangs below an orphan comes along with it.
  const lost = () => [...nodes.values()].filter((node) => !reached.has(node.id));
  for (let left = lost(); left.length > 0; left = lost()) {
    const node = left.find((candidate) => !left.some((other) => other.id === candidate.parentId)) ?? left[0]!;
    node.parentId = root.id;
    node.level = Math.min(root.level + 1, 6);
    root.children.push(node.id);
    walk(node.id);
  }
  return { ...document, nodes };
}

const stable = (value: unknown): string =>
  JSON.stringify(value, (_key, entry: unknown) =>
    entry && typeof entry === "object" && !Array.isArray(entry)
      ? Object.fromEntries(Object.entries(entry as Record<string, unknown>).filter(([, item]) => item !== undefined).sort(([a], [b]) => a.localeCompare(b)))
      : entry,
  );

/** What a note says, without its node ids: nodes by their place in the tree, relation targets the same way. */
export function noteShape(document: MindMapDocument): { preamble: string; nodes: string; frontmatter: Record<string, string> } {
  const order: { node: MindMapNode; depth: number }[] = [];
  const places = new Map<string, number>();
  const walk = (id: string, depth: number) => {
    const node = document.nodes.get(id);
    if (!node || places.has(id)) return;
    places.set(id, order.length);
    order.push({ node, depth });
    node.children.forEach((child) => walk(child, depth + 1));
  };
  walk(document.rootId, 0);
  for (const node of document.nodes.values()) if (node.parentId === null) walk(node.id, 0);
  const nodes = order.map(({ node, depth }) => {
    const { relations, ...metadata } = node.metadata ?? {};
    return [
      depth,
      node.title.trim(),
      node.content.trim(),
      metadata,
      (relations ?? []).map((relation) => ({ ...relation, target: places.has(relation.target) ? `#${places.get(relation.target)}` : relation.target })),
    ];
  });
  // `id` and `updated` differ by design; which branches are folded is view state.
  const { id: _id, updated: _updated, layout, ...rest } = document.frontmatter;
  const { collapsed: _collapsed, ...otherLayout } = layout ?? {};
  const frontmatter = Object.fromEntries(
    Object.entries({ ...rest, ...(Object.keys(otherLayout).length ? { layout: otherLayout } : {}) })
      .filter(([, value]) => value !== undefined)
      .map(([key, value]) => [key, stable(value)]),
  );
  return { preamble: document.preamble?.trim() ?? "", nodes: stable(nodes), frontmatter };
}

/** The copy may say more (the server adds fields), never less. */
function holds(copy: MindMapDocument, source: MindMapDocument): boolean {
  const have = noteShape(copy);
  const want = noteShape(source);
  return have.preamble === want.preamble && have.nodes === want.nodes && Object.entries(want.frontmatter).every(([key, value]) => have.frontmatter[key] === value);
}

function fromRecord(record: OfflineRecord): MindMapDocument {
  const doc = docFromRecord(record);
  try {
    return yDocToDocument(doc);
  } finally {
    doc.destroy();
  }
}

class Abort {
  constructor(readonly failure: KeepCopyFailure) {}
}

async function run(deps: KeepCopyDeps, copies: string[], yDoc: unknown): Promise<KeepCopyOutcome> {
  const store = useMindMapStore;
  const provider = store.getState().yDoc === yDoc ? store.getState().syncProvider : null;
  const queue = provider?.queue;
  if (!provider || !queue) return { ok: false, failure: "changed", copies };
  const sameNote = () => store.getState().yDoc === yDoc && store.getState().syncProvider === provider;

  const copied: MindMapDocument[] = [];
  const isCopied = (source: MindMapDocument) => copied.some((copy) => holds(copy, source));
  const copy = async (document: MindMapDocument) => {
    const source = attachOrphans(document);
    if (isCopied(source)) return;
    const written = await deps.writeCopy(withNewDocumentId(serializeToMarkdown(source))).catch(() => {
      throw new Abort("copy-failed");
    });
    copies.push(written.filename);
    if (!written.stored) throw new Abort("copy-unread");
    if (!holds(written.stored, source)) throw new Abort("copy-differs");
    copied.push(written.stored);
  };

  // An earlier run may have left the queue on hold; then this one releases it too.
  const before = useKeepCopyStore.getState().kept;
  let held = before?.yDoc === yDoc;
  let copiedRevision = held ? before!.copiedRevision : -1;
  /** Writes the queue again, but never over something that is neither on screen nor in a copy. */
  const settle = async (): Promise<boolean> => {
    if (!held) return true;
    const record = await queue.storage.load(queue.key);
    if (record && !provider.covers(record.state) && !isCopied(attachOrphans(fromRecord(record)))) return false;
    held = false;
    useKeepCopyStore.setState({ kept: null });
    provider.releaseQueue();
    return true;
  };

  let failure: KeepCopyFailure = "changed";
  try {
    // Once more when something moved meanwhile; then give up.
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const screen = store.getState().document;
      if (!sameNote() || !screen) break;
      const revision = store.getState().editRevision;
      const changed = () => !sameNote() || store.getState().editRevision !== revision || deps.inputOpen();
      const record = await queue.storage.load(queue.key);
      await copy(screen);
      copiedRevision = revision;
      // What the queue holds can differ from the screen; then it gets a copy of its own.
      if (record) await copy(fromRecord(record));
      const shared = await within(deps.loadShared(), deps.timeoutMs).catch(() => {
        throw new Abort("load-failed");
      });
      if (changed()) continue;
      held = true;
      provider.holdQueue();
      const current = record ? await queue.storage.clearIfUnchanged(queue.key, record) : (await queue.storage.load(queue.key)) === null;
      // Nothing may be awaited between this check and the replacement: input made there would be lost.
      if (current && !changed()) {
        held = false;
        useKeepCopyStore.setState({ kept: null });
        store.getState().replaceStuckSession(shared);
        // The note is replaced and safe in its copy; a failed join is retried like a first one.
        await deps.connect(shared).catch((error: unknown) => console.warn("[BloomMD] Joining the shared note again failed:", error));
        return { ok: true, copies };
      }
      await settle();
    }
  } catch (error) {
    failure = error instanceof Abort ? error.failure : "copy-failed";
    if (!(error instanceof Abort)) console.warn("[BloomMD] Keeping a copy failed:", { error: error instanceof Error ? error.name : "unknown" });
  }
  if (await settle().catch(() => false)) return { ok: false, failure, copies };
  // The queue stays on hold, so what was typed since the last copy gets one now. Without it the page warns.
  const screen = store.getState().document;
  const revision = store.getState().editRevision;
  if (sameNote() && screen && revision > copiedRevision) {
    try {
      await copy(screen);
      copiedRevision = revision;
    } catch (error) {
      console.warn("[BloomMD] Keeping a copy failed:", { error: error instanceof Abort ? error.failure : "unknown" });
    }
  }
  useKeepCopyStore.setState({ kept: { yDoc, copiedRevision } });
  return { ok: false, failure: "queue-kept", copies };
}

/**
 * Before the queue is dropped for a stored version (#1564): input in it that the open session never
 * had (another tab wrote it) and that neither the screen nor that version holds becomes a note of its
 * own. The record is removed only while unchanged, and the session stops writing it. `ok: false`:
 * nothing may be dropped. Either the copy failed or `typed`: input arrived meanwhile. With `foreign`
 * the record of the other tab stays queued and this session stays off it. `copies` names every file made.
 */
export async function keepQueuedElsewhere(
  stored: MindMapDocument,
  writeCopy: KeepCopyDeps["writeCopy"],
): Promise<{ ok: boolean; copies: string[]; typed?: boolean; foreign?: boolean }> {
  const copies: string[] = [];
  let typed = false;
  let foreign = false;
  const { yDoc, editRevision } = useMindMapStore.getState();
  const provider = useMindMapStore.getState().sessionToDrop();
  const queue = provider?.queue;
  if (!provider || !queue) return { ok: true, copies };
  // Held first: the next write of this session would replace what the other tab queued.
  const first = provider.holdQueue();
  const moved = () => useMindMapStore.getState().yDoc !== yDoc || useMindMapStore.getState().editRevision !== editRevision;
  const copied: MindMapDocument[] = [stored];
  try {
    // Once more when the other tab wrote again meanwhile; then give up.
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const record = await queue.storage.load(queue.key);
      if (record && !provider.covers(record.state)) {
        foreign = true;
        const source = attachOrphans(fromRecord(record));
        const screen = useMindMapStore.getState().document;
        if (![...copied, ...(screen ? [screen] : [])].some((copy) => holds(copy, source))) {
          const written = await writeCopy(withNewDocumentId(serializeToMarkdown(source)));
          copies.push(written.filename);
          if (!written.stored || !holds(written.stored, source)) break;
          copied.push(written.stored);
        }
      }
      // Typed while the copy was made: the screen is not to be replaced now.
      if (moved()) {
        typed = true;
        // Writing the queue again would replace what the other tab queued: then it stays on hold.
        if (first && !foreign) {
          provider.releaseQueue();
          return { ok: false, copies, typed };
        }
        break;
      }
      if (record && !(await queue.storage.clearIfUnchanged(queue.key, record))) continue;
      provider.forgetQueue();
      if (useKeepCopyStore.getState().kept?.yDoc === yDoc) useKeepCopyStore.setState({ kept: null });
      // The banner still asks to close the other tab: that is settled now.
      if (useKeepCopyStore.getState().outcome?.failure === "queue-kept") useKeepCopyStore.setState({ outcome: null });
      return { ok: true, copies };
    }
  } catch (error) {
    console.warn("[BloomMD] Keeping the queued version of another tab failed:", { error: error instanceof Error ? error.name : "unknown" });
  }
  // The queue stays on hold, so the page has to warn about input that is stored nowhere.
  if (yDoc && useKeepCopyStore.getState().kept?.yDoc !== yDoc) {
    useKeepCopyStore.setState({ kept: { yDoc, copiedRevision: useMindMapStore.getState().savedRevision } });
  }
  return { ok: false, copies, typed, foreign };
}

/**
 * Runs the way out once per queue, and not while the note is open in another tab. `inOrder` puts it
 * behind the page's saves; the button is locked before that, with the click.
 */
export async function keepAsCopy(
  deps: KeepCopyDeps,
  inOrder: <T>(task: () => Promise<T>) => Promise<T> = (task) => task(),
): Promise<KeepCopyOutcome | null> {
  if (useKeepCopyStore.getState().running) return null;
  const { syncProvider, document, yDoc } = useMindMapStore.getState();
  // The note's key, not the entry of this tab: the other tabs of the note are what is asked about.
  const key = syncProvider?.queue?.lockKey;
  if (!key || !document) return null;
  useKeepCopyStore.setState({ running: true, filePath: document.filePath, outcome: null });
  const copies: string[] = [];
  let outcome: KeepCopyOutcome = { ok: false, failure: "copy-failed", copies };
  try {
    outcome = await inOrder(async () => {
      const locks = globalThis.navigator?.locks;
      if (!locks) return run(deps, copies, yDoc);
      const action = `bloommd-keep-copy:${key}`;
      return locks.request(action, { ifAvailable: true }, async (lock): Promise<KeepCopyOutcome> => {
        if (!lock) return { ok: false, failure: "other-tab", copies };
        // A tab cannot take its own shared lock exclusively, so the other holders are looked up.
        const held = (await locks.query()).held ?? [];
        const own = held.find((entry) => entry.name === action)?.clientId;
        if (held.some((entry) => entry.name === queueLockName(key) && entry.clientId !== own)) return { ok: false, failure: "other-tab", copies };
        return run(deps, copies, yDoc);
      });
    });
  } finally {
    useKeepCopyStore.setState({ running: false, outcome });
  }
  return outcome;
}
