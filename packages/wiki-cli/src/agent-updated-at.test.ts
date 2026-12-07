import { describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { localIsoDay } from "@bloommd/core/knowledge";
import { McpTextResult } from "./mcp";
import { knowledgeServerOptions } from "./knowledge-mcp";
import { KnowledgeService, STALE_MAX_NODES } from "./knowledge-service";
import { VaultKnowledgeStore, writeAccessConfig } from "./knowledge-store";

const meta = (json: string) => `<!-- bloommd:meta=${json} -->`;
const stamp = (day: string) => meta(`{"kind":"topic","updatedAt":"${day}"}`);
const NOW = new Date(2026, 9, 10, 8, 0);

const RELEASE = [
  "---",
  'tags: ["release"]',
  'scope: "BloomMD, coder"',
  "---",
  "",
  "# Release <!-- bloommd:id=r1 -->",
  "",
  `## Alt <!-- bloommd:id=a1 --> ${stamp("2026-08-01")}`,
  "",
  `## Stichtag <!-- bloommd:id=a2 --> ${stamp("2026-09-10")}`,
  "",
  `## Frisch <!-- bloommd:id=a3 --> ${stamp("2026-10-10")}`,
  "",
  `## Zukunft <!-- bloommd:id=a4 --> ${stamp("2999-01-01")}`,
  "",
  `## Kaputt <!-- bloommd:id=a5 --> ${stamp("2026-02-30")}`,
  "",
].join("\n");

const PHYSIK = ["# Physik <!-- bloommd:id=p1 -->", "", `## Referat <!-- bloommd:id=p2 --> ${stamp("2026-07-01")}`, ""].join("\n");

async function vault(files: Record<string, string> = { "Arbeit/Release.md": RELEASE, "Schule/Physik.md": PHYSIK }, access: "read" | "propose" | "write" = "write") {
  const root = await mkdtemp(join(tmpdir(), "bloommd-updated-"));
  for (const [path, markdown] of Object.entries(files)) {
    await mkdir(join(root, path, ".."), { recursive: true });
    await writeFile(join(root, path), markdown, "utf8");
  }
  await writeAccessConfig(join(root, ".bloommd"), { access });
  const service = new KnowledgeService(new VaultKnowledgeStore(root), "Test");
  const options = knowledgeServerOptions({ vault: service }, "test");
  const read = (path: string) => readFile(join(root, path), "utf8");
  const stamps = async (path: string) => Object.fromEntries((await service.getMap(path)).nodes.map((node) => [node.title, node.updatedAt]));
  return { root, service, options, read, stamps };
}

describe("updatedAt through the agent tools", () => {
  test("get_map and get_node give the field only when it is known", async () => {
    const { options } = await vault();
    const map = await options.call("bloommd_get_map", { path: "Arbeit/Release.md" }) as { nodes: Array<Record<string, unknown>> };
    expect(map.nodes.map((node) => [node.title, node.updatedAt])).toEqual([
      ["Release", undefined], ["Alt", "2026-08-01"], ["Stichtag", "2026-09-10"], ["Frisch", "2026-10-10"], ["Zukunft", undefined], ["Kaputt", undefined],
    ]);
    expect(map.nodes.every((node) => !("metadata" in node))).toBe(true);
    expect("updatedAt" in map.nodes[0]!).toBe(false);
    const one = await options.call("bloommd_get_node", { path: "Arbeit/Release.md", nodeId: "a1" }) as { node: Record<string, unknown> };
    expect(one.node.updatedAt).toBe("2026-08-01");
    const unknown = await options.call("bloommd_get_node", { path: "Arbeit/Release.md", nodeId: "a5" }) as { node: Record<string, unknown> };
    expect("updatedAt" in unknown.node).toBe(false);
  });

  test("create_map stamps the root, the template skeleton and the given nodes", async () => {
    const { service, stamps } = await vault({});
    const { path } = await service.createMap({ area: "Arbeit", title: "Treffen", template: "meeting", nodes: [{ title: "Thema" }] });
    const days = Object.values(await stamps(path));
    expect(days.length).toBeGreaterThan(2);
    expect(new Set(days)).toEqual(new Set([localIsoDay()]));
  });

  test("update_map, update_node and answer_request stamp only what changes; undo brings the old day back", async () => {
    const { service, options, read, stamps, root } = await vault();
    const path = "Arbeit/Release.md";
    const written = await service.updateMap({ path, nodes: [{ id: "a1", content: "Neu." }, { parent: "a2", title: "Kind" }] });
    expect(await stamps(path)).toMatchObject({ Alt: localIsoDay(), Stichtag: "2026-09-10", Kind: localIsoDay(), Frisch: "2026-10-10" });
    await service.undo(written.changeId!);
    expect(await read(path)).toBe(RELEASE);

    await options.call("bloommd_update_node", { path, nodeId: "a2", status: "open" });
    expect(await stamps(path)).toMatchObject({ Alt: "2026-08-01", Stichtag: localIsoDay() });

    const request = await service.ledger.createRequest({ path, question: "Stand?" });
    const currentId = (await service.getMap(path)).nodes.find((node) => node.title === "Alt")!.id;
    await service.answerRequest({ id: request.id, answer: "ok", nodes: [{ id: currentId, content: "Antwort." }] });
    expect(await stamps(path)).toMatchObject({ Alt: localIsoDay() });
    expect(await readFile(join(root, path), "utf8")).toContain("Antwort.");
  });

  test("a call without a real change leaves the file byte for byte", async () => {
    const plain = "# Notiz\r\n\r\n## Abschnitt\r\nText  \r\n";
    const { service, options, read } = await vault({ "Arbeit/Release.md": RELEASE, "Arbeit/Notiz.md": plain });
    await service.updateMap({ path: "Arbeit/Release.md", nodes: [{ id: "a1", title: "Alt" }, { id: "a2", content: "" }] });
    await options.call("bloommd_update_node", { path: "Arbeit/Release.md", nodeId: "a1", title: "Alt" });
    expect(await read("Arbeit/Release.md")).toBe(RELEASE);
    const id = (await service.getMap("Arbeit/Notiz.md")).nodes[1]!.id;
    await service.updateMap({ path: "Arbeit/Notiz.md", nodes: [{ id }] });
    expect(await read("Arbeit/Notiz.md")).toBe(plain);
  });

  test("a proposal carries the day it was made and keeps it when approved", async () => {
    const { service, read, stamps } = await vault(undefined, "propose");
    const proposed = await service.updateMap({ path: "Arbeit/Release.md", nodes: [{ id: "a1", content: "Vorschlag." }] });
    expect(proposed.mode).toBe("proposed");
    expect(await read("Arbeit/Release.md")).toBe(RELEASE);
    await service.applyProposal(proposed.proposalId!, "Owner");
    expect(await stamps("Arbeit/Release.md")).toMatchObject({ Alt: localIsoDay(), Stichtag: "2026-09-10" });
  });

  describe("approving a proposal (#528)", () => {
    const path = "Arbeit/Release.md";
    const alt = `## Alt <!-- bloommd:id=a1 --> ${stamp("2026-08-01")}`;
    const propose = (service: KnowledgeService, markdown: string, tool = "bloommd_update_map") =>
      (service as unknown as { propose(input: object): Promise<string> }).propose({ tool, path, area: "Arbeit", baseVersion: KnowledgeService.version(RELEASE), markdown, summary: "Test" });

    test("without a stamp (app) the changed node gets the day of the approval, the others keep theirs", async () => {
      const { service, stamps } = await vault(undefined, "propose");
      await service.applyProposal(await propose(service, RELEASE.replace(alt, "## Alt neu <!-- bloommd:id=a1 -->")), "Owner");
      expect(await stamps(path)).toMatchObject({ "Alt neu": localIsoDay(), Stichtag: "2026-09-10", Frisch: "2026-10-10" });
    });

    test("with a stamp (agent) the day of the proposal stays, however late the approval comes", async () => {
      const { service, stamps } = await vault(undefined, "propose");
      await service.applyProposal(await propose(service, RELEASE.replace(alt, `## Alt neu <!-- bloommd:id=a1 --> ${stamp("2026-10-01")}`)), "Owner");
      expect(await stamps(path)).toMatchObject({ "Alt neu": "2026-10-01", Stichtag: "2026-09-10" });
    });

    test("an undo proposal restores the old values", async () => {
      const { service, stamps } = await vault(undefined, "propose");
      await service.applyProposal(await propose(service, RELEASE.replace(alt, "## Alt zurück <!-- bloommd:id=a1 -->"), "bloommd_undo"), "Owner");
      expect((await stamps(path))["Alt zurück"]).toBeUndefined();
    });
  });

  test("ingest stamps a new map and, with inMap, only the nodes it adds", async () => {
    const { service, stamps } = await vault();
    const material = { text: "Wortlaut", sourceRef: "Ticket 1" };
    const created = await service.ingest({ ...material, template: "meeting", title: "Ingest", nodes: [] });
    expect(new Set(Object.values(await stamps(created.path)))).toEqual(new Set([localIsoDay()]));
    await service.ingest({ ...material, sourceRef: "Ticket 2", inMap: "Schule/Physik.md" });
    const after = await stamps("Schule/Physik.md");
    expect(after).toMatchObject({ Referat: "2026-07-01", Quellen: localIsoDay() });
    expect(after.Physik).toBeUndefined();
  });

  test("updatedAt is refused as input by every writing tool", async () => {
    const { options, read } = await vault();
    const path = "Arbeit/Release.md";
    const node = { id: "a1", updatedAt: "2026-10-01" };
    for (const [tool, args] of [
      ["bloommd_update_map", { path, nodes: [node] }],
      ["bloommd_update_node", { path, nodeId: "a1", updatedAt: "2026-10-01" }],
      ["bloommd_update_node", { path, nodeId: "a1", title: "X", updatedAt: "2026-10-01" }],
      ["bloommd_create_map", { area: "Arbeit", title: "N", nodes: [{ title: "A", updatedAt: "2026-10-01" }] }],
      ["bloommd_ingest", { template: "meeting", title: "I", text: "t", source: "s", nodes: [{ title: "A", updatedAt: "2026-10-01" }] }],
    ] as const) {
      await expect(Promise.resolve().then(() => options.call(tool, { ...args }))).rejects.toThrow(/unknown field "updatedAt"/);
    }
    expect(await read(path)).toBe(RELEASE);
  });
});

describe("bloommd_stale with a node filter", () => {
  test("lists older nodes across maps, oldest first, and counts those of unknown age", async () => {
    const { service } = await vault();
    const result = await service.stale({ nodesUpdatedBefore: "2026-09-10", now: NOW });
    expect(result.nodes).toEqual([
      { path: "Schule/Physik.md", mapTitle: "Physik", nodeId: "p2", title: "Referat", updatedAt: "2026-07-01" },
      { path: "Arbeit/Release.md", mapTitle: "Release", nodeId: "a1", title: "Alt", updatedAt: "2026-08-01" },
    ]);
    // Two roots without the field, one future day and one impossible day.
    expect(result).toMatchObject({ stale: [], nodesUpdatedBefore: "2026-09-10", nodeCount: 2, truncated: false, nodesWithoutUpdatedAt: 4 });
    expect("mapsNotRead" in result).toBe(false);
  });

  test("nodesOlderThanDays counts back from today and means strictly older", async () => {
    const { service } = await vault();
    const thirty = await service.stale({ nodesOlderThanDays: 30, now: NOW });
    expect(thirty.nodesUpdatedBefore).toBe("2026-09-10");
    expect(thirty.nodes!.map((node) => node.title)).toEqual(["Referat", "Alt"]);
    const today = await service.stale({ nodesOlderThanDays: 0, now: NOW });
    expect(today.nodes!.map((node) => node.title)).toEqual(["Referat", "Alt", "Stichtag"]);
  });

  test("area, tag and scope narrow the nodes and the count", async () => {
    const { service } = await vault();
    for (const filter of [{ area: "Arbeit" }, { tag: "release" }, { scope: "coder" }]) {
      const result = await service.stale({ ...filter, nodesOlderThanDays: 0, now: NOW });
      expect(result.nodes!.map((node) => node.title)).toEqual(["Alt", "Stichtag"]);
      expect(result.nodesWithoutUpdatedAt).toBe(3);
    }
  });

  test("the list is capped and says so", async () => {
    const many = ["# Viel <!-- bloommd:id=v -->", ...Array.from({ length: STALE_MAX_NODES + 5 }, (_, index) => `\n## N${index} <!-- bloommd:id=n${index} --> ${stamp("2026-01-01")}`), ""].join("\n");
    const { service } = await vault({ "Arbeit/Viel.md": many });
    const result = await service.stale({ nodesOlderThanDays: 1, now: NOW });
    expect(result.nodes).toHaveLength(STALE_MAX_NODES);
    expect(result).toMatchObject({ nodeCount: STALE_MAX_NODES + 5, truncated: true });
  });

  test("an empty list with unknown nodes is not NO_REPLY; only nothing at all is", async () => {
    const unknown = await vault({ "Arbeit/Alt.md": "# Alt <!-- bloommd:id=x -->\n" });
    const answer = await unknown.options.call("bloommd_stale", { nodesOlderThanDays: 30 });
    expect(answer).not.toBeInstanceOf(McpTextResult);
    expect(answer).toMatchObject({ nodes: [], nodeCount: 0, nodesWithoutUpdatedAt: 1 });
    // Without the new parameters nothing changes.
    expect(await unknown.options.call("bloommd_stale", {})).toEqual(new McpTextResult("NO_REPLY", { stale: [] }));

    const fresh = await vault({ "Arbeit/Neu.md": `# Neu <!-- bloommd:id=x --> ${stamp(localIsoDay())}\n` });
    expect(await fresh.options.call("bloommd_stale", { nodesOlderThanDays: 30 })).toBeInstanceOf(McpTextResult);
  });

  test.each<[Record<string, unknown>, RegExp]>([
    [{ nodesUpdatedBefore: "2026-02-30" }, /real date/],
    [{ nodesUpdatedBefore: "gestern" }, /real date/],
    [{ nodesUpdatedBefore: 20260101 }, /"nodesUpdatedBefore" must be a string/],
    [{ nodesUpdatedBefore: null }, /"nodesUpdatedBefore" must be a string/],
    [{ nodesOlderThanDays: "30" }, /integer/],
    [{ nodesOlderThanDays: -1 }, /integer/],
    [{ nodesOlderThanDays: 1.5 }, /integer/],
    [{ nodesOlderThanDays: 4000 }, /integer/],
    [{ nodesOlderThanDays: 1, nodesUpdatedBefore: "2026-01-01" }, /not both/],
    [{ nodeOlderThanDays: 30 }, /Unknown parameter/],
    [{ olderThanDays: 30 }, /Unknown parameter "olderThanDays" for bloommd_stale\. Allowed: .*nodesOlderThanDays.*target/],
    [{ updatedBefore: "2026-01-01" }, /Unknown parameter "updatedBefore"/],
    [{ limit: 5 }, /Unknown parameter "limit"/],
    [{ nodesOlderThanDays: null }, /integer/],
    [{ days: "14" }, /"days" must be an integer/],
    [{ days: -1 }, /"days" must be an integer of at least 0/],
    [{ days: 1.5 }, /"days" must be an integer/],
    [{ area: 1 }, /"area" must be a string/],
    [{ target: "elsewhere" }, /"target" must be one of/],
  ])("refuses %j", async (args, message) => {
    const { options } = await vault();
    await expect(Promise.resolve().then(() => options.call("bloommd_stale", args))).rejects.toThrow(message);
  });
});

describe("bloommd_stale arguments", () => {
  test("every parameter of the schema is still accepted, target included", async () => {
    const { options } = await vault();
    const answer = await options.call("bloommd_stale", { area: "Arbeit", tag: "release", scope: "coder", days: 3650, nodesOlderThanDays: 0, target: "vault" });
    expect(answer).toHaveProperty("nodes");
  });

  test("days above 3650 are refused like nodesOlderThanDays, 3650 gives a result (#528)", async () => {
    const { options, service } = await vault();
    expect(await options.call("bloommd_stale", { days: 3650, target: "vault" })).toBeInstanceOf(McpTextResult);
    await expect(Promise.resolve().then(() => options.call("bloommd_stale", { days: 3651, target: "vault" }))).rejects.toThrow(/days must be an integer from 0 to 3650/);
    await expect(service.stale({ days: 3651 })).rejects.toThrow(/days must be an integer from 0 to 3650/);
    await expect(service.stale({ days: -1 })).rejects.toThrow(/days must be an integer from 0 to 3650/);
    await expect(service.stale({ days: 3650 })).resolves.toBeDefined();
  });
});

describe("appending or renaming through the tools keeps unread metadata", () => {
  const json = `{"kind":"topic","citation":"Protokoll","url":"https://example.org","priority":"hoch"}`;
  const map = `# Plan <!-- bloommd:id=r1 -->\n\n## Punkt <!-- bloommd:id=a1 --> ${meta(json)}\n`;

  test.each([
    ["bloommd_update_map", { path: "Arbeit/Plan.md", nodes: [{ id: "a1", content: "Nachtrag." }] }],
    ["bloommd_update_node", { path: "Arbeit/Plan.md", nodeId: "a1", title: "Neuer Punkt" }],
  ])("%s", async (tool, args) => {
    const { options, read } = await vault({ "Arbeit/Plan.md": map });
    await options.call(tool, args);
    expect(await read("Arbeit/Plan.md")).toContain(meta(`${json.slice(0, -1)},"updatedAt":"${localIsoDay()}"}`));
  });
});
