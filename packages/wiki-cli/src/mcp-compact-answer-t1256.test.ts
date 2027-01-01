/** #1256: writes answer with the touched nodes only, and get_map can read one subtree — measured on a large synthetic map. */
import { describe, expect, test } from "bun:test";
import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applyKnowledgeNodesForTransport } from "@bloommd/core/knowledge";
import { parseFile } from "@bloommd/core/parser";
import { knowledgeServerOptions } from "./knowledge-mcp";
import { KnowledgeService } from "./knowledge-service";
import { CloudKnowledgeStore, VaultKnowledgeStore, writeAccessConfig } from "./knowledge-store";
import { mcpResultText } from "./mcp";

const filler = "Synthetischer Fülltext ohne Bedeutung. ".repeat(20);
/** 250 sections of about 800 characters, about 200,000 characters in all. */
const LARGE = `# Große Karte <!-- bloommd:id=root01 -->\n\n## Ziel <!-- bloommd:id=ziel01 -->\n\n### Unterziel <!-- bloommd:id=unter1 -->\n\n${Array.from({ length: 250 }, (_, i) => `## Abschnitt ${i} <!-- bloommd:id=a${String(i).padStart(5, "0")} -->\n\n${filler}\n`).join("\n")}`;
const PATH = "Arbeit/Gross.md";
const LIMIT = 3_000;

async function vault(access: "propose" | "write" = "write") {
  const root = await mkdtemp(join(tmpdir(), "bloommd-t1256-"));
  await mkdir(join(root, "Arbeit"), { recursive: true });
  await writeFile(join(root, PATH), LARGE, "utf8");
  await writeAccessConfig(join(root, ".bloommd"), { access });
  const service = new KnowledgeService(new VaultKnowledgeStore(root), "OpenClaw");
  const mcp = knowledgeServerOptions({ vault: service }, "test");
  const call = async (name: string, args: Record<string, unknown>) => {
    const text = mcpResultText(await mcp.call(name, args));
    return { text, value: JSON.parse(text) as Record<string, any> };
  };
  return { root, call };
}

describe("compact answers on a large map (#1256)", () => {
  test("update_map answers with status, change id, version and the touched nodes only", async () => {
    const { root, call } = await vault();
    const before = await call("bloommd_get_map", { path: PATH });
    expect(before.text.length).toBeGreaterThan(190_000);

    const { text, value } = await call("bloommd_update_map", { path: PATH, version: before.value.version, nodes: [{ ref: "neu", parent: "ziel01", title: "Neuer Knoten" }, { id: "unter1", content: "Ergänzt." }] });
    expect(text.length).toBeLessThan(LIMIT);
    expect(Object.keys(value).slice(0, 3)).toEqual(["status", "changeId", "version"]);
    expect(value).toMatchObject({ status: "applied", mode: "written", path: PATH });
    expect(value).not.toHaveProperty("markdown");
    expect(value.nodes.map((node: { title: string }) => node.title).sort()).toEqual(["Neuer Knoten", "Unterziel"]);
    expect(await readFile(join(root, PATH), "utf8")).toContain("Neuer Knoten");
    // Ids, parent and version are those of the map as it is now: the follow-up write with them is accepted.
    const goal = (await call("bloommd_get_map", { path: PATH })).value.nodes.find((node: { title: string }) => node.title === "Ziel");
    expect(value.nodes.find((node: { id: string }) => node.id === value.ids.neu)).toMatchObject({ title: "Neuer Knoten", parentId: goal.id });
    const sub = value.nodes.find((node: { title: string }) => node.title === "Unterziel");
    const followUp = await call("bloommd_update_node", { path: PATH, nodeId: sub.id, version: value.version, title: "Teilziel" });
    expect(followUp.value).toMatchObject({ status: "applied", nodes: [{ title: "Teilziel" }] });
    expect(followUp.text.length).toBeLessThan(LIMIT);
  });

  test("a proposal answers just as small and shows the nodes as proposed", async () => {
    const { root, call } = await vault("propose");
    const { text, value } = await call("bloommd_update_map", { path: PATH, nodes: [{ parent: "ziel01", title: "Vorschlag" }] });
    expect(text.length).toBeLessThan(LIMIT);
    expect(Object.keys(value).slice(0, 2)).toEqual(["status", "proposalId"]);
    expect(value).toMatchObject({ status: "proposed", mode: "proposed", nodes: [{ title: "Vorschlag" }] });
    expect(await readFile(join(root, PATH), "utf8")).toBe(LARGE);
  });

  test("create_map answers without the map text", async () => {
    const { call } = await vault();
    const { text, value } = await call("bloommd_create_map", { area: "Arbeit", title: "Neu", nodes: [{ title: "Eins" }] });
    expect(value).not.toHaveProperty("markdown");
    expect(value).toMatchObject({ status: "applied", nodes: [{ title: "Eins" }] });
    expect(text.length).toBeLessThan(LIMIT);
  });

  test("get_map reads one subtree with the map's version; without nodeId the whole map", async () => {
    const { call } = await vault();
    const whole = await call("bloommd_get_map", { path: PATH });
    expect(whole.value.nodes).toHaveLength(253);
    const part = await call("bloommd_get_map", { path: PATH, nodeId: "ziel01" });
    expect(part.text.length).toBeLessThan(LIMIT);
    expect(part.value).toMatchObject({ version: whole.value.version, rootId: "root01", title: "Große Karte" });
    expect(part.value.nodes.map((node: { id: string }) => node.id)).toEqual(["ziel01", "unter1"]);
    await expect(call("bloommd_get_map", { path: PATH, nodeId: "gibtes" })).rejects.toThrow(/gibtes/);
  });

  test("cloud: node operations answer with the nodes read back from the server", async () => {
    const stateDir = await mkdtemp(join(tmpdir(), "bloommd-t1256-cloud-"));
    await writeAccessConfig(stateDir, { access: "write" });
    const name = "Arbeit – Gross.md";
    let markdown = LARGE;
    let version = 3;
    let propose = false;
    const fakeFetch = (async (input: URL | string, init?: RequestInit) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/nodes") && init?.method === "POST") {
        if (propose) return Response.json({ mode: "proposed", proposalId: "p-1" }, { status: 202 });
        // Like the server: node operations keep the ids of the live document.
        const change = applyKnowledgeNodesForTransport(markdown, (JSON.parse(String(init.body)) as { nodes: Parameters<typeof applyKnowledgeNodesForTransport>[1] }).nodes);
        markdown = change.markdown;
        version += 1;
        return Response.json({ ids: change.ids, created: change.created, updated: change.updated, version, changeId: "c-1", mode: "written" });
      }
      const doc = parseFile(name, markdown);
      return Response.json({ filePath: doc.filePath, frontmatter: doc.frontmatter, nodes: Object.fromEntries(doc.nodes), rootId: doc.rootId, preamble: doc.preamble ?? "", storage: { version } });
    }) as typeof fetch;
    const service = new KnowledgeService(new CloudKnowledgeStore({ url: "https://app.example", token: "t", workspaceId: "ws1", stateDir, fetch: fakeFetch }), "OpenClaw");

    const written = await service.updateMap({ path: name, nodes: [{ ref: "neu", parent: "ziel01", title: "Aus der Cloud" }] });
    expect(mcpResultText(written).length).toBeLessThan(LIMIT);
    expect(written).toMatchObject({ status: "applied", changeId: "c-1", version: "4", nodes: [{ id: written.ids.neu, title: "Aus der Cloud" }] });

    propose = true;
    const proposed = await service.updateMap({ path: name, nodes: [{ parent: "ziel01", title: "Nur vorgeschlagen" }] });
    expect(mcpResultText(proposed).length).toBeLessThan(LIMIT);
    expect(proposed).toMatchObject({ status: "proposed", proposalId: "p-1", nodes: [{ title: "Nur vorgeschlagen" }] });
  });
});
