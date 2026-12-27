import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { documentToYDoc, hashSharedDocumentMarkdown, parseFile, serializeForTransport, serializeToMarkdown, SharedDocumentMirror } from "@bloommd/core";
import { FileStore } from "@bloommd/core/file-store";
import { fileBaseRevisions, useMindMapStore } from "@bloommd/ui";
import { readLocalNote, saveLocalNote } from "../bun/local-note";
import { publishFileOverRoom } from "./shared-mirror-file";

// #1285 against a real sync server in this process: the room merges, so its metadata and its
// content reach the client, which a status set by hand never does.
// Loaded by a computed path: the server is no dependency of the desktop package.
const syncSource = (name: string): Promise<any> => import(join(import.meta.dir, "../../../sync/src", name));

const note = (text: string) => `---\ntitle: Plan\nid: plan-1\n---\n\n# Plan <!-- bloommd:id=root -->\n\n${text}\n`;
const store = () => useMindMapStore.getState();
const until = async (done: () => boolean) => {
  for (let i = 0; i < 200 && !done(); i++) await Bun.sleep(10);
  expect(done()).toBe(true);
};

describe("shared local note against a sync server", () => {
  let dir = "";
  let serverDir = "";
  let files: FileStore;
  let stop: () => void;
  let url = "";
  const roomNotes = new Map<string, string>();

  /** A room as the cloud holds it (database metadata), or one over a file of the server. */
  const startServer = async (mode: "database" | "file") => {
    const { createRoomManager } = await syncSource("rooms.ts");
    const { createSyncServer } = await syncSource("server.ts");
    const config = { baseDir: serverDir, port: 0, persistDebounceMs: 20, destroyDelayMs: 5_000 };
    const storage = { mode: "database", documentId: "plan-1", workspaceId: "w1", version: 1 };
    const persistence = mode === "database"
      ? {
          authorize: async () => "write",
          load: async (descriptor: { filename: string }) => ({ ...parseFile(descriptor.filename, roomNotes.get(descriptor.filename)!), storage }),
          save: async (_descriptor: unknown, document: object) => ({ ...document, storage }),
        }
      : undefined;
    const { app, websocket } = createSyncServer(createRoomManager(config, persistence), config);
    const server = Bun.serve({ port: 0, fetch: app.fetch, websocket });
    stop = () => void server.stop(true);
    url = `ws://127.0.0.1:${server.port}/ws/`;
  };

  const local = (name: string) => join(dir, name);
  const access = (name: string) => ({
    open: async () => {
      const doc = await readLocalNote(files, name);
      return { ...doc, nodes: Object.fromEntries(doc.nodes) };
    },
    adopt: (revision: string | undefined) => {
      if (revision) store().setFileRevision(store().document!.filePath, revision);
    },
  });
  /** As the desktop app opens a shared note: load the file, then join the room. */
  const load = async (name: string) => {
    store().setDocument(await readLocalNote(files, name));
    store().connectSyncUrl(url + name, undefined, undefined, { localFile: true });
    await until(() => store().syncStatus === "connected");
    await Bun.sleep(80);
  };
  const autosave = async () => {
    const doc = store().document!;
    const saved = await saveLocalNote(files, local(basename(doc.filePath)), serializeToMarkdown(doc), fileBaseRevisions(doc));
    if (saved.success) store().setFileRevision(doc.filePath, saved.fileRevision!);
    return saved;
  };
  const type = (title: string) => store().renameNode(store().document!.rootId, title);

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "bloommd-shared-room-"));
    serverDir = await mkdtemp(join(tmpdir(), "bloommd-shared-room-server-"));
    files = new FileStore({ baseDir: dir });
    roomNotes.clear();
  });
  afterEach(async () => {
    await store().disconnectSync();
    store().setDocument(null);
    stop();
    await rm(dir, { recursive: true, force: true });
    await rm(serverDir, { recursive: true, force: true });
  });

  // Which side's metadata wins the merge depends on the content, hence several notes.
  const names = Array.from({ length: 10 }, (_, i) => `plan-${i}.md`);
  const seed = async () => {
    for (const [i, name] of names.entries()) {
      roomNotes.set(name, note(`Stand ${i}`));
      await writeFile(local(name), note(`Stand ${i}`));
    }
    await startServer("database");
  };

  test("the metadata of the room never turns a foreign change into an overwrite", async () => {
    await seed();
    const overwritten: string[] = [];
    for (const name of names) {
      await load(name);
      await writeFile(local(name), note("Fremde Fassung"));
      type("Meine Fassung");
      const saved = await autosave();
      if (saved.success || !(await readFile(local(name), "utf-8")).includes("Fremde Fassung")) overwritten.push(name);
      await store().disconnectSync();
    }
    expect(overwritten).toEqual([]);
  }, 20_000);

  test("without a foreign change every autosave of such a note passes", async () => {
    await seed();
    for (const name of names) {
      await load(name);
      type("Erste Eingabe");
      expect((await autosave()).success).toBe(true);
      type("Zweite Eingabe");
      expect((await autosave()).success).toBe(true);
      expect(await readFile(local(name), "utf-8")).toContain("Zweite Eingabe");
      await store().disconnectSync();
    }
  }, 20_000);

  /** The shared note with its mirror, after a foreign change met an own edit: the conflict dialog. */
  const conflicted = async () => {
    await writeFile(join(serverDir, "plan.md"), note("Stand beim Laden"));
    await writeFile(local("plan.md"), note("Stand beim Laden"));
    await startServer("file");
    await load("plan.md");
    const mirror = new SharedDocumentMirror({
      binding: {
        schemaVersion: 1, documentId: "plan-1", workspaceId: "w1", cloudFilename: "plan.md",
        lastAcknowledgedMarkdownHash: hashSharedDocumentMarkdown(serializeForTransport(store().document!)),
        lastKnownCloudVersion: 1, connectionState: "connected",
      },
      hashMarkdown: hashSharedDocumentMarkdown,
      file: { readMarkdown: async () => serializeForTransport(await readLocalNote(files, "plan.md")), writeMarkdown: async () => { throw new Error("unexpected mirror write"); } },
      publishLocalMarkdown: async (markdown, version) => {
        documentToYDoc(parseFile(local("plan.md"), markdown), store().yDoc!);
        return { kind: "acknowledged", cloudVersion: version };
      },
    });
    await writeFile(local("plan.md"), note("Fremde Fassung"));
    type("Meine Fassung");
    // The mirror sees the room change after the file moved on, as in the app.
    expect((await mirror.applyRemoteMarkdown(serializeForTransport(store().document!), 1)).kind).toBe("conflict");
    expect((await autosave()).success).toBe(false);
    return mirror;
  };

  test("reload after a conflict shows the file's version and keeps it through the next input", async () => {
    const mirror = await conflicted();
    expect(await publishFileOverRoom(access("plan.md"), mirror)).toBe(true);
    await load("plan.md");
    expect(serializeForTransport(store().document!)).toContain("Fremde Fassung");
    expect(serializeForTransport(store().document!)).not.toContain("Meine Fassung");
    expect(mirror.getBinding().connectionState).toBe("connected");
    type("Danach getippt");
    expect((await autosave()).success).toBe(true);
    const written = await readFile(local("plan.md"), "utf-8");
    expect(written).toContain("Fremde Fassung");
    expect(written).toContain("Danach getippt");
    expect(written).not.toContain("Meine Fassung");
  });

  test("the conflict dialog publishes the file before it reloads", async () => {
    const app = await readFile(join(import.meta.dir, "App.tsx"), "utf-8");
    const dialog = app.slice(app.indexOf("const resolveFileConflict"), app.indexOf("const refreshRemoteWorkspaces"));
    expect(dialog.indexOf("publishFileOverRoom(")).toBeGreaterThan(0);
    expect(dialog.indexOf("publishFileOverRoom(")).toBeLessThan(dialog.indexOf("loadFile(pending.filename"));
  });

  test("a file that did not reach the room is reported, so nothing is reloaded", async () => {
    const mirror = await conflicted();
    expect(await publishFileOverRoom(access("plan.md"), {
      getBinding: () => mirror.getBinding(),
      handleLocalMarkdown: async () => ({ kind: "offline" }),
      resolveConflictUsingLocalMarkdown: async () => ({ kind: "offline" }),
    })).toBe(false);
    expect((await autosave()).success).toBe(false);
  });
});
