import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { isSharedLocalNote, remoteNotesAreShared } from "./shared-local-file";

const workspace = join("/", "tmp", "bloommd-ws");
type Settings = Parameters<typeof isSharedLocalNote>[0];
const binding = (connectionState: string) => ({ connectionState }) as never;
const file = (localFilename: string, state = "connected"): Settings => ({
  sharedDocumentBindings: [{ localFilename, profileId: "p", binding: binding(state) }],
});
const folder: Settings = {
  sharedFolderBindings: [{ id: "f", folderPath: join(workspace, "Team"), profileId: "p", files: [{ relativePath: "sub/plan.md", binding: binding("connected") }] } as never],
};

describe("shared or not (#1285)", () => {
  test("without a binding the note is not shared", () => {
    expect(isSharedLocalNote({}, workspace, "note.md")).toBe(false);
    expect(isSharedLocalNote(file("other.md"), workspace, "note.md")).toBe(false);
  });

  test("a shared file is found by filename and by absolute path, also after the share was revoked", () => {
    expect(isSharedLocalNote(file("a/note.md"), workspace, "a/note.md")).toBe(true);
    expect(isSharedLocalNote(file("a/note.md"), workspace, join(workspace, "a", "note.md"))).toBe(true);
    expect(isSharedLocalNote(file("note.md", "revoked"), workspace, "note.md")).toBe(true);
  });

  test("a folder share covers its published files in subfolders, and nothing else", () => {
    expect(isSharedLocalNote(folder, workspace, "Team/sub/plan.md")).toBe(true);
    expect(isSharedLocalNote(folder, workspace, join(workspace, "Team", "sub", "plan.md"))).toBe(true);
    expect(isSharedLocalNote(folder, workspace, "Team/sub/new.md")).toBe(false);
    expect(isSharedLocalNote(folder, workspace, "sub/plan.md")).toBe(false);
    expect(isSharedLocalNote(folder, join(workspace, "Team"), "sub/plan.md")).toBe(true);
  });

  test("server notes count as shared only with a sync server", () => {
    expect(remoteNotesAreShared({ type: "remote", syncUrl: "ws://sync" })).toBe(true);
    expect(remoteNotesAreShared({ type: "remote", syncUrl: "" })).toBe(false);
    expect(remoteNotesAreShared({ type: "remote" })).toBe(false);
    expect(remoteNotesAreShared({ type: "local" })).toBe(false);
  });
});
