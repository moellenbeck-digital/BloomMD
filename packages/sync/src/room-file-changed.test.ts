import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { yDocToDocument, yRenameNode } from "@bloommd/core";
import { createRoomManager } from "./rooms";
import type { SyncRoom, SyncServerConfig } from "./types";

/**
 * #1214: in folder mode the app writes a note directly while no device is in its room. A room that is still
 * waiting for its destroy timer must not bring its old state back over that file.
 */
const note = (title: string) => `# Root <!-- bloommd:id=root -->

## ${title} <!-- bloommd:id=child -->
`;

const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()!();
});

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "bloommd-room-file-changed-"));
  const path = join(dir, "a.md");
  writeFileSync(path, note("Old"));
  const manager = createRoomManager({ baseDir: dir, port: 0, persistDebounceMs: 60_000, destroyDelayMs: 60_000 } as SyncServerConfig);
  cleanups.push(async () => {
    await manager.shutdown();
    rmSync(dir, { recursive: true, force: true });
  });
  return { path, manager, file: () => readFileSync(path, "utf8") };
}

const childTitle = (room: SyncRoom) => yDocToDocument(room.yDoc).nodes.get("child")?.title;

describe("idle room and a file changed beside it", () => {
  test("the next connection gets the file, and the room's old state never returns", async () => {
    const { path, manager, file } = setup();
    const first = await manager.getOrCreateRoom("a.md");
    writeFileSync(path, note("New"));

    const next = await manager.getOrCreateRoom("a.md");
    expect(childTitle(next)).toBe("New");
    // Any edit of the next session saves the whole note.
    yRenameNode(next.yDoc, "root", "Root edited");
    await manager.persistRoom(next);
    expect(file()).toContain("## New");
    expect(next).not.toBe(first);
  });

  test("a room that saved before notices a later change of the file", async () => {
    const { path, manager } = setup();
    const first = await manager.getOrCreateRoom("a.md");
    yRenameNode(first.yDoc, "child", "Saved by room");
    await manager.persistRoom(first);
    expect(await manager.getOrCreateRoom("a.md")).toBe(first);

    writeFileSync(path, note("New"));
    expect(childTitle(await manager.getOrCreateRoom("a.md"))).toBe("New");
  });

  test("an unchanged file keeps the room", async () => {
    const { manager } = setup();
    const first = await manager.getOrCreateRoom("a.md");
    expect(await manager.getOrCreateRoom("a.md")).toBe(first);
  });

  test("a room with unsaved changes is kept", async () => {
    const { path, manager } = setup();
    const first = await manager.getOrCreateRoom("a.md");
    yRenameNode(first.yDoc, "child", "Unsaved");
    writeFileSync(path, note("New"));
    expect(await manager.getOrCreateRoom("a.md")).toBe(first);
    expect(childTitle(first)).toBe("Unsaved");
  });
});
