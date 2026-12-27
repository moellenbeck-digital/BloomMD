import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { documentToYDoc, hashSharedDocumentMarkdown, parseFile, serializeForTransport, serializeToMarkdown, SharedDocumentMirror } from "@bloommd/core";
import { FileStore } from "@bloommd/core/file-store";
import { fileBaseRevisions, useMindMapStore } from "@bloommd/ui";
import { readLocalNote, saveLocalNote } from "../bun/local-note";
import { publishSharedFile, sharedMirrorFile } from "./shared-mirror-file";

// #1285: a shared note with a connected room. The desktop writes the file itself, so it must still
// notice a foreign change, and must not take its own mirror writes for one.
describe("shared local note with a connected room", () => {
  let dir = "";
  let files: FileStore;
  const read = "---\ntitle: Plan\nid: plan-1\n---\n\n# Plan <!-- bloommd:id=root -->\n\nStand beim Laden\n";
  const file = () => join(dir, "plan.md");
  const store = () => useMindMapStore.getState();

  const open = async () => {
    const doc = await readLocalNote(files, "plan.md");
    return { ...doc, nodes: Object.fromEntries(doc.nodes) };
  };
  const adopt = (revision: string | undefined) => {
    if (revision) store().setFileRevision(store().document!.filePath, revision);
  };
  const autosave = () => {
    // Nothing listens at the test address: state the status of a joined room right before the save.
    useMindMapStore.setState({ syncStatus: "connected" });
    const doc = store().document!;
    return saveLocalNote(files, file(), serializeToMarkdown(doc), fileBaseRevisions(doc));
  };
  const mirrorFor = () => {
    const access = { open, adopt, save: (markdown: string) => saveLocalNote(files, file(), markdown) };
    return new SharedDocumentMirror({
      binding: {
        schemaVersion: 1, documentId: "plan-1", workspaceId: "w1", cloudFilename: "plan.md",
        lastAcknowledgedMarkdownHash: hashSharedDocumentMarkdown(serializeForTransport(store().document!)),
        lastKnownCloudVersion: 1, connectionState: "connected",
      },
      hashMarkdown: hashSharedDocumentMarkdown,
      file: sharedMirrorFile(access),
      publishLocalMarkdown: async (markdown, version) => {
        documentToYDoc(parseFile(file(), markdown), store().yDoc!);
        return { kind: "acknowledged", cloudVersion: version };
      },
    });
  };
  const roomText = () => serializeForTransport(store().document!);
  const changed = (text: string) => read.replace("Stand beim Laden", text);

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "bloommd-shared-mirror-"));
    files = new FileStore({ baseDir: dir });
    await writeFile(file(), read);
    store().setDocument(await readLocalNote(files, "plan.md"));
    store().connectSyncUrl("ws://127.0.0.1:1/ws/plan.md", undefined, undefined, { localFile: true });
  });
  afterEach(async () => {
    await store().disconnectSync();
    store().setDocument(null);
    await rm(dir, { recursive: true, force: true });
  });

  test("a foreign change to the file is a conflict for the autosave and stays", async () => {
    store().renameNode("root", "Meine Fassung");
    await writeFile(file(), changed("Fremde Fassung"));
    expect((await autosave()).success).toBe(false);
    expect(await readFile(file(), "utf-8")).toContain("Fremde Fassung");
  });

  test("a mirror write of its own is no conflict", async () => {
    const mirror = mirrorFor();
    const result = await mirror.applyRemoteMarkdown(roomText().replace("Stand beim Laden", "Stand aus dem Raum"), 2);
    expect(result.kind).toBe("mirrored");
    // Typed afterwards: the file is the mirror's version, not the one loaded at the start.
    store().renameNode("root", "Danach getippt");
    expect((await autosave()).success).toBe(true);
    expect(await readFile(file(), "utf-8")).toContain("Danach getippt");
  });

  test("a change the mirror published to the room is no conflict", async () => {
    const mirror = mirrorFor();
    await writeFile(file(), changed("Aus einem anderen Editor"));
    const result = await publishSharedFile({ open, adopt }, (markdown) => mirror.handleLocalMarkdown(markdown));
    expect(result.kind).toBe("published");
    store().renameNode("root", "Danach getippt");
    expect((await autosave()).success).toBe(true);
  });

  test("a change the mirror could not publish stays a conflict", async () => {
    await writeFile(file(), changed("Fremde Fassung"));
    const result = await publishSharedFile({ open, adopt }, async () => ({ kind: "conflict" }));
    expect(result.kind).toBe("conflict");
    expect((await autosave()).success).toBe(false);
  });
});
