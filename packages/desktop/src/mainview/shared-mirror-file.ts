import { serializeForTransport, type SharedDocumentMirror, type SharedDocumentMirrorFileAdapter, type SharedDocumentMirrorResult } from "@bloommd/core/browser";
import type { openMindmap, saveMindmap } from "./rpc";

interface MirrorFileAccess {
  open: () => ReturnType<typeof openMindmap>;
  save: (markdown: string) => ReturnType<typeof saveMindmap>;
  /** The file now holds this version of the shared note: the next autosave is checked against it (#1285). */
  adopt: (revision: string | undefined) => void;
}

async function readShared(open: MirrorFileAccess["open"]) {
  const data = await open();
  return { fileRevision: data.fileRevision, markdown: serializeForTransport({ ...data, nodes: new Map(Object.entries(data.nodes)), rawMarkdown: "" }) };
}

/** The local file of a shared note, as its mirror reads and writes it. */
export function sharedMirrorFile(access: Pick<MirrorFileAccess, "open" | "save" | "adopt">): SharedDocumentMirrorFileAdapter {
  return {
    readMarkdown: async () => (await readShared(access.open)).markdown,
    writeMarkdown: async (markdown) => {
      const saved = await access.save(markdown);
      if (!saved.success) throw new Error(saved.error || "LOCAL_MIRROR_WRITE_FAILED");
      access.adopt(saved.fileRevision);
    },
  };
}

/** Hands the file's current content to the mirror, to be published to the room. */
export async function publishSharedFile(
  access: Pick<MirrorFileAccess, "open" | "adopt">,
  publish: (markdown: string) => Promise<SharedDocumentMirrorResult>,
): Promise<SharedDocumentMirrorResult> {
  const file = await readShared(access.open);
  const result = await publish(file.markdown);
  // Only a version the room has (or had) may be written over; a refused one stays foreign.
  if (result.kind === "published" || result.kind === "echo") access.adopt(file.fileRevision);
  return result;
}

/**
 * "Reload" and "Save copy" of the conflict dialog: the room of a shared note still holds "mine", so
 * the file's version has to go there first, or reloading shows "mine" again and the next input writes
 * it over the file (#1285). False: the room does not have it, nothing may be reloaded.
 */
export async function publishFileOverRoom(
  access: Pick<MirrorFileAccess, "open" | "adopt">,
  mirror: Pick<SharedDocumentMirror, "getBinding" | "handleLocalMarkdown" | "resolveConflictUsingLocalMarkdown">,
): Promise<boolean> {
  const result = await publishSharedFile(access, (markdown) => mirror.getBinding().connectionState === "conflict"
    ? mirror.resolveConflictUsingLocalMarkdown(markdown)
    : mirror.handleLocalMarkdown(markdown));
  return result.kind === "published";
}
