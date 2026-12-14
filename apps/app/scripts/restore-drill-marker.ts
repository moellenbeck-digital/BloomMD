import { randomUUID } from "node:crypto";
import { createSqlClient } from "../src/lib/sql-client";
import { countAgentRightsTables, type AgentRightsMarker } from "./restore-agent-rights";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("DATABASE_URL is required.");

const action = process.argv[2] ?? "seed";
const sql = createSqlClient(databaseUrl);

type DrillIds = {
  runId: string;
  eventId: string;
  userA: string;
  userB: string;
  workspace: string;
  document: string;
  view: string;
  session: string;
  authToken: string;
  accessToken: string;
  auditEvent: string;
  agentProposal: string;
  agentChange: string;
  filename: string;
  markdown: string;
};

// Invented rights of the drill token (#927); `verify-restore` expects exactly these values after a restore.
const DRILL_DEFAULT_ACCESS = "propose";
const DRILL_AREA = { areaKey: "restore drill", area: "Restore Drill", access: "write" };

function buildPayload(ids: DrillIds, agentRights: AgentRightsMarker) {
  return {
    restoreDrill: {
      version: 2,
      ids,
      agentRights,
      seededAt: new Date().toISOString(),
    },
  };
}

function parseJsonPayload(payload: unknown): unknown {
  let value = payload;
  for (let depth = 0; depth < 2 && typeof value === "string"; depth += 1) {
    value = JSON.parse(value) as unknown;
  }
  return value;
}

function readDrillIds(payload: unknown): DrillIds {
  const record = parseJsonPayload(payload) as { restoreDrill?: { ids?: Partial<DrillIds> } };
  const ids = record.restoreDrill?.ids;
  if (!ids?.eventId || !ids.userA || !ids.userB || !ids.workspace || !ids.document || !ids.filename || !ids.markdown) {
    throw new Error("Restore drill marker payload is incomplete.");
  }
  return ids as DrillIds;
}

async function seed() {
  const runId = randomUUID();
  const ids: DrillIds = {
    runId,
    eventId: `restore-drill-${runId}`,
    userA: randomUUID(),
    userB: randomUUID(),
    workspace: randomUUID(),
    document: randomUUID(),
    view: randomUUID(),
    session: randomUUID(),
    authToken: randomUUID(),
    accessToken: randomUUID(),
    auditEvent: randomUUID(),
    agentProposal: randomUUID(),
    agentChange: randomUUID(),
    filename: `restore-drill-${runId}.md`,
    markdown: `# Restore Drill ${runId}\n\nThis document proves that the CNPG restore contains seeded BloomMD tenant data.`,
  };

  await sql.begin(async (tx) => {
    // No `+tag` in the addresses: the canonical address (unique per trial mailbox) drops it, and both drill users would collide.
    await tx`
      insert into bloom_users (id, email, name, email_verified_at)
      values
        (${ids.userA}, ${`restore-drill-${runId}-a@bloommd.invalid`}, 'Restore Drill A', now()),
        (${ids.userB}, ${`restore-drill-${runId}-b@bloommd.invalid`}, 'Restore Drill B', now())
    `;
    await tx`
      insert into bloom_workspaces (id, owner_user_id, name, slug, kind)
      values (${ids.workspace}, ${ids.userA}, 'Restore Drill Workspace', ${`restore-drill-${runId}`}, 'team')
    `;
    await tx`
      insert into bloom_workspace_members (workspace_id, user_id, role)
      values
        (${ids.workspace}, ${ids.userA}, 'owner'),
        (${ids.workspace}, ${ids.userB}, 'editor')
    `;
    await tx`
      insert into bloom_documents (id, workspace_id, filename, markdown, frontmatter, version, created_by, updated_by)
      values (${ids.document}, ${ids.workspace}, ${ids.filename}, ${ids.markdown}, ${tx.json({ restoreDrill: runId })}, 7, ${ids.userA}, ${ids.userB})
    `;
    await tx`
      insert into bloom_document_views (id, workspace_id, document_id, user_id, name, view)
      values (${ids.view}, ${ids.workspace}, ${ids.document}, ${ids.userA}, 'Restore Drill View', ${tx.json({ x: 12, y: 34, zoom: 1.25 })})
    `;
    await tx`
      insert into bloom_sessions (id, user_id, expires_at)
      values (${ids.session}, ${ids.userA}, now() + interval '1 day')
    `;
    await tx`
      insert into bloom_auth_tokens (id, user_id, email, purpose, token_hash, expires_at)
      values (${ids.authToken}, ${ids.userA}, ${`restore-drill-${runId}-a@bloommd.invalid`}, 'email-verification', ${`restore-drill-auth-${runId}`}, now() + interval '1 day')
    `;
    await tx`
      insert into bloom_access_tokens (id, user_id, name, token_hash, expires_at, agent_name)
      values (${ids.accessToken}, ${ids.userA}, 'Restore Drill Access Token', ${`restore-drill-access-${runId}`}, now() + interval '1 day', 'Restore Drill Agent')
    `;
    await tx`
      insert into bloom_agent_token_rights (access_token_id, workspace_id, default_access, updated_by)
      values (${ids.accessToken}, ${ids.workspace}, ${DRILL_DEFAULT_ACCESS}, ${ids.userA})
    `;
    await tx`
      insert into bloom_agent_token_area_rights (access_token_id, workspace_id, area_key, area, access)
      values (${ids.accessToken}, ${ids.workspace}, ${DRILL_AREA.areaKey}, ${DRILL_AREA.area}, ${DRILL_AREA.access})
    `;
    await tx`
      insert into bloom_agent_token_proposals (id, access_token_id, workspace_id, agent_name, tool, filename, proposed_markdown, summary)
      values (${ids.agentProposal}, ${ids.accessToken}, ${ids.workspace}, 'Restore Drill Agent', 'restore-drill', ${ids.filename}, '# Restore Drill proposal', 'Restore drill proposal')
    `;
    await tx`
      insert into bloom_agent_token_changes (id, access_token_id, workspace_id, agent_name, event, origin, tool, filename, summary)
      values (${ids.agentChange}, ${ids.accessToken}, ${ids.workspace}, 'Restore Drill Agent', 'proposed', 'agent', 'restore-drill', ${ids.filename}, 'Restore drill change log entry')
    `;
    await tx`
      insert into bloom_audit_events (id, actor_user_id, event_type, outcome, target_type, target_id)
      values (${ids.auditEvent}, ${ids.userA}, 'restore_drill.seeded', 'success', 'workspace', ${ids.workspace})
    `;
    // Row counts at marker time: verify-restore compares them with the restore, table by table.
    const agentRights: AgentRightsMarker = {
      rowCounts: await countAgentRightsTables(tx),
      defaultRight: { access: DRILL_DEFAULT_ACCESS },
      areaRight: DRILL_AREA,
      proposalId: ids.agentProposal,
      changeId: ids.agentChange,
    };
    await tx`
      insert into bloom_stripe_events (id, type, processed_at, payload)
      values (${ids.eventId}, 'restore.drill', now(), ${tx.json(buildPayload(ids, agentRights))})
    `;
  });

  console.log(JSON.stringify({ action: "seed", eventId: ids.eventId, workspaceId: ids.workspace, documentId: ids.document }));
}

async function cleanup() {
  const eventId = process.env.RESTORE_DRILL_EVENT_ID;
  if (!eventId) throw new Error("RESTORE_DRILL_EVENT_ID is required for cleanup.");

  const rows = await sql`select payload from bloom_stripe_events where id = ${eventId} limit 1`;
  if (rows.length === 0) {
    console.log(JSON.stringify({ action: "cleanup", eventId, cleaned: false, reason: "marker-missing" }));
    return;
  }

  const ids = readDrillIds((rows[0] as { payload: unknown }).payload);
  await sql.begin(async (tx) => {
    await tx`delete from bloom_audit_events where id = ${ids.auditEvent}`;
    // Agent rights of the drill token (older markers carry no ids for proposal and change: the token delete cascades).
    await tx`delete from bloom_agent_token_changes where access_token_id = ${ids.accessToken}`;
    await tx`delete from bloom_agent_token_proposals where access_token_id = ${ids.accessToken}`;
    await tx`delete from bloom_agent_token_area_rights where access_token_id = ${ids.accessToken}`;
    await tx`delete from bloom_agent_token_rights where access_token_id = ${ids.accessToken}`;
    await tx`delete from bloom_sessions where id = ${ids.session}`;
    await tx`delete from bloom_auth_tokens where id = ${ids.authToken}`;
    await tx`delete from bloom_access_tokens where id = ${ids.accessToken}`;
    await tx`delete from bloom_document_views where id = ${ids.view}`;
    await tx`delete from bloom_documents where id = ${ids.document}`;
    await tx`delete from bloom_workspace_members where workspace_id = ${ids.workspace}`;
    await tx`delete from bloom_workspaces where id = ${ids.workspace}`;
    await tx`delete from bloom_users where id in (${ids.userA}, ${ids.userB})`;
    await tx`delete from bloom_stripe_events where id = ${eventId}`;
  });

  console.log(JSON.stringify({ action: "cleanup", eventId, cleaned: true }));
}

try {
  if (action === "seed") await seed();
  else if (action === "cleanup") await cleanup();
  else throw new Error(`Unknown action: ${action}`);
} finally {
  await sql.end();
}
