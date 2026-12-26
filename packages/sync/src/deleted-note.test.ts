import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FileStore, parseFile, yAddNode, yDocToDocument } from "@bloommd/core";
import { TestClock } from "./clock";
import { createSyncTelemetry } from "./observability";
import { createRoomManager, type RoomManager } from "./rooms";
import type { SyncRoom, SyncServerConfig } from "./types";

/**
 * Folder mode (#986): a note that is deleted or renamed while its room holds unsaved changes must not
 * come back under the old name. The unsaved input goes into the version history of that name.
 */

const MARKDOWN = `---
title: Test
id: "abc123"
created: "2026-04-01T00:00:00Z"
updated: "2026-04-01T00:00:00Z"
---

# Test

## Child A
`;
const DEBOUNCE_MS = 50;

let dir: string;
let clock: TestClock;
let manager: RoomManager;
let store: FileStore;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "bloommd-deleted-note-"));
  await writeFile(join(dir, "test.md"), MARKDOWN, "utf-8");
  clock = new TestClock();
  const config: SyncServerConfig = { baseDir: dir, port: 0, persistDebounceMs: DEBOUNCE_MS, destroyDelayMs: 100 };
  manager = createRoomManager(config, undefined, clock);
  store = new FileStore({ baseDir: dir });
});

afterEach(async () => {
  await manager.shutdown();
  await rm(dir, { recursive: true, force: true });
});

function type(room: SyncRoom, title: string) {
  yAddNode(room.yDoc, yDocToDocument(room.yDoc).rootId, title, "");
}

async function until(condition: () => boolean) {
  for (let i = 0; i < 500 && !condition(); i += 1) await Bun.sleep(2);
  expect(condition()).toBe(true);
}

async function saveBy(trigger: "debounce" | "shutdown", room: SyncRoom) {
  if (trigger === "shutdown") {
    const result = await manager.shutdown();
    expect(result.failedRoomKeys).toEqual([]);
    return;
  }
  clock.advanceBy(DEBOUNCE_MS);
  await until(() => !room.isPersisting && room.persistedRevision === room.revision);
  expect(room.lastPersistError).toBeNull();
}

async function history(filename: string) {
  const entries = await store.listBackups(filename);
  return Promise.all(entries.map(async (entry) => (await store.readBackup(filename, entry.id))!));
}

for (const trigger of ["debounce", "shutdown"] as const) {
  describe(`save by ${trigger}`, () => {
    test("a deleted note does not come back", async () => {
      const room = await manager.getOrCreateRoom("test.md");
      type(room, "Unsaved input");
      await store.delete("test.md");

      await saveBy(trigger, room);

      expect(existsSync(join(dir, "test.md"))).toBe(false);
    });

    test("a renamed note does not come back and the unsaved input is kept", async () => {
      const room = await manager.getOrCreateRoom("test.md");
      type(room, "Unsaved input");
      await store.rename("test.md", "renamed.md");

      await saveBy(trigger, room);

      expect(existsSync(join(dir, "test.md"))).toBe(false);
      expect(await readFile(join(dir, "renamed.md"), "utf-8")).toBe(MARKDOWN);
      const kept = await history("test.md");
      expect(kept).toHaveLength(1);
      expect(kept[0]).toContain("Unsaved input");
    });
  });
}

test("further input after the rename stays in one history entry", async () => {
  const room = await manager.getOrCreateRoom("test.md");
  await store.addBackups("test.md", ["# Older version"], Date.parse("2026-04-02T00:00:00Z"));
  await store.rename("test.md", "renamed.md");

  type(room, "First");
  await saveBy("debounce", room);
  type(room, "Second");
  await saveBy("debounce", room);

  const kept = await history("test.md");
  expect(kept).toHaveLength(2);
  expect(kept[0]).toContain("First");
  expect(kept[0]).toContain("Second");
  expect(kept[1]).toBe("# Older version");
});

test("a note that is back under its name is saved again", async () => {
  const room = await manager.getOrCreateRoom("test.md");
  await store.rename("test.md", "renamed.md");
  type(room, "While away");
  await saveBy("debounce", room);
  await store.rename("renamed.md", "test.md");

  type(room, "After return");
  await saveBy("debounce", room);

  const saved = await readFile(join(dir, "test.md"), "utf-8");
  expect(saved).toContain("While away");
  expect(saved).toContain("After return");
});

test("a new note can still be created and edited, also under a deleted name", async () => {
  await store.delete("test.md");
  for (const filename of ["new.md", "test.md"]) {
    await store.write({ ...parseFile(filename, "# Fresh"), filePath: join(dir, filename) });
    const room = await manager.getOrCreateRoom(filename);
    type(room, "Typed into the new note");
    await saveBy("debounce", room);
    expect(await readFile(join(dir, filename), "utf-8")).toContain("Typed into the new note");
  }
});

test("a later note under the same name does not replace what was kept for the earlier one", async () => {
  const first = await manager.getOrCreateRoom("test.md");
  type(first, "Input of the first note");
  await store.delete("test.md");
  await saveBy("debounce", first);
  clock.advanceBy(100);
  await until(() => manager.getRooms().size === 0);

  await store.write({ ...parseFile("test.md", "# Second"), filePath: join(dir, "test.md") });
  const second = await manager.getOrCreateRoom("test.md");
  type(second, "Input of the second note");
  await store.delete("test.md");
  await saveBy("debounce", second);

  const kept = await history("test.md");
  expect(kept).toHaveLength(2);
  expect(kept[0]).toContain("Input of the second note");
  expect(kept[1]).toContain("Input of the first note");
});

test("a missing file is logged once per history entry, without name or content", async () => {
  const lines: string[] = [];
  await manager.shutdown();
  manager = createRoomManager(
    { baseDir: dir, port: 0, persistDebounceMs: DEBOUNCE_MS, destroyDelayMs: 100, telemetry: createSyncTelemetry({ write: (line) => lines.push(line) }) },
    undefined,
    clock,
  );
  const room = await manager.getOrCreateRoom("test.md");
  await store.delete("test.md");

  type(room, "First");
  await saveBy("debounce", room);
  type(room, "Second");
  await saveBy("debounce", room);

  const logged = lines.filter((line) => line.includes('"document.unwritten"'));
  expect(logged).toHaveLength(1);
  expect(logged[0]).not.toContain("test.md");
  expect(logged[0]).not.toContain("First");
});
