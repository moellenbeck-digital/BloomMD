/** #838 — the owner is told when an agent may read nothing, and a refused token says what to do. */
import { describe, expect, test } from "bun:test";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NO_ACCESS_NOTE, noAccessNote } from "./access-hint";
import { CloudAgentApi, TOKEN_REFUSED_MESSAGE } from "./cloud-agent";
import { CloudKnowledgeStore } from "./knowledge-store";

describe("agent without read access (#838)", () => {
  test("the setup output names it to the owner", () => {
    expect(noAccessNote({ access: "kein" })).toEqual({ leserechte: NO_ACCESS_NOTE });
    expect(noAccessNote({ access: "kein", areas: { Offen: "kein" } })).toEqual({ leserechte: NO_ACCESS_NOTE });
  });

  test("stays quiet as soon as anything may be read", () => {
    expect(noAccessNote({ access: "read" })).toEqual({});
    expect(noAccessNote({ access: "kein", areas: { Offen: "read" } })).toEqual({});
  });
});

describe("refused access token (#838)", () => {
  const refused = (async () => Response.json({ error: "Unauthorized" }, { status: 401 })) as unknown as typeof fetch;
  const options = { url: "https://app.bloommd.test", token: "secret-token-value", fetch: refused, stateDir: join(tmpdir(), "bloommd-t838-unused") };

  test("MCP/CLI reads and owner commands name the cause without the token", async () => {
    for (const call of [() => new CloudKnowledgeStore(options).list(), () => new CloudAgentApi(options).selfRights()]) {
      const error = await call().then(() => null, (reason: unknown) => reason as Error);
      expect(error?.message).toBe(TOKEN_REFUSED_MESSAGE);
      expect(error?.message).not.toContain("secret-token-value");
    }
  });
});
