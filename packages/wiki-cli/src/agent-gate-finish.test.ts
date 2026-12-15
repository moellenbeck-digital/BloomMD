/**
 * Ticket #600 (W9-6) — `agent gate finish` / `bloommd_gate_finish`: start note, changed knowledge maps,
 * mandatory fields, rights, finish note in the log, exit codes; vault, MCP and cloud.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agentVaultService, runAgentCli } from "./agent-cli";
import { parseGateFinishInput } from "./agent-gate";
import { knowledgeServerOptions } from "./knowledge-mcp";
import { KnowledgeService } from "./knowledge-service";
import { CloudKnowledgeStore } from "./knowledge-store";
import { AGENT_KEY_ENV } from "./vault-agents";

const FUTURE = "2099-01-01";

/** A confirmed map without owner and source, as hand-written learnings often are. */
const ALT = ["---", "title: Alt", "status: bestätigt", `review_by: ${FUTURE}`, "---", "# Alt <!-- bloommd:id=root -->", "", "## Regel <!-- bloommd:id=n1 -->", "", "Text", ""].join("\n");
const NOTIZ = ["# Notiz <!-- bloommd:id=root -->", "", "## Text <!-- bloommd:id=n1 -->", "", "Inhalt", ""].join("\n");

async function vault(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "bloommd-finish-"));
  for (const [path, content] of Object.entries({ "Learnings/dev-team/Alt.md": ALT, "Learnings/dev-team/Notiz.md": NOTIZ, "Privat/Geheim.md": ALT })) {
    await mkdir(join(root, path, ".."), { recursive: true });
    await writeFile(join(root, path), content, "utf8");
  }
  return root;
}

const savedKey = process.env[AGENT_KEY_ENV];
const savedToken = process.env.BLOOMMD_TOKEN;
const savedHome = process.env.HOME;
const savedFetch = globalThis.fetch;
afterEach(() => {
  if (savedKey === undefined) delete process.env[AGENT_KEY_ENV];
  else process.env[AGENT_KEY_ENV] = savedKey;
  if (savedToken === undefined) delete process.env.BLOOMMD_TOKEN;
  else process.env.BLOOMMD_TOKEN = savedToken;
  if (savedHome === undefined) delete process.env.HOME;
  else process.env.HOME = savedHome;
  globalThis.fetch = savedFetch;
});

async function cli(args: string[], key?: string) {
  const out: string[] = [];
  const err: string[] = [];
  const log = console.log;
  const write = process.stderr.write.bind(process.stderr);
  console.log = (...values: unknown[]) => void out.push(values.join(" "));
  process.stderr.write = ((chunk: string | Uint8Array) => {
    err.push(String(chunk).replace(/\n$/, ""));
    return true;
  }) as typeof process.stderr.write;
  if (key === undefined) delete process.env[AGENT_KEY_ENV];
  else process.env[AGENT_KEY_ENV] = key;
  try {
    const code = await runAgentCli(args, "test");
    return { code, out: out.join("\n"), err: err.join("\n") };
  } finally {
    console.log = log;
    process.stderr.write = write;
  }
}

const json = <T = Record<string, any>>(text: string): T => JSON.parse(text) as T;

/** Sets the rights of agent `coder` (a new name gets a key, shown once). */
async function setup(root: string, areas: string[], access = "read"): Promise<string | undefined> {
  const result = json((await cli(["setup", root, "--agent", "coder", "--access", access, ...areas.flatMap((area) => ["--area", area])])).out);
  return result.schluessel as string | undefined;
}

const start = (root: string, key: string, task = "T1") => cli(["gate", "start", root, "--task", task, "--area", "Learnings/dev-team"], key);
const finish = (root: string, key: string, ...extra: string[]) => cli(["gate", "finish", root, "--task", extra.includes("--task") ? extra[extra.indexOf("--task") + 1]! : "T1", ...extra.filter((value, index, all) => value !== "--task" && all[index - 1] !== "--task")], key);

/** A new learning with all mandatory fields. */
function complete(service: KnowledgeService, title = "Neu") {
  return service.createMap({ area: "Learnings/dev-team", title, template: "learning", frontmatter: { owner: "coder", review_by: FUTURE }, source: "Ticket 600", nodes: [{ title: "Regel", content: "Text" }] });
}

describe("agent gate finish — vault", () => {
  test("K1: after a start, a learning with owner, review_by and source is green, with exit 0 and the checked map", async () => {
    const root = await vault();
    const key = (await setup(root, ["Learnings/dev-team=write", "Privat=kein"]))!;
    expect((await start(root, key)).code).toBe(0);
    const service = await agentVaultService(root, "x", key);
    const created = await complete(service);
    const run = await finish(root, key);
    expect(run.code).toBe(0);
    const result = json(run.out);
    expect(result).toMatchObject({ gate: "finish", ok: true, agent: "coder", task: "T1", findings: [], nothingNew: null, maps: [{ path: created.path, via: "written", wissen: true }] });
    expect(result.finishId).toMatch(/^f/);
    expect(result.startId).toMatch(/^g/);
  });

  test("K2: no changed map and no reason is red (exit 1) with kein_wissen; a map that is no knowledge map does not help", async () => {
    const root = await vault();
    const key = (await setup(root, ["Learnings/dev-team=write"]))!;
    await start(root, key);
    const run = await finish(root, key);
    expect(run.code).toBe(1);
    expect(json(run.out)).toMatchObject({ ok: false, maps: [], findings: [{ code: "kein_wissen" }] });
    const service = await agentVaultService(root, "x", key);
    await service.updateMap({ path: "Learnings/dev-team/Notiz.md", nodes: [{ title: "Mehr", content: "Text" }] });
    const again = await finish(root, key);
    expect(again.code).toBe(1);
    expect(json(again.out)).toMatchObject({ ok: false, maps: [{ path: "Learnings/dev-team/Notiz.md", wissen: false }], findings: [{ code: "kein_wissen" }] });
  });

  test("K3: the same with --nichts-neues is green and the reason is in the finish note; an empty or too long reason is no reason", async () => {
    const root = await vault();
    const key = (await setup(root, ["Learnings/dev-team=write"]))!;
    await start(root, key);
    const run = await finish(root, key, "--nichts-neues", "Nur eine Konfiguration geändert");
    expect(run.code).toBe(0);
    expect(json(run.out)).toMatchObject({ ok: true, findings: [], nothingNew: "Nur eine Konfiguration geändert" });
    const log = json((await cli(["log", root])).out).changes as Array<Record<string, any>>;
    expect(log.find((entry) => entry.event === "gate_finish")).toMatchObject({ ok: true, nothingNew: "Nur eine Konfiguration geändert", summary: expect.stringContaining("nichts Neues: Nur eine Konfiguration geändert") });
    for (const reason of ["", "   ", "x".repeat(501)]) {
      const bad = await finish(root, key, "--nichts-neues", reason);
      expect(bad.code).toBe(1);
      expect(json(bad.out)).toMatchObject({ ok: false, findings: [{ code: "kein_wissen" }] });
    }
    expect((await finish(root, key, "--nichts-neues", "x".repeat(500))).code).toBe(0);
  });

  test("K4: a changed knowledge map without owner and source gets one finding per field with path and field; an invalid review_by too", async () => {
    const root = await vault();
    const key = (await setup(root, ["Learnings/dev-team=write"]))!;
    await start(root, key);
    const service = await agentVaultService(root, "x", key);
    await service.updateMap({ path: "Learnings/dev-team/Alt.md", nodes: [{ title: "Mehr", content: "Text" }] });
    const run = await finish(root, key);
    expect(run.code).toBe(1);
    const result = json(run.out);
    expect(result.ok).toBe(false);
    expect(result.findings.map((finding: Record<string, string>) => [finding.code, finding.path, finding.field, finding.problem])).toEqual([
      ["pflichtfeld", "Learnings/dev-team/Alt.md", "owner", "fehlt"],
      ["pflichtfeld", "Learnings/dev-team/Alt.md", "source", "fehlt"],
    ]);
    await writeFile(join(root, "Learnings/dev-team/Alt.md"), ALT.replace(`review_by: ${FUTURE}`, "review_by: gestern"), "utf8");
    const invalid = json((await finish(root, key)).out);
    expect(invalid.findings.map((finding: Record<string, string>) => [finding.field, finding.problem])).toContainEqual(["review_by", "ungueltig"]);
  });

  test("K4: with the old name stale_after instead of review_by the date counts as valid", async () => {
    const root = await vault();
    const key = (await setup(root, ["Learnings/dev-team=write"]))!;
    await start(root, key);
    const full = ALT.replace(`review_by: ${FUTURE}`, `stale_after: ${FUTURE}\nowner: coder\nsource: Ticket 600`);
    await writeFile(join(root, "Learnings/dev-team/Alt.md"), full, "utf8");
    await (await agentVaultService(root, "x", key)).updateMap({ path: "Learnings/dev-team/Alt.md", nodes: [{ title: "Mehr", content: "Text" }] });
    expect(json((await finish(root, key)).out)).toMatchObject({ ok: true, maps: [{ path: "Learnings/dev-team/Alt.md", wissen: true }] });
  });

  test("a proposal is checked as proposed: complete is green, a missing source is a finding", async () => {
    const root = await vault();
    const key = (await setup(root, ["Learnings/dev-team=propose"]))!;
    await start(root, key);
    const service = await agentVaultService(root, "x", key);
    const proposed = await complete(service);
    expect(proposed.mode).toBe("proposed");
    expect(json((await finish(root, key)).out)).toMatchObject({ ok: true, maps: [{ path: proposed.path, via: "proposed", wissen: true }] });
    const withoutSource = await service.createMap({ area: "Learnings/dev-team", title: "Ohne Beleg", template: "learning", frontmatter: { owner: "coder", review_by: FUTURE }, nodes: [{ title: "Regel", content: "Text" }] });
    const red = await finish(root, key);
    expect(red.code).toBe(1);
    expect(json(red.out).findings).toMatchObject([{ code: "pflichtfeld", path: withoutSource.path, field: "source", problem: "fehlt" }]);
  });

  test("K5: without a start note for this task, also with another task id or by another agent, it is red with kein_startvermerk", async () => {
    const root = await vault();
    const key = (await setup(root, ["Learnings/dev-team=write"]))!;
    const none = await finish(root, key);
    expect(none.code).toBe(1);
    expect(json(none.out)).toMatchObject({ ok: false, startId: null, maps: [], findings: [{ code: "kein_startvermerk" }] });
    await start(root, key, "T1");
    const other = await finish(root, key, "--task", "T2");
    expect(other.code).toBe(1);
    expect(json(other.out).findings).toMatchObject([{ code: "kein_startvermerk" }]);
    // The start note of another agent is not mine.
    const otherKey = json((await cli(["setup", root, "--agent", "tester", "--access", "write"])).out).schluessel as string;
    const foreign = await finish(root, otherKey);
    expect(json(foreign.out).findings).toMatchObject([{ code: "kein_startvermerk" }]);
  });

  test("K6: a right taken away after the change is red with kein_recht: kein names no path, read names the map", async () => {
    const root = await vault();
    const key = (await setup(root, ["Learnings/dev-team=write"]))!;
    await start(root, key);
    const created = await complete(await agentVaultService(root, "x", key));
    await setup(root, ["Learnings/dev-team=read"]);
    const read = await finish(root, key);
    expect(read.code).toBe(1);
    expect(json(read.out)).toMatchObject({ ok: false, maps: [], findings: expect.arrayContaining([{ code: "kein_recht", path: created.path, message: expect.any(String) }]) });
    await setup(root, ["Learnings/dev-team=kein"]);
    const kein = await finish(root, key);
    expect(kein.code).toBe(1);
    expect(kein.out).not.toContain(created.path);
    expect(kein.out).not.toContain("dev-team");
    const result = json(kein.out);
    expect(result.maps).toEqual([]);
    expect(result.findings).toContainEqual({ code: "kein_recht", count: 1, message: expect.any(String) });
    // The owner's log shows the finish note, but not a word of the area in the note.
    const log = (json((await cli(["log", root])).out).changes as Array<Record<string, any>>).filter((entry) => entry.event === "gate_finish");
    expect(JSON.stringify(log.at(0))).not.toContain(created.path);
  });

  test("K7: agent log shows the start note and the finish note of the task with the result, written on every call", async () => {
    const root = await vault();
    const key = (await setup(root, ["Learnings/dev-team=write"]))!;
    await start(root, key, "T7");
    await finish(root, key, "--task", "T7");
    await complete(await agentVaultService(root, "x", key), "Für T7");
    await finish(root, key, "--task", "T7");
    const log = (json((await cli(["log", root])).out).changes as Array<Record<string, any>>).filter((entry) => entry.task === "T7");
    expect(log.map((entry) => entry.event)).toEqual(["gate_finish", "gate_finish", "gate_start"]);
    expect(log.map((entry) => entry.ok)).toEqual([true, false, undefined]);
    expect(log[0]).toMatchObject({ agent: "coder", task: "T7", maps: [{ wissen: true }], findings: [], nothingNew: null, summary: expect.stringContaining("grün, 1 Map(s) geprüft") });
    expect(log[1]).toMatchObject({ findings: [{ code: "kein_wissen" }], summary: expect.stringContaining("rot (kein_wissen)") });
    expect(Date.parse(log[0]!.at)).not.toBeNaN();
    expect(log[0]!.startId).toBe(log[2]!.startId);
  });

  test("only the maps after the start count: an earlier change, another agent's change and an undone one do not", async () => {
    const root = await vault();
    const key = (await setup(root, ["Learnings/dev-team=write"]))!;
    const otherKey = json((await cli(["setup", root, "--agent", "tester", "--access", "write", "--area", "Learnings/dev-team=write"])).out).schluessel as string;
    const service = await agentVaultService(root, "x", key);
    await complete(service, "Vorher");
    await Bun.sleep(5);
    await start(root, key);
    await Bun.sleep(5);
    await complete(await agentVaultService(root, "y", otherKey), "Von anderem");
    const undoable = await complete(service, "Wird zurückgenommen");
    expect(json((await cli(["undo", root, undoable.changeId!])).out)).toBeTruthy();
    const result = json((await finish(root, key)).out);
    expect(result).toMatchObject({ ok: false, maps: [], findings: [{ code: "kein_wissen" }] });
  });

  test("a finish note is not found as a start note, and a second start for the same task is the one that counts", async () => {
    const root = await vault();
    const key = (await setup(root, ["Learnings/dev-team=write"]))!;
    await start(root, key);
    await Bun.sleep(5);
    await complete(await agentVaultService(root, "x", key), "Zwischen");
    await Bun.sleep(5);
    await start(root, key);
    expect(json((await finish(root, key)).out)).toMatchObject({ ok: false, maps: [], findings: [{ code: "kein_wissen" }] });
  });
});

describe("agent gate finish — CLI input", () => {
  test("task is required and one line; unknown flags and a missing target are refused", async () => {
    const root = await vault();
    const key = (await setup(root, ["Learnings/dev-team=write"]))!;
    await expect(cli(["gate", "finish", root], key)).rejects.toThrow(/--task/);
    await expect(cli(["gate", "finish", root, "--task", "a\nb"], key)).rejects.toThrow(/einzeilig/);
    await expect(cli(["gate", "finish", root, "--task", "T1", "--area", "X"], key)).rejects.toThrow(/Unbekannter Schalter/);
    await expect(cli(["gate", "finish", "--task", "T1"], key)).rejects.toThrow(/Ziel fehlt/);
    await expect(cli(["gate", "ende", root, "--task", "T1"], key)).rejects.toThrow(/Unbekannter Befehl/);
    await expect(cli(["gate", "finish", root, "--task", "T1", "--nichts-neues"], key)).rejects.toThrow(/braucht einen Wert/);
  });

  test("parseGateFinishInput", () => {
    expect(parseGateFinishInput({ task: " T1 " })).toEqual({ task: "T1", nothingNew: undefined });
    expect(parseGateFinishInput({ task: "T", nothingNew: "Grund" }).nothingNew).toBe("Grund");
    expect(() => parseGateFinishInput({})).toThrow(/task/);
    expect(() => parseGateFinishInput({ task: "T", nothingNew: 5 })).toThrow(/nothingNew/);
  });
});

describe("bloommd_gate_finish (MCP)", () => {
  test("gives the judgement of the CLI and writes the finish note; wrong arguments are refused", async () => {
    const root = await vault();
    const key = (await setup(root, ["Learnings/dev-team=write"]))!;
    const options = knowledgeServerOptions({ vault: await agentVaultService(root, "x", key) }, "test");
    expect(options.tools.map((tool) => tool.name)).toContain("bloommd_gate_finish");
    await options.call("bloommd_gate_start", { task: "T3", area: "Learnings/dev-team" });
    expect(await options.call("bloommd_gate_finish", { task: "T3" })).toMatchObject({ gate: "finish", ok: false, findings: [{ code: "kein_wissen" }] });
    expect(await options.call("bloommd_gate_finish", { task: "T3", nothingNew: "Nichts Neues gelernt" })).toMatchObject({ ok: true, nothingNew: "Nichts Neues gelernt" });
    await expect(options.call("bloommd_gate_finish", {})).rejects.toThrow(/task/);
    await expect(options.call("bloommd_gate_finish", { task: "T3", nothingNew: 5 })).rejects.toThrow();
    await expect(options.call("bloommd_gate_finish", { task: "T3", extra: 1 })).rejects.toThrow(/Unknown parameter/);
  });
});

// --- cloud -----------------------------------------------------------------------------------

/** A BloomMD server that judges like the real route would, reduced to a canned answer; it records what it is asked. */
function fakeServer(answer: Record<string, unknown>) {
  const calls: Array<{ method: string; path: string; body: Record<string, any> | null }> = [];
  const fetcher = (async (input: URL | string, init?: RequestInit) => {
    const path = decodeURIComponent(new URL(String(input)).pathname);
    const method = init?.method ?? "GET";
    calls.push({ method, path, body: init?.body ? (JSON.parse(String(init.body)) as Record<string, any>) : null });
    if (path === "/api/mindmaps/agent-access/rights") return Response.json({ agent: "OpenClaw", unrestricted: false, rights: { access: "write", areas: {} } });
    if (path === "/api/mindmaps/agent-access/gate-finish" && method === "POST") return Response.json(answer);
    return new Response("missing", { status: 404 });
  }) as typeof fetch;
  return { fetcher, calls };
}

const GREEN = { finishId: "note-9", agent: "OpenClaw", startId: "note-1", at: "2026-12-05T12:00:00.000Z", ok: true, maps: [{ path: "Learnings › dev-team – Neu.md", via: "written" as const, wissen: true }], findings: [], nothingNew: null };
const RED = { ...GREEN, ok: false, maps: [], findings: [{ code: "kein_wissen", message: "…" }] };

describe("agent gate finish — cloud", () => {
  test("the server judges: task and reason go to the route, the answer is the result", async () => {
    const server = fakeServer(GREEN);
    const stateDir = await mkdtemp(join(tmpdir(), "bloommd-finish-cloud-"));
    const service = new KnowledgeService(new CloudKnowledgeStore({ url: "https://app.example", token: "bloom_pat_x", workspaceId: "ws1", stateDir, fetch: server.fetcher }), "Label");
    expect(await service.gateFinish({ task: " T1 ", nothingNew: "Grund" })).toEqual({ gate: "finish", task: "T1", ...GREEN });
    expect(await service.gateFinish({ task: "T1" })).toMatchObject({ ok: true });
    expect(server.calls.filter((call) => call.path.endsWith("/gate-finish")).map((call) => call.body)).toEqual([{ task: "T1", nothingNew: "Grund" }, { task: "T1" }]);
  });

  test("CLI --cloud: token from BLOOMMD_TOKEN, JSON on stdout, exit 0 for green and 1 for red", async () => {
    process.env.HOME = await mkdtemp(join(tmpdir(), "bloommd-finish-home-"));
    process.env.BLOOMMD_TOKEN = "bloom_pat_x";
    const green = fakeServer(GREEN);
    globalThis.fetch = green.fetcher;
    const ok = await cli(["gate", "finish", "--cloud", "https://app.example", "--workspace", "ws1", "--task", "T1"]);
    expect(ok.code).toBe(0);
    expect(json(ok.out)).toMatchObject({ gate: "finish", ok: true, finishId: "note-9" });
    const red = fakeServer(RED);
    globalThis.fetch = red.fetcher;
    const refused = await cli(["gate", "finish", "--cloud", "https://app.example", "--workspace", "ws1", "--task", "T1", "--nichts-neues", ""]);
    expect(refused.code).toBe(1);
    expect(json(refused.out)).toMatchObject({ ok: false, findings: [{ code: "kein_wissen" }] });
    expect(red.calls.find((call) => call.path.endsWith("/gate-finish"))!.body).toEqual({ task: "T1", nothingNew: "" });
  });

  test("a token without an agent name: the server's message comes through", async () => {
    const stateDir = await mkdtemp(join(tmpdir(), "bloommd-finish-cloud-"));
    const fetcher = (async () => Response.json({ error: "no agent token", code: "AGENT_TOKEN_REQUIRED" }, { status: 400 })) as unknown as typeof fetch;
    const service = new KnowledgeService(new CloudKnowledgeStore({ url: "https://app.example", token: "bloom_pat_x", workspaceId: "ws1", stateDir, fetch: fetcher }), "Label");
    await expect(service.gateFinish({ task: "T1" })).rejects.toThrow("no agent token");
  });
});
