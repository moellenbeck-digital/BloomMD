import { CString, dlopen, ptr } from "bun:ffi";
import { dirname, join } from "node:path";

// Electrobun 1.18 does not expose NSOpenPanel.canCreateDirectories. The small native
// extension keeps the standard app-modal panel and is signed with the other macOS libraries.
function loadMacDialogs() {
  return dlopen(join(dirname(process.execPath), "libBloomMDDialogs.dylib"), {
    bloommdOpenFolder: { args: ["cstring"], returns: "bool" },
    bloommdTakeFolderResult: { args: [], returns: "ptr" },
    bloommdFreeFolderResult: { args: ["ptr"], returns: "void" },
  });
}

// Keep the library loaded: its AppKit completion handler runs on the native main thread.
let macDialogs: ReturnType<typeof loadMacDialogs> | undefined;

export function parseFolderSelection(output: string): string[] {
  const selection: unknown = JSON.parse(output);
  if (selection && typeof selection === "object" && "error" in selection && typeof selection.error === "string") {
    throw new Error(selection.error);
  }
  if (!Array.isArray(selection) || selection.length > 1 || selection.some((path: unknown) => typeof path !== "string" || !path.startsWith("/") || path.includes("\0"))) {
    throw new Error("The folder dialog returned an invalid selection.");
  }
  return selection as string[];
}

/** A native, app-modal picker; its asynchronous completion never blocks Bun or the RPC reply. */
export async function openFolderDialog(startingFolder: string): Promise<string[]> {
  if (process.platform !== "darwin") {
    const { Utils } = await import("electrobun/bun");
    return Utils.openFileDialog({ startingFolder, canChooseFiles: false, canChooseDirectory: true, allowsMultipleSelection: false });
  }
  if (startingFolder.includes("\0")) throw new Error("Invalid starting folder.");
  const library = macDialogs ??= loadMacDialogs();
  const pathBytes = Buffer.from(`${startingFolder}\0`);
  if (!library.symbols.bloommdOpenFolder(ptr(pathBytes))) throw new Error("A folder dialog is already open.");
  // AppKit owns the dialog on its main thread. Poll its completed result from Bun instead of
  // invoking a JavaScript callback on that foreign thread. A person may take as long as needed.
  return new Promise((resolve, reject) => {
    const timer = setInterval(() => {
      const result = library.symbols.bloommdTakeFolderResult();
      if (!result) return;
      clearInterval(timer);
      try {
        resolve(parseFolderSelection(new CString(result).toString()));
      } catch (error) {
        reject(error);
      } finally {
        library.symbols.bloommdFreeFolderResult(result);
      }
    }, 50);
  });
}
