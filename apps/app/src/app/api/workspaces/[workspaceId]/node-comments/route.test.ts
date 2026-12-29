import { beforeEach, describe, expect, mock, test } from "bun:test";

const USER = "11111111-1111-4111-8111-111111111111";
const WORKSPACE = "33333333-3333-4333-8333-333333333333";
let identity: Record<string, unknown> | null = { authKind: "session", userId: USER, email: "ada@example.test", name: "Ada" };
let listed: unknown[] = [];
let created: unknown[] = [];
let failWith: Error | null = null;
let rateLimited = false;

class RateLimitError extends Error {
  retryAfterSeconds = 7;
}

mock.module("../../../../../lib/auth", () => ({
  getApiRequestIdentity: async () => identity,
}));

mock.module("../../../../../lib/request-security", () => ({
  assertSameOriginForIdentity: () => undefined,
  assertRateLimit: async () => {
    if (rateLimited) throw new RateLimitError("Too many comments.");
  },
  readJsonBody: async (request: Request) => request.json(),
  RequestSecurityError: class RequestSecurityError extends Error { status = 403; },
  RateLimitError,
}));

mock.module("../../../../../lib/db", () => ({
  // Bun shares module mocks across test files; keep what request-security needs from lib/db.
  consumeRateLimit: async () => null,
  normalizeUuid: (value: string | null | undefined) => (value && /^[0-9a-f-]{36}$/i.test(value) ? value : null),
  listNodeComments: async (input: unknown) => {
    listed.push(input);
    if (failWith) throw failWith;
    return [{ id: "c1", nodeId: "n1", parentId: null, body: "Hallo", authorName: "Ada", createdAt: "2026-12-22T17:05:00.000Z" }];
  },
  createNodeComment: async (input: unknown) => {
    created.push(input);
    if (failWith) throw failWith;
    return { id: "c2", nodeId: "n1", parentId: (input as { parentId?: string }).parentId ?? null, body: "Neu", authorName: "Ada", createdAt: "2026-12-22T17:06:00.000Z" };
  },
}));

const route = await import("./route");
const params = { params: Promise.resolve({ workspaceId: WORKSPACE }) };
const url = `https://app.bloommd.test/api/workspaces/${WORKSPACE}/node-comments`;
const post = (body: unknown) => route.POST(new Request(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }), params);

describe("node comments API (#469) @t469", () => {
  beforeEach(() => {
    identity = { authKind: "session", userId: USER, email: "ada@example.test", name: "Ada" };
    listed = [];
    created = [];
    failWith = null;
    rateLimited = false;
  });

  test("GET lists the comments of one node of one map", async () => {
    const response = await route.GET(new Request(`${url}?file=plan.md&node=n1`), params);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ comments: [{ id: "c1", nodeId: "n1", parentId: null, body: "Hallo", authorName: "Ada", createdAt: "2026-12-22T17:05:00.000Z" }] });
    expect(listed).toEqual([{ userId: USER, workspaceId: WORKSPACE, filename: "plan.md", nodeId: "n1" }]);
  });

  test("POST stores the comment for the signed-in member and answers 201", async () => {
    const response = await post({ file: "plan.md", node: "n1", body: "Neu" });
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({ comment: { id: "c2", body: "Neu" } });
    expect(created).toEqual([{ userId: USER, workspaceId: WORKSPACE, filename: "plan.md", nodeId: "n1", body: "Neu" }]);
  });

  test("POST with a parent stores a reply and passes the parent id on", async () => {
    const response = await post({ file: "plan.md", node: "n1", body: "Antwort", parent: "c1" });
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({ comment: { parentId: "c1" } });
    expect(created).toEqual([{ userId: USER, workspaceId: WORKSPACE, filename: "plan.md", nodeId: "n1", body: "Antwort", parentId: "c1" }]);
  });

  test("a parent that is not text reaches the store as an invalid parent; an unknown parent is 404", async () => {
    await post({ file: "plan.md", node: "n1", body: "Antwort", parent: 7 });
    expect(created).toEqual([{ userId: USER, workspaceId: WORKSPACE, filename: "plan.md", nodeId: "n1", body: "Antwort", parentId: "" }]);
    failWith = new Error("Comment parent not found.");
    expect((await post({ file: "plan.md", node: "n1", body: "Antwort", parent: "c9" })).status).toBe(404);
  });

  test("without a session nothing is read or written (401)", async () => {
    identity = null;
    expect((await route.GET(new Request(`${url}?file=plan.md&node=n1`), params)).status).toBe(401);
    expect((await post({ file: "plan.md", node: "n1", body: "x" })).status).toBe(401);
    expect(listed).toEqual([]);
    expect(created).toEqual([]);
  });

  test("an agent token is refused (403): comments are for people in this step", async () => {
    identity = { authKind: "access-token", userId: USER, tokenId: "t1", tokenScope: "write" };
    expect((await route.GET(new Request(`${url}?file=plan.md&node=n1`), params)).status).toBe(403);
    expect((await post({ file: "plan.md", node: "n1", body: "x" })).status).toBe(403);
    expect(listed).toEqual([]);
    expect(created).toEqual([]);
  });

  test("a non-member gets 404 on read and write, and no comment text", async () => {
    failWith = new Error("Workspace not found or access denied.");
    const read = await route.GET(new Request(`${url}?file=plan.md&node=n1`), params);
    expect(read.status).toBe(404);
    expect(await read.text()).not.toContain("Hallo");
    expect((await post({ file: "plan.md", node: "n1", body: "x" })).status).toBe(404);
  });

  test("an empty comment and a bad target are 400, an unknown map is 404", async () => {
    failWith = new Error("Comment must contain between 1 and 4000 characters.");
    expect((await post({ file: "plan.md", node: "n1", body: "   " })).status).toBe(400);
    failWith = new Error("Invalid comment target.");
    expect((await route.GET(new Request(`${url}?file=plan.md`), params)).status).toBe(400);
    failWith = new Error("Comment document not found.");
    expect((await post({ file: "weg.md", node: "n1", body: "x" })).status).toBe(404);
  });

  test("a body that is not text reaches the store as an empty comment, not as a crash", async () => {
    await post({ file: "plan.md", node: "n1", body: 42 });
    expect(created).toEqual([{ userId: USER, workspaceId: WORKSPACE, filename: "plan.md", nodeId: "n1", body: "" }]);
  });

  test("too many comments in a short time are answered with 429 and Retry-After", async () => {
    rateLimited = true;
    const response = await post({ file: "plan.md", node: "n1", body: "x" });
    expect(response.status).toBe(429);
    expect(response.headers.get("Retry-After")).toBe("7");
    expect(created).toEqual([]);
  });
});
