import { join } from "node:path";
import type { WikiAgentRights } from "@bloommd/core/wiki-agent";
import { resolveVaultIdentity, isBoundToPerson } from "./vault-agents";

/**
 * Rights of the actor behind a Wiki MCP server (#950), read on every call so a right taken away applies to the next one.
 *
 * Same rule as the vault search: with a key (`BLOOMMD_AGENT_KEY`) the rights of that agent come from
 * `<bundle>/.bloommd/agents.json`; an unknown key or an unreadable registry gives `kein` (fail closed). A key that is set
 * but empty counts like an unknown key (`kein`): a misconfigured agent must not end up with the person's view. Only a
 * variable that is not set at all means the caller is the person who started the server (nothing limited, `undefined`).
 */
export async function wikiAgentRights(bundleDir: string, key: string | undefined, label = "Wiki MCP"): Promise<WikiAgentRights | undefined> {
  if (key === undefined && !isBoundToPerson()) return undefined;
  if (key !== undefined && !key.trim()) return { actor: "leerer Schlüssel", access: "kein", areas: {} };
  const identity = await resolveVaultIdentity(join(bundleDir, ".bloommd"), key, label);
  return { actor: identity.agent, access: identity.rights.access, areas: identity.rights.areas };
}
