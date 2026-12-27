import { afterEach, describe, expect, test } from "bun:test";
import { E2E_ROUTE_WARMUP_PATHS, OFFLINE_CLOUD_ROUTE_WARMUP_PATHS, nextDevCommand, nextServerCommand, warmNextDevRoutes } from "./playwright-server";

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe("Playwright Next server", () => {
  test("starts the compiled app when CI explicitly selects production mode", () => {
    const previousMode = process.env.PLAYWRIGHT_SERVER_MODE;
    process.env.PLAYWRIGHT_SERVER_MODE = "production";

    try {
      expect(nextServerCommand(3211)).toBe("bunx next start -p 3211 --keepAliveTimeout 65000");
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

describe("keep-alive of the test servers (#1255)", () => {
  test("every dev command preloads the longer keep-alive", () => {
    const previous = process.env.CI;
    try {
      for (const ci of ["1", undefined]) {
        if (ci === undefined) delete process.env.CI;
        else process.env.CI = ci;
        expect(nextDevCommand(3211)).toContain("--require ../../scripts/next-keep-alive.cjs");
      }
    } finally {
      if (previous === undefined) delete process.env.CI;
      else process.env.CI = previous;
    }
  });

  test("a Node server started with the preload announces 65 s instead of 5 s", () => {
    const script = `
      const http = require("node:http");
      const server = http.createServer((req, res) => res.end("ok"));
      server.listen(0, () => {
        http.get({ port: server.address().port, agent: new http.Agent({ keepAlive: true }) }, (res) => {
          process.stdout.write(String(res.headers["keep-alive"]));
          process.exit(0);
        });
      });`;
    const preload = `${import.meta.dir}/../../scripts/next-keep-alive.cjs`;
    const run = Bun.spawnSync(["node", "--require", preload, "-e", script]);

    expect(run.stdout.toString()).toBe("timeout=65");
  });
});
