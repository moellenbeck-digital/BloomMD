import { describe, expect, test } from "bun:test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CloudAgentError } from "./cloud-agent";
import { KnowledgeService } from "./knowledge-service";
import { CloudKnowledgeStore } from "./knowledge-store";

/** A cloud server that has the map already (hidden from the listing, as for a token without a right to read it): POST answers 409 MAP_EXISTS (#1310). */
async function service(filePath?: string) {
  let posts = 0;
  const fetcher = (async (input: URL | string, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    if (url.pathname === "/api/mindmaps" && method === "GET") return Response.json({ files: [] });
    if (url.pathname === "/api/mindmaps" && method === "POST") {
      posts += 1;
      return Response.json({ error: "A map with this name exists already. Extend the existing map instead (agent append / PUT).", code: "MAP_EXISTS", ...(filePath ? { filePath } : {}) }, { status: 409 });
    }
    return new Response("missing", { status: 404 });
  }) as typeof fetch;
  const stateDir = await mkdtemp(join(tmpdir(), "bloommd-t1310-"));
  return { posts: () => posts, service: new KnowledgeService(new CloudKnowledgeStore({ url: "https://app.example", token: "bloom_pat_x", workspaceId: "ws1", stateDir, fetch: fetcher }), "Bot") };
}

describe("a taken map name is not a version conflict (#1310)", () => {
  test("bloommd_create_map says the map exists and to extend it, names the existing map, and does not retry", async () => {
    const { service: cloud, posts } = await service("Arbeit – Plan.md");
    const error = await cloud.createMap({ area: "Arbeit", title: "Plan" }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(CloudAgentError);
    const refused = error as CloudAgentError;
    expect(refused.status).toBe(409);
    expect(refused.code).toBe("MAP_EXISTS");
    expect(refused.message).toContain("exists already");
    expect(refused.message).toContain("agent append / PUT");
    expect(refused.message).toContain("Existing map: Arbeit – Plan.md");
    expect(refused.message).not.toContain("changed since it was read");
    expect(posts()).toBe(1);
  });

  test("without filePath (hidden map) the message still says to extend", async () => {
    const { service: cloud } = await service();
    const refused = (await cloud.createMap({ area: "Arbeit", title: "Plan" }).catch((caught: unknown) => caught)) as CloudAgentError;
    expect(refused.code).toBe("MAP_EXISTS");
    expect(refused.message).not.toContain("Existing map:");
    expect(refused.details).toEqual({});
  });
});
