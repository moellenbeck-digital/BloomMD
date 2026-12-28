/**
 * `forAgent`: a read made for another agent hands out only what both may read. A reads X and Y, B only X.
 * The word CANARY-Y lies in Y; with `forAgent: B` A's answers must be those of a vault without Y.
 */
import { describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agentVaultService } from "./agent-cli";
import { KNOWLEDGE_TOOLS, knowledgeServerOptions } from "./knowledge-mcp";
import { KnowledgeService } from "./knowledge-service";
import { CloudKnowledgeStore } from "./knowledge-store";
import { handleMcpMessage, type McpServerOptions } from "./mcp";
import { setAgentRights } from "./vault-agents";

const CANARY = "CANARY-Y";
const X = `# Offen <!-- bloommd:id=root -->

## Sichtbar <!-- bloommd:id=n1 -->

Siehe [[Geheim]].

## Offene Aufgabe <!-- bloommd:id=n2 --> <!-- bloommd:meta={"kind":"task","status":"open","relations":[{"target":"Y/Geheim.md#n2","label":"braucht"}]} -->

## Beschluss <!-- bloommd:id=n3 --> <!-- bloommd:meta={"kind":"decision","decision":"accepted"} -->
`;
const Y = `# Geheim <!-- bloommd:id=root -->

## ${CANARY} <!-- bloommd:id=n1 -->

Siehe [[Offen]] und ${CANARY}.

## ${CANARY} Aufgabe <!-- bloommd:id=n2 --> <!-- bloommd:meta={"kind":"task","status":"open"} -->

## ${CANARY} Beschluss <!-- bloommd:id=n3 --> <!-- bloommd:meta={"kind":"decision","decision":"accepted"} -->
`;

async function vault(withY: boolean) {
  const root = await mkdtemp(join(tmpdir(), "bloommd-for-agent-"));
  await mkdir(join(root, "X"), { recursive: true });
  await writeFile(join(root, "X/Offen.md"), X, "utf8");
  if (withY) {
    await mkdir(join(root, "Y"), { recursive: true });
    await writeFile(join(root, "Y/Geheim.md"), Y, "utf8");
  }
  const state = join(root, ".bloommd");
  const a = await setAgentRights(state, "A", { access: "kein", areas: { X: "read", Y: "read" } });
  const b = await setAgentRights(state, "B", { access: "kein", areas: { X: "read" } });
  return { root, keyA: a.key!, keyB: b.key! };
}

async function server(root: string, key: string) {
  return knowledgeServerOptions({ vault: await agentVaultService(root, "Label", key) }, "test");
}

/** The answer as the model gets it, errors included. */
async function ask(options: McpServerOptions, name: string, args: Record<string, unknown>): Promise<{ isError: boolean; text: string }> {
  let answer = { isError: false, text: "" };
  await handleMcpMessage(options, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }, (message) => {
    const result = message.result as { isError?: boolean; content: Array<{ text: string }> };
    answer = { isError: result.isError === true, text: result.content[0]!.text };
  });
  return answer;
}

const SUPPORTED = ["bloommd_overview", "bloommd_search", "bloommd_get_map", "bloommd_get_node", "bloommd_backlinks", "bloommd_tasks", "bloommd_decisions"];

/** Every read that takes `forAgent`, including paths into Y in other spellings. */
const READS: Array<[string, Record<string, unknown>]> = [
  ["bloommd_overview", {}],
  ["bloommd_search", { query: CANARY }],
  ["bloommd_search", { query: CANARY, area: "Y" }],
  ["bloommd_search", { query: CANARY, mode: "hybrid" }],
  ["bloommd_search", { query: "Sichtbar" }],
  ["bloommd_get_map", { path: "X/Offen.md" }],
  ["bloommd_get_map", { path: "Y/Geheim.md" }],
  ["bloommd_get_map", { path: "y/geheim.md" }],
  ["bloommd_get_node", { path: "Y/Geheim.md", nodeId: "n1" }],
  ["bloommd_get_node", { path: "X/Offen.md", nodeId: "n2" }],
  ["bloommd_backlinks", { path: "X/Offen.md" }],
  ["bloommd_backlinks", { path: "Y/Geheim.md" }],
  ["bloommd_tasks", {}],
  ["bloommd_tasks", { area: "Y" }],
  ["bloommd_decisions", {}],
];

describe("forAgent narrows reads to what both agents may read", () => {
  test("A for B answers exactly like a vault without Y", async () => {
    const full = await vault(true);
    const bare = await vault(false);
    const withY = await server(full.root, full.keyA);
    const withoutY = await server(bare.root, bare.keyA);
    for (const [name, args] of READS) {
      const got = await ask(withY, name, { ...args, forAgent: "B" });
      expect({ name, args, ...got }).toEqual({ name, args, ...(await ask(withoutY, name, { ...args, forAgent: "B" })) });
      // The query is echoed by the search; apart from that nothing of Y shows.
      expect(got.text.replace(`"query": "${CANARY}"`, "")).not.toContain(`${CANARY} `);
    }
  });

  test("tasks, decisions and relations: without forAgent they reach into Y, with it they do not", async () => {
    const full = await vault(true);
    const options = await server(full.root, full.keyA);
    for (const [name, args] of [["bloommd_tasks", {}], ["bloommd_decisions", {}], ["bloommd_get_node", { path: "X/Offen.md", nodeId: "n2" }]] as const) {
      expect((await ask(options, name, args)).text).toContain(`${CANARY} `);
      const narrowed = await ask(options, name, { ...args, forAgent: "B" });
      expect(narrowed.isError).toBe(false);
      expect(narrowed.text).toContain("X/Offen.md");
      expect(narrowed.text).not.toContain(`${CANARY} `);
    }
  });

  test("a slip in the name is refused, never ignored", async () => {
    const full = await vault(true);
    const options = await server(full.root, full.keyA);
    for (const name of SUPPORTED) {
      for (const slip of ["forAgents", "for", "onBehalfOf", "agent", "f\u043erAgent", "f\u03bfrAgent", "forAgnet", "forAegnt", "forAgen", "forAgnt", "forUser", "zugunsten"]) {
        const declared = KNOWLEDGE_TOOLS.find((tool) => tool.name === name)!.inputSchema.properties as object;
        const args = Object.fromEntries(Object.entries({ path: "Y/Geheim.md", nodeId: "n1", query: CANARY }).filter(([key]) => key in declared));
        const answer = await ask(options, name, { ...args, [slip]: "B" });
        expect({ name, slip, isError: answer.isError }).toEqual({ name, slip, isError: true });
        expect(answer.text).toContain(`"${slip}"`);
        expect(answer.text).not.toContain(`${CANARY} `);
      }
    }
  });

  test("a locked map looks like a missing one", async () => {
    const full = await vault(true);
    const options = await server(full.root, full.keyA);
    const locked = await ask(options, "bloommd_get_map", { path: "Y/Geheim.md", forAgent: "B" });
    expect(locked).toEqual({ isError: true, text: 'Map "Y/Geheim.md" not found.' });
    const search = JSON.parse((await ask(options, "bloommd_search", { query: CANARY, forAgent: "B" })).text) as { hits: unknown[] };
    expect(search.hits).toEqual([]);
  });

  test("counter check: without forAgent A finds the word, so the protection hangs on the parameter", async () => {
    const full = await vault(true);
    const options = await server(full.root, full.keyA);
    expect((await ask(options, "bloommd_search", { query: CANARY })).text).toContain("Y/Geheim.md");
    expect((await ask(options, "bloommd_get_map", { path: "Y/Geheim.md" })).text).toContain(CANARY);
    // The same service is not narrowed by an earlier call.
    await ask(options, "bloommd_search", { query: CANARY, forAgent: "B" });
    expect((await ask(options, "bloommd_search", { query: CANARY })).text).toContain("Y/Geheim.md");
    expect((await ask(options, "bloommd_search", { query: CANARY, forAgent: " a " })).text).toContain("Y/Geheim.md");
  });

  test("naming a stronger agent opens nothing", async () => {
    const full = await vault(true);
    const options = await server(full.root, full.keyB);
    const search = JSON.parse((await ask(options, "bloommd_search", { query: CANARY, forAgent: "A" })).text) as { hits: unknown[] };
    expect(search.hits).toEqual([]);
    expect((await ask(options, "bloommd_get_map", { path: "Y/Geheim.md", forAgent: "A" })).text).toBe('Map "Y/Geheim.md" not found.');
  });

  test("an unknown name or an unreadable registry gives nothing", async () => {
    const full = await vault(true);
    const options = await server(full.root, full.keyA);
    const overview = JSON.parse((await ask(options, "bloommd_overview", { forAgent: "Unbekannt" })).text);
    expect(overview).toMatchObject({ defaultAccess: "kein", areas: [], maps: [] });
    expect((await ask(options, "bloommd_get_map", { path: "X/Offen.md", forAgent: "Unbekannt" })).text).toBe('Map "X/Offen.md" not found.');
    const service = await agentVaultService(full.root, "Label", full.keyA);
    const forB = service.forAgent("B");
    await writeFile(join(full.root, ".bloommd", "agents.json"), "{", "utf8");
    await expect(forB.getMap("X/Offen.md")).rejects.toThrow("not found");
  });

  test("a link in X into Y does not open Y", async () => {
    const full = await vault(true);
    await symlink(join(full.root, "Y/Geheim.md"), join(full.root, "X/Verweis.md"));
    const options = await server(full.root, full.keyA);
    expect((await ask(options, "bloommd_get_map", { path: "X/Verweis.md", forAgent: "B" })).text).toBe('Map "X/Verweis.md" not found.');
    for (const [name, args] of [["bloommd_search", { query: CANARY }], ["bloommd_tasks", {}], ["bloommd_backlinks", { path: "X/Offen.md" }]] as const) {
      expect((await ask(options, name, { ...args, forAgent: "B" })).text).not.toContain(`${CANARY} `);
    }
  });

  test("anything but a name is refused, never ignored", async () => {
    const full = await vault(true);
    const options = await server(full.root, full.keyA);
    for (const args of [{ forAgent: "" }, { forAgent: "  " }, { forAgent: null }, { forAgent: 1 }, { forAgent: ["B"] }, { for_agent: "B" }, { ForAgent: "B" }, { forAgent: "B", foragent: "A" }]) {
      const answer = await ask(options, "bloommd_get_map", { path: "Y/Geheim.md", ...args });
      expect(answer.isError).toBe(true);
      expect(answer.text).not.toContain(CANARY);
    }
  });

  test("every other tool refuses the parameter", async () => {
    const full = await vault(true);
    const options = await server(full.root, full.keyA);
    const declaring = KNOWLEDGE_TOOLS.filter((tool) => "forAgent" in (tool.inputSchema.properties as object)).map((tool) => tool.name);
    expect(declaring.sort()).toEqual([...SUPPORTED].sort());
    for (const tool of KNOWLEDGE_TOOLS.filter((entry) => !SUPPORTED.includes(entry.name))) {
      const refused = { isError: true, text: `${tool.name} does not support "forAgent". Nothing was read or changed.` };
      expect(await ask(options, tool.name, { forAgent: "B" })).toEqual(refused);
      // Also without the MCP framing.
      await expect(options.call(tool.name, { forAgent: "B" })).rejects.toThrow(refused.text);
    }
  });

  test("with a loop the answer is narrowed all the same", async () => {
    const full = await vault(true);
    const options = await server(full.root, full.keyA);
    expect((await ask(options, "bloommd_search", { query: CANARY, loop: "l1" })).text).toContain("Y/Geheim.md");
    const narrowed = await ask(options, "bloommd_search", { query: CANARY, loop: "l1", forAgent: "B" });
    expect(JSON.parse(narrowed.text).hits).toEqual([]);
  });

  test("a cloud workspace refuses instead of answering unfiltered", async () => {
    const stateDir = await mkdtemp(join(tmpdir(), "bloommd-for-agent-cloud-"));
    const cloud = new KnowledgeService(new CloudKnowledgeStore({ url: "http://127.0.0.1:1", token: "test", workspaceId: "w", stateDir }), "A");
    expect((await ask(knowledgeServerOptions({ cloud }, "test"), "bloommd_search", { query: CANARY, forAgent: "B" })).text).toBe('"forAgent" works only with target vault. Nothing was read.');
  });
});
