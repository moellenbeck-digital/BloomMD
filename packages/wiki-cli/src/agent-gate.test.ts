/**
 * Ticket #599 (W9-5) — `agent gate start` / `bloommd_gate_start`: rights per area, the confirmed and
 * not expired knowledge of an area, the start note in the log, usage errors; vault and cloud.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseFile } from "@bloommd/core/parser";
import { knowledgeVersion } from "@bloommd/core/knowledge";
import { hashWikiBody } from "@bloommd/core/wiki";
import { agentVaultService, runAgentCli } from "./agent-cli";
import { findGateStart, GateAccessDeniedError, parseGateStartInput } from "./agent-gate";
import { knowledgeServerOptions } from "./knowledge-mcp";
import { KnowledgeService } from "./knowledge-service";
import { CloudKnowledgeStore } from "./knowledge-store";
import { AGENT_KEY_ENV } from "./vault-agents";

const FUTURE = "2099-01-01";
const PAST = "2000-01-01";

function learning(title: string, fields: { status?: string; review_by?: string | null; stale_after?: string; verified?: string[] }): string {
  const body = [`# ${title} <!-- bloommd:id=root -->`, "", `## Regel ${title} <!-- bloommd:id=n1 -->`, "", `Text ${title}`, ""].join("\n");
  // A sign-off is bound to the text (#532); only that counts as released for an existing map (#636).
  const hash = hashWikiBody(body);
  const lines = ["---", `title: ${title}`];
  if (fields.status) lines.push(`status: ${fields.status}`);
  if (fields.review_by) lines.push(`review_by: ${fields.review_by}`);
  if (fields.stale_after) lines.push(`stale_after: ${fields.stale_after}`);
  if (fields.verified?.length) lines.push("verified:", ...fields.verified.flatMap((at) => ["  - by: tester", `    at: ${at}`, `    content_hash: ${JSON.stringify(hash)}`]));
  lines.push("---", body);
  return lines.join("\n");
}

/** The maps of the vault: path → content. */
const FILES: Record<string, string> = {
  "Learnings/dev-team/Alt.md": learning("Alt", { status: "bestätigt", review_by: FUTURE, verified: ["2026-10-01"] }),
  "Learnings/dev-team/Neu.md": learning("Neu", { status: "bestätigt", review_by: FUTURE, verified: ["2026-12-01"] }),
  "Learnings/dev-team/Status neu.md": learning("Status neu", { status: "neu", review_by: FUTURE, verified: ["2026-12-02"] }),
  "Learnings/dev-team/Abgelaufen.md": learning("Abgelaufen", { status: "bestätigt", review_by: PAST, verified: ["2026-12-03"] }),
  "Learnings/dev-team/Altes Datum.md": learning("Altes Datum", { status: "bestätigt", stale_after: FUTURE, verified: ["2026-11-15"] }),
  "Learnings/dev-team/Altes Datum abgelaufen.md": learning("Altes Datum abgelaufen", { status: "bestätigt", stale_after: PAST }),
  "Learnings/dev-team/unter/Tief.md": learning("Tief", { status: "bestätigt", review_by: FUTURE, verified: ["2026-11-20"] }),
  "Learnings/dev-team/Ohne Bestätigung.md": learning("Ohne Bestätigung", { status: "bestätigt", review_by: FUTURE }),
  "Learnings/andere/Fremd.md": learning("Fremd", { status: "bestätigt", review_by: FUTURE, verified: ["2026-12-04"] }),
  "Privat/Geheim.md": learning("Geheim", { status: "bestätigt", review_by: FUTURE, verified: ["2026-12-04"] }),
  "Leer/Platzhalter.md": learning("Platzhalter", { status: "neu", review_by: FUTURE }),
};

async function vault(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "bloommd-gate-"));
  for (const [path, content] of Object.entries(FILES)) {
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

/** Runs the agent CLI; `key` is handed over in the environment like an agent does it. */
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

/** Agent `Leser` with the right `access` for Learnings/dev-team; `Privat` is `kein`, the rest follows the default `read`. */
async function agent(root: string, name: string, areas: string[], access = "read"): Promise<string> {
  const result = json((await cli(["setup", root, "--agent", name, "--access", access, ...areas.flatMap((area) => ["--area", area])])).out);
  return result.schluessel as string;
}

describe("agent gate start — vault", () => {
  test("K1: the confirmed, not expired maps of the area and its sub-areas, with path and version, newest confirmation first", async () => {
    const root = await vault();
    const key = await agent(root, "coder", ["Learnings/dev-team=read", "Privat=kein"]);
    const run = await cli(["gate", "start", root, "--task", "T1", "--area", "Learnings/dev-team"], key);
    expect(run.code).toBe(0);
    const result = json(run.out);
    expect(result).toMatchObject({ gate: "start", agent: "coder", task: "T1", area: "Learnings/dev-team", access: "read" });
    expect(result.startId).toMatch(/^g/);
    expect(Date.parse(result.at)).not.toBeNaN();
    expect(result.maps.map((map: { path: string }) => map.path)).toEqual([
      "Learnings/dev-team/Neu.md", // 2026-12-01
      "Learnings/dev-team/unter/Tief.md", // 2026-11-20 (sub-area)
      "Learnings/dev-team/Altes Datum.md", // 2026-11-15, stale_after as the old name of review_by
      "Learnings/dev-team/Alt.md", // 2026-10-01
    ]);
    // "Ohne Bestätigung" (bestätigt, but no sign-off) does not count as released (#636).
    expect(result.total).toBe(4);
    const neu = result.maps[0];
    expect(neu).toEqual({ path: "Learnings/dev-team/Neu.md", title: "Neu", version: knowledgeVersion(FILES["Learnings/dev-team/Neu.md"]!), review_by: FUTURE, verified_at: "2026-12-01", freigabe: "freigegeben" });
    expect(result.maps[2]).toMatchObject({ review_by: FUTURE });
  });

  test("K2: status neu and an expired review_by (also stale_after) are missing; so are other areas", async () => {
    const root = await vault();
    const key = await agent(root, "coder", ["Learnings/dev-team=read"]);
    const paths = json((await cli(["gate", "start", root, "--task", "T1", "--area", "Learnings/dev-team", "--limit", "50"], key)).out).maps.map((map: { path: string }) => map.path);
    for (const missing of ["Status neu", "Abgelaufen", "Altes Datum abgelaufen", "Ohne Bestätigung"]) expect(paths).not.toContain(`Learnings/dev-team/${missing}.md`);
    expect(paths.some((path: string) => path.startsWith("Learnings/andere") || path.startsWith("Privat"))).toBe(false);
  });

  test("the start note is in the log with agent, task, area, time and the maps read (path, version)", async () => {
    const root = await vault();
    const key = await agent(root, "coder", ["Learnings/dev-team=propose"]);
    const result = json((await cli(["gate", "start", root, "--task", "T7", "--area", "Learnings/dev-team", "--limit", "2"], key)).out);
    expect(result.access).toBe("propose");
    expect(result.maps).toHaveLength(2);
    expect(result.total).toBe(4);
    const log = json((await cli(["log", root])).out) as { changes: Array<Record<string, any>> };
    const note = log.changes.find((entry) => entry.event === "gate_start");
    expect(note).toMatchObject({ agent: "coder", task: "T7", area: "Learnings/dev-team", access: "propose", startId: result.startId, at: result.at });
    expect(note?.maps).toEqual(result.maps.map(({ path, version }: { path: string; version: string }) => ({ path, version })));
    // The note holds no titles and no content, only where and which version.
    expect(JSON.stringify(note)).not.toContain("Text Neu");
  });

  test("write is allowed and shown; the right of the longest matching area counts", async () => {
    const root = await vault();
    const key = await agent(root, "coder", ["Learnings=read", "Learnings/dev-team=write", "Learnings/dev-team/unter=kein"]);
    const parent = json((await cli(["gate", "start", root, "--task", "T1", "--area", "Learnings/dev-team"], key)).out);
    expect(parent.access).toBe("write");
    // `unter` is `kein`: its maps stay invisible, even though the parent area is allowed.
    expect(parent.maps.map((map: { path: string }) => map.path)).not.toContain("Learnings/dev-team/unter/Tief.md");
    const sub = await cli(["gate", "start", root, "--task", "T1", "--area", "Learnings/dev-team/unter"], key);
    expect(sub.code).toBe(1);
    const other = json((await cli(["gate", "start", root, "--task", "T1", "--area", "Learnings/andere"], key)).out);
    expect(other).toMatchObject({ access: "read", maps: [{ path: "Learnings/andere/Fremd.md" }] });
  });

  test("kein: refused with „kein Zugriff“, exit 1, no knowledge, no start note, logged as denied; same answer for an area that does not exist", async () => {
    const root = await vault();
    const key = await agent(root, "coder", ["Learnings/dev-team=read", "Privat=kein"], "kein");
    for (const area of ["Privat", "Gibt/es/nicht", "Learnings/andere"]) {
      const run = await cli(["gate", "start", root, "--task", "T9", "--area", area], key);
      expect(run).toEqual({ code: 1, out: "", err: "kein Zugriff" });
    }
    const log = json((await cli(["log", root])).out) as { changes: Array<Record<string, any>>; access: Array<Record<string, any>> };
    expect(log.changes.some((entry) => entry.event === "gate_start")).toBe(false);
    const denied = log.access.filter((entry) => entry.decision === "denied" && entry.tool === "agent gate start");
    expect(denied.map((entry) => entry.area).sort()).toEqual(["Gibt/es/nicht", "Learnings/andere", "Privat"]);
    expect(denied.every((entry) => entry.agent === "coder")).toBe(true);
  });

  test("an unknown key and a call without key (no agent.json) get kein", async () => {
    const root = await vault();
    await agent(root, "coder", ["Learnings/dev-team=read"]);
    expect((await cli(["gate", "start", root, "--task", "T1", "--area", "Learnings/dev-team"], "bmk_falsch")).code).toBe(1);
    expect((await cli(["gate", "start", root, "--task", "T1", "--area", "Learnings/dev-team"])).code).toBe(1);
  });

  test("no match: maps [], exit 0, the start note is written anyway", async () => {
    const root = await vault();
    const key = await agent(root, "coder", ["Leer=read"]);
    const run = await cli(["gate", "start", root, "--task", "T2", "--area", "Leer"], key);
    expect(run.code).toBe(0);
    expect(json(run.out)).toMatchObject({ gate: "start", access: "read", maps: [], total: 0 });
    const log = json((await cli(["log", root])).out) as { changes: Array<Record<string, any>> };
    expect(log.changes.find((entry) => entry.event === "gate_start")).toMatchObject({ task: "T2", area: "Leer", maps: [] });
  });

  test("usage errors fail with a message and write nothing", async () => {
    const root = await vault();
    const key = await agent(root, "coder", ["Learnings/dev-team=read"]);
    const base = ["gate", "start", root, "--task", "T1", "--area", "Learnings/dev-team"];
    const bad: Array<[string[], RegExp]> = [
      [["gate", "start", root, "--area", "Learnings/dev-team"], /--task fehlt/],
      [["gate", "start", root, "--task", "T1"], /--area fehlt/],
      [["gate", "start", root, "--task", "  ", "--area", "x"], /--task fehlt/],
      [["gate", "start", root, "--task", "a\nb", "--area", "x"], /einzeilig/],
      [["gate", "start", root, "--task", "x".repeat(201), "--area", "x"], /höchstens 200/],
      [["gate", "start", root, "--task", "T1", "--area", "y".repeat(201)], /höchstens 200/],
      [[...base, "--limit", "0"], /1 bis 50/],
      [[...base, "--limit", "51"], /1 bis 50/],
      [[...base, "--limit", "abc"], /1 bis 50/],
      [[...base, "--limit"], /braucht einen Wert/],
      [[...base, "--task", "T2"], /nur einmal/],
      [[...base, "--bogus", "1"], /Unbekannter Schalter/],
      [["gate", "start", "--task", "T1", "--area", "x"], /Ziel fehlt/],
      [["gate", "start", root, "zweites", "--task", "T1", "--area", "x"], /genau ein Ziel/],
      [["gate", "start", "--cloud", "https://app.example", "--task", "T1", "--area", "x"], /BLOOMMD_TOKEN/],
      [["gate", "stop", root], /Unbekannter Befehl/],
      [["gate"], /Unbekannter Befehl/],
    ];
    delete process.env.BLOOMMD_TOKEN;
    for (const [args, message] of bad) await expect(cli(args, key)).rejects.toThrow(message);
    expect((json((await cli(["log", root])).out) as { changes: Array<Record<string, any>> }).changes.some((entry) => entry.event === "gate_start")).toBe(false);
    // The limit is accepted at both ends.
    expect(json((await cli([...base, "--limit", "1"], key)).out).maps).toHaveLength(1);
    expect((await cli([...base, "--limit", "50"], key)).code).toBe(0);
  });

  test("the limit cuts the list, total says how many qualified", async () => {
    const root = await vault();
    const key = await agent(root, "coder", ["Learnings/dev-team=read"]);
    const result = json((await cli(["gate", "start", root, "--task", "T1", "--area", "Learnings/dev-team", "--limit", "2"], key)).out);
    expect(result.maps.map((map: { path: string }) => map.path)).toEqual(["Learnings/dev-team/Neu.md", "Learnings/dev-team/unter/Tief.md"]);
    expect(result.total).toBe(4);
    expect(json((await cli(["gate", "start", root, "--task", "T1", "--area", "Learnings/dev-team"], key)).out).maps).toHaveLength(4);
  });

  test("the area is written as the agent likes: trimmed, any case", async () => {
    const root = await vault();
    const key = await agent(root, "coder", ["Learnings/dev-team=read"]);
    const result = json((await cli(["gate", "start", root, "--task", "T1", "--area", " learnings / DEV-team "], key)).out);
    expect(result.area).toBe("learnings/DEV-team");
    expect(result.maps).toHaveLength(4);
  });
});

describe("the lookup for gate finish (W9-6)", () => {
  const note = (agent: string, task: string, at: string, startId: string) => ({ event: "gate_start", at, agent, startId, task, area: "A", access: "read", maps: [] });

  test("findGateStart finds the newest start note of this agent for this task and nothing else", () => {
    const entries = [
      note("coder", "T1", "2026-12-01T10:00:00.000Z", "g1"),
      note("coder", "T1", "2026-12-02T10:00:00.000Z", "g2"),
      note("tester", "T1", "2026-12-03T10:00:00.000Z", "g3"),
      note("coder", "T2", "2026-12-04T10:00:00.000Z", "g4"),
      { event: "written", at: "2026-12-05T10:00:00.000Z", agent: "coder", task: "T1", startId: "g5" },
    ];
    expect(findGateStart(entries, { agent: "coder", task: "T1" })?.startId).toBe("g2");
    expect(findGateStart(entries, { agent: " Coder ", task: "T1" })?.startId).toBe("g2");
    expect(findGateStart(entries, { agent: "tester", task: "T1" })?.startId).toBe("g3");
    expect(findGateStart(entries, { agent: "coder", task: "T3" })).toBeNull();
    expect(findGateStart(entries, { agent: "architect", task: "T1" })).toBeNull();
    expect(findGateStart([], { agent: "coder", task: "T1" })).toBeNull();
    // A refused start leaves no note, so there is nothing to find.
    expect(findGateStart([{ event: "gate_denied", at: "2026-12-01T00:00:00.000Z", agent: "coder", task: "T1", startId: "x" }], { agent: "coder", task: "T1" })).toBeNull();
  });

  test("service.lastGateStart reads the agent's own log: only its own start notes", async () => {
    const root = await vault();
    const keyA = await agent(root, "coder", ["Learnings/dev-team=read"]);
    const keyB = await agent(root, "tester", ["Learnings/dev-team=read"]);
    await cli(["gate", "start", root, "--task", "T1", "--area", "Learnings/dev-team"], keyA);
    const second = json((await cli(["gate", "start", root, "--task", "T1", "--area", "Learnings/dev-team"], keyA)).out);
    await cli(["gate", "start", root, "--task", "T5", "--area", "Learnings/dev-team"], keyB);
    const coder = await agentVaultService(root, "x", keyA);
    expect((await coder.lastGateStart("T1"))?.startId).toBe(second.startId);
    expect(await coder.lastGateStart("T5")).toBeNull();
    const tester = await agentVaultService(root, "x", keyB);
    expect((await tester.lastGateStart("T5"))?.agent).toBe("tester");
    expect(await tester.lastGateStart("T1")).toBeNull();
  });

  test("a start note of an area that is `kein` now disappears from the agent's own log", async () => {
    const root = await vault();
    const key = await agent(root, "coder", ["Learnings/dev-team=read"]);
    await cli(["gate", "start", root, "--task", "T1", "--area", "Learnings/dev-team"], key);
    expect(await (await agentVaultService(root, "x", key)).lastGateStart("T1")).not.toBeNull();
    await agent(root, "coder", ["Learnings/dev-team=kein"]);
    expect(await (await agentVaultService(root, "x", key)).lastGateStart("T1")).toBeNull();
  });
});

describe("bloommd_gate_start (MCP)", () => {
  test("gives the same result as the CLI and writes the start note", async () => {
    const root = await vault();
    const key = await agent(root, "coder", ["Learnings/dev-team=write", "Privat=kein"]);
    const call = knowledgeServerOptions({ vault: await agentVaultService(root, "x", key) }, "test").call;
    expect(knowledgeServerOptions({ vault: await agentVaultService(root, "x", key) }, "test").tools.map((tool) => tool.name)).toContain("bloommd_gate_start");
    const result = (await call("bloommd_gate_start", { task: "T3", area: "Learnings/dev-team", limit: 1 })) as { access: string; maps: unknown[]; startId: string; agent: string };
    expect(result).toMatchObject({ gate: "start", agent: "coder", task: "T3", access: "write" });
    expect(result.maps).toHaveLength(1);
    const cliResult = json((await cli(["gate", "start", root, "--task", "T3", "--area", "Learnings/dev-team", "--limit", "1"], key)).out);
    expect(result.maps).toEqual(cliResult.maps);
    const service = await agentVaultService(root, "x", key);
    expect((await service.lastGateStart("T3"))?.maps).toEqual(cliResult.maps.map(({ path, version }: { path: string; version: string }) => ({ path, version })));
  });

  test("kein is refused with „kein Zugriff“, task and area are checked", async () => {
    const root = await vault();
    const key = await agent(root, "coder", ["Learnings/dev-team=read"], "kein");
    const call = knowledgeServerOptions({ vault: await agentVaultService(root, "x", key) }, "test").call;
    await expect(call("bloommd_gate_start", { task: "T3", area: "Privat" })).rejects.toThrow("kein Zugriff");
    await expect(call("bloommd_gate_start", { task: "T3", area: "Gibt/es/nicht" })).rejects.toThrow("kein Zugriff");
    await expect(call("bloommd_gate_start", { area: "Learnings/dev-team" })).rejects.toThrow(/task/);
    await expect(call("bloommd_gate_start", { task: "T3", area: "Learnings/dev-team", limit: 0 })).rejects.toThrow(/limit/);
    await expect(call("bloommd_gate_start", { task: "T3", area: "Learnings/dev-team", extra: 1 })).rejects.toThrow(/Unknown parameter/);
    const service = await agentVaultService(root, "x", key);
    expect(await service.lastGateStart("T3")).toBeNull();
  });
});

describe("parseGateStartInput", () => {
  test("defaults and limits", () => {
    expect(parseGateStartInput({ task: " T1 ", area: "A/b" })).toEqual({ task: "T1", area: "A/b", limit: 5 });
    expect(parseGateStartInput({ task: "T", area: "A", limit: "50" }).limit).toBe(50);
    expect(parseGateStartInput({ task: "T", area: "A", limit: 1 }).limit).toBe(1);
    expect(() => parseGateStartInput({ task: "T", area: "A", limit: 1.5 })).toThrow(/limit/);
    expect(() => parseGateStartInput({ task: 5, area: "A" })).toThrow(/task/);
    expect(() => parseGateStartInput({ task: "T", area: "/ /" })).toThrow(/area/);
  });
});

// --- cloud -----------------------------------------------------------------------------------

type Rights = { access: string; areas: Record<string, string> };

/** A BloomMD server in memory: the maps (as the server lists them), the token's rights and the gate route. */
function fakeServer(rights: Rights, options: { agentToken?: boolean } = {}) {
  const maps: Record<string, string> = {
    "Learnings › dev-team – Neu.md": FILES["Learnings/dev-team/Neu.md"]!,
    "Learnings › dev-team – Status neu.md": FILES["Learnings/dev-team/Status neu.md"]!,
    "Learnings › dev-team – Abgelaufen.md": FILES["Learnings/dev-team/Abgelaufen.md"]!,
    "Learnings › dev-team › unter – Tief.md": FILES["Learnings/dev-team/unter/Tief.md"]!,
    "Learnings › andere – Fremd.md": FILES["Learnings/andere/Fremd.md"]!,
  };
  const calls: Array<{ method: string; path: string; body: Record<string, any> | null }> = [];
  const notes: Array<Record<string, any>> = [];
  const denied: Array<Record<string, any>> = [];
  const accessOf = (area: string) => {
    let best = -1;
    let access = rights.access;
    for (const [key, value] of Object.entries(rights.areas)) {
      const parts = key.split("/");
      if (area === key || area.startsWith(`${key}/`)) if (parts.length > best) ((best = parts.length), (access = value));
    }
    return access;
  };
  const areaOfName = (name: string) => (name.includes(" – ") ? name.slice(0, name.indexOf(" – ")).split(" › ").join("/") : "");
  const fetcher = (async (input: URL | string, init?: RequestInit) => {
    const url = new URL(String(input));
    const path = decodeURIComponent(url.pathname);
    const method = init?.method ?? "GET";
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, any>) : null;
    calls.push({ method, path, body });
    if (path === "/api/mindmaps/agent-access/rights") return Response.json({ agent: "OpenClaw", unrestricted: false, rights });
    if (path === "/api/mindmaps/agent-access/gate-start" && method === "POST") {
      if (options.agentToken === false) return Response.json({ error: "no agent token", code: "AGENT_TOKEN_REQUIRED" }, { status: 400 });
      const access = accessOf(body!.area);
      if (access === "kein") {
        denied.push(body!);
        return Response.json({ error: "The agent has no access to this area.", code: "AGENT_NO_ACCESS" }, { status: 403 });
      }
      notes.push(body!);
      return Response.json({ startId: `note-${notes.length}`, agent: "OpenClaw", access, at: "2026-12-05T12:00:00.000Z" });
    }
    if (path === "/api/mindmaps") return Response.json({ files: Object.keys(maps).filter((name) => accessOf(areaOfName(name)) !== "kein").map((filename) => ({ filename })) });
    const name = path.replace("/api/mindmaps/", "");
    if (maps[name] && accessOf(areaOfName(name)) !== "kein") {
      const doc = parseFile(name, maps[name]!);
      return Response.json({ filePath: doc.filePath, frontmatter: doc.frontmatter, nodes: Object.fromEntries(doc.nodes), rootId: doc.rootId, preamble: "", storage: { version: 7 } });
    }
    return new Response("missing", { status: 404 });
  }) as typeof fetch;
  return { fetcher, calls, notes, denied };
}

async function cloudService(server: ReturnType<typeof fakeServer>): Promise<KnowledgeService> {
  const stateDir = await mkdtemp(join(tmpdir(), "bloommd-gate-cloud-"));
  return new KnowledgeService(new CloudKnowledgeStore({ url: "https://app.example", token: "bloom_pat_x", workspaceId: "ws1", stateDir, fetch: server.fetcher }), "Label");
}

describe("agent gate start — cloud", () => {
  test("the server's maps (confirmed, not expired, sub-areas included) and the start note goes to the server with the maps read", async () => {
    const server = fakeServer({ access: "read", areas: { "Learnings/dev-team": "propose" } });
    const result = await (await cloudService(server)).gateStart({ task: "T1", area: "Learnings/dev-team" });
    expect(result).toMatchObject({ gate: "start", startId: "note-1", agent: "OpenClaw", task: "T1", area: "Learnings/dev-team", access: "propose", at: "2026-12-05T12:00:00.000Z", total: 2 });
    expect(result.maps.map((map) => map.path)).toEqual(["Learnings › dev-team – Neu.md", "Learnings › dev-team › unter – Tief.md"]);
    expect(result.maps[0]).toMatchObject({ title: "Neu", version: "7", review_by: FUTURE, verified_at: "2026-12-01" });
    expect(server.notes).toEqual([{ task: "T1", area: "Learnings/dev-team", limit: 5, maps: result.maps.map(({ path, version }) => ({ path, version })) }]);
  });

  test("limit applies; no match gives maps [] and the note is still sent", async () => {
    const server = fakeServer({ access: "read", areas: {} });
    const service = await cloudService(server);
    expect((await service.gateStart({ task: "T1", area: "Learnings", limit: 1 })).maps).toHaveLength(1);
    const empty = await service.gateStart({ task: "T2", area: "Gibt/es/nicht" });
    expect(empty).toMatchObject({ maps: [], total: 0, access: "read" });
    expect(server.notes.at(-1)).toMatchObject({ task: "T2", maps: [] });
  });

  test("kein: refused, no map is read, the refusal reaches the server's log, no note", async () => {
    const server = fakeServer({ access: "read", areas: { "Learnings/dev-team": "kein" } });
    const service = await cloudService(server);
    await expect(service.gateStart({ task: "T1", area: "Learnings/dev-team" })).rejects.toBeInstanceOf(GateAccessDeniedError);
    expect(server.notes).toEqual([]);
    expect(server.denied).toEqual([{ task: "T1", area: "Learnings/dev-team", maps: [] }]);
    expect(server.calls.some((call) => call.path.startsWith("/api/mindmaps/Learnings"))).toBe(false);
  });

  test("the server refuses after the check (rights changed meanwhile): same refusal", async () => {
    const server = fakeServer({ access: "write", areas: {} });
    const fetcher = server.fetcher;
    let first = true;
    server.fetcher = (async (input: URL | string, init?: RequestInit) => {
      const path = new URL(String(input)).pathname;
      if (path.endsWith("/gate-start")) return Response.json({ error: "no access", code: "AGENT_NO_ACCESS" }, { status: 403 });
      if (path.endsWith("/rights") && !first) return fetcher(input, init);
      first = false;
      return fetcher(input, init);
    }) as typeof fetch;
    await expect((await cloudService(server)).gateStart({ task: "T1", area: "Learnings" })).rejects.toBeInstanceOf(GateAccessDeniedError);
  });

  test("a token without an agent name cannot start a gate: the server's message comes through", async () => {
    const server = fakeServer({ access: "write", areas: {} }, { agentToken: false });
    await expect((await cloudService(server)).gateStart({ task: "T1", area: "Learnings" })).rejects.toThrow("no agent token");
  });

  test("CLI --cloud: token from BLOOMMD_TOKEN, JSON on stdout; kein gives exit 1", async () => {
    const home = await mkdtemp(join(tmpdir(), "bloommd-gate-home-"));
    process.env.HOME = home;
    process.env.BLOOMMD_TOKEN = "bloom_pat_x";
    const server = fakeServer({ access: "read", areas: { Privat: "kein" } });
    globalThis.fetch = server.fetcher;
    const ok = await cli(["gate", "start", "--cloud", "https://app.example", "--workspace", "ws1", "--task", "T1", "--area", "Learnings/dev-team"]);
    expect(ok.code).toBe(0);
    expect(json(ok.out)).toMatchObject({ gate: "start", access: "read", startId: "note-1" });
    const calls = server.calls.filter((call) => call.path.endsWith("/gate-start"));
    expect(calls).toHaveLength(1);
    const refused = await cli(["gate", "start", "--cloud", "https://app.example", "--workspace", "ws1", "--task", "T1", "--area", "Privat"]);
    expect(refused).toEqual({ code: 1, out: "", err: "kein Zugriff" });
    expect(server.denied).toHaveLength(1);
    expect(await readFile(join(home, ".bloommd", "agent-cloud", "app.example-ws1", "agent-log.jsonl"), "utf8").catch(() => "")).not.toContain("gate_start");
  });

  test("the cloud log entry of a start note has task, access and maps in the shape of the local log", async () => {
    const server = fakeServer({ access: "read", areas: {} });
    const details = { task: "T1", area: "Learnings", access: "read", maps: [{ path: "Learnings › dev-team – Neu.md", version: "7" }] };
    const base = server.fetcher;
    server.fetcher = (async (input: URL | string, init?: RequestInit) => {
      if (new URL(String(input)).pathname.endsWith("/agent-access/changes")) {
        return Response.json({ changes: [
          { id: "s1", tokenId: "t1", agentName: "OpenClaw", event: "gate_start", origin: "agent", tool: "agent gate start", filename: null, area: "Learnings", proposalId: null, summary: "T1", reason: null, source: null, reviewerName: null, undoable: false, undoneAt: null, createdAt: "2026-12-05T11:00:00.000Z", details },
        ] });
      }
      return base(input, init);
    }) as typeof fetch;
    const service = await cloudService(server);
    expect(await service.lastGateStart("T1")).toMatchObject({ startId: "s1", agent: "OpenClaw", task: "T1", area: "Learnings", maps: details.maps });
  });
});
