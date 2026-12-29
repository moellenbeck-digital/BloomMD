import { readFile } from "node:fs/promises";
import { basename } from "node:path";
import { importOpml, OpmlError, parseFile } from "@bloommd/core";
import { workspaceLoadIssue, type WorkspaceLoadIssue } from "../shared/workspace-load-issue";

export type ImportSource =
  | { sourceName: string; content: string }
  | { filePath: null; error?: string; loadIssue?: WorkspaceLoadIssue };

/** Reads the file picked for import as Markdown; a refused file says why, without its source path. */
export async function readImportSource(srcPath: string): Promise<ImportSource> {
  let content = await readFile(srcPath, "utf-8");
  let sourceName = basename(srcPath) || "imported.md";
  if (/\.opml$/i.test(sourceName)) {
    // OPML becomes a new Markdown map; the title follows the file name, as for .md files.
    try {
      content = importOpml(content).markdown;
    } catch (err) {
      if (!(err instanceof OpmlError)) throw err;
      console.error("[BloomMD] OPML import failed:", err);
      return { filePath: null, error: err.message };
    }
    sourceName = sourceName.replace(/\.opml$/i, ".md");
  }
  try {
    parseFile(sourceName, content);
  } catch (err) {
    const loadIssue = workspaceLoadIssue(sourceName, err);
    if (loadIssue.kind !== "yaml") throw err;
    return { filePath: null, loadIssue };
  }
  return { sourceName, content };
}
