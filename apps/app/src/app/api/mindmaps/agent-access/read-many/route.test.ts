/**
 * Ticket #1364 (@t1364) — POST /api/mindmaps/agent-access/read-many reads many maps in one call.
 *
 * The storage is the real one (`getMindmapStorage` with `withAgentReadLimit`), only the database and the identity are
 * replaced: the rights of the token are enforced by the same code as for a single read.
 */
import { beforeEach, describe, expect, mock, test } from "bun:test";

const WS = "33333333-3333-4333-8333-333333333333";
const USER = "11111111-1111-4111-8111-111111111111";

let identity: Record<string, unknown> | null = null;
let rights: { access: string; areas: Record<string, string> } = { access: "read", areas: { Privat: "kein" } };
let failWorkspace = false;
let dbReads: string[] = [];
let failing = new Set<string>();
let bundledCalls = 0;
let databaseDown = false;
let ownProposals: Array<Record<string, unknown>> = [];

const map = (title: string, word: string) => `# ${title}\n\n## ${word}\n\nText ${word}\n`;
const BROKEN = "Offen – Kaputt.md";
const stored: Record<string, string> = {
  "Offen – Eins.md": map("Eins", "Gemeinwort eins"),
  "Offen – Zwei.md": map("Zwei", "Gemeinwort zwei"),
  "Privat – Geheim.md": map("Geheim", "Gemeinwort Quarkstrudel"),
};

mock.module("../../../../../lib/auth", () => ({ getApiRequestIdentity: async () => identity }));
mock.module("../../../../../lib/db", () => ({
  isDatabaseConfigured: () => true,
  normalizeUuid: (value: string | undefined | null) => (value && /^[0-9a-f-]{36}$/i.test(value) ? value : null),
  listCloudDocuments: async () => {
    if (failWorkspace) throw new Error("Workspace not found or access denied.");
    return { workspace: { id: WS, role: "owner" }, documents: [] };
  },
  getWorkspaceForUser: async () => {
    if (failWorkspace) throw new Error("Workspace not found or access denied.");
    return { id: WS, role: "owner" };
  },
  readCloudDocument: async (_user: string, filename: string) => {
    dbReads.push(filename);
    if (failing.has(filename)) throw new Error("database exploded");
    const markdown = stored[filename];
    return markdown ? { id: `doc-${filename}`, filename, markdown, version: 4, workspaceId: WS } : null;
  },
  // The bundled read: one call for all names, one entry per name (`null` where there is no map).
  readCloudDocuments: async (_user: string, filenames: string[]) => {
    bundledCalls++;
    dbReads.push(...filenames);
    if (databaseDown) throw new Error("database exploded");
    return filenames.map((filename) => {
      const markdown = stored[filename];
      return markdown ? { id: `doc-${filename}`, filename, markdown, version: 4, workspaceId: WS } : null;
    });
  },
  listCloudRevisions: async () => [],
  readCloudRevisionMarkdown: async () => null,
  getAgentTokenRights: async () => rights,
  // #1298: the open proposals of the calling token (new maps only); the bundled read gives them back marked as not released.
  listOwnPendingAgentProposals: async (input: { tokenId: string }) => ownProposals.filter((entry) => entry.tokenId === input.tokenId),
  // Bun shares module mocks across test files; keep what request-security needs from lib/db.
  consumeRateLimit: async () => null,
}));

const { POST } = await import("./route");

const agentIdentity = { authKind: "access-token", userId: USER, tokenId: "tok-1", agentName: "Bot", tokenScope: "read" };

function call(body: unknown, init: { raw?: string } = {}) {
  return POST(new Request("https://bloommd.app/api/mindmaps/agent-access/read-many", {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: "https://bloommd.app" },
    body: init.raw ?? JSON.stringify(body),
  }));
}

beforeEach(() => {
  identity = agentIdentity;
  rights = { access: "read", areas: { Privat: "kein" } };
  failWorkspace = false;
  dbReads = [];
  failing = new Set();
  bundledCalls = 0;
  databaseDown = false;
  ownProposals = [];
  stored[BROKEN] = "---\ntitle: [unclosed\n---\n# Kaputt\n";
});

describe("POST /api/mindmaps/agent-access/read-many (#1364)", () => {
  test("answers one entry per path, in the order asked, shaped like the single read", async () => {
    const response = await call({ paths: ["Offen – Zwei.md", "Offen – Eins.md"] });
    expect(response.status).toBe(200);
    const { documents } = (await response.json()) as { documents: Array<{ filePath: string; frontmatter: unknown; nodes: Record<string, { title: string }>; rootId: string; preamble: string; storage: { mode: string; version: number; workspaceId: string } } | null> };
    expect(documents.map((doc) => doc?.filePath)).toEqual(["Offen – Zwei.md", "Offen – Eins.md"]);
    const [first] = documents;
    expect(Object.keys(first!).sort()).toEqual(["filePath", "frontmatter", "nodes", "preamble", "rootId", "storage"]);
    expect(first!.storage).toMatchObject({ mode: "database", version: 4, workspaceId: WS, permission: "write" });
    expect(Object.values(first!.nodes).map((node) => node.title)).toContain("Gemeinwort zwei");
  });

  test("the own open proposal of the token comes back marked as not released (#1298); another token gets null", async () => {
    ownProposals = [{ id: "prop-1", tokenId: "tok-1", workspaceId: WS, agentName: "Bot", tool: "bloommd_create_map", filename: "Offen – Vorschlag.md", area: "Offen", baseVersion: null, proposedMarkdown: map("Vorschlag", "Gemeinwort Vorschlag"), createdAt: "2026-12-30T08:00:00Z" }];
    const own = (await (await call({ paths: ["Offen – Eins.md", "Offen – Vorschlag.md"] })).json()) as { documents: Array<{ proposed?: boolean; proposalId?: string; notice?: string; storage: { permission: string } } | null> };
    expect(own.documents[0]).not.toHaveProperty("proposed");
    expect(own.documents[1]).toMatchObject({ proposed: true, proposalId: "prop-1", storage: { permission: "read" } });
    expect(own.documents[1]!.notice).toContain("nicht freigegeben");
    identity = { ...agentIdentity, tokenId: "tok-2" };
    expect((await (await call({ paths: ["Offen – Vorschlag.md"] })).json())).toEqual({ documents: [null] });
  });

  test("a map the token may not read is null — the same entry as a map that does not exist — and its text never leaves", async () => {
    const response = await call({ paths: ["Offen – Eins.md", "Privat – Geheim.md", "Offen – Gibt es nicht.md", "Privat – Gibt es nicht.md"] });
    const text = await response.text();
    const { documents } = JSON.parse(text) as { documents: unknown[] };
    expect(documents).toHaveLength(4);
    expect(documents[0]).not.toBeNull();
    // Locked (exists) / unknown (open area) / unknown (locked area): byte for byte the same.
    expect(JSON.stringify(documents[1])).toBe("null");
    expect(JSON.stringify(documents[2])).toBe("null");
    expect(JSON.stringify(documents[3])).toBe("null");
    for (const secret of ["Quarkstrudel", "Geheim", "Privat"]) expect(text).not.toContain(secret);
  });

  test("a locked map is never delivered, not even when asked among many, repeated or in another spelling of the name", async () => {
    const paths = Array.from({ length: 30 }, (_, index) => (index % 2 ? "Privat – Geheim.md" : "Offen – Zwei.md"));
    const text = await (await call({ paths })).text();
    expect(text).not.toContain("Quarkstrudel");
    expect(((JSON.parse(text) as { documents: unknown[] }).documents).filter((doc) => doc !== null)).toHaveLength(15);
    const spelled = await (await call({ paths: ["Privat – Geheim", "privat – geheim.md"] })).text();
    expect(spelled).not.toContain("Quarkstrudel");
  });

  test("the rights are those of the token at the moment of the call", async () => {
    expect(((await (await call({ paths: ["Privat – Geheim.md"] })).json()) as { documents: unknown[] }).documents).toEqual([null]);
    rights = { access: "read", areas: {} };
    const open = (await (await call({ paths: ["Privat – Geheim.md"] })).json()) as { documents: Array<{ filePath: string } | null> };
    expect(open.documents[0]?.filePath).toBe("Privat – Geheim.md");
    rights = { access: "read", areas: { Privat: "kein" } };
    expect(((await (await call({ paths: ["Privat – Geheim.md"] })).json()) as { documents: unknown[] }).documents).toEqual([null]);
  });

  test("a map that cannot be parsed is null; the others of the call are delivered", async () => {
    const { documents } = (await (await call({ paths: [BROKEN, "Offen – Zwei.md"] })).json()) as { documents: Array<{ filePath: string } | null> };
    expect(documents[0]).toBeNull();
    expect(documents[1]?.filePath).toBe("Offen – Zwei.md");
  });

  test("all names go to the database in one call (not one query per map)", async () => {
    await call({ paths: ["Offen – Eins.md", "Offen – Zwei.md", "Privat – Geheim.md", "Offen – Gibt es nicht.md"] });
    expect(bundledCalls).toBe(1);
  });

  test("a name that cannot be a map name is null and does not stop the others", async () => {
    const { documents } = (await (await call({ paths: ["../etc/passwd", "a/b.md", "Offen – Eins.md"] })).json()) as { documents: Array<{ filePath: string } | null> };
    expect(documents[0]).toBeNull();
    expect(documents[1]).toBeNull();
    expect(documents[2]?.filePath).toBe("Offen – Eins.md");
  });

  test("a database error is a 500 without content, never a partial answer", async () => {
    databaseDown = true;
    const response = await call({ paths: ["Offen – Eins.md"] });
    expect(response.status).toBe(500);
    expect(await response.text()).not.toContain("Gemeinwort");
  });

  test("at most 100 paths: 100 are read, 101 are refused before anything is read", async () => {
    const hundred = Array.from({ length: 100 }, (_, index) => (index % 2 ? "Offen – Eins.md" : "Offen – Zwei.md"));
    const ok = await call({ paths: hundred });
    expect(ok.status).toBe(200);
    expect(((await ok.json()) as { documents: unknown[] }).documents).toHaveLength(100);
    dbReads = [];
    const tooMany = await call({ paths: [...hundred, "Offen – Eins.md"] });
    expect(tooMany.status).toBe(400);
    expect(((await tooMany.json()) as { code: string }).code).toBe("TOO_MANY_PATHS");
    expect(dbReads).toEqual([]);
  });

  test("bad input is a 400: no list, empty list, not an array, a path that is not a string, too long, no JSON", async () => {
    for (const body of [{}, { paths: [] }, { paths: "Offen – Eins.md" }, { paths: [1] }, { paths: [""] }, { paths: ["x".repeat(501)] }, { paths: [null] }]) {
      expect((await call(body)).status).toBe(400);
    }
    expect((await call(null, { raw: "{nicht json" })).status).toBe(400);
    expect(dbReads).toEqual([]);
  });

  test("without a valid identity: 401 and nothing is read", async () => {
    identity = null;
    expect((await call({ paths: ["Offen – Eins.md"] })).status).toBe(401);
    expect(dbReads).toEqual([]);
  });

  test("a workspace the token cannot use is refused like for the single read, not answered per path", async () => {
    failWorkspace = true;
    const response = await call({ paths: ["Offen – Eins.md"] });
    expect(response.status).toBe(404);
    expect(dbReads).toEqual([]);
  });

  test("a person's own session reads like for the single read (no agent limit)", async () => {
    identity = { authKind: "session", userId: USER, email: "tester@example.test" };
    const { documents } = (await (await call({ paths: ["Privat – Geheim.md", "Offen – Eins.md"] })).json()) as { documents: Array<{ filePath: string } | null> };
    expect(documents.map((doc) => doc?.filePath)).toEqual(["Privat – Geheim.md", "Offen – Eins.md"]);
  });

  test("the answer is not cached", async () => {
    expect((await call({ paths: ["Offen – Eins.md"] })).headers.get("Cache-Control")).toBe("no-store");
  });
});
