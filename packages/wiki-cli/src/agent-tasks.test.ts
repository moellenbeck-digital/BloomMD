import { describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rename, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AGENT_USAGE, AgentUsageError, agentVaultService, dueSummary, runAgentCli } from "./agent-cli";
import { knowledgeServerOptions } from "./knowledge-mcp";
import { KnowledgeService } from "./knowledge-service";
import { VaultKnowledgeStore, writeAccessConfig } from "./knowledge-store";
import { setAgentRights } from "./vault-agents";

const meta = (json: string) => `<!-- bloommd:meta=${json} -->`;
const NOW = new Date(2026, 9, 10, 8, 0);

async function vault() {
  const root = await mkdtemp(join(tmpdir(), "bloommd-tasks-"));
  await mkdir(join(root, "Arbeit"), { recursive: true });
  await mkdir(join(root, "Schule"), { recursive: true });
  await writeFile(join(root, "Arbeit", "Release.md"), [
    "# Release <!-- bloommd:id=r1 -->",
    "",
    `## iPad-Test <!-- bloommd:id=t1 --> ${meta('{"kind":"task","status":"open","due":"2026-10-03","owner":"Max"}')}`,
    "",
    `## Newsletter <!-- bloommd:id=t2 --> ${meta('{"kind":"task","status":"in_progress","due":"2026-10-20","assignee":"Lea"}')}`,
    "",
    `## Changelog <!-- bloommd:id=t3 --> ${meta('{"kind":"task","status":"done","due":"2026-10-01","assignee":"Max"}')}`,
    "",
    `## Ohne Datum <!-- bloommd:id=t4 --> ${meta('{"kind":"task","assignee":"max"}')}`,
    "",
    "- [ ] Screenshots prüfen",
    "- [x] Folien",
    "",
  ].join("\n"), "utf8");
  await writeFile(join(root, "Schule", "Physik.md"), [
    "# Physik <!-- bloommd:id=p1 -->",
    "",
    `## Referat <!-- bloommd:id=p2 --> ${meta('{"kind":"task","due":"2026-10-03"}')}`,
    "",
    "```",
    "- [ ] kein Task",
    "```",
    "",
  ].join("\n"), "utf8");
  await writeAccessConfig(join(root, ".bloommd"), { access: "write" });
  return { root, service: new KnowledgeService(new VaultKnowledgeStore(root), "Test") };
}

async function cli(args: string[]) {
  const out: string[] = [];
  const original = console.log;
  console.log = (...values: unknown[]) => void out.push(values.join(" "));
  try {
    const code = await runAgentCli(args, "test");
    return { code, out: out.join("\n") };
  } finally {
    console.log = original;
  }
}

describe("KnowledgeService.tasks", () => {
  test("lists the fields, marks overdue ones and sorts by due, then path, then document order", async () => {
    const { service } = await vault();
    const { tasks } = await service.tasks({ now: NOW });
    expect(tasks.map((task) => [task.path, task.title])).toEqual([
      ["Arbeit/Release.md", "iPad-Test"],
      ["Schule/Physik.md", "Referat"],
      ["Arbeit/Release.md", "Newsletter"],
      ["Arbeit/Release.md", "Ohne Datum"],
      ["Arbeit/Release.md", "Screenshots prüfen"],
    ]);
    expect(tasks[0]).toEqual({
      path: "Arbeit/Release.md",
      mapTitle: "Release",
      nodeId: "t1",
      title: "iPad-Test",
      status: "open",
      due: "2026-10-03",
      owner: "Max",
      assignee: "Max",
      overdue: true,
      context: ["Release"],
    });
    expect(tasks.map((task) => task.overdue)).toEqual([true, true, false, false, false]);
    // A checkbox belongs to the heading it stands under and carries none of its fields.
    expect(tasks[4]).toEqual({ path: "Arbeit/Release.md", mapTitle: "Release", nodeId: "t4", title: "Screenshots prüfen", status: "open", overdue: false, context: ["Release", "Ohne Datum"] });
    expect(JSON.stringify((await service.tasks({ now: NOW })).tasks)).toBe(JSON.stringify(tasks));
  });

  test("owner and assignee filter alike: exact and without regard to case", async () => {
    const { service } = await vault();
    const byOwner = await service.tasks({ owner: "MAX", now: NOW });
    const byAssignee = await service.tasks({ assignee: "max", now: NOW });
    expect(byOwner).toEqual(byAssignee);
    expect(byOwner.tasks.map((task) => task.title)).toEqual(["iPad-Test", "Ohne Datum"]);
    expect((await service.tasks({ owner: "Ma", now: NOW })).tasks).toEqual([]);
    expect((await service.tasks({ owner: "Lea", assignee: "lea", now: NOW })).tasks.map((task) => task.title)).toEqual(["Newsletter"]);
    await expect(service.tasks({ owner: "Max", assignee: "Lea" })).rejects.toThrow(/alias of assignee/);
  });

  test("a shared assignee is found under each name; the output stays as stored", async () => {
    const { root, service } = await vault();
    await writeFile(join(root, "Schule", "Projekt.md"), [
      "# Projekt <!-- bloommd:id=g1 -->",
      "",
      `## Poster <!-- bloommd:id=g2 --> ${meta('{"kind":"task","assignee":"Ida + Tom"}')}`,
      "",
      `## Modell <!-- bloommd:id=g3 --> ${meta('{"kind":"task","owner":"Tomke & Ida"}')}`,
      "",
    ].join("\n"), "utf8");
    const titles = async (options: { owner?: string; assignee?: string }) => (await service.tasks({ area: "Schule", now: NOW, ...options })).tasks.map((task) => task.title);
    expect(await titles({ owner: "tom" })).toEqual(["Poster"]);
    expect(await titles({ assignee: "Ida" })).toEqual(["Poster", "Modell"]);
    expect(await titles({ owner: "ida + tom" })).toEqual(["Poster"]);
    expect((await service.tasks({ owner: "Tom", now: NOW })).tasks[0]).toMatchObject({ owner: "Ida + Tom", assignee: "Ida + Tom" });
    const { out } = await cli(["tasks", root, "--owner", "Tomke"]);
    expect((JSON.parse(out) as { tasks: Array<{ title: string }> }).tasks.map((task) => task.title)).toEqual(["Modell"]);
  });

  test("dueBefore means due on or before that day: overdue ones count, tasks without due do not", async () => {
    const { service } = await vault();
    expect((await service.tasks({ dueBefore: "2026-10-03", now: NOW })).tasks.map((task) => task.title)).toEqual(["iPad-Test", "Referat"]);
    expect((await service.tasks({ dueBefore: "2026-10-19", now: NOW })).tasks).toHaveLength(2);
    expect((await service.tasks({ dueBefore: "2026-10-20", now: NOW })).tasks.map((task) => task.title)).toEqual(["iPad-Test", "Referat", "Newsletter"]);
    await expect(service.tasks({ dueBefore: "20.10.2026" })).rejects.toThrow(/YYYY-MM-DD/);
  });

  test("without includeUndated, dueBefore keeps its list and counts the open tasks it hid, after the other filters", async () => {
    const { service } = await vault();
    const result = await service.tasks({ dueBefore: "2026-10-03", now: NOW });
    expect(result.tasks.map((task) => task.title)).toEqual(["iPad-Test", "Referat"]);
    // One task node and one checkbox without a due date; the ticked checkbox does not count.
    expect(result.undatedHidden).toBe(2);
    expect((await service.tasks({ dueBefore: "2026-10-03", owner: "max", now: NOW })).undatedHidden).toBe(1);
    expect((await service.tasks({ dueBefore: "2026-10-03", area: "Schule", now: NOW })).undatedHidden).toBe(0);
    expect(await service.tasks({ dueBefore: "2026-10-03", includeUndated: false, now: NOW })).toEqual(result);
  });

  test("includeUndated adds the open tasks without due at the end, checkboxes included, and drops the count", async () => {
    const { service } = await vault();
    const result = await service.tasks({ dueBefore: "2026-10-03", includeUndated: true, now: NOW });
    expect(result.tasks.map((task) => task.title)).toEqual(["iPad-Test", "Referat", "Ohne Datum", "Screenshots prüfen"]);
    expect(result).not.toHaveProperty("undatedHidden");
    const byOwner = await service.tasks({ dueBefore: "2026-10-03", includeUndated: true, owner: "max", now: NOW });
    expect(byOwner.tasks.map((task) => task.title)).toEqual(["iPad-Test", "Ohne Datum"]);
  });

  test("without dueBefore nothing is hidden: no count, and includeUndated changes nothing", async () => {
    const { service } = await vault();
    const all = await service.tasks({ now: NOW });
    expect(all).not.toHaveProperty("undatedHidden");
    expect(await service.tasks({ includeUndated: true, now: NOW })).toEqual(all);
  });

  test("a done task without due is neither added by includeUndated nor counted, even with includeDone", async () => {
    const { root, service } = await vault();
    await writeFile(join(root, "Schule", "Archiv.md"), [
      "# Archiv <!-- bloommd:id=a1 -->",
      "",
      `## Abgegeben <!-- bloommd:id=a2 --> ${meta('{"kind":"task","status":"done"}')}`,
      "",
    ].join("\n"), "utf8");
    const options = { area: "Schule", includeDone: true, dueBefore: "2026-10-03", now: NOW };
    const hidden = await service.tasks(options);
    expect(hidden.tasks.map((task) => task.title)).toEqual(["Referat"]);
    expect(hidden.undatedHidden).toBe(0);
    expect((await service.tasks({ ...options, includeUndated: true })).tasks).toEqual(hidden.tasks);
    // Without dueBefore, includeDone lists it as before.
    expect((await service.tasks({ area: "Schule", includeDone: true, now: NOW })).tasks.map((task) => task.title)).toEqual(["Referat", "Abgegeben"]);
  });

  test("done task nodes only with includeDone, and they are not overdue; the area still narrows", async () => {
    const { service } = await vault();
    const withDone = (await service.tasks({ includeDone: true, now: NOW })).tasks;
    expect(withDone.find((task) => task.title === "Changelog")).toMatchObject({ status: "done", due: "2026-10-01", overdue: false });
    expect((await service.tasks({ area: "Schule", now: NOW })).tasks.map((task) => task.title)).toEqual(["Referat"]);
  });

  test("dueSummary keeps working on the same tasks", async () => {
    const { service } = await vault();
    const text = await dueSummary(service, 0, NOW);
    expect(text).toContain("Überfällig (2):");
    expect(text).toContain("• iPad-Test (Max) – Release, seit 2026-10-03");
    expect(text).toContain("• Referat – Physik, seit 2026-10-03");
    expect(text).not.toContain("Newsletter");
  });
});

describe("bloommd-wiki agent tasks", () => {
  test("prints { tasks } as indented JSON on stdout, exit 0", async () => {
    const { root, service } = await vault();
    const { code, out } = await cli(["tasks", root]);
    expect(code).toBe(0);
    const parsed = JSON.parse(out) as { tasks: Array<{ title: string; overdue: boolean }> };
    expect(out).toBe(JSON.stringify({ tasks: (await service.tasks()).tasks }, null, 2));
    expect(parsed.tasks.map((task) => task.title)).toEqual(["iPad-Test", "Referat", "Newsletter", "Ohne Datum", "Screenshots prüfen"]);
    expect(parsed.tasks[0]!.overdue).toBe(true);
  });

  test("--vault names the folder; --owner and --faellig-bis filter", async () => {
    const { root } = await vault();
    const { code, out } = await cli(["tasks", "--vault", root, "--owner", "max", "--faellig-bis", "2026-10-05"]);
    expect(code).toBe(0);
    expect((JSON.parse(out) as { tasks: Array<{ title: string; owner: string }> }).tasks.map((task) => [task.title, task.owner])).toEqual([["iPad-Test", "Max"]]);
  });

  test("--auch-ohne-frist adds the tasks without due; without it undatedHidden names their number", async () => {
    const { root } = await vault();
    const hidden = JSON.parse((await cli(["tasks", root, "--faellig-bis", "2026-10-05"])).out) as { tasks: Array<{ title: string }>; undatedHidden: number };
    expect(hidden.tasks.map((task) => task.title)).toEqual(["iPad-Test", "Referat"]);
    expect(hidden.undatedHidden).toBe(2);
    // The switch takes no value, so a folder may follow it.
    const { code, out } = await cli(["tasks", "--faellig-bis", "2026-10-05", "--auch-ohne-frist", root]);
    expect(code).toBe(0);
    const shown = JSON.parse(out) as { tasks: Array<{ title: string }> };
    expect(shown.tasks.map((task) => task.title)).toEqual(["iPad-Test", "Referat", "Ohne Datum", "Screenshots prüfen"]);
    expect(shown).not.toHaveProperty("undatedHidden");
  });

  test("no hits is { \"tasks\": [] } with exit 0", async () => {
    const { root } = await vault();
    const { code, out } = await cli(["tasks", root, "--owner", "Niemand"]);
    expect(code).toBe(0);
    expect(out).toBe('{\n  "tasks": []\n}');
  });

  test("an invalid --faellig-bis is an AgentUsageError; so is a missing value, a missing folder and --vault with --cloud", async () => {
    const { root } = await vault();
    for (const bad of ["morgen", "2026-1-5", "2026-02-30", "2026-13-01"]) {
      await expect(runAgentCli(["tasks", root, "--faellig-bis", bad], "test")).rejects.toThrow(AgentUsageError);
    }
    await expect(runAgentCli(["tasks", root, "--faellig-bis", "morgen"], "test")).rejects.toThrow(/YYYY-MM-DD/);
    await expect(runAgentCli(["tasks", root, "--owner"], "test")).rejects.toThrow(/--owner braucht einen Wert/);
    await expect(runAgentCli(["tasks", root, "--owner", "--faellig-bis", "2026-10-01"], "test")).rejects.toThrow(AgentUsageError);
    await expect(runAgentCli(["tasks"], "test")).rejects.toThrow(/Ordner fehlt/);
    await expect(runAgentCli(["tasks", "--vault", root, "--cloud", "https://app.example"], "test")).rejects.toThrow(AgentUsageError);
  });

  test("the = spelling and unknown switches are a usage error instead of an unfiltered list", async () => {
    const { root } = await vault();
    for (const bad of ["--status=blocked", "--faellig-bis=2026-10-05", "--owner=max", "--auch-ohne-frist=1", "--stauts"]) {
      await expect(runAgentCli(["tasks", root, bad], "test")).rejects.toThrow(AgentUsageError);
      await expect(runAgentCli(["tasks", root, bad], "test")).rejects.toThrow(`Unbekannter Schalter "${bad}"`);
    }
    const { code, out } = await cli(["tasks", root, "--status", "in_progress"]);
    expect(code).toBe(0);
    expect((JSON.parse(out) as { tasks: Array<{ title: string }> }).tasks.map((task) => task.title)).toEqual(["Newsletter"]);
  });

  test("a switch with one dash is a usage error that names the valid switches; a value starting with a dash is not a switch", async () => {
    const { root } = await vault();
    for (const bad of ["-status", "-owner", "-s"]) {
      await expect(runAgentCli(["tasks", root, bad, "done"], "test")).rejects.toThrow(AgentUsageError);
      await expect(runAgentCli(["tasks", root, bad, "done"], "test")).rejects.toThrow(`Unbekannter Schalter "${bad}"`);
    }
    await expect(runAgentCli(["tasks", root, "-status", "done"], "test")).rejects.toThrow("--status");
    const filtered = await cli(["tasks", root, "--status", "in_progress"]);
    expect(filtered.code).toBe(0);
    expect((JSON.parse(filtered.out) as { tasks: Array<{ title: string }> }).tasks.map((task) => task.title)).toEqual(["Newsletter"]);
    // `--owner -Max` carries a value, it is not an unknown switch.
    const owner = await cli(["tasks", root, "--owner", "-Max"]);
    expect(owner.code).toBe(0);
  });

  test("the command is part of AGENT_USAGE", () => {
    expect(AGENT_USAGE).toContain("agent tasks");
    expect(AGENT_USAGE).toContain("--faellig-bis");
    expect(AGENT_USAGE).toContain("--auch-ohne-frist");
  });
});

describe("bloommd_tasks and the owner alias over MCP", () => {
  test("schema and description name owner and overdue; includeDone and area stay", async () => {
    const { service } = await vault();
    const tool = knowledgeServerOptions({ vault: service }, "test").tools.find((entry) => entry.name === "bloommd_tasks")!;
    const properties = Object.keys((tool.inputSchema as { properties: Record<string, unknown> }).properties);
    expect(properties).toEqual(expect.arrayContaining(["area", "includeDone", "owner", "assignee", "dueBefore", "includeUndated"]));
    expect(tool.description).toContain("undatedHidden");
    expect(tool.description).toContain("owner");
    expect(tool.description).toContain("overdue");
    expect(tool.description).toContain("[ ]");
  });

  test("owner filters like assignee and the result carries owner and overdue", async () => {
    const { service } = await vault();
    const call = knowledgeServerOptions({ vault: service }, "test").call;
    const result = await call("bloommd_tasks", { owner: "lea" }) as { tasks: Array<Record<string, unknown>> };
    expect(result.tasks).toEqual([expect.objectContaining({ title: "Newsletter", owner: "Lea", assignee: "Lea", overdue: true })]);
    expect(await call("bloommd_tasks", { assignee: "LEA" })).toEqual(result);
    await expect(call("bloommd_tasks", { owner: "Lea", assignee: "Max" })).rejects.toThrow(/alias of assignee/);
    await expect(call("bloommd_tasks", { owner: 5 })).rejects.toThrow(/owner/);
  });

  test("includeUndated reaches the service; without it the result carries undatedHidden", async () => {
    const { service } = await vault();
    const call = knowledgeServerOptions({ vault: service }, "test").call;
    const hidden = await call("bloommd_tasks", { assignee: "max", dueBefore: "2026-10-05" }) as { tasks: Array<{ title: string }>; undatedHidden: number };
    expect(hidden.tasks.map((task) => task.title)).toEqual(["iPad-Test"]);
    expect(hidden.undatedHidden).toBe(1);
    const shown = await call("bloommd_tasks", { assignee: "max", dueBefore: "2026-10-05", includeUndated: true }) as { tasks: Array<{ title: string }> };
    expect(shown.tasks.map((task) => task.title)).toEqual(["iPad-Test", "Ohne Datum"]);
    expect(shown).not.toHaveProperty("undatedHidden");
  });

  test("bloommd_create_map, bloommd_update_map and bloommd_update_node take owner and store assignee", async () => {
    const { root, service } = await vault();
    const options = knowledgeServerOptions({ vault: service }, "test");
    for (const name of ["bloommd_create_map", "bloommd_update_map", "bloommd_update_node"]) {
      const schema = options.tools.find((entry) => entry.name === name)!.inputSchema as { properties: Record<string, { items?: { properties: Record<string, unknown> } }> };
      const fields = name === "bloommd_update_node" ? schema.properties : schema.properties.nodes!.items!.properties;
      expect(Object.keys(fields)).toContain("owner");
    }
    const created = await options.call("bloommd_create_map", { area: "Arbeit", title: "Alias", nodes: [{ title: "Aufgabe", owner: "Tom", due: "2999-01-01" }] }) as { path: string; ids: Record<string, string> };
    expect(created.path).toBe("Arbeit/Alias.md");
    const written = await readFile(join(root, created.path), "utf8");
    expect(written).toContain('"assignee":"Tom"');
    expect(written).not.toContain('"owner"');
    expect(written).not.toContain("bloommd:id=");
    const nodeId = (await service.getMap(created.path)).nodes.find((node) => node.title === "Aufgabe")!.id;
    await options.call("bloommd_update_node", { path: created.path, nodeId, owner: "Ida" });
    expect(await readFile(join(root, created.path), "utf8")).toContain('"assignee":"Ida"');
    await expect(options.call("bloommd_update_node", { path: created.path, nodeId, owner: "Ida", assignee: "Tom" })).rejects.toThrow(/alias of assignee/);
    await expect(options.call("bloommd_update_node", { path: created.path, nodeId, owner: "Ida", due: "morgen" })).rejects.toThrow(/YYYY-MM-DD/);
    const tasks = await options.call("bloommd_tasks", { owner: "ida" }) as { tasks: Array<{ title: string; overdue: boolean }> };
    expect(tasks.tasks).toEqual([expect.objectContaining({ title: "Aufgabe", overdue: false })]);
  });
});

describe("bloommd_tasks and bloommd_decisions: filter, citation and parameter check over MCP", () => {
  async function withDecisions() {
    const { root, service } = await vault();
    await writeFile(join(root, "Arbeit", "Beschluesse.md"), [
      "# Beschlüsse <!-- bloommd:id=b1 -->",
      "",
      `## A <!-- bloommd:id=b2 --> ${meta('{"kind":"decision","decision":"proposed","citation":"Besprechung 01.10."}')}`,
      "",
      `## B <!-- bloommd:id=b3 --> ${meta('{"kind":"decision","decision":"accepted"}')}`,
      "",
      `## C <!-- bloommd:id=b4 --> ${meta('{"kind":"decision","decision":"rejected"}')}`,
      "",
      `## D ohne Zustand <!-- bloommd:id=b5 --> ${meta('{"kind":"decision"}')}`,
      "",
      `## Beleg sichern <!-- bloommd:id=b6 --> ${meta('{"kind":"task","due":"2026-10-04","citation":"Protokoll 02.10."}')}`,
      "",
    ].join("\n"), "utf8");
    return { service, call: knowledgeServerOptions({ vault: service }, "test").call };
  }
  type Decisions = { decisions: Array<{ title: string; citation?: string }> };

  test("decision filters by state; a missing state counts as proposed; area still narrows", async () => {
    const { call } = await withDecisions();
    const titles = async (args: Record<string, unknown>) => (await call("bloommd_decisions", args) as Decisions).decisions.map((entry) => entry.title);
    expect(await titles({})).toEqual(["A", "B", "C", "D ohne Zustand"]);
    expect(await titles({ decision: "proposed" })).toEqual(["A", "D ohne Zustand"]);
    expect(await titles({ decision: "accepted" })).toEqual(["B"]);
    expect(await titles({ decision: "rejected", area: "Arbeit", target: "vault" })).toEqual(["C"]);
    expect(await titles({ decision: "proposed", area: "Schule" })).toEqual([]);
  });

  test("an invalid decision value is refused", async () => {
    const { call } = await withDecisions();
    for (const bad of ["offen", "Proposed", "", 1, null, ["proposed"]]) {
      await expect(call("bloommd_decisions", { decision: bad })).rejects.toThrow(/"decision"/);
    }
  });

  test("both lists carry citation for the nodes that have one", async () => {
    const { call } = await withDecisions();
    const { decisions } = await call("bloommd_decisions", { decision: "proposed" }) as Decisions;
    expect(decisions[0]).toMatchObject({ title: "A", citation: "Besprechung 01.10.", path: "Arbeit/Beschluesse.md" });
    expect(decisions[1]).not.toHaveProperty("citation");
    const { tasks } = await call("bloommd_tasks", {}) as { tasks: Array<{ title: string; citation?: string }> };
    expect(tasks.find((task) => task.title === "Beleg sichern")?.citation).toBe("Protokoll 02.10.");
    expect(tasks.filter((task) => "citation" in task)).toHaveLength(1);
  });

  test("an unknown parameter is refused and the error names the allowed ones", async () => {
    const { call } = await withDecisions();
    await expect(call("bloommd_decisions", { state: "proposed" })).rejects.toThrow('Unknown parameter "state" for bloommd_decisions. Allowed: area, decision, forAgent, loop, target.');
    await expect(call("bloommd_decisions", { includeDone: true })).rejects.toThrow(/Unknown parameter "includeDone"/);
    for (const key of ["state", "limit", "reason", "source", "toString"]) {
      await expect(call("bloommd_tasks", { [key]: "x" })).rejects.toThrow(`Unknown parameter "${key}" for bloommd_tasks.`);
    }
  });

  test("a wrong type is refused instead of ignored", async () => {
    const { call } = await withDecisions();
    await expect(call("bloommd_tasks", { includeDone: "true" })).rejects.toThrow('"includeDone" must be a boolean.');
    await expect(call("bloommd_tasks", { dueBefore: "2026-10-05", includeUndated: "true" })).rejects.toThrow('"includeUndated" must be a boolean.');
    await expect(call("bloommd_tasks", { area: 5 })).rejects.toThrow('"area" must be a string.');
    await expect(call("bloommd_decisions", { area: null })).rejects.toThrow('"area" must be a string.');
    await expect(call("bloommd_decisions", { target: "disk" })).rejects.toThrow(/"target" must be one of vault, cloud/);
  });

  test("every parameter of the two schemas is accepted; reads refuse an unknown name", async () => {
    const { call } = await withDecisions();
    await call("bloommd_tasks", { area: "Arbeit", includeDone: false, owner: "Max", assignee: "max", dueBefore: "2026-10-05", includeUndated: false, target: "vault" });
    await call("bloommd_decisions", { area: "Arbeit", decision: "accepted", target: "vault" });
    await expect(call("bloommd_overview", { unbekannt: true })).rejects.toThrow('bloommd_overview does not support "unbekannt".');
  });
});

describe("blocked tasks: status filter, MCP, due message and CLI", () => {
  async function blockedVault() {
    const { root, service } = await vault();
    await writeFile(join(root, "Schule", "Antrag.md"), [
      "# Antrag <!-- bloommd:id=q1 -->",
      "",
      `## Einreichen <!-- bloommd:id=q2 --> ${meta('{"kind":"task","status":"blocked","blockedBy":"Unterschrift fehlt","due":"2026-10-02"}')}`,
      "",
      `## Drucken <!-- bloommd:id=q3 --> ${meta('{"kind":"task","status":"blocked"}')}`,
      "",
      `## Entwurf <!-- bloommd:id=q4 --> ${meta('{"kind":"task","status":"done"}')}`,
      "",
      "- [ ] Anhang suchen",
      "",
    ].join("\n"), "utf8");
    return { root, service, call: knowledgeServerOptions({ vault: service }, "test").call };
  }
  type Tasks = { tasks: Array<{ title: string; status: string; blockedBy?: string; overdue: boolean }>; undatedHidden?: number };
  const titles = (result: Tasks) => result.tasks.map((task) => task.title);

  test("blocked tasks count as open and carry status and blockedBy", async () => {
    const { call } = await blockedVault();
    const result = await call("bloommd_tasks", { area: "Schule" }) as Tasks;
    expect(titles(result)).toEqual(["Einreichen", "Referat", "Drucken", "Anhang suchen"]);
    expect(result.tasks[0]).toMatchObject({ status: "blocked", blockedBy: "Unterschrift fehlt", overdue: true });
    expect(result.tasks[2]).not.toHaveProperty("blockedBy");
    // A checkbox inherits neither the blocked status nor the reason of its node.
    expect(result.tasks[3]).toMatchObject({ status: "open" });
  });

  test("status includes or excludes blocked tasks; done in the list or includeDone adds done ones", async () => {
    const { call } = await blockedVault();
    const list = async (args: Record<string, unknown>) => titles(await call("bloommd_tasks", { area: "Schule", ...args }) as Tasks);
    expect(await list({ status: ["blocked"] })).toEqual(["Einreichen", "Drucken"]);
    expect(await list({ status: ["open", "in_progress"] })).toEqual(["Referat", "Anhang suchen"]);
    expect(await list({ status: ["done"] })).toEqual(["Entwurf"]);
    expect(await list({ status: ["done"], includeDone: false })).toEqual(["Entwurf"]);
    expect(await list({ status: ["blocked"], includeDone: true })).toEqual(["Einreichen", "Drucken", "Entwurf"]);
    expect(await list({ includeDone: true })).toEqual(["Einreichen", "Referat", "Drucken", "Entwurf", "Anhang suchen"]);
  });

  test("undatedHidden counts after the status filter", async () => {
    const { call } = await blockedVault();
    const due = { area: "Schule", dueBefore: "2026-10-05" };
    expect(await call("bloommd_tasks", due)).toMatchObject({ undatedHidden: 2 });
    expect(await call("bloommd_tasks", { ...due, status: ["blocked"] })).toMatchObject({ undatedHidden: 1, tasks: [{ title: "Einreichen" }] });
    expect(titles(await call("bloommd_tasks", { ...due, status: ["blocked"], includeUndated: true }) as Tasks)).toEqual(["Einreichen", "Drucken"]);
  });

  test("status must be a non-empty array of known statuses", async () => {
    const { call } = await blockedVault();
    for (const bad of ["blocked", [], ["waiting"], ["open", 1], null, {}]) {
      await expect(call("bloommd_tasks", { status: bad })).rejects.toThrow('"status" must be a non-empty array of open, in_progress, blocked, done.');
    }
  });

  test("an agent creates a task blocked by a ref, changes the reason and unblocks it", async () => {
    const { call } = await blockedVault();
    const created = await call("bloommd_create_map", { area: "Arbeit", title: "Umzug", nodes: [{ ref: "a", title: "Kisten", status: "open" }, { ref: "b", title: "Transport", status: "blocked", blockedBy: "a" }] }) as { path: string; ids: Record<string, string> };
    const transport = async () => ((await call("bloommd_tasks", { area: "Arbeit" })) as Tasks).tasks.find((task) => task.title === "Transport");
    expect((await transport())?.blockedBy).toBe(created.ids.a);
    await call("bloommd_update_node", { path: created.path, nodeId: created.ids.b, blockedBy: "Mietwagen" });
    expect((await transport())?.blockedBy).toBe("Mietwagen");
    await expect(call("bloommd_update_node", { path: created.path, nodeId: created.ids.a, blockedBy: "x" })).rejects.toThrow(/blockedBy is only allowed together with status blocked/);
    await call("bloommd_update_node", { path: created.path, nodeId: created.ids.b, status: "in_progress" });
    expect(await transport()).toMatchObject({ status: "in_progress" });
    expect(await transport()).not.toHaveProperty("blockedBy");
  });

  test("agent due marks blocked tasks and names the reason", async () => {
    const { service } = await blockedVault();
    const message = await dueSummary(service, 0, NOW);
    expect(message).toContain("• Einreichen – Antrag, seit 2026-10-02 [blockiert: Unterschrift fehlt]");
    expect(message).toContain("• Referat – Physik, seit 2026-10-03");
    // Only the blocked task is marked.
    expect(message.match(/blockiert/g)).toHaveLength(1);
  });

  test("agent tasks --status filters, also with the vault as value-free positional argument", async () => {
    const { root } = await blockedVault();
    for (const args of [["tasks", "--status", "blocked", root], ["tasks", root, "--status", "blocked"], ["tasks", "--status", " blocked ", "--vault", root]]) {
      const { code, out } = await cli(args);
      expect(code).toBe(0);
      expect(titles(JSON.parse(out) as Tasks)).toEqual(["Einreichen", "Drucken"]);
    }
    const withoutBlocked = await cli(["tasks", root, "--status", "open,in_progress"]);
    expect((JSON.parse(withoutBlocked.out) as Tasks).tasks.map((task) => task.status)).not.toContain("blocked");
    for (const args of [["tasks", root, "--status"], ["tasks", root, "--status", "waiting"], ["tasks", root, "--status", "open,"]]) {
      await expect(runAgentCli(args, "test")).rejects.toThrow(AgentUsageError);
    }
    expect(AGENT_USAGE).toContain("--status <liste>");
  });
});

/** Ticket #881 (@t881): `bloommd_tasks` resolves the relations of a task (stage 2 of #522). */
describe("KnowledgeService.tasks: relations (@t881)", () => {
  const rel = (...targets: Array<string | { target: string; label?: string }>) =>
    meta(JSON.stringify({ kind: "task", status: "open", relations: targets.map((target) => (typeof target === "string" ? { target } : target)) }));

  async function linkedVault() {
    const root = await mkdtemp(join(tmpdir(), "bloommd-t881-"));
    for (const dir of ["Arbeit", "Aaa-Privat"]) await mkdir(join(root, dir), { recursive: true });
    await writeFile(join(root, "Arbeit", "Ziel.md"), [
      "# Ziel <!-- bloommd:id=z0 -->",
      "",
      `## Offener Task <!-- bloommd:id=zt1 --> ${meta('{"kind":"task","status":"in_progress"}')}`,
      "",
      `## Blockierter Task <!-- bloommd:id=zt3 --> ${meta('{"kind":"task","status":"blocked"}')}`,
      "",
      `## Fertiger Task <!-- bloommd:id=zt2 --> ${meta('{"kind":"task","status":"done"}')}`,
      "",
      "## Nur ein Thema <!-- bloommd:id=zn1 -->",
      "",
    ].join("\n"), "utf8");
    await writeFile(join(root, "Aaa-Privat", "Geheim.md"), [
      "# Geheim <!-- bloommd:id=g0 -->",
      "",
      `## Gehaltsliste <!-- bloommd:id=gt1 --> ${meta('{"kind":"task","status":"open"}')}`,
      "",
    ].join("\n"), "utf8");
    await writeFile(join(root, "Arbeit", "Quelle.md"), [
      "# Quelle <!-- bloommd:id=q0 -->",
      "",
      `## Abhängig <!-- bloommd:id=qt1 --> ${rel({ target: "Arbeit/Ziel.md#zt1", label: "braucht" }, "Arbeit/Ziel.md#zt2", "Arbeit/Ziel.md#zt3", "Arbeit/Ziel.md#zn1", "Arbeit/Ziel.md#weg", "Arbeit/Weg.md#x", "Arbeit/Quelle.md#qt2", "qt2", "nirgends", "Aaa-Privat/Geheim.md#gt1", "Aaa-Privat/Nichts.md#x")}`,
      "",
      `## Eigenes Ziel <!-- bloommd:id=qt2 --> ${meta('{"kind":"task","status":"done"}')}`,
      "",
      `## Ohne Relation <!-- bloommd:id=qt3 --> ${meta('{"kind":"task","status":"open"}')}`,
      "",
      "- [ ] Checkbox",
      "",
    ].join("\n"), "utf8");
    await writeAccessConfig(join(root, ".bloommd"), { access: "write" });
    return root;
  }

  const abhaengig = async (service: KnowledgeService, options: Parameters<KnowledgeService["tasks"]>[0] = {}) =>
    (await service.tasks({ includeDone: true, now: NOW, ...options })).tasks.find((task) => task.title === "Abhängig")!;

  test("resolves ok with path, nodeId, title and status, also in the same map, and marks the other cases", async () => {
    const service = new KnowledgeService(new VaultKnowledgeStore(await linkedVault()), "Test");
    const task = await abhaengig(service);
    expect(task.relations).toEqual([
      { target: "Arbeit/Ziel.md#zt1", label: "braucht", resolved: { state: "ok", path: "Arbeit/Ziel.md", nodeId: "zt1", title: "Offener Task", status: "in_progress" } },
      { target: "Arbeit/Ziel.md#zt2", resolved: { state: "ok", path: "Arbeit/Ziel.md", nodeId: "zt2", title: "Fertiger Task", status: "done" } },
      { target: "Arbeit/Ziel.md#zt3", resolved: { state: "ok", path: "Arbeit/Ziel.md", nodeId: "zt3", title: "Blockierter Task", status: "blocked" } },
      { target: "Arbeit/Ziel.md#zn1", resolved: { state: "ok", path: "Arbeit/Ziel.md", nodeId: "zn1", title: "Nur ein Thema" } },
      { target: "Arbeit/Ziel.md#weg", resolved: { state: "missing" } },
      { target: "Arbeit/Weg.md#x", resolved: { state: "missing" } },
      { target: "Arbeit/Quelle.md#qt2", resolved: { state: "ok", path: "Arbeit/Quelle.md", nodeId: "qt2", title: "Eigenes Ziel", status: "done" } },
      { target: "qt2", resolved: { state: "ok", path: "Arbeit/Quelle.md", nodeId: "qt2", title: "Eigenes Ziel", status: "done" } },
      { target: "nirgends", resolved: { state: "missing" } },
      { target: "Aaa-Privat/Geheim.md#gt1", resolved: { state: "ok", path: "Aaa-Privat/Geheim.md", nodeId: "gt1", title: "Gehaltsliste", status: "open" } },
      { target: "Aaa-Privat/Nichts.md#x", resolved: { state: "missing" } },
    ]);
  });

  test("a target the agent may not read is unavailable, with no title, status or path, and looks like a missing map", async () => {
    const root = await linkedVault();
    const key = (await setAgentRights(join(root, ".bloommd"), "B", { access: "write", areas: { "Aaa-Privat": "kein" } })).key!;
    const service = await agentVaultService(root, "B", key);
    const task = await abhaengig(service);
    const hidden = task.relations!.filter((relation) => relation.target.startsWith("Aaa-Privat/"));
    expect(hidden.map((relation) => relation.resolved)).toEqual([{ state: "unavailable" }, { state: "unavailable" }]);
    expect(JSON.stringify(hidden)).not.toContain("Gehaltsliste");
    expect(task.relations!.find((relation) => relation.target === "Arbeit/Ziel.md#zt1")!.resolved).toMatchObject({ state: "ok", status: "in_progress" });
  });

  test("a target set to done shows done on the next call; a renamed target map shows missing", async () => {
    const root = await linkedVault();
    const service = new KnowledgeService(new VaultKnowledgeStore(root), "Test");
    const status = async () => (await abhaengig(service)).relations![0]!.resolved;
    expect(await status()).toMatchObject({ state: "ok", status: "in_progress" });
    const ziel = join(root, "Arbeit", "Ziel.md");
    await writeFile(ziel, (await readFile(ziel, "utf8")).replace('"status":"in_progress"', '"status":"done"'), "utf8");
    expect(await status()).toMatchObject({ state: "ok", status: "done" });
    await rename(ziel, join(root, "Arbeit", "Ziel neu.md"));
    expect(await status()).toEqual({ state: "missing" });
  });

  test("tasks without relations and checkboxes have no relations field; filters keep their output", async () => {
    const service = new KnowledgeService(new VaultKnowledgeStore(await linkedVault()), "Test");
    const all = (await service.tasks({ includeDone: true, now: NOW })).tasks;
    for (const title of ["Ohne Relation", "Checkbox", "Eigenes Ziel"]) expect("relations" in all.find((task) => task.title === title)!).toBe(false);
    expect(JSON.stringify((await service.tasks({ now: NOW })).tasks.find((task) => task.title === "Ohne Relation"))).not.toContain("relations");
    // A filter drops tasks but changes no field of the rest.
    const filtered = (await service.tasks({ includeDone: true, area: "Arbeit", now: NOW })).tasks;
    expect(filtered).toEqual(all.filter((task) => task.path.startsWith("Arbeit/")));
    expect((await service.tasks({ status: ["blocked"], now: NOW })).tasks.map((task) => task.title)).toEqual(["Blockierter Task"]);
  });

  test("fetches the read boundary once and reads each target map at most once per call", async () => {
    const root = await linkedVault();
    const store = new VaultKnowledgeStore(root);
    const reads = new Map<string, number>();
    const read = store.read.bind(store);
    store.read = async (path: string) => {
      reads.set(path, (reads.get(path) ?? 0) + 1);
      return read(path);
    };
    const service = new KnowledgeService(store, "Test");
    let boundaries = 0;
    const readBoundary = service.readBoundary.bind(service);
    service.readBoundary = async (now?: Date) => {
      boundaries += 1;
      return readBoundary(now);
    };
    // Two tasks pointing into the same map, one of them several times.
    const quelle = join(root, "Arbeit", "Quelle.md");
    await writeFile(quelle, (await readFile(quelle, "utf8")) + `\n## Zweiter <!-- bloommd:id=qt9 --> ${rel("Arbeit/Ziel.md#zt1", "Arbeit/Ziel.md#zt2")}\n`, "utf8");
    const { tasks } = await service.tasks({ includeDone: true, now: NOW });
    expect(tasks.filter((task) => task.relations).length).toBe(2);
    expect(boundaries).toBe(1);
    expect(reads.get("Arbeit/Ziel.md")).toBe(1);
    expect(reads.get("Arbeit/Quelle.md")).toBe(1);
    boundaries = 0;
    await service.tasks({ now: NOW, owner: "niemand" });
    expect(boundaries).toBe(0);
  });

  test("the bloommd_tasks tool and the description carry the field", async () => {
    const root = await linkedVault();
    const service = new KnowledgeService(new VaultKnowledgeStore(root), "Test");
    const { call, tools } = knowledgeServerOptions({ vault: service }, "test") as unknown as { call: (name: string, args: Record<string, unknown>) => Promise<{ tasks: Array<{ title: string; relations?: unknown[] }> }>; tools?: Array<{ name: string; description: string }> };
    const result = await call("bloommd_tasks", { includeDone: true });
    expect(result.tasks.find((task) => task.title === "Abhängig")!.relations).toHaveLength(11);
    if (tools) expect(tools.find((tool) => tool.name === "bloommd_tasks")!.description).toContain("relations");
  });
});
