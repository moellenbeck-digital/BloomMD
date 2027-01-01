import {
  hashSharedDocumentMarkdown,
  serializeForTransport,
  SharedDocumentMirror,
  type SharedDocumentMirrorFileAdapter,
  type SharedDocumentMirrorOptions,
  type SharedDocumentMirrorResult,
} from "@bloommd/core/browser";
import type { openMindmap, saveMindmap } from "./rpc";

/** The file changed since the mirror last read it, so nothing was written. */
class FileChanged extends Error {}

interface MirrorFileAccess {
  open: () => ReturnType<typeof openMindmap>;
  save: (markdown: string, baseRevisions: string[] | undefined) => ReturnType<typeof saveMindmap>;
  /** The file now holds this version: a later autosave is checked against it. */
  adopt: (revision: string | undefined) => void;
}

/** The local file of a shared note as its mirror reads and writes it: it only replaces what it read (#1285). */
export function sharedMirrorFile({ open, save, adopt }: MirrorFileAccess): SharedDocumentMirrorFileAdapter {
  let read: string | undefined;
  return {
    readMarkdown: async () => {
      const data = await open();
      read = data.fileRevision;
      return serializeForTransport({ ...data, nodes: new Map(Object.entries(data.nodes)), rawMarkdown: "" });
    },
    writeMarkdown: async (markdown) => {
      const saved = await save(markdown, read ? [read] : undefined);
      if (!saved.success) {
        if (saved.error === "VERSION_CONFLICT") throw new FileChanged();
        throw new Error(saved.error || "LOCAL_MIRROR_WRITE_FAILED");
      }
      read = saved.fileRevision;
      adopt(saved.fileRevision);
    },
  };
}

/**
 * The mirror of the desktop app (#1285). A foreign file change reaches the room only while the room
 * is unchanged since the last agreement; otherwise, or if that cannot be told, it is a conflict.
 * It lives here and not in core so that the Obsidian bundle does not carry it.
 */
export class DesktopSharedMirror extends SharedDocumentMirror {
  private stopped = false;
  /** Fingerprint of what the autosave wrote over an agreed file while the room could not be compared. */
  private ownWrite: string | undefined;
  /** Something came from the server since the last agreement. */
  private roomMoved = false;
  private readonly sharedFile: SharedDocumentMirrorFileAdapter;
  private readonly readRoomMarkdown: () => Promise<string | null>;

  constructor({ readRoomMarkdown, ...options }: Omit<SharedDocumentMirrorOptions, "hashMarkdown"> & {
    /** The room's content once the server's state has arrived, `null` if it is empty; rejects while it cannot be told. */
    readRoomMarkdown: () => Promise<string | null>;
  }) {
    super({ ...options, hashMarkdown: hashSharedDocumentMarkdown });
    this.readRoomMarkdown = readRoomMarkdown;
    this.sharedFile = options.file;
  }

  noteRoomUpdate(): void {
    this.roomMoved = true;
  }

  /**
   * May the autosave write the file while the room cannot be compared? "known": the file holds
   * nothing but what was agreed or written by this client. "screen": the screen was built from this
   * file, not from the room, so writing it keeps what the file holds.
   */
  mayWriteUnsynced(fileMarkdown: string, screenFromRoom: boolean): "known" | "screen" | false {
    const hash = hashSharedDocumentMarkdown(fileMarkdown);
    if (hash === this.binding.lastAcknowledgedMarkdownHash || hash === this.ownWrite) return "known";
    return !screenFromRoom && !this.roomMoved ? "screen" : false;
  }

  /** The autosave wrote this over a "known" file: finding it there again is no foreign change. */
  noteOwnWrite(markdown: string): void {
    this.ownWrite = hashSharedDocumentMarkdown(markdown);
  }

  /** The file is this client's own write and the server brought nothing since: the room holds it. */
  private settleOwnWrite(fileHash: string): void {
    const { connectionState, lastKnownCloudVersion } = this.binding;
    if (connectionState !== "connected" || fileHash !== this.ownWrite || this.roomMoved) return;
    this.transition({ type: "mirror_acknowledged", cloudVersion: lastKnownCloudVersion, markdownHash: fileHash });
  }

  protected override transition(event: Parameters<SharedDocumentMirror["transition"]>[0]): void {
    if (event.type === "mirror_acknowledged" || event.type === "conflict_resolved") {
      this.ownWrite = undefined;
      this.roomMoved = false;
    }
    super.transition(event);
  }

  /** Like `handleLocalMarkdown`, but reads the file in turn, so no queued write makes the content stale. */
  handleLocalFile(file: SharedDocumentMirrorFileAdapter): Promise<SharedDocumentMirrorResult> {
    return this.enqueue(async () => this.handleLocalMarkdownNow(await file.readMarkdown()));
  }

  /** Waits for running work; afterwards this mirror touches neither file nor room (rename, delete). */
  async stop(): Promise<void> {
    this.stopped = true;
    await this.enqueue(async () => {});
  }

  /** `replaces`: fingerprint of the file version that was kept as a copy; nothing else is overwritten. */
  override async resolveConflictUsingRemoteMarkdown(markdown: string, cloudVersion: number, replaces?: string): Promise<SharedDocumentMirrorResult> {
    try {
      if (replaces === undefined) return await super.resolveConflictUsingRemoteMarkdown(markdown, cloudVersion);
      // Read and write in one turn, so no other read can move the revision the write is checked against.
      return await this.enqueue(async (): Promise<SharedDocumentMirrorResult> => {
        if (this.binding.connectionState !== "conflict") return { kind: "conflict" };
        if (hashSharedDocumentMarkdown(await this.sharedFile.readMarkdown()) !== replaces) return { kind: "conflict" };
        await this.sharedFile.writeMarkdown(markdown);
        this.transition({ type: "conflict_resolved", cloudVersion, markdownHash: hashSharedDocumentMarkdown(markdown) });
        return { kind: "mirrored", cloudVersion };
      });
    } catch (error) {
      if (error instanceof FileChanged) return { kind: "conflict" };
      throw error;
    }
  }

  protected override async handleLocalMarkdownNow(markdown: string): Promise<SharedDocumentMirrorResult> {
    if (this.stopped) return { kind: "offline" };
    const markdownHash = hashSharedDocumentMarkdown(markdown);
    if (this.binding.connectionState !== "connected") return super.handleLocalMarkdownNow(markdown);
    const room = await this.readRoomMarkdown().catch(() => undefined);
    // Offline or not synced: nothing can be compared, so it is decided once the room is there.
    if (room === undefined) return markdownHash === this.binding.lastAcknowledgedMarkdownHash ? { kind: "echo" } : { kind: "offline" };
    this.settleOwnWrite(markdownHash);
    const { lastAcknowledgedMarkdownHash, lastKnownCloudVersion } = this.binding;
    const roomHash = room === null ? null : hashSharedDocumentMarkdown(room);
    if (markdownHash === lastAcknowledgedMarkdownHash) {
      // The file holds nothing new; what the room gained meanwhile goes into it.
      return room && roomHash !== markdownHash ? this.applyRemoteMarkdownNow(room, lastKnownCloudVersion) : { kind: "echo" };
    }
    if (roomHash === markdownHash) {
      this.transition({ type: "mirror_acknowledged", cloudVersion: lastKnownCloudVersion, markdownHash });
      return { kind: "echo" };
    }
    if (roomHash !== lastAcknowledgedMarkdownHash) {
      this.transition({ type: "conflict_detected" });
      return { kind: "conflict" };
    }
    return super.handleLocalMarkdownNow(markdown);
  }

  protected override async applyRemoteMarkdownNow(markdown: string, cloudVersion: number): Promise<SharedDocumentMirrorResult> {
    if (this.stopped) return { kind: "offline" };
    try {
      // The file is read before the room: an autosave that lands meanwhile is not agreed by this turn.
      const fileHash = this.ownWrite === undefined ? undefined : hashSharedDocumentMarkdown(await this.sharedFile.readMarkdown());
      // A queued state may be older than what was published meanwhile: the room as it is now counts.
      // If it cannot be read, nothing is written; it is compared once the room is there (#1363).
      const current = await this.readRoomMarkdown().catch(() => undefined);
      if (current === undefined) return { kind: "offline" };
      // Only a readable room holds the own write: queued work also runs after the app went offline (#1549).
      if (fileHash !== undefined) this.settleOwnWrite(fileHash);
      return await super.applyRemoteMarkdownNow(current ?? markdown, cloudVersion);
    } catch (error) {
      if (!(error instanceof FileChanged)) throw error;
      this.transition({ type: "conflict_detected" });
      return { kind: "conflict" };
    }
  }
}
