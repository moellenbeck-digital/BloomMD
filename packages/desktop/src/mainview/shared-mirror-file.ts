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
  private readonly readRoomMarkdown: () => Promise<string | null>;

  constructor({ readRoomMarkdown, ...options }: Omit<SharedDocumentMirrorOptions, "hashMarkdown"> & {
    /** The room's current content, `null` if it cannot be told. */
    readRoomMarkdown: () => Promise<string | null>;
  }) {
    super({ ...options, hashMarkdown: hashSharedDocumentMarkdown });
    this.readRoomMarkdown = readRoomMarkdown;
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

  override async resolveConflictUsingRemoteMarkdown(markdown: string, cloudVersion: number): Promise<SharedDocumentMirrorResult> {
    try {
      return await super.resolveConflictUsingRemoteMarkdown(markdown, cloudVersion);
    } catch (error) {
      if (error instanceof FileChanged) return { kind: "conflict" };
      throw error;
    }
  }

  protected override async handleLocalMarkdownNow(markdown: string): Promise<SharedDocumentMirrorResult> {
    if (this.stopped) return { kind: "offline" };
    const markdownHash = hashSharedDocumentMarkdown(markdown);
    const { connectionState, lastAcknowledgedMarkdownHash, lastKnownCloudVersion } = this.binding;
    if (connectionState !== "connected") return super.handleLocalMarkdownNow(markdown);
    const room = await this.readRoomMarkdown().catch(() => null);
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
      return await super.applyRemoteMarkdownNow(markdown, cloudVersion);
    } catch (error) {
      if (!(error instanceof FileChanged)) throw error;
      this.transition({ type: "conflict_detected" });
      return { kind: "conflict" };
    }
  }
}
