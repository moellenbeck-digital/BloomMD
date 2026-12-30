/** @t1298 An agent token sees its OWN open proposals in list and read, marked as not released; nobody else does. */
import { beforeEach, describe, expect, mock, test } from "bun:test";
import type { MindMapDocument, MindMapListEntry } from "@bloommd/core/types";
import type { ApiRequestIdentity } from "./auth";

const WORKSPACE = "22222222-2222-4222-8222-222222222222";
const TOKEN_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const TOKEN_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

interface Row { id: string; tokenId: string; filename: string; area: string; baseVersion: number | null; tool: string; markdown: string; createdAt: string }
let rows: Row[] = [];
let rights: { access: string; areas: Record<string, string> } = { access: "propose", areas: {} };
const asked: Array<{ tokenId: string; workspaceId: string }> = [];

mock.module("./db", () => ({
  getAgentTokenRights: async () => rights,
  // Like the SQL: bound to the token id and the workspace, newest first, no area requests.
  listOwnPendingAgentProposals: async (input: { tokenId: string; workspaceId: string }) => {
    asked.push({ tokenId: input.tokenId, workspaceId: input.workspaceId });
    return rows
      .filter((row) => row.tokenId === input.tokenId && row.tool !== "bloommd_propose_area")
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map((row) => ({ id: row.id, tokenId: row.tokenId, workspaceId: input.workspaceId, agentName: "Bot", tool: row.tool, filename: row.filename, area: row.area, baseVersion: row.baseVersion, proposedMarkdown: row.markdown, summary: "s", reason: null, source: null, status: "pending", reviewerName: null, reviewReason: null, reviewedAt: null, createdAt: row.createdAt }));
  },
}));
const { ownMapProposals, withOwnProposals } = await import("./agent-own-proposals");

const agent = (tokenId: string): ApiRequestIdentity => ({ authKind: "access-token", userId: "11111111-1111-4111-8111-111111111111", tokenId, agentName: "Bot" });
const session: ApiRequestIdentity = { authKind: "session", userId: "11111111-1111-4111-8111-111111111111", email: "owner@example.test" };
const note = (title: string) => `---\ntitle: ${title}\n---\n# ${title}\n\n## Abschnitt\nText zu ${title}\n`;
const proposal = (over: Partial<Row>): Row => ({ id: "p1", tokenId: TOKEN_A, filename: "Wiki – Quelle.md", area: "Wiki", baseVersion: null, tool: "bloommd_create_map", markdown: note("Quelle"), createdAt: "2026-12-28T08:00:00Z", ...over });

function released(names: string[]) {
  return {
    mode: "database" as const,
    async list(): Promise<MindMapListEntry[]> { return names.map((filename) => ({ filename, frontmatter: {} as MindMapListEntry["frontmatter"] })); },
    async read(filename: string): Promise<MindMapDocument> {
      if (!names.includes(filename)) throw new Error("Document not found.");
      return { filePath: filename, frontmatter: {}, nodes: new Map(), rootId: "r", rawMarkdown: "", storage: { mode: "database", documentId: "d", workspaceId: WORKSPACE, version: 3 } } as unknown as MindMapDocument;
    },
    // The bundled read of #1364: `null` where there is no released map.
    async readMany(filenames: readonly string[]): Promise<Array<MindMapDocument | null>> {
      return Promise.all(filenames.map((filename) => this.read(filename).catch(() => null)));
    },
  };
}

beforeEach(() => {
  rows = [];
  asked.length = 0;
  rights = { access: "propose", areas: {} };
});

describe("own open proposals of an agent token (#1298)", () => {
  test("list: the token sees its proposal, marked proposed, next to the released maps", async () => {
    rows = [proposal({})];
    const view = await withOwnProposals(released(["Wiki – Alt.md"]), agent(TOKEN_A), WORKSPACE);
    const files = await view.list();
    expect(files.map((entry) => entry.filename)).toEqual(["Wiki – Alt.md", "Wiki – Quelle.md"]);
    expect(files[0]).not.toHaveProperty("proposed");
    expect(files[1]).toMatchObject({ proposed: true, proposalId: "p1" });
  });

  test("read: the proposal is readable, read-only and marked", async () => {
    rows = [proposal({})];
    const doc = await (await withOwnProposals(released([]), agent(TOKEN_A), WORKSPACE)).read("Wiki – Quelle.md");
    expect(doc.storage).toMatchObject({ proposed: true, proposalId: "p1", permission: "read", version: 0 });
    expect([...doc.nodes.values()].some((node) => node.content.includes("Text zu Quelle"))).toBe(true);
  });

  test("another token in the same area sees nothing and cannot read it (the query is bound to the caller's token id)", async () => {
    rows = [proposal({})];
    const other = await withOwnProposals(released([]), agent(TOKEN_B), WORKSPACE);
    expect(await other.list()).toEqual([]);
    await expect(other.read("Wiki – Quelle.md")).rejects.toThrow("Document not found.");
    expect(asked).toEqual([{ tokenId: TOKEN_B, workspaceId: WORKSPACE }]);
  });

  test("a session and a token without an agent name are not touched", async () => {
    rows = [proposal({})];
    const plain = released(["Wiki – Alt.md"]);
    expect(await withOwnProposals(plain, session, WORKSPACE)).toBe(plain);
    expect(await withOwnProposals(plain, { authKind: "access-token", userId: session.userId, tokenId: TOKEN_A } as ApiRequestIdentity, WORKSPACE)).toBe(plain);
    expect(asked).toEqual([]);
  });

  test("a released map of the same name wins; a proposal for an existing map is no map of its own", async () => {
    rows = [proposal({ id: "p-same" }), proposal({ id: "p-edit", filename: "Wiki – Alt.md", baseVersion: 3 })];
    const view = await withOwnProposals(released(["Wiki – Quelle.md", "Wiki – Alt.md"]), agent(TOKEN_A), WORKSPACE);
    const files = await view.list();
    expect(files.filter((entry) => entry.proposed)).toEqual([]);
    expect((await view.read("Wiki – Quelle.md")).storage).not.toHaveProperty("proposed");
  });

  test("only the newest proposal per name counts; a proposal in an area that became kein is hidden", async () => {
    rows = [proposal({ id: "old", createdAt: "2026-12-28T07:00:00Z" }), proposal({ id: "new", createdAt: "2026-12-28T09:00:00Z" }), proposal({ id: "secret", filename: "Privat – Plan.md", area: "Privat" })];
    rights = { access: "propose", areas: { Privat: "kein" } };
    const list = await ownMapProposals(agent(TOKEN_A), WORKSPACE);
    expect(list?.map((entry) => entry.id)).toEqual(["new"]);
    const view = await withOwnProposals(released([]), agent(TOKEN_A), WORKSPACE);
    await expect(view.read("Privat – Plan.md")).rejects.toThrow("Document not found.");
  });

  test("readMany (search, #1364): the proposal fills the gap of a released map, a released map wins, others stay null", async () => {
    rows = [proposal({}), proposal({ id: "p2", filename: "Wiki – Zwei.md" })];
    const view = await withOwnProposals(released(["Wiki – Zwei.md"]), agent(TOKEN_A), WORKSPACE);
    const [proposed, wins, missing] = await view.readMany!(["Wiki – Quelle.md", "Wiki – Zwei.md", "Wiki – Nichts.md"]);
    expect(proposed?.storage).toMatchObject({ proposed: true, proposalId: "p1" });
    expect(wins?.storage).not.toHaveProperty("proposed");
    expect(missing).toBeNull();
  });

  test("readMany: another token gets null for the proposal of the first one", async () => {
    rows = [proposal({})];
    const view = await withOwnProposals(released([]), agent(TOKEN_B), WORKSPACE);
    expect(await view.readMany!(["Wiki – Quelle.md"])).toEqual([null]);
  });

  test("a name asked for in another spelling of the case finds the proposal", async () => {
    rows = [proposal({})];
    const view = await withOwnProposals(released([]), agent(TOKEN_A), WORKSPACE);
    expect((await view.read("wiki – quelle.md")).storage).toMatchObject({ proposed: true });
  });
});
