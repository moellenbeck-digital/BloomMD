import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { findSharedLocalFile, remoteNotesAreShared, sharedBindingsAfterDelete, sharedBindingsAfterRename } from "./shared-local-file";

const workspace = join("/", "tmp", "bloommd-ws");
type Settings = Parameters<typeof findSharedLocalFile>[0];
const binding = (connectionState: string) => ({ connectionState }) as never;
const file = (localFilename: string, state = "connected"): Settings => ({
  sharedDocumentBindings: [{ localFilename, profileId: "p", binding: binding(state) }],
});
const folder: Settings = {
  sharedFolderBindings: [{ id: "f", folderPath: join(workspace, "Team"), profileId: "p", files: [{ relativePath: "sub/plan.md", binding: binding("connected") }] } as never],
};

const isShared = (...args: Parameters<typeof findSharedLocalFile>) => Boolean(findSharedLocalFile(...args));

describe("shared or not (#1285)", () => {
  test("without a binding the note is not shared", () => {
    expect(isShared({}, workspace, "note.md")).toBe(false);
    expect(isShared(file("other.md"), workspace, "note.md")).toBe(false);
  });

  test("a shared file is found by filename, also after the share was revoked", () => {
    expect(isShared(file("a/note.md"), workspace, "a/note.md")).toBe(true);
    expect(isShared(file("note.md", "revoked"), workspace, "note.md")).toBe(true);
  });

  test("a folder share covers its published files in subfolders, and nothing else", () => {
    expect(isShared(folder, workspace, "Team/sub/plan.md")).toBe(true);
    expect(isShared(folder, workspace, join(workspace, "Team", "sub", "plan.md"))).toBe(true);
    expect(isShared(folder, workspace, "Team/sub/new.md")).toBe(false);
    expect(isShared(folder, workspace, "sub/plan.md")).toBe(false);
    expect(isShared(folder, join(workspace, "Team"), "sub/plan.md")).toBe(true);
  });

  test("a renamed shared file takes its binding with it, a deleted one gives it up", () => {
    expect(sharedBindingsAfterRename(file("note.md"), workspace, "note.md", "new.md")?.sharedDocumentBindings?.[0]?.localFilename).toBe("new.md");
    expect(sharedBindingsAfterDelete(file("note.md"), workspace, "note.md")?.sharedDocumentBindings).toEqual([]);
    expect(sharedBindingsAfterRename(file("other.md"), workspace, "note.md", "new.md")).toBeUndefined();
    expect(sharedBindingsAfterDelete(file("other.md"), workspace, "note.md")).toBeUndefined();
  });

  test("in a folder share the path follows the rename, and a delete leaves a conflict to decide", () => {
    const withPaths: Settings = { sharedFolderBindings: [{ ...folder.sharedFolderBindings![0]!, knownPaths: ["sub/plan.md"] }] };
    const renamed = sharedBindingsAfterRename(withPaths, workspace, "Team/sub/plan.md", "Team/sub/new.md")!.sharedFolderBindings![0]!;
    expect(renamed.files[0]!.relativePath).toBe("sub/new.md");
    expect(renamed.knownPaths).toEqual(["sub/new.md"]);
    expect(sharedBindingsAfterRename(withPaths, workspace, "Team/sub/plan.md", "outside.md")).toBeUndefined();
    expect(sharedBindingsAfterDelete(withPaths, workspace, "Team/sub/plan.md")!.sharedFolderBindings![0]!.files[0]!.binding.connectionState).toBe("conflict");
  });

  test("server notes count as shared only with a sync server", () => {
    expect(remoteNotesAreShared({ type: "remote", syncUrl: "ws://sync" })).toBe(true);
    expect(remoteNotesAreShared({ type: "remote", syncUrl: "" })).toBe(false);
    expect(remoteNotesAreShared({ type: "remote" })).toBe(false);
    expect(remoteNotesAreShared({ type: "local" })).toBe(false);
  });
});
