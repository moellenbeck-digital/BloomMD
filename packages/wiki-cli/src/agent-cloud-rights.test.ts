/** `agent rights` / `agent setup` against a cloud (E4 = V2, #705), with a stand-in server for the owner routes. */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { runAgentCli } from "./agent-cli";

const original = { fetch: globalThis.fetch, token: process.env.BLOOMMD_TOKEN, log: console.log, error: console.error };
const put: unknown[] = [];

const token = (id: string, agentName: string, configured: boolean, access: string) => ({ tokenId: id, tokenName: `${agentName} Token`, agentName, scope: "write", configured, rights: { access, areas: {} } });

beforeEach(() => {
  put.length = 0;
  process.env.BLOOMMD_TOKEN = "owner-token";
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    if (!url.pathname.endsWith("/agent-rights")) return new Response("{}", { status: 404 });
    if (init?.method === "PUT") {
      const body = JSON.parse(String(init.body)) as { tokenId: string; access: string; areas: Record<string, string> };
      put.push(body);
      return Response.json({ rights: { access: body.access, areas: body.areas } });
    }
    return Response.json({ tokens: [token("t-neu", "Neu", false, "kein"), token("t-alt", "Alt", true, "propose")] });
  }) as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = original.fetch;
  if (original.token === undefined) delete process.env.BLOOMMD_TOKEN;
  else process.env.BLOOMMD_TOKEN = original.token;
  console.log = original.log;
  console.error = original.error;
});

async function cli(args: string[]) {
  const out: string[] = [];
  console.log = (...values: unknown[]) => void out.push(values.join(" "));
  console.error = () => undefined;
  const code = await runAgentCli(args, "test");
  return { code, out: out.join("\n") };
}

describe("cloud rights without an entry (#705)", () => {
  test("agent rights --cloud shows a token without a row as kein (kein Eintrag) and leaves an explicit propose alone", async () => {
    const { code, out } = await cli(["rights", "--cloud", "https://app.bloommd.test", "--workspace", "w1"]);
    expect(code).toBe(0);
    const list = JSON.parse(out) as Array<{ agent: string; configured: boolean; rights: { access: string }; recht?: string }>;
    const fresh = list.find((entry) => entry.agent === "Neu")!;
    expect(fresh).toMatchObject({ configured: false, rights: { access: "kein" }, recht: "kein (kein Eintrag)" });
    const old = list.find((entry) => entry.agent === "Alt")!;
    expect(old).toMatchObject({ configured: true, rights: { access: "propose" } });
    expect(old.recht).toBeUndefined();
  });

  test("agent setup --cloud without --access sets kein; an explicit --access propose sets propose again", async () => {
    expect((await cli(["setup", "--cloud", "https://app.bloommd.test", "--workspace", "w1", "--agent", "Neu"])).code).toBe(0);
    expect(put.at(-1)).toMatchObject({ tokenId: "t-neu", access: "kein", areas: {} });
    expect((await cli(["setup", "--cloud", "https://app.bloommd.test", "--workspace", "w1", "--agent", "Neu", "--access", "propose"])).code).toBe(0);
    expect(put.at(-1)).toMatchObject({ tokenId: "t-neu", access: "propose" });
  });
});
