/** The server limits a cloud map "Finanzen › Spesen – …" by a rule stored in either spelling. */
import { describe, expect, mock, test } from "bun:test";
import type { ApiRequestIdentity } from "./auth";

let rights: { access: string; areas: Record<string, string> } = { access: "kein", areas: {} };
mock.module("./db", () => ({ getAgentTokenRights: async () => rights }));
const { agentGate, withAgentReadLimit } = await import("./agent-gate");

const agent: ApiRequestIdentity = { authKind: "access-token", userId: "11111111-1111-4111-8111-111111111111", tokenId: "22222222-2222-4222-8222-222222222222", agentName: "Bot" };
const HIDDEN = "Finanzen › Spesen – Beleg.md";
const store = {
  list: async () => [{ filename: HIDDEN }, { filename: "Finanzen – Plan.md" }],
  read: async (filename: string) => ({ filePath: filename }),
  history: async (_filename: string) => [{ id: "1" }],
  readRevision: async (_filename: string, _revisionId: string): Promise<string | null> => "inhalt",
};

describe("rules in the › spelling on the server", () => {
  test("kein hides the map from list, read, history and revision", async () => {
    rights = { access: "kein", areas: { Finanzen: "read", "Finanzen › Spesen": "kein" } };
    const limited = await withAgentReadLimit(store, agent, "w");
    expect((await limited.list()).map((entry) => entry.filename)).toEqual(["Finanzen – Plan.md"]);
    await expect(limited.read(HIDDEN)).rejects.toThrow("not found");
    expect(await limited.history(HIDDEN)).toEqual([]);
    expect(await limited.readRevision(HIDDEN, "1")).toBeNull();
  });

  test("a half-typed grant opens nothing, a half-typed lock locks", async () => {
    rights = { access: "kein", areas: { "Finanzen ›": "write" } };
    expect((await agentGate(agent, "w", HIDDEN))?.access).toBe("kein");
    expect((await agentGate(agent, "w", "Finanzen – Plan.md"))?.access).toBe("kein");
    rights = { access: "write", areas: { "Finanzen ›": "kein" } };
    expect((await agentGate(agent, "w", HIDDEN))?.access).toBe("kein");
  });

  test("read under a writable parent is read at the gate", async () => {
    rights = { access: "kein", areas: { Finanzen: "write", "Finanzen › Spesen": "read" } };
    expect((await agentGate(agent, "w", HIDDEN))?.access).toBe("read");
    expect((await agentGate(agent, "w", "Finanzen – Plan.md"))?.access).toBe("write");
  });
});
