import { describe, expect, test } from "bun:test";
import { accessFor, type CloudAccessConfig } from "@bloommd/core/agent-ledger";
import { agentGate, agentNoAccessResponse, type AgentGate } from "./agent-gate";
import type { ApiRequestIdentity } from "./auth";

const agent: ApiRequestIdentity = { authKind: "access-token", userId: "11111111-1111-4111-8111-111111111111", tokenId: "22222222-2222-4222-8222-222222222222", agentName: "Bot" };
const personal: ApiRequestIdentity = { authKind: "access-token", userId: agent.userId, tokenId: agent.tokenId };
const session: ApiRequestIdentity = { authKind: "session", userId: agent.userId };

describe("agent gate without a workspace", () => {
  test("an agent token without a workspace gets no access (kein): the gate fails closed", async () => {
    const gate = await agentGate(agent, undefined, "Learnings › dev-team – Idee.md");
    expect(gate).toMatchObject({ access: "kein", area: "Learnings/dev-team", agentName: "Bot", tokenId: agent.tokenId });
  });

  test("tokens without an agent name and sessions are not limited by the gate", async () => {
    expect(await agentGate(personal, undefined, "a.md")).toBeNull();
    expect(await agentGate(session, undefined, "a.md")).toBeNull();
  });
});

describe("agentNoAccessResponse (#1297)", () => {
  const gateFor = (rights: CloudAccessConfig, area: string): AgentGate => ({ tokenId: agent.tokenId!, userId: agent.userId!, agentName: "Bot", workspaceId: "w", filename: `${area} – x.md`, area, access: accessFor(rights, area), rights });
  const rights: CloudAccessConfig = { access: "kein", areas: { Arbeit: "write", "Arbeit/Notizen": "propose", Privat: "kein" } };

  test("an area without an own rule does not exist for the agent: 404 AREA_UNKNOWN with the own areas", async () => {
    const response = agentNoAccessResponse(gateFor(rights, "Recherche"));
    expect(response.status).toBe(404);
    const body = (await response.json()) as { error: string; code: string; allowedAreas: unknown };
    expect(body.code).toBe("AREA_UNKNOWN");
    expect(body.error).toContain("Recherche");
    expect(body.error).toContain("bloommd_propose_area");
    expect(body.allowedAreas).toEqual([{ area: "Arbeit", access: "write" }, { area: "Arbeit/Notizen", access: "propose" }]);
  });

  test("an explicit kein stays 403 AGENT_NO_ACCESS and names no area", async () => {
    const response = agentNoAccessResponse(gateFor(rights, "Privat"));
    expect(response.status).toBe(403);
    const text = await response.text();
    expect(JSON.parse(text)).toEqual({ error: 'The agent "Bot" has no access to this area.', code: "AGENT_NO_ACCESS", allowedAreas: [{ area: "Arbeit", access: "write" }, { area: "Arbeit/Notizen", access: "propose" }] });
    expect(text).not.toContain("Privat");
  });

  test("the answer depends on the rights only: the same for any file name in the area", async () => {
    const a = agentNoAccessResponse({ ...gateFor(rights, "Recherche"), filename: "Recherche – Vorhanden.md" });
    const b = agentNoAccessResponse({ ...gateFor(rights, "Recherche"), filename: "Recherche – Frei.md" });
    expect(a.status).toBe(b.status);
    expect(await a.text()).toBe(await b.text());
  });

  test("without rights (no workspace) it stays 403", () => {
    expect(agentNoAccessResponse({ ...gateFor(rights, "Recherche"), rights: undefined }).status).toBe(403);
  });
});
