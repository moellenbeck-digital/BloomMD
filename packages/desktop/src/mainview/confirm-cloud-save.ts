import type { MindMapDocument } from "@bloommd/core/browser";
import { documentContentKey } from "./document-content";

/** A connected socket is not a persistence acknowledgement. Read the durable document back. */
export async function confirmCloudSave(
  snapshot: MindMapDocument,
  read: () => Promise<MindMapDocument>,
  isConnected: () => boolean,
  timeoutMs = 8000,
  latest?: () => MindMapDocument,
): Promise<MindMapDocument> {
  const expected = documentContentKey(snapshot);
  const deadline = Date.now() + timeoutMs;
  do {
    if (!isConnected()) throw new Error("SYNC_SAVE_UNCONFIRMED");
    const saved = await read();
    const persisted = documentContentKey(saved);
    // The server may already have saved edits newer than this writer's initial snapshot.
    if (persisted === expected || (latest && persisted === documentContentKey(latest()))) return saved;
    if (Date.now() >= deadline) break;
    await new Promise((resolve) => setTimeout(resolve, 250));
  } while (Date.now() < deadline);
  throw new Error("SYNC_SAVE_UNCONFIRMED");
}
