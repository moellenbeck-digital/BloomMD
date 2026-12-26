/**
 * Folder mode (#986): the sync server writes a history file per note, the app deletes and renames
 * notes itself. Real routes, real folder storage and a real sync room on the same directory.
 */
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRoomManager } from "../../packages/sync/src/rooms";
import { createFileLineageStore, type LineageStore } from "../../packages/sync/src/lineage";
import type { SyncServerConfig } from "../../packages/sync/src/types";

// The handlers are called without a Next.js server, so there is no request scope to read a session
// cookie from. Only the requests of this file get a fixed identity (no database, no sign-in); every
// other request still goes to the real check, because all integration files share one process.
const DIRECT_CALL = "x-test-direct-call";
const auth = { ...(await import("../../apps/app/src/lib/auth")) };
mock.module("../../apps/app/src/lib/auth", () => ({
  ...auth,
  getApiRequestIdentity: async (request: Request) =>
    request.headers.has(DIRECT_CALL) ? { authKind: "anonymous" as const } : auth.getApiRequestIdentity(request),
}));
const { DELETE, PATCH } = await import("../../apps/app/src/app/api/mindmaps/[filename]/route");

let directory: string;
// The app without a database: folder storage in BLOOMMD_DIR.
const ENV = ["BLOOMMD_DIR", "BLOOMMD_STORAGE_MODE"] as const;
let previous: Array<string | undefined>;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "bloommd-app-lineage-"));
  previous = ENV.map((name) => process.env[name]);
  process.env.BLOOMMD_DIR = directory;
  process.env.BLOOMMD_STORAGE_MODE = "filesystem";
});

afterEach(async () => {
  ENV.forEach((name, index) => {
    if (previous[index] === undefined) delete process.env[name];
    else process.env[name] = previous[index];
  });
  await rm(directory, { recursive: true, force: true });
});

const historyDir = () => join(directory, ".bloommd", "sync-lineage");

/** The room keys of the history files on disk. */
async function histories(): Promise<string[]> {
  const names = await readdir(historyDir());
  return (await Promise.all(names.map(async (name) => (JSON.parse(await readFile(join(historyDir(), name), "utf8")) as { roomKey: string }).roomKey))).sort();
}

const config = (lineageStore?: LineageStore): SyncServerConfig => ({
  baseDir: directory,
  port: 0,
  persistDebounceMs: 10,
  destroyDelayMs: 10,
  ...(lineageStore ? { lineageStore } : {}),
});

/** Opens and saves the note through a sync room, which leaves its history file behind. */
async function syncNote(filename: string, lineageStore?: LineageStore): Promise<void> {
  await writeFile(join(directory, filename), `# ${filename}\n\n## Secret\n`);
  const manager = createRoomManager(config(lineageStore));
  await manager.persistRoom(await manager.getOrCreateRoom(filename));
  await manager.shutdown();
}

function call(handler: typeof DELETE, method: string, filename: string, body?: object) {
  const request = new Request(`http://localhost/api/mindmaps/${filename}`, {
    method,
    headers: { origin: "http://localhost", "content-type": "application/json", [DIRECT_CALL]: "1" },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return handler(request, { params: Promise.resolve({ filename }) });
}

describe("sync history of a note the app changes itself (#986)", () => {
  test("deleting a note removes its history file and leaves the others", async () => {
    await syncNote("gone.md");
    await syncNote("kept.md");
    expect(await histories()).toEqual(["gone.md", "kept.md"]);
    const leftover = `${createHash("sha256").update("gone.md").digest("hex")}.json.1.tmp`;
    await writeFile(join(historyDir(), leftover), "left over by a crash");

    expect((await call(DELETE, "DELETE", "gone.md")).status).toBe(200);

    expect((await readdir(historyDir())).length).toBe(1);
    expect(await histories()).toEqual(["kept.md"]);
  });

  test("renaming a note moves its history, and the sync server continues it", async () => {
    await syncNote("old.md");
    const [before] = await readdir(historyDir());
    const { id } = JSON.parse(await readFile(join(historyDir(), before!), "utf8")) as { id: string };

    expect((await call(PATCH, "PATCH", "old.md", { newFilename: "new.md" })).status).toBe(200);

    expect(await histories()).toEqual(["new.md"]);
    const manager = createRoomManager(config());
    expect((await manager.getOrCreateRoom("new.md")).lineageId).toBe(id);
    await manager.shutdown();
  });

  for (const change of ["delete", "rename"] as const) {
    test(`a history write that returns after the ${change} leaves no file behind`, async () => {
      const real = createFileLineageStore(historyDir(), directory);
      let release!: () => void;
      const hung = new Promise<void>((resolve) => { release = resolve; });
      let started!: () => void;
      const saving = new Promise<void>((resolve) => { started = resolve; });
      let written!: Promise<void>;
      const slow: LineageStore = {
        ...real,
        save: (key, lineage) => {
          started();
          written = hung.then(() => real.save(key, lineage));
          return written;
        },
      };
      await writeFile(join(directory, "slow.md"), "# Slow\n");
      const manager = createRoomManager({ ...config(slow), shutdownTimeoutMs: 20 });
      await manager.persistRoom(await manager.getOrCreateRoom("slow.md"));
      await saving;

      const response = change === "delete"
        ? await call(DELETE, "DELETE", "slow.md")
        : await call(PATCH, "PATCH", "slow.md", { newFilename: "moved.md" });
      expect(response.status).toBe(200);
      release();
      await written;

      expect(await readdir(historyDir())).toEqual([]);
      await manager.shutdown();
    });
  }
});
