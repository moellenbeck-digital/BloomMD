import { parseFile, serializeForTransport } from "@bloommd/core/parser";
import { applyKnowledgeRelease, needsKnowledgeSubmission } from "@bloommd/core/knowledge-release";
import type { GateFinishChange, GateFinishMap } from "@bloommd/core/agent-gate-finish";
import type { MindmapStorage } from "./mindmap-storage";
import { writeThroughSyncServer } from "./sync-room-status";

/**
 * The knowledge maps the gate finish puts on `zur-freigabe` (#636): the maps the token wrote since its start note that are
 * knowledge maps, for which the token still has the right `write`, and that are not waiting, released for their text or
 * (re)submitted yet. A proposal is left to the person who reviews it. The release hash is taken over the text as the agents read
 * it (`serializeForTransport`). A map that cannot be saved is skipped and logged; the finish itself does not fail because of it.
 */
export function releaseCandidates(changes: readonly GateFinishChange[], maps: readonly GateFinishMap[]): string[] {
  const knowledge = new Set(maps.filter((map) => map.wissen && map.via === "written").map((map) => map.path));
  const paths = new Set<string>();
  for (const change of changes) if (change.via === "written" && change.access === "write" && knowledge.has(change.path)) paths.add(change.path);
  return [...paths];
}

export async function submitForRelease(storage: MindmapStorage, userId: string | undefined, filenames: readonly string[]): Promise<string[]> {
  const submitted: string[] = [];
  for (const filename of filenames) {
    try {
      const current = await storage.read(filename);
      const markdown = serializeForTransport(current);
      if (!needsKnowledgeSubmission(markdown)) continue;
      const next = applyKnowledgeRelease(markdown, { kind: "beantragen" });
      if (current.storage?.mode === "database") {
        if (!userId) continue;
        await writeThroughSyncServer(current.storage.documentId, { filename, markdown: next, workspaceId: current.storage.workspaceId, userId, expectedVersion: current.storage.version });
      } else {
        const doc = parseFile(filename, next);
        doc.storage = current.storage;
        await storage.write(doc);
      }
      submitted.push(filename);
    } catch (error) {
      console.error("[BloomMD] Gate finish: map could not be put on zur-freigabe:", error instanceof Error ? error.name : "unknown");
    }
  }
  return submitted;
}
