import { useMindMapStore, type ConflictResolution } from "@bloommd/ui";
import type { MindMapDocument } from "@bloommd/core/browser";
import type { MobileRemoteClient } from "./remote-client";

/** Carries out the user's choice after the server refused a save (#1285). Throws while nothing is decided yet. */
export async function resolveConflict(
  client: Pick<MobileRemoteClient, "write" | "create" | "read" | "ticket">,
  pending: { document: MindMapDocument; mine: string },
  resolution: ConflictResolution,
): Promise<void> {
  const filename = pending.document.filePath.split("/").pop() ?? "mindmap.md";
  if (resolution === "keep-mine") await client.write(pending.document, { overwrite: true });
  if (resolution === "save-copy") await client.create(filename.replace(/\.md$/i, "") + `-kopie-${Date.now()}.md`, pending.mine);
  // Loaded first: the edits held by the session are only dropped once the chosen version is here.
  const stored = await client.read(filename);
  if (useMindMapStore.getState().document?.filePath !== pending.document.filePath) return;
  // Its queue and room still hold "mine", which would return over the chosen version (#1251).
  if (!(await useMindMapStore.getState().adoptStored(stored))) return;
  try {
    const roomWasLeft = useMindMapStore.getState().watchRoomDeparture();
    const ticket = await client.ticket(filename);
    if (roomWasLeft()) return;
    useMindMapStore.getState().connectSyncUrl(ticket.websocketUrl, undefined, ticket.identity, { permission: ticket.permission });
  } catch (error) {
    // The choice is stored and shown; without a room, saving goes through the server's version check.
    console.warn("[BloomMD] The room could not be joined again:", error instanceof Error ? error.name : "unknown");
  }
}
