import { describe, expect, test } from "bun:test";
import { hashSharedDocumentMarkdown } from "@bloommd/core/browser";
import { DesktopSharedMirror } from "./shared-mirror-file";

describe("DesktopSharedMirror (#1285)", () => {
  test("a room state queued before a publish does not put the file back", async () => {
    const before = "# Plan\n\nStand\n";
    let file = "# Plan\n\nOffline eins\n";
    let room = before;
    const mirror = new DesktopSharedMirror({
      binding: {
        schemaVersion: 1, workspaceId: "w1", documentId: "plan-1", cloudFilename: "plan.md", localFilename: "plan.md",
        lastAcknowledgedMarkdownHash: hashSharedDocumentMarkdown(before), lastKnownCloudVersion: 1, connectionState: "connected",
      },
      file: { readMarkdown: async () => file, writeMarkdown: async (markdown) => { file = markdown; } },
      readRoomMarkdown: async () => room,
      publishLocalMarkdown: async (markdown, cloudVersion) => { room = markdown; return { kind: "acknowledged", cloudVersion }; },
    });
    // The room update is queued with the old content while the file is still on its way into the room.
    const published = mirror.handleLocalFile({ readMarkdown: async () => file, writeMarkdown: async () => {} });
    const stale = mirror.applyRemoteMarkdown(before, 1);
    await Promise.all([published, stale]);
    expect(file).toContain("Offline eins");
    expect(room).toContain("Offline eins");
  });
});
