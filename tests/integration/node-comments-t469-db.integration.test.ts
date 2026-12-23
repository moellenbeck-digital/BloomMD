/**
 * @t469 Comments on a node of a cloud map (Phase 1, PR 1) against a real Postgres: create and list, order in time, the
 * node as the only target (by `bloommd:id`, per map, per workspace), the Markdown and its version stay untouched, members of every
 * role may read and write, a non-member gets nothing and writes nothing, an empty comment is refused. Runs only with
 * BLOOMMD_TEST_DATABASE_URL (a throwaway database, migrated by `ensureMarketSchema` on first use), like the other *-db.integration tests.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { testDatabaseUrl } from "./db-test-url";

const url = testDatabaseUrl();

describe.skipIf(!url)("@t469 node comments (Postgres)", () => {
  let db: typeof import("../../apps/app/src/lib/db");
  let sql: import("../../apps/app/node_modules/postgres").Sql;
  const run = Date.now().toString(36);
  const MARKDOWN = "# Plan\n\n## Ziel <!-- bloommd:id=ziel0001 -->\n\nText.\n\n## Risiko <!-- bloommd:id=risiko01 -->\n\nText.\n";
  const NOT_MEMBER = "Workspace not found or access denied.";
  let ownerId: string;
  let editorId: string;
  let viewerId: string;
  let outsiderId: string;
  let teamId: string;
  let otherTeamId: string;

  const commentCount = async (workspaceId: string) => Number((await sql`select count(*)::int as n from bloom_node_comments where workspace_id = ${workspaceId}`)[0]!.n);
  const target = (nodeId: string, filename = "plan.md", workspaceId = teamId) => ({ workspaceId, filename, nodeId });

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    db = await import("../../apps/app/src/lib/db");
    const postgres = (await import("../../apps/app/node_modules/postgres")).default;
    sql = postgres(url!, { max: 1 });
    const user = async (key: string, name: string) => (await db.upsertMarketUser({ provider: "password", email: `t469-${key}-${run}@bloommd.test`, name }))!.id;
    ownerId = await user("owner", "Olga Owner");
    editorId = await user("editor", "Edgar Editor");
    viewerId = await user("viewer", "Vera Viewer");
    outsiderId = await user("outsider", "Otto Outsider");
    teamId = (await db.createTeamWorkspace({ userId: ownerId, name: `T469 ${run}` })).id;
    otherTeamId = (await db.createTeamWorkspace({ userId: outsiderId, name: `T469 other ${run}` })).id;
    await sql`insert into bloom_workspace_members (workspace_id, user_id, role) values (${teamId}, ${editorId}, 'editor'), (${teamId}, ${viewerId}, 'viewer')`;
    await db.writeCloudDocument({ userId: ownerId, workspaceId: teamId, filename: "plan.md", markdown: MARKDOWN, frontmatter: {} });
    await db.writeCloudDocument({ userId: ownerId, workspaceId: teamId, filename: "andere.md", markdown: MARKDOWN, frontmatter: {} });
    // Same map name and node id in a workspace of someone else: the comments must not meet.
    await db.writeCloudDocument({ userId: outsiderId, workspaceId: otherTeamId, filename: "plan.md", markdown: MARKDOWN, frontmatter: {} });
  });

  afterAll(async () => {
    await sql?.end();
  });

  test("the owner comments; the comment is listed with the author's name and a time", async () => {
    const created = await db.createNodeComment({ userId: ownerId, ...target("ziel0001"), body: "  Erster Gedanke.  " });
    expect(created).toMatchObject({ nodeId: "ziel0001", body: "Erster Gedanke.", authorName: "Olga Owner" });
    expect(Number.isNaN(Date.parse(created.createdAt))).toBe(false);

    const listed = await db.listNodeComments({ userId: ownerId, ...target("ziel0001") });
    expect(listed.map((comment) => comment.id)).toEqual([created.id]);
  });

  test("a viewer sees the comment and comments himself; both are listed in time order, for every member", async () => {
    const seenByViewer = await db.listNodeComments({ userId: viewerId, ...target("ziel0001") });
    expect(seenByViewer.map((comment) => comment.body)).toEqual(["Erster Gedanke."]);

    const reply = await db.createNodeComment({ userId: viewerId, ...target("ziel0001"), body: "Zweiter Gedanke vom Viewer." });
    expect(reply.authorName).toBe("Vera Viewer");
    const editorComment = await db.createNodeComment({ userId: editorId, ...target("ziel0001"), body: "Dritter vom Editor." });

    for (const userId of [ownerId, editorId, viewerId]) {
      const listed = await db.listNodeComments({ userId, ...target("ziel0001") });
      expect(listed.map((comment) => comment.body)).toEqual(["Erster Gedanke.", "Zweiter Gedanke vom Viewer.", "Dritter vom Editor."]);
      expect(listed.map((comment) => comment.authorName)).toEqual(["Olga Owner", "Vera Viewer", "Edgar Editor"]);
    }
    expect(editorComment.id).not.toBe(reply.id);
  });

  test("a comment belongs to its node only: other nodes, other maps and other workspaces show nothing of it", async () => {
    expect(await db.listNodeComments({ userId: ownerId, ...target("risiko01") })).toEqual([]);
    expect(await db.listNodeComments({ userId: ownerId, ...target("ziel0001", "andere.md") })).toEqual([]);
    expect(await db.listNodeComments({ userId: outsiderId, ...target("ziel0001", "plan.md", otherTeamId) })).toEqual([]);
    // The map is found without regard to case, like the map name itself.
    expect((await db.listNodeComments({ userId: ownerId, ...target("ziel0001", "PLAN.md") })).length).toBe(3);
  });

  test("the Markdown and its version are the same after commenting, and hold no comment text", async () => {
    const before = await db.readCloudDocument(ownerId, "plan.md", teamId);
    await db.createNodeComment({ userId: ownerId, ...target("risiko01"), body: "Nur in der Tabelle, nie im Markdown." });
    const after = await db.readCloudDocument(ownerId, "plan.md", teamId);
    expect(after?.markdown).toBe(before?.markdown!);
    expect(after?.version).toBe(before!.version);
    expect(after?.markdown).not.toContain("Nur in der Tabelle");
  });

  test("a non-member can neither read nor write, and nothing is stored", async () => {
    const before = await commentCount(teamId);
    await expect(db.listNodeComments({ userId: outsiderId, ...target("ziel0001") })).rejects.toThrow(NOT_MEMBER);
    await expect(db.createNodeComment({ userId: outsiderId, ...target("ziel0001"), body: "Ich gehöre nicht dazu." })).rejects.toThrow(NOT_MEMBER);
    expect(await commentCount(teamId)).toBe(before);
  });

  test("an empty or blank comment, a missing map and a malformed target are refused, nothing is stored", async () => {
    const before = await commentCount(teamId);
    await expect(db.createNodeComment({ userId: ownerId, ...target("ziel0001"), body: "" })).rejects.toThrow("Comment must contain between 1 and 4000 characters.");
    await expect(db.createNodeComment({ userId: ownerId, ...target("ziel0001"), body: " \n\t " })).rejects.toThrow("Comment must contain between 1 and 4000 characters.");
    await expect(db.createNodeComment({ userId: ownerId, ...target("ziel0001"), body: "x".repeat(db.NODE_COMMENT_MAX_LENGTH + 1) })).rejects.toThrow("Comment must contain between 1 and 4000 characters.");
    await expect(db.createNodeComment({ userId: ownerId, ...target("ziel0001", "gibt-es-nicht.md"), body: "Text" })).rejects.toThrow("Comment document not found.");
    await expect(db.createNodeComment({ userId: ownerId, ...target("../drop table"), body: "Text" })).rejects.toThrow("Invalid comment target.");
    await expect(db.listNodeComments({ userId: ownerId, ...target("") })).rejects.toThrow("Invalid comment target.");
    expect(await commentCount(teamId)).toBe(before);
  });

  test("when the workspace is deleted, its comments go with it; the comments of another workspace stay", async () => {
    await db.createNodeComment({ userId: outsiderId, ...target("ziel0001", "plan.md", otherTeamId), body: "Anderer Workspace." });
    expect(await commentCount(otherTeamId)).toBe(1);
    const before = await commentCount(teamId);
    await sql`delete from bloom_workspaces where id = ${otherTeamId}`;
    expect(await commentCount(otherTeamId)).toBe(0);
    expect(await commentCount(teamId)).toBe(before);
  });
});
