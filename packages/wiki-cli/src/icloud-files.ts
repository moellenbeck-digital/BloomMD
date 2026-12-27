/**
 * iCloud keeps rarely used files only in the cloud (`dataless`). Opening one can fail with EDEADLK
 * (#1257). The file is then requested and the access repeated a few times; if that does not help, the
 * error names the file, the reason and the remedy.
 */
import { execFile } from "node:child_process";

export interface ICloudAccess {
  /** Pauses before each repetition. */
  retryDelaysMs: readonly number[];
  /** Asks iCloud to fetch the file; it only starts the download. */
  download(path: string): Promise<void>;
}

export const ICLOUD_ACCESS: ICloudAccess = {
  retryDelaysMs: [250, 500, 1_000, 2_000, 4_000],
  download(path) {
    if (process.platform !== "darwin") return Promise.resolve();
    return new Promise((done) => {
      execFile("brctl", ["download", path], { timeout: 5_000 }, (error) => {
        // The repetitions decide; the message they end in tells the user what to run.
        if (error) process.stderr.write(`[BloomMD] brctl download failed (${error.code ?? "no exit code"}).\n`);
        done();
      });
    });
  },
};

/** The command that fetches `path` by hand, safe to paste into a shell. */
export function downloadHint(path: string): string {
  return `brctl download '${path.replace(/'/g, `'\\''`)}'`;
}

export class VaultFileNotDownloadedError extends Error {
  constructor(label: string, path: string) {
    super(`„${label}“ liegt nur in iCloud und ließ sich nicht laden (EDEADLK); an der Datei wurde nichts geändert. Abhilfe: ${downloadHint(path)} , kurz warten, wiederholen. / "${label}" is only in iCloud and could not be downloaded (EDEADLK); the file was not changed. Remedy: run the command above, wait a moment, try again.`);
    this.name = "VaultFileNotDownloadedError";
  }
}

export function isNotDownloaded(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const { code, errno } = error as NodeJS.ErrnoException;
  // Node has no name for errno 11 of macOS in every version ("Unknown system error -11").
  return code === "EDEADLK" || error.message.startsWith("EDEADLK") || (process.platform === "darwin" && errno === -11);
}

/** `operation` must be safe to repeat: a read, or a write that leaves the target alone when it fails. */
export async function withICloudDownload<T>(label: string, path: string, operation: () => Promise<T>, access: ICloudAccess = ICLOUD_ACCESS): Promise<T> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await operation();
    } catch (error) {
      if (!isNotDownloaded(error)) throw error;
      const delay = access.retryDelaysMs[attempt];
      if (delay === undefined) throw new VaultFileNotDownloadedError(label, path);
      if (attempt === 0) await access.download(path);
      await new Promise((done) => setTimeout(done, delay));
    }
  }
}
