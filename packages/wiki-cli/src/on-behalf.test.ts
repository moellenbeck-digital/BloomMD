/**
 * A process bound to a person (`BLOOMMD_IM_AUFTRAG`) and keys marked `nurImAuftrag`: every entry that resolves a
 * key reads only what key and person may both read, and writes nothing. All data is invented.
 */
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hashWikiBody } from "@bloommd/core/wiki";
import { agentVaultService, runAgentCli } from "./agent-cli";
import { runWikiCli } from "./index";
import { knowledgeServerOptions } from "./knowledge-mcp";
import { AGENT_KEY_ENV, ON_BEHALF_ENV, resolveVaultIdentity, setAgentRights, setOnlyOnBehalf, vaultReadBoundary } from "./vault-agents";
import { wikiAgentRights } from "./wiki-rights";

const WORD = "Kranbahn";
const AREAS = ["Einkauf", "Lager", "Personal"];

const card = (area: string) => {
  const body = `# Karte ${area} <!-- bloommd:id=root -->\n\n## Regel <!-- bloommd:id=n1 -->\n\n${WORD} ${area}\n`;
  return `---\nfreigabe: freigegeben\nfreigegeben_hash: ${hashWikiBody(body)}\nreview_by: 2099-01-01\n---\n${body}`;
};

const roots: string[] = [];
const saved = { key: process.env[AGENT_KEY_ENV], person: process.env[ON_BEHALF_ENV] };
afterEach(async () => {
  for (const [name, value] of [[AGENT_KEY_ENV, saved.key], [ON_BEHALF_ENV, saved.person]] as const) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

/** The department key reads Einkauf and writes Lager, the person Mira writes Lager and Personal: both share Lager. */
async function vault() {
  delete process.env[AGENT_KEY_ENV];
  delete process.env[ON_BEHALF_ENV];
  const base = await mkdtemp(join(tmpdir(), "bloommd-auftrag-"));
  roots.push(base);
  const root = join(base, "vault");
  for (const area of AREAS) {
    await mkdir(join(root, area), { recursive: true });
    await writeFile(join(root, area, `${area}.md`), card(area), "utf8");
  }
  const state = join(root, ".bloommd");
  const key = (await setAgentRights(state, "Abteilung", { access: "kein", areas: { Einkauf: "write", Lager: "write" } })).key!;
  await setAgentRights(state, "Mira", { access: "kein", areas: { Lager: "write", Personal: "write" } });
  return { base, root, state, key };
}

function bind(key: string | undefined, person: string | undefined) {
  if (key === undefined) delete process.env[AGENT_KEY_ENV];
  else process.env[AGENT_KEY_ENV] = key;
  if (person === undefined) delete process.env[ON_BEHALF_ENV];
  else process.env[ON_BEHALF_ENV] = person;
}

async function capture(run: () => Promise<number>) {
  const out: string[] = [];
  const log = spyOn(console, "log").mockImplementation((...args) => void out.push(args.join(" ")));
  const err = spyOn(console, "error").mockImplementation(() => {});
  try {
    const code = await run().catch((error: unknown) => {
      out.push(error instanceof Error ? error.message : String(error));
      return -1;
    });
    return { code, text: out.join("\n") };
  } finally {
    log.mockRestore();
    err.mockRestore();
  }
}

const seen = (text: string) => AREAS.filter((area) => text.includes(`${area}/${area}.md`) || text.includes(`${WORD} ${area}`));

/** The knowledge MCP as `agent mcp --vault` builds it. */
async function mcp(root: string) {
  const server = knowledgeServerOptions({ vault: await agentVaultService(root, "Agent") }, "test");
  return async (name: string, args: Record<string, unknown> = {}) => {
    try {
      return { ok: true, text: JSON.stringify(await server.call(name, args)) };
    } catch (error) {
      return { ok: false, text: error instanceof Error ? error.message : String(error) };
    }
  };
}

/** What each reading entry hands out, by area. */
const reads: Record<string, (v: Awaited<ReturnType<typeof vault>>) => Promise<string[]>> = {
  "knowledge mcp: search": async ({ root }) => seen((await (await mcp(root))("bloommd_search", { query: WORD })).text),
  "knowledge mcp: overview": async ({ root }) => seen((await (await mcp(root))("bloommd_overview")).text),
  "knowledge mcp: get_map": async ({ root }) => {
    const call = await mcp(root);
    return seen((await Promise.all(AREAS.map((area) => call("bloommd_get_map", { path: `${area}/${area}.md` })))).map((answer) => (answer.ok ? answer.text : "")).join());
  },
  "file search (bloommd workspace search)": async ({ root }) => seen((await capture(() => runWikiCli(["workspace", "search", WORD, root]))).text),
  "agent search": async ({ root }) => seen((await capture(() => runAgentCli(["search", WORD, "--vault", root, "--alle-bereiche"], "test"))).text),
  "agent tasks --vault": async ({ root }) => {
    await Promise.all(AREAS.map((area) => writeFile(join(root, area, `${area}.md`), `${card(area)}\n- [ ] ${WORD} ${area}\n`, "utf8")));
    return seen((await capture(() => runAgentCli(["tasks", "--vault", root], "test"))).text);
  },
  "agent lesestand": async ({ base, root }) => {
    const out = join(base, "out");
    const fuer = process.env[AGENT_KEY_ENV] === undefined ? ["--fuer", "Abteilung"] : [];
    await capture(() => runAgentCli(["lesestand", root, out, ...fuer], "test"));
    const files = await readdir(out, { recursive: true }).catch(() => [] as string[]);
    return AREAS.filter((area) => files.includes(join(area, `${area}.md`)));
  },
  "agent stand export (context of a frozen stand)": async ({ root }) => {
    const bound = { key: process.env[AGENT_KEY_ENV], person: process.env[ON_BEHALF_ENV] };
    bind(undefined, undefined);
    await capture(() => runAgentCli(["stand", "anlegen", "s1", ...AREAS.map((area) => `${area}/${area}.md`), "--vault", root], "test"));
    bind(bound.key, bound.person);
    return seen((await capture(() => runAgentCli(["context", "--stand", "s1", "--vault", root], "test"))).text);
  },
};

describe("every reading entry", () => {
  for (const [entry, read] of Object.entries(reads)) {
    test(`${entry}: marked key without binding reads nothing`, async () => {
      const v = await vault();
      await setOnlyOnBehalf(v.state, "Abteilung", true);
      bind(v.key, undefined);
      expect(await read(v)).toEqual([]);
    });

    test(`${entry}: bound reads only what key and person share`, async () => {
      const v = await vault();
      await setOnlyOnBehalf(v.state, "Abteilung", true);
      bind(v.key, "Mira");
      expect(await read(v)).toEqual(["Lager"]);
    });

    test(`${entry}: unknown or empty person reads nothing`, async () => {
      for (const person of ["Niemand", ""]) {
        const v = await vault();
        bind(v.key, person);
        expect(await read(v)).toEqual([]);
      }
    });

    test(`${entry}: unchanged without the new settings`, async () => {
      const v = await vault();
      bind(v.key, undefined);
      expect(await read(v)).toEqual(["Einkauf", "Lager"]);
    });
  }
});

describe("tool arguments cannot widen", () => {
  test("forAgent only narrows, an extra argument is refused", async () => {
    const { root, key } = await vault();
    bind(key, "Mira");
    const call = await mcp(root);
    expect(seen((await call("bloommd_search", { query: WORD, forAgent: "Abteilung" })).text)).toEqual(["Lager"]);
    for (const name of ["imAuftrag", ON_BEHALF_ENV, "person"]) {
      const answer = await call("bloommd_search", { query: WORD, [name]: "Abteilung" });
      expect(answer.ok ? seen(answer.text) : []).not.toContain("Einkauf");
    }
    expect((await call("bloommd_get_map", { path: "Einkauf/Einkauf.md", forAgent: "Abteilung" })).ok).toBe(false);
  });
});

describe("writing while bound", () => {
  test("is refused on every writing tool and leaves the vault as it was", async () => {
    const { root, key, state } = await vault();
    bind(key, "Mira");
    const before = await readFile(join(root, "Lager", "Lager.md"), "utf8");
    const call = await mcp(root);
    const attempts: Array<[string, Record<string, unknown>]> = [
      ["bloommd_create_map", { area: "Lager", title: "Neu" }],
      ["bloommd_update_map", { path: "Lager/Lager.md", nodes: [{ title: "Neu" }] }],
      ["bloommd_update_node", { path: "Lager/Lager.md", nodeId: "n1", title: "Neu" }],
      ["bloommd_ingest", { area: "Lager", title: "Neu", template: "meeting", text: "erfunden", source: "Test" }],
      ["bloommd_release_request", { path: "Lager/Lager.md" }],
      ["bloommd_team_init", { team: "lager" }],
    ];
    for (const [name, args] of attempts) {
      const answer = await call(name, args);
      expect({ name, written: answer.ok && /"(applied|proposed)"/.test(answer.text) }).toEqual({ name, written: false });
    }
    expect(await readFile(join(root, "Lager", "Lager.md"), "utf8")).toBe(before);
    expect(await readdir(join(root, "Lager"))).toEqual(["Lager.md"]);
    expect(await readdir(state)).not.toContain("proposals");
    expect(await readdir(join(root))).not.toContain("Team");
  });

  test("an owner's request stays open and cannot be answered", async () => {
    const { root, key, state } = await vault();
    const request = { id: "r1a", path: "Lager/Lager.md", nodeId: "n1", question: "Erfunden?", status: "open", createdAt: "2026-01-01T00:00:00.000Z" };
    const file = join(state, "requests", "r1a.json");
    await mkdir(join(state, "requests"), { recursive: true });
    await writeFile(file, JSON.stringify(request), "utf8");
    bind(key, "Mira");
    const answer = await (await mcp(root))("bloommd_answer_request", { id: "r1a", answer: "ja" });
    expect(answer).toMatchObject({ ok: false });
    expect(answer.text).toContain("only reads");
    expect(await readFile(file, "utf8")).toBe(JSON.stringify(request));
  });

  test("access log names the person", async () => {
    const { root, key, state } = await vault();
    bind(key, "mira");
    await (await mcp(root))("bloommd_get_map", { path: "Lager/Lager.md" });
    const entries = (await readFile(join(state, "access-log.jsonl"), "utf8")).trim().split("\n").map((line) => JSON.parse(line));
    expect(entries.length).toBeGreaterThan(0);
    for (const entry of entries) expect(entry).toMatchObject({ agent: "Abteilung", imAuftrag: "mira" });
  });
});

describe("identity", () => {
  test("keyless calls are intersected with the person and never write", async () => {
    const { root, state } = await vault();
    await writeFile(join(state, "agent.json"), JSON.stringify({ access: "write", areas: {} }), "utf8");
    bind(undefined, "Mira");
    const identity = await resolveVaultIdentity(state, undefined, "Agent");
    expect(identity.rights).toEqual({ access: "kein", areas: { Lager: "read", Personal: "read" } });
    const boundary = await vaultReadBoundary(root, undefined, AREAS.map((area) => `${area}/${area}.md`));
    expect(AREAS.filter((area) => boundary.canRead(`${area}/${area}.md`))).toEqual(["Lager", "Personal"]);
  });

  test("a sub-area rule of the person stays narrower", async () => {
    const { state, key } = await vault();
    await setAgentRights(state, "Mira", { access: "read", areas: { "Lager/Intern": "kein" } });
    bind(key, "Mira");
    expect((await resolveVaultIdentity(state, key, "Agent")).rights).toEqual({ access: "kein", areas: { Einkauf: "read", Lager: "read", "Lager/Intern": "kein" } });
  });

  test("new rights or a new key keep the mark; a broken mark gives kein", async () => {
    const { state } = await vault();
    await setOnlyOnBehalf(state, "abteilung", true);
    const next = await setAgentRights(state, "Abteilung", { access: "read", areas: {} }, { newKey: true });
    expect(next.record.nurImAuftrag).toBe(true);
    const file = JSON.parse(await readFile(join(state, "agents.json"), "utf8"));
    file.agents[0].nurImAuftrag = "ja";
    await writeFile(join(state, "agents.json"), JSON.stringify(file), "utf8");
    expect((await resolveVaultIdentity(state, next.key, "Agent")).rights).toEqual({ access: "kein", areas: {} });
  });
});

describe("wiki mcp", () => {
  test("rights: marked key nothing, bound the shared part, unchanged without settings", async () => {
    const { root, state, key } = await vault();
    bind(key, undefined);
    expect((await wikiAgentRights(root, key))!.areas).toEqual({ Einkauf: "write", Lager: "write" });
    expect(await wikiAgentRights(root, undefined)).toBeUndefined();
    bind(key, "Mira");
    expect(await wikiAgentRights(root, key)).toMatchObject({ access: "kein", areas: { Einkauf: "kein", Lager: "read", Personal: "kein" } });
    expect(await wikiAgentRights(root, undefined)).toBeDefined();
    bind(key, undefined);
    await setOnlyOnBehalf(state, "Abteilung", true);
    expect(await wikiAgentRights(root, key)).toMatchObject({ access: "kein", areas: {} });
  });
});

describe("owner commands", () => {
  const views = (root: string): Array<[string, string[]]> => [
    ["rights", ["agent", "rights", root]],
    ["setup", ["agent", "setup", root, "--agent", "Abteilung", "--access", "write"]],
    ["log", ["agent", "log", root]],
    ["tasks <folder>", ["agent", "tasks", root]],
    ["changed <folder>", ["agent", "changed", root, "--since", "2026-01-01"]],
    ["workspace index", ["workspace", "index", root]],
    ["workspace lint of a sub-folder", ["workspace", "lint", join(root, "Personal")]],
    ["wiki status", ["status", root]],
  ];

  test("are refused with a marked key and in a bound process", async () => {
    const { root, state, key } = await vault();
    await setOnlyOnBehalf(state, "Abteilung", true);
    const registry = await readFile(join(state, "agents.json"), "utf8");
    for (const [marked, person] of [[key, undefined], [undefined, "Mira"]] as const) {
      bind(marked, person);
      for (const [name, args] of views(root)) {
        const run = await capture(() => runWikiCli(args));
        expect({ name, code: run.code }).toEqual({ name, code: -1 });
        expect(seen(run.text)).toEqual([]);
      }
    }
    expect(await readFile(join(state, "agents.json"), "utf8")).toBe(registry);
  });

  test("a bound process has no cloud target", async () => {
    bind(undefined, "Mira");
    const run = await capture(() => runAgentCli(["mcp", "--cloud", "https://app.example"], "test"));
    expect(run.text).toContain(ON_BEHALF_ENV);
    expect(run.code).toBe(-1);
  });

  test("nur-im-auftrag sets and removes the mark, never with an agent key or bound", async () => {
    const { root, state, key } = await vault();
    const command = (value: string) => capture(() => runAgentCli(["nur-im-auftrag", root, "--agent", "abteilung", value], "test"));
    const marked = async () => (await readFile(join(state, "agents.json"), "utf8")).includes("nurImAuftrag");
    for (const [agentKey, person] of [[key, undefined], ["", undefined], [undefined, "Mira"]] as const) {
      bind(agentKey, person);
      expect((await command("an")).code).toBe(-1);
      expect(await marked()).toBe(false);
    }
    bind(undefined, undefined);
    expect((await command("an")).code).toBe(0);
    expect(await marked()).toBe(true);
    expect((await capture(() => runAgentCli(["rights", root, "--agent", "Abteilung"], "test"))).text).toContain('"nurImAuftrag": true');
    expect((await command("aus")).code).toBe(0);
    expect(await marked()).toBe(false);
  });
});
