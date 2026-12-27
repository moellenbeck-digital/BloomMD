import { describe, expect, test } from "bun:test";
import { parseFile } from "@bloommd/core/browser";
import { MobileRemoteClient } from "./remote-client";

describe("MobileRemoteClient", () => {
  test("normalizes the server URL and sends a bearer token", async () => {
    const client = new MobileRemoteClient({ baseUrl: "https://bloommd.app///", accessToken: "token" });
    const originalFetch = globalThis.fetch;
    let requestedUrl = "";
    let requestedHeaders: HeadersInit | undefined;
    globalThis.fetch = (async (input, init) => {
      requestedUrl = String(input);
      requestedHeaders = init?.headers;
      return new Response(JSON.stringify({ files: [] }), { status: 200, headers: { "Content-Type": "application/json" } });
    }) as typeof fetch;
    try {
      await expect(client.list()).resolves.toEqual([]);
      expect(requestedUrl).toBe("https://bloommd.app/api/mindmaps");
      expect(new Headers(requestedHeaders).get("Authorization")).toBe("Bearer token");
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

// #1285: a save to the server names the version it started from.
describe("MobileRemoteClient file conflicts", () => {
  test("write sends the base revisions and reports the other version on 409", async () => {
    const client = new MobileRemoteClient({ baseUrl: "https://bloommd.test", accessToken: "t" });
    const originalFetch = globalThis.fetch;
    let body: Record<string, unknown> = {};
    globalThis.fetch = (async (_input, init) => {
      body = JSON.parse(String(init?.body));
      return Response.json({ conflict: { markdown: "# Fremd\n", version: null } }, { status: 409 });
    }) as typeof fetch;
    try {
      const error = await client.write(parseFile("plan.md", "# Plan\n"), { baseRevisions: ["r1"] }).catch((caught: unknown) => caught);
      expect(body.baseRevisions).toEqual(["r1"]);
      expect(error).toMatchObject({ theirs: "# Fremd\n" });
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
