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
        schemaVersion: 1, workspaceId: "w1", documentId: "plan-1", cloudFilename: "plan.md",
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

  // #1549: a room state queued while still synced runs after the app went offline and after the
  // autosave wrote the file. The server never saw that write, so it must not count as agreed.
  const offlineWrite = async (changedOutside?: string) => {
    const agreed = "# Plan\n\nStand\n";
    const own = "# Plan\n\nOffline eins\n";
    let file = agreed;
    let room: () => Promise<string> = async () => agreed;
    const binding = {
      schemaVersion: 1, workspaceId: "w1", documentId: "plan-1", cloudFilename: "plan.md",
      lastAcknowledgedMarkdownHash: hashSharedDocumentMarkdown(agreed), lastKnownCloudVersion: 1, connectionState: "connected",
    } as const;
    const handle = { readMarkdown: async () => file, writeMarkdown: async (markdown: string) => { file = markdown; } };
    const create = (from: unknown) => new DesktopSharedMirror({
      binding: from as never,
      file: handle,
      readRoomMarkdown: () => room(),
      publishLocalMarkdown: async (markdown, cloudVersion) => { room = async () => markdown; return { kind: "acknowledged", cloudVersion }; },
    });
    const mirror = create(binding);
    let goOffline = () => {};
    room = () => new Promise((_, reject) => { goOffline = () => reject(new Error("SYNC_OFFLINE")); });
    // The first operation holds the queue, the second one waits behind it.
    const running = mirror.applyRemoteMarkdown(agreed, 1);
    const queued = mirror.applyRemoteMarkdown(agreed, 1);
    for (let turn = 0; turn < 10; turn++) await Promise.resolve();
    // Offline: the autosave writes the file, then the queued operations run.
    file = own;
    mirror.noteOwnWrite(own);
    if (changedOutside !== undefined) file = changedOutside;
    const reject = goOffline;
    room = async () => { throw new Error("SYNC_OFFLINE"); };
    reject();
    expect([(await running).kind, (await queued).kind]).toEqual(["offline", "offline"]);
    return {
      agreed, own, mirror, handle, create,
      file: () => file,
      setRoom: (markdown: string) => { room = async () => markdown; },
      changeOutside: (markdown: string) => { file = markdown; },
    };
  };

  test("an offline autosave is not agreed just because queued work runs after it", async () => {
    const { agreed, own, mirror, handle, file, setRoom } = await offlineWrite();
    expect(mirror.getBinding().lastAcknowledgedMarkdownHash).toBe(hashSharedDocumentMarkdown(agreed));

    // Reconnect: the room holds another client's change, so the app asks.
    setRoom("# Plan\n\nVon zwei\n");
    mirror.noteRoomUpdate();
    expect((await mirror.handleLocalFile(handle)).kind).toBe("conflict");
    expect(file()).toBe(own);
  });

  test("an offline autosave survives a restart that lost the queued room edits", async () => {
    const { agreed, own, mirror, handle, create, file, setRoom } = await offlineWrite();

    // A new session starts from the stored binding; the room never got the offline edit.
    setRoom(agreed);
    await create(mirror.getBinding()).handleLocalFile(handle);
    expect(file()).toBe(own);
  });

  test("a file changed outside while offline is asked about, not overwritten", async () => {
    const outside = "# Plan\n\nVon aussen\n";
    // Before and after the queued work ran.
    for (const when of ["before", "after"]) {
      const { mirror, handle, file, setRoom, changeOutside } = await offlineWrite(when === "before" ? outside : undefined);
      if (when === "after") changeOutside(outside);
      setRoom("# Plan\n\nVon zwei\n");
      mirror.noteRoomUpdate();
      expect((await mirror.handleLocalFile(handle)).kind).toBe("conflict");
      expect(file()).toBe(outside);
    }
  });

  // #1549: applyRemoteMarkdown reads the file before the room, so an autosave in between is not agreed.
  const afterOwnWrite = (readRoomMarkdown: () => Promise<string>) => {
    const agreed = "# Plan\n\nStand\n";
    const own = "# Plan\n\nEins\n";
    let file = own;
    const mirror = new DesktopSharedMirror({
      binding: {
        schemaVersion: 1, workspaceId: "w1", documentId: "plan-1", cloudFilename: "plan.md",
        lastAcknowledgedMarkdownHash: hashSharedDocumentMarkdown(agreed), lastKnownCloudVersion: 1, connectionState: "connected",
      },
      file: { readMarkdown: async () => file, writeMarkdown: async (markdown) => { file = markdown; } },
      readRoomMarkdown,
      publishLocalMarkdown: async (_, cloudVersion) => ({ kind: "acknowledged", cloudVersion }),
    });
    mirror.noteOwnWrite(own);
    return { own, mirror, file: () => file, autosave: (markdown: string) => { file = markdown; mirror.noteOwnWrite(markdown); } };
  };

  test("an autosave while the room is being read stays in the file and is asked about", async () => {
    let asked = () => {};
    const reading = new Promise<void>((resolve) => { asked = resolve; });
    let answer: (room: string) => void = () => {};
    const { own, mirror, file, autosave } = afterOwnWrite(() => new Promise((resolve) => { answer = resolve; asked(); }));
    const applied = mirror.applyRemoteMarkdown(own, 1);
    await reading;
    const later = "# Plan\n\nEins zwei\n";
    autosave(later);
    answer(own);
    expect((await applied).kind).toBe("conflict");
    expect(file()).toBe(later);
  });

  test("a readable room that is one input ahead of the own write is mirrored", async () => {
    const ahead = "# Plan\n\nEins zwei\n";
    const { mirror, file } = afterOwnWrite(async () => ahead);
    expect((await mirror.applyRemoteMarkdown(ahead, 1)).kind).toBe("mirrored");
    expect(file()).toBe(ahead);
  });
});
