import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { knowledgeServerOptions } from "@bloommd/wiki-cli/knowledge-mcp";
import type { KnowledgeService } from "@bloommd/wiki-cli/knowledge-service";
import type { McpServerOptions } from "@bloommd/wiki-cli/mcp";
import type { ApiRequestIdentity } from "./auth";
import { RateLimitError } from "./request-security";
import {
  handleRemoteMcpRequest,
  hasNoRightAnywhere,
  limitReply,
  remoteMcpDefaultDeps,
  remoteMcpMethodNotAllowed,
  remoteMcpSettings,
  remoteMcpStateDir,
  selfUrl,
  type RemoteMcpDeps,
} from "./remote-mcp";

const USER = "11111111-1111-4111-8111-111111111111";
const WORKSPACE = "22222222-2222-4222-8222-222222222222";
const agent: ApiRequestIdentity = { authKind: "access-token", userId: USER, tokenId: "tok-1", agentName: "OpenClaw", tokenScope: "write" };

const echo: McpServerOptions = {
  name: "fake",
  version: "1",
  tools: [{ name: "echo", description: "echo", inputSchema: { type: "object" } }],
  call: async (_name, args) => (args.big ? "x".repeat(Number(args.big)) : { echoed: args }),
};

function deps(over: Partial<RemoteMcpDeps> = {}): RemoteMcpDeps {
  return {
    settings: () => ({ rateLimit: 60, maxResponseBytes: 4096 }),
    identity: async () => agent,
    rateLimit: async () => {},
    workspace: async (_identity, requested) => {
      if (requested && requested !== WORKSPACE) throw new Error("Workspace not found or access denied.");
      return { id: WORKSPACE };
    },
    rights: async () => ({ access: "propose", areas: {} }),
    server: () => echo,
    ...over,
  };
}

const post = (body: unknown, headers: Record<string, string> = { Authorization: "Bearer bloom_pat_x" }) =>
  new Request("https://app.bloommd.test/mcp", { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: typeof body === "string" ? body : JSON.stringify(body) });
const rpc = (method: string, params?: Record<string, unknown>, id: number | undefined = 1) => ({ jsonrpc: "2.0", ...(id === undefined ? {} : { id }), method, ...(params ? { params } : {}) });

describe("remote MCP: login and status codes", () => {
  test("without a token it is 401 with WWW-Authenticate: Bearer", async () => {
    const response = await handleRemoteMcpRequest(post(rpc("tools/list"), {}), deps());
    expect(response.status).toBe(401);
    expect(response.headers.get("WWW-Authenticate")).toStartWith("Bearer");
  });

  test("an invalid token, and a bearer that only resolves to a session, are 401", async () => {
    for (const identity of [null, { authKind: "session", userId: USER } as ApiRequestIdentity]) {
      const response = await handleRemoteMcpRequest(post(rpc("tools/list")), deps({ identity: async () => identity }));
      expect(response.status).toBe(401);
      expect(response.headers.get("WWW-Authenticate")).toStartWith("Bearer");
    }
  });

  test("a person's token without an agent name is refused with 403", async () => {
    const person: ApiRequestIdentity = { authKind: "access-token", userId: USER, tokenId: "tok-2", agentName: null, tokenScope: "write" };
    expect((await handleRemoteMcpRequest(post(rpc("tools/list")), deps({ identity: async () => person }))).status).toBe(403);
  });

  test("a foreign workspace in the header is 403, the own one works", async () => {
    const foreign = await handleRemoteMcpRequest(post(rpc("tools/list"), { Authorization: "Bearer t", "X-BloomMD-Workspace-ID": "33333333-3333-4333-8333-333333333333" }), deps());
    expect(foreign.status).toBe(403);
    const own = await handleRemoteMcpRequest(post(rpc("tools/list"), { Authorization: "Bearer t", "X-BloomMD-Workspace-ID": WORKSPACE }), deps());
    expect(own.status).toBe(200);
  });

  test("kein everywhere is 403; one area with a right is enough", async () => {
    expect((await handleRemoteMcpRequest(post(rpc("tools/list")), deps({ rights: async () => ({ access: "kein", areas: { Privat: "kein" } }) }))).status).toBe(403);
    expect((await handleRemoteMcpRequest(post(rpc("tools/list")), deps({ rights: async () => ({ access: "kein", areas: { Team: "read" } }) }))).status).toBe(200);
    expect(hasNoRightAnywhere({ access: "kein" })).toBe(true);
    expect(hasNoRightAnywhere({ access: "read", areas: { A: "kein" } })).toBe(false);
  });

  test("over the limit it is 429 with Retry-After", async () => {
    const response = await handleRemoteMcpRequest(post(rpc("tools/list")), deps({ rateLimit: async () => { throw new RateLimitError(17); } }));
    expect(response.status).toBe(429);
    expect(response.headers.get("Retry-After")).toBe("17");
  });

  test("other errors of the limit are not swallowed", async () => {
    await expect(handleRemoteMcpRequest(post(rpc("tools/list")), deps({ rateLimit: async () => { throw new Error("db down"); } }))).rejects.toThrow("db down");
  });

  test("the rate limit is counted per token, before the workspace is looked up", async () => {
    const seen: string[] = [];
    await handleRemoteMcpRequest(post(rpc("tools/list")), deps({ rateLimit: async (_request, tokenId) => { seen.push(tokenId); }, workspace: async () => { throw new Error("must not be asked"); } })).catch(() => {});
    expect(seen).toEqual(["tok-1"]);
  });

  test("GET and DELETE are 405 and name POST", () => {
    const response = remoteMcpMethodNotAllowed();
    expect(response.status).toBe(405);
    expect(response.headers.get("Allow")).toBe("POST");
  });
});

describe("remote MCP: protocol", () => {
  test("initialize and tools/list answer as application/json", async () => {
    const init = await handleRemoteMcpRequest(post(rpc("initialize", { protocolVersion: "2025-06-18" })), deps());
    expect(init.headers.get("content-type")).toContain("application/json");
    expect(((await init.json()) as { result: { serverInfo: { name: string } } }).result.serverInfo.name).toBe("fake");
    const list = (await (await handleRemoteMcpRequest(post(rpc("tools/list")), deps())).json()) as { result: { tools: Array<{ name: string }> } };
    expect(list.result.tools.map((tool) => tool.name)).toEqual(["echo"]);
  });

  test("a notification is 202 without a body; garbage is a JSON-RPC parse error", async () => {
    const notification = await handleRemoteMcpRequest(post(rpc("notifications/initialized", undefined, undefined)), deps());
    expect(notification.status).toBe(202);
    expect(await notification.text()).toBe("");
    const garbage = await handleRemoteMcpRequest(post("{nope"), deps());
    expect(garbage.status).toBe(400);
    expect(((await garbage.json()) as { error: { code: number } }).error.code).toBe(-32700);
    expect((await handleRemoteMcpRequest(post({ hello: "world" }), deps())).status).toBe(400);
  });

  test("a batch is answered as an array, notifications left out", async () => {
    const response = await handleRemoteMcpRequest(post([rpc("tools/list", undefined, 1), rpc("notifications/initialized", undefined, undefined), rpc("ping", undefined, 2)]), deps());
    const body = (await response.json()) as Array<{ id: number }>;
    expect(body.map((reply) => reply.id)).toEqual([1, 2]);
  });

  test("a tool call returns the tool's data; unknown tools are tool errors", async () => {
    const ok = (await (await handleRemoteMcpRequest(post(rpc("tools/call", { name: "echo", arguments: { a: 1 } })), deps())).json()) as { result: { structuredContent: unknown } };
    expect(ok.result.structuredContent).toEqual({ echoed: { a: 1 } });
    const unknown = (await (await handleRemoteMcpRequest(post(rpc("tools/call", { name: "nope", arguments: {} })), deps())).json()) as { result: { isError: boolean } };
    expect(unknown.result.isError).toBe(true);
  });
});

describe("remote MCP: size limit", () => {
  test("a too large answer is a tool error with a hint instead of the data", async () => {
    const response = await handleRemoteMcpRequest(post(rpc("tools/call", { name: "echo", arguments: { big: 9000 } })), deps());
    expect(response.status).toBe(200);
    const text = await response.text();
    const body = JSON.parse(text) as { result: { isError: boolean; content: Array<{ text: string }>; structuredContent?: unknown } };
    expect(body.result.isError).toBe(true);
    expect(body.result.content[0]!.text).toContain("bloommd_search");
    expect(body.result.content[0]!.text).toContain("zu groß");
    expect(body.result.structuredContent).toBeUndefined();
    expect(text).not.toContain("xxxxxxxx");
  });

  test("an answer within the limit is untouched; only tool calls are measured", async () => {
    const reply = { jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: "x".repeat(100) }] } };
    expect(limitReply({ jsonrpc: "2.0", id: 1, method: "tools/call" }, reply, 4096)).toBe(reply);
    expect(limitReply({ jsonrpc: "2.0", id: 1, method: "tools/list" }, reply, 10)).toBe(reply);
    const cut = limitReply({ jsonrpc: "2.0", id: 1, method: "tools/call" }, reply, 10) as { result: { isError: boolean } };
    expect(cut.result.isError).toBe(true);
  });
});

describe("remote MCP: settings and paths", () => {
  test("limits come from the environment; wrong values fall back to 60 per minute and 512 KiB", () => {
    expect(remoteMcpSettings({})).toEqual({ rateLimit: 60, maxResponseBytes: 512 * 1024 });
    expect(remoteMcpSettings({ BLOOMMD_MCP_RATE_LIMIT: "5", BLOOMMD_MCP_MAX_RESPONSE_BYTES: "2000" })).toEqual({ rateLimit: 5, maxResponseBytes: 2000 });
    expect(remoteMcpSettings({ BLOOMMD_MCP_RATE_LIMIT: "0", BLOOMMD_MCP_MAX_RESPONSE_BYTES: "abc" })).toEqual({ rateLimit: 60, maxResponseBytes: 512 * 1024 });
  });

  test("the own REST API: configured URL, else the port of the process, else the origin of the request", () => {
    const request = new Request("https://app.bloommd.test/mcp");
    expect(selfUrl(request, { BLOOMMD_MCP_SELF_URL: "http://app:3000" })).toBe("http://app:3000");
    expect(selfUrl(request, { PORT: "3000" })).toBe("http://127.0.0.1:3000");
    expect(selfUrl(request, {})).toBe("https://app.bloommd.test");
  });

  test("every token and workspace gets its own state folder", () => {
    const env = { BLOOMMD_MCP_STATE_DIR: "/var/state" };
    const a = remoteMcpStateDir("tok-1", WORKSPACE, env);
    expect(a).toStartWith("/var/state/");
    expect(a).not.toContain("tok-1");
    expect(remoteMcpStateDir("tok-2", WORKSPACE, env)).not.toBe(a);
    expect(remoteMcpStateDir("tok-1", "33333333-3333-4333-8333-333333333333", env)).not.toBe(a);
    expect(remoteMcpStateDir("tok-1", "../../etc", env)).not.toContain("..");
  });
});

describe("remote MCP: the tools are those of the CLI MCP in the cloud mode", () => {
  const seen: Array<{ path: string; authorization: string | null; workspace: string | null; method: string }> = [];
  let server: ReturnType<typeof Bun.serve>;
  const previous = process.env.BLOOMMD_MCP_SELF_URL;

  beforeAll(() => {
    server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch(request) {
        const url = new URL(request.url);
        seen.push({ path: url.pathname, authorization: request.headers.get("Authorization"), workspace: request.headers.get("X-BloomMD-Workspace-ID"), method: request.method });
        if (url.pathname === "/api/mindmaps/agent-access/rights") return Response.json({ agent: "OpenClaw", unrestricted: false, rights: { access: "read", areas: {} } });
        if (url.pathname === "/api/mindmaps") return Response.json({ files: [{ filename: "Team – Notiz.md", title: "Notiz" }] });
        return Response.json({ error: "not found" }, { status: 404 });
      },
    });
    process.env.BLOOMMD_MCP_SELF_URL = `http://127.0.0.1:${server.port}`;
  });
  afterAll(() => {
    server.stop(true);
    if (previous === undefined) delete process.env.BLOOMMD_MCP_SELF_URL;
    else process.env.BLOOMMD_MCP_SELF_URL = previous;
  });

  test("tools/list has the names of knowledgeServerOptions", async () => {
    const real = { ...deps(), server: remoteMcpDefaultDeps.server };
    const list = (await (await handleRemoteMcpRequest(post(rpc("tools/list")), real)).json()) as { result: { tools: Array<{ name: string }> } };
    const cli = knowledgeServerOptions({ cloud: {} as KnowledgeService }, "x").tools.map((tool) => tool.name);
    expect(list.result.tools.map((tool) => tool.name)).toEqual(cli);
    expect(cli).toContain("bloommd_update_map");
  });

  test("a tool call goes to the own REST API with the caller's token and workspace", async () => {
    seen.length = 0;
    const real = { ...deps(), server: remoteMcpDefaultDeps.server };
    const response = await handleRemoteMcpRequest(post(rpc("tools/call", { name: "bloommd_search", arguments: { query: "Notiz", target: "cloud" } }), { Authorization: "Bearer bloom_pat_secret" }), real);
    const body = (await response.json()) as { result: { isError?: boolean } };
    expect(body.result.isError).toBeUndefined();
    expect(seen.length).toBeGreaterThan(0);
    for (const call of seen) {
      expect(call.authorization).toBe("Bearer bloom_pat_secret");
      expect(call.workspace).toBe(WORKSPACE);
    }
    expect(seen.some((call) => call.path === "/api/mindmaps")).toBe(true);
  });
});
