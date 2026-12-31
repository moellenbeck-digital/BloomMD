import { mkdir, writeFile } from "node:fs/promises";
import { dirname, extname } from "node:path";
import { parseFile, resolveMarkdownPath, serializeToMarkdown } from "@bloommd/core";

/** Preserve the selected folder and refuse to replace an existing note. */
export async function createLocalMindmap(baseDir: string, filename: string, markdown: string) {
  const fullPath = resolveMarkdownPath(baseDir, filename);
  const doc = parseFile(fullPath, markdown);
  await mkdir(dirname(fullPath), { recursive: true });
  await writeFile(fullPath, serializeToMarkdown(doc), { encoding: "utf8", flag: "wx" });
  return doc;
}

const MAX_NAME_ATTEMPTS = 999;

/** An import never replaces a note: `Name.md` becomes `Name (1).md`, `Name (2).md`, … (#1483). */
export async function importLocalMindmap(baseDir: string, filename: string, content: string) {
  const extension = extname(filename);
  const stem = filename.slice(0, filename.length - extension.length);
  for (let attempt = 0; attempt <= MAX_NAME_ATTEMPTS; attempt += 1) {
    try {
      return await createLocalMindmap(baseDir, attempt === 0 ? filename : `${stem} (${attempt})${extension}`, content);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  }
  throw new Error("No free file name found for the imported note.");
}
