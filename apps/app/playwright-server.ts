/** Keep-alive of the test servers; why: `scripts/next-keep-alive.cjs` (#1255). The path is relative to the app folder. */
const DEV_KEEP_ALIVE = "--require ../../scripts/next-keep-alive.cjs";

/**
 * Heap ceiling (MB) of the CI dev server. A suite that compiles many routes (the agent-gate cloud suite, with `/mcp` and the
 * knowledge tools since #1301) sets `PLAYWRIGHT_NODE_HEAP_MB` higher; Next restarts the server when it nears the ceiling,
 * which breaks the request in flight.
 */
const CI_HEAP_MB = () => process.env.PLAYWRIGHT_NODE_HEAP_MB?.trim() || "6144";

// Only test.trace is used by scripts/qa/first-failure.ts. Capturing the DOM and network
// of every client on every first attempt pushed the offline suite past its budget (#1510).
export const firstFailureTrace = {
  mode: "retain-on-first-failure",
  screenshots: false,
  snapshots: false,
  sources: false,
  attachments: false,
} as const;

export function nextDevCommand(port: number): string {
  // The E2E auth bypass is deliberately unavailable in production. Use webpack in
  // CI (Turbopack can serve a partially initialised route tree at startup), but lift
  // Node's default heap ceiling: a long suite compiles many app routes and otherwise
  // makes Next restart the development server mid-run.
  return process.env.CI
    ? `NODE_OPTIONS='--max-old-space-size=${CI_HEAP_MB()} ${DEV_KEEP_ALIVE}' bunx next dev --webpack -p ${port}`
    : `NODE_OPTIONS="$NODE_OPTIONS ${DEV_KEEP_ALIVE}" bun run dev -- -p ${port}`;
}

export function nextServerCommand(port: number): string {
  if (process.env.PLAYWRIGHT_SERVER_MODE === "production") return `bunx next start -p ${port} --keepAliveTimeout 65000`;
  return nextDevCommand(port);
}

export const E2E_ROUTE_WARMUP_PATHS = [
  "/login",
  "/signup",
  "/app",
  "/api/mindmaps",
  "/api/mindmaps/__e2e-route-warmup__.md",
] as const;

/**
 * Routes the Wiki page needs before its first test (#495). `next dev` compiles each on first use,
 * and the readiness probe `/api/wiki` covers neither. Left to the first test, both compiles run
 * inside its 30 s budget. The page requests `/api/wiki/proposals` itself, and compiling that route
 * while the page is open also makes the dev client reload it.
 */
export const WIKI_ROUTE_WARMUP_PATHS = ["/wiki", "/api/wiki/proposals"] as const;

/**
 * Routes of the offline conflict E2E in cloud mode (#492, `playwright.offline-cloud.config.ts`): real auth,
 * workspace panels and the sync ticket. A cold `next dev --webpack` compiles each of them on first use; without
 * warming, the first test hits them while other routes are still compiling and client A can stay on "Loading...".
 * A GET compiles a POST-only route too (it answers 405); without a session the API routes answer 401.
 */
const E2E_WARMUP_WORKSPACE = "00000000-0000-0000-0000-000000000000";
export const OFFLINE_CLOUD_ROUTE_WARMUP_PATHS = [
  ...E2E_ROUTE_WARMUP_PATHS,
  "/api/config",
  "/api/auth/signup",
  "/api/auth/verify-email",
  "/api/auth/login",
  "/api/sync-ticket",
  "/api/mindmaps/__e2e-route-warmup__.md/history",
  `/api/workspaces/${E2E_WARMUP_WORKSPACE}/agents`,
  `/api/workspaces/${E2E_WARMUP_WORKSPACE}/agent-tasks`,
  `/api/workspaces/${E2E_WARMUP_WORKSPACE}/agent-events`,
  "/api/account/delete",
] as const;

export async function warmNextDevRoutes(baseUrl: string, paths: readonly string[] = E2E_ROUTE_WARMUP_PATHS): Promise<void> {
  for (const path of paths) {
    const response = await fetch(new URL(path, baseUrl));
    await response.arrayBuffer();
  }
}
