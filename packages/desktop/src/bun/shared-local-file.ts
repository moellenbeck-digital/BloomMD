import { basename, isAbsolute, relative, resolve, sep } from "node:path";
import type { DesktopSharedDocumentInfo } from "../shared/rpc-types";
import type { DesktopSettings, DesktopSharedDocumentBinding, DesktopSharedFolderBinding } from "./settings";

export type SharedLocalFileMatch =
  | { kind: "file"; entry: DesktopSharedDocumentBinding }
  | { kind: "folder"; folder: DesktopSharedFolderBinding; file: DesktopSharedFolderBinding["files"][number] };

type BindingSettings = Pick<DesktopSettings, "sharedDocumentBindings" | "sharedFolderBindings">;
type ProfileSettings = Pick<DesktopSettings, "profiles">;

export function sharedDocumentBindingForFilename(settings: BindingSettings, localFilename: string): DesktopSharedDocumentBinding | undefined {
  return settings.sharedDocumentBindings?.find((entry) => entry.localFilename === localFilename);
}

export function sharedDocumentInfo(settings: ProfileSettings, entry: DesktopSharedDocumentBinding): DesktopSharedDocumentInfo {
  const profile = settings.profiles?.find((candidate) => candidate.id === entry.profileId);
  return {
    localFilename: entry.localFilename,
    profileId: entry.profileId,
    profileName: profile?.name ?? "Unavailable profile",
    workspaceId: entry.binding.workspaceId,
    documentId: entry.binding.documentId,
    cloudFilename: entry.binding.cloudFilename,
    lastAcknowledgedMarkdownHash: entry.binding.lastAcknowledgedMarkdownHash,
    lastKnownCloudVersion: entry.binding.lastKnownCloudVersion,
    connectionState: entry.binding.connectionState,
  };
}

/**
 * A local file is shared either on its own or as part of a published folder, never both. The
 * single-file registry is keyed relative to the open workspace folder (`workspaceDir`); a
 * published folder keeps its own absolute root, so the open file is compared by its absolute path.
 */
export function findSharedLocalFile(settings: BindingSettings, workspaceDir: string, localFilename: string): SharedLocalFileMatch | undefined {
  const entry = sharedDocumentBindingForFilename(settings, localFilename);
  if (entry) return { kind: "file", entry };
  const absolutePath = resolve(workspaceDir, localFilename);
  for (const folder of settings.sharedFolderBindings ?? []) {
    const relativePath = relative(folder.folderPath, absolutePath);
    if (!relativePath || relativePath.startsWith("..") || isAbsolute(relativePath)) continue;
    const portablePath = relativePath.split(sep).join("/");
    const file = folder.files.find((candidate) => candidate.relativePath === portablePath);
    if (file) return { kind: "folder", folder, file };
  }
  return undefined;
}

/**
 * A renamed file keeps its share (#1285): the binding follows the new name, the cloud name stays.
 * Undefined: nothing to change. A move out of the published folder is left to the folder share.
 */
export function sharedBindingsAfterRename(settings: BindingSettings, workspaceDir: string, oldFilename: string, newFilename: string): BindingSettings | undefined {
  const match = findSharedLocalFile(settings, workspaceDir, oldFilename);
  if (!match) return undefined;
  if (match.kind === "file") {
    return { sharedDocumentBindings: settings.sharedDocumentBindings!.map((entry) => entry.localFilename === oldFilename ? { ...entry, localFilename: newFilename } : entry) };
  }
  const { folder, file } = match;
  const moved = relative(folder.folderPath, resolve(workspaceDir, newFilename)).split(sep).join("/");
  if (!moved || moved.startsWith("..") || isAbsolute(moved)) return undefined;
  return { sharedFolderBindings: settings.sharedFolderBindings!.map((candidate) => candidate.id !== folder.id ? candidate : {
    ...candidate,
    files: candidate.files.map((entry) => entry.relativePath === file.relativePath ? { ...entry, relativePath: moved } : entry),
    knownPaths: [...candidate.knownPaths.filter((path) => path !== file.relativePath), moved],
  }) };
}

/**
 * A new file under the name of a deleted shared one must not go into its room unasked (#1285): the
 * share of a single file ends; a folder keeps its entry for its own question, marked as a conflict.
 */
export function sharedBindingsAfterDelete(settings: BindingSettings, workspaceDir: string, filename: string): BindingSettings | undefined {
  const match = findSharedLocalFile(settings, workspaceDir, filename);
  if (!match) return undefined;
  if (match.kind === "file") {
    return { sharedDocumentBindings: settings.sharedDocumentBindings!.filter((entry) => entry.localFilename !== filename) };
  }
  return { sharedFolderBindings: settings.sharedFolderBindings!.map((candidate) => candidate.id !== match.folder.id ? candidate : {
    ...candidate,
    files: candidate.files.map((entry) => entry.relativePath === match.file.relativePath ? { ...entry, binding: { ...entry.binding, connectionState: "conflict" as const } } : entry),
  }) };
}

/** With a sync server, server notes live in a room that others can join: they are saved as before (#1285). */
export function remoteNotesAreShared(connection: { type: string; syncUrl?: string }): boolean {
  return connection.type === "remote" && Boolean(connection.syncUrl);
}

export function sharedLocalFileInfo(settings: ProfileSettings, match: SharedLocalFileMatch, localFilename: string): DesktopSharedDocumentInfo {
  if (match.kind === "file") return sharedDocumentInfo(settings, match.entry);
  const profile = settings.profiles?.find((candidate) => candidate.id === match.folder.profileId);
  return {
    localFilename,
    profileId: match.folder.profileId,
    profileName: profile?.name ?? "Unavailable profile",
    workspaceId: match.file.binding.workspaceId,
    documentId: match.file.binding.documentId,
    cloudFilename: match.file.binding.cloudFilename,
    lastAcknowledgedMarkdownHash: match.file.binding.lastAcknowledgedMarkdownHash,
    lastKnownCloudVersion: match.file.binding.lastKnownCloudVersion,
    connectionState: match.file.binding.connectionState,
    folderShare: { id: match.folder.id, folderName: basename(match.folder.folderPath) },
  };
}
