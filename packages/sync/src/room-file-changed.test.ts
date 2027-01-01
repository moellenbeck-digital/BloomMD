import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FileStore, parseConflictCopy, yDocToDocument, yRenameNode, yUpdateFrontmatter } from "@bloommd/core";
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

function setup(name = "a.md") {
  const dir = mkdtempSync(join(tmpdir(), "bloommd-room-file-changed-"));
  const path = join(dir, name);
  writeFileSync(path, note("Old"));
  const manager = createRoomManager({ baseDir: dir, port: 0, persistDebounceMs: 60_000, destroyDelayMs: 60_000 } as SyncServerConfig);
  cleanups.push(async () => {
    await manager.shutdown();
    rmSync(dir, { recursive: true, force: true });
  });
  return {
    dir,
    path,
    manager,
    file: () => readFileSync(path, "utf8"),
    copies: () => readdirSync(dir).filter((name) => parseConflictCopy(name)).sort(),
    read: (name: string) => readFileSync(join(dir, name), "utf8"),
  };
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

/** #1217: a device holds the note open, the file changes beside the room, and the room saves. */
describe("open room saving over a file changed beside it", () => {
  test("the outside text is kept as a conflict copy with its own document id", async () => {
    const { path, manager, file, copies, read } = setup();
    writeFileSync(path, `---\nid: doc-a\n---\n\n${note("Old")}`);
    const room = await manager.getOrCreateRoom("a.md");
    yRenameNode(room.yDoc, "child", "From device");
    writeFileSync(path, `---\nid: doc-a\n---\n\n${note("Outside")}`);

    await manager.persistRoom(room);

    expect(file()).toContain("## From device");
    expect(copies()).toEqual(["a (Sync-Konflikt).md"]);
    const copy = read("a (Sync-Konflikt).md");
    expect(copy).toContain("## Outside");
    expect(copy).not.toContain("id: doc-a");

    // The next save of the room adds no further copy, a later outside change does.
    yRenameNode(room.yDoc, "child", "From device again");
    await manager.persistRoom(room);
    expect(copies()).toHaveLength(1);
    writeFileSync(path, note("Outside again"));
    yRenameNode(room.yDoc, "child", "Third");
    await manager.persistRoom(room);
    expect(copies()).toEqual(["a (Sync-Konflikt 2).md", "a (Sync-Konflikt).md"]);
    expect(read("a (Sync-Konflikt 2).md")).toContain("## Outside again");
  });

  test("the same outside text coming again is kept again", async () => {
    const { dir, path, manager, copies, read } = setup();
    const room = await manager.getOrCreateRoom("a.md");
    for (const title of ["One", "Two"]) {
      writeFileSync(path, note("Outside"));
      yRenameNode(room.yDoc, "child", title);
      await manager.persistRoom(room);
      expect(copies()).toEqual(["a (Sync-Konflikt).md"]);
      expect(read("a (Sync-Konflikt).md")).toContain("## Outside");
      rmSync(join(dir, "a (Sync-Konflikt).md"));
    }
  });

  test("a change right after the write of the room is not taken as known", async () => {
    const { path, manager, copies, read } = setup();
    const room = await manager.getOrCreateRoom("a.md");
    const overwrite = FileStore.prototype.overwrite;
    const spy = spyOn(FileStore.prototype, "overwrite").mockImplementationOnce(async function (this: FileStore, ...args) {
      const written = await overwrite.apply(this, args);
      writeFileSync(path, note("Right after"));
      return written;
    });
    cleanups.push(() => spy.mockRestore());
    yRenameNode(room.yDoc, "child", "One");
    await manager.persistRoom(room);
    yRenameNode(room.yDoc, "child", "Two");
    await manager.persistRoom(room);

    expect(copies()).toEqual(["a (Sync-Konflikt).md"]);
    expect(read("a (Sync-Konflikt).md")).toContain("## Right after");
  });

  test.each([
    ["ascii", `${"n".repeat(248)}.md`],
    ["umlauts", `${"ä".repeat(122)}.md`],
  ])("a long file name (%s) still gets a copy and keeps saving", async (_kind, name) => {
    const { path, manager, file, copies, read } = setup(name);
    const room = await manager.getOrCreateRoom(name);
    for (const attempt of [1, 2]) {
      writeFileSync(path, note(`Outside ${attempt}`));
      yRenameNode(room.yDoc, "child", `Device ${attempt}`);
      await manager.persistRoom(room);
      expect(file()).toContain(`## Device ${attempt}`);
      expect(copies()).toHaveLength(attempt);
    }
    expect(copies().map(read).join()).toContain("## Outside 2");
  });

  test("saves without an outside change make no copy", async () => {
    const { manager, copies } = setup();
    const room = await manager.getOrCreateRoom("a.md");
    for (const title of ["One", "Two"]) {
      yRenameNode(room.yDoc, "child", title);
      await manager.persistRoom(room);
    }
    expect(copies()).toEqual([]);
  });
});

/**
 * #1542: renaming from the file list. The app first writes the new title into the file (outside the room), then
 * leaves the room, which saves once more. That outside text is what the room holds, so nothing is lost and no copy
 * is wanted: the list would show the renamed note twice.
 */
describe("open room saving over the app's write of the same state (rename, #1542)", () => {
  /** What the app's PUT writes: the open document with its new title, through the FileStore like the API route. */
  async function appWritesRenamedTitle(dir: string, room: SyncRoom, title: string) {
    // As the store does when the root node is renamed.
    room.yDoc.transact(() => {
      yRenameNode(room.yDoc, "root", title);
      yUpdateFrontmatter(room.yDoc, "title", title);
    });
    const doc = yDocToDocument(room.yDoc);
    doc.filePath = join(dir, "a.md");
    await new FileStore({ baseDir: dir, backupsEnabled: false }).write(doc);
  }

  test("the new title in the file and in the room makes no conflict copy", async () => {
    const { dir, manager, file, copies } = setup();
    const room = await manager.getOrCreateRoom("a.md");
    await appWritesRenamedTitle(dir, room, "Renamed");

    await manager.persistRoom(room);

    expect(copies()).toEqual([]);
    expect(file()).toContain("# Renamed");
  });

  test("an outside change that differs from the room's state still gets its copy", async () => {
    const { dir, manager, file, copies, read } = setup();
    const room = await manager.getOrCreateRoom("a.md");
    await appWritesRenamedTitle(dir, room, "Renamed");
    const outside = readFileSync(join(dir, "a.md"), "utf8");
    writeFileSync(join(dir, "a.md"), outside.replace("## Old", "## Edited elsewhere"));

    await manager.persistRoom(room);

    expect(copies()).toEqual(["a (Sync-Konflikt).md"]);
    expect(read("a (Sync-Konflikt).md")).toContain("## Edited elsewhere");
    expect(file()).toContain("# Renamed");
  });
});
