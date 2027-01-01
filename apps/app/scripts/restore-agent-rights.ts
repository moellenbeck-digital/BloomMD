/**
 * Shared by `restore-drill-marker.ts` (writes the expectation) and `verify-restore.ts` (checks it):
 * which tables carry the rights of agent tokens, and what the drill marker records about them (#927).
 *
 * Schema: `apps/app/src/lib/db.ts` (bloom_access_tokens and the four bloom_agent_token_* tables). This file
 * changes nothing in the schema or in the rights logic; it only names what a restore has to contain.
 */
import type { SqlClient } from "../src/lib/sql-client";

/** Token metadata plus the rights, proposals and change log of agent tokens. Order = order of the output. */
export const AGENT_RIGHTS_TABLES = [
  "bloom_access_tokens",
  "bloom_agent_token_rights",
  "bloom_agent_token_area_rights",
  "bloom_agent_token_proposals",
  "bloom_agent_token_changes",
] as const;

export type AgentRightsTable = (typeof AGENT_RIGHTS_TABLES)[number];

/** What the drill marker records at seed time (marker payload `restoreDrill.agentRights`). */
export type AgentRightsMarker = {
  /** Row counts of the five tables when the marker was written. */
  rowCounts: Record<AgentRightsTable, number>;
  /** Default right of the drill token in the drill workspace. */
  defaultRight: { access: string };
  /** Area right of the drill token in the drill workspace. */
  areaRight: { areaKey: string; area: string; access: string };
  proposalId: string;
  changeId: string;
};

/** Row counts of the five tables. The table names come from the constant above, never from input. */
export async function countAgentRightsTables(sql: Pick<SqlClient, "unsafe">): Promise<Record<AgentRightsTable, number>> {
  const selects = AGENT_RIGHTS_TABLES.map((table) => `(select count(*)::int from ${table}) as ${table}`).join(", ");
  const rows = await sql.unsafe(`select ${selects}`);
  const row = rows[0] as unknown as Record<AgentRightsTable, number>;
  return Object.fromEntries(AGENT_RIGHTS_TABLES.map((table) => [table, Number(row[table])])) as Record<AgentRightsTable, number>;
}

/** Reads `restoreDrill.agentRights` from a parsed marker payload; undefined when it is missing or incomplete. */
export function readAgentRightsMarker(restoreDrill: unknown): AgentRightsMarker | undefined {
  const raw = (restoreDrill as { agentRights?: Partial<AgentRightsMarker> } | undefined)?.agentRights;
  if (!raw?.rowCounts || !raw.defaultRight?.access || !raw.areaRight?.areaKey || !raw.areaRight.area || !raw.areaRight.access || !raw.proposalId || !raw.changeId) {
    return undefined;
  }
  const rowCounts = {} as Record<AgentRightsTable, number>;
  for (const table of AGENT_RIGHTS_TABLES) {
    const value = Number(raw.rowCounts[table]);
    if (!Number.isInteger(value) || value < 0) return undefined;
    rowCounts[table] = value;
  }
  return { rowCounts, defaultRight: raw.defaultRight as AgentRightsMarker["defaultRight"], areaRight: raw.areaRight as AgentRightsMarker["areaRight"], proposalId: raw.proposalId, changeId: raw.changeId };
}
