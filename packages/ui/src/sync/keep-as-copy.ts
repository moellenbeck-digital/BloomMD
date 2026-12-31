import { serializeToMarkdown, withNewDocumentId, yDocToDocument, type MindMapDocument, type MindMapNode } from "@bloommd/core/browser";
import { create } from "zustand";
import { useMindMapStore } from "../hooks/useMindMapStore";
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
  /** Creates a note and reads it back. */
  writeCopy: (markdown: string) => Promise<{ filename: string; stored: MindMapDocument }>;
  loadShared: () => Promise<MindMapDocument>;
  connect: (document: MindMapDocument) => Promise<void>;
  /** An input that is not in the note yet. */
  inputOpen: () => boolean;
}

export const useKeepCopyStore = create<{ running: boolean; filePath: string | null; outcome: KeepCopyOutcome | null }>(() => ({
  running: false,
  filePath: null,
  outcome: null,
}));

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
export function noteShape(document: MindMapDocument): { nodes: string; frontmatter: Record<string, string> } {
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
  return { nodes: stable(nodes), frontmatter };
}

/** The copy may say more (the server adds fields), never less. */
function holds(copy: MindMapDocument, source: MindMapDocument): boolean {
  const have = noteShape(copy);
  const want = noteShape(source);
  return have.nodes === want.nodes && Object.entries(want.frontmatter).every(([key, value]) => have.frontmatter[key] === value);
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

async function run(deps: KeepCopyDeps, copies: string[]): Promise<KeepCopyOutcome> {
  const store = useMindMapStore;
  const { yDoc, syncProvider: provider } = store.getState();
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
    if (!holds(written.stored, source)) throw new Abort("copy-differs");
    copied.push(written.stored);
  };

  let held = false;
  /** Writes the queue again, but never over something that is neither on screen nor in a copy. */
  const settle = async (): Promise<boolean> => {
    if (!held) return true;
    const record = await queue.storage.load(queue.key);
    if (record && !provider.covers(record.state) && !isCopied(attachOrphans(fromRecord(record)))) return false;
    held = false;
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
      // What the queue holds can differ from the screen; then it gets a copy of its own.
      if (record) await copy(fromRecord(record));
      const shared = await deps.loadShared().catch(() => {
        throw new Abort("load-failed");
      });
      if (changed()) continue;
      held = true;
      provider.holdQueue();
      const current = record ? await queue.storage.clearIfUnchanged(queue.key, record) : (await queue.storage.load(queue.key)) === null;
      // Nothing may be awaited between this check and the replacement: input made there would be lost.
      if (current && !changed()) {
        held = false;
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
  const released = await settle().catch(() => false);
  return { ok: false, failure: released ? failure : "queue-kept", copies };
}

/** Runs the way out once per queue, and not while the note is open in another tab. */
export async function keepAsCopy(deps: KeepCopyDeps): Promise<KeepCopyOutcome | null> {
  if (useKeepCopyStore.getState().running) return null;
  const { syncProvider, document } = useMindMapStore.getState();
  const key = syncProvider?.queue?.key;
  if (!key || !document) return null;
  useKeepCopyStore.setState({ running: true, filePath: document.filePath, outcome: null });
  const copies: string[] = [];
  let outcome: KeepCopyOutcome = { ok: false, failure: "copy-failed", copies };
  try {
    const locks = globalThis.navigator?.locks;
    if (!locks) outcome = await run(deps, copies);
    else {
      const action = `bloommd-keep-copy:${key}`;
      outcome = await locks.request(action, { ifAvailable: true }, async (lock): Promise<KeepCopyOutcome> => {
        if (!lock) return { ok: false, failure: "other-tab", copies };
        // A tab cannot take its own shared lock exclusively, so the other holders are looked up.
        const held = (await locks.query()).held ?? [];
        const own = held.find((entry) => entry.name === action)?.clientId;
        if (held.some((entry) => entry.name === queueLockName(key) && entry.clientId !== own)) return { ok: false, failure: "other-tab", copies };
        return run(deps, copies);
      });
    }
  } finally {
    useKeepCopyStore.setState({ running: false, outcome });
  }
  return outcome;
}
