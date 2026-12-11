import { afterEach, describe, expect, test } from "bun:test";
import { E2E_ROUTE_WARMUP_PATHS, OFFLINE_CLOUD_ROUTE_WARMUP_PATHS, nextServerCommand, warmNextDevRoutes } from "./playwright-server";

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe("Playwright Next server", () => {
  test("starts the compiled app when CI explicitly selects production mode", () => {
    const previousMode = process.env.PLAYWRIGHT_SERVER_MODE;
    process.env.PLAYWRIGHT_SERVER_MODE = "production";

    try {
      expect(nextServerCommand(3211)).toBe("bunx next start -p 3211");
    } finally {
      if (previousMode === undefined) delete process.env.PLAYWRIGHT_SERVER_MODE;
      else process.env.PLAYWRIGHT_SERVER_MODE = previousMode;
    }
  });

  test("warms app and dynamic API routes sequentially before browser tests", async () => {
    const requests: string[] = [];
    globalThis.fetch = (async (input: URL | RequestInfo) => {
      requests.push(String(input));
      return new Response("ready");
    }) as typeof fetch;

    await warmNextDevRoutes("http://localhost:3211");

    expect(requests).toEqual(E2E_ROUTE_WARMUP_PATHS.map((path) => `http://localhost:3211${path}`));
  });

  test("warms the auth, sync ticket, history and workspace routes of the offline cloud run (#492)", async () => {
    const requests: string[] = [];
    globalThis.fetch = (async (input: URL | RequestInfo) => {
      requests.push(new URL(String(input)).pathname);
      return new Response("ready");
    }) as typeof fetch;

    await warmNextDevRoutes("http://localhost:3614", OFFLINE_CLOUD_ROUTE_WARMUP_PATHS);

    expect(requests).toEqual([...OFFLINE_CLOUD_ROUTE_WARMUP_PATHS]);
    for (const path of ["/app", "/login", "/signup", "/api/config", "/api/auth/login", "/api/sync-ticket", "/api/mindmaps/__e2e-route-warmup__.md/history"]) {
      expect(requests).toContain(path);
    }
    expect(requests.some((path) => /^\/api\/workspaces\/[^/]+\/agent-events$/.test(path))).toBe(true);
  });

  test("warms a caller-supplied route list instead of the default one", async () => {
    const requests: string[] = [];
    globalThis.fetch = (async (input: URL | RequestInfo) => {
      requests.push(String(input));
      return new Response("ready");
    }) as typeof fetch;

    await warmNextDevRoutes("http://localhost:3513", ["/account", "/api/auth/signup"]);

    expect(requests).toEqual(["http://localhost:3513/account", "http://localhost:3513/api/auth/signup"]);
  });
});
