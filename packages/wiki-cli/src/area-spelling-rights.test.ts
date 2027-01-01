/** A stored rule "Finanzen › Spesen" limits every way an agent reaches the folder Finanzen/Spesen. */
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agentVaultService, runAgentCli } from "./agent-cli";
import { knowledgeServerOptions } from "./knowledge-mcp";
import { AGENT_KEY_ENV } from "./vault-agents";

const map = (title: string, body: string) => `# ${title} <!-- bloommd:id=root -->\n\n## ${body} <!-- bloommd:id=n1 -->\n\nText ${body}\n`;
const SECRET = "Quarkstrudel";
const PATH = "Finanzen/Spesen/Beleg.md";

async function vault(base = "Finanzen") {
  const root = await mkdtemp(join(tmpdir(), "bloommd-area-spelling-"));
  await mkdir(join(root, base, "Spesen"), { recursive: true });
  await writeFile(join(root, base, "Spesen/Beleg.md"), map("Beleg", SECRET), "utf8");
  await writeFile(join(root, base, "Plan.md"), map("Plan", "Planwort"), "utf8");
  return root;
}

const savedKey = process.env[AGENT_KEY_ENV];
afterEach(() => {
  if (savedKey === undefined) delete process.env[AGENT_KEY_ENV];
  else process.env[AGENT_KEY_ENV] = savedKey;
});

async function cli(args: string[], key?: string) {
  const out: string[] = [];
  const err: string[] = [];
  const original = console.log;
  console.log = (...values: unknown[]) => void out.push(values.join(" "));
  const stderr = spyOn(process.stderr, "write").mockImplementation((chunk: unknown) => (err.push(String(chunk)), true));
  const consoleError = spyOn(console, "error").mockImplementation((...values: unknown[]) => void err.push(values.join(" ")));
  if (key === undefined) delete process.env[AGENT_KEY_ENV];
  else process.env[AGENT_KEY_ENV] = key;
  try {
    const code = await runAgentCli(args, "test");
    return { code, out: out.join("\n"), err: err.join("\n") };
  } finally {
    console.log = original;
    stderr.mockRestore();
    consoleError.mockRestore();
  }
}

/** An agent whose rules are on disk exactly as given, as an older version stored them. */
async function storedAgent(areas: Record<string, string>, base = "Finanzen") {
  const root = await vault(base);
  const key = JSON.parse((await cli(["setup", root, "--agent", "A", "--access", "kein"])).out).schluessel as string;
  const file = join(root, ".bloommd", "agents.json");
  const data = JSON.parse(await readFile(file, "utf8"));
  data.agents[0].areas = areas;
  await writeFile(file, JSON.stringify(data), "utf8");
  const service = await agentVaultService(root, "A", key);
  const mcp = knowledgeServerOptions({ vault: service }, "test").call;
  return { root, key, service, mcp };
}

const text = async (value: Promise<unknown>) => JSON.stringify(await value);

describe("kein for Finanzen › Spesen under a readable parent", () => {
  const areas = { Finanzen: "read", "Finanzen › Spesen": "kein" };

  test("service: search, read, overview, lists, index", async () => {
    const { service } = await storedAgent(areas);
    expect((await service.search(SECRET)).hits).toEqual([]);
    await expect(service.getMap(PATH)).rejects.toThrow("not found");
    await expect(service.getNode(PATH, "n1")).rejects.toThrow("not found");
    await expect(service.backlinks(PATH)).rejects.toThrow("not found");
    await expect(service.workspaceIndex(PATH)).rejects.toThrow("not found");
    for (const answer of [service.overview(), service.tasks(), service.decisions(), service.stale(), service.workspaceIndex()]) {
      expect(await text(answer)).not.toContain("Beleg");
    }
    expect((await service.getMap("Finanzen/Plan.md")).area).toBe("Finanzen");
  });

  test("MCP: search, read, overview, lists", async () => {
    const { mcp } = await storedAgent(areas);
    for (const [tool, args] of [["bloommd_search", { query: SECRET }], ["bloommd_overview", {}], ["bloommd_tasks", {}], ["bloommd_decisions", {}], ["bloommd_stale", {}], ["bloommd_workspace_index", {}]] as const) {
      const answer = await text(mcp(tool, args));
      expect(answer).not.toContain("Beleg.md");
      expect(answer).not.toContain(`Text ${SECRET}`);
    }
    await expect(mcp("bloommd_get_map", { path: PATH }).then((answer) => JSON.stringify(answer))).rejects.toThrow("not found");
  });

  test("CLI: search and read", async () => {
    const { root, key } = await storedAgent({ Learnings: "read", "Learnings › Spesen": "kein" }, "Learnings");
    const search = await cli(["search", SECRET, "--vault", root], key);
    expect(JSON.parse(search.out).treffer).toEqual([]);
    const read = await cli(["read", "Learnings/Spesen/Beleg.md", "--vault", root], key);
    expect(read.code).not.toBe(0);
    expect(read.out).not.toContain(`Text ${SECRET}`);
  });
});

describe("read for Finanzen › Spesen under a writable parent", () => {
  const areas = { Finanzen: "write", "Finanzen › Spesen": "read" };
  const node = { title: "Neu", content: "Zusatz" };

  test("service: reads, changes nothing", async () => {
    const { root, service } = await storedAgent(areas);
    const before = await readFile(join(root, PATH), "utf8");
    expect((await service.getMap(PATH)).path).toBe(PATH);
    await expect(service.updateMap({ path: PATH, nodes: [node] })).rejects.toThrow();
    await expect(service.updateNode({ path: PATH, nodeId: "n1", patch: { content: "Zusatz" } })).rejects.toThrow();
    await expect(service.createMap({ area: "Finanzen/Spesen", title: "Neu" })).rejects.toThrow();
    expect(await readFile(join(root, PATH), "utf8")).toBe(before);
    expect((await service.listProposals()).length).toBe(0);
  });

  test("MCP: write tools are refused", async () => {
    const { root, mcp } = await storedAgent(areas);
    const before = await readFile(join(root, PATH), "utf8");
    await expect(mcp("bloommd_update_map", { path: PATH, nodes: [node] })).rejects.toThrow();
    await expect(mcp("bloommd_create_map", { area: "Finanzen/Spesen", title: "Neu" })).rejects.toThrow();
    expect(await readFile(join(root, PATH), "utf8")).toBe(before);
  });

  test("CLI: append is refused", async () => {
    const { root, key } = await storedAgent({ Learnings: "write", "Learnings › Spesen": "read" }, "Learnings");
    await writeFile(join(root, "Learnings/Spesen/Beleg.md"), `# Beleg <!-- bloommd:id=root -->\n\n## Regel <!-- bloommd:id=regel -->\n\n## Beleg <!-- bloommd:id=beleg -->\n`, "utf8");
    const before = await readFile(join(root, "Learnings/Spesen/Beleg.md"), "utf8");
    const result = await cli(["append", "Learnings/Spesen/Beleg.md", "--inhalt", "Zusatz", "--ticket", "T-1", "--name", "A", "--vault", root], key);
    expect(result.code).not.toBe(0);
    expect(await readFile(join(root, "Learnings/Spesen/Beleg.md"), "utf8")).toBe(before);
  });

  test("propose under a writable parent stays a proposal", async () => {
    const { root, service } = await storedAgent({ Finanzen: "write", "Finanzen › Spesen": "propose" });
    const before = await readFile(join(root, PATH), "utf8");
    expect((await service.updateMap({ path: PATH, nodes: [node] })).mode).toBe("proposed");
    expect(await readFile(join(root, PATH), "utf8")).toBe(before);
  });
});

describe("a grant in the › spelling", () => {
  test("write under a closed parent works", async () => {
    const { service } = await storedAgent({ Finanzen: "kein", "Finanzen › Spesen": "write" });
    expect((await service.updateMap({ path: PATH, nodes: [{ title: "Neu" }] })).mode).not.toBe("proposed");
    await expect(service.getMap("Finanzen/Plan.md")).rejects.toThrow("not found");
  });
});

describe("agent setup", () => {
  test("stores the / spelling, for an agent and for calls without a key", async () => {
    const root = await vault();
    const named = JSON.parse((await cli(["setup", root, "--agent", "A", "--access", "read", "--area", "Finanzen › Spesen=kein"])).out);
    expect(named.rights.areas).toEqual({ "Finanzen/Spesen": "kein" });
    const keyless = JSON.parse((await cli(["setup", root, "--access", "write", "--area", "Finanzen › Spesen=read"])).out);
    expect(keyless.rights.areas).toEqual({ "Finanzen/Spesen": "read" });
    expect(JSON.parse(await readFile(join(root, ".bloommd", "agent.json"), "utf8")).areas).toEqual({ "Finanzen/Spesen": "read" });
  });

  test("warns about a rule for an area without a map, and only then", async () => {
    const root = await vault();
    const wrong = await cli(["setup", root, "--agent", "A", "--access", "read", "--area", "Finanzen > Spesen=kein"]);
    expect(wrong.code).toBe(0);
    expect(wrong.err).toContain("Finanzen > Spesen");
    expect(() => JSON.parse(wrong.out)).not.toThrow();
    const right = await cli(["setup", root, "--agent", "A", "--access", "read", "--area", "finanzen › spesen=kein", "--area", "Finanzen=read"]);
    expect(right.err).not.toContain("Warnung");
  });
});

describe("a half-typed rule", () => {
  test("a stored grant opens neither the parent nor its sub-areas", async () => {
    const { service, mcp } = await storedAgent({ "Finanzen ›": "write" });
    await expect(service.getMap("Finanzen/Plan.md")).rejects.toThrow("not found");
    await expect(service.getMap(PATH)).rejects.toThrow("not found");
    expect((await service.search(SECRET)).hits).toEqual([]);
    await expect(mcp("bloommd_create_map", { area: "Finanzen", title: "Neu" })).rejects.toThrow();
  });

  test("setup refuses a grant and saves nothing", async () => {
    const root = await vault();
    for (const args of [["--agent", "A"], []]) {
      const result = cli(["setup", root, ...args, "--access", "read", "--area", "Finanzen ›=write"]);
      await expect(result).rejects.toThrow("unvollständig");
    }
    await expect(readFile(join(root, ".bloommd", "agents.json"), "utf8")).rejects.toThrow();
    await expect(readFile(join(root, ".bloommd", "agent.json"), "utf8")).rejects.toThrow();
  });

  test("setup stores a lock for the whole area", async () => {
    const root = await vault();
    const result = JSON.parse((await cli(["setup", root, "--agent", "A", "--access", "read", "--area", "Finanzen ›=kein"])).out);
    expect(result.rights.areas).toEqual({ Finanzen: "kein" });
  });
});
