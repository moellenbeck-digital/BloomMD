import { afterEach, describe, expect, test } from "bun:test";
import { __setMarketSqlForTest, acceptBetaInvite, addFeedbackAttachments, addWorkspaceAgent, authenticateWorkspaceAgent, changeWorkspaceMemberRole, createBetaInvite, createFeedbackRecord, createTeamWorkspace, finishAgentTokenProposal, findAgentGateStart, getAgentTokenRights, hasActiveBetaInvite, inviteWorkspaceMember, listAgentTokensForWorkspace, listCloudRevisions, migrateMarketSchema, normalizeWorkspaceName, readCloudRevisionMarkdown, listAgentGateChanges, recordAgentGateEvent, recordAgentTokenChange, renameWorkspace, resolveAccessToken, revokeAccessToken, revokeWorkspaceAgent, setAgentTokenRights } from "./db";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { SqlClient } from "./sql-client";
import { LEGACY_TRIAL_ENDS_AT } from "./trial";

const originalDatabaseUrl = process.env.DATABASE_URL;

function betaInviteRow(extra: { status?: string; should_send_email?: boolean } = {}) {
  return {
    email: "tester@example.test",
    status: extra.status ?? "invited",
    source: "waitlist",
    note: null,
    batch_id: null,
    invited_at: "2026-08-15T10:00:00.000Z",
    accepted_at: null,
    expires_at: null,
    revoked_at: null,
    ...(extra.should_send_email == null ? {} : { should_send_email: extra.should_send_email }),
  };
}

function sqlClientForBetaInvite(insertRows: unknown[], selectRows: unknown[] = []) {
  const statements: string[] = [];
  const sql = ((parts: TemplateStringsArray) => {
    const statement = parts.join("?").replace(/\s+/g, " ").trim();
    statements.push(statement);
    if (statement.startsWith("insert into bloom_beta_invites")) return Promise.resolve(insertRows);
    if (statement.startsWith("select email, case when revoked_at")) return Promise.resolve(selectRows);
    return Promise.resolve([]);
  }) as unknown as SqlClient;
  return { sql, statements };
}

afterEach(() => {
  if (originalDatabaseUrl == null) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = originalDatabaseUrl;
  __setMarketSqlForTest(null);
});

describe("beta invite persistence", () => {
  test("sends mail for a newly created beta invite", async () => {
    process.env.DATABASE_URL = "postgresql://test:test@localhost:5432/test?sslmode=require";
    const { sql } = sqlClientForBetaInvite([betaInviteRow({ should_send_email: true })]);
    __setMarketSqlForTest(sql);

    const result = await createBetaInvite({ email: "Tester@Example.test", source: "waitlist" });

    expect(result.invite.email).toBe("tester@example.test");
    expect(result.shouldSendEmail).toBe(true);
  });

  test("does not resend mail for an already active beta invite", async () => {
    process.env.DATABASE_URL = "postgresql://test:test@localhost:5432/test?sslmode=require";
    const { sql, statements } = sqlClientForBetaInvite([], [betaInviteRow()]);
    __setMarketSqlForTest(sql);

    const result = await createBetaInvite({ email: "tester@example.test", source: "waitlist" });

    expect(result.invite.status).toBe("invited");
    expect(result.shouldSendEmail).toBe(false);
    expect(statements.some((statement) => statement.includes("where bloom_beta_invites.revoked_at is not null"))).toBe(true);
  });

  test("recognizes an active invite as signup access and marks it accepted", async () => {
    process.env.DATABASE_URL = "postgresql://test:test@localhost:5432/test?sslmode=require";
    const statements: string[] = [];
    const sql = ((parts: TemplateStringsArray) => {
      const statement = parts.join("?").replace(/\s+/g, " ").trim();
      statements.push(statement);
      if (statement.startsWith("select id from bloom_beta_invites")) return Promise.resolve([{ id: "invite-1" }]);
      if (statement.startsWith("update bloom_beta_invites")) return Promise.resolve([{ id: "invite-1" }]);
      return Promise.resolve([]);
    }) as unknown as SqlClient;
    __setMarketSqlForTest(sql);

    await expect(hasActiveBetaInvite("Tester@Example.test")).resolves.toBe(true);
    await expect(acceptBetaInvite("Tester@Example.test")).resolves.toBe(true);
    expect(statements.some((statement) => statement.includes("status = 'invited'"))).toBe(true);
    expect(statements.some((statement) => statement.includes("accepted_at = coalesce"))).toBe(true);
  });

  test("does not accept missing or inactive beta invites", async () => {
    process.env.DATABASE_URL = "postgresql://test:test@localhost:5432/test?sslmode=require";
    const sql = ((parts: TemplateStringsArray) => {
      const statement = parts.join("?").replace(/\s+/g, " ").trim();
      if (statement.startsWith("select id from bloom_beta_invites")) return Promise.resolve([]);
      if (statement.startsWith("update bloom_beta_invites")) return Promise.resolve([]);
      return Promise.resolve([]);
    }) as unknown as SqlClient;
    __setMarketSqlForTest(sql);

    await expect(hasActiveBetaInvite("missing@example.test")).resolves.toBe(false);
    await expect(acceptBetaInvite("missing@example.test")).resolves.toBe(false);
  });
});

describe("feedback persistence", () => {
  test("stores feedback and attachment metadata without storing binary attachment bodies", async () => {
    process.env.DATABASE_URL = "postgresql://test:test@localhost:5432/test?sslmode=require";
    const statements: string[] = [];
    const sql = ((parts: TemplateStringsArray) => {
      const statement = parts.join("?").replace(/\s+/g, " ").trim();
      statements.push(statement);
      if (statement.startsWith("insert into bloom_feedback ")) {
        return Promise.resolve([{
          id: "22222222-2222-4222-8222-222222222222",
          user_id: "11111111-1111-4111-8111-111111111111",
          user_email: "tester@example.test",
          type: "bug",
          area: "web",
          message: "Die Map verschwindet nach dem Ordnerwechsel.",
          route: "/app",
          user_agent: "BunTest",
          app_version: "sha-test",
          status: "received",
          github_issue_number: null,
          github_issue_url: null,
          github_project_item_id: null,
          created_at: "2026-08-15T10:00:00.000Z",
        }]);
      }
      if (statement.startsWith("insert into bloom_feedback_attachments")) {
        return Promise.resolve([{ id: "33333333-3333-4333-8333-333333333333" }]);
      }
      return Promise.resolve([]);
    }) as unknown as SqlClient;
    __setMarketSqlForTest(sql);

    const feedback = await createFeedbackRecord({
      userId: "11111111-1111-4111-8111-111111111111",
      userEmail: "Tester@Example.test",
      type: "bug",
      area: "web",
      message: "Die Map verschwindet nach dem Ordnerwechsel.",
      route: "/app",
      userAgent: "BunTest",
      appVersion: "sha-test",
    });
    await addFeedbackAttachments(feedback.id, [{
      id: "33333333-3333-4333-8333-333333333333",
      kind: "screenshot",
      filename: "screen.png",
      objectKey: "feedback/222/screen.png",
      mimeType: "image/png",
      sizeBytes: 128,
      sha256: "a".repeat(64),
      retentionExpiresAt: "2026-11-13T10:00:00.000Z",
    }]);

    expect(feedback.userEmail).toBe("tester@example.test");
    expect(statements.some((statement) => statement.includes("object_key"))).toBe(true);
    expect(statements.some((statement) => statement.includes("bytea") && statement.includes("attachment"))).toBe(false);
  });
});

describe("workspace persistence", () => {
  const userId = "11111111-1111-4111-8111-111111111111";
  const workspaceId = "22222222-2222-4222-8222-222222222222";

  test("normalizes workspace names before persisting them", async () => {
    process.env.DATABASE_URL = "postgresql://test:test@localhost:5432/test?sslmode=require";
    const statements: string[] = [];
    const values: unknown[] = [];
    const sql = ((parts: TemplateStringsArray, ...params: unknown[]) => {
      const statement = parts.join("?").replace(/\s+/g, " ").trim();
      statements.push(statement);
      values.push(...params);
      if (statement.startsWith("select w.id, w.name, w.slug, w.kind, m.role")) {
        return Promise.resolve([{ id: workspaceId, name: "My Workspace", slug: "personal-111", kind: "personal", role: "owner" }]);
      }
      if (statement.startsWith("update bloom_workspaces")) {
        return Promise.resolve([{ id: workspaceId, name: "Research Team", slug: "personal-111", kind: "personal" }]);
      }
      return Promise.resolve([]);
    }) as unknown as SqlClient;
    __setMarketSqlForTest(sql);

    const workspace = await renameWorkspace({ userId, workspaceId, name: "  Research   Team  " });

    expect(workspace.name).toBe("Research Team");
    expect(workspace.role).toBe("owner");
    expect(statements.some((statement) => statement.startsWith("update bloom_workspaces"))).toBe(true);
    expect(values).toContain("Research Team");
  });

  test("allows only workspace owners to rename workspaces", async () => {
    process.env.DATABASE_URL = "postgresql://test:test@localhost:5432/test?sslmode=require";
    const sql = ((parts: TemplateStringsArray) => {
      const statement = parts.join("?").replace(/\s+/g, " ").trim();
      if (statement.startsWith("select w.id, w.name, w.slug, w.kind, m.role")) {
        return Promise.resolve([{ id: workspaceId, name: "My Workspace", slug: "personal-111", kind: "personal", role: "editor" }]);
      }
      return Promise.resolve([]);
    }) as unknown as SqlClient;
    __setMarketSqlForTest(sql);

    await expect(renameWorkspace({ userId, workspaceId, name: "Research" })).rejects.toThrow("Only workspace owners");
  });

  test("rejects empty workspace names", () => {
    expect(() => normalizeWorkspaceName(" \n\t ")).toThrow("Workspace name is required.");
  });

  test("creates a team workspace and owner membership in one transaction", async () => {
    process.env.DATABASE_URL = "postgresql://test:test@localhost:5432/test?sslmode=require";
    const statements: string[] = [];
    const sql = ((parts: TemplateStringsArray, ...params: unknown[]) => {
      const statement = parts.join("?").replace(/\s+/g, " ").trim();
      statements.push(statement);
      if (statement.startsWith("insert into bloom_workspaces")) {
        return Promise.resolve([{ id: workspaceId, name: "Research Team", slug: "team-research-team-1234", kind: "team" }]);
      }
      return Promise.resolve([]);
    }) as unknown as SqlClient & { begin: (callback: (transaction: SqlClient) => Promise<unknown>) => Promise<unknown> };
    (sql as unknown as { begin: (callback: (transaction: SqlClient) => Promise<unknown>) => Promise<unknown> }).begin = async (callback) => callback(sql);
    __setMarketSqlForTest(sql);

    const workspace = await createTeamWorkspace({ userId, name: "  Research   Team  " });

    expect(workspace.kind).toBe("team");
    expect(workspace.role).toBe("owner");
    expect(statements.some((statement) => statement.startsWith("insert into bloom_workspace_members"))).toBe(true);
  });

  test("creates a single-use editor invitation after revoking an older pending invitation", async () => {
    process.env.DATABASE_URL = "postgresql://test:test@localhost:5432/test?sslmode=require";
    const statements: string[] = [];
    const sql = ((parts: TemplateStringsArray, ...params: unknown[]) => {
      const statement = parts.join("?").replace(/\s+/g, " ").trim();
      statements.push(statement);
      if (statement.startsWith("select w.id, w.name, w.slug, w.kind, m.role")) return Promise.resolve([{ id: workspaceId, name: "Research Team", slug: "team-research", kind: "team", role: "owner" }]);
      if (statement.startsWith("select email from bloom_users")) return Promise.resolve([{ email: "owner@example.test" }]);
      if (statement.startsWith("select m.user_id")) return Promise.resolve([]);
      if (statement.startsWith("insert into bloom_workspace_invitations")) return Promise.resolve([{
        id: "33333333-3333-4333-8333-333333333333",
        workspace_id: workspaceId,
        email: "editor@example.test",
        role: "editor",
        expires_at: "2099-08-15T10:00:00.000Z",
        accepted_at: null,
        revoked_at: null,
        created_at: "2026-08-15T10:00:00.000Z",
      }]);
      return Promise.resolve([]);
    }) as unknown as SqlClient & { begin: (callback: (transaction: SqlClient) => Promise<unknown>) => Promise<unknown> };
    (sql as unknown as { begin: (callback: (transaction: SqlClient) => Promise<unknown>) => Promise<unknown> }).begin = async (callback) => callback(sql);
    __setMarketSqlForTest(sql);

    const result = await inviteWorkspaceMember({ userId, workspaceId, email: "Editor@Example.test" });

    expect(result.invitation.email).toBe("editor@example.test");
    expect(result.invitation.role).toBe("editor");
    expect(result.token.startsWith("bloom_workspace_invite_")).toBe(true);
    expect(statements.some((statement) => statement.startsWith("update bloom_workspace_invitations"))).toBe(true);
  });

  test("protects the last owner from demotion", async () => {
    process.env.DATABASE_URL = "postgresql://test:test@localhost:5432/test?sslmode=require";
    const sql = ((parts: TemplateStringsArray) => {
      const statement = parts.join("?").replace(/\s+/g, " ").trim();
      if (statement.startsWith("select w.id, w.name, w.slug, w.kind, m.role")) return Promise.resolve([{ id: workspaceId, name: "Research Team", slug: "team-research", kind: "team", role: "owner" }]);
      if (statement.startsWith("select role from bloom_workspace_members")) return Promise.resolve([{ role: "owner" }]);
      if (statement.startsWith("select user_id from bloom_workspace_members")) return Promise.resolve([{ user_id: userId }]);
      return Promise.resolve([]);
    }) as unknown as SqlClient & { begin: (callback: (transaction: SqlClient) => Promise<unknown>) => Promise<unknown> };
    (sql as unknown as { begin: (callback: (transaction: SqlClient) => Promise<unknown>) => Promise<unknown> }).begin = async (callback) => callback(sql);
    __setMarketSqlForTest(sql);

    await expect(changeWorkspaceMemberRole({ userId, workspaceId, memberUserId: userId, role: "viewer" })).rejects.toThrow("LAST_OWNER");
  });

  test("adds and revokes an OpenClaw service identity with a content-free audit trail", async () => {
    process.env.DATABASE_URL = "postgresql://test:test@localhost:5432/test?sslmode=require";
    const statements: string[] = [];
    const agentId = "33333333-3333-4333-8333-333333333333";
    const sql = ((parts: TemplateStringsArray) => {
      const statement = parts.join("?").replace(/\s+/g, " ").trim();
      statements.push(statement);
      if (statement.startsWith("select w.id, w.name, w.slug, w.kind, m.role")) return Promise.resolve([{ id: workspaceId, name: "Research Team", slug: "team-research", kind: "team", role: "owner" }]);
      if (statement.startsWith("insert into bloom_workspace_agents")) return Promise.resolve([{
        id: agentId,
        workspace_id: workspaceId,
        provider: "openclaw",
        display_name: "OpenClaw",
        status: "active",
        created_at: "2026-09-09T10:00:00.000Z",
        revoked_at: null,
      }]);
      if (statement.startsWith("update bloom_workspace_agents")) return Promise.resolve([{ id: agentId }]);
      return Promise.resolve([]);
    }) as unknown as SqlClient;
    __setMarketSqlForTest(sql);

    const agent = await addWorkspaceAgent({ userId, workspaceId, provider: "openclaw" });
    await expect(revokeWorkspaceAgent({ userId, workspaceId, agentId })).resolves.toBe(true);

    expect(agent.agent.displayName).toBe("OpenClaw");
    expect(agent.pairingCode).toMatch(/^bloom_pair_/);
    expect(statements.some((statement) => statement.startsWith("insert into bloom_audit_events"))).toBe(true);
    expect(statements.some((statement) => statement.includes("insert into bloom_workspace_agents"))).toBe(true);
    expect(statements.some((statement) => statement.includes("update bloom_workspace_agents"))).toBe(true);
  });

  test("a revoked workspace agent token is refused on the very next call, without any cache", async () => {
    process.env.DATABASE_URL = "postgresql://test:test@localhost:5432/test?sslmode=require";
    const agentId = "33333333-3333-4333-8333-333333333333";
    const token = `bloom_agent_${"a".repeat(43)}`;
    let revoked = false;
    let lookups = 0;
    const sql = ((parts: TemplateStringsArray) => {
      const statement = parts.join("?").replace(/\s+/g, " ").trim();
      if (statement.startsWith("update bloom_workspace_agents set last_seen_at")) {
        lookups += 1;
        // The row is found only while the agent is active: the lookup carries the status check itself.
        expect(statement).toContain("status = 'active'");
        return Promise.resolve(revoked ? [] : [{ id: agentId, workspace_id: workspaceId, display_name: "OpenClaw" }]);
      }
      if (statement.startsWith("update bloom_workspace_agents")) { revoked = true; return Promise.resolve([{ id: agentId }]); }
      if (statement.startsWith("select w.id, w.name, w.slug, w.kind, m.role")) return Promise.resolve([{ id: workspaceId, name: "Research Team", slug: "team-research", kind: "team", role: "owner" }]);
      return Promise.resolve([]);
    }) as unknown as SqlClient;
    (sql as unknown as { notify: unknown }).notify = async () => undefined;
    __setMarketSqlForTest(sql);

    await expect(authenticateWorkspaceAgent(token)).resolves.toMatchObject({ id: agentId });
    await revokeWorkspaceAgent({ userId, workspaceId, agentId });
    await expect(authenticateWorkspaceAgent(token)).rejects.toThrow("Invalid agent token.");
    expect(lookups).toBe(2);
  });
});

describe("agent token rights, proposals and log", () => {
  const userId = "11111111-1111-4111-8111-111111111111";
  const workspaceId = "22222222-2222-4222-8222-222222222222";
  const tokenId = "44444444-4444-4444-8444-444444444444";
  const proposalId = "55555555-5555-4555-8555-555555555555";

  function rightsSql(options: { role?: string; eligible?: boolean; defaultAccess?: string | null; areas?: Array<{ area: string; access: string }> } = {}) {
    process.env.DATABASE_URL = "postgresql://test:test@localhost:5432/test?sslmode=require";
    const statements: Array<{ statement: string; params: unknown[] }> = [];
    const sql = ((parts: TemplateStringsArray, ...params: unknown[]) => {
      const statement = parts.join("?").replace(/\s+/g, " ").trim();
      statements.push({ statement, params });
      if (statement.startsWith("select w.id, w.name, w.slug, w.kind, m.role")) return Promise.resolve([{ id: workspaceId, name: "Team", slug: "team", kind: "team", role: options.role ?? "owner" }]);
      if (statement.startsWith("select t.id from bloom_access_tokens t")) return Promise.resolve(options.eligible === false ? [] : [{ id: tokenId }]);
      if (statement.startsWith("select default_access from bloom_agent_token_rights")) return Promise.resolve(options.defaultAccess === null ? [] : [{ default_access: options.defaultAccess ?? "write" }]);
      if (statement.startsWith("select area, access from bloom_agent_token_area_rights")) return Promise.resolve(options.areas ?? []);
      if (statement.startsWith("insert into bloom_agent_token_changes")) return Promise.resolve([{ id: "66666666-6666-4666-8666-666666666666" }]);
      if (statement.startsWith("update bloom_agent_token_proposals")) return Promise.resolve([{ id: proposalId }]);
      return Promise.resolve([]);
    }) as unknown as SqlClient & { begin: (callback: (transaction: SqlClient) => Promise<unknown>) => Promise<unknown>; json: (value: unknown) => unknown };
    (sql as unknown as { begin: unknown }).begin = async (callback: (transaction: SqlClient) => Promise<unknown>) => callback(sql);
    (sql as unknown as { json: unknown }).json = (value: unknown) => value;
    (sql as unknown as { notify: unknown }).notify = async () => undefined;
    __setMarketSqlForTest(sql);
    return statements;
  }

  test("E4 = V2 (#705): without an entry an agent token has no access (kein); an unknown value and invalid ids end in kein, an explicit propose stays", async () => {
    rightsSql({ defaultAccess: null });
    expect(await getAgentTokenRights(tokenId, workspaceId)).toEqual({ access: "kein", areas: {} });
    rightsSql({ defaultAccess: "admin", areas: [{ area: "Arbeit", access: "root" }, { area: "Learnings/dev-team", access: "write" }] });
    expect(await getAgentTokenRights(tokenId, workspaceId)).toEqual({ access: "kein", areas: { Arbeit: "kein", "Learnings/dev-team": "write" } });
    expect(await getAgentTokenRights("kein-uuid", workspaceId)).toEqual({ access: "kein", areas: {} });
    expect(await getAgentTokenRights(tokenId, "kein-uuid")).toEqual({ access: "kein", areas: {} });
    rightsSql({ defaultAccess: "propose", areas: [{ area: "Arbeit", access: "propose" }] });
    expect(await getAgentTokenRights(tokenId, workspaceId)).toEqual({ access: "propose", areas: { Arbeit: "propose" } });
  });

  test("E4 = V2 (#705): the owner's list marks a token without a row as not set with kein, and keeps an explicit propose", async () => {
    process.env.DATABASE_URL = "postgresql://test:test@localhost:5432/test?sslmode=require";
    const tokenRow = { id: tokenId, name: "Token", agent_name: "OpenClaw", scope: "write", allow_share: false, expires_at: null, last_used_at: null, email: "a@b.c", user_name: null };
    const sql = ((parts: TemplateStringsArray) => {
      const statement = parts.join("?").replace(/\s+/g, " ").trim();
      if (statement.startsWith("select w.id, w.name, w.slug, w.kind, m.role")) return Promise.resolve([{ id: workspaceId, name: "Team", slug: "team", kind: "team", role: "owner" }]);
      if (statement.startsWith("select t.id, t.name, t.agent_name")) return Promise.resolve([tokenRow, { ...tokenRow, id: "77777777-7777-4777-8777-777777777777", agent_name: "Alt" }]);
      if (statement.startsWith("select access_token_id, default_access from bloom_agent_token_rights")) return Promise.resolve([{ access_token_id: "77777777-7777-4777-8777-777777777777", default_access: "propose" }]);
      return Promise.resolve([]);
    }) as unknown as SqlClient;
    __setMarketSqlForTest(sql);
    const tokens = await listAgentTokensForWorkspace(userId, workspaceId);
    expect(tokens.find((token) => token.agentName === "OpenClaw")).toMatchObject({ configured: false, rights: { access: "kein", areas: {} } });
    expect(tokens.find((token) => token.agentName === "Alt")).toMatchObject({ configured: true, rights: { access: "propose", areas: {} } });
  });

  test("rights are read from the database on every call", async () => {
    const statements = rightsSql();
    await getAgentTokenRights(tokenId, workspaceId);
    await getAgentTokenRights(tokenId, workspaceId);
    expect(statements.filter(({ statement }) => statement.startsWith("select default_access from bloom_agent_token_rights"))).toHaveLength(2);
  });

  test("the workspace owner replaces the rights of an agent token; sub-areas are stored with a folded key", async () => {
    const statements = rightsSql();
    const rights = await setAgentTokenRights({ userId, workspaceId, tokenId, rights: { access: "read", areas: { "Learnings/dev-team": "write", Arbeit: "propose" } } });
    expect(rights.access).toBe("write"); // what the (mocked) database returns afterwards
    const writes = statements.filter(({ statement }) => /^(insert into|delete from) bloom_agent_token/.test(statement));
    expect(writes.map(({ statement }) => statement.split(" (")[0])).toEqual(["insert into bloom_agent_token_rights", "delete from bloom_agent_token_area_rights where access_token_id = ? and workspace_id = ?".split(" (")[0], "insert into bloom_agent_token_area_rights", "insert into bloom_agent_token_area_rights"]);
    expect(writes[2]!.params).toEqual([tokenId, workspaceId, "learnings/dev-team", "Learnings/dev-team", "write"]);
    expect(statements.some(({ statement }) => statement.startsWith("insert into bloom_audit_events"))).toBe(true);
  });

  test("only owners set rights, and only for an agent token that works in the workspace", async () => {
    rightsSql({ role: "editor" });
    await expect(setAgentTokenRights({ userId, workspaceId, tokenId, rights: { access: "write", areas: {} } })).rejects.toThrow("Only workspace owners");
    await expect(listAgentTokensForWorkspace(userId, workspaceId)).rejects.toThrow("Only workspace owners");
    const statements = rightsSql({ eligible: false });
    await expect(setAgentTokenRights({ userId, workspaceId, tokenId, rights: { access: "write", areas: {} } })).rejects.toThrow("Agent token not found.");
    expect(statements.some(({ statement }) => statement.startsWith("insert into bloom_agent_token_rights"))).toBe(false);
  });

  test("an approval names the reviewer in the log and keeps the old state for undo", async () => {
    const statements = rightsSql();
    const proposal = { id: proposalId, tokenId, workspaceId, agentName: "OpenClaw", tool: "bloommd_update_map", filename: "Arbeit – Plan.md", area: "Arbeit", baseVersion: 3, proposedMarkdown: "# Neu", summary: "1 node(s)", reason: null, source: null, status: "pending" as const, reviewerName: null, reviewReason: null, reviewedAt: null, createdAt: "2026-10-27T08:00:00Z" };
    expect(await finishAgentTokenProposal({ userId, workspaceId, proposal, action: "approved", reviewerName: "Olivia Owner", applied: { beforeMarkdown: "# Alt", createdMap: false, afterVersion: 4 } })).toBe("66666666-6666-4666-8666-666666666666");
    const update = statements.find(({ statement }) => statement.startsWith("update bloom_agent_token_proposals"))!;
    expect(update.statement).toContain("status = 'pending'");
    expect(update.params).toContain("Olivia Owner");
    const log = statements.find(({ statement }) => statement.startsWith("insert into bloom_agent_token_changes"))!;
    expect(log.params).toEqual(expect.arrayContaining([tokenId, "OpenClaw", "approved", "approved", "Arbeit", "Olivia Owner", "# Alt", false, 4]));
    // Only the newest changes keep their old state.
    expect(statements.some(({ statement }) => statement.startsWith("update bloom_agent_token_changes set before_markdown = null"))).toBe(true);
  });

  test("a change log entry is written for every agent change", async () => {
    const statements = rightsSql();
    await recordAgentTokenChange({ tokenId, workspaceId, agentName: "OpenClaw", event: "written", tool: "bloommd_create_map", filename: "Arbeit – Plan.md", area: "Arbeit", createdMap: true, afterVersion: 1 });
    expect(statements.filter(({ statement }) => statement.startsWith("insert into bloom_agent_token_changes"))).toHaveLength(1);
    // Nothing to prune without an old state.
    expect(statements.some(({ statement }) => statement.startsWith("update bloom_agent_token_changes set before_markdown = null"))).toBe(false);
  });

  test("a start note of `agent gate start` is logged with task, access and maps, a refusal as gate_denied (#599)", async () => {
    const statements = rightsSql();
    const maps = [{ path: "Learnings › dev-team – Neu.md", version: "7" }];
    const note = await recordAgentGateEvent({ tokenId, workspaceId, agentName: "OpenClaw", event: "gate_start", area: "Learnings/dev-team", task: "T1", details: { access: "read", maps } });
    expect(note.id).toBe("66666666-6666-4666-8666-666666666666");
    expect(Number.isNaN(Date.parse(note.createdAt))).toBe(false);
    await recordAgentGateEvent({ tokenId, workspaceId, agentName: "OpenClaw", event: "gate_denied", area: "Privat", task: "T1", details: { access: "kein" } });
    const inserts = statements.filter(({ statement }) => statement.startsWith("insert into bloom_agent_token_changes"));
    expect(inserts).toHaveLength(2);
    expect(inserts[0]!.statement).toContain("details");
    expect(inserts[0]!.params).toEqual(expect.arrayContaining([tokenId, "OpenClaw", "gate_start", "agent", "agent gate start", "Learnings/dev-team", "T1"]));
    expect(inserts[0]!.params).toContainEqual({ task: "T1", access: "read", maps });
    expect(inserts[1]!.params).toEqual(expect.arrayContaining(["gate_denied", "Privat"]));
    // No old state to keep, so nothing is pruned for undo.
    expect(statements.some(({ statement }) => statement.startsWith("update bloom_agent_token_changes set before_markdown = null"))).toBe(false);
  });

  test("a finish note of `agent gate finish` is logged with its summary and details, under the tool agent gate finish (#600)", async () => {
    const statements = rightsSql();
    const details = { startId: "s1", ok: false, maps: [], findings: [{ code: "kein_wissen" }], nothingNew: null };
    await recordAgentGateEvent({ tokenId, workspaceId, agentName: "OpenClaw", event: "gate_finish", area: "Learnings", task: "T1", summary: "T1: rot (kein_wissen), 0 Map(s) geprüft", details });
    const insert = statements.find(({ statement }) => statement.startsWith("insert into bloom_agent_token_changes"))!;
    expect(insert.params).toEqual(expect.arrayContaining(["gate_finish", "agent", "agent gate finish", "Learnings", "T1: rot (kein_wissen), 0 Map(s) geprüft"]));
    expect(insert.params).toContainEqual({ task: "T1", ...details });
  });

  test("the maps a token wrote or proposed since its start note are read oldest first, undone writes left out, proposals with their document (#600)", async () => {
    process.env.DATABASE_URL = "postgresql://test:test@localhost:5432/test?sslmode=require";
    const calls: Array<{ statement: string; params: unknown[] }> = [];
    const sql = ((parts: TemplateStringsArray, ...params: unknown[]) => {
      const statement = parts.join("?").replace(/\s+/g, " ").trim();
      calls.push({ statement, params });
      if (statement.includes("from bloom_agent_token_changes c")) {
        return Promise.resolve([
          { event: "written", filename: "Learnings – A.md", area: "Learnings", proposal_id: null, created_at: "2026-12-05T11:05:00.000Z", proposed_markdown: null },
          { event: "proposed", filename: "Learnings – B.md", area: "Learnings", proposal_id: "p1", created_at: new Date("2026-12-05T11:06:00.000Z"), proposed_markdown: "# B" },
        ]);
      }
      return Promise.resolve([]);
    }) as unknown as SqlClient;
    __setMarketSqlForTest(sql);
    expect(await listAgentGateChanges({ workspaceId, tokenId, since: "2026-12-05T11:00:00.000Z" })).toEqual([
      { event: "written", filename: "Learnings – A.md", area: "Learnings", proposalId: null, proposedMarkdown: null, createdAt: "2026-12-05T11:05:00.000Z" },
      { event: "proposed", filename: "Learnings – B.md", area: "Learnings", proposalId: "p1", proposedMarkdown: "# B", createdAt: "2026-12-05T11:06:00.000Z" },
    ]);
    const query = calls.find(({ statement }) => statement.includes("from bloom_agent_token_changes c"))!;
    expect(query.statement).toContain("event in ('written', 'proposed')");
    expect(query.statement).toContain("undone_at is null");
    expect(query.statement).toContain("order by c.created_at, c.id");
    expect(query.params).toEqual(expect.arrayContaining([workspaceId, tokenId, "2026-12-05T11:00:00.000Z"]));
    // Nothing is looked up for an invalid token or workspace id.
    calls.length = 0;
    expect(await listAgentGateChanges({ workspaceId: "kaputt", tokenId, since: "2026-12-05T11:00:00.000Z" })).toEqual([]);
    expect(calls).toHaveLength(0);
  });

  test("the lookup for gate finish asks for the newest start note of this token and task, and nothing else (#599)", async () => {
    const statements = rightsSql();
    expect(await findAgentGateStart({ workspaceId, tokenId, task: "T1" })).toBeNull();
    const lookup = statements.find(({ statement }) => statement.includes("from bloom_agent_token_changes") && statement.includes("details->>'task'"))!;
    expect(lookup.statement).toContain("event = 'gate_start'");
    expect(lookup.statement).toContain("order by created_at desc");
    expect(lookup.statement).toContain("limit 1");
    expect(lookup.params).toEqual([workspaceId, tokenId, "T1"]);
    // Without token, workspace or task there is nothing to ask.
    const before = statements.length;
    expect(await findAgentGateStart({ workspaceId, tokenId, task: "  " })).toBeNull();
    expect(await findAgentGateStart({ workspaceId: "kein-uuid", tokenId, task: "T1" })).toBeNull();
    expect(statements).toHaveLength(before);
  });

  test("the lookup returns the stored note with its details", async () => {
    process.env.DATABASE_URL = "postgresql://test:test@localhost:5432/test?sslmode=require";
    const details = { task: "T1", access: "read", maps: [{ path: "a.md", version: "1" }] };
    const sql = ((parts: TemplateStringsArray) => {
      const statement = parts.join("?").replace(/\s+/g, " ").trim();
      if (statement.includes("details->>'task'")) return Promise.resolve([{ id: "s1", access_token_id: tokenId, agent_name: "OpenClaw", event: "gate_start", origin: "agent", tool: "agent gate start", filename: null, area: "Learnings", proposal_id: null, summary: "T1", reason: null, source: null, reviewer_name: null, after_version: null, undone_at: null, created_at: "2026-12-05T11:00:00.000Z", details, undoable: false }]);
      return Promise.resolve([]);
    }) as unknown as SqlClient;
    (sql as unknown as { json: unknown }).json = (value: unknown) => value;
    __setMarketSqlForTest(sql);
    expect(await findAgentGateStart({ workspaceId, tokenId, task: "T1" })).toMatchObject({ id: "s1", tokenId, agentName: "OpenClaw", event: "gate_start", area: "Learnings", undoable: false, details });
  });

  test("a revoked access token is refused on the next call: the lookup checks revocation itself", async () => {
    process.env.DATABASE_URL = "postgresql://test:test@localhost:5432/test?sslmode=require";
    let revoked = false;
    let lookups = 0;
    const sql = ((parts: TemplateStringsArray) => {
      const statement = parts.join("?").replace(/\s+/g, " ").trim();
      if (statement.startsWith("update bloom_access_tokens t set last_used_at")) {
        lookups += 1;
        expect(statement).toContain("t.revoked_at is null");
        expect(statement).toContain("t.expires_at > now()");
        return Promise.resolve(revoked ? [] : [{ id: tokenId, user_id: userId, email: "o@example.test", name: "O", scope: "write", workspace_ids: null, agent_name: "OpenClaw", allow_share: false, client: null, expires_at: null }]);
      }
      if (statement.startsWith("update bloom_access_tokens set revoked_at")) { revoked = true; return Promise.resolve([{ id: tokenId }]); }
      return Promise.resolve([]);
    }) as unknown as SqlClient & { json: (value: unknown) => unknown };
    (sql as unknown as { json: unknown }).json = (value: unknown) => value;
    __setMarketSqlForTest(sql);

    const token = `bloom_pat_${"b".repeat(43)}`;
    expect(await resolveAccessToken(token)).toMatchObject({ tokenId, agentName: "OpenClaw" });
    expect(await revokeAccessToken(userId, tokenId)).toBe(true);
    expect(await resolveAccessToken(token)).toBeNull();
    expect(lookups).toBe(2);
  });

  test("the migration file and the schema db:migrate applies create the same agent token tables", async () => {
    process.env.DATABASE_URL = "postgresql://test:test@localhost:5432/test?sslmode=require";
    const normalize = (text: string) => text.replace(/\s+/g, " ").replace(/\( /g, "(").replace(/ \)/g, ")").trim();
    const file = readFileSync(join(import.meta.dir, "../../db/009_agent_token_rights.sql"), "utf8");
    // db/009 keeps its historical `default 'propose'` (db/022 changes it on existing databases); the inline schema creates new
    // databases with `default 'kein'` right away (E4 = V2, #705, #737). Everything else must match exactly.
    const oldDefault = "default_access text not null default 'propose'";
    const newDefault = "default_access text not null default 'kein'";
    const expected = file.split("\n").filter((line) => !line.trim().startsWith("--")).join("\n").split(";").map(normalize).filter(Boolean);
    expect(expected.filter((statement) => statement.includes(oldDefault))).toHaveLength(1);
    const expectedNow = expected.map((statement) => statement.replace(oldDefault, newDefault));
    const statements: string[] = [];
    const sql = ((parts: TemplateStringsArray) => {
      statements.push(normalize(parts.join("?")));
      return Promise.resolve([]);
    }) as unknown as SqlClient;
    __setMarketSqlForTest(sql);
    await migrateMarketSchema();
    expect(expected.length).toBe(7);
    expect(statements.filter((statement) => statement.includes("create table if not exists bloom_agent_token_rights") && statement.includes(newDefault))).toHaveLength(1);
    expect(statements.some((statement) => statement.includes(oldDefault))).toBe(false);
    // A semicolon inside an SQL comment once broke the inline copy; every statement must match exactly.
    for (const statement of expectedNow) expect(statements).toContain(statement);
  });

  test("E4 = V2 (#705): db/022 and the schema db:migrate applies set the column default of the rights to kein, once, without touching rows", async () => {
    process.env.DATABASE_URL = "postgresql://test:test@localhost:5432/test?sslmode=require";
    const normalize = (text: string) => text.replace(/\s+/g, " ").replace(/\( /g, "(").replace(/ \)/g, ")").trim();
    const file = readFileSync(join(import.meta.dir, "../../db/022_agent_rights_default_kein.sql"), "utf8");
    const expected = file.split("\n").filter((line) => !line.trim().startsWith("--")).join("\n").split(";").map(normalize).filter(Boolean);
    expect(expected).toEqual(["alter table bloom_agent_token_rights alter column default_access set default 'kein'"]);
    const run = async (columnDefault: string | null) => {
      const statements: string[] = [];
      const sql = ((parts: TemplateStringsArray) => {
        const statement = normalize(parts.join("?"));
        statements.push(statement);
        if (statement.startsWith("select column_default from information_schema.columns")) return Promise.resolve(columnDefault === null ? [] : [{ column_default: columnDefault }]);
        return Promise.resolve([]);
      }) as unknown as SqlClient;
      __setMarketSqlForTest(sql);
      await migrateMarketSchema();
      return statements;
    };
    for (const statement of expected) expect(await run("'propose'::text")).toContain(statement);
    // Already `kein` (second start): nothing is altered. No stored row is ever rewritten.
    const again = await run("'kein'::text");
    for (const statement of expected) expect(again).not.toContain(statement);
    for (const statements of [await run("'propose'::text"), again]) {
      expect(statements.filter((statement) => /^(update|delete from|insert into) bloom_agent_token_rights/.test(statement))).toEqual([]);
    }
  });

  test("the schema db:migrate applies widens the event check (gate_finish) and adds details like db/020_agent_gate_finish.sql (#599, #600)", async () => {
    process.env.DATABASE_URL = "postgresql://test:test@localhost:5432/test?sslmode=require";
    const normalize = (text: string) => text.replace(/\s+/g, " ").replace(/\( /g, "(").replace(/ \)/g, ")").trim();
    const file = readFileSync(join(import.meta.dir, "../../db/020_agent_gate_finish.sql"), "utf8");
    expect(readFileSync(join(import.meta.dir, "../../db/019_agent_gate_start.sql"), "utf8")).toContain("add column if not exists details jsonb");
    const expected = file.split("\n").filter((line) => !line.trim().startsWith("--")).join("\n").split(";").map(normalize).filter(Boolean);
    expect(expected).toHaveLength(3);
    const statements: string[] = [];
    // A table created by 009 still carries the old check: the lookup finds it, so it is replaced.
    const sql = ((parts: TemplateStringsArray) => {
      const statement = normalize(parts.join("?"));
      statements.push(statement);
      return Promise.resolve(statement.includes("from pg_constraint") && statement.includes("bloom_agent_token_changes_event_check") ? [{ conname: "bloom_agent_token_changes_event_check" }] : []);
    }) as unknown as SqlClient;
    __setMarketSqlForTest(sql);
    await migrateMarketSchema();
    expect(statements).toContain(expected[0]!);
    // Drop and add in one statement (#943): a failed add keeps the old check in place.
    const table = "alter table bloom_agent_token_changes ";
    expect(statements).toContain(`${table}drop constraint bloom_agent_token_changes_event_check, ${expected[2]!.slice(table.length)}`);
    // With the new check in place nothing is dropped again (no lock on every start).
    statements.length = 0;
    const current = ((parts: TemplateStringsArray) => {
      statements.push(normalize(parts.join("?")));
      return Promise.resolve([]);
    }) as unknown as SqlClient;
    __setMarketSqlForTest(current);
    await migrateMarketSchema();
    expect(statements.some((statement) => statement.startsWith("alter table bloom_agent_token_changes drop constraint"))).toBe(false);
  });

  test("db/023 and the schema db:migrate applies add the same failure columns to the embedding queue, idempotently (#800, @t800)", async () => {
    process.env.DATABASE_URL = "postgresql://test:test@localhost:5432/test?sslmode=require";
    const normalize = (text: string) => text.replace(/\s+/g, " ").trim();
    const file = readFileSync(join(import.meta.dir, "../../db/023_embedding_operations.sql"), "utf8");
    const fileStatements = file.split("\n").filter((line) => !line.trim().startsWith("--")).join("\n").split(";").map(normalize).filter(Boolean);
    expect(fileStatements).toEqual([
      "alter table bloom_embedding_queue add column if not exists failed_attempts int not null default 0",
      "alter table bloom_embedding_queue add column if not exists last_error_code text",
    ]);
    const statements: string[] = [];
    __setMarketSqlForTest(((parts: TemplateStringsArray) => {
      statements.push(normalize(parts.join("?")));
      return Promise.resolve([]);
    }) as unknown as SqlClient);
    await migrateMarketSchema();
    for (const statement of fileStatements) expect(statements).toContain(statement);
  });

  test("db/024 and the schema db:migrate applies create the same room history table, additive and idempotent (#861)", async () => {
    process.env.DATABASE_URL = "postgresql://test:test@localhost:5432/test?sslmode=require";
    const normalize = (text: string) => text.replace(/\s+/g, " ").replace(/\( /g, "(").replace(/ \)/g, ")").trim();
    const file = readFileSync(join(import.meta.dir, "../../db/024_document_lineage.sql"), "utf8");
    const fileStatements = file.split("\n").filter((line) => !line.trim().startsWith("--")).join("\n").split(";").map(normalize).filter(Boolean);
    expect(fileStatements).toHaveLength(1);
    const statements: string[] = [];
    __setMarketSqlForTest(((parts: TemplateStringsArray) => {
      statements.push(normalize(parts.join("?")));
      return Promise.resolve([]);
    }) as unknown as SqlClient);
    await migrateMarketSchema();
    for (const statement of fileStatements) expect(statements).toContain(statement);
    const table = fileStatements[0]!;
    // Idempotent and additive: it creates one table, changes no existing one, copies no data.
    expect(table).toMatch(/^create table if not exists bloom_document_lineage /);
    expect(fileStatements.some((statement) => /^(alter|drop|update|insert|delete)/.test(statement))).toBe(false);
    // The row belongs to its document: removed with it, and only for the workspace the document is in.
    expect(table).toContain("foreign key (document_id, workspace_id) references bloom_documents (id, workspace_id) on delete cascade");
  });

  test("the migration file and the schema db:migrate applies create the same embedding index, queue, switch and trigger (#691)", async () => {
    process.env.DATABASE_URL = "postgresql://test:test@localhost:5432/test?sslmode=require";
    const normalize = (text: string) => text.replace(/\s+/g, " ").replace(/\( /g, "(").replace(/ \)/g, ")").trim();
    const file = readFileSync(join(import.meta.dir, "../../db/021_embedding_index.sql"), "utf8");
    const code = file.split("\n").filter((line) => !line.trim().startsWith("--")).join("\n");
    const statements: string[] = [];
    const sql = ((parts: TemplateStringsArray) => {
      statements.push(normalize(parts.join("?")));
      return Promise.resolve([]);
    }) as unknown as SqlClient;
    __setMarketSqlForTest(sql);
    await migrateMarketSchema();
    // The two columns of #800 have their own file (db/023) and their own test below.
    const inline = statements.filter((statement) => /vector|semantic_search_enabled|bloom_embedding|bloom_documents_embedding/.test(statement) && !/failed_attempts|last_error_code/.test(statement));
    expect(inline).toHaveLength(9);
    // The trigger function holds semicolons inside $$ ... $$: split the file only outside of it.
    const fileStatements = normalize(code.replace(/\$\$([\s\S]*?)\$\$/g, (_, body: string) => `$$${body.replace(/;/g, "\u0000")}$$`))
      .split(";")
      .map((statement) => normalize(statement.replace(/\u0000/g, ";")))
      .filter(Boolean);
    expect(fileStatements).toHaveLength(9);
    // A semicolon inside the function body once could break the inline copy; every statement must match exactly.
    for (const statement of fileStatements) expect(statements).toContain(statement);
    // Pilot rule (2.5): the chunk table gets no ANN index, and holds neither text nor rights.
    const chunkTable = fileStatements.find((statement) => statement.startsWith("create table if not exists bloom_embedding_chunks"))!;
    expect(chunkTable).toContain("embedding vector(1024) not null");
    expect(chunkTable).not.toMatch(/markdown|content text|role|right|permission/);
    expect(statements.some((statement) => /using (hnsw|ivfflat)/i.test(statement))).toBe(false);
    // Idempotent: every statement is guarded.
    for (const statement of fileStatements) expect(statement).toMatch(/^(create extension if not exists|alter table \w+ add column if not exists|create table if not exists|create index if not exists|create or replace)/);
  });

  test("the migration file and the schema db:migrate applies create the same mail budget table (#169)", async () => {
    process.env.DATABASE_URL = "postgresql://test:test@localhost:5432/test?sslmode=require";
    const normalize = (text: string) => text.replace(/\s+/g, " ").replace(/\( /g, "(").replace(/ \)/g, ")").trim();
    const file = readFileSync(join(import.meta.dir, "../../db/010_account_mail_budget.sql"), "utf8");
    const expected = file.split("\n").filter((line) => !line.trim().startsWith("--")).join("\n").split(";").map(normalize).filter(Boolean);
    const statements: string[] = [];
    const sql = ((parts: TemplateStringsArray) => {
      statements.push(normalize(parts.join("?")));
      return Promise.resolve([]);
    }) as unknown as SqlClient;
    __setMarketSqlForTest(sql);
    await migrateMarketSchema();
    expect(expected.length).toBe(2);
    for (const statement of expected) expect(statements).toContain(statement);
  });

  test("the migration file and the schema db:migrate applies create the same waitlist transfer table (#105)", async () => {
    process.env.DATABASE_URL = "postgresql://test:test@localhost:5432/test?sslmode=require";
    const normalize = (text: string) => text.replace(/\s+/g, " ").replace(/\( /g, "(").replace(/ \)/g, ")").trim();
    const file = readFileSync(join(import.meta.dir, "../../db/011_waitlist_transfers.sql"), "utf8");
    const expected = file.split("\n").filter((line) => !line.trim().startsWith("--")).join("\n").split(";").map(normalize).filter(Boolean);
    const statements: string[] = [];
    const sql = ((parts: TemplateStringsArray) => {
      statements.push(normalize(parts.join("?")));
      return Promise.resolve([]);
    }) as unknown as SqlClient;
    __setMarketSqlForTest(sql);
    await migrateMarketSchema();
    expect(expected.length).toBe(1);
    for (const statement of expected) expect(statements).toContain(statement);
  });
  test("the migration file and the schema db:migrate applies create the same document revision table (#3)", async () => {
    process.env.DATABASE_URL = "postgresql://test:test@localhost:5432/test?sslmode=require";
    const normalize = (text: string) => text.replace(/\s+/g, " ").replace(/\( /g, "(").replace(/ \)/g, ")").trim();
    const file = readFileSync(join(import.meta.dir, "../../db/012_document_revisions.sql"), "utf8");
    const expected = file.split("\n").filter((line) => !line.trim().startsWith("--")).join("\n").split(";").map(normalize).filter(Boolean);
    const statements: string[] = [];
    const sql = ((parts: TemplateStringsArray) => {
      statements.push(normalize(parts.join("?")));
      return Promise.resolve([]);
    }) as unknown as SqlClient;
    __setMarketSqlForTest(sql);
    await migrateMarketSchema();
    expect(expected.length).toBe(2);
    for (const statement of expected) expect(statements).toContain(statement);
  });

  test("the migration file and the schema db:migrate applies add the same trial columns and reminder table (#274)", async () => {
    process.env.DATABASE_URL = "postgresql://test:test@localhost:5432/test?sslmode=require";
    const normalize = (text: string) => text.replace(/\s+/g, " ").replace(/\( /g, "(").replace(/ \)/g, ")").trim();
    const file = readFileSync(join(import.meta.dir, "../../db/013_trial_period.sql"), "utf8");
    const expected = file.split("\n").filter((line) => !line.trim().startsWith("--")).join("\n").split(";").map(normalize).filter(Boolean);
    const statements: string[] = [];
    const sql = ((parts: TemplateStringsArray) => {
      statements.push(normalize(parts.join("?")));
      return Promise.resolve([]);
    }) as unknown as SqlClient;
    __setMarketSqlForTest(sql);
    await migrateMarketSchema();
    expect(expected.length).toBe(7);
    for (const statement of expected) expect(statements).toContain(statement);
    // The backfill must come after the column that marks existing rows, and run after the waitlist table exists.
    const order = expected.map((statement) => statements.indexOf(statement));
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(statements.indexOf(expected[0]!)).toBeGreaterThan(statements.findIndex((statement) => statement.startsWith("create table if not exists bloom_waitlist_transfers")));
  });

  test("the migration file and the schema db:migrate move the existing accounts to the 60-day end and nothing else (#364)", async () => {
    process.env.DATABASE_URL = "postgresql://test:test@localhost:5432/test?sslmode=require";
    const normalize = (text: string) => text.replace(/\s+/g, " ").replace(/\( /g, "(").replace(/ \)/g, ")").trim();
    const file = readFileSync(join(import.meta.dir, "../../db/015_trial_legacy_60_days.sql"), "utf8");
    const expected = file.split("\n").filter((line) => !line.trim().startsWith("--")).join("\n").split(";").map(normalize).filter(Boolean);
    const statements: string[] = [];
    const sql = ((parts: TemplateStringsArray) => {
      statements.push(normalize(parts.join("?")));
      return Promise.resolve([]);
    }) as unknown as SqlClient;
    __setMarketSqlForTest(sql);
    await migrateMarketSchema();
    expect(expected).toEqual(["update bloom_users set trial_ends_at = '2027-01-14T00:00:00Z' where trial_legacy and trial_ends_at = '2026-12-15T00:00:00Z'"]);
    for (const statement of expected) expect(statements).toContain(statement);
    // Only the value that migration 013 wrote is moved, so it has to run after 013's own backfill and never touches other values.
    const backfill013 = statements.indexOf("update bloom_users set trial_ends_at = '2026-12-15T00:00:00Z' where trial_legacy and trial_ends_at is null");
    expect(backfill013).toBeGreaterThanOrEqual(0);
    expect(statements.indexOf(expected[0]!)).toBeGreaterThan(backfill013);
    expect(statements.filter((statement) => statement.includes("trial_ends_at = '2027-01-14T00:00:00Z'")).length).toBe(1);
    // The end in the file is the end in the trial code.
    expect(`'${LEGACY_TRIAL_ENDS_AT.replace(".000Z", "Z")}'`).toBe("'2027-01-14T00:00:00Z'");
  });

  test("the migration file and the schema db:migrate applies add the same canonical address column, guard flag and indexes (#277)", async () => {
    process.env.DATABASE_URL = "postgresql://test:test@localhost:5432/test?sslmode=require";
    const normalize = (text: string) => text.replace(/\s+/g, " ").replace(/\( /g, "(").replace(/ \)/g, ")").trim();
    const file = readFileSync(join(import.meta.dir, "../../db/014_email_canonical.sql"), "utf8");
    const expected = file.split("\n").filter((line) => !line.trim().startsWith("--")).join("\n").split(";").map(normalize).filter(Boolean);
    const statements: string[] = [];
    const sql = ((parts: TemplateStringsArray) => {
      statements.push(normalize(parts.join("?")));
      return Promise.resolve([]);
    }) as unknown as SqlClient;
    __setMarketSqlForTest(sql);
    await migrateMarketSchema();
    expect(expected.length).toBe(5);
    for (const statement of expected) expect(statements).toContain(statement);
    const order = expected.map((statement) => statements.indexOf(statement));
    expect(order).toEqual([...order].sort((a, b) => a - b));
    // The flag that marks existing rows must come with its default switch right after, and the
    // unique index must only cover guarded, confirmed accounts (so it never fails on old data).
    expect(expected[1]).toContain("add column if not exists trial_guarded boolean not null default false");
    expect(expected[2]).toBe("alter table bloom_users alter column trial_guarded set default true");
    expect(expected[4]).toContain("create unique index if not exists bloom_users_trial_canonical_idx");
    expect(expected[4]).toContain("where email_verified_at is not null and trial_guarded");
  });

  test("a confirmation that would start a second trial for a mailbox is part of the update, and a unique violation counts as blocked (#277)", async () => {
    process.env.DATABASE_URL = "postgresql://test:test@localhost:5432/test?sslmode=require";
    const userId = "11111111-1111-4111-8111-111111111111";
    const statements: string[] = [];
    let failWith: unknown = null;
    const sql = ((parts: TemplateStringsArray) => {
      const statement = parts.join("?").replace(/\s+/g, " ").trim();
      statements.push(statement);
      if (statement.startsWith("update bloom_users u set email_verified_at")) return failWith ? Promise.reject(failWith) : Promise.resolve([]);
      if (statement.startsWith("select 1 as known")) return Promise.resolve([{ known: 1 }]);
      return Promise.resolve([]);
    }) as unknown as SqlClient;
    (sql as unknown as { json: (value: unknown) => unknown }).json = (value) => value;
    __setMarketSqlForTest(sql);
    const { markEmailVerified } = await import("./db");

    // Nothing updated although the account exists: blocked.
    expect(await markEmailVerified(userId)).toBe("duplicate-trial");
    const update = statements.find((statement) => statement.startsWith("update bloom_users u set email_verified_at"))!;
    expect(update).toContain("not u.trial_guarded");
    expect(update).toContain("o.email_canonical = u.email_canonical and o.id <> u.id and o.email_verified_at is not null");
    expect(statements.some((statement) => statement.startsWith("insert into bloom_audit_events"))).toBe(true);

    // The unique index lost a race: the same answer. Any other error is not swallowed.
    failWith = Object.assign(new Error("duplicate key"), { code: "23505" });
    expect(await markEmailVerified(userId)).toBe("duplicate-trial");
    failWith = Object.assign(new Error("boom"), { code: "XX000" });
    await expect(markEmailVerified(userId)).rejects.toThrow("boom");
  });
});

describe("cloud document revisions (#3)", () => {
  const callerId = "11111111-1111-4111-8111-111111111111";
  const ownWorkspace = "33333333-3333-4333-8333-333333333333";
  const revisionId = "44444444-4444-4444-8444-444444444444";

  function revisionSql(rows: unknown[]) {
    process.env.DATABASE_URL = "postgresql://test:test@localhost:5432/test?sslmode=require";
    const statements: Array<{ statement: string; params: unknown[] }> = [];
    const sql = ((parts: TemplateStringsArray, ...params: unknown[]) => {
      const statement = parts.join("?").replace(/\s+/g, " ").trim();
      statements.push({ statement, params });
      if (statement.startsWith("select w.id, w.name, w.slug, w.kind, m.role")) return Promise.resolve([{ id: ownWorkspace, name: "Team", slug: "team", kind: "team", role: "viewer" }]);
      if (statement.startsWith("select r.")) return Promise.resolve(rows);
      return Promise.resolve([]);
    }) as unknown as SqlClient;
    __setMarketSqlForTest(sql);
    return statements;
  }

  test("lists the newest versions of a document of the caller's own workspace, readers included", async () => {
    const statements = revisionSql([
      { id: revisionId, version: "6", replaced_at: "2026-11-03T09:00:00.000Z", size: "42", author: "Ada" },
    ]);

    const revisions = await listCloudRevisions(callerId, "Notiz.md", ownWorkspace);

    expect(revisions).toEqual([{ id: revisionId, version: 6, replacedAt: "2026-11-03T09:00:00.000Z", size: 42, author: "Ada" }]);
    const query = statements.find(({ statement }) => statement.startsWith("select r."))!;
    // The workspace comes from the membership lookup, and rows are matched against it, never against a client value.
    expect(query.statement).toContain("d.workspace_id = ? and lower(d.filename) = lower(?)");
    expect(query.statement).toContain("r.workspace_id = d.workspace_id");
    expect(query.statement).toContain("order by r.version desc limit ?");
    expect(query.params).toEqual([ownWorkspace, "Notiz.md", 20]);
  });

  test("reads one version only inside the caller's workspace and only for a well-formed id", async () => {
    const statements = revisionSql([{ markdown: "# Old" }]);

    expect(await readCloudRevisionMarkdown(callerId, "Notiz.md", revisionId, ownWorkspace)).toBe("# Old");
    const query = statements.find(({ statement }) => statement.startsWith("select r."))!;
    expect(query.statement).toContain("d.workspace_id = ?");
    expect(query.statement).toContain("r.workspace_id = d.workspace_id");
    expect(query.params).toEqual([ownWorkspace, "Notiz.md", revisionId]);

    const before = statements.length;
    expect(await readCloudRevisionMarkdown(callerId, "Notiz.md", "not-a-uuid", ownWorkspace)).toBeNull();
    expect(statements.length).toBe(before);
  });

  test("a version of another workspace's document is not found", async () => {
    revisionSql([]);

    expect(await readCloudRevisionMarkdown(callerId, "Notiz.md", revisionId, ownWorkspace)).toBeNull();
    expect(await listCloudRevisions(callerId, "Notiz.md", ownWorkspace)).toEqual([]);
  });
});
