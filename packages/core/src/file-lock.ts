/**
 * A lock between processes for "read, check, write" on one file (#1260). Node and Bun, no dependency.
 *
 * The lock files live on this machine, outside the vault (`/tmp/bloommd-locks-<user id>`, on Windows
 * `~/.bloommd/locks`; `BLOOMMD_LOCK_DIR` overrides both): iCloud and Obsidian never see them. If the
 * folder in `/tmp` cannot be taken, all writers of the account use `.bloommd/locks-fallback` in its home.
 *
 * Not covered:
 * - Processes on other machines that sync the same folder.
 * - Processes that do not see the same lock folder: another user account on a shared vault, another
 *   value of `BLOOMMD_LOCK_DIR`, a container or sandbox with its own `/tmp`. Two accounts that point
 *   `BLOOMMD_LOCK_DIR` at one folder do not share it either: it is created for its owner only, so the
 *   second one cannot use it.
 * - A live holder is judged dead by a process that cannot see it: containers or Linux sandboxes with
 *   their own process ids, the same host name and a shared lock folder. On Linux a jump of the system
 *   clock can also change the reported start time.
 * - A holder judged by its heartbeat (another host name, e.g. the machine was renamed) and silent for
 *   60 s is taken over; if it was only stalled, it still writes afterwards.
 *
 * Per locked file there is one folder with numbered claims. The highest number is the holder; a claim
 * renamed to `<n>.free` was released. A claim is created exclusively, so of several waiters exactly one
 * gets the next number, and no waiter ever removes another one's claim. A holder that died is passed
 * over; a holder that is alive is never overrun, however slow it is.
 */
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { chmod, link, lstat, mkdir, readdir, readFile, realpath, rename, rm, stat, utimes, writeFile } from "node:fs/promises";
import { homedir, hostname } from "node:os";
import { basename, dirname, join, resolve } from "node:path";

/** How long to wait for a holder that is alive before giving up. */
const WAIT_MS = 30_000;
/** Holders on another host (a lock folder shared between containers) are judged by their heartbeat. */
const HEARTBEAT_MS = 5_000;
const HEARTBEAT_STALE_MS = 60_000;

/** The lock folder cannot be used (not writable, or not a folder of this user). */
export class FileLockUnavailableError extends Error {}

/** Another live process kept the lock too long. */
export class FileLockTimeoutError extends Error {}

export interface FileLockOptions {
  waitMs?: number;
}

interface Holder {
  pid: number;
  host: string;
  /** When the process started, as the system reports it; tells a reused process id apart. */
  started: string | null;
}

/**
 * Built from the user id alone: agents are started with their own `HOME` (and `TMPDIR`) and must
 * still meet in the same folder. Neither `os.homedir()` nor, under Bun, `os.userInfo().homedir`
 * would do: both follow `HOME`.
 */
export function fileLockDirectory(): string {
  if (process.env.BLOOMMD_LOCK_DIR) return process.env.BLOOMMD_LOCK_DIR;
  // Windows has no user id; its home folder does not come from `HOME`.
  const uid = process.getuid?.();
  return uid === undefined ? join(homedir(), ".bloommd", "locks") : `/tmp/bloommd-locks-${uid}`;
}

class ForeignFolderError extends Error {
  readonly code = "EACCES";
}

/** `/tmp` is writable for everyone: a default folder must be a real folder of this user, closed to others. */
async function prepareOwnFolder(directory: string): Promise<void> {
  await mkdir(directory, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "EEXIST") throw error;
  });
  const info = await lstat(directory);
  if (!info.isDirectory() || info.uid !== process.getuid!()) throw new ForeignFolderError("Not a folder of this user.");
  if (info.mode & 0o077) await chmod(directory, 0o700);
}

let ownHome: Promise<string | null> | undefined;

/**
 * The home folder of the account as the user database has it, null when it cannot be asked. Again not
 * `os.homedir()` or `os.userInfo()`: every writer of one account has to get the same answer.
 */
export function accountHome(): Promise<string | null> {
  return (ownHome ??= new Promise((done) => {
    const [command, args] = process.platform === "linux" ? ["/usr/bin/getent", ["passwd", String(process.getuid?.())]] : ["/usr/bin/id", ["-P"]];
    execFile(command as string, args as string[], (error, stdout) => {
      // Both print a passwd line; the home folder is the second last field.
      const home = error ? undefined : stdout.trim().split(":").at(-2);
      done(home?.startsWith("/") ? home : null);
    });
  }));
}

/**
 * `primary`, unless that name is taken by something that is not a folder of this user: then the
 * fallback folder in the account's home. Once the fallback exists it stays in use, so writers do not
 * split up when `primary` becomes free again.
 */
export async function chooseLockDirectory(primary: string, home: string | null): Promise<string> {
  const fallback = home === null ? null : join(home, ".bloommd", "locks-fallback");
  if (fallback === null || !(await stat(fallback).then((info) => info.isDirectory(), () => false))) {
    try {
      await prepareOwnFolder(primary);
      return primary;
    } catch (error) {
      if (fallback === null || !(error instanceof ForeignFolderError)) throw error;
      await mkdir(dirname(fallback), { recursive: true, mode: 0o700 });
    }
  }
  await prepareOwnFolder(fallback);
  return fallback;
}

/** The start time of a running process, "" for a zombie, null when the system cannot tell. */
function processStart(pid: number): Promise<string | null> {
  if (process.platform === "win32") return Promise.resolve(null);
  return new Promise((done) => {
    execFile("ps", ["-o", "stat=,lstart=", "-p", String(pid)], { env: { ...process.env, LC_ALL: "C", TZ: "UTC" } }, (error, stdout) => {
      const [state, ...start] = stdout.trim().split(/\s+/);
      if (error || !state) return done(null);
      done(state.startsWith("Z") ? "" : start.join(" "));
    });
  });
}

let ownStart: Promise<string | null> | undefined;

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

async function isDead(claim: string, checkStart: boolean): Promise<boolean> {
  let holder: Holder | null = null;
  try {
    holder = JSON.parse(await readFile(claim, "utf8")) as Holder;
  } catch (error) {
    // Released in between: the next look at the folder sees it.
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
  }
  if (holder && holder.host === hostname()) {
    if (!isRunning(holder.pid)) return true;
    if (!checkStart || holder.started === null) return false;
    const started = await processStart(holder.pid);
    return started !== null && started !== holder.started;
  }
  const info = await stat(claim).catch(() => null);
  return info !== null && Date.now() - info.mtimeMs > HEARTBEAT_STALE_MS;
}

/** Creates `claim` with its content in one step; false when it already exists. */
async function createClaim(folder: string, claim: string, content: string): Promise<boolean> {
  const draft = join(folder, `.${randomUUID()}`);
  await writeFile(draft, content, "utf8");
  try {
    await link(draft, claim);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "EEXIST") return false;
    if (code !== "ENOTSUP" && code !== "EPERM" && code !== "ENOSYS") throw error;
    // No hard links on this file system.
    return writeFile(claim, content, { flag: "wx" }).then(() => true, (failure: NodeJS.ErrnoException) => {
      if (failure.code === "EEXIST") return false;
      throw failure;
    });
  } finally {
    await rm(draft, { force: true });
  }
}

async function claims(folder: string): Promise<Array<{ number: number; free: boolean }>> {
  return (await readdir(folder))
    .flatMap((name) => {
      const match = /^(\d+)(\.free)?$/.exec(name);
      return match ? [{ number: Number(match[1]), free: Boolean(match[2]) }] : [];
    })
    .sort((a, b) => a.number - b.number || Number(a.free) - Number(b.free));
}

/** How often a name that is there is asked for again before the answer counts. */
const RESOLVE_ATTEMPTS = 20;

/**
 * `realpath`; null when nothing has that name. A save replaces a file by renaming over it, and Bun on
 * Linux can then report "not found" for a name that exists throughout: as long as something is there,
 * it is asked again, a limited number of times. A link without a target keeps failing and throws.
 */
export async function realPathOf(path: string, ask: (path: string) => Promise<string> = (name) => realpath(name)): Promise<string | null> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await ask(path);
    } catch (error) {
      if (!(await lstat(path).then(() => true, () => false))) return null;
      if (attempt >= RESOLVE_ATTEMPTS) throw error;
      await new Promise((done) => setTimeout(done, attempt < 5 ? 0 : 2));
    }
  }
}

/** One name for every spelling of a file: links to folders and files resolved, case and Unicode form folded. */
async function lockKey(path: string): Promise<string> {
  // A link to a file stands for the file; a path that does not exist yet is resolved by its folders.
  const full = (await realPathOf(path).catch(() => null)) ?? resolve(path);
  const missing: string[] = [];
  let existing = dirname(full);
  let real: string | null = null;
  while ((real = await realpath(existing).catch(() => null)) === null && dirname(existing) !== existing) {
    missing.unshift(basename(existing));
    existing = dirname(existing);
  }
  const name = join(real ?? existing, ...missing, basename(full)).normalize("NFC").toLowerCase();
  return createHash("sha256").update(name).digest("hex").slice(0, 32);
}

function timedOut(path: string, waitMs: number, folder: string): FileLockTimeoutError {
  return new FileLockTimeoutError(`${basename(path)} is being written by another process and did not become free within ${Math.round(waitMs / 1000)}s; nothing was written. Try again. (Lock: ${folder})`);
}

/** `waitMs` is the whole time the caller waits, `deadline` when it ends. */
async function acquire(path: string, waitMs: number, deadline: number): Promise<string> {
  let directory = fileLockDirectory();
  const key = await lockKey(path);
  let folder = join(directory, key);
  try {
    if (!process.env.BLOOMMD_LOCK_DIR && process.getuid) {
      directory = await chooseLockDirectory(directory, await accountHome());
      folder = join(directory, key);
    }
    await mkdir(folder, { recursive: true, mode: 0o700 });
    const probe = join(folder, `.${randomUUID()}`);
    await writeFile(probe, "", "utf8");
    await rm(probe, { force: true });
  } catch (error) {
    throw new FileLockUnavailableError(`The lock folder ${folder} cannot be used (${(error as NodeJS.ErrnoException).code ?? "unknown error"}); set BLOOMMD_LOCK_DIR to a writable folder on this machine. Nothing was written.`);
  }
  ownStart ??= processStart(process.pid);
  const content = JSON.stringify({ pid: process.pid, host: hostname(), started: await ownStart } satisfies Holder);
  let startChecked = Date.now();
  for (let attempt = 0; ; attempt += 1) {
    const top = (await claims(folder)).at(-1);
    let next: number | null = top === undefined ? 0 : null;
    if (top?.free) next = top.number + 1;
    else if (top) {
      // Asking for the start time runs `ps`; only do that once a holder takes unusually long.
      const checkStart = Date.now() - startChecked >= 1_000;
      if (checkStart) startChecked = Date.now();
      if (await isDead(join(folder, String(top.number)), checkStart)) next = top.number + 1;
    }
    if (next !== null) {
      const claim = join(folder, String(next));
      if (await createClaim(folder, claim, content)) {
        // The folder may have moved on since it was read: then this claim is too low and does not count.
        const now = await claims(folder);
        if (now.every((other) => other.number < next || (other.number === next && !other.free))) {
          await Promise.all(now.filter((other) => other.number < next).map((other) => rm(join(folder, other.free ? `${other.number}.free` : String(other.number)), { force: true })));
          return claim;
        }
        await rm(claim, { force: true });
      }
    }
    if (Date.now() > deadline) throw timedOut(path, waitMs, folder);
    await new Promise((done) => setTimeout(done, Math.min(5 + attempt * 2, 40) * (0.5 + Math.random())));
  }
}

/**
 * Marks the claim as released. When it cannot be renamed, a marker next to it says the same, so a
 * long running process does not keep the file locked; removing the claim is the last resort.
 */
async function release(claim: string): Promise<void> {
  try {
    await rename(claim, `${claim}.free`);
  } catch {
    try {
      await writeFile(`${claim}.free`, "", { flag: "wx" }).catch(() => rm(claim));
    } catch (error) {
      // The claim is passed over once this process ends; the write itself is done.
      console.warn("[BloomMD] Lock could not be released:", claim, (error as NodeJS.ErrnoException).code ?? "unknown error");
    }
  }
}

/** Runs `task` while no other process (or call in this one) holds the lock of `path`. Do not nest it for one file. */
export async function withFileLock<T>(path: string, task: () => Promise<T>, options: FileLockOptions = {}): Promise<T> {
  const waitMs = options.waitMs ?? WAIT_MS;
  const deadline = Date.now() + waitMs;
  let claim = await acquire(path, waitMs, deadline);
  // The path may have come to name another file while we waited (a link replaced by a file): the
  // lock just taken is then not the one a newcomer takes.
  while (basename(dirname(claim)) !== (await lockKey(path))) {
    await release(claim);
    if (Date.now() > deadline) throw timedOut(path, waitMs, dirname(claim));
    claim = await acquire(path, waitMs, deadline);
  }
  const heartbeat = setInterval(() => {
    const now = new Date();
    utimes(claim, now, now).catch((error: unknown) => console.warn("[BloomMD] Lock heartbeat failed:", (error as NodeJS.ErrnoException).code ?? "unknown error"));
  }, HEARTBEAT_MS);
  heartbeat.unref?.();
  try {
    return await task();
  } finally {
    clearInterval(heartbeat);
    await release(claim);
  }
}
