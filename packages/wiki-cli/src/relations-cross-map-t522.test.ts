/**
 * Ticket #522, Stufe 1: a relation can point at a node of another map (`target: "<map path>#<nodeId>"`).
 * Writing checks the target and the right to read it, `bloommd_get_node` resolves it, and
 * `bloommd_workspace_index` reports a broken one. Vault with rights per area, and a cloud workspace.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseFile } from "@bloommd/core/parser";
import { agentVaultService } from "./agent-cli";
import { knowledgeServerOptions } from "./knowledge-mcp";
import { CloudKnowledgeStore } from "./knowledge-store";
import { KnowledgeService } from "./knowledge-service";
import { AGENT_KEY_ENV, setAgentRights } from "./vault-agents";

const QUELLE = "Offen/Quelle.md";
const ZIEL = "Offen/Ziel.md";
const GEHEIM = "Aaa-Privat/Geheim.md";
const SECRET_TITLE = "Gehaltsliste";

async function vault() {
  const root = await mkdtemp(join(tmpdir(), "bloommd-t522-"));
  await mkdir(join(root, "Offen"), { recursive: true });
  await mkdir(join(root, "Aaa-Privat"), { recursive: true });
  await writeFile(join(root, QUELLE), "# Quelle\n\n## Plan\n\n## Offen\n", "utf8");
  await writeFile(join(root, ZIEL), "# Ziel\n\n## Ergebnis\n", "utf8");
  await writeFile(join(root, GEHEIM), `# Geheim\n\n## ${SECRET_TITLE}\n`, "utf8");
  const key = (await setAgentRights(join(root, ".bloommd"), "B", { access: "write", areas: { "Aaa-Privat": "kein" } })).key!;
  const service = await agentVaultService(root, "B", key);
  const call = knowledgeServerOptions({ vault: service }, "test").call;
  return { root, service, call };
}

type Outline = { nodes: Array<{ id: string; title: string }> };
type Node = { node: { relations: Array<{ target: string; label?: string; resolved?: Record<string, string> }> } };
type Finding = { code: string; path: string; source?: { nodeId: string; nodeTitle: string }; target?: string };

const savedKey = process.env[AGENT_KEY_ENV];
afterEach(() => {
  if (savedKey === undefined) delete process.env[AGENT_KEY_ENV];
  else process.env[AGENT_KEY_ENV] = savedKey;
});

async function idOf(call: (name: string, args: Record<string, unknown>) => Promise<unknown>, path: string, title: string): Promise<string> {
  return ((await call("bloommd_get_map", { path })) as Outline).nodes.find((node) => node.title === title)!.id;
}

/** The ids of a map that an agent cannot read, taken by the owner from the file. */
function idInFile(markdown: string, path: string, title: string): string {
  return [...parseFile(path, markdown).nodes.values()].find((node) => node.title === title)!.id;
}

const brokenIn = async (call: (name: string, args: Record<string, unknown>) => Promise<unknown>, args: Record<string, unknown> = {}) =>
  ((await call("bloommd_workspace_index", args)) as { findings: Finding[] }).findings.filter((finding) => finding.code === "broken-relation");

describe("vault: writing a relation into another map", () => {
  test("bloommd_update_node writes it, bloommd_get_node resolves it with path, node id and title", async () => {
    const { root, call } = await vault();
    const plan = await idOf(call, QUELLE, "Plan");
    const ergebnis = await idOf(call, ZIEL, "Ergebnis");
    const target = `${ZIEL}#${ergebnis}`;
    const written = (await call("bloommd_update_node", { path: QUELLE, nodeId: plan, relations: [{ target, label: "liefert" }] })) as { mode: string };
    expect(written.mode).toBe("written");
    expect(await readFile(join(root, QUELLE), "utf8")).toContain(target);
    const got = (await call("bloommd_get_node", { path: QUELLE, nodeId: await idOf(call, QUELLE, "Plan") })) as Node;
    expect(got.node.relations).toEqual([{ target, label: "liefert", resolved: { state: "ok", path: ZIEL, nodeId: ergebnis, title: "Ergebnis" } }]);
    // Nothing else in the map changed its shape: a save of the map keeps the edge as it is.
    expect(await brokenIn(call)).toEqual([]);
  });

  test("bloommd_update_map and bloommd_create_map check the target in the same way", async () => {
    const { root, call } = await vault();
    const ergebnis = await idOf(call, ZIEL, "Ergebnis");
    const target = `${ZIEL}#${ergebnis}`;
    expect(((await call("bloommd_update_map", { path: QUELLE, nodes: [{ parent: await idOf(call, QUELLE, "Offen"), title: "Neu", relations: [{ target }] }] })) as { mode: string }).mode).toBe("written");
    expect(await readFile(join(root, QUELLE), "utf8")).toContain(target);
    const created = (await call("bloommd_create_map", { area: "Offen", title: "Dritte", nodes: [{ title: "Verweis", relations: [{ target }] }] })) as { path: string };
    expect(await readFile(join(root, created.path), "utf8")).toContain(target);
    await expect(call("bloommd_create_map", { area: "Offen", title: "Vierte", nodes: [{ title: "Verweis", relations: [{ target: `${ZIEL}#gibt-es-nicht` }] }] })).rejects.toThrow(/does not exist/);
    await expect(readFile(join(root, "Offen/Vierte.md"), "utf8")).rejects.toThrow();
  });

  test("bloommd_ingest into a map connects a target in another map; a missing one is refused with nothing written", async () => {
    const { root, service } = await vault();
    const ergebnis = ((await service.getMap(ZIEL)).nodes).find((node) => node.title === "Ergebnis")!.id;
    const before = await readFile(join(root, QUELLE), "utf8");
    await expect(service.ingest({ inMap: QUELLE, text: "Protokoll.", sourceRef: "test", nodes: [{ title: "Folge", parent: "quellen", relations: [{ target: `${ZIEL}#fehlt` }] }] })).rejects.toThrow(/does not exist/);
    expect(await readFile(join(root, QUELLE), "utf8")).toBe(before);
    const result = await service.ingest({ inMap: QUELLE, text: "Protokoll.", sourceRef: "test", nodes: [{ title: "Folge", parent: "quellen", relations: [{ target: `${ZIEL}#${ergebnis}` }] }] });
    expect(result.mode).toBe("written");
    expect(await readFile(join(root, QUELLE), "utf8")).toContain(`${ZIEL}#${ergebnis}`);
  });

  test("a target whose node or map does not exist is refused; nothing is written", async () => {
    const { root, call } = await vault();
    const before = await readFile(join(root, QUELLE), "utf8");
    const plan = await idOf(call, QUELLE, "Plan");
    await expect(call("bloommd_update_node", { path: QUELLE, nodeId: plan, relations: [{ target: `${ZIEL}#gibt-es-nicht` }] })).rejects.toThrow(/node "gibt-es-nicht" does not exist in that map/);
    await expect(call("bloommd_update_node", { path: QUELLE, nodeId: plan, relations: [{ target: "Offen/Fehlt.md#x" }] })).rejects.toThrow(/map "Offen\/Fehlt.md" does not exist/);
    await expect(call("bloommd_update_node", { path: QUELLE, nodeId: plan, relations: [{ target: "#x" }] })).rejects.toThrow(/<map path>#<node id>/);
    expect(await readFile(join(root, QUELLE), "utf8")).toBe(before);
  });

  test("a target in an area the agent may not read is refused with the message of a missing map: no title, no existence", async () => {
    const { root, call } = await vault();
    const before = await readFile(join(root, QUELLE), "utf8");
    const plan = await idOf(call, QUELLE, "Plan");
    const secretId = idInFile(await readFile(join(root, GEHEIM), "utf8"), GEHEIM, SECRET_TITLE);
    const attempt = async (path: string, nodeId: string) => {
      const error = await call("bloommd_update_node", { path: QUELLE, nodeId: plan, relations: [{ target: `${path}#${nodeId}` }] }).then(() => null, (reason: Error) => reason);
      return error?.message.replace(`${path}#${nodeId}`, "<ziel>").split(path).join("<pfad>") ?? "";
    };
    const existing = await attempt(GEHEIM, secretId);
    const missing = await attempt("Aaa-Privat/Nichts.md", secretId);
    expect(existing).toMatch(/does not exist/);
    expect(existing).toBe(missing);
    expect(existing).not.toContain(SECRET_TITLE);
    // A map in a readable area that does not exist reads the same (the node part only differs for a map one may read).
    expect(await attempt("Offen/Nichts.md", "x")).toBe(existing);
    expect(await readFile(join(root, QUELLE), "utf8")).toBe(before);
  });

  test("a target without # behaves as before: a missing node of the same map is Unknown node", async () => {
    const { call } = await vault();
    const plan = await idOf(call, QUELLE, "Plan");
    await expect(call("bloommd_update_node", { path: QUELLE, nodeId: plan, relations: [{ target: "gibt-es-nicht" }] })).rejects.toThrow(/Unknown node "gibt-es-nicht"/);
    const offen = await idOf(call, QUELLE, "Offen");
    expect(((await call("bloommd_update_node", { path: QUELLE, nodeId: plan, relations: [{ target: offen }] })) as { mode: string }).mode).toBe("written");
  });
});

describe("vault: reading and link health", () => {
  async function linked() {
    const set = await vault();
    const plan = await idOf(set.call, QUELLE, "Plan");
    const ergebnis = await idOf(set.call, ZIEL, "Ergebnis");
    await set.call("bloommd_update_node", { path: QUELLE, nodeId: plan, relations: [{ target: `${ZIEL}#${ergebnis}` }] });
    return { ...set, ergebnis };
  }
  const relation = async (call: (name: string, args: Record<string, unknown>) => Promise<unknown>) =>
    ((await call("bloommd_get_node", { path: QUELLE, nodeId: await idOf(call, QUELLE, "Plan") })) as Node).node.relations;

  test("bloommd_get_node: missing when the node or the map is gone", async () => {
    const { root, call } = await linked();
    await writeFile(join(root, ZIEL), "# Ziel\n\n## Umbenannt\n", "utf8");
    expect((await relation(call))[0]!.resolved).toEqual({ state: "missing" });
    await rm(join(root, ZIEL));
    expect((await relation(call))[0]!.resolved).toEqual({ state: "missing" });
  });

  test("bloommd_get_node: unavailable, without title and status, for a target the agent may not read", async () => {
    const { root, call } = await vault();
    const secretId = idInFile(await readFile(join(root, GEHEIM), "utf8"), GEHEIM, SECRET_TITLE);
    // Written by hand (or by a person): the agent could not have written it.
    const manual = `# Quelle\n\n## Plan <!-- bloommd:meta={"kind":"topic","relations":[{"target":"${GEHEIM}#${secretId}"},{"target":"Aaa-Privat/Nichts.md#x"}]} -->\n\n## Offen\n`;
    await writeFile(join(root, QUELLE), manual, "utf8");
    const resolved = (await relation(call)).map((entry) => entry.resolved);
    expect(resolved).toEqual([{ state: "unavailable" }, { state: "unavailable" }]);
    expect(JSON.stringify(resolved)).not.toContain(SECRET_TITLE);
  });

  test("bloommd_workspace_index: 0 findings while the target is there, the broken target once the map was renamed or moved", async () => {
    const { root, call, ergebnis } = await linked();
    expect(await brokenIn(call)).toEqual([]);
    await mkdir(join(root, "Archiv"), { recursive: true });
    await rename(join(root, ZIEL), join(root, "Archiv/Ziel.md"));
    const plan = await idOf(call, QUELLE, "Plan");
    const expected = [expect.objectContaining({ path: QUELLE, source: { nodeId: plan, nodeTitle: "Plan" }, target: `${ZIEL}#${ergebnis}` })];
    expect(await brokenIn(call)).toEqual(expected);
    // With a path: the findings of that map.
    expect(await brokenIn(call, { path: QUELLE })).toEqual(expected);
    expect(await brokenIn(call, { path: "Archiv/Ziel.md" })).toEqual([]);
    expect((await relation(call))[0]!.resolved).toEqual({ state: "missing" });
  });

  test("bloommd_workspace_index: a hand-written relation is checked, one into an unreadable map is not reported", async () => {
    const { root, call } = await vault();
    const manual = `# Quelle\n\n## Plan <!-- bloommd:meta={"kind":"topic","relations":[{"target":"${ZIEL}#nicht-da"},{"target":"${GEHEIM}#x"}]} -->\n\n## Offen\n`;
    await writeFile(join(root, QUELLE), manual, "utf8");
    expect((await brokenIn(call)).map((finding) => finding.target)).toEqual([`${ZIEL}#nicht-da`]);
  });
});

describe("cloud: the same checks", () => {
  const ZIEL_NAME = "Arbeit – Ziel.md";
  const QUELLE_NAME = "Arbeit – Quelle.md";
  const GEHEIM_NAME = "Privat – Geheim.md";

  const docs: Record<string, string> = {
    [QUELLE_NAME]: "# Quelle <!-- bloommd:id=root01 -->\n\n## Plan <!-- bloommd:id=plan01 -->\n",
    [ZIEL_NAME]: "# Ziel <!-- bloommd:id=root02 -->\n\n## Ergebnis <!-- bloommd:id=erg01 -->\n",
    [GEHEIM_NAME]: `# Geheim <!-- bloommd:id=root03 -->\n\n## ${SECRET_TITLE} <!-- bloommd:id=geh01 -->\n`,
  };

  function server(files: Record<string, string>) {
    const patches: Array<{ path: string; body: Record<string, unknown> }> = [];
    const fetcher = (async (input: URL | string, init?: RequestInit) => {
      const url = new URL(String(input));
      const path = decodeURIComponent(url.pathname);
      const method = init?.method ?? "GET";
      if (path === "/api/mindmaps/agent-access/rights") return Response.json({ agent: "OpenClaw", unrestricted: false, rights: { access: "write", areas: { Privat: "kein" } } });
      if (path === "/api/mindmaps" && method === "GET") return Response.json({ files: Object.keys(files).filter((name) => !name.startsWith("Privat")).map((filename) => ({ filename })) });
      const patch = method === "PATCH" ? path.match(/^\/api\/mindmaps\/(.+)\/nodes\/(.+)$/) : null;
      if (patch) {
        patches.push({ path: patch[1]!, body: JSON.parse(String(init?.body)) as Record<string, unknown> });
        return Response.json({ ids: {}, created: [], updated: [patch[2]], version: 2, mode: "written", changeId: "c1" });
      }
      const name = path.replace(/^\/api\/mindmaps\//, "");
      const markdown = files[name];
      if (method !== "GET" || markdown === undefined || name.startsWith("Privat")) return new Response("missing", { status: 404 });
      const doc = parseFile(name, markdown);
      return Response.json({ filePath: doc.filePath, frontmatter: doc.frontmatter, nodes: Object.fromEntries(doc.nodes), rootId: doc.rootId, preamble: "", storage: { version: 1 } });
    }) as typeof fetch;
    return { fetcher, patches };
  }

  async function cloud(files = docs) {
    const fake = server(files);
    const stateDir = await mkdtemp(join(tmpdir(), "bloommd-t522-cloud-"));
    const service = new KnowledgeService(new CloudKnowledgeStore({ url: "https://app.example", token: "bloom_pat_x", workspaceId: "ws1", stateDir, fetch: fake.fetcher }), "OpenClaw");
    return { fake, service };
  }

  test("a valid target is sent to the server; a missing node, a missing map and an unreadable area are refused before anything is sent", async () => {
    const { fake, service } = await cloud();
    const ok = await service.updateNode({ path: QUELLE_NAME, nodeId: "plan01", patch: { relations: [{ target: `${ZIEL_NAME}#erg01` }] } });
    expect(ok.mode).toBe("written");
    expect(fake.patches).toEqual([{ path: QUELLE_NAME, body: expect.objectContaining({ relations: [{ target: `${ZIEL_NAME}#erg01` }] }) }]);
    const refuse = (target: string) => service.updateNode({ path: QUELLE_NAME, nodeId: "plan01", patch: { relations: [{ target }] } });
    await expect(refuse(`${ZIEL_NAME}#fehlt`)).rejects.toThrow(/node "fehlt" does not exist in that map/);
    await expect(refuse("Arbeit – Weg.md#erg01")).rejects.toThrow(/does not exist/);
    const unreadable = await refuse(`${GEHEIM_NAME}#geh01`).then(() => "", (error: Error) => error.message);
    const missing = await refuse("Privat – Nichts.md#geh01").then(() => "", (error: Error) => error.message);
    expect(unreadable.split(GEHEIM_NAME).join("X")).toBe(missing.split("Privat – Nichts.md").join("X"));
    expect(unreadable).not.toContain(SECRET_TITLE);
    expect(fake.patches).toHaveLength(1);
  });

  test("bloommd_get_node and bloommd_workspace_index work on the cloud store", async () => {
    const files = {
      ...docs,
      [QUELLE_NAME]: `# Quelle <!-- bloommd:id=root01 -->\n\n## Plan <!-- bloommd:id=plan01 --> <!-- bloommd:meta={"kind":"topic","relations":[{"target":"${ZIEL_NAME}#erg01"},{"target":"${ZIEL_NAME}#weg"},{"target":"Arbeit – Alt.md#x"},{"target":"${GEHEIM_NAME}#geh01"}]} -->\n`,
    };
    const { service } = await cloud(files);
    const { node } = await service.getNode(QUELLE_NAME, "plan01");
    expect((node.relations as Array<{ resolved?: unknown }>).map((entry) => entry.resolved)).toEqual([
      { state: "ok", path: ZIEL_NAME, nodeId: "erg01", title: "Ergebnis" },
      { state: "missing" },
      { state: "missing" },
      { state: "unavailable" },
    ]);
    const index = await service.workspaceIndex();
    const broken = index.findings.filter((finding) => finding.code === "broken-relation");
    expect(broken.map((finding) => finding.target)).toEqual([`${ZIEL_NAME}#weg`, "Arbeit – Alt.md#x"]);
    expect(broken[0]).toMatchObject({ path: QUELLE_NAME, source: { nodeId: "plan01", nodeTitle: "Plan" } });
    expect((await service.workspaceIndex(QUELLE_NAME)).findings.filter((finding) => finding.code === "broken-relation")).toHaveLength(2);
  });
});
