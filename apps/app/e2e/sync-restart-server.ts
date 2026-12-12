import { spawn, type Subprocess } from "bun";
import { resolve } from "node:path";

/**
 * Sync server for the offline E2E that a test can restart (#493).
 *
 * Runs the real sync server (`packages/sync`) as a child process on `SYNC_PORT` and listens on
 * `SYNC_RESTART_CONTROL_PORT` (127.0.0.1 only, default 4622) for `POST /restart`: the child gets
 * SIGTERM (the graceful shutdown of a deploy), the wrapper waits for its exit, starts a new process
 * with the same environment and answers once the new process reports healthy. Nothing is kept in memory across the restart; the
 * new process only has what the old one left on disk. Needs nothing but Bun, so it also runs in CI.
 */

const syncPort = Number(process.env.SYNC_PORT ?? 4612);
// Not `SYNC_PORT + 1`: 4613 is the sync port of the @t346 run (`playwright.offline-t346.config.ts`).
const controlPort = Number(process.env.SYNC_RESTART_CONTROL_PORT ?? 4622);
const syncDir = resolve(import.meta.dir, "../../../packages/sync");

let child: Subprocess | null = null;
let restarts = 0;

function start(): Subprocess {
  return spawn(["bun", "run", "src/index.ts"], { cwd: syncDir, env: process.env, stdout: "inherit", stderr: "inherit" });
}

async function waitForHealth(timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let lastError: unknown = null;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://localhost:${syncPort}/health`);
      if (response.ok) return;
      lastError = new Error(`health ${response.status}`);
    } catch (error) {
      lastError = error;
    }
    await Bun.sleep(100);
  }
  throw new Error(`sync server not healthy after ${timeoutMs} ms: ${lastError instanceof Error ? lastError.message : String(lastError)}`);
}

async function restart(): Promise<{ restarts: number; exitCode: number | null; pid: number }> {
  const previous = child;
  let exitCode: number | null = null;
  if (previous) {
    previous.kill("SIGTERM");
    exitCode = await previous.exited;
  }
  child = start();
  await waitForHealth(30_000);
  restarts += 1;
  return { restarts, exitCode, pid: child.pid };
}

child = start();

// Only reachable from this machine: the endpoint restarts the server without any check.
Bun.serve({
  hostname: "127.0.0.1",
  port: controlPort,
  async fetch(request) {
    const { pathname } = new URL(request.url);
    if (request.method === "POST" && pathname === "/restart") {
      try {
        return Response.json(await restart());
      } catch (error) {
        return Response.json({ error: error instanceof Error ? error.message : String(error) }, { status: 500 });
      }
    }
    return new Response("not found", { status: 404 });
  },
});

for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.once(signal, async () => {
    child?.kill(signal);
    await child?.exited;
    process.exit(0);
  });
}
