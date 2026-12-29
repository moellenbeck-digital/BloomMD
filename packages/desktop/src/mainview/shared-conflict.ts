import { hashSharedDocumentMarkdown, type SharedDocumentMirror } from "@bloommd/core/browser";
import type { DesktopSharedMirror } from "./shared-mirror-file";

interface SharedConflict {
  mirror: Pick<SharedDocumentMirror, "resolveConflictUsingLocalMarkdown" | "getBinding"> & {
    resolveConflictUsingRemoteMarkdown: DesktopSharedMirror["resolveConflictUsingRemoteMarkdown"];
  };
  readFile: () => Promise<string>;
  /** The room as it is now; `null` if it cannot be told. */
  readRoom: () => Promise<string | null>;
  saveCopy: (markdown: string) => Promise<void>;
  /** Fingerprint of the room when the person was asked. */
  seenRoom: string | null;
}

export type SharedConflictOutcome = { kind: "resolved" } | { kind: "room-changed"; room: string };

/**
 * The choice of a shared note's conflict (#1285). The version not chosen is kept as a copy. "Local"
 * replaces the room, so it only does so while the room is the one the person was asked about.
 */
export async function resolveSharedConflict(source: "local" | "cloud", conflict: SharedConflict): Promise<SharedConflictOutcome> {
  const { mirror, readFile, readRoom, saveCopy, seenRoom } = conflict;
  const room = await readRoom();
  if (room === null) throw new Error("SHARED_DOCUMENT_CONFLICT_OFFLINE");
  const hash = hashSharedDocumentMarkdown(room);
  if (source === "local" && hash !== seenRoom) return { kind: "room-changed", room: hash };
  const file = await readFile();
  if (hashSharedDocumentMarkdown(file) !== hash) await saveCopy(source === "local" ? room : file);
  if (source === "local") {
    // Right before writing: the copy took time, others may have typed.
    const now = await readRoom();
    if (now === null || hashSharedDocumentMarkdown(now) !== hash) return { kind: "room-changed", room: now === null ? hash : hashSharedDocumentMarkdown(now) };
  }
  const result = source === "local"
    ? await mirror.resolveConflictUsingLocalMarkdown(file)
    : await mirror.resolveConflictUsingRemoteMarkdown(room, mirror.getBinding().lastKnownCloudVersion, hashSharedDocumentMarkdown(file));
  if (result.kind !== (source === "local" ? "published" : "mirrored")) throw new Error(`SHARED_DOCUMENT_CONFLICT_${result.kind.toUpperCase()}`);
  return { kind: "resolved" };
}
